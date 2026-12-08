use std::collections::HashMap;

use crate::k8s::models::{
    ContainerInfo, ContainerPortInfo, EnvVarSummary, K8sContainerSpec, K8sContainerStatus,
    K8sDeployment, K8sEnvVar, K8sJob, K8sPod, K8sReplicaSet, K8sStatefulSet,
    NamespaceResourcesSnapshot, PodConditionInfo, PodItem, ResourceLoadState,
    ResourceRequirementsSummary, WorkloadItem, WorkloadKind,
};

/// 严格依据 Kubernetes `metadata.ownerReferences[].uid` 解析工作负载到 Pod 的真实归属关系，
/// 并在某类资源无权限（403）或出错时按资源独立降级，绝不整页失败。
pub fn resolve_ownership(
    context: &str,
    namespace: &str,
    deployments_state: ResourceLoadState<Vec<K8sDeployment>>,
    statefulsets_state: ResourceLoadState<Vec<K8sStatefulSet>>,
    jobs_state: ResourceLoadState<Vec<K8sJob>>,
    replicasets_state: ResourceLoadState<Vec<K8sReplicaSet>>,
    pods_state: ResourceLoadState<Vec<K8sPod>>,
) -> NamespaceResourcesSnapshot {
    let mut warnings = Vec::new();

    // 1. 建立 ReplicaSet UID -> 所属 Deployment (UID, Name) 映射，并收集每个 Deployment 关联的 ReplicaSet UID
    let mut rs_to_deploy: HashMap<String, (String, String)> = HashMap::new();
    let mut deploy_rs_uids: HashMap<String, Vec<String>> = HashMap::new();
    let replicasets_forbidden = match &replicasets_state {
        ResourceLoadState::Loaded(rs_list) => {
            for rs in rs_list {
                for owner in &rs.metadata.owner_references {
                    if owner.kind == "Deployment" {
                        rs_to_deploy.insert(
                            rs.metadata.uid.clone(),
                            (owner.uid.clone(), owner.name.clone()),
                        );
                        deploy_rs_uids
                            .entry(owner.uid.clone())
                            .or_default()
                            .push(rs.metadata.uid.clone());
                        break;
                    }
                }
            }
            false
        }
        ResourceLoadState::Forbidden(_) => {
            warnings.push("缺少 ReplicaSet 权限，无法按 Deployment 聚合 Pod".to_string());
            true
        }
        ResourceLoadState::Error(err) => {
            warnings.push(format!("ReplicaSet 加载失败（无法聚合 Deployment）：{err}"));
            false
        }
    };

    // 2. 收集已知 Workload UID 集合以便准确判定归属
    let mut deploy_uids: HashMap<String, String> = HashMap::new();
    if let ResourceLoadState::Loaded(deploys) = &deployments_state {
        for d in deploys {
            deploy_uids.insert(d.metadata.uid.clone(), d.metadata.name.clone());
        }
    }
    let mut sts_uids: HashMap<String, String> = HashMap::new();
    if let ResourceLoadState::Loaded(stss) = &statefulsets_state {
        for s in stss {
            sts_uids.insert(s.metadata.uid.clone(), s.metadata.name.clone());
        }
    }
    let mut job_uids: HashMap<String, String> = HashMap::new();
    if let ResourceLoadState::Loaded(jobs) = &jobs_state {
        for j in jobs {
            job_uids.insert(j.metadata.uid.clone(), j.metadata.name.clone());
        }
    }

    // 3. 解析 Pod 并按 ownerReferences[].uid 归组
    let mut pods_by_owner_uid: HashMap<String, Vec<PodItem>> = HashMap::new();
    let mut standalone_pods = Vec::new();
    let mut all_pods = Vec::new();

    let resolved_pods_state = match pods_state {
        ResourceLoadState::Loaded(raw_pods) => {
            for raw in raw_pods {
                let (owner_uid, owner_kind, owner_name) =
                    find_pod_owner(&raw, &rs_to_deploy, &deploy_uids, &sts_uids, &job_uids);
                let pod_item = convert_pod(raw, owner_kind, owner_name);
                all_pods.push(pod_item.clone());
                if let Some(uid) = owner_uid {
                    pods_by_owner_uid.entry(uid).or_default().push(pod_item);
                } else {
                    standalone_pods.push(pod_item);
                }
            }
            all_pods.sort_by(|a, b| a.name.cmp(&b.name));
            standalone_pods.sort_by(|a, b| a.name.cmp(&b.name));
            ResourceLoadState::Loaded(all_pods.clone())
        }
        ResourceLoadState::Forbidden(msg) => {
            warnings.push(format!("无权查看 Pod 列表：{msg}"));
            ResourceLoadState::Forbidden(msg)
        }
        ResourceLoadState::Error(err) => {
            warnings.push(format!("Pod 列表加载失败：{err}"));
            ResourceLoadState::Error(err)
        }
    };

    // 4. 组装工作负载视图并填充 related_uids
    let deployments = match deployments_state {
        ResourceLoadState::Loaded(list) => {
            let mut items: Vec<WorkloadItem> = list
                .into_iter()
                .map(|d| {
                    let mut pods = pods_by_owner_uid
                        .remove(&d.metadata.uid)
                        .unwrap_or_default();
                    pods.sort_by(|a, b| a.name.cmp(&b.name));

                    let mut related_uids = vec![d.metadata.uid.clone()];
                    if let Some(rs_uids) = deploy_rs_uids.get(&d.metadata.uid) {
                        related_uids.extend(rs_uids.iter().cloned());
                    }
                    related_uids.extend(pods.iter().map(|p| p.uid.clone()));

                    WorkloadItem {
                        uid: d.metadata.uid,
                        kind: WorkloadKind::Deployment,
                        name: d.metadata.name,
                        namespace: d.metadata.namespace,
                        desired_replicas: d.spec.replicas.unwrap_or(0),
                        ready_replicas: d.status.ready_replicas.unwrap_or(0),
                        pods,
                        related_uids,
                    }
                })
                .collect();
            items.sort_by(|a, b| a.name.cmp(&b.name));
            ResourceLoadState::Loaded(items)
        }
        ResourceLoadState::Forbidden(msg) => {
            warnings.push("缺少 Deployment 权限，已跳过 Deployment 分组".to_string());
            ResourceLoadState::Forbidden(msg)
        }
        ResourceLoadState::Error(err) => {
            warnings.push(format!("Deployment 加载失败：{err}"));
            ResourceLoadState::Error(err)
        }
    };

    let statefulsets = match statefulsets_state {
        ResourceLoadState::Loaded(list) => {
            let mut items: Vec<WorkloadItem> = list
                .into_iter()
                .map(|s| {
                    let mut pods = pods_by_owner_uid
                        .remove(&s.metadata.uid)
                        .unwrap_or_default();
                    pods.sort_by(|a, b| a.name.cmp(&b.name));

                    let mut related_uids = vec![s.metadata.uid.clone()];
                    related_uids.extend(pods.iter().map(|p| p.uid.clone()));

                    WorkloadItem {
                        uid: s.metadata.uid,
                        kind: WorkloadKind::StatefulSet,
                        name: s.metadata.name,
                        namespace: s.metadata.namespace,
                        desired_replicas: s.spec.replicas.unwrap_or(0),
                        ready_replicas: s.status.ready_replicas.unwrap_or(0),
                        pods,
                        related_uids,
                    }
                })
                .collect();
            items.sort_by(|a, b| a.name.cmp(&b.name));
            ResourceLoadState::Loaded(items)
        }
        ResourceLoadState::Forbidden(msg) => {
            warnings.push("缺少 StatefulSet 权限，已跳过 StatefulSet 分组".to_string());
            ResourceLoadState::Forbidden(msg)
        }
        ResourceLoadState::Error(err) => {
            warnings.push(format!("StatefulSet 加载失败：{err}"));
            ResourceLoadState::Error(err)
        }
    };

    let jobs = match jobs_state {
        ResourceLoadState::Loaded(list) => {
            let mut items: Vec<WorkloadItem> = list
                .into_iter()
                .map(|j| {
                    let mut pods = pods_by_owner_uid
                        .remove(&j.metadata.uid)
                        .unwrap_or_default();
                    pods.sort_by(|a, b| a.name.cmp(&b.name));

                    let mut related_uids = vec![j.metadata.uid.clone()];
                    related_uids.extend(pods.iter().map(|p| p.uid.clone()));

                    WorkloadItem {
                        uid: j.metadata.uid,
                        kind: WorkloadKind::Job,
                        name: j.metadata.name,
                        namespace: j.metadata.namespace,
                        desired_replicas: j.spec.completions.unwrap_or(1),
                        ready_replicas: j.status.succeeded.unwrap_or(0),
                        pods,
                        related_uids,
                    }
                })
                .collect();
            items.sort_by(|a, b| a.name.cmp(&b.name));
            ResourceLoadState::Loaded(items)
        }
        ResourceLoadState::Forbidden(msg) => {
            warnings.push("缺少 Job 权限，已跳过 Job 分组".to_string());
            ResourceLoadState::Forbidden(msg)
        }
        ResourceLoadState::Error(err) => {
            warnings.push(format!("Job 加载失败：{err}"));
            ResourceLoadState::Error(err)
        }
    };

    NamespaceResourcesSnapshot {
        context: context.to_string(),
        namespace: namespace.to_string(),
        deployments,
        statefulsets,
        jobs,
        pods_state: resolved_pods_state,
        replicasets_forbidden,
        standalone_pods,
        all_pods,
        warnings,
    }
}

