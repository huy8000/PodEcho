use std::path::PathBuf;
use std::process::Stdio;
use std::sync::Arc;

use font_kit::source::SystemSource;
use podecho_core::env::{EnvironmentStatus, KubectlOptions};
use podecho_core::k8s::diagnostics::{
    DiagnosticBundleRequest, DiagnosticBundleResult, build_diagnostic_bundle_zip,
};
use podecho_core::k8s::discovery::{
    ApiResourceDescriptor, DiscoverySnapshot, discover_api_resources as core_discover_api_resources,
};
use podecho_core::k8s::dynamic::{
    DynamicResourceListResult,
    describe_dynamic_resource_with_client as core_describe_dynamic_resource_with_client,
    get_dynamic_resource_yaml as core_get_dynamic_resource_yaml,
    list_dynamic_resources as core_list_dynamic_resources,
};
use podecho_core::k8s::inspect::{
    InspectResourceKind, ResourceDescribeResult, ResourceYamlResult,
    describe_resource as core_describe_resource, get_resource_yaml as core_get_resource_yaml,
};
use podecho_core::k8s::metrics::{
    MetricsResult, NodeMetricItem, PodMetricItem, fetch_node_metrics, fetch_pod_metrics,
};
use podecho_core::k8s::models::{
    ContextWindowResult, CopySelectionResult, K8sEventItem, K8sServiceItem, KubeContext,
    LogFilterCriteria, LogSourceTarget, LogStreamEvent, LogStreamRequest, NamespaceListResult,
    NamespaceResourcesSnapshot, PinnedTarget, PortForwardEntry, PortForwardRequest,
    PortProbeResult, ResourceLoadState, RestartPermissionStatus, RolloutProgressEvent,
    SavedPortForwardRule,
};
use podecho_core::k8s::network::{NamespaceNetworkTopology, fetch_namespace_network_topology};
use podecho_core::k8s::port_forward::{
    PortForwardManager, probe_local_port as core_probe_local_port,
};
use podecho_core::k8s::rollout::{
    RolloutTracker, check_deployment_restart_permission as core_check_restart_permission,
    check_pod_delete_permission as core_check_pod_delete_permission,
    delete_pod_for_restart as core_delete_pod_for_restart,
};
use podecho_core::k8s::search::{
    ClusterSearchItem, ConnectedClusterInfo, GlobalSearchResult, SearchScope,
    filter_and_rank_search_items, warm_cluster_search_index,
};
use podecho_core::k8s::session::{ClusterSession, ClusterSessionPool};
use podecho_core::k8s::terminal::{TerminalEvent, TerminalManager, TerminalStartRequest};
use podecho_core::k8s::watcher::{DynamicWatchEvent, ResourceWatchEvent, ResourceWatchManager};
use podecho_core::kubectl::error::KubectlError;
use podecho_core::logging::coordinator::LogStreamManager;
use podecho_core::provider::{ClusterProvider, KubectlProvider};
use podecho_core::state::{
    AppPreferences, default_preferences_path, load_preferences, save_preferences,
};
use tauri::ipc::Channel;
use tauri::{State, WebviewWindow};
use tauri_plugin_dialog::DialogExt;
use tokio::io::AsyncWriteExt;
use tokio::process::Command;
use tokio::sync::{Mutex, RwLock, RwLockReadGuard};

#[tauri::command]
pub async fn list_system_font_families() -> Result<Vec<String>, String> {
    tauri::async_runtime::spawn_blocking(|| {
        SystemSource::new()
            .all_families()
            .map_err(|error| error.to_string())
    })
    .await
    .map_err(|error| error.to_string())?
}

pub struct AppState {
    pub prefs: Mutex<AppPreferences>,
    pub(crate) source_lock: RwLock<()>,
    pub prefs_path: Option<PathBuf>,
    pub stream_manager: Arc<LogStreamManager>,
    pub rollout_tracker: Arc<RolloutTracker>,
    pub port_forward_manager: Arc<PortForwardManager>,
    pub terminal_manager: Arc<TerminalManager>,
    pub session_pool: Arc<ClusterSessionPool>,
    pub watch_manager: Arc<ResourceWatchManager>,
}

impl AppState {
    pub fn new() -> Self {
        let prefs_path = default_preferences_path();
        let prefs = prefs_path
            .as_deref()
            .map(load_preferences)
            .unwrap_or_default();
        Self {
            prefs: Mutex::new(prefs),
            source_lock: RwLock::new(()),
            prefs_path,
            stream_manager: Arc::new(LogStreamManager::new()),
            rollout_tracker: Arc::new(RolloutTracker::new()),
            port_forward_manager: Arc::new(PortForwardManager::new()),
            terminal_manager: Arc::new(TerminalManager::new()),
            session_pool: Arc::new(ClusterSessionPool::new()),
            watch_manager: Arc::new(ResourceWatchManager::new()),
        }
    }

