use std::path::PathBuf;
use std::sync::Arc;
use std::sync::atomic::{AtomicU64, Ordering};
use std::time::Duration;

use tokio::sync::{Mutex, mpsc};
use tokio::task::JoinHandle;
use tokio_util::sync::CancellationToken;

use crate::env::resolve_environment;
use crate::k8s::models::{LogEntry, LogEntryKind, LogStreamEvent, StreamStatus};
use crate::kubectl::executor::{KubectlTarget, StreamOutput, stream_lines};
use crate::logging::buffer::LogBuffer;

const BATCH_MAX_LINES: usize = 200;
const BATCH_INTERVAL_MS: u64 = 40;

pub struct LogStreamManager {
    active_cancel: Mutex<Option<CancellationToken>>,
    active_task: Mutex<Option<JoinHandle<()>>>,
    buffer: Arc<Mutex<LogBuffer>>,
    session_counter: AtomicU64,
}

impl Default for LogStreamManager {
    fn default() -> Self {
        Self::new()
    }
}

impl LogStreamManager {
    pub fn new() -> Self {
        Self {
            active_cancel: Mutex::new(None),
            active_task: Mutex::new(None),
            buffer: Arc::new(Mutex::new(LogBuffer::default())),
            session_counter: AtomicU64::new(1),
        }
    }

    pub async fn stop(&self) {
        if let Some(cancel) = self.active_cancel.lock().await.take() {
            cancel.cancel();
        }
        if let Some(handle) = self.active_task.lock().await.take() {
            let _ = handle.await;
        }
    }