fn find_pod_owner(
    pod: &K8sPod,
    rs_to_deploy: &HashMap<String, (String, String)>,
    deploy_uids: &HashMap<String, String>,
    sts_uids: &HashMap<String, String>,
    job_uids: &HashMap<String, String>,
) -> (Option<String>, Option<WorkloadKind>, Option<String>) {
    for owner in &pod.metadata.owner_references {
        match owner.kind.as_str() {
            "ReplicaSet" => {
                if let Some((deploy_uid, deploy_name)) = rs_to_deploy.get(&owner.uid) {
                    if deploy_uids.contains_key(deploy_uid) || deploy_uids.is_empty() {
                        return (
                            Some(deploy_uid.clone()),
                            Some(WorkloadKind::Deployment),
                            Some(deploy_name.clone()),
                        );
                    }
                }
            }
            "StatefulSet" => {
                if sts_uids.contains_key(&owner.uid) {
                    return (
                        Some(owner.uid.clone()),
                        Some(WorkloadKind::StatefulSet),
                        Some(owner.name.clone()),
                    );
                }
            }
            "Job" => {
                if job_uids.contains_key(&owner.uid) {
                    return (
                        Some(owner.uid.clone()),
                        Some(WorkloadKind::Job),
                        Some(owner.name.clone()),
                    );
                }
            }
            _ => {}
        }
    }
    (None, None, None)
}

