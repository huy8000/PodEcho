use std::collections::HashMap;
use std::net::TcpListener;
use std::sync::Arc;
use std::sync::atomic::{AtomicU64, Ordering};
use std::time::Duration;

use k8s_openapi::api::apps::v1::Deployment;
use k8s_openapi::api::core::v1::{Pod, Service, ServicePort};
use k8s_openapi::apimachinery::pkg::util::intstr::IntOrString;
use kube::Client;
use kube::api::{Api, ListParams};
use kube::core::Selector;
use tokio::sync::{Mutex, RwLock, mpsc};
use tokio::task::JoinHandle;
use tokio_util::sync::CancellationToken;

use crate::env::KubectlOptions;
use crate::k8s::client::{build_kube_client_from_options, map_kube_error, request_with_timeout};
use crate::k8s::models::{
    PortForwardEntry, PortForwardRequest, PortForwardStatus, PortForwardTargetKind, PortProbeResult,
};
use crate::kubectl::error::KubectlError;

/// 仅用于事前提示：检测指定本地端口当前是否可绑定，若被占用则推荐空闲端口。
/// 最终是否绑定成功一律以 `kubectl port-forward` 实际输出为准。
pub fn probe_local_port(requested_port: u16) -> PortProbeResult {
    if requested_port > 0 && TcpListener::bind(("127.0.0.1", requested_port)).is_ok() {
        return PortProbeResult {
            requested_port,
            available: true,
            suggested_port: requested_port,
            warning: None,
        };
    }

    let mut suggested = 0u16;
    for offset in 1..=20 {
        let candidate = requested_port.saturating_add(offset);
        if candidate > 1024 && TcpListener::bind(("127.0.0.1", candidate)).is_ok() {
            suggested = candidate;
            break;
        }
    }
    if suggested == 0 {
        if let Ok(listener) = TcpListener::bind(("127.0.0.1", 0))
            && let Ok(addr) = listener.local_addr()
        {
            suggested = addr.port();
        }
    }

    PortProbeResult {
        requested_port,
        available: false,
        suggested_port: suggested,
        warning: Some(format!(
            "本机端口 {requested_port} 当前似乎已被占用，建议改用 {suggested}"
        )),
    }
}

/// 构造结构化 port-forward 参数：强制显式传入 `--address 127.0.0.1`，默认仅监听本机。
pub fn build_port_forward_args(
    target_kind: PortForwardTargetKind,
    target_name: &str,
    local_port: u16,
    remote_port: u16,
) -> Vec<String> {
    let resource = match target_kind {
        PortForwardTargetKind::Deployment => format!("deployment/{target_name}"),
        PortForwardTargetKind::Service => format!("service/{target_name}"),
        PortForwardTargetKind::Pod => format!("pod/{target_name}"),
    };
    vec![
        "port-forward".to_string(),
        "--address".to_string(),
        "127.0.0.1".to_string(),
        resource,
        format!("{local_port}:{remote_port}"),
    ]
}

/// 解析 `Forwarding from 127.0.0.1:<port> -> <remote>` 获取实际绑定端口。
pub fn parse_forwarding_bound_port(line: &str) -> Option<u16> {
    let trimmed = line.trim();
    let idx = trimmed.find("Forwarding from ")?;
    let rest = &trimmed[idx + "Forwarding from ".len()..];
    let addr_part = rest.split_whitespace().next()?;
    let (_, port_str) = addr_part.rsplit_once(':')?;
    port_str.parse::<u16>().ok()
}

pub fn is_pod_missing_stderr(text: &str) -> bool {
    let lower = text.to_ascii_lowercase();
    lower.contains("not found")
        || lower.contains("pod is not running")
        || lower.contains("current status=succeeded")
        || lower.contains("current status=failed")
}

struct ActiveForwardHandle {
    cancel: CancellationToken,
    task: JoinHandle<()>,
}

pub struct PortForwardManager {
    entries: Arc<Mutex<HashMap<u64, PortForwardEntry>>>,
    handles: Mutex<HashMap<u64, ActiveForwardHandle>>,
    counter: AtomicU64,
}

