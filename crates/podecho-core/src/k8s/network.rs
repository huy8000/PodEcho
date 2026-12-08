use std::collections::{HashMap, HashSet};

use kube::Client;
use kube::api::{Api, ListParams};
use kube::core::{ApiResource, DynamicObject};
use serde::{Deserialize, Serialize};

use crate::env::KubectlOptions;
use crate::k8s::client::{build_kube_client_from_options, map_kube_error, request_with_timeout};
use crate::k8s::models::{
    ContainerPortInfo, K8sList, K8sObjectMeta, K8sPod, K8sRawService, ResourceLoadState,
    ServicePortInfo, deserialize_null_default,
};
use crate::kubectl::error::KubectlError;

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum NetworkDiagnosticSeverity {
    Error,
    Warn,
    Info,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct NetworkDiagnosticIssue {
    pub severity: NetworkDiagnosticSeverity,
    pub code: String,
    pub message: String,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum PortMappingStatus {
    Healthy,
    NoReadyEndpoints,
    TargetPortMismatch,
    Selectorless,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ServicePortMapping {
    pub port_name: Option<String>,
    pub service_port: u16,
    pub target_port: String,
    pub node_port: Option<u16>,
    pub protocol: String,
    pub endpoint_port: Option<u16>,
    pub matched_container_ports: Vec<String>,
    pub status: PortMappingStatus,
    pub detail: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct EndpointTargetItem {
    pub addresses: Vec<String>,
    pub ready: bool,
    pub serving: Option<bool>,
    pub terminating: Option<bool>,
    pub pod_name: Option<String>,
    pub pod_uid: Option<String>,
    pub node_name: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct EndpointSlicePortInfo {
    pub name: Option<String>,
    pub port: Option<u16>,
    pub protocol: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct EndpointSliceSummary {
    pub name: String,
    pub address_type: String,
    pub ready_count: u32,
    pub not_ready_count: u32,
    pub terminating_count: u32,
    pub ports: Vec<EndpointSlicePortInfo>,
    pub endpoints: Vec<EndpointTargetItem>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct TopologyPodSummary {
    pub uid: String,
    pub name: String,
    pub phase: String,
    pub ready_containers: u32,
    pub total_containers: u32,
    pub pod_ip: Option<String>,
    pub container_ports: Vec<ContainerPortInfo>,
    pub referenced_by_endpoint: bool,
    pub matched_by_selector: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ServiceTopologyItem {
    pub uid: String,
    pub name: String,
    pub namespace: String,
    pub service_type: String,
    pub cluster_ip: Option<String>,
    pub selector: HashMap<String, String>,
    pub ports: Vec<ServicePortInfo>,
    pub endpoint_slices: Vec<EndpointSliceSummary>,
    pub target_pods: Vec<TopologyPodSummary>,
    pub port_mappings: Vec<ServicePortMapping>,
    pub issues: Vec<NetworkDiagnosticIssue>,
    pub health: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct NamespaceNetworkTopology {
    pub context: String,
    pub namespace: String,
    pub services: ResourceLoadState<Vec<ServiceTopologyItem>>,
    pub endpointslices_forbidden: bool,
    pub warnings: Vec<String>,
}

// --- Raw Kubernetes EndpointSlice JSON structs ---

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct K8sRawEndpointSlice {
    pub metadata: K8sObjectMeta,
    pub address_type: Option<String>,
    #[serde(default, deserialize_with = "deserialize_null_default")]
    pub ports: Vec<K8sEndpointSlicePort>,
    #[serde(default, deserialize_with = "deserialize_null_default")]
    pub endpoints: Vec<K8sEndpointEntry>,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct K8sEndpointSlicePort {
    pub name: Option<String>,
    pub port: Option<u16>,
    pub protocol: Option<String>,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct K8sEndpointEntry {
    #[serde(default, deserialize_with = "deserialize_null_default")]
    pub addresses: Vec<String>,
    #[serde(default, deserialize_with = "deserialize_null_default")]
    pub conditions: K8sEndpointConditions,
    pub target_ref: Option<K8sEndpointTargetRef>,
    pub node_name: Option<String>,
}

#[derive(Debug, Clone, Default, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct K8sEndpointConditions {
    pub ready: Option<bool>,
    pub serving: Option<bool>,
    pub terminating: Option<bool>,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct K8sEndpointTargetRef {
    pub kind: Option<String>,
    pub name: Option<String>,
    pub uid: Option<String>,
}

pub async fn fetch_namespace_network_topology(
    options: &KubectlOptions,
    context: &str,
    namespace: &str,
) -> Result<NamespaceNetworkTopology, KubectlError> {
    let client = build_kube_client_from_options(options, context).await?;
    let svc_ar = ApiResource::erase::<k8s_openapi::api::core::v1::Service>(&());
    let eps_ar = ApiResource::erase::<k8s_openapi::api::discovery::v1::EndpointSlice>(&());
    let pod_ar = ApiResource::erase::<k8s_openapi::api::core::v1::Pod>(&());

    let (services, endpointslices, pods) = tokio::join!(
        fetch_json_list::<K8sRawService>(&client, namespace, &svc_ar, "services"),
        fetch_json_list::<K8sRawEndpointSlice>(&client, namespace, &eps_ar, "endpointslices"),
        fetch_json_list::<K8sPod>(&client, namespace, &pod_ar, "pods"),
    );

    Ok(build_service_topology(
        context,
        namespace,
        services,
        endpointslices,
        pods,
    ))
}

async fn fetch_json_list<T: serde::de::DeserializeOwned>(
    client: &Client,
    namespace: &str,
    ar: &ApiResource,
    resource: &str,
) -> ResourceLoadState<Vec<T>> {
    let api: Api<DynamicObject> = Api::namespaced_with(client.clone(), namespace, ar);
    match request_with_timeout(api.list(&ListParams::default())).await {
        Ok(list) => {
            match serde_json::to_value(&list).and_then(serde_json::from_value::<K8sList<T>>) {
                Ok(parsed) => ResourceLoadState::Loaded(parsed.items),
                Err(e) => ResourceLoadState::Error(KubectlError::CommandFailed {
                    exit_code: None,
                    detail: format!("解析 {resource} JSON 失败: {e}"),
                }),
            }
        }
        Err(err) => match map_kube_error(&err, resource, "list") {
            KubectlError::PermissionDenied { detail, .. } => ResourceLoadState::Forbidden(detail),
            mapped => ResourceLoadState::Error(mapped),
        },
    }
}

pub fn build_service_topology(
    context: &str,
    namespace: &str,
    services_state: ResourceLoadState<Vec<K8sRawService>>,
    endpointslices_state: ResourceLoadState<Vec<K8sRawEndpointSlice>>,
    pods_state: ResourceLoadState<Vec<K8sPod>>,
) -> NamespaceNetworkTopology {
    let mut warnings = Vec::new();
    let mut endpointslices_forbidden = false;

    let mut slices_by_service: HashMap<String, Vec<K8sRawEndpointSlice>> = HashMap::new();
    let slices_available = match endpointslices_state {
        ResourceLoadState::Loaded(list) => {
            for slice in list {
                if let Some(svc_name) = slice.metadata.labels.get("kubernetes.io/service-name") {
                    slices_by_service
                        .entry(svc_name.clone())
                        .or_default()
                        .push(slice);
                }
            }
            true
        }
        ResourceLoadState::Forbidden(_) => {
            endpointslices_forbidden = true;
            warnings.push(
                "缺少 EndpointSlice 读取权限，已降级为仅按 Service Selector 匹配 Pod 诊断"
                    .to_string(),
            );
            false
        }
        ResourceLoadState::Error(err) => {
            warnings.push(format!("EndpointSlice 加载失败：{err}"));
            false
        }
    };

    let all_pods: Vec<K8sPod> = match pods_state {
        ResourceLoadState::Loaded(list) => list,
        ResourceLoadState::Forbidden(_) => {
            warnings.push("缺少 Pod 读取权限，无法关联后端 Pod 状态与容器端口".to_string());
            Vec::new()
        }
        ResourceLoadState::Error(err) => {
            warnings.push(format!("Pod 列表加载失败：{err}"));
            Vec::new()
        }
    };

    let pods_by_uid: HashMap<String, &K8sPod> = all_pods
        .iter()
        .map(|p| (p.metadata.uid.clone(), p))
        .collect();
    let pods_by_name: HashMap<String, &K8sPod> = all_pods
        .iter()
        .map(|p| (p.metadata.name.clone(), p))
        .collect();

    let services = match services_state {
        ResourceLoadState::Loaded(raw_services) => {
            let mut items: Vec<ServiceTopologyItem> = raw_services
                .into_iter()
                .map(|svc| {
                    let slices = slices_by_service
                        .remove(&svc.metadata.name)
                        .unwrap_or_default();
                    build_single_service_topology(
                        svc,
                        slices,
                        slices_available,
                        &all_pods,
                        &pods_by_uid,
                        &pods_by_name,
                    )
                })
                .collect();

            items.sort_by(|a, b| {
                health_rank(&a.health)
                    .cmp(&health_rank(&b.health))
                    .then_with(|| a.name.cmp(&b.name))
            });
            ResourceLoadState::Loaded(items)
        }
        ResourceLoadState::Forbidden(msg) => ResourceLoadState::Forbidden(msg),
        ResourceLoadState::Error(err) => ResourceLoadState::Error(err),
    };

    NamespaceNetworkTopology {
        context: context.to_string(),
        namespace: namespace.to_string(),
        services,
        endpointslices_forbidden,
        warnings,
    }
}

fn health_rank(health: &str) -> u8 {
    match health {
        "error" => 0,
        "warn" => 1,
        "info" => 2,
        _ => 3,
    }
}

fn build_single_service_topology(
    svc: K8sRawService,
    raw_slices: Vec<K8sRawEndpointSlice>,
    slices_available: bool,
    all_pods: &[K8sPod],
    pods_by_uid: &HashMap<String, &K8sPod>,
    pods_by_name: &HashMap<String, &K8sPod>,
) -> ServiceTopologyItem {
    let service_type = svc
        .spec
        .service_type
        .clone()
        .unwrap_or_else(|| "ClusterIP".to_string());
    let selector = svc.spec.selector.clone();
    let has_selector = !selector.is_empty();

    let mut endpoint_slices = Vec::with_capacity(raw_slices.len());
    let mut endpoint_pod_uids: HashSet<String> = HashSet::new();
    let mut endpoint_pod_names: HashSet<String> = HashSet::new();
    let mut ready_pod_names: HashSet<String> = HashSet::new();
    let mut total_ready_endpoints = 0u32;
    let mut total_endpoints = 0u32;

    for slice in raw_slices {
        let mut ready_count = 0u32;
        let mut not_ready_count = 0u32;
        let mut terminating_count = 0u32;

        let endpoints: Vec<EndpointTargetItem> = slice
            .endpoints
            .into_iter()
            .map(|ep| {
                let is_ready = ep.conditions.ready.unwrap_or(true);
                let is_terminating = ep.conditions.terminating.unwrap_or(false);
                total_endpoints += 1;
                if is_terminating {
                    terminating_count += 1;
                }
                if is_ready && !is_terminating {
                    ready_count += 1;
                    total_ready_endpoints += 1;
                } else {
                    not_ready_count += 1;
                }

                let (pod_name, pod_uid) = match &ep.target_ref {
                    Some(tr) if tr.kind.as_deref() == Some("Pod") => {
                        if let Some(uid) = &tr.uid {
                            endpoint_pod_uids.insert(uid.clone());
                        }
                        if let Some(name) = &tr.name {
                            endpoint_pod_names.insert(name.clone());
                            if is_ready && !is_terminating {
                                ready_pod_names.insert(name.clone());
                            }
                        }
                        (tr.name.clone(), tr.uid.clone())
                    }
                    _ => (None, None),
                };

                EndpointTargetItem {
                    addresses: ep.addresses,
                    ready: is_ready,
                    serving: ep.conditions.serving,
                    terminating: ep.conditions.terminating,
                    pod_name,
                    pod_uid,
                    node_name: ep.node_name,
                }
            })
            .collect();

        let slice_ports = slice
            .ports
            .into_iter()
            .map(|p| EndpointSlicePortInfo {
                name: p.name,
                port: p.port,
                protocol: p.protocol.unwrap_or_else(|| "TCP".to_string()),
            })
            .collect();

        endpoint_slices.push(EndpointSliceSummary {
            name: slice.metadata.name,
            address_type: slice.address_type.unwrap_or_else(|| "IPv4".to_string()),
            ready_count,
            not_ready_count,
            terminating_count,
            ports: slice_ports,
            endpoints,
        });
    }

    // 匹配 selector 的 Pod，以及被 EndpointSlice 引用的 Pod
    let mut matched_pods_map: HashMap<String, TopologyPodSummary> = HashMap::new();
    let mut selector_matched_raw: Vec<&K8sPod> = Vec::new();
    let mut endpoint_matched_raw: Vec<&K8sPod> = Vec::new();

    for pod in all_pods {
        let by_selector = has_selector
            && selector
                .iter()
                .all(|(k, v)| pod.metadata.labels.get(k).is_some_and(|pv| pv == v));
        let by_endpoint = endpoint_pod_uids.contains(&pod.metadata.uid)
            || endpoint_pod_names.contains(&pod.metadata.name);

        if by_selector {
            selector_matched_raw.push(pod);
        }
        if by_endpoint {
            endpoint_matched_raw.push(pod);
        }
        if by_selector || by_endpoint {
            matched_pods_map.insert(
                pod.metadata.uid.clone(),
                summarize_pod_for_topology(pod, by_endpoint, by_selector),
            );
        }
    }

    // 补充仅在 EndpointSlice 中出现但可能不在 all_pods 里的情况（正常不会，仅做防御）
    for uid in &endpoint_pod_uids {
        if !matched_pods_map.contains_key(uid)
            && let Some(pod) = pods_by_uid.get(uid)
        {
            matched_pods_map.insert(uid.clone(), summarize_pod_for_topology(pod, true, false));
        }
    }
    for name in &endpoint_pod_names {
        if let Some(pod) = pods_by_name.get(name)
            && !matched_pods_map.contains_key(&pod.metadata.uid)
        {
            matched_pods_map.insert(
                pod.metadata.uid.clone(),
                summarize_pod_for_topology(pod, true, false),
            );
        }
    }

    let mut target_pods: Vec<TopologyPodSummary> = matched_pods_map.into_values().collect();
    target_pods.sort_by(|a, b| a.name.cmp(&b.name));

    let mut issues = Vec::new();
    let is_external_name = service_type == "ExternalName";

    if !has_selector {
        if is_external_name {
            issues.push(NetworkDiagnosticIssue {
                severity: NetworkDiagnosticSeverity::Info,
                code: "EXTERNAL_NAME_SERVICE".into(),
                message: "ExternalName 类型 Service 通过 DNS CNAME 转发，不使用 Pod Selector。"
                    .into(),
            });
        } else if total_endpoints == 0 {
            issues.push(NetworkDiagnosticIssue {
                severity: NetworkDiagnosticSeverity::Info,
                code: "SELECTORLESS_NO_ENDPOINTS".into(),
                message: "该 Service 未配置 Selector，且当前没有手动绑定的 EndpointSlice。".into(),
            });
        } else {
            issues.push(NetworkDiagnosticIssue {
                severity: NetworkDiagnosticSeverity::Info,
                code: "SELECTORLESS_MANUAL_ENDPOINTS".into(),
                message: "该 Service 未配置 Selector，流量将路由至手动维护的 Endpoint。".into(),
            });
        }
    } else if slices_available && total_ready_endpoints == 0 {
        if selector_matched_raw.is_empty() {
            issues.push(NetworkDiagnosticIssue {
                severity: NetworkDiagnosticSeverity::Error,
                code: "NO_MATCHING_PODS".into(),
                message:
                    "无可用后端：Selector 未匹配到任何 Pod，请检查 Service selector 与 Pod labels。"
                        .into(),
            });
        } else {
            issues.push(NetworkDiagnosticIssue {
                severity: NetworkDiagnosticSeverity::Error,
                code: "PODS_NOT_READY".into(),
                message: format!(
                    "无就绪后端：Selector 匹配到 {} 个 Pod，但均未处于 Ready 状态，请检查容器健康与就绪探针。",
                    selector_matched_raw.len()
                ),
            });
        }
    } else if !slices_available && selector_matched_raw.is_empty() {
        issues.push(NetworkDiagnosticIssue {
            severity: NetworkDiagnosticSeverity::Warn,
            code: "NO_MATCHING_PODS".into(),
            message: "Selector 未匹配到任何 Pod（EndpointSlice 不可用）。".into(),
        });
    }

    // 端口映射校验：优先看 Ready 的后端 Pod，若无则退化到匹配到的 Pod
    let inspection_pods: Vec<&K8sPod> = if !ready_pod_names.is_empty() {
        all_pods
            .iter()
            .filter(|p| ready_pod_names.contains(&p.metadata.name))
            .collect()
    } else if !endpoint_matched_raw.is_empty() {
        endpoint_matched_raw
    } else {
        selector_matched_raw
    };

    let mut ports = Vec::with_capacity(svc.spec.ports.len());
    let mut port_mappings = Vec::with_capacity(svc.spec.ports.len());

    for sp in svc.spec.ports {
        let target_port_str = sp
            .target_port
            .as_ref()
            .map(|v| v.to_string().trim_matches('"').to_string())
            .unwrap_or_else(|| sp.port.to_string());
        let protocol = sp.protocol.unwrap_or_else(|| "TCP".to_string());

        ports.push(ServicePortInfo {
            name: sp.name.clone(),
            port: sp.port,
            target_port: target_port_str.clone(),
            protocol: protocol.clone(),
        });

        let endpoint_port =
            find_matching_slice_port(&endpoint_slices, sp.name.as_deref(), &protocol);

        let mapping = evaluate_port_mapping(
            sp.name,
            sp.port,
            target_port_str,
            sp.node_port,
            protocol,
            endpoint_port,
            has_selector,
            is_external_name,
            slices_available,
            total_ready_endpoints,
            &inspection_pods,
        );

        if mapping.status == PortMappingStatus::TargetPortMismatch
            && let Some(detail) = &mapping.detail
        {
            issues.push(NetworkDiagnosticIssue {
                severity: NetworkDiagnosticSeverity::Error,
                code: "TARGET_PORT_MISMATCH".into(),
                message: detail.clone(),
            });
        }
        port_mappings.push(mapping);
    }

    let health = if issues
        .iter()
        .any(|i| i.severity == NetworkDiagnosticSeverity::Error)
    {
        "error"
    } else if issues
        .iter()
        .any(|i| i.severity == NetworkDiagnosticSeverity::Warn)
    {
        "warn"
    } else if issues
        .iter()
        .any(|i| i.severity == NetworkDiagnosticSeverity::Info)
    {
        "info"
    } else {
        "healthy"
    };

    ServiceTopologyItem {
        uid: svc.metadata.uid,
        name: svc.metadata.name,
        namespace: svc.metadata.namespace,
        service_type,
        cluster_ip: svc.spec.cluster_ip.filter(|s| !s.is_empty()),
        selector,
        ports,
        endpoint_slices,
        target_pods,
        port_mappings,
        issues,
        health: health.to_string(),
    }
}

fn find_matching_slice_port(
    slices: &[EndpointSliceSummary],
    port_name: Option<&str>,
    protocol: &str,
) -> Option<u16> {
    for slice in slices {
        for p in &slice.ports {
            if p.protocol.eq_ignore_ascii_case(protocol)
                && (port_name.is_none() || p.name.as_deref() == port_name || slice.ports.len() == 1)
            {
                return p.port;
            }
        }
    }
    None
}

#[allow(clippy::too_many_arguments)]
fn evaluate_port_mapping(
    port_name: Option<String>,
    service_port: u16,
    target_port: String,
    node_port: Option<u16>,
    protocol: String,
    endpoint_port: Option<u16>,
    has_selector: bool,
    is_external_name: bool,
    slices_available: bool,
    total_ready_endpoints: u32,
    inspection_pods: &[&K8sPod],
) -> ServicePortMapping {
    if !has_selector || is_external_name {
        return ServicePortMapping {
            port_name,
            service_port,
            target_port,
            node_port,
            protocol,
            endpoint_port,
            matched_container_ports: Vec::new(),
            status: PortMappingStatus::Selectorless,
            detail: None,
        };
    }

    if slices_available && total_ready_endpoints == 0 && inspection_pods.is_empty() {
        return ServicePortMapping {
            port_name,
            service_port,
            target_port,
            node_port,
            protocol,
            endpoint_port,
            matched_container_ports: Vec::new(),
            status: PortMappingStatus::NoReadyEndpoints,
            detail: Some("没有就绪的后端 Pod".into()),
        };
    }

    let numeric_target = target_port.parse::<u16>().ok();
    let mut matched = Vec::new();
    let mut declared_ports = Vec::new();
    let mut any_container_declares_ports = false;

    for pod in inspection_pods {
        for c in &pod.spec.containers {
            if !c.ports.is_empty() {
                any_container_declares_ports = true;
            }
            for cp in &c.ports {
                let cp_proto = cp.protocol.as_deref().unwrap_or("TCP");
                let label = if let Some(n) = &cp.name {
                    format!("{n}:{}", cp.container_port)
                } else {
                    cp.container_port.to_string()
                };
                if !declared_ports.contains(&label) {
                    declared_ports.push(label);
                }

                let proto_ok = cp_proto.eq_ignore_ascii_case(&protocol);
                let port_ok = match numeric_target {
                    Some(num) => cp.container_port == num,
                    None => cp.name.as_deref() == Some(target_port.as_str()),
                };
                if proto_ok && port_ok {
                    let hit = format!("{}/{}:{}", pod.metadata.name, c.name, cp.container_port);
                    if !matched.contains(&hit) {
                        matched.push(hit);
                    }
                }
            }
        }
    }

    // 若为命名 targetPort，但没有任何容器声明该端口名 -> 必然映射失败
    if numeric_target.is_none() && !inspection_pods.is_empty() && matched.is_empty() {
        return ServicePortMapping {
            port_name,
            service_port,
            target_port: target_port.clone(),
            node_port,
            protocol,
            endpoint_port,
            matched_container_ports: matched,
            status: PortMappingStatus::TargetPortMismatch,
            detail: Some(format!(
                "端口映射异常：Service 端口 {service_port} → 命名 targetPort \"{target_port}\" 在目标容器中未声明（已声明端口：{}）",
                if declared_ports.is_empty() {
                    "无".into()
                } else {
                    declared_ports.join(", ")
                }
            )),
        };
    }

    // 若为数字 targetPort，且容器显式声明了 ports 列表但不包含该数字端口 -> 提示映射错误
    if let Some(num) = numeric_target
        && !inspection_pods.is_empty()
        && any_container_declares_ports
        && matched.is_empty()
    {
        return ServicePortMapping {
            port_name,
            service_port,
            target_port: target_port.clone(),
            node_port,
            protocol,
            endpoint_port,
            matched_container_ports: matched,
            status: PortMappingStatus::TargetPortMismatch,
            detail: Some(format!(
                "端口映射异常：Service 端口 {service_port} → targetPort {num} 与容器声明端口（{}）不匹配",
                declared_ports.join(", ")
            )),
        };
    }

    if let (Some(num), Some(ep_port)) = (numeric_target, endpoint_port)
        && num != ep_port
    {
        return ServicePortMapping {
            port_name,
            service_port,
            target_port,
            node_port,
            protocol,
            endpoint_port: Some(ep_port),
            matched_container_ports: matched,
            status: PortMappingStatus::TargetPortMismatch,
            detail: Some(format!(
                "EndpointSlice 端口 ({ep_port}) 与 Service targetPort ({num}) 不一致"
            )),
        };
    }

    if slices_available && total_ready_endpoints == 0 {
        return ServicePortMapping {
            port_name,
            service_port,
            target_port,
            node_port,
            protocol,
            endpoint_port,
            matched_container_ports: matched,
            status: PortMappingStatus::NoReadyEndpoints,
            detail: Some("匹配到 Pod 但均未就绪".into()),
        };
    }

    ServicePortMapping {
        port_name,
        service_port,
        target_port,
        node_port,
        protocol,
        endpoint_port,
        matched_container_ports: matched,
        status: PortMappingStatus::Healthy,
        detail: None,
    }
}

fn summarize_pod_for_topology(
    pod: &K8sPod,
    referenced_by_endpoint: bool,
    matched_by_selector: bool,
) -> TopologyPodSummary {
    let mut ready_containers = 0u32;
    for cs in &pod.status.container_statuses {
        if cs.ready {
            ready_containers += 1;
        }
    }
    let container_ports: Vec<ContainerPortInfo> = pod
        .spec
        .containers
        .iter()
        .flat_map(|c| {
            c.ports.iter().map(|p| ContainerPortInfo {
                name: p.name.clone(),
                container_port: p.container_port,
                protocol: p.protocol.clone().unwrap_or_else(|| "TCP".to_string()),
            })
        })
        .collect();

    TopologyPodSummary {
        uid: pod.metadata.uid.clone(),
        name: pod.metadata.name.clone(),
        phase: pod.status.phase.clone().unwrap_or_else(|| "Unknown".into()),
        ready_containers,
        total_containers: pod.spec.containers.len() as u32,
        pod_ip: pod.status.pod_ip.clone(),
        container_ports,
        referenced_by_endpoint,
        matched_by_selector,
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::k8s::models::{
        K8sContainerPort, K8sContainerSpec, K8sContainerStatus, K8sPodSpec, K8sPodStatus,
        K8sServicePort, K8sServiceSpec,
    };

    fn meta(uid: &str, name: &str, labels: Vec<(&str, &str)>) -> K8sObjectMeta {
        K8sObjectMeta {
            uid: uid.into(),
            name: name.into(),
            namespace: "default".into(),
            generation: None,
            creation_timestamp: None,
            labels: labels
                .into_iter()
                .map(|(k, v)| (k.into(), v.into()))
                .collect(),
            annotations: Default::default(),
            owner_references: vec![],
        }
    }

    fn make_pod(
        uid: &str,
        name: &str,
        labels: Vec<(&str, &str)>,
        ready: bool,
        ports: Vec<(Option<&str>, u16)>,
    ) -> K8sPod {
        K8sPod {
            metadata: meta(uid, name, labels),
            spec: K8sPodSpec {
                containers: vec![K8sContainerSpec {
                    name: "app".into(),
                    image: "nginx:1.25".into(),
                    ports: ports
                        .into_iter()
                        .map(|(n, p)| K8sContainerPort {
                            name: n.map(ToString::to_string),
                            container_port: p,
                            protocol: Some("TCP".into()),
                        })
                        .collect(),
                    env: vec![],
                    env_from: vec![],
                    liveness_probe: None,
                    readiness_probe: None,
                    resources: None,
                }],
                ..Default::default()
            },
            status: K8sPodStatus {
                phase: Some("Running".into()),
                pod_ip: Some("10.244.0.10".into()),
                container_statuses: vec![K8sContainerStatus {
                    name: "app".into(),
                    ready,
                    restart_count: 0,
                    image_id: None,
                    state: None,
                    last_state: None,
                }],
                ..Default::default()
            },
        }
    }

    #[test]
    fn diagnoses_healthy_service_with_named_and_numeric_ports() {
        let svc = K8sRawService {
            metadata: meta("svc-1", "web", vec![]),
            spec: K8sServiceSpec {
                service_type: Some("ClusterIP".into()),
                cluster_ip: Some("10.96.0.10".into()),
                selector: [("app".into(), "web".into())].into_iter().collect(),
                ports: vec![
                    K8sServicePort {
                        name: Some("http".into()),
                        port: 80,
                        target_port: Some(serde_json::json!("http-web")),
                        node_port: None,
                        protocol: Some("TCP".into()),
                    },
                    K8sServicePort {
                        name: Some("metrics".into()),
                        port: 9090,
                        target_port: Some(serde_json::json!(9090)),
                        node_port: None,
                        protocol: Some("TCP".into()),
                    },
                ],
            },
        };
        let slice = K8sRawEndpointSlice {
            metadata: meta(
                "es-1",
                "web-abc",
                vec![("kubernetes.io/service-name", "web")],
            ),
            address_type: Some("IPv4".into()),
            ports: vec![
                K8sEndpointSlicePort {
                    name: Some("http".into()),
                    port: Some(8080),
                    protocol: Some("TCP".into()),
                },
                K8sEndpointSlicePort {
                    name: Some("metrics".into()),
                    port: Some(9090),
                    protocol: Some("TCP".into()),
                },
            ],
            endpoints: vec![K8sEndpointEntry {
                addresses: vec!["10.244.0.10".into()],
                conditions: K8sEndpointConditions {
                    ready: Some(true),
                    serving: Some(true),
                    terminating: Some(false),
                },
                target_ref: Some(K8sEndpointTargetRef {
                    kind: Some("Pod".into()),
                    name: Some("web-0".into()),
                    uid: Some("pod-1".into()),
                }),
                node_name: Some("node-1".into()),
            }],
        };
        let pod = make_pod(
            "pod-1",
            "web-0",
            vec![("app", "web")],
            true,
            vec![(Some("http-web"), 8080), (None, 9090)],
        );

        let topo = build_service_topology(
            "ctx",
            "default",
            ResourceLoadState::Loaded(vec![svc]),
            ResourceLoadState::Loaded(vec![slice]),
            ResourceLoadState::Loaded(vec![pod]),
        );

        let ResourceLoadState::Loaded(items) = topo.services else {
            panic!("expected loaded services");
        };
        assert_eq!(items.len(), 1);
        assert_eq!(items[0].health, "healthy");
        assert!(items[0].issues.is_empty());
        assert_eq!(items[0].port_mappings[0].status, PortMappingStatus::Healthy);
        assert_eq!(items[0].port_mappings[1].status, PortMappingStatus::Healthy);
    }

    #[test]
    fn diagnoses_zero_endpoints_selector_mismatch_and_not_ready_pods() {
        let svc_mismatch = K8sRawService {
            metadata: meta("svc-a", "api-bad-selector", vec![]),
            spec: K8sServiceSpec {
                service_type: Some("ClusterIP".into()),
                cluster_ip: Some("10.96.0.20".into()),
                selector: [("app".into(), "missing".into())].into_iter().collect(),
                ports: vec![K8sServicePort {
                    name: None,
                    port: 80,
                    target_port: Some(serde_json::json!(8080)),
                    node_port: None,
                    protocol: Some("TCP".into()),
                }],
            },
        };
        let svc_not_ready = K8sRawService {
            metadata: meta("svc-b", "api-not-ready", vec![]),
            spec: K8sServiceSpec {
                service_type: Some("ClusterIP".into()),
                cluster_ip: Some("10.96.0.21".into()),
                selector: [("app".into(), "api".into())].into_iter().collect(),
                ports: vec![K8sServicePort {
                    name: None,
                    port: 80,
                    target_port: Some(serde_json::json!(8080)),
                    node_port: None,
                    protocol: Some("TCP".into()),
                }],
            },
        };
        let unready_pod = make_pod(
            "pod-2",
            "api-0",
            vec![("app", "api")],
            false,
            vec![(None, 8080)],
        );

        let topo = build_service_topology(
            "ctx",
            "default",
            ResourceLoadState::Loaded(vec![svc_mismatch, svc_not_ready]),
            ResourceLoadState::Loaded(vec![]),
            ResourceLoadState::Loaded(vec![unready_pod]),
        );

        let ResourceLoadState::Loaded(items) = topo.services else {
            panic!("expected loaded");
        };
        let bad_sel = items.iter().find(|s| s.name == "api-bad-selector").unwrap();
        assert_eq!(bad_sel.health, "error");
        assert!(bad_sel.issues.iter().any(|i| i.code == "NO_MATCHING_PODS"));

        let not_ready = items.iter().find(|s| s.name == "api-not-ready").unwrap();
        assert_eq!(not_ready.health, "error");
        assert!(not_ready.issues.iter().any(|i| i.code == "PODS_NOT_READY"));
    }

    #[test]
    fn diagnoses_target_port_mismatch_and_gracefully_handles_selectorless_and_forbidden_slices() {
        let svc_port_err = K8sRawService {
            metadata: meta("svc-p", "bad-port", vec![]),
            spec: K8sServiceSpec {
                service_type: Some("ClusterIP".into()),
                cluster_ip: Some("10.96.0.30".into()),
                selector: [("app".into(), "web".into())].into_iter().collect(),
                ports: vec![K8sServicePort {
                    name: None,
                    port: 80,
                    target_port: Some(serde_json::json!(8081)),
                    node_port: None,
                    protocol: Some("TCP".into()),
                }],
            },
        };
        let svc_ext = K8sRawService {
            metadata: meta("svc-e", "external-db", vec![]),
            spec: K8sServiceSpec {
                service_type: Some("ExternalName".into()),
                cluster_ip: None,
                selector: Default::default(),
                ports: vec![],
            },
        };
        let pod = make_pod(
            "pod-1",
            "web-0",
            vec![("app", "web")],
            true,
            vec![(None, 8080)],
        );

        let topo = build_service_topology(
            "ctx",
            "default",
            ResourceLoadState::Loaded(vec![svc_port_err, svc_ext]),
            ResourceLoadState::Forbidden("forbidden".into()),
            ResourceLoadState::Loaded(vec![pod]),
        );

        assert!(topo.endpointslices_forbidden);
        let ResourceLoadState::Loaded(items) = topo.services else {
            panic!("expected loaded");
        };
        let bad_port = items.iter().find(|s| s.name == "bad-port").unwrap();
        assert_eq!(bad_port.health, "error");
        assert_eq!(
            bad_port.port_mappings[0].status,
            PortMappingStatus::TargetPortMismatch
        );

        let ext = items.iter().find(|s| s.name == "external-db").unwrap();
        assert_eq!(ext.health, "info");
    }

    #[test]
    fn deserializes_null_arrays_and_maps_in_endpointslices_and_services() {
        let slice_json = r#"{
            "items": [
                {
                    "metadata": {
                        "uid": "es-null-1",
                        "name": "svc-empty-abc",
                        "namespace": "default",
                        "labels": { "kubernetes.io/service-name": "svc-empty" },
                        "annotations": null,
                        "ownerReferences": null
                    },
                    "addressType": "IPv4",
                    "ports": null,
                    "endpoints": null
                },
                {
                    "metadata": {
                        "uid": "es-null-2",
                        "name": "svc-partial-xyz",
                        "namespace": "default",
                        "labels": { "kubernetes.io/service-name": "svc-partial" }
                    },
                    "addressType": "IPv4",
                    "ports": [{ "name": "http", "port": 8080, "protocol": "TCP" }],
                    "endpoints": [
                        {
                            "addresses": null,
                            "conditions": null,
                            "targetRef": null,
                            "nodeName": null
                        }
                    ]
                }
            ]
        }"#;
        let svc_json = r#"{
            "items": [
                {
                    "metadata": {
                        "uid": "svc-1",
                        "name": "svc-empty",
                        "namespace": "default",
                        "labels": null
                    },
                    "spec": {
                        "type": "ClusterIP",
                        "clusterIP": "None",
                        "selector": null,
                        "ports": null
                    }
                }
            ]
        }"#;

        let slices: K8sList<K8sRawEndpointSlice> = serde_json::from_str(slice_json).unwrap();
        assert_eq!(slices.items.len(), 2);
        assert!(slices.items[0].ports.is_empty());
        assert!(slices.items[0].endpoints.is_empty());
        assert!(slices.items[1].endpoints[0].addresses.is_empty());

        let svcs: K8sList<K8sRawService> = serde_json::from_str(svc_json).unwrap();
        assert_eq!(svcs.items.len(), 1);
        assert!(svcs.items[0].spec.selector.is_empty());
        assert!(svcs.items[0].spec.ports.is_empty());
    }
}