fn convert_pod(
    pod: K8sPod,
    owner_kind: Option<WorkloadKind>,
    owner_name: Option<String>,
) -> PodItem {
    let mut ready_containers = 0u32;
    let mut restart_count = 0u32;
    let containers = build_container_list(
        &pod.spec.containers,
        &pod.status.container_statuses,
        &mut ready_containers,
        &mut restart_count,
    );

    let mut init_ready = 0u32;
    let mut init_restarts = 0u32;
    let init_containers = build_container_list(
        &pod.spec.init_containers,
        &pod.status.init_container_statuses,
        &mut init_ready,
        &mut init_restarts,
    );

    let mut conditions: Vec<PodConditionInfo> = pod
        .status
        .conditions
        .into_iter()
        .map(|c| PodConditionInfo {
            condition_type: c.condition_type,
            status: c.status,
            reason: c.reason.filter(|s| !s.is_empty()),
            message: c.message.filter(|s| !s.is_empty()),
            last_transition_time: c.last_transition_time,
        })
        .collect();
    conditions.sort_by(|a, b| {
        condition_rank(&a.condition_type)
            .cmp(&condition_rank(&b.condition_type))
            .then_with(|| a.condition_type.cmp(&b.condition_type))
    });

    PodItem {
        uid: pod.metadata.uid,
        name: pod.metadata.name,
        namespace: pod.metadata.namespace,
        phase: pod.status.phase.unwrap_or_else(|| "Unknown".to_string()),
        ready_containers,
        total_containers: containers.len() as u32,
        restart_count,
        containers,
        init_containers,
        conditions,
        node_name: pod.spec.node_name.filter(|s| !s.is_empty()),
        pod_ip: pod.status.pod_ip.filter(|s| !s.is_empty()),
        qos_class: pod.status.qos_class.filter(|s| !s.is_empty()),
        start_time: pod.status.start_time.filter(|s| !s.is_empty()),
        owner_kind,
        owner_name,
    }
}

fn condition_rank(condition_type: &str) -> u8 {
    match condition_type {
        "PodScheduled" => 0,
        "Initialized" => 1,
        "ContainersReady" => 2,
        "Ready" => 3,
        _ => 4,
    }
}