impl Default for PortForwardManager {
    fn default() -> Self {
        Self::new()
    }
}

impl PortForwardManager {
    pub fn new() -> Self {
        Self {
            entries: Arc::new(Mutex::new(HashMap::new())),
            handles: Mutex::new(HashMap::new()),
            counter: AtomicU64::new(1),
        }
    }

    pub async fn list_forwards(&self, source_id: Option<u64>) -> Vec<PortForwardEntry> {
        let mut list: Vec<PortForwardEntry> = self
            .entries
            .lock()
            .await
            .values()
            .filter(|entry| entry.source_id == source_id)
            .cloned()
            .collect();
        list.sort_by_key(|e| e.id);
        list
    }

    pub async fn stop_forward(&self, source_id: Option<u64>, id: u64) {
        {
            let mut entries = self.entries.lock().await;
            if !entries
                .get(&id)
                .is_some_and(|entry| entry.source_id == source_id)
            {
                return;
            }
            entries.remove(&id);
        }
        let handle = self.handles.lock().await.remove(&id);
        if let Some(handle) = handle {
            handle.cancel.cancel();
            let _ = handle.task.await;
        }
    }

    pub async fn stop_source(&self, source_id: u64) {
        let ids: Vec<u64> = self
            .entries
            .lock()
            .await
            .values()
            .filter(|entry| entry.source_id == Some(source_id))
            .map(|entry| entry.id)
            .collect();
        for id in ids {
            self.stop_forward(Some(source_id), id).await;
        }
    }

    pub async fn stop_all(&self) {
        let drained: Vec<(u64, ActiveForwardHandle)> = self.handles.lock().await.drain().collect();
        for (_, h) in drained {
            h.cancel.cancel();
            let _ = h.task.await;
        }
        self.entries.lock().await.clear();
    }

