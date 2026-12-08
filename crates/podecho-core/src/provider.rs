use std::collections::{HashMap, HashSet};
use std::future::Future;
use std::path::Path;
use std::pin::Pin;
use std::time::Duration;

use kube::Client;
use kube::api::{Api, ListParams};
use kube::config::Kubeconfig;
use kube::core::{ApiResource, DynamicObject};
use serde::{Deserialize, Serialize};

use crate::env::{EnvironmentStatus, KubectlOptions, check_environment_status};
use crate::k8s::client::{
    build_kube_client_from_options, build_kube_client_from_yaml, encode_base64,
    flatten_and_minify_kubeconfig, is_http_status, map_kube_error, read_kubeconfig_as_json,
    request_with_timeout,
};
use crate::k8s::models::{
    K8sDeployment, K8sEventItem, K8sJob, K8sList, K8sPod, K8sRawEvent, K8sRawService,
    K8sReplicaSet, K8sServiceItem, K8sStatefulSet, KubeContext, NamespaceListResult,
    NamespaceResourcesSnapshot, ResourceLoadState, ServicePortInfo,
};
use crate::k8s::ownership::resolve_ownership;
use crate::kubectl::error::KubectlError;

pub type BoxFuture<'a, T> = Pin<Box<dyn Future<Output = T> + Send + 'a>>;

/// 抽象集群数据提供层，v0.1 基于本机 kubectl 实现，预留 v0.2+ 扩展 kube-rs 直连能力。
pub trait ClusterProvider: Send + Sync {
    fn check_environment<'a>(&'a self) -> BoxFuture<'a, EnvironmentStatus>;
    fn list_contexts<'a>(&'a self) -> BoxFuture<'a, Result<Vec<KubeContext>, KubectlError>>;
    fn list_namespaces<'a>(
        &'a self,
        context: &'a str,
        default_ns: Option<&'a str>,
        custom_namespaces: &'a [String],
    ) -> BoxFuture<'a, Result<NamespaceListResult, KubectlError>>;
    fn list_namespace_resources<'a>(
        &'a self,
        context: &'a str,
        namespace: &'a str,
    ) -> BoxFuture<'a, Result<NamespaceResourcesSnapshot, KubectlError>>;
    fn list_target_events<'a>(
        &'a self,
        context: &'a str,
        namespace: &'a str,
        involved_uids: &'a [String],
    ) -> BoxFuture<'a, Result<ResourceLoadState<Vec<K8sEventItem>>, KubectlError>>;
    fn list_services<'a>(
        &'a self,
        context: &'a str,
        namespace: &'a str,
    ) -> BoxFuture<'a, Result<ResourceLoadState<Vec<K8sServiceItem>>, KubectlError>>;
}

#[derive(Debug, Clone, Default)]
pub struct KubectlProvider {
    options: KubectlOptions,
}

impl KubectlProvider {
    pub fn new(options: KubectlOptions) -> Self {
        Self { options }
    }

    pub async fn list_importable_clusters(&self) -> Result<Vec<ImportableCluster>, KubectlError> {
        let (json_val, _) = read_kubeconfig_as_json(self.options.kubeconfig_path.as_deref())?;
        let raw = serde_json::to_string(&json_val).map_err(|e| KubectlError::CommandFailed {
            exit_code: None,
            detail: format!("序列化 kubeconfig 失败: {e}"),
        })?;
        parse_kubeconfig_importables(&raw)
    }

    pub async fn export_minified_kubeconfig(
        &self,
        context_name: &str,
    ) -> Result<String, KubectlError> {
        flatten_and_minify_kubeconfig(self.options.kubeconfig_path.as_deref(), context_name)
    }

    pub async fn export_parsed_kubeconfig(
        &self,
        context_name: &str,
    ) -> Result<ParsedClusterConfig, KubectlError> {
        let yaml =
            flatten_and_minify_kubeconfig(self.options.kubeconfig_path.as_deref(), context_name)?;
        let val: serde_json::Value =
            serde_yaml_ng::from_str(&yaml).map_err(|e| KubectlError::CommandFailed {
                exit_code: None,
                detail: format!("解析精简 kubeconfig 失败: {e}"),
            })?;
        let raw_json = serde_json::to_string(&val).map_err(|e| KubectlError::CommandFailed {
            exit_code: None,
            detail: format!("序列化 kubeconfig JSON 失败: {e}"),
        })?;
        parse_single_kubeconfig_json(&raw_json, yaml)
    }
}