    pub(crate) async fn session_for_source(
        &self,
        source_id: Option<u64>,
        context: &str,
    ) -> Result<Arc<ClusterSession>, KubectlError> {
        let _guard = self.source_guard(source_id).await?;
        let (sid, cluster_name, path) = {
            let prefs = self.prefs.lock().await;
            let sid = source_id.ok_or_else(|| KubectlError::CommandFailed {
                exit_code: None,
                detail: "尚未选择集群配置".into(),
            })?;
            let profile = prefs
                .active_profile()
                .ok_or_else(|| KubectlError::CommandFailed {
                    exit_code: None,
                    detail: "找不到当前激活的集群配置".into(),
                })?;
            (sid, profile.name.clone(), PathBuf::from(&profile.path))
        };
        self.session_pool
            .get_or_connect(sid, &cluster_name, &path, context)
            .await
    }

    async fn provider(&self) -> KubectlProvider {
        KubectlProvider::new(self.kubectl_options().await)
    }

    async fn provider_for_source(
        &self,
        source_id: Option<u64>,
    ) -> Result<KubectlProvider, KubectlError> {
        let _source = self.source_guard(source_id).await?;
        Ok(self.provider().await)
    }

    async fn kubectl_options(&self) -> KubectlOptions {
        let prefs = self.prefs.lock().await;
        KubectlOptions {
            binary_path: prefs.custom_kubectl_path.as_ref().map(PathBuf::from),
            kubeconfig_path: prefs.active_kubeconfig_path(),
        }
    }

    async fn source_guard(
        &self,
        source_id: Option<u64>,
    ) -> Result<RwLockReadGuard<'_, ()>, KubectlError> {
        let guard = self.source_lock.read().await;
        let prefs = self.prefs.lock().await;
        if source_id.is_none() || prefs.active_kubeconfig_id.is_none() {
            return Err(KubectlError::CommandFailed {
                exit_code: None,
                detail: "尚未选择集群配置，请先添加或导入集群".into(),
            });
        }
        if prefs.active_kubeconfig_id != source_id {
            return Err(KubectlError::CommandFailed {
                exit_code: None,
                detail: "集群配置已切换，请从当前配置重试".into(),
            });
        }
        if prefs.active_kubeconfig_path().is_none() {
            return Err(KubectlError::CommandFailed {
                exit_code: None,
                detail: "找不到正在使用的集群配置，请在设置中重新选择".into(),
            });
        }
        Ok(guard)
    }

    pub(crate) async fn ensure_writable(
        &self,
        source_id: Option<u64>,
        action: &str,
    ) -> Result<RwLockReadGuard<'_, ()>, KubectlError> {
        let guard = self.source_guard(source_id).await?;
        let prefs = self.prefs.lock().await;
        check_writable_policy(&prefs, action)?;
        Ok(guard)
    }

    pub(crate) async fn ensure_port_forward_allowed(
        &self,
        source_id: Option<u64>,
    ) -> Result<RwLockReadGuard<'_, ()>, KubectlError> {
        let guard = self.source_guard(source_id).await?;
        let prefs = self.prefs.lock().await;
        check_port_forward_policy(&prefs)?;
        Ok(guard)
    }

    pub(crate) async fn is_active_read_only(&self) -> bool {
        self.prefs
            .lock()
            .await
            .active_profile()
            .is_some_and(|p| p.read_only)
    }

    pub(crate) fn prefs_path_required(&self) -> Result<&PathBuf, String> {
        self.prefs_path
            .as_ref()
            .ok_or_else(|| "无法定位应用配置目录".to_string())
    }

    pub(crate) fn persist(&self, prefs: &AppPreferences) -> Result<(), String> {
        let path = self.prefs_path_required()?;
        save_preferences(path, prefs)
    }
}

impl Default for AppState {
    fn default() -> Self {
        Self::new()
    }
}

#[tauri::command]
pub async fn check_environment(state: State<'_, AppState>) -> Result<EnvironmentStatus, String> {
    let provider = state.provider().await;
    Ok(provider.check_environment().await)
}

#[tauri::command]
pub async fn set_kubectl_path(
    state: State<'_, AppState>,
    path: Option<String>,
) -> Result<EnvironmentStatus, String> {
    let _source = state.source_lock.read().await;
    let cleaned = path.map(|p| p.trim().to_string()).filter(|p| !p.is_empty());
    {
        let mut prefs = state.prefs.lock().await;
        let mut next = prefs.clone();
        next.custom_kubectl_path = cleaned;
        state.persist(&next)?;
        *prefs = next;
    }
    let provider = state.provider().await;
    Ok(provider.check_environment().await)
}

#[tauri::command]
pub async fn get_preferences(state: State<'_, AppState>) -> Result<AppPreferences, String> {
    Ok(state.prefs.lock().await.frontend_view())
}

#[tauri::command]
pub async fn save_last_selection(
    state: State<'_, AppState>,
    source_id: Option<u64>,
    context: String,
    namespace: Option<String>,
) -> Result<(), String> {
    let _source = state
        .source_guard(source_id)
        .await
        .map_err(|error| error.to_string())?;
    let mut prefs = state.prefs.lock().await;
    prefs.cluster.last_context = Some(context.clone());
    if let Some(ns) = namespace
        && !ns.is_empty()
    {
        prefs.cluster.last_namespace_by_context.insert(context, ns);
    }
    state.persist(&prefs)?;
    Ok(())
}