    pub async fn start_forward<F>(
        &self,
        source_id: Option<u64>,
        options: KubectlOptions,
        request: PortForwardRequest,
        emit: F,
    ) -> PortForwardEntry
    where
        F: Fn(PortForwardEntry) + Send + Sync + 'static,
    {
        let id = self.counter.fetch_add(1, Ordering::SeqCst);
        let initial = PortForwardEntry {
            id,
            source_id,
            context: request.context.clone(),
            namespace: request.namespace.clone(),
            target_kind: request.target_kind,
            target_name: request.target_name.clone(),
            requested_local_port: request.local_port,
            bound_local_port: None,
            remote_port: request.remote_port,
            status: PortForwardStatus::Starting,
            message: Some("正在建立本地端口转发...".to_string()),
            auto_reconnect: request.auto_reconnect,
        };

        let mut handles = self.handles.lock().await;
        self.entries.lock().await.insert(id, initial.clone());
        emit(initial.clone());

        let cancel = CancellationToken::new();
        let cancel_clone = cancel.clone();
        let entries_ref = Arc::clone(&self.entries);

        let task = tokio::spawn(async move {
            let _cancel_connections_on_exit = cancel_clone.clone().drop_guard();
            let (failure_tx, mut failures) = mpsc::channel::<KubectlError>(1);
            let forward = async {
                let client = build_kube_client_from_options(&options, &request.context)
                    .await
                    .map_err(|err| (PortForwardStatus::Error, err.to_string()))?;
                let listener = tokio::net::TcpListener::bind(("127.0.0.1", request.local_port))
                    .await
                    .map_err(|err| {
                        (
                            PortForwardStatus::Error,
                            format!("绑定本地端口 127.0.0.1:{} 失败：{err}", request.local_port),
                        )
                    })?;
                let bound_port = listener
                    .local_addr()
                    .map_err(|err| {
                        (
                            PortForwardStatus::Error,
                            format!("读取本地监听端口失败：{err}"),
                        )
                    })?
                    .port();

                let target_missing = || {
                    (
                        PortForwardStatus::TargetMissing,
                        format!(
                            "指定的 Pod {} 已不存在或已终止（未自动切换其他 Pod）",
                            request.target_name
                        ),
                    )
                };
                let initial_target = resolve_port_forward_target(
                    &client,
                    &request.namespace,
                    request.target_kind,
                    &request.target_name,
                    request.remote_port,
                )
                .await
                .map_err(|err| {
                    if request.target_kind == PortForwardTargetKind::Pod
                        && matches!(err, KubectlError::NotFound { .. })
                    {
                        target_missing()
                    } else {
                        (PortForwardStatus::Error, err.to_string())
                    }
                })?;

                update_and_emit(
                    &entries_ref,
                    id,
                    PortForwardStatus::Active,
                    Some(bound_port),
                    Some(format!("仅监听 127.0.0.1:{bound_port}")),
                    &emit,
                )
                .await;

                let current_target = Arc::new(RwLock::new(initial_target));
                let pods_api: Api<Pod> = Api::namespaced(client.clone(), &request.namespace);
                let mut health_tick = tokio::time::interval(Duration::from_secs(5));
                health_tick.set_missed_tick_behavior(tokio::time::MissedTickBehavior::Skip);
                health_tick.tick().await;

                loop {
                    tokio::select! {
                        result = listener.accept() => {
                            let (tcp_stream, _) = result.map_err(|err| (
                                PortForwardStatus::Error,
                                format!("接受本地连接失败：{err}"),
                            ))?;
                            let failure_tx = failure_tx.clone();
                            let connection = forward_tcp_connection(
                                tcp_stream, client.clone(), request.clone(), Arc::clone(&current_target), cancel_clone.clone(),
                            );
                            tokio::spawn(async move {
                                if let Err(err) = connection.await {
                                    let _ = failure_tx.try_send(err);
                                }
                            });
                        }
                        _ = health_tick.tick() => {
                            let (pod, _) = current_target.read().await.clone();
                            match request_with_timeout(pods_api.get(&pod)).await {
                                Ok(ref pod) if is_pod_forwardable(pod) => continue,
                                Ok(_) => {}
                                Err(ref err) if crate::k8s::client::is_http_status(err, 404) => {}
                                Err(_) => continue,
                            }
                            if request.target_kind == PortForwardTargetKind::Pod {
                                return Err::<(), _>(target_missing());
                            }
                            if !request.auto_reconnect {
                                return Err((
                                    PortForwardStatus::Error,
                                    "目标 Pod 已终止且未开启自动重连".to_string(),
                                ));
                            }

                            update_and_emit(
                                &entries_ref, id, PortForwardStatus::Reconnecting, Some(bound_port),
                                Some("目标 Pod 已变更，正在重新选择可用 Pod…".to_string()), &emit,
                            ).await;
                            if let Ok(target) = resolve_port_forward_target(
                                &client, &request.namespace, request.target_kind, &request.target_name, request.remote_port,
                            ).await {
                                *current_target.write().await = target;
                                update_and_emit(
                                    &entries_ref, id, PortForwardStatus::Active, Some(bound_port),
                                    Some(format!("仅监听 127.0.0.1:{bound_port}")), &emit,
                                ).await;
                            }
                        }
                    }
                }
            };
            let (status, message) = tokio::select! {
                _ = cancel_clone.cancelled() => return,
                result = forward => match result {
                    Ok(()) => return,
                    Err(error) => error,
                },
                Some(err) = failures.recv() => (PortForwardStatus::Error, err.to_string()),
            };
            update_and_emit(&entries_ref, id, status, None, Some(message), &emit).await;
        });

        handles.insert(id, ActiveForwardHandle { cancel, task });

        initial
    }
}

