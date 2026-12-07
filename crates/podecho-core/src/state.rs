use std::collections::HashMap;
use std::io::Write;
use std::path::{Path, PathBuf};

use serde::{Deserialize, Serialize};

use crate::k8s::models::{PinnedTarget, SavedPortForwardRule};

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ClusterPreferences {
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
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct KubeconfigProfile {
    pub id: u64,
    pub name: String,
    pub path: String,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AppPreferences {
    #[serde(flatten)]
    pub cluster: ClusterPreferences,
    pub custom_kubectl_path: Option<String>,
    pub active_kubeconfig_id: Option<u64>,
    #[serde(default)]
    pub kubeconfigs: Vec<KubeconfigProfile>,
    #[serde(default, skip_serializing_if = "HashMap::is_empty")]
    workspaces: HashMap<u64, ClusterPreferences>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    last_kubeconfig_id: Option<u64>,
}

impl AppPreferences {
    pub fn active_kubeconfig_path(&self) -> Option<PathBuf> {
        let id = self.active_kubeconfig_id?;
        self.kubeconfigs
            .iter()
            .find(|profile| profile.id == id)
            .map(|profile| PathBuf::from(&profile.path))
    }

    pub fn add_kubeconfig(&mut self, name: String, path: String) -> Result<(), String> {
        let last = self.last_kubeconfig_id.unwrap_or(0).max(
            self.kubeconfigs
                .iter()
                .map(|profile| profile.id)
                .max()
                .unwrap_or(0),
        );
        let id = last.checked_add(1).ok_or("配置编号已耗尽")?;
        self.last_kubeconfig_id = Some(id);
        self.kubeconfigs.push(KubeconfigProfile { id, name, path });
        Ok(())
    }

    pub fn activate_kubeconfig(&mut self, id: Option<u64>) -> Result<(), String> {
        if let Some(id) = id
            && !self.kubeconfigs.iter().any(|profile| profile.id == id)
        {
            return Err("找不到该 kubeconfig".into());
        }
        if id != self.active_kubeconfig_id {
            let next = self.workspaces.remove(&id.unwrap_or(0)).unwrap_or_default();
            let previous = std::mem::replace(&mut self.cluster, next);
            self.workspaces
                .insert(self.active_kubeconfig_id.unwrap_or(0), previous);
            self.active_kubeconfig_id = id;
        }
        Ok(())
    }

    pub fn remove_kubeconfig(&mut self, id: u64) -> Result<(), String> {
        let index = self
            .kubeconfigs
            .iter()
            .position(|profile| profile.id == id)
            .ok_or("找不到该 kubeconfig")?;
        if self.active_kubeconfig_id == Some(id) {
            self.activate_kubeconfig(None)?;
        }
        self.kubeconfigs.remove(index);
        self.workspaces.remove(&id);
        Ok(())
    }

    pub fn frontend_view(&self) -> Self {
        Self {
            cluster: self.cluster.clone(),
            custom_kubectl_path: self.custom_kubectl_path.clone(),
            active_kubeconfig_id: self.active_kubeconfig_id,
            kubeconfigs: self.kubeconfigs.clone(),
            ..Self::default()
        }
    }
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
    let parent = path
        .parent()
        .filter(|dir| !dir.as_os_str().is_empty())
        .unwrap_or(Path::new("."));
    std::fs::create_dir_all(parent).map_err(|e| format!("创建配置目录失败: {e}"))?;
    let json = serde_json::to_string_pretty(prefs).map_err(|e| format!("序列化配置失败: {e}"))?;
    let mut file =
        tempfile::NamedTempFile::new_in(parent).map_err(|e| format!("创建临时配置失败: {e}"))?;
    file.write_all(json.as_bytes())
        .and_then(|_| file.as_file().sync_all())
        .map_err(|e| format!("写入配置失败: {e}"))?;
    file.persist(path)
        .map_err(|e| format!("保存配置失败: {e}"))?;
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn keeps_legacy_and_managed_settings_separate_across_restarts() {
        let mut prefs: AppPreferences = serde_json::from_str(
            r#"{"lastContext":"shared","lastNamespaceByContext":{"shared":"system-ns"}}"#,
        )
        .unwrap();
        assert_eq!(prefs.active_kubeconfig_id, None);
        assert_eq!(prefs.cluster.last_context.as_deref(), Some("shared"));
        prefs
            .add_kubeconfig("First".into(), "/configs/first.yaml".into())
            .unwrap();
        prefs
            .add_kubeconfig("Second".into(), "/configs/second.yaml".into())
            .unwrap();
        let first = prefs.kubeconfigs[0].id;
        let second = prefs.kubeconfigs[1].id;

        prefs.activate_kubeconfig(Some(first)).unwrap();
        assert!(prefs.cluster.last_namespace_by_context.is_empty());
        prefs
            .cluster
            .last_namespace_by_context
            .insert("shared".into(), "first-ns".into());
        prefs.activate_kubeconfig(Some(second)).unwrap();
        assert!(prefs.cluster.last_namespace_by_context.is_empty());

        let dir = tempfile::tempdir().unwrap();
        let file = dir.path().join("preferences.json");
        save_preferences(&file, &prefs).unwrap();
        let mut prefs = load_preferences(&file);
        assert_eq!(prefs.active_kubeconfig_id, Some(second));
        assert_eq!(
            prefs.active_kubeconfig_path(),
            Some(PathBuf::from("/configs/second.yaml"))
        );
        prefs.activate_kubeconfig(Some(first)).unwrap();
        assert_eq!(
            prefs.cluster.last_namespace_by_context["shared"],
            "first-ns"
        );
        prefs.remove_kubeconfig(first).unwrap();
        assert_eq!(prefs.active_kubeconfig_id, None);
        assert_eq!(
            prefs.cluster.last_namespace_by_context["shared"],
            "system-ns"
        );
        save_preferences(&file, &prefs).unwrap();
        let mut prefs = load_preferences(&file);
        prefs.remove_kubeconfig(second).unwrap();
        prefs
            .add_kubeconfig("Third".into(), "/configs/third.yaml".into())
            .unwrap();
        assert!(prefs.kubeconfigs[0].id > second);
        assert!(prefs.activate_kubeconfig(Some(first)).is_err());
    }
}