#[tauri::command]
pub async fn add_custom_namespace(
    state: State<'_, AppState>,
    source_id: Option<u64>,
    context: String,
    namespace: String,
) -> Result<Vec<String>, String> {
    let _source = state
        .source_guard(source_id)
        .await
        .map_err(|error| error.to_string())?;
    let ns = namespace.trim().to_string();
    if ns.is_empty() {
        return Err("命名空间名称不能为空".to_string());
    }
    let mut prefs = state.prefs.lock().await;
    let list = prefs
        .cluster
        .custom_namespaces_by_context
        .entry(context)
        .or_default();
    if !list.contains(&ns) {
        list.push(ns);
        list.sort();
    }
    let result = list.clone();
    state.persist(&prefs)?;
    Ok(result)
}

#[tauri::command]
pub async fn list_contexts(
    state: State<'_, AppState>,
    source_id: Option<u64>,
) -> Result<Vec<KubeContext>, KubectlError> {
    let provider = state.provider_for_source(source_id).await?;
    provider.list_contexts().await
}

#[tauri::command]
pub async fn list_namespaces(
    state: State<'_, AppState>,
    source_id: Option<u64>,
    context: String,
    default_ns: Option<String>,
) -> Result<NamespaceListResult, KubectlError> {
    let _source = state.source_guard(source_id).await?;
    let custom = state
        .prefs
        .lock()
        .await
        .cluster
        .custom_namespaces_by_context
        .get(&context)
        .cloned()
        .unwrap_or_default();
    let provider = state.provider().await;
    drop(_source);
    provider
        .list_namespaces(&context, default_ns.as_deref(), &custom)
        .await
}

#[tauri::command]
pub async fn list_resources(
    state: State<'_, AppState>,
    source_id: Option<u64>,
    context: String,
    namespace: String,
) -> Result<NamespaceResourcesSnapshot, KubectlError> {
    let provider = state.provider_for_source(source_id).await?;
    provider
        .list_namespace_resources(&context, &namespace)
        .await
}

#[tauri::command]
pub async fn list_target_events(
    state: State<'_, AppState>,
    source_id: Option<u64>,
    context: String,
    namespace: String,
    involved_uids: Vec<String>,
) -> Result<ResourceLoadState<Vec<K8sEventItem>>, KubectlError> {
    let provider = state.provider_for_source(source_id).await?;
    provider
        .list_target_events(&context, &namespace, &involved_uids)
        .await
}

#[allow(clippy::too_many_arguments)]
#[tauri::command]
pub async fn get_resource_yaml(
    state: State<'_, AppState>,
    source_id: Option<u64>,
    context: String,
    namespace: String,
    kind: String,
    name: String,
    reveal_secrets: Option<bool>,
    hide_managed_fields: Option<bool>,
) -> Result<ResourceYamlResult, KubectlError> {
    let _source = state.source_guard(source_id).await?;
    let options = state.kubectl_options().await;
    drop(_source);
    let parsed_kind = InspectResourceKind::parse(&kind)?;
    core_get_resource_yaml(
        &options,
        &context,
        &namespace,
        parsed_kind,
        &name,
        reveal_secrets.unwrap_or(false),
        hide_managed_fields.unwrap_or(true),
    )
    .await
}

#[tauri::command]
pub async fn describe_resource(
    state: State<'_, AppState>,
    source_id: Option<u64>,
    context: String,
    namespace: String,
    kind: String,
    name: String,
) -> Result<ResourceDescribeResult, KubectlError> {
    let _source = state.source_guard(source_id).await?;
    let options = state.kubectl_options().await;
    drop(_source);
    let parsed_kind = InspectResourceKind::parse(&kind)?;
    core_describe_resource(&options, &context, &namespace, parsed_kind, &name).await
}

#[allow(clippy::too_many_arguments)]
#[tauri::command]
pub async fn start_log_stream(
    state: State<'_, AppState>,
    source_id: Option<u64>,
    context: String,
    namespace: String,
    targets: Vec<LogSourceTarget>,
    tail_lines: Option<u32>,
    previous: Option<bool>,
    since_seconds: Option<u64>,
    since_time: Option<String>,
    resume_buffer_id: Option<u64>,
    after_log_id: Option<u64>,
    on_event: Channel<LogStreamEvent>,
) -> Result<u64, String> {
    let _source = state
        .source_guard(source_id)
        .await
        .map_err(|error| error.to_string())?;
    let options = state.kubectl_options().await;
    let is_previous = previous.unwrap_or(false);
    let default_tail = if is_previous { 2000 } else { 500 };

    let request = LogStreamRequest {
        source_id,
        context,
        namespace,
        targets,
        tail_lines: tail_lines.unwrap_or(default_tail),
        previous: is_previous,
        since_seconds,
        since_time,
        resume_buffer_id,
        after_log_id,
    };

    let session_id = state
        .stream_manager
        .start_log_session(options, request, move |event| {
            let _ = on_event.send(event);
        })
        .await;
    Ok(session_id)
}

#[tauri::command]
pub async fn stop_log_stream(
    state: State<'_, AppState>,
    source_id: Option<u64>,
) -> Result<(), String> {
    let _source = state
        .source_guard(source_id)
        .await
        .map_err(|error| error.to_string())?;
    state.stream_manager.stop().await;
    Ok(())
}