async fn forward_tcp_connection(
    mut tcp_stream: tokio::net::TcpStream,
    client: Client,
    request: PortForwardRequest,
    current_target: Arc<RwLock<(String, u16)>>,
    cancel: CancellationToken,
) -> Result<(), KubectlError> {
    let pods: Api<Pod> = Api::namespaced(client.clone(), &request.namespace);
    let connect = async {
        let (mut pod, mut port) = current_target.read().await.clone();
        let mut result = request_with_timeout(pods.portforward(&pod, &[port])).await;
        if result.is_err()
            && request.target_kind != PortForwardTargetKind::Pod
            && request.auto_reconnect
            && let Ok(target) = resolve_port_forward_target(
                &client,
                &request.namespace,
                request.target_kind,
                &request.target_name,
                request.remote_port,
            )
            .await
        {
            *current_target.write().await = target.clone();
            (pod, port) = target;
            result = request_with_timeout(pods.portforward(&pod, &[port])).await;
        }
        result.map(|forward| (forward, port))
    };
    let (mut forward, port) = tokio::select! {
        _ = cancel.cancelled() => return Ok(()),
        result = connect => result.map_err(|err| map_kube_error(&err, "pods/portforward", "get"))?,
    };
    if let Some(mut stream) = forward.take_stream(port) {
        tokio::select! {
            _ = cancel.cancelled() => {}
            _ = tokio::io::copy_bidirectional(&mut tcp_stream, &mut stream) => {}
        }
    }
    forward.abort();
    Ok(())
}

async fn update_and_emit<F>(
    entries: &Arc<Mutex<HashMap<u64, PortForwardEntry>>>,
    id: u64,
    status: PortForwardStatus,
    bound_local_port: Option<u16>,
    message: Option<String>,
    emit: &F,
) where
    F: Fn(PortForwardEntry),
{
    let mut guard = entries.lock().await;
    if let Some(entry) = guard.get_mut(&id) {
        entry.status = status;
        if bound_local_port.is_some() {
            entry.bound_local_port = bound_local_port;
        } else if status != PortForwardStatus::Active {
            entry.bound_local_port = None;
        }
        entry.message = message;
        emit(entry.clone());
    }
}

fn is_pod_forwardable(pod: &Pod) -> bool {
    if pod.metadata.deletion_timestamp.is_some() {
        return false;
    }
    let phase = pod
        .status
        .as_ref()
        .and_then(|s| s.phase.as_deref())
        .unwrap_or("");
    phase == "Running"
}

fn is_pod_ready(pod: &Pod) -> bool {
    pod.status
        .as_ref()
        .and_then(|s| s.conditions.as_ref())
        .is_some_and(|conds| {
            conds
                .iter()
                .any(|c| c.type_ == "Ready" && c.status == "True")
        })
}

async fn pick_ready_pod(
    client: &Client,
    namespace: &str,
    selector: &Selector,
    resource_hint: &str,
) -> Result<Pod, KubectlError> {
    if selector.selects_all() {
        return Err(KubectlError::NotFound {
            resource: resource_hint.to_string(),
            detail: format!("{resource_hint} 未配置标签选择器"),
        });
    }
    let pods: Api<Pod> = Api::namespaced(client.clone(), namespace);
    let lp = ListParams::default().labels_from(selector);
    let list = request_with_timeout(pods.list(&lp))
        .await
        .map_err(|e| map_kube_error(&e, "pods", "list"))?;
    let mut candidates: Vec<Pod> = list.items.into_iter().filter(is_pod_forwardable).collect();
    candidates.sort_by_key(|p| !is_pod_ready(p));
    candidates
        .into_iter()
        .next()
        .ok_or_else(|| KubectlError::NotFound {
            resource: resource_hint.to_string(),
            detail: format!("{resource_hint} 当前没有运行中的 Pod"),
        })
}

fn service_tcp_port(
    ports: &[ServicePort],
    requested_port: u16,
) -> Result<&ServicePort, KubectlError> {
    ports
        .iter()
        .find(|port| {
            port.port == i32::from(requested_port)
                && port.protocol.as_deref().unwrap_or("TCP") == "TCP"
        })
        .ok_or_else(|| KubectlError::CommandFailed {
            exit_code: None,
            detail: format!("Service 未声明 TCP 端口 {requested_port}"),
        })
}

