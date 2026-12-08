use std::collections::HashSet;

use chrono::Utc;
use kube::discovery::Scope;
use kube::{Client, Discovery};
use serde::{Deserialize, Serialize};

use crate::k8s::client::{map_kube_error, request_with_timeout};
use crate::kubectl::error::KubectlError;

#[derive(Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum ResourceCategory {
    Workloads,
    Network,
    ConfigStorage,
    Cluster,
    Custom,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ApiResourceDescriptor {
    pub id: String,
    pub group: String,
    pub version: String,
    pub kind: String,
    pub plural: String,
    pub namespaced: bool,
    pub verbs: Vec<String>,
    pub short_names: Vec<String>,
    pub category: ResourceCategory,
    pub is_crd: bool,
    pub is_featured: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DiscoverySnapshot {
    pub resources: Vec<ApiResourceDescriptor>,
    pub crd_count: usize,
    pub discovered_at: String,
    pub warnings: Vec<String>,
}

const FEATURED_RESOURCES: &[(&str, &str)] = &[
    ("", "nodes"),
    ("autoscaling", "horizontalpodautoscalers"),
    ("", "persistentvolumeclaims"),
    ("networking.k8s.io", "ingresses"),
    ("", "configmaps"),
    ("", "secrets"),
    ("apps", "daemonsets"),
    ("batch", "cronjobs"),
];

pub fn build_resource_id(group: &str, version: &str, plural: &str) -> String {
    let g = if group.is_empty() { "core" } else { group };
    format!("{g}/{version}/{plural}")
}

pub fn is_builtin_group(group: &str) -> bool {
    matches!(
        group,
        "" | "apps"
            | "batch"
            | "autoscaling"
            | "networking.k8s.io"
            | "storage.k8s.io"
            | "rbac.authorization.k8s.io"
            | "policy"
            | "discovery.k8s.io"
            | "coordination.k8s.io"
            | "admissionregistration.k8s.io"
            | "apiextensions.k8s.io"
            | "certificates.k8s.io"
            | "events.k8s.io"
            | "flowcontrol.apiserver.k8s.io"
            | "node.k8s.io"
            | "scheduling.k8s.io"
            | "authentication.k8s.io"
            | "authorization.k8s.io"
            | "apiregistration.k8s.io"
    )
}

pub fn is_featured_resource(group: &str, plural: &str) -> bool {
    FEATURED_RESOURCES
        .iter()
        .any(|(g, p)| *g == group && *p == plural)
}

pub fn classify_resource_category(group: &str, plural: &str) -> ResourceCategory {
    if !is_builtin_group(group) {
        return ResourceCategory::Custom;
    }
    match (group, plural) {
        ("apps", "deployments" | "statefulsets" | "daemonsets" | "replicasets")
        | ("batch", "jobs" | "cronjobs")
        | ("", "pods" | "replicationcontrollers")
        | ("autoscaling", _) => ResourceCategory::Workloads,
        ("", "services" | "endpoints") | ("networking.k8s.io", _) | ("discovery.k8s.io", _) => {
            ResourceCategory::Network
        }
        ("", "configmaps" | "secrets" | "persistentvolumeclaims" | "persistentvolumes")
        | ("storage.k8s.io", _) => ResourceCategory::ConfigStorage,
        _ => ResourceCategory::Cluster,
    }
}

pub async fn discover_api_resources(client: &Client) -> Result<DiscoverySnapshot, KubectlError> {
    let discovery = request_with_timeout(Discovery::new(client.clone()).run())
        .await
        .map_err(|e| map_kube_error(&e, "discovery", "list"))?;

    let mut seen = HashSet::new();
    let mut resources = Vec::new();
    let warnings = Vec::new();

    for group in discovery.groups() {
        for (ar, caps) in group.recommended_resources() {
            if !caps.supports_operation(kube::discovery::verbs::LIST) {
                continue;
            }
            // Skip subresources (e.g. pods/log, pods/status)
            if ar.plural.contains('/') {
                continue;
            }
            let id = build_resource_id(&ar.group, &ar.version, &ar.plural);
            if !seen.insert(id.clone()) {
                continue;
            }

            let is_crd = !is_builtin_group(&ar.group);
            let category = classify_resource_category(&ar.group, &ar.plural);
            let is_featured = is_featured_resource(&ar.group, &ar.plural);

            let mut verbs = Vec::new();
            if caps.supports_operation(kube::discovery::verbs::GET) {
                verbs.push("get".to_string());
            }
            if caps.supports_operation(kube::discovery::verbs::LIST) {
                verbs.push("list".to_string());
            }
            if caps.supports_operation(kube::discovery::verbs::WATCH) {
                verbs.push("watch".to_string());
            }

            resources.push(ApiResourceDescriptor {
                id,
                group: ar.group.clone(),
                version: ar.version.clone(),
                kind: ar.kind.clone(),
                plural: ar.plural.clone(),
                namespaced: caps.scope == Scope::Namespaced,
                verbs,
                short_names: Vec::new(),
                category,
                is_crd,
                is_featured,
            });
        }
    }

    resources.sort_by(|a, b| {
        b.is_featured
            .cmp(&a.is_featured)
            .then_with(|| a.category.cmp(&b.category))
            .then_with(|| a.kind.cmp(&b.kind))
            .then_with(|| a.group.cmp(&b.group))
    });

    let crd_count = resources.iter().filter(|r| r.is_crd).count();

    Ok(DiscoverySnapshot {
        resources,
        crd_count,
        discovered_at: Utc::now().to_rfc3339(),
        warnings,
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn classifies_builtin_and_crd_resources_accurately() {
        assert_eq!(
            classify_resource_category("", "nodes"),
            ResourceCategory::Cluster
        );
        assert_eq!(
            classify_resource_category("autoscaling", "horizontalpodautoscalers"),
            ResourceCategory::Workloads
        );
        assert_eq!(
            classify_resource_category("networking.k8s.io", "ingresses"),
            ResourceCategory::Network
        );
        assert_eq!(
            classify_resource_category("", "persistentvolumeclaims"),
            ResourceCategory::ConfigStorage
        );
        assert_eq!(
            classify_resource_category("argoproj.io", "applications"),
            ResourceCategory::Custom
        );

        assert!(is_featured_resource("", "nodes"));
        assert!(is_featured_resource(
            "autoscaling",
            "horizontalpodautoscalers"
        ));
        assert!(!is_featured_resource("argoproj.io", "applications"));
        assert_eq!(build_resource_id("", "v1", "nodes"), "core/v1/nodes");
        assert_eq!(
            build_resource_id("argoproj.io", "v1alpha1", "applications"),
            "argoproj.io/v1alpha1/applications"
        );
    }
}
