use std::collections::HashMap;
use std::net::TcpListener;
use std::sync::Arc;
use std::sync::atomic::{AtomicU64, Ordering};
use std::time::Duration;

use tokio::sync::{Mutex, mpsc};
use tokio::task::JoinHandle;
use tokio_util::sync::CancellationToken;

use crate::env::{KubectlOptions, resolve_environment};
use crate::k8s::models::{
    PortForwardEntry, PortForwardRequest, PortForwardStatus, PortForwardTargetKind,
    PortProbeResult,
};
use crate::kubectl::error::KubectlError;
use crate::kubectl::executor::{KubectlTarget, StreamOutput, stream_lines};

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
        if let Some(handle) = self.handles.lock().await.remove(&id) {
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
        let drained: Vec<(u64, ActiveForwardHandle)> =
            self.handles.lock().await.drain().collect();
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

        self.entries.lock().await.insert(id, initial.clone());
        emit(initial.clone());

        let cancel = CancellationToken::new();
        let cancel_clone = cancel.clone();
        let entries_ref = Arc::clone(&self.entries);

        let task = tokio::spawn(async move {
            let env = match resolve_environment(&options).await {
                Ok(e) => e,
                Err(err) => {
                    update_and_emit(
                        &entries_ref,
                        id,
                        PortForwardStatus::Error,
                        None,
                        Some(err.to_string()),
                        &emit,
                    )
                    .await;
                    return;
                }
            };

            let target = KubectlTarget::namespaced(&request.context, &request.namespace);
            let args = build_port_forward_args(
                request.target_kind,
                &request.target_name,
                request.local_port,
                request.remote_port,
            );
            let resource_hint = match request.target_kind {
                PortForwardTargetKind::Deployment => format!("deployment/{}", request.target_name),
                PortForwardTargetKind::Service => format!("service/{}", request.target_name),
                PortForwardTargetKind::Pod => format!("pod/{}", request.target_name),
            };

            let mut retry_attempt = 0usize;
            let retry_delays_ms = [1500u64, 3000, 5000];

            loop {
                if cancel_clone.is_cancelled() {
                    return;
                }

                let (tx, mut rx) = mpsc::channel::<StreamOutput>(128);
                let sub_cancel = cancel_clone.clone();
                let env_run = env.clone();
                let target_run = target.clone();
                let args_run = args.clone();
                let hint_run = resource_hint.clone();

                let sub_task = tokio::spawn(async move {
                    let refs: Vec<&str> = args_run.iter().map(String::as_str).collect();
                    stream_lines(&env_run, &target_run, &refs, &hint_run, sub_cancel, tx).await;
                });

                let mut became_active = false;
                let mut ended_result: Option<Result<(), KubectlError>> = None;

                while let Some(out) = rx.recv().await {
                    match out {
                        StreamOutput::Line(line) => {
                            if let Some(bound_port) = parse_forwarding_bound_port(&line) {
                                became_active = true;
                                retry_attempt = 0;
                                update_and_emit(
                                    &entries_ref,
                                    id,
                                    PortForwardStatus::Active,
                                    Some(bound_port),
                                    Some(format!("仅监听 127.0.0.1:{bound_port}")),
                                    &emit,
                                )
                                .await;
                            }
                        }
                        StreamOutput::Ended(res) => {
                            ended_result = Some(res);
                            break;
                        }
                    }
                }

                let _ = sub_task.await;
                if cancel_clone.is_cancelled() {
                    return;
                }

                let err_text = match &ended_result {
                    Some(Err(e)) => e.to_string(),
                    _ => "转发连接已中断".to_string(),
                };

                // 区分目标类型决定掉线处理：
                // 1. 用户明确指定的 Pod 消失：只明确提示，绝不静默切换其他 Pod
                if request.target_kind == PortForwardTargetKind::Pod
                    && (is_pod_missing_stderr(&err_text)
                        || matches!(ended_result, Some(Err(KubectlError::NotFound { .. }))))
                {
                    update_and_emit(
                        &entries_ref,
                        id,
                        PortForwardStatus::TargetMissing,
                        None,
                        Some(format!(
                            "指定的 Pod {} 已不存在或已终止（未自动切换其他 Pod）",
                            request.target_name
                        )),
                        &emit,
                    )
                    .await;
                    return;
                }

                // 2. 不可自动重连的错误（权限不足、目标不存在、端口已被占用）
                let non_retryable = matches!(
                    ended_result,
                    Some(Err(
                        KubectlError::PermissionDenied { .. }
                            | KubectlError::NotFound { .. }
                            | KubectlError::AuthFailed { .. }
                            | KubectlError::CredentialPluginMissing { .. }
                    ))
                ) || err_text.to_ascii_lowercase().contains("address already in use");

                if non_retryable || !request.auto_reconnect || request.target_kind == PortForwardTargetKind::Pod && !became_active {
                    update_and_emit(
                        &entries_ref,
                        id,
                        PortForwardStatus::Error,
                        None,
                        Some(err_text),
                        &emit,
                    )
                    .await;
                    return;
                }

                // 3. Deployment / Service 掉线自动重选 Pod 续连
                let delay = retry_delays_ms[retry_attempt.min(retry_delays_ms.len() - 1)];
                retry_attempt += 1;
                update_and_emit(
                    &entries_ref,
                    id,
                    PortForwardStatus::Reconnecting,
                    None,
                    Some(format!("连接中断，正在重新选 Pod 续连… ({err_text})")),
                    &emit,
                )
                .await;

                tokio::select! {
                    _ = cancel_clone.cancelled() => return,
                    _ = tokio::time::sleep(Duration::from_millis(delay)) => {}
                }
            }
        });

        self.handles
            .lock()
            .await
            .insert(id, ActiveForwardHandle { cancel, task });

        initial
    }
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
        let args = build_port_forward_args(
            PortForwardTargetKind::Service,
            "order-svc",
            18080,
            8080,
        );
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
        assert_eq!(parse_forwarding_bound_port("Handling connection for 18080"), None);
    }

    #[test]
    fn detects_pod_missing_messages() {
        assert!(is_pod_missing_stderr(
            "error: unable to forward port because pod is not running. Current status=Succeeded"
        ));
        assert!(is_pod_missing_stderr("Error from server (NotFound): pods \"web-1\" not found"));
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
}
