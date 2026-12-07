use std::collections::HashMap;
use std::path::{Path, PathBuf};

use serde::{Deserialize, Serialize};

use crate::k8s::models::{PinnedTarget, SavedPortForwardRule};

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AppPreferences {
    pub last_context: Option<String>,
    #[serde(default)]
    pub last_namespace_by_context: HashMap<String, String>,
    #[serde(default)]
    pub custom_namespaces_by_context: HashMap<String, Vec<String>>,
    #[serde(default)]
    pub exclude_terms_by_target: HashMap<String, Vec<String>>,
    #[serde(default)]
    pub pinned_targets: Vec<PinnedTarget>,
    #[serde(default)]
    pub saved_port_forwards_by_target: HashMap<String, Vec<SavedPortForwardRule>>,
    pub custom_kubectl_path: Option<String>,
}

pub fn default_preferences_path() -> Option<PathBuf> {
    dirs::config_dir().map(|dir| dir.join("PodEcho").join("preferences.json"))
}

pub fn load_preferences(path: &Path) -> AppPreferences {
    let Ok(raw) = std::fs::read_to_string(path) else {
        return AppPreferences::default();
    };
    serde_json::from_str(&raw).unwrap_or_default()
}

pub fn save_preferences(path: &Path, prefs: &AppPreferences) -> Result<(), String> {
    if let Some(parent) = path.parent() {
        std::fs::create_dir_all(parent).map_err(|e| format!("创建配置目录失败: {e}"))?;
    }
    let json =
        serde_json::to_string_pretty(prefs).map_err(|e| format!("序列化配置失败: {e}"))?;
    std::fs::write(path, json).map_err(|e| format!("写入配置失败: {e}"))
}
