use std::collections::{HashMap, HashSet};
use std::future::Future;
use std::path::Path;
use std::pin::Pin;
use std::time::Duration;

use serde::{Deserialize, Serialize};

use crate::env::{
    EnvironmentStatus, KubectlOptions, check_environment_status, resolve_environment,
};
use crate::k8s::models::{
    K8sDeployment, K8sEventItem, K8sJob, K8sList, K8sPod, K8sRawEvent, K8sRawService,
    K8sReplicaSet, K8sServiceItem, K8sStatefulSet, KubeContext, NamespaceListResult,
    NamespaceResourcesSnapshot, ResourceLoadState, ServicePortInfo,
};
use crate::k8s::ownership::resolve_ownership;
use crate::kubectl::error::KubectlError;
use crate::kubectl::executor::{KubectlTarget, run_command};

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
        let env = resolve_environment(&self.options).await?;
        let raw = run_command(
            &env,
            None,
            &["config", "view", "-o", "json"],
            Duration::from_secs(6),
            "kubeconfig",
            "view",
        )
        .await?;
        parse_kubeconfig_importables(&raw)
    }

    pub async fn export_minified_kubeconfig(
        &self,
        context_name: &str,
    ) -> Result<String, KubectlError> {
        let env = resolve_environment(&self.options).await?;
        let target = KubectlTarget::cluster_scoped(context_name);
        run_command(
            &env,
            Some(&target),
            &["config", "view", "--raw", "--flatten", "--minify"],
            Duration::from_secs(10),
            "kubeconfig",
            "view",
        )
        .await
    }

    pub async fn export_parsed_kubeconfig(
        &self,
        context_name: &str,
    ) -> Result<ParsedClusterConfig, KubectlError> {
        let env = resolve_environment(&self.options).await?;
        let target = KubectlTarget::cluster_scoped(context_name);
        let (yaml, raw_json) = tokio::try_join!(
            run_command(
                &env,
                Some(&target),
                &["config", "view", "--raw", "--flatten", "--minify"],
                Duration::from_secs(10),
                "kubeconfig",
                "view",
            ),
            run_command(
                &env,
                Some(&target),
                &["config", "view", "--raw", "--flatten", "--minify", "-o", "json"],
                Duration::from_secs(10),
                "kubeconfig",
                "view",
            )
        )?;
        parse_single_kubeconfig_json(&raw_json, yaml)
    }
}

