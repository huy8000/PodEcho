use std::path::PathBuf;
use std::process::Stdio;
use std::sync::Arc;

use podecho_core::env::EnvironmentStatus;
use podecho_core::k8s::models::{
    ContextWindowResult, CopySelectionResult, K8sEventItem, KubeContext, LogFilterCriteria,
    LogSourceTarget, LogStreamEvent, LogStreamRequest, NamespaceListResult,
    NamespaceResourcesSnapshot, ResourceLoadState, RestartPermissionStatus, RolloutProgressEvent,
};
use podecho_core::k8s::rollout::{
    RolloutTracker, check_deployment_restart_permission as core_check_restart_permission,
};
use podecho_core::kubectl::error::KubectlError;
use podecho_core::logging::coordinator::LogStreamManager;
use podecho_core::provider::{ClusterProvider, KubectlProvider};
use podecho_core::state::{
    AppPreferences, default_preferences_path, load_preferences, save_preferences,
};
use tauri::State;
use tauri::ipc::Channel;
use tokio::io::AsyncWriteExt;
use tokio::process::Command;
use tokio::sync::Mutex;

pub struct AppState {
    pub prefs: Mutex<AppPreferences>,
    pub prefs_path: Option<PathBuf>,
    pub stream_manager: Arc<LogStreamManager>,
    pub rollout_tracker: Arc<RolloutTracker>,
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
            prefs_path,
            stream_manager: Arc::new(LogStreamManager::new()),
            rollout_tracker: Arc::new(RolloutTracker::new()),
        }
    }

    async fn provider(&self) -> KubectlProvider {
        let path = self
            .prefs
            .lock()
            .await
            .custom_kubectl_path
            .as_ref()
            .map(PathBuf::from);
        KubectlProvider::new(path)
    }

    async fn custom_kubectl_path(&self) -> Option<PathBuf> {
        self.prefs
            .lock()
            .await
            .custom_kubectl_path
            .as_ref()
            .map(PathBuf::from)
    }

    fn persist(&self, prefs: &AppPreferences) {
        if let Some(path) = &self.prefs_path {
            let _ = save_preferences(path, prefs);
        }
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
    let cleaned = path.map(|p| p.trim().to_string()).filter(|p| !p.is_empty());
    {
        let mut prefs = state.prefs.lock().await;
        prefs.custom_kubectl_path = cleaned;
        state.persist(&prefs);
    }
    let provider = state.provider().await;
    Ok(provider.check_environment().await)
}

#[tauri::command]
pub async fn get_preferences(state: State<'_, AppState>) -> Result<AppPreferences, String> {
    Ok(state.prefs.lock().await.clone())
}

#[tauri::command]
pub async fn save_last_selection(
    state: State<'_, AppState>,
    context: String,
    namespace: Option<String>,
) -> Result<(), String> {
    let mut prefs = state.prefs.lock().await;
    prefs.last_context = Some(context.clone());
    if let Some(ns) = namespace
        && !ns.is_empty()
    {
        prefs.last_namespace_by_context.insert(context, ns);
    }
    state.persist(&prefs);
    Ok(())
}

#[tauri::command]
pub async fn add_custom_namespace(
    state: State<'_, AppState>,
    context: String,
    namespace: String,
) -> Result<Vec<String>, String> {
    let ns = namespace.trim().to_string();
    if ns.is_empty() {
        return Err("命名空间名称不能为空".to_string());
    }
    let mut prefs = state.prefs.lock().await;
    let list = prefs
        .custom_namespaces_by_context
        .entry(context)
        .or_default();
    if !list.contains(&ns) {
        list.push(ns);
        list.sort();
    }
    let result = list.clone();
    state.persist(&prefs);
    Ok(result)
}

#[tauri::command]
pub async fn list_contexts(
    state: State<'_, AppState>,
) -> Result<Vec<KubeContext>, KubectlError> {
    let provider = state.provider().await;
    provider.list_contexts().await
}

#[tauri::command]
pub async fn list_namespaces(
    state: State<'_, AppState>,
    context: String,
    default_ns: Option<String>,
) -> Result<NamespaceListResult, KubectlError> {
    let custom = state
        .prefs
        .lock()
        .await
        .custom_namespaces_by_context
        .get(&context)
        .cloned()
        .unwrap_or_default();
    let provider = state.provider().await;
    provider
        .list_namespaces(&context, default_ns.as_deref(), &custom)
        .await
}

#[tauri::command]
pub async fn list_resources(
    state: State<'_, AppState>,
    context: String,
    namespace: String,
) -> Result<NamespaceResourcesSnapshot, KubectlError> {
    let provider = state.provider().await;
    provider.list_namespace_resources(&context, &namespace).await
}

#[tauri::command]
pub async fn list_target_events(
    state: State<'_, AppState>,
    context: String,
    namespace: String,
    involved_uids: Vec<String>,
) -> Result<ResourceLoadState<Vec<K8sEventItem>>, KubectlError> {
    let provider = state.provider().await;
    provider
        .list_target_events(&context, &namespace, &involved_uids)
        .await
}

