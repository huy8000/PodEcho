use std::collections::{HashMap, HashSet, VecDeque};
use std::sync::Arc;
use std::sync::atomic::{AtomicU64, Ordering};
use std::time::Duration;

use futures::AsyncBufReadExt;
use k8s_openapi::api::core::v1::Pod;
use kube::Client;
use kube::api::{Api, LogParams};
use tokio::sync::{Mutex, mpsc};
use tokio::task::{JoinHandle, JoinSet};
use tokio_util::sync::CancellationToken;

use crate::env::KubectlOptions;
use crate::k8s::client::{
    REQUEST_TIMEOUT, build_kube_client_from_options, map_kube_error, request_with_timeout,
};
use crate::k8s::models::{
    ContextWindowResult, CopySelectionResult, LogEntry, LogEntryKind, LogFilterCriteria,
    LogSourceTarget, LogStreamEvent, LogStreamRequest, StreamStatus,
};
use crate::kubectl::error::KubectlError;
use crate::logging::buffer::LogBuffer;

const BATCH_MAX_LINES: usize = 200;
const BATCH_INTERVAL_MS: u64 = 40;
const MAX_CONTAINER_START_RETRIES: usize = 60;
const CONTAINER_RETRY_DELAY_MS: u64 = 800;
const MAX_LOG_BUFFERS: usize = 5;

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

enum SessionCommand {
    InsertBoundary { text: String },
    AttachTargets { targets: Vec<LogSourceTarget> },
    SetRolloutGuard(bool),
}

#[derive(Default)]
struct LogResumeBoundary {
    timestamp: String,
    counts: HashMap<String, usize>,
}

#[derive(Clone)]
struct SessionBuffer {
    id: u64,
    source_id: Option<u64>,
    context: String,
    namespace: String,
    previous: bool,
    logs: Arc<Mutex<LogBuffer>>,
}

