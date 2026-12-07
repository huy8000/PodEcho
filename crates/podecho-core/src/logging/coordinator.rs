use std::path::PathBuf;
use std::sync::Arc;
use std::sync::atomic::{AtomicU64, Ordering};
use std::time::Duration;

use tokio::sync::{Mutex, mpsc};
use tokio::task::{JoinHandle, JoinSet};
use tokio_util::sync::CancellationToken;

use crate::env::resolve_environment;
use crate::k8s::models::{
    CopySelectionResult, LogEntry, LogEntryKind, LogStreamEvent, LogStreamRequest, StreamStatus,
};
use crate::kubectl::error::KubectlError;
use crate::kubectl::executor::{KubectlTarget, StreamOutput, stream_lines};
use crate::logging::buffer::LogBuffer;

const BATCH_MAX_LINES: usize = 200;
const BATCH_INTERVAL_MS: u64 = 40;

enum MergedStreamMsg {
    Line {
        pod_name: String,
        container_name: String,
        raw: String,
    },
    StreamEnded {
        pod_name: String,
        container_name: String,
        result: Result<(), KubectlError>,
    },
}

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

    pub async fn extract_selection(
        &self,
        start_id: u64,
        end_id: u64,
        query: Option<&str>,
        case_sensitive: bool,
        only_matching: bool,
        include_source: bool,
    ) -> (String, CopySelectionResult) {
        self.buffer.lock().await.extract_selection(
            start_id,
            end_id,
            query,
            case_sensitive,
            only_matching,
            include_source,
        )
    }

    /// 启动单路或多路（多副本 / 多容器）并发日志会话，或加载 `--previous` 上次运行日志。
    pub async fn start_log_session<F>(
        &self,
        custom_kubectl_path: Option<PathBuf>,
        request: LogStreamRequest,
        emit: F,
    ) -> u64
    where
        F: Fn(LogStreamEvent) + Send + Sync + 'static,
    {
        self.stop().await;

        let session_id = self.session_counter.fetch_add(1, Ordering::SeqCst);
        let cancel = CancellationToken::new();
        *self.active_cancel.lock().await = Some(cancel.clone());

        if !request.preserve_existing {
            self.buffer.lock().await.clear();
            emit(LogStreamEvent::Reset { session_id });
        }

        if request.targets.is_empty() {
            emit(LogStreamEvent::StatusChanged {
                session_id,
                status: StreamStatus::Stopped,
                reason: Some("未选定任何 Pod 或容器".to_string()),
                error: None,
            });
            return session_id;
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

            let target = KubectlTarget::namespaced(&request.context, &request.namespace);
            let total_streams = request.targets.len();
            let mut remaining_streams = total_streams;
            let mut succeeded_streams = 0usize;
            let mut first_error: Option<KubectlError> = None;

            let (tx, mut rx) = mpsc::channel::<MergedStreamMsg>(2048);
            let mut join_set = JoinSet::new();

            for src in &request.targets {
                let env_cloned = env.clone();
                let target_cloned = target.clone();
                let pod = src.pod_name.clone();
                let container = src.container_name.clone();
                let tail_lines = request.tail_lines;
                let previous = request.previous;
                let since_time = request.since_time.clone();
                let child_cancel = cancel.clone();
                let merged_tx = tx.clone();

                join_set.spawn(async move {
                    let mut args = vec![
                        "logs".to_string(),
                        pod.clone(),
                        "-c".to_string(),
                        container.clone(),
                        format!("--tail={tail_lines}"),
                        "--timestamps=true".to_string(),
                    ];
                    if previous {
                        args.push("--previous".to_string());
                    } else {
                        args.push("-f".to_string());
                        if let Some(since) = since_time {
                            args.push(format!("--since-time={since}"));
                        }
                    }

                    let (sub_tx, mut sub_rx) = mpsc::channel::<StreamOutput>(512);
                    let pod_hint = format!("pod/{pod}");
                    let sub_cancel = child_cancel.clone();
                    let sub_task = tokio::spawn(async move {
                        let refs: Vec<&str> = args.iter().map(String::as_str).collect();
                        stream_lines(&env_cloned, &target_cloned, &refs, &pod_hint, sub_cancel, sub_tx)
                            .await;
                    });

                    while let Some(out) = sub_rx.recv().await {
                        match out {
                            StreamOutput::Line(raw) => {
                                if merged_tx
                                    .send(MergedStreamMsg::Line {
                                        pod_name: pod.clone(),
                                        container_name: container.clone(),
                                        raw,
                                    })
                                    .await
                                    .is_err()
                                {
                                    break;
                                }
                            }
                            StreamOutput::Ended(res) => {
                                let _ = merged_tx
                                    .send(MergedStreamMsg::StreamEnded {
                                        pod_name: pod.clone(),
                                        container_name: container.clone(),
                                        result: res,
                                    })
                                    .await;
                                break;
                            }
                        }
                    }

                    let _ = sub_task.await;
                });
            }
            drop(tx);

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
                            Some(MergedStreamMsg::Line { pod_name, container_name, raw }) => {
                                let (ts, body) = parse_k8s_log_line(&raw);
                                let entry = buffer.lock().await.push(
                                    ts,
                                    pod_name,
                                    container_name,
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
                            Some(MergedStreamMsg::StreamEnded { pod_name, container_name, result }) => {
                                remaining_streams = remaining_streams.saturating_sub(1);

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

                                match result {
                                    Ok(()) => {
                                        succeeded_streams += 1;
                                        if !request.previous && remaining_streams > 0 {
                                            let info_entry = buffer.lock().await.push(
                                                None,
                                                pod_name.clone(),
                                                container_name.clone(),
                                                format!("── [{pod_name}/{container_name}] 日志流已结束 ──"),
                                                LogEntryKind::SystemInfo,
                                            );
                                            let dropped = buffer.lock().await.dropped_count();
                                            emit(LogStreamEvent::Batch {
                                                session_id,
                                                entries: vec![info_entry],
                                                dropped_count: dropped,
                                            });
                                        }
                                    }
                                    Err(err) => {
                                        let reason = err.to_string();
                                        if first_error.is_none() {
                                            first_error = Some(err);
                                        }
                                        let kind = if request.previous {
                                            LogEntryKind::SystemInfo
                                        } else {
                                            LogEntryKind::SystemDisconnect
                                        };
                                        let entry = buffer.lock().await.push(
                                            None,
                                            pod_name.clone(),
                                            container_name.clone(),
                                            format!("── [{pod_name}/{container_name}] {reason} ──"),
                                            kind,
                                        );
                                        let dropped = buffer.lock().await.dropped_count();
                                        emit(LogStreamEvent::Batch {
                                            session_id,
                                            entries: vec![entry],
                                            dropped_count: dropped,
                                        });
                                    }
                                }

                                if remaining_streams == 0 {
                                    if request.previous {
                                        if succeeded_streams > 0 {
                                            emit(LogStreamEvent::StatusChanged {
                                                session_id,
                                                status: StreamStatus::Completed,
                                                reason: None,
                                                error: None,
                                            });
                                        } else {
                                            let reason = first_error
                                                .as_ref()
                                                .map(ToString::to_string)
                                                .unwrap_or_else(|| "无法获取上一次运行日志".to_string());
                                            emit(LogStreamEvent::StatusChanged {
                                                session_id,
                                                status: StreamStatus::Disconnected,
                                                reason: Some(reason),
                                                error: first_error.take(),
                                            });
                                        }
                                    } else {
                                        let reason = first_error
                                            .as_ref()
                                            .map(ToString::to_string)
                                            .unwrap_or_else(|| "所有日志流已结束".to_string());
                                        emit(LogStreamEvent::StatusChanged {
                                            session_id,
                                            status: StreamStatus::Disconnected,
                                            reason: Some(reason),
                                            error: first_error.take(),
                                        });
                                    }
                                    break;
                                }
                            }
                            None => break,
                        }
                    }
                }
            }

            while join_set.join_next().await.is_some() {}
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
