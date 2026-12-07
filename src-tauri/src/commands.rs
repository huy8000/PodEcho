use std::path::PathBuf;
use std::sync::Arc;

use podecho_core::env::EnvironmentStatus;
use podecho_core::k8s::models::{
    KubeContext, LogStreamEvent, NamespaceListResult, NamespaceResourcesSnapshot,
};
use podecho_core::kubectl::error::KubectlError;
use podecho_core::logging::coordinator::LogStreamManager;
use podecho_core::provider::{ClusterProvider, KubectlProvider};
use podecho_core::state::{
    AppPreferences, default_preferences_path, load_preferences, save_preferences,
};
use tauri::State;
use tauri::ipc::Channel;
use tokio::sync::Mutex;

pub struct AppState {
    pub prefs: Mutex<AppPreferences>,
    pub prefs_path: Option<PathBuf>,
    pub stream_manager: Arc<LogStreamManager>,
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

#[allow(clippy::too_many_arguments)]
#[tauri::command]
pub async fn start_log_stream(
    state: State<'_, AppState>,
    context: String,
    namespace: String,
    pod_name: String,
    container_name: String,
    tail_lines: Option<u32>,
    since_time: Option<String>,
    preserve_existing: Option<bool>,
    on_event: Channel<LogStreamEvent>,
) -> Result<u64, String> {
    let custom_path = state.custom_kubectl_path().await;
    let session_id = state
        .stream_manager
        .start_single_container_stream(
            custom_path,
            context,
            namespace,
            pod_name,
            container_name,
            tail_lines.unwrap_or(500),
            since_time,
            preserve_existing.unwrap_or(false),
            move |event| {
                let _ = on_event.send(event);
            },
        )
        .await;
    Ok(session_id)
}

#[tauri::command]
pub async fn stop_log_stream(state: State<'_, AppState>) -> Result<(), String> {
    state.stream_manager.stop().await;
    Ok(())
}