fn resolve_service_target_port(
    service_port: &ServicePort,
    pod: &Pod,
    headless: bool,
) -> Result<u16, KubectlError> {
    let fallback = service_port.port;
    let target = if headless {
        fallback
    } else {
        match &service_port.target_port {
            None | Some(IntOrString::Int(0)) => fallback,
            Some(IntOrString::Int(port)) => *port,
            Some(IntOrString::String(name)) => {
                let port = pod.spec.as_ref().and_then(|spec| {
                    spec.containers
                        .iter()
                        .chain(
                            spec.init_containers
                                .iter()
                                .flatten()
                                .filter(|c| c.restart_policy.as_deref() == Some("Always")),
                        )
                        .flat_map(|container| container.ports.iter().flatten())
                        .find(|port| {
                            port.name.as_deref() == Some(name)
                                && port.protocol.as_deref().unwrap_or("TCP") == "TCP"
                        })
                });
                port.ok_or_else(|| KubectlError::CommandFailed {
                    exit_code: None,
                    detail: format!("目标 Pod 未声明名为 {name} 的 TCP 端口"),
                })?
                .container_port
            }
        }
    };
    u16::try_from(target)
        .ok()
        .filter(|port| *port != 0)
        .ok_or_else(|| KubectlError::CommandFailed {
            exit_code: None,
            detail: format!("Service 对应的目标端口无效：{target}"),
        })
}