    #[allow(clippy::too_many_arguments)]
    pub async fn start_single_container_stream<F>(
        &self,
        custom_kubectl_path: Option<PathBuf>,
        context: String,
        namespace: String,
        pod_name: String,
        container_name: String,
        tail_lines: u32,
        since_time: Option<String>,
        preserve_existing: bool,
        emit: F,
    ) -> u64
    where
        F: Fn(LogStreamEvent) + Send + Sync + 'static,
    {
        self.stop().await;

        let session_id = self.session_counter.fetch_add(1, Ordering::SeqCst);
        let cancel = CancellationToken::new();
        *self.active_cancel.lock().await = Some(cancel.clone());

        if !preserve_existing {
            self.buffer.lock().await.clear();
            emit(LogStreamEvent::Reset { session_id });
        }

        let buffer = Arc::clone(&self.buffer);
        let handle = tokio::spawn(async move {
            emit(LogStreamEvent::StatusChanged {
                session_id,
                status: StreamStatus::Connecting,
                reason: None,
                error: None,
            });

            let env = match resolve_environment(custom_kubectl_path.as_deref()).await {
                Ok(e) => e,
                Err(err) => {
                    emit(LogStreamEvent::StatusChanged {
                        session_id,
                        status: StreamStatus::Disconnected,
                        reason: Some(err.to_string()),
                        error: Some(err),
                    });
                    return;
                }
            };

            let target = KubectlTarget::namespaced(context, namespace);
            let tail_arg = format!("--tail={tail_lines}");
            let mut owned_args = vec![
                "logs".to_string(),
                pod_name.clone(),
                "-c".to_string(),
                container_name.clone(),
                tail_arg,
                "--timestamps=true".to_string(),
                "-f".to_string(),
            ];
            if let Some(since) = since_time {
                owned_args.push(format!("--since-time={since}"));
            }

            let (tx, mut rx) = mpsc::channel::<StreamOutput>(1024);
            let stream_cancel = cancel.clone();
            let pod_for_task = pod_name.clone();
            let stream_task = tokio::spawn(async move {
                let refs: Vec<&str> = owned_args.iter().map(String::as_str).collect();
                let hint = format!("pod/{pod_for_task}");
                stream_lines(&env, &target, &refs, &hint, stream_cancel, tx).await;
            });

            emit(LogStreamEvent::StatusChanged {
                session_id,
                status: StreamStatus::Streaming,
                reason: None,
                error: None,
            });

            let mut pending: Vec<LogEntry> = Vec::with_capacity(BATCH_MAX_LINES);
            let mut tick = tokio::time::interval(Duration::from_millis(BATCH_INTERVAL_MS));
            tick.set_missed_tick_behavior(tokio::time::MissedTickBehavior::Skip);

            loop {
                tokio::select! {
                    _ = cancel.cancelled() => {
                        break;
                    }
                    _ = tick.tick() => {
                        if !pending.is_empty() {
                            let dropped = buffer.lock().await.dropped_count();
                            let batch = std::mem::take(&mut pending);
                            emit(LogStreamEvent::Batch {
                                session_id,
                                entries: batch,
                                dropped_count: dropped,
                            });
                        }
                    }
                    msg = rx.recv() => {
                        match msg {
                            Some(StreamOutput::Line(raw)) => {
                                let (ts, body) = parse_k8s_log_line(&raw);
                                let entry = buffer.lock().await.push(
                                    ts,
                                    pod_name.clone(),
                                    container_name.clone(),
                                    body,
                                    LogEntryKind::Stdout,
                                );
                                pending.push(entry);
                                if pending.len() >= BATCH_MAX_LINES {
                                    let dropped = buffer.lock().await.dropped_count();
                                    let batch = std::mem::take(&mut pending);
                                    emit(LogStreamEvent::Batch {
                                        session_id,
                                        entries: batch,
                                        dropped_count: dropped,
                                    });
                                }
                            }
                            Some(StreamOutput::Ended(res)) => {
                                if !pending.is_empty() {
                                    let dropped = buffer.lock().await.dropped_count();
                                    let batch = std::mem::take(&mut pending);
                                    emit(LogStreamEvent::Batch {
                                        session_id,
                                        entries: batch,
                                        dropped_count: dropped,
                                    });
                                }
                                if cancel.is_cancelled() {
                                    break;
                                }
                                let (reason, err_opt) = match res {
                                    Ok(()) => ("日志流已结束（容器可能已退出）".to_string(), None),
                                    Err(e) => (e.to_string(), Some(e)),
                                };
                                let disconnect_entry = buffer.lock().await.push(
                                    None,
                                    pod_name.clone(),
                                    container_name.clone(),
                                    format!("── 连接已中断：{reason} ──"),
                                    LogEntryKind::SystemDisconnect,
                                );
                                let dropped = buffer.lock().await.dropped_count();
                                emit(LogStreamEvent::Batch {
                                    session_id,
                                    entries: vec![disconnect_entry],
                                    dropped_count: dropped,
                                });
                                emit(LogStreamEvent::StatusChanged {
                                    session_id,
                                    status: StreamStatus::Disconnected,
                                    reason: Some(reason),
                                    error: err_opt,
                                });
                                break;
                            }
                            None => break,
                        }
                    }
                }
            }

            let _ = stream_task.await;
        });

        *self.active_task.lock().await = Some(handle);
        session_id
    }
}

/// 解析 `kubectl logs --timestamps=true` 输出行首的 RFC3339 时间戳。
pub fn parse_k8s_log_line(raw: &str) -> (Option<String>, String) {
    if let Some((head, tail)) = raw.split_once(' ')
        && looks_like_rfc3339(head)
    {
        return (Some(head.to_string()), tail.to_string());
    }
    (None, raw.to_string())
}

fn looks_like_rfc3339(s: &str) -> bool {
    let bytes = s.as_bytes();
    bytes.len() >= 20
        && bytes[4] == b'-'
        && bytes[7] == b'-'
        && bytes[10] == b'T'
        && bytes[13] == b':'
        && bytes[16] == b':'
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parses_k8s_rfc3339_timestamp_prefix() {
        let (ts, msg) = parse_k8s_log_line("2026-12-07T02:40:12.123456789Z INFO server started");
        assert_eq!(ts.as_deref(), Some("2026-12-07T02:40:12.123456789Z"));
        assert_eq!(msg, "INFO server started");

        let (ts2, msg2) = parse_k8s_log_line("plain log line without timestamp");
        assert_eq!(ts2, None);
        assert_eq!(msg2, "plain log line without timestamp");
    }
}