impl ClusterProvider for KubectlProvider {
    fn check_environment<'a>(&'a self) -> BoxFuture<'a, EnvironmentStatus> {
        Box::pin(async move { check_environment_status(&self.options).await })
    }

    fn list_contexts<'a>(&'a self) -> BoxFuture<'a, Result<Vec<KubeContext>, KubectlError>> {
        Box::pin(async move {
            let (json_val, _) = read_kubeconfig_as_json(self.options.kubeconfig_path.as_deref())?;
            let raw =
                serde_json::to_string(&json_val).map_err(|e| KubectlError::CommandFailed {
                    exit_code: None,
                    detail: format!("序列化 kubeconfig 失败: {e}"),
                })?;
            parse_kubeconfig_contexts(&raw)
        })
    }

    fn list_namespaces<'a>(
        &'a self,
        context: &'a str,
        default_ns: Option<&'a str>,
        custom_namespaces: &'a [String],
    ) -> BoxFuture<'a, Result<NamespaceListResult, KubectlError>> {
        Box::pin(async move {
            let client = build_kube_client_from_options(&self.options, context).await?;
            let ns_api: Api<k8s_openapi::api::core::v1::Namespace> = Api::all(client);
            match request_with_timeout(ns_api.list(&ListParams::default())).await {
                Ok(list) => {
                    let mut names: Vec<String> = list
                        .items
                        .into_iter()
                        .filter_map(|ns| ns.metadata.name)
                        .collect();
                    for custom in custom_namespaces {
                        if !names.contains(custom) {
                            names.push(custom.clone());
                        }
                    }
                    names.sort();
                    Ok(NamespaceListResult {
                        namespaces: names,
                        restricted: false,
                        warning: None,
                    })
                }
                Err(err) if is_http_status(&err, 403) => {
                    let mut names = Vec::new();
                    if let Some(def) = default_ns
                        && !def.is_empty()
                    {
                        names.push(def.to_string());
                    }
                    for custom in custom_namespaces {
                        if !names.contains(custom) {
                            names.push(custom.clone());
                        }
                    }
                    if names.is_empty() {
                        names.push("default".to_string());
                    }
                    Ok(NamespaceListResult {
                        namespaces: names,
                        restricted: true,
                        warning: Some(
                            "无权列出全部命名空间，已回退到默认/手动添加的命名空间".to_string(),
                        ),
                    })
                }
                Err(err) => Err(map_kube_error(&err, "namespaces", "list")),
            }
        })
    }

    fn list_namespace_resources<'a>(
        &'a self,
        context: &'a str,
        namespace: &'a str,
    ) -> BoxFuture<'a, Result<NamespaceResourcesSnapshot, KubectlError>> {
        Box::pin(async move {
            let client = build_kube_client_from_options(&self.options, context).await?;

            let deploy_ar = ApiResource::erase::<k8s_openapi::api::apps::v1::Deployment>(&());
            let sts_ar = ApiResource::erase::<k8s_openapi::api::apps::v1::StatefulSet>(&());
            let job_ar = ApiResource::erase::<k8s_openapi::api::batch::v1::Job>(&());
            let rs_ar = ApiResource::erase::<k8s_openapi::api::apps::v1::ReplicaSet>(&());
            let pod_ar = ApiResource::erase::<k8s_openapi::api::core::v1::Pod>(&());

            let (deploys, stss, jobs, rss, pods) = tokio::join!(
                fetch_resource_list::<K8sDeployment>(&client, namespace, &deploy_ar, "deployments"),
                fetch_resource_list::<K8sStatefulSet>(&client, namespace, &sts_ar, "statefulsets"),
                fetch_resource_list::<K8sJob>(&client, namespace, &job_ar, "jobs"),
                fetch_resource_list::<K8sReplicaSet>(&client, namespace, &rs_ar, "replicasets"),
                fetch_resource_list::<K8sPod>(&client, namespace, &pod_ar, "pods"),
            );

            Ok(resolve_ownership(
                context, namespace, deploys, stss, jobs, rss, pods,
            ))
        })
    }

    fn list_target_events<'a>(
        &'a self,
        context: &'a str,
        namespace: &'a str,
        involved_uids: &'a [String],
    ) -> BoxFuture<'a, Result<ResourceLoadState<Vec<K8sEventItem>>, KubectlError>> {
        Box::pin(async move {
            let client = build_kube_client_from_options(&self.options, context).await?;
            let ev_ar = ApiResource::erase::<k8s_openapi::api::core::v1::Event>(&());
            let api: Api<DynamicObject> = Api::namespaced_with(client, namespace, &ev_ar);
            match request_with_timeout(api.list(&ListParams::default())).await {
                Ok(list) => match serde_json::to_string(&list) {
                    Ok(raw) => match parse_and_filter_events(&raw, involved_uids) {
                        Ok(events) => Ok(ResourceLoadState::Loaded(events)),
                        Err(err) => Ok(ResourceLoadState::Error(err)),
                    },
                    Err(e) => Ok(ResourceLoadState::Error(KubectlError::CommandFailed {
                        exit_code: None,
                        detail: format!("序列化 Events 失败: {e}"),
                    })),
                },
                Err(err) => match map_kube_error(&err, "events", "list") {
                    KubectlError::PermissionDenied { detail, .. } => {
                        Ok(ResourceLoadState::Forbidden(detail))
                    }
                    mapped => Ok(ResourceLoadState::Error(mapped)),
                },
            }
        })
    }

    fn list_services<'a>(
        &'a self,
        context: &'a str,
        namespace: &'a str,
    ) -> BoxFuture<'a, Result<ResourceLoadState<Vec<K8sServiceItem>>, KubectlError>> {
        Box::pin(async move {
            let client = build_kube_client_from_options(&self.options, context).await?;
            let svc_ar = ApiResource::erase::<k8s_openapi::api::core::v1::Service>(&());
            let api: Api<DynamicObject> = Api::namespaced_with(client, namespace, &svc_ar);
            match request_with_timeout(api.list(&ListParams::default())).await {
                Ok(list) => match serde_json::to_value(&list)
                    .and_then(serde_json::from_value::<K8sList<K8sRawService>>)
                {
                    Ok(parsed) => {
                        let mut services: Vec<K8sServiceItem> = parsed
                            .items
                            .into_iter()
                            .filter(|s| !s.spec.ports.is_empty())
                            .map(|s| K8sServiceItem {
                                uid: s.metadata.uid,
                                name: s.metadata.name,
                                namespace: s.metadata.namespace,
                                ports: s
                                    .spec
                                    .ports
                                    .into_iter()
                                    .map(|p| ServicePortInfo {
                                        name: p.name,
                                        port: p.port,
                                        target_port: p
                                            .target_port
                                            .map(|v| v.to_string().trim_matches('"').to_string())
                                            .unwrap_or_else(|| p.port.to_string()),
                                        protocol: p.protocol.unwrap_or_else(|| "TCP".to_string()),
                                    })
                                    .collect(),
                            })
                            .collect();
                        services.sort_by(|a, b| a.name.cmp(&b.name));
                        Ok(ResourceLoadState::Loaded(services))
                    }
                    Err(e) => Ok(ResourceLoadState::Error(KubectlError::CommandFailed {
                        exit_code: None,
                        detail: format!("解析 Services JSON 失败: {e}"),
                    })),
                },
                Err(err) => match map_kube_error(&err, "services", "list") {
                    KubectlError::PermissionDenied { detail, .. } => {
                        Ok(ResourceLoadState::Forbidden(detail))
                    }
                    mapped => Ok(ResourceLoadState::Error(mapped)),
                },
            }
        })
    }
}