fn build_container_list(
    specs: &[K8sContainerSpec],
    statuses: &[K8sContainerStatus],
    ready_containers: &mut u32,
    restart_count: &mut u32,
) -> Vec<ContainerInfo> {
    let mut status_map: HashMap<&str, &K8sContainerStatus> = HashMap::new();
    for cs in statuses {
        status_map.insert(cs.name.as_str(), cs);
    }

    let mut containers = Vec::with_capacity(specs.len());
    for spec in specs {
        let ports: Vec<ContainerPortInfo> = spec
            .ports
            .iter()
            .map(|p| ContainerPortInfo {
                name: p.name.clone(),
                container_port: p.container_port,
                protocol: p.protocol.clone().unwrap_or_else(|| "TCP".to_string()),
            })
            .collect();
        let env_vars: Vec<EnvVarSummary> = spec.env.iter().map(summarize_env_var).collect();
        let env_from: Vec<String> = spec
            .env_from
            .iter()
            .filter_map(|ef| {
                if let Some(cm) = &ef.config_map_ref {
                    Some(format!("ConfigMap: {}", cm.name.as_deref().unwrap_or("-")))
                } else if let Some(sec) = &ef.secret_ref {
                    Some(format!("Secret: {}", sec.name.as_deref().unwrap_or("-")))
                } else {
                    None
                }
            })
            .collect();
        let liveness_probe = summarize_probe(spec.liveness_probe.as_ref());
        let readiness_probe = summarize_probe(spec.readiness_probe.as_ref());
        let resources = summarize_resources(spec);

        if let Some(cs) = status_map.get(spec.name.as_str()) {
            if cs.ready {
                *ready_containers += 1;
            }
            *restart_count = restart_count.saturating_add(cs.restart_count);
            let (state, state_reason, state_message, started_at) =
                extract_container_state(cs.state.as_ref());
            let (
                last_termination_reason,
                last_termination_message,
                last_exit_code,
                last_finished_at,
            ) = extract_last_termination(cs.last_state.as_ref());
            containers.push(ContainerInfo {
                name: spec.name.clone(),
                ready: cs.ready,
                restart_count: cs.restart_count,
                state,
                state_reason,
                state_message,
                started_at,
                last_termination_reason,
                last_termination_message,
                last_exit_code,
                last_finished_at,
                image: spec.image.clone(),
                image_id: cs.image_id.clone().filter(|s| !s.is_empty()),
                ports,
                env_vars,
                env_from,
                liveness_probe,
                readiness_probe,
                resources,
            });
        } else {
            containers.push(ContainerInfo {
                name: spec.name.clone(),
                ready: false,
                restart_count: 0,
                state: "Pending".to_string(),
                state_reason: None,
                state_message: None,
                started_at: None,
                last_termination_reason: None,
                last_termination_message: None,
                last_exit_code: None,
                last_finished_at: None,
                image: spec.image.clone(),
                image_id: None,
                ports,
                env_vars,
                env_from,
                liveness_probe,
                readiness_probe,
                resources,
            });
        }
    }
    containers
}

fn extract_container_state(
    state: Option<&serde_json::Value>,
) -> (String, Option<String>, Option<String>, Option<String>) {
    let Some(obj) = state.and_then(|v| v.as_object()) else {
        return ("Unknown".to_string(), None, None, None);
    };
    if let Some(running) = obj.get("running") {
        let started_at = running
            .get("startedAt")
            .and_then(|s| s.as_str())
            .filter(|s| !s.is_empty())
            .map(ToString::to_string);
        return ("Running".to_string(), None, None, started_at);
    }
    if let Some(waiting) = obj.get("waiting") {
        let reason = waiting
            .get("reason")
            .and_then(|r| r.as_str())
            .filter(|s| !s.is_empty())
            .map(ToString::to_string);
        let message = waiting
            .get("message")
            .and_then(|m| m.as_str())
            .filter(|s| !s.is_empty())
            .map(ToString::to_string);
        return (
            reason.clone().unwrap_or_else(|| "Waiting".to_string()),
            reason,
            message,
            None,
        );
    }
    if let Some(term) = obj.get("terminated") {
        let reason = term
            .get("reason")
            .and_then(|r| r.as_str())
            .filter(|s| !s.is_empty())
            .map(ToString::to_string);
        let message = term
            .get("message")
            .and_then(|m| m.as_str())
            .filter(|s| !s.is_empty())
            .map(ToString::to_string);
        let started_at = term
            .get("startedAt")
            .and_then(|s| s.as_str())
            .filter(|s| !s.is_empty())
            .map(ToString::to_string);
        return (
            reason.clone().unwrap_or_else(|| "Terminated".to_string()),
            reason,
            message,
            started_at,
        );
    }
    ("Unknown".to_string(), None, None, None)
}

