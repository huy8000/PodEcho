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

fn default_true() -> bool {
    true
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct KubeconfigProfile {
    pub id: u64,
    pub name: String,
    pub path: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub context_name: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub server: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub group: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub note: Option<String>,
    #[serde(default)]
    pub read_only: bool,
    #[serde(default = "default_true")]
    pub allow_port_forward_in_read_only: bool,
    #[serde(default)]
    pub is_production: bool,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ClusterGroup {
    pub name: String,
    pub color: String,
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
    #[serde(default)]
    pub cluster_groups: Vec<ClusterGroup>,
    #[serde(default, skip_serializing_if = "HashMap::is_empty")]
    workspaces: HashMap<u64, ClusterPreferences>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    last_kubeconfig_id: Option<u64>,
}

impl AppPreferences {
    pub fn active_profile(&self) -> Option<&KubeconfigProfile> {
        let id = self.active_kubeconfig_id?;
        self.kubeconfigs.iter().find(|profile| profile.id == id)
    }

    pub fn active_kubeconfig_path(&self) -> Option<PathBuf> {
        self.active_profile()
            .map(|profile| PathBuf::from(&profile.path))
    }

    pub fn allocate_kubeconfig_id(&mut self) -> Result<u64, String> {
        let last = self.last_kubeconfig_id.unwrap_or(0).max(
            self.kubeconfigs
                .iter()
                .map(|profile| profile.id)
                .max()
                .unwrap_or(0),
        );
        let id = last.checked_add(1).ok_or("配置编号已耗尽")?;
        self.last_kubeconfig_id = Some(id);
        Ok(id)
    }

    #[allow(clippy::too_many_arguments)]
    pub fn push_kubeconfig_with_id(
        &mut self,
        id: u64,
        name: String,
        path: String,
        context_name: Option<String>,
        server: Option<String>,
        group: Option<String>,
        note: Option<String>,
    ) {
        self.kubeconfigs.push(KubeconfigProfile {
            id,
            name,
            path,
            context_name,
            server,
            group,
            note,
            read_only: false,
            allow_port_forward_in_read_only: true,
            is_production: false,
        });
    }

    pub fn set_profile_safety(
        &mut self,
        id: u64,
        read_only: Option<bool>,
        allow_port_forward_in_read_only: Option<bool>,
        is_production: Option<bool>,
    ) {
        if let Some(profile) = self.kubeconfigs.iter_mut().find(|p| p.id == id) {
            if let Some(ro) = read_only {
                profile.read_only = ro;
            }
            if let Some(allow_pf) = allow_port_forward_in_read_only {
                profile.allow_port_forward_in_read_only = allow_pf;
            }
            if let Some(prod) = is_production {
                profile.is_production = prod;
            }
        }
    }

    pub fn add_kubeconfig(
        &mut self,
        name: String,
        path: String,
        context_name: Option<String>,
        server: Option<String>,
        group: Option<String>,
        note: Option<String>,
    ) -> Result<u64, String> {
        let id = self.allocate_kubeconfig_id()?;
        self.push_kubeconfig_with_id(id, name, path, context_name, server, group, note);
        Ok(id)
    }

    pub fn activate_kubeconfig(&mut self, id: Option<u64>) -> Result<(), String> {
        if let Some(id) = id
            && !self.kubeconfigs.iter().any(|profile| profile.id == id)
        {
            return Err("找不到该集群配置".into());
        }
        if id != self.active_kubeconfig_id {
            let next = id
                .map(|target_id| self.workspaces.remove(&target_id).unwrap_or_default())
                .unwrap_or_default();
            let previous = std::mem::replace(&mut self.cluster, next);
            if let Some(prev_id) = self.active_kubeconfig_id {
                self.workspaces.insert(prev_id, previous);
            }
            self.active_kubeconfig_id = id;
        }
        Ok(())
    }

    pub fn remove_kubeconfig(&mut self, id: u64) -> Result<KubeconfigProfile, String> {
        let index = self
            .kubeconfigs
            .iter()
            .position(|profile| profile.id == id)
            .ok_or("找不到该集群配置")?;
        let removed = self.kubeconfigs.remove(index);
        if self.active_kubeconfig_id == Some(id) {
            let fallback = self.kubeconfigs.first().map(|profile| profile.id);
            let next = fallback
                .map(|target_id| self.workspaces.remove(&target_id).unwrap_or_default())
                .unwrap_or_default();
            self.cluster = next;
            self.active_kubeconfig_id = fallback;
        }
        self.workspaces.remove(&id);
        Ok(removed)
    }

    pub fn ensure_group(&mut self, name: &str, color: Option<&str>) {
        let trimmed = name.trim();
        if trimmed.is_empty() {
            return;
        }
        if self.cluster_groups.iter().any(|g| g.name == trimmed) {
            return;
        }
        const PALETTE: &[&str] = &[
            "blue", "emerald", "amber", "rose", "violet", "cyan", "slate",
        ];
        let resolved_color = color
            .map(str::trim)
            .filter(|c| PALETTE.contains(c))
            .unwrap_or_else(|| PALETTE[self.cluster_groups.len() % 6]);
        self.cluster_groups.push(ClusterGroup {
            name: trimmed.to_string(),
            color: resolved_color.to_string(),
        });
    }

    pub fn save_cluster_group(
        &mut self,
        name: String,
        color: String,
        old_name: Option<String>,
    ) -> Result<(), String> {
        let name = name.trim().to_string();
        if name.is_empty() || name.chars().count() > 40 {
            return Err("请输入 1–40 个字符的分组名称".into());
        }
        const PALETTE: &[&str] = &[
            "blue", "emerald", "amber", "rose", "violet", "cyan", "slate",
        ];
        let color = if PALETTE.contains(&color.trim()) {
            color.trim().to_string()
        } else {
            "blue".to_string()
        };

        if let Some(old) = old_name {
            let old_trimmed = old.trim();
            if old_trimmed != name && self.cluster_groups.iter().any(|g| g.name == name) {
                return Err("已存在同名分组".into());
            }
            if let Some(existing) = self
                .cluster_groups
                .iter_mut()
                .find(|g| g.name == old_trimmed)
            {
                existing.name = name.clone();
                existing.color = color;
            } else {
                self.cluster_groups.push(ClusterGroup {
                    name: name.clone(),
                    color,
                });
            }
            if old_trimmed != name {
                for profile in &mut self.kubeconfigs {
                    if profile.group.as_deref() == Some(old_trimmed) {
                        profile.group = Some(name.clone());
                    }
                }
            }
        } else {
            if self.cluster_groups.iter().any(|g| g.name == name) {
                return Err("已存在同名分组".into());
            }
            self.cluster_groups.push(ClusterGroup { name, color });
        }
        Ok(())
    }

    pub fn delete_cluster_group(&mut self, name: &str) {
        let trimmed = name.trim();
        self.cluster_groups.retain(|g| g.name != trimmed);
        for profile in &mut self.kubeconfigs {
            if profile.group.as_deref() == Some(trimmed) {
                profile.group = None;
            }
        }
    }

    pub fn frontend_view(&self) -> Self {
        Self {
            cluster: self.cluster.clone(),
            custom_kubectl_path: self.custom_kubectl_path.clone(),
            active_kubeconfig_id: self.active_kubeconfig_id,
            kubeconfigs: self.kubeconfigs.clone(),
            cluster_groups: self.cluster_groups.clone(),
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

pub fn managed_kubeconfigs_dir(prefs_path: &Path) -> PathBuf {
    prefs_path
        .parent()
        .filter(|dir| !dir.as_os_str().is_empty())
        .unwrap_or(Path::new("."))
        .join("kubeconfigs")
}

pub fn managed_kubeconfig_path(prefs_path: &Path, id: u64) -> PathBuf {
    managed_kubeconfigs_dir(prefs_path).join(format!("{id}.yaml"))
}

pub fn save_managed_kubeconfig_yaml(
    prefs_path: &Path,
    id: u64,
    yaml: &str,
) -> Result<PathBuf, String> {
    let target = managed_kubeconfig_path(prefs_path, id);
    prepare_managed_kubeconfig_yaml(prefs_path, yaml)?
        .persist(&target)
        .map_err(|e| format!("保存集群配置失败: {e}"))?;
    Ok(target)
}

pub fn prepare_managed_kubeconfig_yaml(
    prefs_path: &Path,
    yaml: &str,
) -> Result<tempfile::NamedTempFile, String> {
    let dir = managed_kubeconfigs_dir(prefs_path);
    std::fs::create_dir_all(&dir).map_err(|e| format!("创建集群配置目录失败: {e}"))?;
    let mut file = tempfile::Builder::new()
        .prefix("config-")
        .suffix(".yaml")
        .tempfile_in(&dir)
        .map_err(|e| format!("创建临时集群配置失败: {e}"))?;
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        file.as_file()
            .set_permissions(std::fs::Permissions::from_mode(0o600))
            .map_err(|e| format!("设置集群配置权限失败: {e}"))?;
    }
    file.write_all(yaml.as_bytes())
        .and_then(|_| file.as_file().sync_all())
        .map_err(|e| format!("写入集群配置失败: {e}"))?;
    Ok(file)
}

pub fn read_managed_kubeconfig_yaml(path: &Path) -> Result<String, String> {
    std::fs::read_to_string(path).map_err(|e| format!("读取集群配置失败: {e}"))
}

pub fn remove_managed_kubeconfig_file(prefs_path: &Path, path: &Path) {
    let dir = managed_kubeconfigs_dir(prefs_path);
    if path.starts_with(&dir) {
        let _ = std::fs::remove_file(path);
    }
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
        let first = prefs
            .add_kubeconfig(
                "First".into(),
                "/configs/first.yaml".into(),
                None,
                None,
                Some("开发".into()),
                None,
            )
            .unwrap();
        let second = prefs
            .add_kubeconfig(
                "Second".into(),
                "/configs/second.yaml".into(),
                None,
                None,
                None,
                Some("Staging cluster".into()),
            )
            .unwrap();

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
        // Removing active `first` falls back to remaining `second`
        prefs.remove_kubeconfig(first).unwrap();
        assert_eq!(prefs.active_kubeconfig_id, Some(second));
        save_preferences(&file, &prefs).unwrap();
        let mut prefs = load_preferences(&file);
        // Removing last `second` sets active to None
        prefs.remove_kubeconfig(second).unwrap();
        assert_eq!(prefs.active_kubeconfig_id, None);
        let third = prefs
            .add_kubeconfig(
                "Third".into(),
                "/configs/third.yaml".into(),
                None,
                None,
                None,
                None,
            )
            .unwrap();
        assert!(third > second);
        assert!(prefs.activate_kubeconfig(Some(first)).is_err());

        // Managed YAML save / read / safe removal
        let saved_path = save_managed_kubeconfig_yaml(&file, third, "apiVersion: v1\n").unwrap();
        assert!(saved_path.starts_with(managed_kubeconfigs_dir(&file)));
        assert_eq!(
            read_managed_kubeconfig_yaml(&saved_path).unwrap(),
            "apiVersion: v1\n"
        );
        remove_managed_kubeconfig_file(&file, &saved_path);
        assert!(!saved_path.exists());

        // External file outside managed dir must NOT be deleted
        let external = dir.path().join("external.yaml");
        std::fs::write(&external, "keep-me").unwrap();
        remove_managed_kubeconfig_file(&file, &external);
        assert!(external.exists());
    }

    #[test]
    fn manages_cluster_groups_with_rename_cascade_and_delete() {
        let mut prefs = AppPreferences::default();
        let id = prefs
            .add_kubeconfig(
                "prod-a".into(),
                "/tmp/a.yaml".into(),
                None,
                None,
                Some("prod".into()),
                None,
            )
            .unwrap();
        prefs.ensure_group("prod", Some("rose"));
        assert_eq!(prefs.cluster_groups.len(), 1);
        assert_eq!(prefs.cluster_groups[0].color, "rose");

        prefs
            .save_cluster_group("production".into(), "emerald".into(), Some("prod".into()))
            .unwrap();
        assert_eq!(prefs.cluster_groups[0].name, "production");
        assert_eq!(prefs.cluster_groups[0].color, "emerald");
        assert_eq!(
            prefs
                .kubeconfigs
                .iter()
                .find(|p| p.id == id)
                .unwrap()
                .group
                .as_deref(),
            Some("production")
        );

        prefs.delete_cluster_group("production");
        assert!(prefs.cluster_groups.is_empty());
        assert_eq!(
            prefs.kubeconfigs.iter().find(|p| p.id == id).unwrap().group,
            None
        );
    }

    #[test]
    fn deserializes_legacy_profiles_with_safe_defaults_and_persists_safety_flags() {
        let legacy_json = r#"{
            "activeKubeconfigId": 1,
            "kubeconfigs": [
                { "id": 1, "name": "legacy-cluster", "path": "/tmp/legacy.yaml" }
            ]
        }"#;
        let mut prefs: AppPreferences = serde_json::from_str(legacy_json).unwrap();
        let active = prefs.active_profile().unwrap();
        assert!(!active.read_only);
        assert!(active.allow_port_forward_in_read_only);
        assert!(!active.is_production);

        prefs.set_profile_safety(1, Some(true), Some(false), Some(true));
        let serialized = serde_json::to_string(&prefs).unwrap();
        let reloaded: AppPreferences = serde_json::from_str(&serialized).unwrap();
        let reloaded_active = reloaded.active_profile().unwrap();
        assert!(reloaded_active.read_only);
        assert!(!reloaded_active.allow_port_forward_in_read_only);
        assert!(reloaded_active.is_production);
    }
}
