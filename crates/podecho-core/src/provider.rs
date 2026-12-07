use std::collections::HashSet;
use std::future::Future;
use std::path::Path;
use std::pin::Pin;
use std::time::Duration;

use serde::Deserialize;

use crate::env::{EnvironmentStatus, check_environment_status, resolve_environment};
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
    pub custom_kubectl_path: Option<std::path::PathBuf>,
}

impl KubectlProvider {
    pub fn new(custom_kubectl_path: Option<std::path::PathBuf>) -> Self {
        Self {
            custom_kubectl_path,
        }
    }
}

impl ClusterProvider for KubectlProvider {
    fn check_environment<'a>(&'a self) -> BoxFuture<'a, EnvironmentStatus> {
        Box::pin(async move { check_environment_status(self.custom_kubectl_path.as_deref()).await })
    }

    fn list_contexts<'a>(&'a self) -> BoxFuture<'a, Result<Vec<KubeContext>, KubectlError>> {
        Box::pin(async move {
            let env = resolve_environment(self.custom_kubectl_path.as_deref()).await?;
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
            let env = resolve_environment(self.custom_kubectl_path.as_deref()).await?;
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
            let env = resolve_environment(self.custom_kubectl_path.as_deref()).await?;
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
            let env = resolve_environment(self.custom_kubectl_path.as_deref()).await?;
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
            let env = resolve_environment(self.custom_kubectl_path.as_deref()).await?;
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

#[derive(Debug, Deserialize)]
#[serde(rename_all = "kebab-case")]
struct RawKubeConfig {
    current_context: Option<String>,
    #[serde(default)]
    contexts: Vec<RawNamedContext>,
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
}