#[tauri::command]
pub async fn copy_log_selection(
    state: State<'_, AppState>,
    source_id: Option<u64>,
    buffer_id: u64,
    start_id: u64,
    end_id: u64,
    criteria: LogFilterCriteria,
    include_source: bool,
) -> Result<CopySelectionResult, String> {
    let _source = state
        .source_guard(source_id)
        .await
        .map_err(|error| error.to_string())?;
    let (text, result) = state
        .stream_manager
        .extract_selection(
            source_id,
            buffer_id,
            start_id,
            end_id,
            &criteria,
            include_source,
        )
        .await
        .ok_or_else(|| "日志缓存已释放，请重新打开日志".to_string())?;

    if result.line_count == 0 {
        return Ok(result);
    }

    write_to_clipboard(&text).await?;
    Ok(result)
}

#[tauri::command]
pub async fn get_log_context_window(
    state: State<'_, AppState>,
    source_id: Option<u64>,
    buffer_id: u64,
    anchor_id: u64,
    radius: Option<usize>,
) -> Result<Option<ContextWindowResult>, String> {
    let _source = state
        .source_guard(source_id)
        .await
        .map_err(|error| error.to_string())?;
    Ok(state
        .stream_manager
        .get_same_container_context(source_id, buffer_id, anchor_id, radius.unwrap_or(20))
        .await)
}

#[tauri::command]
pub async fn save_exclude_terms(
    state: State<'_, AppState>,
    source_id: Option<u64>,
    target_key: String,
    terms: Vec<String>,
) -> Result<(), String> {
    let _source = state
        .source_guard(source_id)
        .await
        .map_err(|error| error.to_string())?;
    let mut prefs = state.prefs.lock().await;
    if terms.is_empty() {
        prefs.cluster.exclude_terms_by_target.remove(&target_key);
    } else {
        prefs
            .cluster
            .exclude_terms_by_target
            .insert(target_key, terms);
    }
    state.persist(&prefs)?;
    Ok(())
}

#[tauri::command]
pub async fn copy_plain_text(text: String) -> Result<(), String> {
    write_to_clipboard(&text).await
}

#[tauri::command]
pub async fn check_deployment_restart_permission(
    state: State<'_, AppState>,
    source_id: Option<u64>,
    context: String,
    namespace: String,
    deployment_name: String,
) -> Result<RestartPermissionStatus, String> {
    let _source = state
        .source_guard(source_id)
        .await
        .map_err(|error| error.to_string())?;
    if state.is_active_read_only().await {
        return Ok(RestartPermissionStatus {
            allowed: false,
            reason: Some("当前集群处于只读模式，已禁止变更操作".into()),
            degraded: false,
        });
    }
    let options = state.kubectl_options().await;
    drop(_source);
    Ok(core_check_restart_permission(&options, &context, &namespace, &deployment_name).await)
}

#[allow(clippy::too_many_arguments)]
#[tauri::command]
pub async fn trigger_deployment_rollout_restart(
    state: State<'_, AppState>,
    source_id: Option<u64>,
    context: String,
    namespace: String,
    deployment_name: String,
    container_filter: Option<String>,
    on_progress: Channel<RolloutProgressEvent>,
) -> Result<u64, KubectlError> {
    let _source = state
        .ensure_writable(source_id, "滚动重启 Deployment")
        .await?;
    let options = state.kubectl_options().await;
    drop(_source);
    let stream_manager = Arc::clone(&state.stream_manager);
    state
        .rollout_tracker
        .trigger_and_track(
            options,
            context,
            namespace,
            deployment_name,
            container_filter,
            stream_manager,
            move |ev| {
                let _ = on_progress.send(ev);
            },
        )
        .await
}

#[tauri::command]
pub async fn cancel_rollout_tracking(
    state: State<'_, AppState>,
    source_id: Option<u64>,
) -> Result<(), String> {
    let _source = state
        .source_guard(source_id)
        .await
        .map_err(|error| error.to_string())?;
    state.rollout_tracker.stop().await;
    state.stream_manager.set_rollout_guard(false).await;
    Ok(())
}

#[tauri::command]
pub async fn check_pod_delete_permission(
    state: State<'_, AppState>,
    source_id: Option<u64>,
    context: String,
    namespace: String,
    pod_name: String,
) -> Result<RestartPermissionStatus, String> {
    let _source = state
        .source_guard(source_id)
        .await
        .map_err(|error| error.to_string())?;
    if state.is_active_read_only().await {
        return Ok(RestartPermissionStatus {
            allowed: false,
            reason: Some("当前集群处于只读模式，已禁止删除或重建 Pod".into()),
            degraded: false,
        });
    }
    let options = state.kubectl_options().await;
    drop(_source);
    Ok(core_check_pod_delete_permission(&options, &context, &namespace, &pod_name).await)
}

#[tauri::command]
pub async fn restart_pod_direct(
    state: State<'_, AppState>,
    source_id: Option<u64>,
    context: String,
    namespace: String,
    pod_name: String,
    pod_uid: String,
) -> Result<(), KubectlError> {
    let _source = state.ensure_writable(source_id, "删除或重建 Pod").await?;
    let options = state.kubectl_options().await;
    drop(_source);
    core_delete_pod_for_restart(&options, &context, &namespace, &pod_name, &pod_uid).await
}