fn extract_last_termination(
    last_state: Option<&serde_json::Value>,
) -> (Option<String>, Option<String>, Option<i32>, Option<String>) {
    let Some(term) = last_state.and_then(|v| v.get("terminated")) else {
        return (None, None, None, None);
    };
    let reason = term
        .get("reason")
        .and_then(|r| r.as_str())
        .filter(|s| !s.is_empty())
        .map(ToString::to_string);
    let message = term
        .get("message")
        .and_then(|m| m.as_str())
        .filter(|s| !s.is_empty())
        .map(ToString::to_string);
    let exit_code = term
        .get("exitCode")
        .and_then(|c| c.as_i64())
        .map(|c| c as i32);
    let finished_at = term
        .get("finishedAt")
        .and_then(|s| s.as_str())
        .filter(|s| !s.is_empty())
        .map(ToString::to_string);
    (reason, message, exit_code, finished_at)
}

fn summarize_env_var(env: &K8sEnvVar) -> EnvVarSummary {
    let source = match &env.value_from {
        None => "字面量".to_string(),
        Some(vf) => {
            if let Some(cm) = &vf.config_map_key_ref {
                format!(
                    "ConfigMap: {} / {}",
                    cm.name.as_deref().unwrap_or("-"),
                    cm.key.as_deref().unwrap_or("-")
                )
            } else if let Some(sec) = &vf.secret_key_ref {
                format!(
                    "Secret: {} / {}",
                    sec.name.as_deref().unwrap_or("-"),
                    sec.key.as_deref().unwrap_or("-")
                )
            } else if let Some(fr) = &vf.field_ref {
                format!("FieldRef: {}", fr.field_path.as_deref().unwrap_or("-"))
            } else if let Some(rfr) = &vf.resource_field_ref {
                format!("Resource: {}", rfr.resource.as_deref().unwrap_or("-"))
            } else {
                "valueFrom".to_string()
            }
        }
    };
    EnvVarSummary {
        name: env.name.clone(),
        source,
    }
}

fn summarize_probe(probe: Option<&serde_json::Value>) -> Option<String> {
    let obj = probe?.as_object()?;
    if let Some(http) = obj.get("httpGet").and_then(|v| v.as_object()) {
        let path = http.get("path").and_then(|v| v.as_str()).unwrap_or("/");
        let port = http
            .get("port")
            .map(|v| v.to_string().trim_matches('"').to_string())
            .unwrap_or_default();
        return Some(format!("HTTP {path}:{port}"));
    }
    if let Some(tcp) = obj.get("tcpSocket").and_then(|v| v.as_object()) {
        let port = tcp
            .get("port")
            .map(|v| v.to_string().trim_matches('"').to_string())
            .unwrap_or_default();
        return Some(format!("TCP :{port}"));
    }
    if let Some(grpc) = obj.get("grpc").and_then(|v| v.as_object()) {
        let port = grpc
            .get("port")
            .map(|v| v.to_string().trim_matches('"').to_string())
            .unwrap_or_default();
        return Some(format!("gRPC :{port}"));
    }
    if obj.contains_key("exec") {
        return Some("Exec 命令".to_string());
    }
    None
}