pub struct LogStreamManager {
    lifecycle: Mutex<()>,
    active_cancel: Mutex<Option<CancellationToken>>,
    active_task: Mutex<Option<JoinHandle<()>>>,
    active_cmd_tx: Mutex<Option<mpsc::UnboundedSender<SessionCommand>>>,
    buffers: Mutex<VecDeque<SessionBuffer>>,
    line_ids: Arc<AtomicU64>,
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
            lifecycle: Mutex::new(()),
            active_cancel: Mutex::new(None),
            active_task: Mutex::new(None),
            active_cmd_tx: Mutex::new(None),
            buffers: Mutex::new(VecDeque::new()),
            line_ids: Arc::new(AtomicU64::new(1)),
            session_counter: AtomicU64::new(1),
        }
    }

    pub async fn stop(&self) {
        let _lifecycle = self.lifecycle.lock().await;
        self.stop_active().await;
    }

    pub async fn discard_source(&self, source_id: u64) {
        self.buffers
            .lock()
            .await
            .retain(|buffer| buffer.source_id != Some(source_id));
    }

    async fn stop_active(&self) {
        *self.active_cmd_tx.lock().await = None;
        if let Some(cancel) = self.active_cancel.lock().await.take() {
            cancel.cancel();
        }
        if let Some(handle) = self.active_task.lock().await.take() {
            let _ = handle.await;
        }
    }

    pub async fn insert_restart_boundary(&self, text: impl Into<String>) {
        if let Some(tx) = self.active_cmd_tx.lock().await.as_ref() {
            let _ = tx.send(SessionCommand::InsertBoundary { text: text.into() });
        }
    }

    pub async fn attach_dynamic_targets(&self, targets: Vec<LogSourceTarget>) {
        if targets.is_empty() {
            return;
        }
        if let Some(tx) = self.active_cmd_tx.lock().await.as_ref() {
            let _ = tx.send(SessionCommand::AttachTargets { targets });
        }
    }

    pub async fn set_rollout_guard(&self, active: bool) {
        if let Some(tx) = self.active_cmd_tx.lock().await.as_ref() {
            let _ = tx.send(SessionCommand::SetRolloutGuard(active));
        }
    }

    async fn find_buffer(&self, source_id: Option<u64>, id: u64) -> Option<Arc<Mutex<LogBuffer>>> {
        self.buffers
            .lock()
            .await
            .iter()
            .find(|buffer| buffer.id == id && buffer.source_id == source_id)
            .map(|buffer| Arc::clone(&buffer.logs))
    }

    async fn open_buffer(&self, request: &LogStreamRequest) -> (SessionBuffer, bool) {
        let mut buffers = self.buffers.lock().await;
        let existing = buffers
            .iter()
            .position(|buffer| {
                Some(buffer.id) == request.resume_buffer_id
                    && buffer.source_id == request.source_id
                    && buffer.context == request.context
                    && buffer.namespace == request.namespace
                    && !buffer.previous
                    && !request.previous
            })
            .and_then(|index| buffers.remove(index));
        let resumed = existing.is_some();
        let buffer = existing.unwrap_or_else(|| SessionBuffer {
            id: self.session_counter.fetch_add(1, Ordering::Relaxed),
            source_id: request.source_id,
            context: request.context.clone(),
            namespace: request.namespace.clone(),
            previous: request.previous,
            logs: Arc::new(Mutex::new(LogBuffer::with_line_ids(Arc::clone(
                &self.line_ids,
            )))),
        });
        buffers.push_back(buffer.clone());
        if buffers.len() > MAX_LOG_BUFFERS {
            buffers.pop_front();
        }
        (buffer, resumed)
    }

    pub async fn extract_selection(
        &self,
        source_id: Option<u64>,
        buffer_id: u64,
        start_id: u64,
        end_id: u64,
        criteria: &LogFilterCriteria,
        include_source: bool,
    ) -> Option<(String, CopySelectionResult)> {
        let buffer = self.find_buffer(source_id, buffer_id).await?;
        let result =
            buffer
                .lock()
                .await
                .extract_selection(start_id, end_id, criteria, include_source);
        Some(result)
    }

    pub async fn get_same_container_context(
        &self,
        source_id: Option<u64>,
        buffer_id: u64,
        anchor_id: u64,
        radius: usize,
    ) -> Option<ContextWindowResult> {
        let buffer = self.find_buffer(source_id, buffer_id).await?;
        let result = buffer
            .lock()
            .await
            .get_same_container_context(anchor_id, radius);
        result
    }

    /// 启动单路或多路（多副本 / 多容器）并发日志会话，或加载 `--previous` 上次运行日志。
    pub async fn start_log_session<F>(
        &self,
        options: KubectlOptions,
        request: LogStreamRequest,
        emit: F,
    ) -> u64
    where
        F: Fn(LogStreamEvent) + Send + Sync + 'static,
    {
        let _lifecycle = self.lifecycle.lock().await;
        self.stop_active().await;

        let (session, resumed) = self.open_buffer(&request).await;
        let session_id = session.id;
        let buffer = session.logs;
        let cancel = CancellationToken::new();
        *self.active_cancel.lock().await = Some(cancel.clone());

        let mut boundaries = HashMap::<_, LogResumeBoundary>::new();
        if resumed {
            let logs = buffer.lock().await;
            let mut entries = Vec::with_capacity(BATCH_MAX_LINES);
            for entry in logs.entries() {
                if entry.kind == LogEntryKind::Stdout
                    && let Some(timestamp) = &entry.timestamp
                {
                    let boundary = boundaries
                        .entry((entry.pod_name.clone(), entry.container_name.clone()))
                        .or_default();
                    if boundary.timestamp != *timestamp {
                        boundary.timestamp.clone_from(timestamp);
                        boundary.counts.clear();
                    }
                    *boundary.counts.entry(entry.message.clone()).or_default() += 1;
                }
                if entry.id > request.after_log_id.unwrap_or(0) {
                    entries.push(entry.clone());
                    if entries.len() == BATCH_MAX_LINES {
                        emit(log_batch(session_id, &logs, std::mem::take(&mut entries)));
                    }
                }
            }
            emit(log_batch(session_id, &logs, entries));
        } else {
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

        let (cmd_tx, mut cmd_rx) = mpsc::unbounded_channel::<SessionCommand>();
        *self.active_cmd_tx.lock().await = Some(cmd_tx);

        let handle = tokio::spawn(async move {
            emit(LogStreamEvent::StatusChanged {
                session_id,
                status: StreamStatus::Connecting,
                reason: None,
                error: None,
            });

            let client = match build_kube_client_from_options(&options, &request.context).await {
                Ok(c) => c,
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

            let mut active_keys: HashSet<(String, String)> = HashSet::new();
            let mut remaining_streams = 0usize;
            let mut succeeded_streams = 0usize;
            let mut first_error: Option<KubectlError> = None;
            let mut rollout_guard = false;

            let (tx, mut rx) = mpsc::channel::<MergedStreamMsg>(2048);
            let mut join_set = JoinSet::new();

            for src in &request.targets {
                let key = (src.pod_name.clone(), src.container_name.clone());
                if active_keys.insert(key.clone()) {
                    remaining_streams += 1;
                    spawn_target_stream(
                        &mut join_set,
                        client.clone(),
                        request.namespace.clone(),
                        src.pod_name.clone(),
                        src.container_name.clone(),
                        request.tail_lines,
                        request.previous,
                        boundaries.remove(&key),
                        request.since_seconds,
                        request.since_time.clone(),
                        false,
                        cancel.clone(),
                        tx.clone(),
                    );
                }
            }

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
                    Some(cmd) = cmd_rx.recv() => {
                        match cmd {
                            SessionCommand::InsertBoundary { text } => {
                                if !pending.is_empty() {
                                    let logs = buffer.lock().await;
                                    emit(log_batch(session_id, &logs, std::mem::take(&mut pending)));
                                }
                                let entry = buffer.lock().await.push(
                                    None,
                                    String::new(),
                                    String::new(),
                                    text,
                                    LogEntryKind::RestartBoundary,
                                );
                                let logs = buffer.lock().await;
                                emit(log_batch(session_id, &logs, vec![entry]));
                            }
                            SessionCommand::AttachTargets { targets } => {
                                if request.previous {
                                    continue;
                                }
                                for src in targets {
                                    let key = (src.pod_name.clone(), src.container_name.clone());
                                    if active_keys.insert(key) {
                                        remaining_streams += 1;
                                        let info_entry = buffer.lock().await.push(
                                            None,
                                            src.pod_name.clone(),
                                            src.container_name.clone(),
                                            format!("── 已接入新副本 [{}/{}] 日志流 ──", src.pod_name, src.container_name),
                                            LogEntryKind::SystemInfo,
                                        );
                                        pending.push(info_entry);
                                        spawn_target_stream(
                                            &mut join_set,
                                            client.clone(),
                                            request.namespace.clone(),
                                            src.pod_name,
                                            src.container_name,
                                            request.tail_lines,
                                            false,
                                            None,
                                            None,
                                            None,
                                            true,
                                            cancel.clone(),
                                            tx.clone(),
                                        );
                                    }
                                }
                            }
                            SessionCommand::SetRolloutGuard(guard) => {
                                rollout_guard = guard;
                                if !rollout_guard && remaining_streams == 0 && !request.previous {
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
                                    break;
                                }
                            }
                        }
                    }
                    _ = tick.tick() => {
                        if !pending.is_empty() {
                            let logs = buffer.lock().await;
                            emit(log_batch(session_id, &logs, std::mem::take(&mut pending)));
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
                                    let logs = buffer.lock().await;
                                    emit(log_batch(session_id, &logs, std::mem::take(&mut pending)));
                                }
                            }
                            Some(MergedStreamMsg::StreamEnded { pod_name, container_name, result }) => {
                                remaining_streams = remaining_streams.saturating_sub(1);

                                if !pending.is_empty() {
                                    let logs = buffer.lock().await;
                                    emit(log_batch(session_id, &logs, std::mem::take(&mut pending)));
                                }

                                if cancel.is_cancelled() {
                                    break;
                                }

                                match result {
                                    Ok(()) => {
                                        succeeded_streams += 1;
                                        if !request.previous && (remaining_streams > 0 || rollout_guard) {
                                            let info_entry = buffer.lock().await.push(
                                                None,
                                                pod_name.clone(),
                                                container_name.clone(),
                                                format!("── [{pod_name}/{container_name}] 日志流已结束 ──"),
                                                LogEntryKind::SystemInfo,
                                            );
                                            let logs = buffer.lock().await;
                                            emit(log_batch(session_id, &logs, vec![info_entry]));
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
                                        let logs = buffer.lock().await;
                                        emit(log_batch(session_id, &logs, vec![entry]));
                                    }
                                }

                                if remaining_streams == 0 && !rollout_guard {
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

            drop(rx);
            drop(tx);
            while join_set.join_next().await.is_some() {}
        });

        *self.active_task.lock().await = Some(handle);
        session_id
    }
}

fn log_batch(session_id: u64, buffer: &LogBuffer, mut entries: Vec<LogEntry>) -> LogStreamEvent {
    let first_retained_id = buffer.first_retained_id();
    entries.retain(|entry| first_retained_id.is_some_and(|first| entry.id >= first));
    LogStreamEvent::Batch {
        session_id,
        entries,
        dropped_count: buffer.dropped_count(),
        first_retained_id,
    }
}

pub fn build_logs_args(
    pod: &str,
    container: &str,
    tail_lines: u32,
    previous: bool,
    resume_since: Option<&str>,
    req_since_seconds: Option<u64>,
    req_since_time: Option<&str>,
) -> Vec<String> {
    let mut args = vec![
        "logs".to_string(),
        pod.to_string(),
        "-c".to_string(),
        container.to_string(),
        "--timestamps=true".to_string(),
    ];
    if previous {
        args.push(format!("--tail={tail_lines}"));
        args.push("--previous".to_string());
        return args;
    }

    if let Some(since) = resume_since {
        args.push("-f".to_string());
        args.push(format!("--since-time={since}"));
    } else if let Some(since_time) = req_since_time.map(str::trim).filter(|s| !s.is_empty()) {
        args.push("-f".to_string());
        args.push(format!("--since-time={since_time}"));
    } else if let Some(secs) = req_since_seconds.filter(|&s| s > 0) {
        args.push("-f".to_string());
        args.push(format!("--since={secs}s"));
    } else {
        args.push(format!("--tail={tail_lines}"));
        args.push("-f".to_string());
    }
    args
}

fn build_log_params(
    container: &str,
    tail_lines: u32,
    previous: bool,
    resume_since: Option<&str>,
    req_since_seconds: Option<u64>,
    req_since_time: Option<&str>,
) -> Result<LogParams, KubectlError> {
    let mut lp = LogParams {
        container: Some(container.to_string()),
        follow: !previous,
        previous,
        timestamps: true,
        ..Default::default()
    };

    if previous {
        lp.tail_lines = Some(tail_lines as i64);
        return Ok(lp);
    }

    if let Some(since) = resume_since {
        let ts: k8s_openapi::jiff::Timestamp =
            since.parse().map_err(|e| KubectlError::CommandFailed {
                exit_code: None,
                detail: format!("解析续传时间戳失败（{since}）：{e}"),
            })?;
        lp.since_time = Some(ts);
    } else if let Some(since_time) = req_since_time.map(str::trim).filter(|s| !s.is_empty()) {
        let ts: k8s_openapi::jiff::Timestamp =
            since_time
                .parse()
                .map_err(|e| KubectlError::CommandFailed {
                    exit_code: None,
                    detail: format!("解析起始时间失败（{since_time}）：{e}"),
                })?;
        lp.since_time = Some(ts);
    } else if let Some(secs) = req_since_seconds.filter(|&s| s > 0) {
        lp.since_seconds = Some(secs as i64);
    } else {
        lp.tail_lines = Some(tail_lines as i64);
    }

    Ok(lp)
}

fn map_log_stream_error(err: &kube::Error, pod: &str, previous: bool) -> KubectlError {
    if previous && let kube::Error::Api(status) = err {
        let lower = status.message.to_ascii_lowercase();
        if status.code == 400
            && (lower.contains("previous terminated container") || lower.contains("not found"))
        {
            return KubectlError::PreviousLogUnavailable {
                reason: "该容器尚未发生过重启或旧容器日志已被节点清理".to_string(),
            };
        }
    }
    map_kube_error(err, &format!("pod/{pod}"), "get")
}

#[allow(clippy::too_many_arguments)]
fn spawn_target_stream(
    join_set: &mut JoinSet<()>,
    client: Client,
    namespace: String,
    pod: String,
    container: String,
    tail_lines: u32,
    previous: bool,
    mut boundary: Option<LogResumeBoundary>,
    req_since_seconds: Option<u64>,
    req_since_time: Option<String>,
    retry_while_starting: bool,
    cancel: CancellationToken,
    merged_tx: mpsc::Sender<MergedStreamMsg>,
) {
    join_set.spawn(async move {
        let mut attempts = 0usize;
        let pods: Api<Pod> = Api::namespaced(client, &namespace);

        loop {
            let lp = match build_log_params(
                &container,
                tail_lines,
                previous,
                boundary.as_ref().map(|boundary| boundary.timestamp.as_str()),
                req_since_seconds,
                req_since_time.as_deref(),
            ) {
                Ok(lp) => lp,
                Err(err) => {
                    let _ = merged_tx
                        .send(MergedStreamMsg::StreamEnded {
                            pod_name: pod,
                            container_name: container,
                            result: Err(err),
                        })
                        .await;
                    return;
                }
            };

            let snapshot_deadline = tokio::time::Instant::now() + REQUEST_TIMEOUT;
            let stream_res = tokio::select! {
                _ = cancel.cancelled() => return,
                res = request_with_timeout(pods.log_stream(&pod, &lp)) => res,
            };

            let mut received_any_line = false;
            let ended_result: Result<(), KubectlError> = match stream_res {
                Ok(mut stream) => {
                    let mut buf: Vec<u8> = Vec::with_capacity(4096);
                    loop {
                        if buf.len() > 1024 * 1024 {
                            buf.clear();
                        }
                        tokio::select! {
                            _ = cancel.cancelled() => return,
                            _ = tokio::time::sleep_until(snapshot_deadline), if previous => {
                                break Err(KubectlError::NetworkUnreachable {
                                    detail: format!("读取 pod/{pod} 的上一次运行日志超时"),
                                });
                            }
                            next_res = stream.read_until(b'\n', &mut buf) => {
                                match next_res {
                                    Ok(0) => break Ok(()),
                                    Ok(_) => {
                                        while matches!(buf.last(), Some(b'\n' | b'\r')) {
                                            buf.pop();
                                        }
                                        let raw = String::from_utf8_lossy(&buf).into_owned();
                                        buf.clear();
                                        received_any_line = true;
                                        if let Some((timestamp, body)) = raw.split_once(' ')
                                            && let Some(cursor) = &mut boundary
                                        {
                                            if timestamp != cursor.timestamp {
                                                boundary = None;
                                            } else if let Some(count) = cursor.counts.get_mut(body)
                                                && *count > 0
                                            {
                                                *count -= 1;
                                                continue;
                                            }
                                        }
                                        if merged_tx
                                            .send(MergedStreamMsg::Line {
                                                pod_name: pod.clone(),
                                                container_name: container.clone(),
                                                raw,
                                            })
                                            .await
                                            .is_err()
                                        {
                                            return;
                                        }
                                    }
                                    Err(e) => {
                                        break Err(KubectlError::CommandFailed {
                                            exit_code: None,
                                            detail: format!("读取 pod/{pod} 日志流失败: {e}"),
                                        });
                                    }
                                }
                            }
                        }
                    }
                }
                Err(err) => Err(map_log_stream_error(&err, &pod, previous)),
            };

            if cancel.is_cancelled() {
                return;
            }

            if retry_while_starting
                && !received_any_line
                && attempts < MAX_CONTAINER_START_RETRIES
                && is_container_starting_error(&ended_result)
            {
                attempts += 1;
                tokio::select! {
                    _ = cancel.cancelled() => return,
                    _ = tokio::time::sleep(Duration::from_millis(CONTAINER_RETRY_DELAY_MS)) => continue,
                }
            }

            let _ = merged_tx
                .send(MergedStreamMsg::StreamEnded {
                    pod_name: pod,
                    container_name: container,
                    result: ended_result,
                })
                .await;
            return;
        }
    });
}

fn is_container_starting_error(res: &Result<(), KubectlError>) -> bool {
    let Err(KubectlError::CommandFailed { detail, .. }) = res else {
        return false;
    };
    let lower = detail.to_ascii_lowercase();
    lower.contains("waiting to start")
        || lower.contains("containercreating")
        || lower.contains("podinitializing")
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

    #[tokio::test]
    async fn restores_log_selection_and_context_from_the_requested_buffer() {
        let manager = LogStreamManager::new();
        let mut request = LogStreamRequest {
            source_id: Some(1),
            context: "cluster".into(),
            namespace: "test".into(),
            targets: Vec::new(),
            tail_lines: 500,
            previous: false,
            since_seconds: None,
            since_time: None,
            resume_buffer_id: None,
            after_log_id: None,
        };
        let first = manager
            .start_log_session(KubectlOptions::default(), request.clone(), |_| {})
            .await;
        let buffer = manager.find_buffer(Some(1), first).await.unwrap();
        let first_entry = buffer.lock().await.push(
            None,
            "pod-a".into(),
            "app".into(),
            "old line".into(),
            LogEntryKind::Stdout,
        );
        let second = manager
            .start_log_session(KubectlOptions::default(), request.clone(), |_| {})
            .await;
        let buffer = manager.find_buffer(Some(1), second).await.unwrap();
        let other_entry = buffer.lock().await.push(
            None,
            "pod-b".into(),
            "app".into(),
            "unrelated".into(),
            LogEntryKind::Stdout,
        );
        assert!(other_entry.id > first_entry.id);
        assert!(
            manager
                .get_same_container_context(Some(1), second, first_entry.id, 20)
                .await
                .is_none()
        );

        request.resume_buffer_id = Some(first);
        let (send, mut events) = mpsc::unbounded_channel();
        let resumed = manager
            .start_log_session(KubectlOptions::default(), request.clone(), move |event| {
                send.send(event).unwrap();
            })
            .await;
        assert_eq!(resumed, first);
        assert!(
            matches!(events.recv().await, Some(LogStreamEvent::Batch { entries, .. })
            if entries.len() == 1 && entries[0].id == first_entry.id)
        );
        let context = manager
            .get_same_container_context(Some(1), resumed, first_entry.id, 20)
            .await
            .unwrap();
        assert_eq!(context.entries[0].message, "old line");
        let (text, _) = manager
            .extract_selection(
                Some(1),
                resumed,
                first_entry.id,
                other_entry.id,
                &LogFilterCriteria::default(),
                false,
            )
            .await
            .unwrap();
        assert_eq!(text, "old line");

        request.source_id = Some(2);
        let other_source = manager
            .start_log_session(KubectlOptions::default(), request.clone(), |_| {})
            .await;
        assert_ne!(other_source, first);
        assert!(
            manager
                .get_same_container_context(Some(2), first, first_entry.id, 20)
                .await
                .is_none()
        );

        request.source_id = Some(1);
        request.namespace = "different".into();
        let different = manager
            .start_log_session(KubectlOptions::default(), request.clone(), |_| {})
            .await;
        assert_ne!(different, first);
        request.resume_buffer_id = None;
        for _ in 0..MAX_LOG_BUFFERS {
            manager
                .start_log_session(KubectlOptions::default(), request.clone(), |_| {})
                .await;
        }
        assert!(manager.find_buffer(Some(1), first).await.is_none());
    }

    #[test]
    fn parses_k8s_rfc3339_timestamp_prefix() {
        let (ts, msg) = parse_k8s_log_line("2026-12-07T02:40:12.123456789Z INFO server started");
        assert_eq!(ts.as_deref(), Some("2026-12-07T02:40:12.123456789Z"));
        assert_eq!(msg, "INFO server started");

        let (ts2, msg2) = parse_k8s_log_line("plain log line without timestamp");
        assert_eq!(ts2, None);
        assert_eq!(msg2, "plain log line without timestamp");
    }

    #[test]
    fn builds_logs_args_for_default_previous_since_seconds_since_time_and_resume() {
        assert_eq!(
            build_logs_args("web-0", "app", 500, false, None, None, None),
            vec![
                "logs",
                "web-0",
                "-c",
                "app",
                "--timestamps=true",
                "--tail=500",
                "-f"
            ]
        );
        assert_eq!(
            build_logs_args("web-0", "app", 2000, true, None, Some(300), None),
            vec![
                "logs",
                "web-0",
                "-c",
                "app",
                "--timestamps=true",
                "--tail=2000",
                "--previous"
            ]
        );
        assert_eq!(
            build_logs_args("web-0", "app", 500, false, None, Some(900), None),
            vec![
                "logs",
                "web-0",
                "-c",
                "app",
                "--timestamps=true",
                "-f",
                "--since=900s"
            ]
        );
        assert_eq!(
            build_logs_args(
                "web-0",
                "app",
                500,
                false,
                None,
                None,
                Some("2026-12-08T02:00:00Z")
            ),
            vec![
                "logs",
                "web-0",
                "-c",
                "app",
                "--timestamps=true",
                "-f",
                "--since-time=2026-12-08T02:00:00Z"
            ]
        );
        assert_eq!(
            build_logs_args(
                "web-0",
                "app",
                500,
                false,
                Some("2026-12-08T02:05:00Z"),
                Some(900),
                None
            ),
            vec![
                "logs",
                "web-0",
                "-c",
                "app",
                "--timestamps=true",
                "-f",
                "--since-time=2026-12-08T02:05:00Z"
            ]
        );
    }
}