#[tauri::command]
pub async fn toggle_pinned_target(
    state: State<'_, AppState>,
    source_id: Option<u64>,
    target: PinnedTarget,
) -> Result<Vec<PinnedTarget>, String> {
    let _source = state
        .source_guard(source_id)
        .await
        .map_err(|error| error.to_string())?;
    let mut prefs = state.prefs.lock().await;
    if let Some(pos) = prefs
        .cluster
        .pinned_targets
        .iter()
        .position(|p| p == &target)
    {
        prefs.cluster.pinned_targets.remove(pos);
    } else {
        prefs.cluster.pinned_targets.push(target);
    }
    let result = prefs.cluster.pinned_targets.clone();
    state.persist(&prefs)?;
    Ok(result)
}

#[tauri::command]
pub async fn list_services(
    state: State<'_, AppState>,
    source_id: Option<u64>,
    context: String,
    namespace: String,
) -> Result<ResourceLoadState<Vec<K8sServiceItem>>, KubectlError> {
    let provider = state.provider_for_source(source_id).await?;
    provider.list_services(&context, &namespace).await
}

#[tauri::command]
pub async fn list_network_topology(
    state: State<'_, AppState>,
    source_id: Option<u64>,
    context: String,
    namespace: String,
) -> Result<NamespaceNetworkTopology, KubectlError> {
    let _source = state.source_guard(source_id).await?;
    let options = state.kubectl_options().await;
    drop(_source);
    fetch_namespace_network_topology(&options, &context, &namespace).await
}

#[tauri::command]
pub async fn probe_local_port(port: u16) -> Result<PortProbeResult, String> {
    Ok(core_probe_local_port(port))
}

#[tauri::command]
pub async fn list_port_forwards(
    state: State<'_, AppState>,
    source_id: Option<u64>,
) -> Result<Vec<PortForwardEntry>, String> {
    let _source = state
        .source_guard(source_id)
        .await
        .map_err(|error| error.to_string())?;
    Ok(state.port_forward_manager.list_forwards(source_id).await)
}

#[tauri::command]
pub async fn start_port_forward(
    state: State<'_, AppState>,
    source_id: Option<u64>,
    request: PortForwardRequest,
    on_update: Channel<PortForwardEntry>,
) -> Result<PortForwardEntry, String> {
    let _source = state
        .ensure_port_forward_allowed(source_id)
        .await
        .map_err(|error| error.to_string())?;
    if request.local_port == 0 || request.remote_port == 0 {
        return Err("本地端口与远程端口均须大于 0".to_string());
    }

    // 记忆常用转发映射
    {
        let key = format!("{}/{}", request.context, request.namespace);
        let rule = SavedPortForwardRule {
            target_kind: request.target_kind,
            target_name: request.target_name.clone(),
            local_port: request.local_port,
            remote_port: request.remote_port,
        };
        let mut prefs = state.prefs.lock().await;
        let list = prefs
            .cluster
            .saved_port_forwards_by_target
            .entry(key)
            .or_default();
        if !list.contains(&rule) {
            list.insert(0, rule);
            list.truncate(8);
            state.persist(&prefs)?;
        }
    }

    let options = state.kubectl_options().await;
    let entry = state
        .port_forward_manager
        .start_forward(source_id, options, request, move |ev| {
            let _ = on_update.send(ev);
        })
        .await;
    Ok(entry)
}

#[tauri::command]
pub async fn stop_port_forward(
    state: State<'_, AppState>,
    source_id: Option<u64>,
    id: u64,
) -> Result<(), String> {
    let _source = state
        .source_guard(source_id)
        .await
        .map_err(|error| error.to_string())?;
    state.port_forward_manager.stop_forward(source_id, id).await;
    Ok(())
}

#[tauri::command]
pub async fn start_terminal_session(
    state: State<'_, AppState>,
    source_id: Option<u64>,
    request: TerminalStartRequest,
    on_event: Channel<TerminalEvent>,
) -> Result<u64, KubectlError> {
    let _source = state.ensure_writable(source_id, "打开容器终端").await?;
    let options = state.kubectl_options().await;
    drop(_source);
    state
        .terminal_manager
        .start_session(source_id, options, request, move |ev| {
            let _ = on_event.send(ev);
        })
        .await
}

#[tauri::command]
pub async fn write_terminal_input(
    state: State<'_, AppState>,
    source_id: Option<u64>,
    session_id: u64,
    data: Vec<u8>,
) -> Result<(), String> {
    let _source = state
        .source_guard(source_id)
        .await
        .map_err(|error| error.to_string())?;
    state.terminal_manager.write_input(session_id, &data).await
}

#[tauri::command]
pub async fn resize_terminal_session(
    state: State<'_, AppState>,
    source_id: Option<u64>,
    session_id: u64,
    cols: u16,
    rows: u16,
) -> Result<(), String> {
    let _source = state
        .source_guard(source_id)
        .await
        .map_err(|error| error.to_string())?;
    state
        .terminal_manager
        .resize_session(session_id, cols, rows)
        .await
}