pub fn parse_and_filter_events(
    raw_json: &str,
    involved_uids: &[String],
) -> Result<Vec<K8sEventItem>, KubectlError> {
    let parsed: K8sList<K8sRawEvent> =
        serde_json::from_str(raw_json).map_err(|e| KubectlError::CommandFailed {
            exit_code: None,
            detail: format!("解析 Events JSON 失败: {e}"),
        })?;

    let uid_set: HashSet<&str> = involved_uids.iter().map(String::as_str).collect();
    let filter_by_uid = !uid_set.is_empty();

    let mut events: Vec<K8sEventItem> = parsed
        .items
        .into_iter()
        .filter_map(|ev| {
            let involved = ev.involved_object?;
            let involved_uid = involved.uid.unwrap_or_default();
            if filter_by_uid && !uid_set.contains(involved_uid.as_str()) {
                return None;
            }
            let timestamp = ev
                .series
                .as_ref()
                .and_then(|s| s.last_observed_time.clone())
                .or(ev.last_timestamp)
                .or(ev.event_time)
                .or(ev.metadata.creation_timestamp);

            let count = ev.series.and_then(|s| s.count).or(ev.count).unwrap_or(1);

            Some(K8sEventItem {
                uid: ev.metadata.uid,
                event_type: ev.event_type.unwrap_or_else(|| "Normal".to_string()),
                reason: ev.reason.unwrap_or_else(|| "Unknown".to_string()),
                message: ev.message.unwrap_or_default(),
                count,
                timestamp,
                involved_kind: involved.kind.unwrap_or_default(),
                involved_name: involved.name.unwrap_or_default(),
                involved_uid,
            })
        })
        .collect();

    events.sort_by(|a, b| b.timestamp.cmp(&a.timestamp));
    Ok(events)
}