fn summarize_resources(spec: &K8sContainerSpec) -> ResourceRequirementsSummary {
    let Some(res) = &spec.resources else {
        return ResourceRequirementsSummary::default();
    };
    ResourceRequirementsSummary {
        cpu_request: res.requests.get("cpu").cloned(),
        cpu_limit: res.limits.get("cpu").cloned(),
        memory_request: res.requests.get("memory").cloned(),
        memory_limit: res.limits.get("memory").cloned(),
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::k8s::models::{
        K8sContainerSpec, K8sContainerStatus, K8sDeploymentSpec, K8sDeploymentStatus,
        K8sObjectMeta, K8sOwnerReference, K8sPodCondition, K8sPodSpec, K8sPodStatus,
    };

    #[test]
    fn resolves_ownership_strictly_by_uid_and_degrades_on_replicaset_403() {
        let deploy = K8sDeployment {
            metadata: K8sObjectMeta {
                uid: "dep-uid-1".into(),
                name: "web".into(),
                namespace: "default".into(),
                generation: Some(1),
                creation_timestamp: None,
                labels: Default::default(),
                annotations: Default::default(),
                owner_references: vec![],
            },
            spec: K8sDeploymentSpec {
                replicas: Some(1),
                progress_deadline_seconds: None,
                template: None,
            },
            status: K8sDeploymentStatus {
                ready_replicas: Some(1),
                ..Default::default()
            },
        };
        let rs = K8sReplicaSet {
            metadata: K8sObjectMeta {
                uid: "rs-uid-1".into(),
                name: "web-7d4b".into(),
                namespace: "default".into(),
                generation: None,
                creation_timestamp: None,
                labels: Default::default(),
                annotations: Default::default(),
                owner_references: vec![K8sOwnerReference {
                    kind: "Deployment".into(),
                    name: "web".into(),
                    uid: "dep-uid-1".into(),
                }],
            },
        };
        let owned_pod = K8sPod {
            metadata: K8sObjectMeta {
                uid: "pod-uid-1".into(),
                name: "web-7d4b-abc".into(),
                namespace: "default".into(),
                generation: None,
                creation_timestamp: None,
                labels: Default::default(),
                annotations: Default::default(),
                owner_references: vec![K8sOwnerReference {
                    kind: "ReplicaSet".into(),
                    name: "web-7d4b".into(),
                    uid: "rs-uid-1".into(),
                }],
            },
            spec: K8sPodSpec {
                node_name: Some("node-a".into()),
                init_containers: vec![K8sContainerSpec {
                    name: "init-db".into(),
                    image: "busybox:1.36".into(),
                    ports: vec![],
                    env: vec![],
                    env_from: vec![],
                    liveness_probe: None,
                    readiness_probe: None,
                    resources: None,
                }],
                containers: vec![K8sContainerSpec {
                    name: "app".into(),
                    image: "ghcr.io/demo/app:v1.2.3".into(),
                    ports: vec![],
                    env: vec![K8sEnvVar {
                        name: "DATABASE_URL".into(),
                        value_from: None,
                    }],
                    env_from: vec![],
                    liveness_probe: Some(
                        serde_json::json!({ "httpGet": { "path": "/healthz", "port": 8080 } }),
                    ),
                    readiness_probe: None,
                    resources: Some(crate::k8s::models::K8sResourceRequirements {
                        requests: [("memory".into(), "128Mi".into())].into_iter().collect(),
                        limits: [("memory".into(), "512Mi".into())].into_iter().collect(),
                    }),
                }],
            },
            status: K8sPodStatus {
                phase: Some("Running".into()),
                pod_ip: Some("10.244.1.15".into()),
                qos_class: Some("Burstable".into()),
                start_time: Some("2026-12-08T01:00:00Z".into()),
                conditions: vec![
                    K8sPodCondition {
                        condition_type: "Ready".into(),
                        status: "False".into(),
                        reason: Some("ContainersNotReady".into()),
                        message: Some("containers with unready status: [app]".into()),
                        last_transition_time: None,
                    },
                    K8sPodCondition {
                        condition_type: "PodScheduled".into(),
                        status: "True".into(),
                        reason: None,
                        message: None,
                        last_transition_time: None,
                    },
                ],
                init_container_statuses: vec![K8sContainerStatus {
                    name: "init-db".into(),
                    ready: true,
                    restart_count: 0,
                    image_id: None,
                    state: Some(
                        serde_json::json!({ "terminated": { "reason": "Completed", "exitCode": 0 } }),
                    ),
                    last_state: None,
                }],
                container_statuses: vec![K8sContainerStatus {
                    name: "app".into(),
                    ready: false,
                    restart_count: 2,
                    image_id: Some("docker-pullable://ghcr.io/demo/app@sha256:abcdef123456".into()),
                    state: Some(
                        serde_json::json!({ "waiting": { "reason": "CrashLoopBackOff", "message": "back-off 40s restarting failed container" } }),
                    ),
                    last_state: Some(
                        serde_json::json!({ "terminated": { "reason": "OOMKilled", "exitCode": 137, "message": "killed by cgroup" } }),
                    ),
                }],
            },
        };
        let lookalike_pod = K8sPod {
            metadata: K8sObjectMeta {
                uid: "pod-uid-2".into(),
                name: "web-manual-debug".into(),
                namespace: "default".into(),
                generation: None,
                creation_timestamp: None,
                labels: Default::default(),
                annotations: Default::default(),
                owner_references: vec![],
            },
            spec: K8sPodSpec {
                containers: vec![K8sContainerSpec {
                    name: "sh".into(),
                    image: "busybox:latest".into(),
                    ports: vec![],
                    env: vec![],
                    env_from: vec![],
                    liveness_probe: None,
                    readiness_probe: None,
                    resources: None,
                }],
                ..Default::default()
            },
            status: K8sPodStatus::default(),
        };

        let snap = resolve_ownership(
            "ctx",
            "default",
            ResourceLoadState::Loaded(vec![deploy.clone()]),
            ResourceLoadState::Loaded(vec![]),
            ResourceLoadState::Loaded(vec![]),
            ResourceLoadState::Loaded(vec![rs]),
            ResourceLoadState::Loaded(vec![owned_pod.clone(), lookalike_pod.clone()]),
        );

        let ResourceLoadState::Loaded(deploys) = snap.deployments else {
            panic!("expected deployments loaded");
        };
        assert_eq!(deploys[0].pods.len(), 1);
        assert_eq!(deploys[0].pods[0].name, "web-7d4b-abc");
        assert_eq!(deploys[0].pods[0].node_name.as_deref(), Some("node-a"));
        assert_eq!(deploys[0].pods[0].pod_ip.as_deref(), Some("10.244.1.15"));
        assert_eq!(deploys[0].pods[0].init_containers.len(), 1);
        assert_eq!(deploys[0].pods[0].init_containers[0].name, "init-db");
        assert_eq!(
            deploys[0].pods[0].conditions[0].condition_type,
            "PodScheduled"
        );
        assert_eq!(deploys[0].pods[0].conditions[1].condition_type, "Ready");
        assert_eq!(
            deploys[0].pods[0].containers[0].state_message.as_deref(),
            Some("back-off 40s restarting failed container")
        );
        assert_eq!(
            deploys[0].pods[0].containers[0]
                .last_termination_message
                .as_deref(),
            Some("killed by cgroup")
        );
        assert_eq!(
            deploys[0].pods[0].containers[0]
                .last_termination_reason
                .as_deref(),
            Some("OOMKilled")
        );
        assert_eq!(deploys[0].pods[0].containers[0].last_exit_code, Some(137));
        assert_eq!(
            deploys[0].pods[0].containers[0].image_id.as_deref(),
            Some("docker-pullable://ghcr.io/demo/app@sha256:abcdef123456")
        );
        assert_eq!(
            deploys[0].pods[0].containers[0].env_vars[0].name,
            "DATABASE_URL"
        );
        assert_eq!(
            deploys[0].pods[0].containers[0].env_vars[0].source,
            "字面量"
        );
        assert_eq!(
            deploys[0].pods[0].containers[0].liveness_probe.as_deref(),
            Some("HTTP /healthz:8080")
        );
        assert_eq!(
            deploys[0].pods[0].containers[0]
                .resources
                .memory_limit
                .as_deref(),
            Some("512Mi")
        );
        assert!(deploys[0].related_uids.contains(&"dep-uid-1".to_string()));
        assert!(deploys[0].related_uids.contains(&"rs-uid-1".to_string()));
        assert!(deploys[0].related_uids.contains(&"pod-uid-1".to_string()));
        assert_eq!(snap.standalone_pods.len(), 1);
        assert_eq!(snap.standalone_pods[0].name, "web-manual-debug");

        let degraded = resolve_ownership(
            "ctx",
            "default",
            ResourceLoadState::Loaded(vec![deploy]),
            ResourceLoadState::Loaded(vec![]),
            ResourceLoadState::Loaded(vec![]),
            ResourceLoadState::Forbidden("forbidden".into()),
            ResourceLoadState::Loaded(vec![owned_pod, lookalike_pod]),
        );
        assert!(degraded.replicasets_forbidden);
        assert_eq!(degraded.all_pods.len(), 2);
        assert_eq!(degraded.standalone_pods.len(), 2);
        assert!(degraded.warnings.iter().any(|w| w.contains("ReplicaSet")));
    }
}