#[tauri::command]
pub async fn close_terminal_session(
    state: State<'_, AppState>,
    source_id: Option<u64>,
    session_id: u64,
) -> Result<(), String> {
    let _source = state
        .source_guard(source_id)
        .await
        .map_err(|error| error.to_string())?;
    state.terminal_manager.close_session(session_id).await;
    Ok(())
}

fn open_url_in_browser(url: &str) -> Result<(), String> {
    #[cfg(target_os = "macos")]
    let mut cmd = {
        let mut c = Command::new("/usr/bin/open");
        c.arg(url);
        c
    };
    #[cfg(target_os = "windows")]
    let mut cmd = {
        let mut c = Command::new("cmd");
        c.args(["/C", "start", "", url]).creation_flags(0x0800_0000);
        c
    };
    #[cfg(all(unix, not(target_os = "macos")))]
    let mut cmd = {
        let mut c = Command::new("xdg-open");
        c.arg(url);
        c
    };
    cmd.stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::null())
        .spawn()
        .map_err(|e| format!("打开浏览器失败: {e}"))?;
    Ok(())
}

#[tauri::command]
pub async fn open_local_forward_url(port: u16) -> Result<(), String> {
    if port == 0 {
        return Err("无效端口号".to_string());
    }
    let url = format!("http://127.0.0.1:{port}");
    open_url_in_browser(&url)
}

#[tauri::command]
pub async fn open_external_url(url: String) -> Result<(), String> {
    let trimmed = url.trim();
    if !trimmed.starts_with("https://github.com/huy8000/PodEcho") {
        return Err("仅允许打开 PodEcho GitHub 仓库链接".to_string());
    }
    open_url_in_browser(trimmed)
}

#[tauri::command]
pub async fn cleanup_before_relaunch(state: State<'_, AppState>) -> Result<(), String> {
    state.terminal_manager.stop_all().await;
    state.port_forward_manager.stop_all().await;
    state.rollout_tracker.stop().await;
    state.stream_manager.stop().await;
    Ok(())
}

async fn write_to_clipboard(text: &str) -> Result<(), String> {
    #[cfg(target_os = "macos")]
    {
        run_clipboard_cmd("/usr/bin/pbcopy", &[], text).await
    }
    #[cfg(target_os = "windows")]
    {
        run_clipboard_cmd(
            "powershell",
            &[
                "-NoProfile",
                "-NonInteractive",
                "-Command",
                "[Console]::InputEncoding = [System.Text.Encoding]::UTF8; Set-Clipboard -Value ([Console]::In.ReadToEnd())",
            ],
            text,
        )
        .await
    }
    #[cfg(all(unix, not(target_os = "macos")))]
    {
        for (bin, args) in [
            ("wl-copy", &[][..]),
            ("xclip", &["-selection", "clipboard"][..]),
            ("xsel", &["--clipboard", "--input"][..]),
        ] {
            if run_clipboard_cmd(bin, args, text).await.is_ok() {
                return Ok(());
            }
        }
        Err("写入剪贴板失败：未检测到 wl-copy、xclip 或 xsel".to_string())
    }
}

async fn run_clipboard_cmd(program: &str, args: &[&str], text: &str) -> Result<(), String> {
    let mut cmd = Command::new(program);
    cmd.args(args)
        .stdin(Stdio::piped())
        .stdout(Stdio::null())
        .stderr(Stdio::piped());
    #[cfg(windows)]
    cmd.creation_flags(0x0800_0000);

    let mut child = cmd
        .spawn()
        .map_err(|e| format!("启动 {program} 失败: {e}"))?;

    if let Some(mut stdin) = child.stdin.take() {
        stdin
            .write_all(text.as_bytes())
            .await
            .map_err(|e| format!("写入剪贴板失败: {e}"))?;
    }

    let out = child
        .wait_with_output()
        .await
        .map_err(|e| format!("等待 {program} 完成失败: {e}"))?;

    if !out.status.success() {
        let err = String::from_utf8_lossy(&out.stderr);
        return Err(format!("{program} 执行失败: {err}"));
    }
    Ok(())
}

#[tauri::command]
pub async fn start_namespace_watch(
    state: State<'_, AppState>,
    source_id: Option<u64>,
    context: String,
    namespace: String,
    on_event: Channel<ResourceWatchEvent>,
) -> Result<(), KubectlError> {
    let session = state.session_for_source(source_id, &context).await?;
    state
        .watch_manager
        .start_namespace_watch(session, namespace, move |ev| {
            let _ = on_event.send(ev);
        })
        .await;
    Ok(())
}

#[tauri::command]
pub async fn stop_namespace_watch(state: State<'_, AppState>) -> Result<(), String> {
    state.watch_manager.stop_namespace_watch().await;
    Ok(())
}

#[tauri::command]
pub async fn start_dynamic_watch(
    state: State<'_, AppState>,
    source_id: Option<u64>,
    context: String,
    descriptor: ApiResourceDescriptor,
    namespace: Option<String>,
    on_event: Channel<DynamicWatchEvent>,
) -> Result<(), KubectlError> {
    let session = state.session_for_source(source_id, &context).await?;
    state
        .watch_manager
        .start_dynamic_watch(session, descriptor, namespace, move |ev| {
            let _ = on_event.send(ev);
        })
        .await;
    Ok(())
}

