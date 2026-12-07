use std::path::{Path, PathBuf};

use podecho_core::env::KubectlOptions;
use podecho_core::provider::{ClusterProvider, KubectlProvider};
use podecho_core::state::AppPreferences;
use tauri::{State, WebviewWindow};
use tauri_plugin_dialog::DialogExt;

use crate::commands::AppState;

#[tauri::command]
pub async fn choose_kubeconfig_file(window: WebviewWindow) -> Result<Option<String>, String> {
    let (send, receive) = tokio::sync::oneshot::channel();
    window
        .dialog()
        .file()
        .set_parent(&window)
        .pick_file(move |file| {
            let _ = send.send(file);
        });
    let file = receive.await.map_err(|_| "无法打开文件选择器")?;
    file.map(|file| {
        file.into_path()
            .map_err(|error| error.to_string())?
            .into_os_string()
            .into_string()
            .map_err(|_| "无法读取此文件路径".to_string())
    })
    .transpose()
}

#[tauri::command]
pub async fn add_kubeconfig(
    state: State<'_, AppState>,
    name: String,
    path: String,
) -> Result<AppPreferences, String> {
    let name = profile_name(name)?;
    let path = path.trim().to_string();
    let _source = state.source_lock.write().await;
    let mut next = state.prefs.lock().await.clone();
    if next.kubeconfigs.iter().any(|profile| profile.path == path) {
        return Err("此 kubeconfig 文件已添加".into());
    }
    validate_file(&next, Path::new(&path)).await?;
    next.add_kubeconfig(name, path)?;
    commit(&state, next, None).await
}

#[tauri::command]
pub async fn rename_kubeconfig(
    state: State<'_, AppState>,
    id: u64,
    name: String,
) -> Result<AppPreferences, String> {
    let name = profile_name(name)?;
    let _source = state.source_lock.write().await;
    let mut next = state.prefs.lock().await.clone();
    let profile = next
        .kubeconfigs
        .iter_mut()
        .find(|profile| profile.id == id)
        .ok_or("找不到该 kubeconfig")?;
    profile.name = name;
    commit(&state, next, None).await
}

#[tauri::command]
pub async fn activate_kubeconfig(
    state: State<'_, AppState>,
    id: Option<u64>,
) -> Result<AppPreferences, String> {
    let _source = state.source_lock.write().await;
    let mut next = state.prefs.lock().await.clone();
    if next.active_kubeconfig_id == id {
        return Ok(next.frontend_view());
    }
    next.activate_kubeconfig(id)?;
    if let Some(path) = next.active_kubeconfig_path() {
        validate_file(&next, &path).await?;
    }
    commit(&state, next, None).await
}

#[tauri::command]
pub async fn remove_kubeconfig(
    state: State<'_, AppState>,
    id: u64,
) -> Result<AppPreferences, String> {
    let _source = state.source_lock.write().await;
    let mut next = state.prefs.lock().await.clone();
    next.remove_kubeconfig(id)?;
    commit(&state, next, Some(id)).await
}

fn profile_name(name: String) -> Result<String, String> {
    let name = name.trim();
    if name.is_empty() || name.chars().count() > 80 {
        return Err("请输入 1–80 个字符的配置名称".into());
    }
    Ok(name.to_string())
}

async fn validate_file(prefs: &AppPreferences, path: &Path) -> Result<(), String> {
    if !path.is_absolute() || !path.is_file() {
        return Err("请选择可读取的 kubeconfig 文件，或输入其绝对路径".into());
    }
    let provider = KubectlProvider::new(KubectlOptions {
        binary_path: prefs.custom_kubectl_path.as_ref().map(PathBuf::from),
        kubeconfig_path: Some(path.to_path_buf()),
    });
    let contexts = provider
        .list_contexts()
        .await
        .map_err(|error| error.to_string())?;
    if contexts.is_empty() {
        return Err("此 kubeconfig 中没有 Context".into());
    }
    Ok(())
}

async fn commit(
    state: &AppState,
    next: AppPreferences,
    removed_source: Option<u64>,
) -> Result<AppPreferences, String> {
    // The caller holds the source write lock while foreground workers are stopped.
    let mut prefs = state.prefs.lock().await;
    state.persist(&next)?;
    if prefs.active_kubeconfig_id != next.active_kubeconfig_id {
        state.rollout_tracker.stop().await;
        state.stream_manager.stop().await;
    }
    if let Some(id) = removed_source {
        state.stream_manager.discard_source(id).await;
        state.port_forward_manager.stop_source(id).await;
    }
    let view = next.frontend_view();
    *prefs = next;
    Ok(view)
}
