use std::collections::HashMap;
use std::path::{Path, PathBuf};

use podecho_core::env::KubectlOptions;
use podecho_core::provider::{
    ClusterProvider, ClusterTestResult, ImportableCluster, KubectlProvider, ManualClusterConfig,
    ParsedClusterConfig, build_kubeconfig_yaml, inspect_yaml_parsed, test_kubeconfig_connection,
    validate_kubeconfig_yaml,
};
use podecho_core::state::{
    AppPreferences, prepare_managed_kubeconfig_yaml, read_managed_kubeconfig_yaml,
    remove_managed_kubeconfig_file, save_managed_kubeconfig_yaml,
};
use serde::Deserialize;
use tauri::{State, WebviewWindow};
use tauri_plugin_dialog::DialogExt;

use crate::commands::AppState;

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ImportClusterItem {
    pub context_name: String,
    pub name: String,
    pub group: Option<String>,
    pub group_color: Option<String>,
    pub note: Option<String>,
    pub read_only: Option<bool>,
    pub allow_port_forward_in_read_only: Option<bool>,
    pub is_production: Option<bool>,
}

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
pub async fn choose_kubectl_binary(window: WebviewWindow) -> Result<Option<String>, String> {
    let (send, receive) = tokio::sync::oneshot::channel();
    #[allow(unused_mut)]
    let mut builder = window.dialog().file().set_parent(&window);
    #[cfg(windows)]
    {
        builder = builder.add_filter("Executable", &["exe"]);
    }
    builder.pick_file(move |file| {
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
pub async fn inspect_system_kubeconfig(
    state: State<'_, AppState>,
) -> Result<Vec<ImportableCluster>, String> {
    let binary_path = custom_kubectl_path(&state).await;
    let provider = KubectlProvider::new(KubectlOptions {
        binary_path,
        kubeconfig_path: None,
    });
    let items = provider
        .list_importable_clusters()
        .await
        .map_err(|err| err.to_string())?;
    if items.is_empty() {
        return Err("系统 kubeconfig 中未找到可用集群配置".into());
    }
    Ok(items)
}

#[tauri::command]
pub async fn inspect_kubeconfig_file(
    state: State<'_, AppState>,
    path: String,
) -> Result<Vec<ImportableCluster>, String> {
    let trimmed = path.trim();
    let file_path = Path::new(trimmed);
    if !file_path.is_absolute() || !file_path.is_file() {
        return Err("请选择可读取的 kubeconfig 文件，或输入其绝对路径".into());
    }
    let binary_path = custom_kubectl_path(&state).await;
    let provider = KubectlProvider::new(KubectlOptions {
        binary_path,
        kubeconfig_path: Some(file_path.to_path_buf()),
    });
    let items = provider
        .list_importable_clusters()
        .await
        .map_err(|err| err.to_string())?;
    if items.is_empty() {
        return Err("此 kubeconfig 文件中没有可用集群配置".into());
    }
    Ok(items)
}

struct NormalizedImportItem {
    context_name: String,
    name: String,
    group: Option<String>,
    group_color: Option<String>,
    note: Option<String>,
    read_only: Option<bool>,
    allow_port_forward_in_read_only: Option<bool>,
    is_production: Option<bool>,
}

struct ExportedImportItem {
    name: String,
    context_name: String,
    server: Option<String>,
    group: Option<String>,
    group_color: Option<String>,
    note: Option<String>,
    read_only: Option<bool>,
    allow_port_forward_in_read_only: Option<bool>,
    is_production: Option<bool>,
    yaml: String,
}

#[tauri::command]
pub async fn import_clusters(
    state: State<'_, AppState>,
    source_path: Option<String>,
    items: Vec<ImportClusterItem>,
) -> Result<AppPreferences, String> {
    if items.is_empty() {
        return Err("请至少选择一个集群".into());
    }
    let normalized_items: Vec<NormalizedImportItem> = items
        .into_iter()
        .map(|item| {
            let ctx = item.context_name.trim().to_string();
            if ctx.is_empty() {
                return Err("Context 名称不能为空".into());
            }
            let name = profile_name(item.name)?;
            let group = normalize_optional(item.group, 40)?;
            let note = normalize_optional(item.note, 200)?;
            Ok(NormalizedImportItem {
                context_name: ctx,
                name,
                group,
                group_color: item.group_color,
                note,
                read_only: item.read_only,
                allow_port_forward_in_read_only: item.allow_port_forward_in_read_only,
                is_production: item.is_production,
            })
        })
        .collect::<Result<Vec<_>, String>>()?;

    let source_kubeconfig = match source_path {
        Some(raw) => {
            let trimmed = raw.trim().to_string();
            let p = Path::new(&trimmed);
            if !p.is_absolute() || !p.is_file() {
                return Err("请选择可读取的 kubeconfig 文件，或输入其绝对路径".into());
            }
            Some(PathBuf::from(trimmed))
        }
        None => None,
    };

    let binary_path = custom_kubectl_path(&state).await;
    let provider = KubectlProvider::new(KubectlOptions {
        binary_path,
        kubeconfig_path: source_kubeconfig,
    });

    let available = provider
        .list_importable_clusters()
        .await
        .map_err(|err| err.to_string())?;
    let servers: HashMap<String, Option<String>> = available
        .into_iter()
        .map(|c| (c.context_name, c.server))
        .collect();

    let mut exported: Vec<ExportedImportItem> = Vec::with_capacity(normalized_items.len());
    for item in normalized_items {
        let yaml = provider
            .export_minified_kubeconfig(&item.context_name)
            .await
            .map_err(|err| err.to_string())?;
        let server = servers.get(&item.context_name).cloned().flatten();
        exported.push(ExportedImportItem {
            name: item.name,
            context_name: item.context_name,
            server,
            group: item.group,
            group_color: item.group_color,
            note: item.note,
            read_only: item.read_only,
            allow_port_forward_in_read_only: item.allow_port_forward_in_read_only,
            is_production: item.is_production,
            yaml,
        });
    }

    let _source = state.source_lock.write().await;
    let prefs_path = state.prefs_path_required()?.clone();
    let mut next = state.prefs.lock().await.clone();

    let mut first_id: Option<u64> = None;
    for item in exported {
        let id = next.allocate_kubeconfig_id()?;
        let saved_path = save_managed_kubeconfig_yaml(&prefs_path, id, &item.yaml)?;
        if let Some(ref g) = item.group {
            next.ensure_group(g, item.group_color.as_deref());
        }
        next.push_kubeconfig_with_id(
            id,
            item.name,
            saved_path.to_string_lossy().into_owned(),
            Some(item.context_name),
            item.server,
            item.group,
            item.note,
        );
        next.set_profile_safety(
            id,
            item.read_only,
            item.allow_port_forward_in_read_only,
            item.is_production,
        );
        if first_id.is_none() {
            first_id = Some(id);
        }
    }

    if let Some(id) = first_id {
        next.activate_kubeconfig(Some(id))?;
    }
    commit(&state, next, None).await
}

#[allow(clippy::too_many_arguments)]
#[tauri::command]
pub async fn add_cluster_from_yaml(
    state: State<'_, AppState>,
    name: String,
    yaml: String,
    group: Option<String>,
    group_color: Option<String>,
    note: Option<String>,
    read_only: Option<bool>,
    allow_port_forward_in_read_only: Option<bool>,
    is_production: Option<bool>,
) -> Result<AppPreferences, String> {
    let name = profile_name(name)?;
    let group = normalize_optional(group, 40)?;
    let note = normalize_optional(note, 200)?;
    let trimmed_yaml = yaml.trim();
    if trimmed_yaml.is_empty() {
        return Err("请粘贴 kubeconfig YAML 内容".into());
    }

    let binary_path = custom_kubectl_path(&state).await;
    let primary = validate_kubeconfig_yaml(binary_path.as_deref(), trimmed_yaml).await?;

    let _source = state.source_lock.write().await;
    let prefs_path = state.prefs_path_required()?.clone();
    let mut next = state.prefs.lock().await.clone();
    let id = next.allocate_kubeconfig_id()?;
    let saved_path = save_managed_kubeconfig_yaml(&prefs_path, id, trimmed_yaml)?;
    if let Some(ref g) = group {
        next.ensure_group(g, group_color.as_deref());
    }
    next.push_kubeconfig_with_id(
        id,
        name,
        saved_path.to_string_lossy().into_owned(),
        Some(primary.context_name),
        primary.server,
        group,
        note,
    );
    next.set_profile_safety(
        id,
        read_only,
        allow_port_forward_in_read_only,
        is_production,
    );
    next.activate_kubeconfig(Some(id))?;
    commit(&state, next, None).await
}

#[allow(clippy::too_many_arguments)]
#[tauri::command]
pub async fn add_cluster_manual(
    state: State<'_, AppState>,
    name: String,
    group: Option<String>,
    group_color: Option<String>,
    note: Option<String>,
    read_only: Option<bool>,
    allow_port_forward_in_read_only: Option<bool>,
    is_production: Option<bool>,
    config: ManualClusterConfig,
) -> Result<AppPreferences, String> {
    let name = profile_name(name)?;
    let group = normalize_optional(group, 40)?;
    let note = normalize_optional(note, 200)?;
    let yaml = build_kubeconfig_yaml(&name, &config)?;

    let binary_path = custom_kubectl_path(&state).await;
    let primary = validate_kubeconfig_yaml(binary_path.as_deref(), &yaml).await?;

    let _source = state.source_lock.write().await;
    let prefs_path = state.prefs_path_required()?.clone();
    let mut next = state.prefs.lock().await.clone();
    let id = next.allocate_kubeconfig_id()?;
    let saved_path = save_managed_kubeconfig_yaml(&prefs_path, id, &yaml)?;
    if let Some(ref g) = group {
        next.ensure_group(g, group_color.as_deref());
    }
    next.push_kubeconfig_with_id(
        id,
        name,
        saved_path.to_string_lossy().into_owned(),
        Some(primary.context_name),
        primary.server,
        group,
        note,
    );
    next.set_profile_safety(
        id,
        read_only,
        allow_port_forward_in_read_only,
        is_production,
    );
    next.activate_kubeconfig(Some(id))?;
    commit(&state, next, None).await
}

async fn read_kubeconfig_source(state: &AppState, id: u64) -> Result<String, String> {
    let _source = state.source_lock.read().await;
    let path = {
        let prefs = state.prefs.lock().await;
        prefs
            .kubeconfigs
            .iter()
            .find(|p| p.id == id)
            .map(|p| PathBuf::from(&p.path))
            .ok_or_else(|| "找不到该集群配置".to_string())?
    };
    read_managed_kubeconfig_yaml(&path)
}

#[tauri::command]
pub async fn export_cluster_preview(
    state: State<'_, AppState>,
    source_path: Option<String>,
    context_name: String,
) -> Result<ParsedClusterConfig, String> {
    let ctx = context_name.trim().to_string();
    if ctx.is_empty() {
        return Err("Context 名称不能为空".into());
    }
    let source_kubeconfig = match source_path {
        Some(raw) => {
            let trimmed = raw.trim().to_string();
            let p = Path::new(&trimmed);
            if !p.is_absolute() || !p.is_file() {
                return Err("请选择可读取的 kubeconfig 文件，或输入其绝对路径".into());
            }
            Some(PathBuf::from(trimmed))
        }
        None => None,
    };
    let binary_path = custom_kubectl_path(&state).await;
    let provider = KubectlProvider::new(KubectlOptions {
        binary_path,
        kubeconfig_path: source_kubeconfig,
    });
    provider
        .export_parsed_kubeconfig(&ctx)
        .await
        .map_err(|err| err.to_string())
}

#[tauri::command]
pub async fn get_kubeconfig_detail(
    state: State<'_, AppState>,
    id: u64,
) -> Result<ParsedClusterConfig, String> {
    let yaml = read_kubeconfig_source(&state, id).await?;
    let binary_path = custom_kubectl_path(&state).await;
    inspect_yaml_parsed(binary_path.as_deref(), &yaml).await
}

#[tauri::command]
pub async fn test_cluster_connection(
    state: State<'_, AppState>,
    name: Option<String>,
    yaml: Option<String>,
    manual_config: Option<ManualClusterConfig>,
) -> Result<ClusterTestResult, String> {
    let content = if let Some(cfg) = manual_config {
        build_kubeconfig_yaml(name.as_deref().unwrap_or("cluster"), &cfg)?
    } else if let Some(raw) = yaml {
        let trimmed = raw.trim().to_string();
        if trimmed.is_empty() {
            return Err("请先填写 kubeconfig YAML 或连接信息".into());
        }
        trimmed
    } else {
        return Err("请先填写连接配置".into());
    };
    let binary_path = custom_kubectl_path(&state).await;
    test_kubeconfig_connection(binary_path.as_deref(), &content).await
}

#[allow(clippy::too_many_arguments)]
#[tauri::command]
pub async fn update_kubeconfig(
    state: State<'_, AppState>,
    id: u64,
    name: String,
    group: Option<String>,
    group_color: Option<String>,
    note: Option<String>,
    read_only: Option<bool>,
    allow_port_forward_in_read_only: Option<bool>,
    is_production: Option<bool>,
    yaml: Option<String>,
    manual_config: Option<ManualClusterConfig>,
) -> Result<AppPreferences, String> {
    let name = profile_name(name)?;
    let group = normalize_optional(group, 40)?;
    let note = normalize_optional(note, 200)?;

    let raw_next_yaml = if let Some(cfg) = manual_config {
        Some(build_kubeconfig_yaml(&name, &cfg)?)
    } else if let Some(raw) = yaml {
        let trimmed = raw.trim().to_string();
        if trimmed.is_empty() {
            return Err("kubeconfig YAML 内容不能为空".into());
        }
        Some(trimmed)
    } else {
        None
    };

    let validated_yaml = match raw_next_yaml {
        Some(content) => {
            let binary_path = custom_kubectl_path(&state).await;
            let primary = validate_kubeconfig_yaml(binary_path.as_deref(), &content).await?;
            Some((content, primary))
        }
        None => None,
    };

    let _source = state.source_lock.write().await;
    let prefs_path = state.prefs_path_required()?.clone();
    let mut next = state.prefs.lock().await.clone();
    if let Some(ref g) = group {
        next.ensure_group(g, group_color.as_deref());
    }
    let profile = next
        .kubeconfigs
        .iter_mut()
        .find(|p| p.id == id)
        .ok_or_else(|| "找不到该集群配置".to_string())?;
    profile.name = name;
    profile.group = group;
    profile.note = note;
    if let Some(ro) = read_only {
        profile.read_only = ro;
    }
    if let Some(allow_pf) = allow_port_forward_in_read_only {
        profile.allow_port_forward_in_read_only = allow_pf;
    }
    if let Some(prod) = is_production {
        profile.is_production = prod;
    }
    let stop_ro = profile.read_only;
    let stop_pf = profile.read_only && !profile.allow_port_forward_in_read_only;

    let Some((content, primary)) = validated_yaml else {
        if stop_ro {
            state.terminal_manager.stop_source(id).await;
        }
        if stop_pf {
            state.port_forward_manager.stop_source(id).await;
        }
        return commit(&state, next, None).await;
    };

    // Keep the old file available to existing workers until the new preferences are committed.
    let (_, saved_path) = prepare_managed_kubeconfig_yaml(&prefs_path, &content)?
        .keep()
        .map_err(|e| format!("保存集群配置失败: {e}"))?;
    let old_path = std::mem::replace(&mut profile.path, saved_path.to_string_lossy().into_owned());
    profile.context_name = Some(primary.context_name);
    profile.server = primary.server;

    let result = commit(&state, next, Some(id)).await;
    if result.is_ok() {
        if stop_ro {
            state.terminal_manager.stop_source(id).await;
        }
        if stop_pf {
            state.port_forward_manager.stop_source(id).await;
        }
    }
    let unused_path = if result.is_ok() {
        Path::new(&old_path)
    } else {
        &saved_path
    };
    remove_managed_kubeconfig_file(&prefs_path, unused_path);
    result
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
    let prefs_path = state.prefs_path_required()?.clone();
    let mut next = state.prefs.lock().await.clone();
    let removed = next.remove_kubeconfig(id)?;
    let view = commit(&state, next, Some(id)).await?;
    remove_managed_kubeconfig_file(&prefs_path, Path::new(&removed.path));
    Ok(view)
}

#[tauri::command]
pub async fn save_cluster_group(
    state: State<'_, AppState>,
    name: String,
    color: String,
    old_name: Option<String>,
) -> Result<AppPreferences, String> {
    let _source = state.source_lock.write().await;
    let mut next = state.prefs.lock().await.clone();
    next.save_cluster_group(name, color, old_name)?;
    commit(&state, next, None).await
}

#[tauri::command]
pub async fn delete_cluster_group(
    state: State<'_, AppState>,
    name: String,
) -> Result<AppPreferences, String> {
    let _source = state.source_lock.write().await;
    let mut next = state.prefs.lock().await.clone();
    next.delete_cluster_group(&name);
    commit(&state, next, None).await
}

async fn custom_kubectl_path(state: &AppState) -> Option<PathBuf> {
    state
        .prefs
        .lock()
        .await
        .custom_kubectl_path
        .as_ref()
        .map(PathBuf::from)
}

fn profile_name(name: String) -> Result<String, String> {
    let name = name.trim();
    if name.is_empty() || name.chars().count() > 80 {
        return Err("请输入 1–80 个字符的集群名称".into());
    }
    Ok(name.to_string())
}

fn normalize_optional(val: Option<String>, max_chars: usize) -> Result<Option<String>, String> {
    let Some(raw) = val else {
        return Ok(None);
    };
    let trimmed = raw.trim();
    if trimmed.is_empty() {
        return Ok(None);
    }
    if trimmed.chars().count() > max_chars {
        return Err(format!("输入内容不能超过 {max_chars} 个字符"));
    }
    Ok(Some(trimmed.to_string()))
}

async fn validate_file(prefs: &AppPreferences, path: &Path) -> Result<(), String> {
    if !path.is_absolute() || !path.is_file() {
        return Err("找不到集群配置文件，请重新导入或编辑".into());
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
        return Err("此集群配置中没有 Context".into());
    }
    Ok(())
}

async fn commit(
    state: &AppState,
    next: AppPreferences,
    invalidated_source: Option<u64>,
) -> Result<AppPreferences, String> {
    // The caller holds the source write lock while foreground workers are stopped.
    let mut prefs = state.prefs.lock().await;
    state.persist(&next)?;
    if prefs.active_kubeconfig_id != next.active_kubeconfig_id
        || (invalidated_source.is_some() && invalidated_source == prefs.active_kubeconfig_id)
    {
        state.rollout_tracker.stop().await;
        state.stream_manager.stop().await;
        state.watch_manager.stop_all().await;
    }
    if let Some(id) = invalidated_source {
        state.stream_manager.discard_source(id).await;
        state.port_forward_manager.stop_source(id).await;
        state.terminal_manager.stop_source(id).await;
        state.watch_manager.stop_source(id).await;
        state.session_pool.evict_source(id).await;
    }
    let view = next.frontend_view();
    *prefs = next;
    Ok(view)
}