async fn fetch_resource_list<T: serde::de::DeserializeOwned>(
    client: &Client,
    namespace: &str,
    ar: &ApiResource,
    resource: &str,
) -> ResourceLoadState<Vec<T>> {
    let api: Api<DynamicObject> = Api::namespaced_with(client.clone(), namespace, ar);
    match request_with_timeout(api.list(&ListParams::default())).await {
        Ok(list) => {
            match serde_json::to_value(&list).and_then(serde_json::from_value::<K8sList<T>>) {
                Ok(parsed) => ResourceLoadState::Loaded(parsed.items),
                Err(e) => ResourceLoadState::Error(KubectlError::CommandFailed {
                    exit_code: None,
                    detail: format!("解析 {resource} JSON 失败: {e}"),
                }),
            }
        }
        Err(err) => match map_kube_error(&err, resource, "list") {
            KubectlError::PermissionDenied { detail, .. } => ResourceLoadState::Forbidden(detail),
            mapped => ResourceLoadState::Error(mapped),
        },
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ImportableCluster {
    pub context_name: String,
    pub cluster: String,
    pub user: String,
    pub server: Option<String>,
    pub default_namespace: Option<String>,
    pub is_current: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ParsedClusterConfig {
    pub context_name: String,
    pub server: String,
    pub auth_type: Option<String>,
    pub token: Option<String>,
    pub client_cert: Option<String>,
    pub client_key: Option<String>,
    pub ca_cert: Option<String>,
    pub insecure_skip_tls_verify: bool,
    pub default_namespace: Option<String>,
    pub yaml: String,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ClusterTestResult {
    pub server_version: Option<String>,
    pub latency_ms: u64,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "kebab-case")]
struct RawKubeConfig {
    current_context: Option<String>,
    #[serde(default)]
    clusters: Vec<RawNamedCluster>,
    #[serde(default)]
    contexts: Vec<RawNamedContext>,
    #[serde(default)]
    users: Vec<RawNamedUser>,
}

#[derive(Debug, Deserialize)]
struct RawNamedCluster {
    name: String,
    #[serde(default)]
    cluster: RawClusterEntry,
}

#[derive(Debug, Default, Deserialize)]
#[serde(rename_all = "kebab-case")]
struct RawClusterEntry {
    server: Option<String>,
    certificate_authority_data: Option<String>,
    #[serde(default)]
    insecure_skip_tls_verify: bool,
}

#[derive(Debug, Deserialize)]
struct RawNamedContext {
    name: String,
    context: RawContextEntry,
}

#[derive(Debug, Deserialize)]
struct RawContextEntry {
    #[serde(default)]
    cluster: String,
    #[serde(default)]
    user: String,
    namespace: Option<String>,
}

#[derive(Debug, Deserialize)]
struct RawNamedUser {
    name: String,
    #[serde(default)]
    user: RawUserEntry,
}

#[derive(Debug, Default, Deserialize)]
#[serde(rename_all = "kebab-case")]
struct RawUserEntry {
    token: Option<String>,
    client_certificate_data: Option<String>,
    client_key_data: Option<String>,
}

pub fn parse_single_kubeconfig_json(
    raw_json: &str,
    yaml: String,
) -> Result<ParsedClusterConfig, KubectlError> {
    let cfg: RawKubeConfig =
        serde_json::from_str(raw_json).map_err(|e| KubectlError::CommandFailed {
            exit_code: None,
            detail: format!("解析 kubeconfig JSON 失败: {e}"),
        })?;
    let current = cfg.current_context.unwrap_or_default();
    let ctx = cfg
        .contexts
        .iter()
        .find(|c| c.name == current)
        .or_else(|| cfg.contexts.first())
        .ok_or_else(|| KubectlError::CommandFailed {
            exit_code: None,
            detail: "kubeconfig 中未包含可用 Context".to_string(),
        })?;

    let cluster = cfg
        .clusters
        .iter()
        .find(|c| c.name == ctx.context.cluster)
        .or_else(|| cfg.clusters.first());
    let user = cfg
        .users
        .iter()
        .find(|u| u.name == ctx.context.user)
        .or_else(|| cfg.users.first());

    let token = user
        .and_then(|u| u.user.token.clone())
        .filter(|s| !s.trim().is_empty());
    let client_cert = user
        .and_then(|u| u.user.client_certificate_data.clone())
        .filter(|s| !s.trim().is_empty());
    let client_key = user
        .and_then(|u| u.user.client_key_data.clone())
        .filter(|s| !s.trim().is_empty());

    let auth_type = if token.is_some() {
        Some("token".to_string())
    } else if client_cert.is_some() && client_key.is_some() {
        Some("client_cert".to_string())
    } else {
        None
    };

    Ok(ParsedClusterConfig {
        context_name: ctx.name.clone(),
        server: cluster
            .and_then(|c| c.cluster.server.clone())
            .unwrap_or_default(),
        auth_type,
        token,
        client_cert,
        client_key,
        ca_cert: cluster
            .and_then(|c| c.cluster.certificate_authority_data.clone())
            .filter(|s| !s.trim().is_empty()),
        insecure_skip_tls_verify: cluster.is_some_and(|c| c.cluster.insecure_skip_tls_verify),
        default_namespace: ctx
            .context
            .namespace
            .clone()
            .filter(|s| !s.trim().is_empty()),
        yaml,
    })
}

pub fn parse_kubeconfig_importables(
    raw_json: &str,
) -> Result<Vec<ImportableCluster>, KubectlError> {
    let cfg: RawKubeConfig =
        serde_json::from_str(raw_json).map_err(|e| KubectlError::CommandFailed {
            exit_code: None,
            detail: format!("解析 kubeconfig JSON 失败: {e}"),
        })?;
    let current = cfg.current_context.unwrap_or_default();
    let servers: HashMap<String, String> = cfg
        .clusters
        .into_iter()
        .filter_map(|item| {
            item.cluster
                .server
                .filter(|s| !s.trim().is_empty())
                .map(|s| (item.name, s))
        })
        .collect();

    let mut list: Vec<ImportableCluster> = cfg
        .contexts
        .into_iter()
        .map(|item| {
            let server = servers.get(&item.context.cluster).cloned();
            ImportableCluster {
                is_current: item.name == current,
                context_name: item.name,
                cluster: item.context.cluster,
                user: item.context.user,
                server,
                default_namespace: item.context.namespace.filter(|s| !s.is_empty()),
            }
        })
        .collect();
    list.sort_by(|a, b| {
        b.is_current
            .cmp(&a.is_current)
            .then_with(|| a.context_name.cmp(&b.context_name))
    });
    Ok(list)
}

pub fn parse_kubeconfig_contexts(raw_json: &str) -> Result<Vec<KubeContext>, KubectlError> {
    let cfg: RawKubeConfig =
        serde_json::from_str(raw_json).map_err(|e| KubectlError::CommandFailed {
            exit_code: None,
            detail: format!("解析 kubeconfig JSON 失败: {e}"),
        })?;
    let current = cfg.current_context.unwrap_or_default();
    let mut contexts: Vec<KubeContext> = cfg
        .contexts
        .into_iter()
        .map(|item| KubeContext {
            is_current: item.name == current,
            name: item.name,
            cluster: item.context.cluster,
            user: item.context.user,
            default_namespace: item.context.namespace.filter(|s| !s.is_empty()),
        })
        .collect();
    contexts.sort_by(|a, b| a.name.cmp(&b.name));
    Ok(contexts)
}

pub fn validate_kubectl_path(path: &Path) -> bool {
    path.is_file()
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ManualClusterConfig {
    pub server: String,
    pub auth_type: String,
    pub token: Option<String>,
    pub client_cert: Option<String>,
    pub client_key: Option<String>,
    pub ca_cert: Option<String>,
    #[serde(default)]
    pub insecure_skip_tls_verify: bool,
    pub default_namespace: Option<String>,
}

pub fn build_kubeconfig_yaml(
    cluster_name: &str,
    config: &ManualClusterConfig,
) -> Result<String, String> {
    let server = config.server.trim();
    if !server.starts_with("http://") && !server.starts_with("https://") {
        return Err("API Server 地址须以 https:// 或 http:// 开头".into());
    }

    let safe_id: String = cluster_name
        .trim()
        .chars()
        .map(|c| {
            if c.is_ascii_alphanumeric() || c == '-' || c == '_' || c == '.' {
                c
            } else {
                '-'
            }
        })
        .collect();
    let safe_id = safe_id.trim_matches('-');
    let safe_id = if safe_id.is_empty() {
        "cluster"
    } else {
        safe_id
    };
    let user_id = format!("{safe_id}-user");

    let q = |val: &str| serde_json::to_string(val).unwrap_or_else(|_| format!("\"{val}\""));

    let mut yaml = String::new();
    yaml.push_str("apiVersion: v1\nkind: Config\n");
    yaml.push_str(&format!("current-context: {}\n", q(safe_id)));
    yaml.push_str("clusters:\n");
    yaml.push_str(&format!("  - name: {}\n    cluster:\n", q(safe_id)));
    yaml.push_str(&format!("      server: {}\n", q(server)));

    if config.insecure_skip_tls_verify {
        yaml.push_str("      insecure-skip-tls-verify: true\n");
    } else if let Some(ca) = config
        .ca_cert
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
    {
        let b64 = normalize_base64_pem(ca);
        yaml.push_str(&format!("      certificate-authority-data: {}\n", q(&b64)));
    }

    yaml.push_str("contexts:\n");
    yaml.push_str(&format!("  - name: {}\n    context:\n", q(safe_id)));
    yaml.push_str(&format!("      cluster: {}\n", q(safe_id)));
    yaml.push_str(&format!("      user: {}\n", q(&user_id)));
    let effective_ns = config
        .default_namespace
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .unwrap_or("default");
    yaml.push_str(&format!("      namespace: {}\n", q(effective_ns)));

    yaml.push_str("users:\n");
    yaml.push_str(&format!("  - name: {}\n    user:\n", q(&user_id)));
    match config.auth_type.trim() {
        "token" => {
            let token = config
                .token
                .as_deref()
                .map(str::trim)
                .filter(|s| !s.is_empty())
                .ok_or_else(|| "请输入 Bearer Token".to_string())?;
            yaml.push_str(&format!("      token: {}\n", q(token)));
        }
        "client_cert" => {
            let cert = config
                .client_cert
                .as_deref()
                .map(str::trim)
                .filter(|s| !s.is_empty())
                .ok_or_else(|| "请输入客户端证书（PEM 或 Base64）".to_string())?;
            let key = config
                .client_key
                .as_deref()
                .map(str::trim)
                .filter(|s| !s.is_empty())
                .ok_or_else(|| "请输入客户端私钥（PEM 或 Base64）".to_string())?;
            yaml.push_str(&format!(
                "      client-certificate-data: {}\n",
                q(&normalize_base64_pem(cert))
            ));
            yaml.push_str(&format!(
                "      client-key-data: {}\n",
                q(&normalize_base64_pem(key))
            ));
        }
        other => return Err(format!("不支持的认证方式：{other}")),
    }

    Ok(yaml)
}

fn normalize_base64_pem(raw: &str) -> String {
    let trimmed = raw.trim();
    if trimmed.contains("-----BEGIN") {
        encode_base64(trimmed.as_bytes())
    } else {
        let stripped: String = trimmed.chars().filter(|c| !c.is_whitespace()).collect();
        stripped
    }
}

pub async fn validate_kubeconfig_yaml(
    _binary_path: Option<&Path>,
    yaml: &str,
) -> Result<ImportableCluster, String> {
    Kubeconfig::from_yaml(yaml).map_err(|err| format!("YAML 解析失败：{err}"))?;
    let val: serde_json::Value =
        serde_yaml_ng::from_str(yaml).map_err(|err| format!("YAML 解析失败：{err}"))?;
    let raw_json = serde_json::to_string(&val).map_err(|err| format!("YAML 解析失败：{err}"))?;
    let clusters =
        parse_kubeconfig_importables(&raw_json).map_err(|err| format!("YAML 解析失败：{err}"))?;
    clusters
        .into_iter()
        .next()
        .ok_or_else(|| "此 kubeconfig YAML 中未包含任何可用 Context".to_string())
}

pub async fn inspect_yaml_parsed(
    _binary_path: Option<&Path>,
    yaml: &str,
) -> Result<ParsedClusterConfig, String> {
    Kubeconfig::from_yaml(yaml).map_err(|err| format!("YAML 解析失败：{err}"))?;
    let val: serde_json::Value =
        serde_yaml_ng::from_str(yaml).map_err(|err| format!("YAML 解析失败：{err}"))?;
    let raw_json = serde_json::to_string(&val).map_err(|err| format!("YAML 解析失败：{err}"))?;
    parse_single_kubeconfig_json(&raw_json, yaml.to_string()).map_err(|err| err.to_string())
}

pub async fn test_kubeconfig_connection(
    _binary_path: Option<&Path>,
    yaml: &str,
) -> Result<ClusterTestResult, String> {
    let client = build_kube_client_from_yaml(yaml, None)
        .await
        .map_err(|err| err.to_string())?;
    let started = std::time::Instant::now();
    let info = tokio::time::timeout(Duration::from_secs(12), client.apiserver_version())
        .await
        .map_err(|_| {
            KubectlError::NetworkUnreachable {
                detail: "连接集群 API Server 超时（12s）".to_string(),
            }
            .to_string()
        })?
        .map_err(|err| map_kube_error(&err, "cluster", "connect").to_string())?;
    let latency_ms = started.elapsed().as_millis() as u64;
    Ok(ClusterTestResult {
        server_version: Some(info.git_version),
        latency_ms,
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn filters_and_sorts_events_by_involved_uid() {
        let json = r#"{
          "items": [
            {
              "metadata": { "uid": "ev-1", "name": "e1" },
              "type": "Normal",
              "reason": "Scheduled",
              "message": "ok",
              "lastTimestamp": "2026-12-07T01:00:00Z",
              "involvedObject": { "kind": "Pod", "name": "p1", "uid": "pod-1" }
            },
            {
              "metadata": { "uid": "ev-2", "name": "e2" },
              "type": "Warning",
              "reason": "BackOff",
              "message": "crash",
              "lastTimestamp": "2026-12-07T02:00:00Z",
              "involvedObject": { "kind": "Pod", "name": "p1", "uid": "pod-1" }
            },
            {
              "metadata": { "uid": "ev-3", "name": "e3" },
              "type": "Warning",
              "reason": "Other",
              "message": "ignore",
              "lastTimestamp": "2026-12-07T03:00:00Z",
              "involvedObject": { "kind": "Pod", "name": "p2", "uid": "pod-other" }
            }
          ]
        }"#;

        let res = parse_and_filter_events(json, &["pod-1".to_string()]).unwrap();
        assert_eq!(res.len(), 2);
        assert_eq!(res[0].reason, "BackOff");
        assert_eq!(res[1].reason, "Scheduled");
    }

    #[test]
    fn parses_importable_clusters_with_server_and_current_first() {
        let json = r#"{
          "current-context": "prod",
          "clusters": [
            { "name": "dev-c", "cluster": { "server": "https://dev.example.com:6443" } },
            { "name": "prod-c", "cluster": { "server": "https://prod.example.com:6443" } }
          ],
          "contexts": [
            { "name": "dev", "context": { "cluster": "dev-c", "user": "dev-u", "namespace": "app" } },
            { "name": "prod", "context": { "cluster": "prod-c", "user": "prod-u" } }
          ]
        }"#;
        let items = parse_kubeconfig_importables(json).unwrap();
        assert_eq!(items.len(), 2);
        assert_eq!(items[0].context_name, "prod");
        assert!(items[0].is_current);
        assert_eq!(
            items[0].server.as_deref(),
            Some("https://prod.example.com:6443")
        );
        assert_eq!(items[1].context_name, "dev");
        assert_eq!(items[1].default_namespace.as_deref(), Some("app"));
    }

    #[test]
    fn builds_manual_kubeconfig_yaml_for_token_and_pem_cert() {
        let token_yaml = build_kubeconfig_yaml(
            "prod-cluster",
            &ManualClusterConfig {
                server: "https://10.0.0.1:6443".into(),
                auth_type: "token".into(),
                token: Some("sec-token".into()),
                client_cert: None,
                client_key: None,
                ca_cert: None,
                insecure_skip_tls_verify: true,
                default_namespace: Some("app".into()),
            },
        )
        .unwrap();
        assert!(token_yaml.contains("insecure-skip-tls-verify: true"));
        assert!(token_yaml.contains("token: \"sec-token\""));
        assert!(token_yaml.contains("namespace: \"app\""));

        let cert_yaml = build_kubeconfig_yaml(
            "cert-cluster",
            &ManualClusterConfig {
                server: "https://10.0.0.2:6443".into(),
                auth_type: "client_cert".into(),
                token: None,
                client_cert: Some(
                    "-----BEGIN CERTIFICATE-----\nABC\n-----END CERTIFICATE-----".into(),
                ),
                client_key: Some(
                    "-----BEGIN PRIVATE KEY-----\nXYZ\n-----END PRIVATE KEY-----".into(),
                ),
                ca_cert: Some("-----BEGIN CERTIFICATE-----\nCA\n-----END CERTIFICATE-----".into()),
                insecure_skip_tls_verify: false,
                default_namespace: None,
            },
        )
        .unwrap();
        assert!(cert_yaml.contains("certificate-authority-data:"));
        assert!(cert_yaml.contains("client-certificate-data:"));
        assert!(cert_yaml.contains("client-key-data:"));
        assert!(cert_yaml.contains("namespace: \"default\""));
        assert!(!cert_yaml.contains("-----BEGIN"));
    }

    #[test]
    fn parses_single_kubeconfig_json_for_manual_form_prefill() {
        let json = r#"{
          "current-context": "prod",
          "clusters": [
            {
              "name": "prod-c",
              "cluster": {
                "server": "https://prod.example.com:6443",
                "certificate-authority-data": "Q0E="
              }
            }
          ],
          "contexts": [
            {
              "name": "prod",
              "context": { "cluster": "prod-c", "user": "prod-u", "namespace": "ops" }
            }
          ],
          "users": [
            {
              "name": "prod-u",
              "user": { "client-certificate-data": "Q0VSVA==", "client-key-data": "S0VZ" }
            }
          ]
        }"#;
        let parsed = parse_single_kubeconfig_json(json, "apiVersion: v1".into()).unwrap();
        assert_eq!(parsed.context_name, "prod");
        assert_eq!(parsed.server, "https://prod.example.com:6443");
        assert_eq!(parsed.auth_type.as_deref(), Some("client_cert"));
        assert_eq!(parsed.client_cert.as_deref(), Some("Q0VSVA=="));
        assert_eq!(parsed.client_key.as_deref(), Some("S0VZ"));
        assert_eq!(parsed.ca_cert.as_deref(), Some("Q0E="));
        assert_eq!(parsed.default_namespace.as_deref(), Some("ops"));
    }
}
