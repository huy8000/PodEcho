use std::future::Future;
use std::path::Path;
use std::pin::Pin;
use std::time::Duration;

use serde::Deserialize;

use crate::env::{EnvironmentStatus, check_environment_status, resolve_environment};
use crate::k8s::models::{
    K8sDeployment, K8sJob, K8sList, K8sPod, K8sReplicaSet, K8sStatefulSet, KubeContext,
    NamespaceListResult, NamespaceResourcesSnapshot, ResourceLoadState,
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