#[tauri::command]
pub async fn stop_dynamic_watch(state: State<'_, AppState>) -> Result<(), String> {
    state.watch_manager.stop_dynamic_watch().await;
    Ok(())
}

#[tauri::command]
pub async fn discover_api_resources(
    state: State<'_, AppState>,
    source_id: Option<u64>,
    context: String,
    force_refresh: Option<bool>,
) -> Result<DiscoverySnapshot, KubectlError> {
    let session = state.session_for_source(source_id, &context).await?;
    if !force_refresh.unwrap_or(false)
        && let Some(cached) = session.discovery.read().await.as_ref()
    {
        return Ok(cached.clone());
    }
    let snapshot = core_discover_api_resources(&session.client).await?;
    *session.discovery.write().await = Some(snapshot.clone());
    Ok(snapshot)
}

#[tauri::command]
pub async fn list_dynamic_resources(
    state: State<'_, AppState>,
    source_id: Option<u64>,
    context: String,
    descriptor: ApiResourceDescriptor,
    namespace: Option<String>,
) -> Result<DynamicResourceListResult, KubectlError> {
    let session = state.session_for_source(source_id, &context).await?;
    let result =
        core_list_dynamic_resources(&session.client, &descriptor, namespace.as_deref()).await?;
    {
        let mut idx = session.search_index.write().await;
        idx.replace_dynamic_rows(
            session.source_id,
            &session.cluster_name,
            &session.context,
            &descriptor,
            namespace.as_deref(),
            &result.rows,
        );
    }
    Ok(result)
}

#[tauri::command]
#[allow(clippy::too_many_arguments)]
pub async fn get_dynamic_resource_yaml(
    state: State<'_, AppState>,
    source_id: Option<u64>,
    context: String,
    descriptor: ApiResourceDescriptor,
    namespace: Option<String>,
    name: String,
    reveal_secrets: Option<bool>,
    hide_managed_fields: Option<bool>,
) -> Result<ResourceYamlResult, KubectlError> {
    let session = state.session_for_source(source_id, &context).await?;
    core_get_dynamic_resource_yaml(
        &session.client,
        &descriptor,
        namespace.as_deref(),
        &name,
        reveal_secrets.unwrap_or(false),
        hide_managed_fields.unwrap_or(true),
    )
    .await
}

#[tauri::command]
pub async fn describe_dynamic_resource(
    state: State<'_, AppState>,
    source_id: Option<u64>,
    context: String,
    namespace: Option<String>,
    plural: String,
    group: String,
    name: String,
) -> Result<ResourceDescribeResult, KubectlError> {
    let session = state.session_for_source(source_id, &context).await?;
    let cached = session
        .discovery
        .read()
        .await
        .as_ref()
        .map(|snap| snap.resources.clone());
    core_describe_dynamic_resource_with_client(
        &session.client,
        cached.as_deref(),
        namespace.as_deref(),
        &plural,
        &group,
        &name,
    )
    .await
}

#[tauri::command]
pub async fn get_pod_metrics(
    state: State<'_, AppState>,
    source_id: Option<u64>,
    context: String,
    namespace: Option<String>,
) -> Result<MetricsResult<PodMetricItem>, KubectlError> {
    let session = state.session_for_source(source_id, &context).await?;
    Ok(fetch_pod_metrics(&session.client, namespace.as_deref()).await)
}

#[tauri::command]
pub async fn get_node_metrics(
    state: State<'_, AppState>,
    source_id: Option<u64>,
    context: String,
) -> Result<MetricsResult<NodeMetricItem>, KubectlError> {
    let session = state.session_for_source(source_id, &context).await?;
    Ok(fetch_node_metrics(&session.client).await)
}

#[tauri::command]
pub async fn search_global_resources(
    state: State<'_, AppState>,
    source_id: Option<u64>,
    context: String,
    namespace: Option<String>,
    scope: SearchScope,
    query: String,
    limit: Option<usize>,
) -> Result<GlobalSearchResult, KubectlError> {
    let active_session = state.session_for_source(source_id, &context).await?;
    let max_items = limit.unwrap_or(60).clamp(10, 200);
    let mut warnings = Vec::new();

    // 当切换到全集群搜索时，若超过 30 秒未预热则拉取全命名空间索引
    if matches!(scope, SearchScope::CurrentCluster) {
        let needs_warm = active_session
            .search_index
            .read()
            .await
            .needs_cluster_warm(std::time::Duration::from_secs(30));
        if needs_warm {
            let snapshot = warm_cluster_search_index(
                &active_session.client,
                active_session.source_id,
                &active_session.cluster_name,
                &active_session.context,
            )
            .await;
            let mut idx = active_session.search_index.write().await;
            idx.replace_cluster_snapshot(snapshot);
        }
    }

    let sessions = state.session_pool.connected_sessions().await;
    let mut connected_clusters = Vec::with_capacity(sessions.len());
    let mut candidates: Vec<ClusterSearchItem> = Vec::new();

    for sess in &sessions {
        let idx = sess.search_index.read().await;
        let is_active = Some(sess.source_id) == source_id;
        connected_clusters.push(ConnectedClusterInfo {
            source_id: sess.source_id,
            cluster_name: sess.cluster_name.clone(),
            context: sess.context.clone(),
            indexed_count: idx.len(),
            is_active,
        });

        match scope {
            SearchScope::CurrentNamespace => {
                if is_active {
                    let ns_filter = namespace.as_deref().unwrap_or("");
                    for item in idx.snapshot_items() {
                        if !item.namespaced || item.namespace == ns_filter {
                            candidates.push(item);
                        }
                    }
                }
            }
            SearchScope::CurrentCluster => {
                if is_active {
                    candidates.extend(idx.snapshot_items());
                }
            }
            SearchScope::ConnectedClusters => {
                candidates.extend(idx.snapshot_items());
            }
        }
    }

    if matches!(scope, SearchScope::ConnectedClusters) && connected_clusters.len() <= 1 {
        warnings
            .push("当前仅有 1 个已连接集群，切换到其他集群浏览后将自动加入跨集群搜索缓存".into());
    }

    let items = filter_and_rank_search_items(candidates, &query, max_items);
    Ok(GlobalSearchResult {
        items,
        connected_clusters,
        warnings,
    })
}