#[allow(clippy::too_many_arguments)]
#[tauri::command]
pub async fn start_log_stream(
    state: State<'_, AppState>,
    context: String,
    namespace: String,
    targets: Vec<LogSourceTarget>,
    tail_lines: Option<u32>,
    previous: Option<bool>,
    since_time: Option<String>,
    preserve_existing: Option<bool>,
    on_event: Channel<LogStreamEvent>,
) -> Result<u64, String> {
    let custom_path = state.custom_kubectl_path().await;
    let is_previous = previous.unwrap_or(false);
    let default_tail = if is_previous { 2000 } else { 500 };

    let request = LogStreamRequest {
        context,
        namespace,
        targets,
        tail_lines: tail_lines.unwrap_or(default_tail),
        previous: is_previous,
        since_time,
        preserve_existing: preserve_existing.unwrap_or(false),
    };

    let session_id = state
        .stream_manager
        .start_log_session(custom_path, request, move |event| {
            let _ = on_event.send(event);
        })
        .await;
    Ok(session_id)
}

#[tauri::command]
pub async fn stop_log_stream(state: State<'_, AppState>) -> Result<(), String> {
    state.stream_manager.stop().await;
    Ok(())
}

#[tauri::command]
pub async fn copy_log_selection(
    state: State<'_, AppState>,
    start_id: u64,
    end_id: u64,
    criteria: LogFilterCriteria,
    include_source: bool,
) -> Result<CopySelectionResult, String> {
    let (text, result) = state
        .stream_manager
        .extract_selection(start_id, end_id, &criteria, include_source)
        .await;

    if result.line_count == 0 {
        return Ok(result);
    }

    write_to_macos_clipboard(&text).await?;
    Ok(result)
}

#[tauri::command]
pub async fn get_log_context_window(
    state: State<'_, AppState>,
    anchor_id: u64,
    radius: Option<usize>,
) -> Result<Option<ContextWindowResult>, String> {
    Ok(state
        .stream_manager
        .get_same_container_context(anchor_id, radius.unwrap_or(20))
        .await)
}

#[tauri::command]
pub async fn save_exclude_terms(
    state: State<'_, AppState>,
    target_key: String,
    terms: Vec<String>,
) -> Result<(), String> {
    let mut prefs = state.prefs.lock().await;
    if terms.is_empty() {
        prefs.exclude_terms_by_target.remove(&target_key);
    } else {
        prefs.exclude_terms_by_target.insert(target_key, terms);
    }
    state.persist(&prefs);
    Ok(())
}

#[tauri::command]
pub async fn copy_plain_text(text: String) -> Result<(), String> {
    write_to_macos_clipboard(&text).await
}

#[tauri::command]
pub async fn check_deployment_restart_permission(
    state: State<'_, AppState>,
    context: String,
    namespace: String,
    deployment_name: String,
) -> Result<RestartPermissionStatus, String> {
    let custom_path = state.custom_kubectl_path().await;
    Ok(core_check_restart_permission(
        custom_path.as_deref(),
        &context,
        &namespace,
        &deployment_name,
    )
    .await)
}

#[allow(clippy::too_many_arguments)]
#[tauri::command]
pub async fn trigger_deployment_rollout_restart(
    state: State<'_, AppState>,
    context: String,
    namespace: String,
    deployment_name: String,
    container_filter: Option<String>,
    on_progress: Channel<RolloutProgressEvent>,
) -> Result<u64, KubectlError> {
    let custom_path = state.custom_kubectl_path().await;
    let stream_manager = Arc::clone(&state.stream_manager);
    state
        .rollout_tracker
        .trigger_and_track(
            custom_path,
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
pub async fn cancel_rollout_tracking(state: State<'_, AppState>) -> Result<(), String> {
    state.rollout_tracker.stop().await;
    state.stream_manager.set_rollout_guard(false).await;
    Ok(())
}

async fn write_to_macos_clipboard(text: &str) -> Result<(), String> {
    let mut child = Command::new("/usr/bin/pbcopy")
        .stdin(Stdio::piped())
        .stdout(Stdio::null())
        .stderr(Stdio::piped())
        .spawn()
        .map_err(|e| format!("启动 pbcopy 失败: {e}"))?;

    if let Some(mut stdin) = child.stdin.take() {
        stdin
            .write_all(text.as_bytes())
            .await
            .map_err(|e| format!("写入剪贴板失败: {e}"))?;
    }

    let out = child
        .wait_with_output()
        .await
        .map_err(|e| format!("等待 pbcopy 完成失败: {e}"))?;

    if !out.status.success() {
        let err = String::from_utf8_lossy(&out.stderr);
        return Err(format!("pbcopy 执行失败: {err}"));
    }
    Ok(())
}