impl ClusterProvider for KubectlProvider {
    fn check_environment<'a>(&'a self) -> BoxFuture<'a, EnvironmentStatus> {
        Box::pin(async move { check_environment_status(&self.options).await })
    }

    fn list_contexts<'a>(&'a self) -> BoxFuture<'a, Result<Vec<KubeContext>, KubectlError>> {
        Box::pin(async move {
            let env = resolve_environment(&self.options).await?;
            let raw = run_command(
                &env,
                None,
                &["config", "view", "-o", "json"],
                Duration::from_secs(6),
                "kubeconfig",
                "view",
            )
            .await?;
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
            let env = resolve_environment(&self.options).await?;
            let target = KubectlTarget::cluster_scoped(context);
            match run_command(
                &env,
                Some(&target),
                &["get", "namespaces", "-o", "json"],
                Duration::from_secs(12),
                "namespaces",
                "list",
            )
            .await
            {
                Ok(raw) => {
                    let parsed: K8sList<NsItem> =
                        serde_json::from_str(&raw).map_err(|e| KubectlError::CommandFailed {
                            exit_code: None,
                            detail: format!("解析命名空间 JSON 失败: {e}"),
                        })?;
                    let mut names: Vec<String> =
                        parsed.items.into_iter().map(|i| i.metadata.name).collect();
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
                Err(KubectlError::PermissionDenied { .. }) => {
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
                Err(e) => Err(e),
            }
        })
    }

    fn list_namespace_resources<'a>(
        &'a self,
        context: &'a str,
        namespace: &'a str,
    ) -> BoxFuture<'a, Result<NamespaceResourcesSnapshot, KubectlError>> {
        Box::pin(async move {
            let env = resolve_environment(&self.options).await?;
            let target = KubectlTarget::namespaced(context, namespace);
            let timeout = Duration::from_secs(15);

            let (deploys, stss, jobs, rss, pods) = tokio::join!(
                fetch_resource_list::<K8sDeployment>(&env, &target, "deployments", timeout),
                fetch_resource_list::<K8sStatefulSet>(&env, &target, "statefulsets", timeout),
                fetch_resource_list::<K8sJob>(&env, &target, "jobs", timeout),
                fetch_resource_list::<K8sReplicaSet>(&env, &target, "replicasets", timeout),
                fetch_resource_list::<K8sPod>(&env, &target, "pods", timeout),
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
            let env = resolve_environment(&self.options).await?;
            let target = KubectlTarget::namespaced(context, namespace);
            match run_command(
                &env,
                Some(&target),
                &["get", "events", "-o", "json"],
                Duration::from_secs(12),
                "events",
                "list",
            )
            .await
            {
                Ok(raw) => match parse_and_filter_events(&raw, involved_uids) {
                    Ok(events) => Ok(ResourceLoadState::Loaded(events)),
                    Err(err) => Ok(ResourceLoadState::Error(err)),
                },
                Err(KubectlError::PermissionDenied { detail, .. }) => {
                    Ok(ResourceLoadState::Forbidden(detail))
                }
                Err(err) => Ok(ResourceLoadState::Error(err)),
            }
        })
    }

    fn list_services<'a>(
        &'a self,
        context: &'a str,
        namespace: &'a str,
    ) -> BoxFuture<'a, Result<ResourceLoadState<Vec<K8sServiceItem>>, KubectlError>> {
        Box::pin(async move {
            let env = resolve_environment(&self.options).await?;
            let target = KubectlTarget::namespaced(context, namespace);
            match run_command(
                &env,
                Some(&target),
                &["get", "services", "-o", "json"],
                Duration::from_secs(10),
                "services",
                "list",
            )
            .await
            {
                Ok(raw) => match serde_json::from_str::<K8sList<K8sRawService>>(&raw) {
                    Ok(list) => {
                        let mut services: Vec<K8sServiceItem> = list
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
                Err(KubectlError::PermissionDenied { detail, .. }) => {
                    Ok(ResourceLoadState::Forbidden(detail))
                }
                Err(err) => Ok(ResourceLoadState::Error(err)),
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

            let count = ev
                .series
                .and_then(|s| s.count)
                .or(ev.count)
                .unwrap_or(1);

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
    env: &crate::env::ResolvedEnv,
    target: &KubectlTarget,
    resource: &str,
    timeout: Duration,
) -> ResourceLoadState<Vec<T>> {
    match run_command(
        env,
        Some(target),
        &["get", resource, "-o", "json"],
        timeout,
        resource,
        "list",
    )
    .await
    {
        Ok(raw) => match serde_json::from_str::<K8sList<T>>(&raw) {
            Ok(list) => ResourceLoadState::Loaded(list.items),
            Err(e) => ResourceLoadState::Error(KubectlError::CommandFailed {
                exit_code: None,
                detail: format!("解析 {resource} JSON 失败: {e}"),
            }),
        },
        Err(KubectlError::PermissionDenied { detail, .. }) => ResourceLoadState::Forbidden(detail),
        Err(err) => ResourceLoadState::Error(err),
    }
}

#[derive(Debug, Deserialize)]
struct NsItem {
    metadata: NsMeta,
}

#[derive(Debug, Deserialize)]
struct NsMeta {
    name: String,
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
        default_namespace: ctx.context.namespace.clone().filter(|s| !s.trim().is_empty()),
        yaml,
    })
}

pub fn parse_kubeconfig_importables(raw_json: &str) -> Result<Vec<ImportableCluster>, KubectlError> {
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
    } else if let Some(ca) = config.ca_cert.as_deref().map(str::trim).filter(|s| !s.is_empty()) {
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

fn encode_base64(bytes: &[u8]) -> String {
    const TABLE: &[u8; 64] = b"ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
    let mut out = String::with_capacity(bytes.len().div_ceil(3) * 4);
    for chunk in bytes.chunks(3) {
        let b0 = chunk[0] as u32;
        let b1 = if chunk.len() > 1 { chunk[1] as u32 } else { 0 };
        let b2 = if chunk.len() > 2 { chunk[2] as u32 } else { 0 };
        let triple = (b0 << 16) | (b1 << 8) | b2;
        out.push(TABLE[((triple >> 18) & 0x3F) as usize] as char);
        out.push(TABLE[((triple >> 12) & 0x3F) as usize] as char);
        out.push(if chunk.len() > 1 {
            TABLE[((triple >> 6) & 0x3F) as usize] as char
        } else {
            '='
        });
        out.push(if chunk.len() > 2 {
            TABLE[(triple & 0x3F) as usize] as char
        } else {
            '='
        });
    }
    out
}

pub async fn validate_kubeconfig_yaml(
    binary_path: Option<&Path>,
    yaml: &str,
) -> Result<ImportableCluster, String> {
    use std::io::Write;
    let mut tmp =
        tempfile::NamedTempFile::new().map_err(|e| format!("创建临时校验文件失败: {e}"))?;
    tmp.write_all(yaml.as_bytes())
        .map_err(|e| format!("写入临时校验文件失败: {e}"))?;
    let provider = KubectlProvider::new(KubectlOptions {
        binary_path: binary_path.map(Path::to_path_buf),
        kubeconfig_path: Some(tmp.path().to_path_buf()),
    });
    let clusters = provider
        .list_importable_clusters()
        .await
        .map_err(|err| format!("YAML 解析失败：{err}"))?;
    clusters
        .into_iter()
        .next()
        .ok_or_else(|| "此 kubeconfig YAML 中未包含任何可用 Context".to_string())
}

pub async fn inspect_yaml_parsed(
    binary_path: Option<&Path>,
    yaml: &str,
) -> Result<ParsedClusterConfig, String> {
    use std::io::Write;
    let mut tmp =
        tempfile::NamedTempFile::new().map_err(|e| format!("创建临时校验文件失败: {e}"))?;
    tmp.write_all(yaml.as_bytes())
        .map_err(|e| format!("写入临时校验文件失败: {e}"))?;
    let options = KubectlOptions {
        binary_path: binary_path.map(Path::to_path_buf),
        kubeconfig_path: Some(tmp.path().to_path_buf()),
    };
    let env = resolve_environment(&options)
        .await
        .map_err(|err| err.to_string())?;
    let raw_json = run_command(
        &env,
        None,
        &["config", "view", "--raw", "--flatten", "--minify", "-o", "json"],
        Duration::from_secs(6),
        "kubeconfig",
        "view",
    )
    .await
    .map_err(|err| format!("YAML 解析失败：{err}"))?;
    parse_single_kubeconfig_json(&raw_json, yaml.to_string()).map_err(|err| err.to_string())
}

pub async fn test_kubeconfig_connection(
    binary_path: Option<&Path>,
    yaml: &str,
) -> Result<ClusterTestResult, String> {
    use std::io::Write;
    let mut tmp =
        tempfile::NamedTempFile::new().map_err(|e| format!("创建临时校验文件失败: {e}"))?;
    tmp.write_all(yaml.as_bytes())
        .map_err(|e| format!("写入临时校验文件失败: {e}"))?;
    let options = KubectlOptions {
        binary_path: binary_path.map(Path::to_path_buf),
        kubeconfig_path: Some(tmp.path().to_path_buf()),
    };
    let env = resolve_environment(&options)
        .await
        .map_err(|err| err.to_string())?;
    let started = std::time::Instant::now();
    let raw = run_command(
        &env,
        None,
        &["version", "-o", "json"],
        Duration::from_secs(8),
        "cluster",
        "connect",
    )
    .await
    .map_err(|err| err.to_string())?;
    let latency_ms = started.elapsed().as_millis() as u64;
    let parsed: serde_json::Value = serde_json::from_str(&raw).unwrap_or_default();
    let server_version = parsed
        .get("serverVersion")
        .and_then(|sv| sv.get("gitVersion"))
        .and_then(|v| v.as_str())
        .map(|s| s.to_string());
    Ok(ClusterTestResult {
        server_version,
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
        assert_eq!(items[0].server.as_deref(), Some("https://prod.example.com:6443"));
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
                client_cert: Some("-----BEGIN CERTIFICATE-----\nABC\n-----END CERTIFICATE-----".into()),
                client_key: Some("-----BEGIN PRIVATE KEY-----\nXYZ\n-----END PRIVATE KEY-----".into()),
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