#[tauri::command]
pub async fn list_connected_sessions(
    state: State<'_, AppState>,
    source_id: Option<u64>,
) -> Result<Vec<ConnectedClusterInfo>, String> {
    let sessions = state.session_pool.connected_sessions().await;
    let mut out = Vec::with_capacity(sessions.len());
    for sess in sessions {
        let idx = sess.search_index.read().await;
        out.push(ConnectedClusterInfo {
            source_id: sess.source_id,
            cluster_name: sess.cluster_name.clone(),
            context: sess.context.clone(),
            indexed_count: idx.len(),
            is_active: Some(sess.source_id) == source_id,
        });
    }
    Ok(out)
}

#[tauri::command]
pub async fn disconnect_cluster_session(
    state: State<'_, AppState>,
    target_source_id: u64,
) -> Result<(), String> {
    state.watch_manager.stop_source(target_source_id).await;
    state.session_pool.evict_source(target_source_id).await;
    Ok(())
}

#[tauri::command]
pub async fn export_diagnostic_bundle(
    window: WebviewWindow,
    state: State<'_, AppState>,
    source_id: Option<u64>,
    request: DiagnosticBundleRequest,
) -> Result<Option<DiagnosticBundleResult>, KubectlError> {
    let _source = state.source_guard(source_id).await?;
    let options = state.kubectl_options().await;
    let session = match source_id {
        Some(sid) => state.session_pool.get_existing(sid).await,
        None => None,
    };

    let default_name = format!(
        "podecho-diag-{}-{}.zip",
        request.namespace,
        request.target_name.replace('/', "-")
    );
    let (send, receive) = tokio::sync::oneshot::channel();
    window
        .dialog()
        .file()
        .set_parent(&window)
        .set_file_name(&default_name)
        .add_filter("ZIP 压缩包", &["zip"])
        .save_file(move |file| {
            let _ = send.send(file);
        });

    let Some(file_path) = receive.await.map_err(|_| KubectlError::CommandFailed {
        exit_code: None,
        detail: "无法打开诊断包保存对话框".into(),
    })?
    else {
        return Ok(None);
    };

    let path = file_path
        .into_path()
        .map_err(|e| KubectlError::CommandFailed {
            exit_code: None,
            detail: format!("无效的保存路径：{e}"),
        })?;

    let result = build_diagnostic_bundle_zip(&path, &options, session.as_deref(), &request).await?;
    Ok(Some(result))
}

pub(crate) fn check_writable_policy(
    prefs: &AppPreferences,
    action: &str,
) -> Result<(), KubectlError> {
    if prefs.active_profile().is_some_and(|p| p.read_only) {
        return Err(KubectlError::ReadOnlyBlocked {
            action: action.to_string(),
        });
    }
    Ok(())
}

pub(crate) fn check_port_forward_policy(prefs: &AppPreferences) -> Result<(), KubectlError> {
    if let Some(profile) = prefs.active_profile()
        && profile.read_only
        && !profile.allow_port_forward_in_read_only
    {
        return Err(KubectlError::ReadOnlyBlocked {
            action: "建立本地端口转发".to_string(),
        });
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn read_only_policy_blocks_mutations_and_respects_port_forward_toggle() {
        let mut prefs = AppPreferences::default();
        let id = prefs
            .add_kubeconfig("prod".into(), "/tmp/p.yaml".into(), None, None, None, None)
            .unwrap();
        prefs.activate_kubeconfig(Some(id)).unwrap();

        assert!(check_writable_policy(&prefs, "滚动重启 Deployment").is_ok());
        assert!(check_port_forward_policy(&prefs).is_ok());

        // Enable read-only with port-forward allowed
        prefs.set_profile_safety(id, Some(true), Some(true), Some(true));
        let err = check_writable_policy(&prefs, "打开容器终端").unwrap_err();
        assert!(matches!(err, KubectlError::ReadOnlyBlocked { .. }));
        assert!(check_port_forward_policy(&prefs).is_ok());

        // Disallow port-forward in read-only
        prefs.set_profile_safety(id, Some(true), Some(false), Some(true));
        let pf_err = check_port_forward_policy(&prefs).unwrap_err();
        assert!(matches!(pf_err, KubectlError::ReadOnlyBlocked { .. }));
    }
}