pub async fn resolve_port_forward_target(
    client: &Client,
    namespace: &str,
    target_kind: PortForwardTargetKind,
    target_name: &str,
    remote_port: u16,
) -> Result<(String, u16), KubectlError> {
    match target_kind {
        PortForwardTargetKind::Pod => {
            let hint = format!("pod/{target_name}");
            let pods: Api<Pod> = Api::namespaced(client.clone(), namespace);
            let pod = request_with_timeout(pods.get(target_name))
                .await
                .map_err(|e| map_kube_error(&e, &hint, "get"))?;
            if !is_pod_forwardable(&pod) {
                return Err(KubectlError::NotFound {
                    resource: hint,
                    detail: format!("Pod {target_name} 当前未处于 Running 状态或正在终止"),
                });
            }
            Ok((target_name.to_string(), remote_port))
        }
        PortForwardTargetKind::Deployment => {
            let hint = format!("deployment/{target_name}");
            let deps: Api<Deployment> = Api::namespaced(client.clone(), namespace);
            let dep = request_with_timeout(deps.get(target_name))
                .await
                .map_err(|e| map_kube_error(&e, &hint, "get"))?;
            let selector = dep
                .spec
                .map(|spec| spec.selector)
                .unwrap_or_default()
                .try_into()
                .map_err(|err| KubectlError::CommandFailed {
                    exit_code: None,
                    detail: format!("{hint} 标签选择器无效：{err}"),
                })?;
            let pod = pick_ready_pod(client, namespace, &selector, &hint).await?;
            let pod_name = pod.metadata.name.unwrap_or_default();
            Ok((pod_name, remote_port))
        }
        PortForwardTargetKind::Service => {
            let hint = format!("service/{target_name}");
            let svcs: Api<Service> = Api::namespaced(client.clone(), namespace);
            let svc = request_with_timeout(svcs.get(target_name))
                .await
                .map_err(|e| map_kube_error(&e, &hint, "get"))?;
            let spec = svc.spec.unwrap_or_default();
            let ports = spec.ports.unwrap_or_default();
            let service_port = service_tcp_port(&ports, remote_port)?;
            let selector = spec.selector.unwrap_or_default().into_iter().collect();
            let pod = pick_ready_pod(client, namespace, &selector, &hint).await?;
            let pod_port = resolve_service_target_port(
                service_port,
                &pod,
                spec.cluster_ip.as_deref() == Some("None"),
            )?;
            let pod_name = pod.metadata.name.unwrap_or_default();
            Ok((pod_name, pod_port))
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[tokio::test]
    async fn keeps_forwards_isolated_per_connection() {
        let manager = PortForwardManager::new();
        let test_forward = |id, source_id| PortForwardEntry {
            id,
            source_id,
            context: "shared".into(),
            namespace: "default".into(),
            target_kind: PortForwardTargetKind::Service,
            target_name: "api".into(),
            requested_local_port: 8000,
            bound_local_port: Some(8000),
            remote_port: 8080,
            status: PortForwardStatus::Active,
            message: None,
            auto_reconnect: false,
        };
        manager.entries.lock().await.extend([
            (1, test_forward(1, None)),
            (2, test_forward(2, Some(34))),
            (3, test_forward(3, Some(42))),
        ]);

        assert_eq!(manager.list_forwards(Some(34)).await[0].id, 2);
        manager.stop_forward(Some(42), 2).await;
        assert_eq!(manager.list_forwards(Some(34)).await[0].id, 2);
        manager.stop_source(34).await;
        assert!(manager.list_forwards(Some(34)).await.is_empty());
        assert_eq!(manager.list_forwards(Some(42)).await[0].id, 3);
        assert_eq!(manager.list_forwards(None).await[0].id, 1);
    }

    #[test]
    fn builds_localhost_only_port_forward_args() {
        let args =
            build_port_forward_args(PortForwardTargetKind::Service, "order-svc", 18080, 8080);
        assert_eq!(
            args,
            vec![
                "port-forward",
                "--address",
                "127.0.0.1",
                "service/order-svc",
                "18080:8080"
            ]
        );
    }

    #[test]
    fn parses_actual_bound_port_from_kubectl_output() {
        assert_eq!(
            parse_forwarding_bound_port("Forwarding from 127.0.0.1:18080 -> 8080"),
            Some(18080)
        );
        assert_eq!(
            parse_forwarding_bound_port("Handling connection for 18080"),
            None
        );
    }

    #[test]
    fn detects_pod_missing_messages() {
        assert!(is_pod_missing_stderr(
            "error: unable to forward port because pod is not running. Current status=Succeeded"
        ));
        assert!(is_pod_missing_stderr(
            "Error from server (NotFound): pods \"web-1\" not found"
        ));
        assert!(!is_pod_missing_stderr("lost connection to pod"));
    }

    #[test]
    fn probes_occupied_local_port_and_suggests_free_one() {
        let listener = TcpListener::bind(("127.0.0.1", 0)).unwrap();
        let occupied = listener.local_addr().unwrap().port();
        let res = probe_local_port(occupied);
        assert!(!res.available);
        assert_ne!(res.suggested_port, 0);
        assert_ne!(res.suggested_port, occupied);
        assert!(res.warning.is_some());
    }

    #[test]
    fn resolves_service_numeric_and_named_target_ports() {
        let pod: Pod = serde_json::from_value(serde_json::json!({
            "metadata": { "name": "api-0" },
            "spec": {
                "containers": [{
                    "name": "app",
                    "ports": [
                        { "name": "http", "containerPort": 8080 },
                        { "name": "metrics", "containerPort": 9090 }
                    ]
                }]
            }
        }))
        .unwrap();

        let ports = vec![
            ServicePort {
                port: 80,
                target_port: Some(IntOrString::String("http".to_string())),
                ..Default::default()
            },
            ServicePort {
                port: 8443,
                target_port: Some(IntOrString::Int(9443)),
                ..Default::default()
            },
        ];

        assert_eq!(
            resolve_service_target_port(service_tcp_port(&ports, 80).unwrap(), &pod, false)
                .unwrap(),
            8080
        );
        assert_eq!(
            resolve_service_target_port(service_tcp_port(&ports, 8443).unwrap(), &pod, false)
                .unwrap(),
            9443
        );
        assert_eq!(
            resolve_service_target_port(service_tcp_port(&ports, 8443).unwrap(), &pod, true)
                .unwrap(),
            8443
        );
        assert!(service_tcp_port(&ports, 3000).is_err());
        let mut unresolved = ports[1].clone();
        unresolved.target_port = Some(IntOrString::String("missing".into()));
        assert!(resolve_service_target_port(&unresolved, &pod, false).is_err());
    }
}
