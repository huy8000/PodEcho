use std::collections::{HashMap, HashSet};
use std::time::{Duration, Instant};

use k8s_openapi::api::apps::v1::{DaemonSet, Deployment, StatefulSet};
use k8s_openapi::api::autoscaling::v2::HorizontalPodAutoscaler;
use k8s_openapi::api::batch::v1::{CronJob, Job};
use k8s_openapi::api::core::v1::{ConfigMap, Node, PersistentVolumeClaim, Pod, Secret, Service};
use k8s_openapi::api::networking::v1::Ingress;
use kube::Client;
use kube::api::{Api, ListParams};
use serde::{Deserialize, Serialize};

use crate::k8s::client::request_with_timeout;
use crate::k8s::discovery::ApiResourceDescriptor;
use crate::k8s::dynamic::DynamicResourceRow;
use crate::k8s::models::NamespaceResourcesSnapshot;
use crate::k8s::models::ResourceLoadState;

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum SearchScope {
    CurrentNamespace,
    CurrentCluster,
    ConnectedClusters,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ClusterSearchItem {
    pub id: String,
    pub source_id: u64,
    pub cluster_name: String,
    pub context: String,
    pub namespace: String,
    pub kind: String,
    pub group: String,
    pub version: String,
    pub plural: String,
    pub namespaced: bool,
    pub name: String,
    pub subtitle: String,
    pub status_level: String,
    pub ip: Option<String>,
    pub labels: HashMap<String, String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ConnectedClusterInfo {
    pub source_id: u64,
    pub cluster_name: String,
    pub context: String,
    pub indexed_count: usize,
    pub is_active: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct GlobalSearchResult {
    pub items: Vec<ClusterSearchItem>,
    pub connected_clusters: Vec<ConnectedClusterInfo>,
    pub warnings: Vec<String>,
}

#[derive(Debug, Default)]
pub struct ClusterSearchIndex {
    entries: HashMap<String, ClusterSearchItem>,
    last_cluster_warmed_at: Option<Instant>,
}

pub struct ClusterSearchSnapshot {
    items: Vec<ClusterSearchItem>,
    loaded: HashSet<(&'static str, &'static str)>,
}

impl ClusterSearchIndex {
    pub fn len(&self) -> usize {
        self.entries.len()
    }

    pub fn is_empty(&self) -> bool {
        self.entries.is_empty()
    }

    pub fn needs_cluster_warm(&self, ttl: Duration) -> bool {
        match self.last_cluster_warmed_at {
            None => true,
            Some(at) => at.elapsed() >= ttl,
        }
    }

    pub fn replace_cluster_snapshot(&mut self, snapshot: ClusterSearchSnapshot) {
        self.entries.retain(|_, item| {
            !snapshot
                .loaded
                .contains(&(item.group.as_str(), item.plural.as_str()))
        });
        for item in snapshot.items {
            self.upsert(item);
        }
        self.last_cluster_warmed_at = Some(Instant::now());
    }

    pub fn upsert(&mut self, item: ClusterSearchItem) {
        self.entries.insert(item.id.clone(), item);
    }

    pub fn replace_namespace_snapshot(
        &mut self,
        source_id: u64,
        cluster_name: &str,
        snapshot: &NamespaceResourcesSnapshot,
    ) {
        // 移除该集群该命名空间下的旧 Workload/Pod 条目后重新写入
        self.entries.retain(|_, item| {
            !(item.namespace == snapshot.namespace
                && matches!(
                    item.kind.as_str(),
                    "Deployment" | "StatefulSet" | "Job" | "Pod"
                ))
        });

        if let ResourceLoadState::Loaded(deps) = &snapshot.deployments {
            for d in deps {
                self.upsert(ClusterSearchItem {
                    id: item_key(
                        source_id,
                        "Deployment",
                        "apps",
                        &snapshot.namespace,
                        &d.name,
                    ),
                    source_id,
                    cluster_name: cluster_name.to_string(),
                    context: snapshot.context.clone(),
                    namespace: snapshot.namespace.clone(),
                    kind: "Deployment".into(),
                    group: "apps".into(),
                    version: "v1".into(),
                    plural: "deployments".into(),
                    namespaced: true,
                    name: d.name.clone(),
                    subtitle: format!(
                        "{}/{} 就绪 · {} 个 Pod",
                        d.ready_replicas,
                        d.desired_replicas,
                        d.pods.len()
                    ),
                    status_level: if d.ready_replicas >= d.desired_replicas {
                        "ok"
                    } else {
                        "warn"
                    }
                    .into(),
                    ip: None,
                    labels: HashMap::new(),
                });
                for p in &d.pods {
                    self.upsert(pod_item_to_search(
                        source_id,
                        cluster_name,
                        &snapshot.context,
                        &snapshot.namespace,
                        p.name.clone(),
                        p.pod_ip.clone(),
                        p.phase.clone(),
                        p.restart_count,
                    ));
                }
            }
        }
        if let ResourceLoadState::Loaded(sts) = &snapshot.statefulsets {
            for s in sts {
                self.upsert(ClusterSearchItem {
                    id: item_key(
                        source_id,
                        "StatefulSet",
                        "apps",
                        &snapshot.namespace,
                        &s.name,
                    ),
                    source_id,
                    cluster_name: cluster_name.to_string(),
                    context: snapshot.context.clone(),
                    namespace: snapshot.namespace.clone(),
                    kind: "StatefulSet".into(),
                    group: "apps".into(),
                    version: "v1".into(),
                    plural: "statefulsets".into(),
                    namespaced: true,
                    name: s.name.clone(),
                    subtitle: format!(
                        "{}/{} 就绪 · {} 个 Pod",
                        s.ready_replicas,
                        s.desired_replicas,
                        s.pods.len()
                    ),
                    status_level: if s.ready_replicas >= s.desired_replicas {
                        "ok"
                    } else {
                        "warn"
                    }
                    .into(),
                    ip: None,
                    labels: HashMap::new(),
                });
                for p in &s.pods {
                    self.upsert(pod_item_to_search(
                        source_id,
                        cluster_name,
                        &snapshot.context,
                        &snapshot.namespace,
                        p.name.clone(),
                        p.pod_ip.clone(),
                        p.phase.clone(),
                        p.restart_count,
                    ));
                }
            }
        }
        if let ResourceLoadState::Loaded(jobs) = &snapshot.jobs {
            for j in jobs {
                self.upsert(ClusterSearchItem {
                    id: item_key(source_id, "Job", "batch", &snapshot.namespace, &j.name),
                    source_id,
                    cluster_name: cluster_name.to_string(),
                    context: snapshot.context.clone(),
                    namespace: snapshot.namespace.clone(),
                    kind: "Job".into(),
                    group: "batch".into(),
                    version: "v1".into(),
                    plural: "jobs".into(),
                    namespaced: true,
                    name: j.name.clone(),
                    subtitle: format!("{} 个 Pod", j.pods.len()),
                    status_level: "neutral".into(),
                    ip: None,
                    labels: HashMap::new(),
                });
            }
        }
        for p in &snapshot.standalone_pods {
            self.upsert(pod_item_to_search(
                source_id,
                cluster_name,
                &snapshot.context,
                &snapshot.namespace,
                p.name.clone(),
                p.pod_ip.clone(),
                p.phase.clone(),
                p.restart_count,
            ));
        }
    }

    pub fn replace_dynamic_rows(
        &mut self,
        source_id: u64,
        cluster_name: &str,
        context: &str,
        descriptor: &ApiResourceDescriptor,
        namespace: Option<&str>,
        rows: &[DynamicResourceRow],
    ) {
        let namespace = namespace.map(str::trim).filter(|value| !value.is_empty());
        self.entries.retain(|_, item| {
            !(item.source_id == source_id
                && item.context == context
                && item.group == descriptor.group
                && item.plural == descriptor.plural
                && item.namespaced == descriptor.namespaced
                && (!descriptor.namespaced || namespace.is_none_or(|ns| item.namespace == ns)))
        });
        for r in rows {
            self.upsert(ClusterSearchItem {
                id: item_key(source_id, &r.kind, &r.group, &r.namespace, &r.name),
                source_id,
                cluster_name: cluster_name.to_string(),
                context: context.to_string(),
                namespace: r.namespace.clone(),
                kind: r.kind.clone(),
                group: r.group.clone(),
                version: r.version.clone(),
                plural: r.plural.clone(),
                namespaced: descriptor.namespaced,
                name: r.name.clone(),
                subtitle: if r.namespace.is_empty() {
                    r.status.clone()
                } else {
                    format!("{} · {}", r.namespace, r.status)
                },
                status_level: r.status_level.clone(),
                ip: r.cells.get("internalIp").cloned(),
                labels: r.labels.clone(),
            });
        }
    }

    pub fn snapshot_items(&self) -> Vec<ClusterSearchItem> {
        self.entries.values().cloned().collect()
    }
}

#[allow(clippy::too_many_arguments)]
fn pod_item_to_search(
    source_id: u64,
    cluster_name: &str,
    context: &str,
    namespace: &str,
    name: String,
    ip: Option<String>,
    phase: String,
    restarts: u32,
) -> ClusterSearchItem {
    let status_level = match phase.as_str() {
        "Running" | "Succeeded" => {
            if restarts > 0 {
                "warn"
            } else {
                "ok"
            }
        }
        "Pending" => "warn",
        _ => "danger",
    };
    ClusterSearchItem {
        id: item_key(source_id, "Pod", "", namespace, &name),
        source_id,
        cluster_name: cluster_name.to_string(),
        context: context.to_string(),
        namespace: namespace.to_string(),
        kind: "Pod".into(),
        group: "".into(),
        version: "v1".into(),
        plural: "pods".into(),
        namespaced: true,
        name,
        subtitle: format!("{phase} · {restarts} 次重启"),
        status_level: status_level.into(),
        ip,
        labels: HashMap::new(),
    }
}

pub fn item_key(source_id: u64, kind: &str, group: &str, namespace: &str, name: &str) -> String {
    format!("{source_id}:{group}/{kind}/{namespace}/{name}")
}

/// 预热指定集群的全命名空间核心资源索引（单类资源 403 静默跳过，不报错）。
pub async fn warm_cluster_search_index(
    client: &Client,
    source_id: u64,
    cluster_name: &str,
    context: &str,
) -> ClusterSearchSnapshot {
    let lp = ListParams::default();
    let deploys_api = Api::<Deployment>::all(client.clone());
    let sts_api = Api::<StatefulSet>::all(client.clone());
    let ds_api = Api::<DaemonSet>::all(client.clone());
    let jobs_api = Api::<Job>::all(client.clone());
    let cj_api = Api::<CronJob>::all(client.clone());
    let pods_api = Api::<Pod>::all(client.clone());
    let svcs_api = Api::<Service>::all(client.clone());
    let ings_api = Api::<Ingress>::all(client.clone());
    let nodes_api = Api::<Node>::all(client.clone());
    let hpas_api = Api::<HorizontalPodAutoscaler>::all(client.clone());
    let pvcs_api = Api::<PersistentVolumeClaim>::all(client.clone());
    let cms_api = Api::<ConfigMap>::all(client.clone());
    let secrets_api = Api::<Secret>::all(client.clone());
    let (deploys, sts, ds, jobs, cj, pods, svcs, ings, nodes, hpas, pvcs, cms, secrets) = tokio::join!(
        request_with_timeout(deploys_api.list(&lp)),
        request_with_timeout(sts_api.list(&lp)),
        request_with_timeout(ds_api.list(&lp)),
        request_with_timeout(jobs_api.list(&lp)),
        request_with_timeout(cj_api.list(&lp)),
        request_with_timeout(pods_api.list(&lp)),
        request_with_timeout(svcs_api.list(&lp)),
        request_with_timeout(ings_api.list(&lp)),
        request_with_timeout(nodes_api.list(&lp)),
        request_with_timeout(hpas_api.list(&lp)),
        request_with_timeout(pvcs_api.list(&lp)),
        request_with_timeout(cms_api.list(&lp)),
        request_with_timeout(secrets_api.list(&lp)),
    );

    let mut out = Vec::new();
    let mut loaded = HashSet::new();
    if let Ok(list) = deploys {
        loaded.insert(("apps", "deployments"));
        for d in list.items {
            let name = d.metadata.name.unwrap_or_default();
            let ns = d.metadata.namespace.unwrap_or_default();
            let ready = d
                .status
                .as_ref()
                .and_then(|s| s.ready_replicas)
                .unwrap_or(0);
            let desired = d.spec.as_ref().and_then(|s| s.replicas).unwrap_or(1);
            out.push(ClusterSearchItem {
                id: item_key(source_id, "Deployment", "apps", &ns, &name),
                source_id,
                cluster_name: cluster_name.into(),
                context: context.into(),
                namespace: ns,
                kind: "Deployment".into(),
                group: "apps".into(),
                version: "v1".into(),
                plural: "deployments".into(),
                namespaced: true,
                name,
                subtitle: format!("{ready}/{desired} 就绪"),
                status_level: if ready >= desired { "ok" } else { "warn" }.into(),
                ip: None,
                labels: d.metadata.labels.unwrap_or_default().into_iter().collect(),
            });
        }
    }
    if let Ok(list) = sts {
        loaded.insert(("apps", "statefulsets"));
        for s in list.items {
            let name = s.metadata.name.unwrap_or_default();
            let ns = s.metadata.namespace.unwrap_or_default();
            let ready = s
                .status
                .as_ref()
                .and_then(|st| st.ready_replicas)
                .unwrap_or(0);
            let desired = s.spec.as_ref().and_then(|sp| sp.replicas).unwrap_or(1);
            out.push(ClusterSearchItem {
                id: item_key(source_id, "StatefulSet", "apps", &ns, &name),
                source_id,
                cluster_name: cluster_name.into(),
                context: context.into(),
                namespace: ns,
                kind: "StatefulSet".into(),
                group: "apps".into(),
                version: "v1".into(),
                plural: "statefulsets".into(),
                namespaced: true,
                name,
                subtitle: format!("{ready}/{desired} 就绪"),
                status_level: if ready >= desired { "ok" } else { "warn" }.into(),
                ip: None,
                labels: s.metadata.labels.unwrap_or_default().into_iter().collect(),
            });
        }
    }
    if let Ok(list) = ds {
        loaded.insert(("apps", "daemonsets"));
        for d in list.items {
            let name = d.metadata.name.unwrap_or_default();
            let ns = d.metadata.namespace.unwrap_or_default();
            let ready = d.status.as_ref().map(|s| s.number_ready).unwrap_or(0);
            let desired = d
                .status
                .as_ref()
                .map(|s| s.desired_number_scheduled)
                .unwrap_or(0);
            out.push(ClusterSearchItem {
                id: item_key(source_id, "DaemonSet", "apps", &ns, &name),
                source_id,
                cluster_name: cluster_name.into(),
                context: context.into(),
                namespace: ns,
                kind: "DaemonSet".into(),
                group: "apps".into(),
                version: "v1".into(),
                plural: "daemonsets".into(),
                namespaced: true,
                name,
                subtitle: format!("{ready}/{desired} 就绪"),
                status_level: if ready >= desired { "ok" } else { "warn" }.into(),
                ip: None,
                labels: d.metadata.labels.unwrap_or_default().into_iter().collect(),
            });
        }
    }
    if let Ok(list) = jobs {
        loaded.insert(("batch", "jobs"));
        for j in list.items {
            let name = j.metadata.name.unwrap_or_default();
            let ns = j.metadata.namespace.unwrap_or_default();
            out.push(ClusterSearchItem {
                id: item_key(source_id, "Job", "batch", &ns, &name),
                source_id,
                cluster_name: cluster_name.into(),
                context: context.into(),
                namespace: ns,
                kind: "Job".into(),
                group: "batch".into(),
                version: "v1".into(),
                plural: "jobs".into(),
                namespaced: true,
                name,
                subtitle: "Job".into(),
                status_level: "neutral".into(),
                ip: None,
                labels: j.metadata.labels.unwrap_or_default().into_iter().collect(),
            });
        }
    }
    if let Ok(list) = cj {
        loaded.insert(("batch", "cronjobs"));
        for c in list.items {
            let name = c.metadata.name.unwrap_or_default();
            let ns = c.metadata.namespace.unwrap_or_default();
            let sched = c
                .spec
                .as_ref()
                .map(|s| s.schedule.clone())
                .unwrap_or_default();
            out.push(ClusterSearchItem {
                id: item_key(source_id, "CronJob", "batch", &ns, &name),
                source_id,
                cluster_name: cluster_name.into(),
                context: context.into(),
                namespace: ns,
                kind: "CronJob".into(),
                group: "batch".into(),
                version: "v1".into(),
                plural: "cronjobs".into(),
                namespaced: true,
                name,
                subtitle: sched,
                status_level: "ok".into(),
                ip: None,
                labels: c.metadata.labels.unwrap_or_default().into_iter().collect(),
            });
        }
    }
    if let Ok(list) = pods {
        loaded.insert(("", "pods"));
        for p in list.items {
            let name = p.metadata.name.unwrap_or_default();
            let ns = p.metadata.namespace.unwrap_or_default();
            let phase = p
                .status
                .as_ref()
                .and_then(|s| s.phase.clone())
                .unwrap_or_else(|| "Unknown".into());
            let ip = p.status.as_ref().and_then(|s| s.pod_ip.clone());
            let restarts: u32 = p
                .status
                .as_ref()
                .and_then(|s| s.container_statuses.as_ref())
                .map(|cs| cs.iter().map(|c| c.restart_count.max(0) as u32).sum())
                .unwrap_or(0);
            out.push(pod_item_to_search(
                source_id,
                cluster_name,
                context,
                &ns,
                name,
                ip,
                phase,
                restarts,
            ));
        }
    }
    if let Ok(list) = svcs {
        loaded.insert(("", "services"));
        for s in list.items {
            let name = s.metadata.name.unwrap_or_default();
            let ns = s.metadata.namespace.unwrap_or_default();
            let svc_type = s
                .spec
                .as_ref()
                .and_then(|sp| sp.type_.clone())
                .unwrap_or_else(|| "ClusterIP".into());
            let cip = s.spec.as_ref().and_then(|sp| sp.cluster_ip.clone());
            out.push(ClusterSearchItem {
                id: item_key(source_id, "Service", "", &ns, &name),
                source_id,
                cluster_name: cluster_name.into(),
                context: context.into(),
                namespace: ns,
                kind: "Service".into(),
                group: "".into(),
                version: "v1".into(),
                plural: "services".into(),
                namespaced: true,
                name,
                subtitle: format!("{svc_type} {}", cip.as_deref().unwrap_or("")),
                status_level: "ok".into(),
                ip: cip,
                labels: s.metadata.labels.unwrap_or_default().into_iter().collect(),
            });
        }
    }
    if let Ok(list) = ings {
        loaded.insert(("networking.k8s.io", "ingresses"));
        for ing in list.items {
            let name = ing.metadata.name.unwrap_or_default();
            let ns = ing.metadata.namespace.unwrap_or_default();
            out.push(ClusterSearchItem {
                id: item_key(source_id, "Ingress", "networking.k8s.io", &ns, &name),
                source_id,
                cluster_name: cluster_name.into(),
                context: context.into(),
                namespace: ns,
                kind: "Ingress".into(),
                group: "networking.k8s.io".into(),
                version: "v1".into(),
                plural: "ingresses".into(),
                namespaced: true,
                name,
                subtitle: "Ingress".into(),
                status_level: "ok".into(),
                ip: None,
                labels: ing
                    .metadata
                    .labels
                    .unwrap_or_default()
                    .into_iter()
                    .collect(),
            });
        }
    }
    if let Ok(list) = nodes {
        loaded.insert(("", "nodes"));
        for n in list.items {
            let name = n.metadata.name.unwrap_or_default();
            let ready = n
                .status
                .as_ref()
                .and_then(|s| s.conditions.as_ref())
                .and_then(|cs| cs.iter().find(|c| c.type_ == "Ready"))
                .map(|c| c.status == "True")
                .unwrap_or(false);
            let ip = n
                .status
                .as_ref()
                .and_then(|s| s.addresses.as_ref())
                .and_then(|addrs| addrs.iter().find(|a| a.type_ == "InternalIP"))
                .map(|a| a.address.clone());
            out.push(ClusterSearchItem {
                id: item_key(source_id, "Node", "", "", &name),
                source_id,
                cluster_name: cluster_name.into(),
                context: context.into(),
                namespace: String::new(),
                kind: "Node".into(),
                group: "".into(),
                version: "v1".into(),
                plural: "nodes".into(),
                namespaced: false,
                name,
                subtitle: if ready {
                    "Ready".into()
                } else {
                    "NotReady".into()
                },
                status_level: if ready { "ok" } else { "danger" }.into(),
                ip,
                labels: n.metadata.labels.unwrap_or_default().into_iter().collect(),
            });
        }
    }
    if let Ok(list) = hpas {
        loaded.insert(("autoscaling", "horizontalpodautoscalers"));
        for h in list.items {
            let name = h.metadata.name.unwrap_or_default();
            let ns = h.metadata.namespace.unwrap_or_default();
            out.push(ClusterSearchItem {
                id: item_key(
                    source_id,
                    "HorizontalPodAutoscaler",
                    "autoscaling",
                    &ns,
                    &name,
                ),
                source_id,
                cluster_name: cluster_name.into(),
                context: context.into(),
                namespace: ns,
                kind: "HorizontalPodAutoscaler".into(),
                group: "autoscaling".into(),
                version: "v2".into(),
                plural: "horizontalpodautoscalers".into(),
                namespaced: true,
                name,
                subtitle: "HPA".into(),
                status_level: "ok".into(),
                ip: None,
                labels: h.metadata.labels.unwrap_or_default().into_iter().collect(),
            });
        }
    }
    if let Ok(list) = pvcs {
        loaded.insert(("", "persistentvolumeclaims"));
        for p in list.items {
            let name = p.metadata.name.unwrap_or_default();
            let ns = p.metadata.namespace.unwrap_or_default();
            let phase = p
                .status
                .as_ref()
                .and_then(|s| s.phase.clone())
                .unwrap_or_else(|| "Pending".into());
            out.push(ClusterSearchItem {
                id: item_key(source_id, "PersistentVolumeClaim", "", &ns, &name),
                source_id,
                cluster_name: cluster_name.into(),
                context: context.into(),
                namespace: ns,
                kind: "PersistentVolumeClaim".into(),
                group: "".into(),
                version: "v1".into(),
                plural: "persistentvolumeclaims".into(),
                namespaced: true,
                name,
                subtitle: phase.clone(),
                status_level: if phase == "Bound" { "ok" } else { "warn" }.into(),
                ip: None,
                labels: p.metadata.labels.unwrap_or_default().into_iter().collect(),
            });
        }
    }
    if let Ok(list) = cms {
        loaded.insert(("", "configmaps"));
        for c in list.items {
            let name = c.metadata.name.unwrap_or_default();
            let ns = c.metadata.namespace.unwrap_or_default();
            out.push(ClusterSearchItem {
                id: item_key(source_id, "ConfigMap", "", &ns, &name),
                source_id,
                cluster_name: cluster_name.into(),
                context: context.into(),
                namespace: ns,
                kind: "ConfigMap".into(),
                group: "".into(),
                version: "v1".into(),
                plural: "configmaps".into(),
                namespaced: true,
                name,
                subtitle: "ConfigMap".into(),
                status_level: "neutral".into(),
                ip: None,
                labels: c.metadata.labels.unwrap_or_default().into_iter().collect(),
            });
        }
    }
    if let Ok(list) = secrets {
        loaded.insert(("", "secrets"));
        for s in list.items {
            let name = s.metadata.name.unwrap_or_default();
            let ns = s.metadata.namespace.unwrap_or_default();
            let stype = s.type_.unwrap_or_else(|| "Opaque".into());
            out.push(ClusterSearchItem {
                id: item_key(source_id, "Secret", "", &ns, &name),
                source_id,
                cluster_name: cluster_name.into(),
                context: context.into(),
                namespace: ns,
                kind: "Secret".into(),
                group: "".into(),
                version: "v1".into(),
                plural: "secrets".into(),
                namespaced: true,
                name,
                subtitle: stype,
                status_level: "neutral".into(),
                ip: None,
                labels: s.metadata.labels.unwrap_or_default().into_iter().collect(),
            });
        }
    }
    ClusterSearchSnapshot { items: out, loaded }
}

pub fn filter_and_rank_search_items(
    items: Vec<ClusterSearchItem>,
    query: &str,
    limit: usize,
) -> Vec<ClusterSearchItem> {
    let q = query.trim().to_ascii_lowercase();
    if q.is_empty() {
        let mut sorted = items;
        sorted.sort_by(|a, b| a.name.cmp(&b.name).then_with(|| a.kind.cmp(&b.kind)));
        sorted.truncate(limit);
        return sorted;
    }

    let mut scored: Vec<(u8, ClusterSearchItem)> = items
        .into_iter()
        .filter_map(|item| {
            let name_l = item.name.to_ascii_lowercase();
            let kind_l = item.kind.to_ascii_lowercase();
            let ns_l = item.namespace.to_ascii_lowercase();
            let cluster_l = item.cluster_name.to_ascii_lowercase();
            let ip_match = item
                .ip
                .as_deref()
                .map(|ip| ip.to_ascii_lowercase().contains(&q))
                .unwrap_or(false);
            let label_match = item.labels.iter().any(|(k, v)| {
                k.to_ascii_lowercase().contains(&q) || v.to_ascii_lowercase().contains(&q)
            });

            let score = if name_l == q {
                0
            } else if name_l.starts_with(&q) {
                1
            } else if name_l.contains(&q) {
                2
            } else if ip_match {
                3
            } else if kind_l.contains(&q)
                || ns_l.contains(&q)
                || cluster_l.contains(&q)
                || label_match
            {
                4
            } else {
                return None;
            };
            Some((score, item))
        })
        .collect();

    scored.sort_by(|a, b| {
        a.0.cmp(&b.0)
            .then_with(|| a.1.name.cmp(&b.1.name))
            .then_with(|| a.1.cluster_name.cmp(&b.1.cluster_name))
    });
    scored.truncate(limit);
    scored.into_iter().map(|(_, item)| item).collect()
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::k8s::discovery::ResourceCategory;

    #[test]
    fn search_removes_deleted_rows_only_from_successfully_refreshed_scopes() {
        let descriptor = ApiResourceDescriptor {
            id: "core/v1/services".into(),
            group: String::new(),
            version: "v1".into(),
            kind: "Service".into(),
            plural: "services".into(),
            namespaced: true,
            verbs: Vec::new(),
            short_names: Vec::new(),
            category: ResourceCategory::Network,
            is_crd: false,
            is_featured: false,
        };
        let row = |namespace: &str| -> DynamicResourceRow {
            serde_json::from_value(serde_json::json!({
                "uid": namespace, "name": "sample", "namespace": namespace,
                "kind": "Service", "group": "", "version": "v1", "plural": "services",
                "status": "Ready", "statusLevel": "ok", "cells": {}, "labels": {}, "age": "1m"
            }))
            .unwrap()
        };
        let mut index = ClusterSearchIndex::default();
        index.replace_dynamic_rows(
            1,
            "cluster",
            "ctx",
            &descriptor,
            None,
            &[row("a"), row("b")],
        );
        index.replace_dynamic_rows(1, "cluster", "ctx", &descriptor, Some("a"), &[]);
        assert_eq!(index.snapshot_items()[0].namespace, "b");
        index.replace_cluster_snapshot(ClusterSearchSnapshot {
            items: Vec::new(),
            loaded: HashSet::from([("apps", "deployments")]),
        });
        assert_eq!(index.len(), 1);
        index.replace_cluster_snapshot(ClusterSearchSnapshot {
            items: Vec::new(),
            loaded: HashSet::from([("", "services")]),
        });
        assert!(index.is_empty());
    }

    #[test]
    fn ranks_exact_prefix_ip_and_cross_cluster_items() {
        let items = vec![
            ClusterSearchItem {
                id: "1:svc".into(),
                source_id: 1,
                cluster_name: "Test".into(),
                context: "test".into(),
                namespace: "payments".into(),
                kind: "Service".into(),
                group: "".into(),
                version: "v1".into(),
                plural: "services".into(),
                namespaced: true,
                name: "my-orders-api".into(),
                subtitle: "ClusterIP".into(),
                status_level: "ok".into(),
                ip: Some("10.96.0.10".into()),
                labels: HashMap::new(),
            },
            ClusterSearchItem {
                id: "2:deploy".into(),
                source_id: 2,
                cluster_name: "Prod".into(),
                context: "prod".into(),
                namespace: "default".into(),
                kind: "Deployment".into(),
                group: "apps".into(),
                version: "v1".into(),
                plural: "deployments".into(),
                namespaced: true,
                name: "orders-gateway".into(),
                subtitle: "3/3 就绪".into(),
                status_level: "ok".into(),
                ip: None,
                labels: HashMap::new(),
            },
        ];

        let ranked = filter_and_rank_search_items(items.clone(), "orders", 20);
        assert_eq!(ranked.len(), 2);
        assert_eq!(ranked[0].name, "orders-gateway"); // prefix match wins

        let ip_ranked = filter_and_rank_search_items(items, "10.96.0.10", 20);
        assert_eq!(ip_ranked.len(), 1);
        assert_eq!(ip_ranked[0].cluster_name, "Test");
    }
}
