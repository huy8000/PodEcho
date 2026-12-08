use std::collections::VecDeque;
use std::sync::Arc;
use std::sync::atomic::{AtomicU64, Ordering};

use crate::k8s::models::{
    ContextWindowResult, CopySelectionResult, LogEntry, LogEntryKind, LogFilterCriteria, LogLevel,
};
use crate::logging::filter::matches_criteria;
use crate::logging::parser::parse_log_meta;

pub const DEFAULT_MAX_LINES: usize = 50_000;
pub const DEFAULT_MAX_BYTES: usize = 50 * 1024 * 1024;

#[derive(Debug)]
pub struct LogBuffer {
    entries: VecDeque<LogEntry>,
    next_id: Arc<AtomicU64>,
    total_bytes: usize,
    dropped_count: u64,
    max_lines: usize,
    max_bytes: usize,
}

impl Default for LogBuffer {
    fn default() -> Self {
        Self::new(DEFAULT_MAX_LINES, DEFAULT_MAX_BYTES)
    }
}

impl LogBuffer {
    pub fn new(max_lines: usize, max_bytes: usize) -> Self {
        Self {
            entries: VecDeque::new(),
            next_id: Arc::new(AtomicU64::new(1)),
            total_bytes: 0,
            dropped_count: 0,
            max_lines: max_lines.max(1),
            max_bytes: max_bytes.max(1024),
        }
    }

    pub(super) fn with_line_ids(next_id: Arc<AtomicU64>) -> Self {
        Self {
            next_id,
            ..Self::default()
        }
    }

    pub(super) fn first_retained_id(&self) -> Option<u64> {
        self.entries.front().map(|entry| entry.id)
    }

    pub(super) fn entries(&self) -> &VecDeque<LogEntry> {
        &self.entries
    }

    pub fn push(
        &mut self,
        timestamp: Option<String>,
        pod_name: String,
        container_name: String,
        message: String,
        kind: LogEntryKind,
    ) -> LogEntry {
        let id = self.next_id.fetch_add(1, Ordering::Relaxed);

        let (level, is_json, json_summary) = if kind == LogEntryKind::Stdout {
            let meta = parse_log_meta(&message);
            (meta.level, meta.is_json, meta.json_summary)
        } else {
            (LogLevel::Unknown, false, None)
        };

        let entry_bytes = estimate_entry_bytes(
            timestamp.as_deref(),
            &pod_name,
            &container_name,
            &message,
            json_summary.as_deref(),
        );
        let entry = LogEntry {
            id,
            timestamp,
            pod_name,
            container_name,
            message,
            kind,
            level,
            is_json,
            json_summary,
        };

        self.entries.push_back(entry.clone());
        self.total_bytes += entry_bytes;

        while self.entries.len() > self.max_lines
            || (self.entries.len() > 1 && self.total_bytes > self.max_bytes)
        {
            if let Some(evicted) = self.entries.pop_front() {
                let evicted_bytes = estimate_entry_bytes(
                    evicted.timestamp.as_deref(),
                    &evicted.pod_name,
                    &evicted.container_name,
                    &evicted.message,
                    evicted.json_summary.as_deref(),
                );
                self.total_bytes = self.total_bytes.saturating_sub(evicted_bytes);
                self.dropped_count += 1;
            } else {
                break;
            }
        }

        entry
    }

    pub fn dropped_count(&self) -> u64 {
        self.dropped_count
    }

    pub fn len(&self) -> usize {
        self.entries.len()
    }

    pub fn is_empty(&self) -> bool {
        self.entries.is_empty()
    }

    pub fn clear(&mut self) {
        self.entries.clear();
        self.total_bytes = 0;
        self.dropped_count = 0;
    }

    /// 严格按同一个 Pod 实例、同一个容器的原始日志顺序取锚点前后 `radius` 行上下文，
    /// 绝不混入多副本合流后的其他副本或容器日志。
    pub fn get_same_container_context(
        &self,
        anchor_id: u64,
        radius: usize,
    ) -> Option<ContextWindowResult> {
        let anchor = self.entries.iter().find(|e| e.id == anchor_id)?;
        let target_pod = anchor.pod_name.clone();
        let target_container = anchor.container_name.clone();

        let same_stream: Vec<&LogEntry> = self
            .entries
            .iter()
            .filter(|e| {
                e.kind == LogEntryKind::Stdout
                    && e.pod_name == target_pod
                    && e.container_name == target_container
            })
            .collect();

        let pos = same_stream.iter().position(|e| e.id == anchor_id)?;
        let start = pos.saturating_sub(radius);
        let end = (pos + radius + 1).min(same_stream.len());

        Some(ContextWindowResult {
            anchor_id,
            pod_name: target_pod,
            container_name: target_container,
            entries: same_stream[start..end]
                .iter()
                .map(|e| (*e).clone())
                .collect(),
        })
    }

    /// 根据稳定行 ID 区间与统一多维过滤条件，直接从内存缓冲区提取完整文本。
    pub fn extract_selection(
        &self,
        start_id: u64,
        end_id: u64,
        criteria: &LogFilterCriteria,
        include_source: bool,
    ) -> (String, CopySelectionResult) {
        let (lo, hi) = if start_id <= end_id {
            (start_id, end_id)
        } else {
            (end_id, start_id)
        };

        let truncated_from_start = self.entries.front().is_some_and(|first| first.id > lo);

        let mut lines = Vec::new();
        for e in &self.entries {
            if e.id < lo || e.id > hi {
                continue;
            }
            if !matches_criteria(e, criteria) {
                continue;
            }

            let mut line = String::new();
            if let Some(ts) = &e.timestamp {
                line.push_str(ts);
                line.push(' ');
            }
            if include_source && e.kind == LogEntryKind::Stdout {
                line.push('[');
                line.push_str(&e.pod_name);
                line.push('/');
                line.push_str(&e.container_name);
                line.push_str("] ");
            }
            line.push_str(&e.message);
            lines.push(line);
        }

        let line_count = lines.len();
        let text = lines.join("\n");
        let char_count = text.chars().count();
        (
            text,
            CopySelectionResult {
                line_count,
                char_count,
                truncated_from_start,
            },
        )
    }
}

fn estimate_entry_bytes(
    timestamp: Option<&str>,
    pod: &str,
    container: &str,
    msg: &str,
    summary: Option<&str>,
) -> usize {
    timestamp.map_or(0, str::len)
        + pod.len()
        + container.len()
        + msg.len()
        + summary.map_or(0, str::len)
        + 72
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::k8s::models::LogLevelFilter;

    #[test]
    fn enforces_max_lines_and_keeps_stable_ids() {
        let mut buf = LogBuffer::new(3, 1024 * 1024);
        let e1 = buf.push(
            None,
            "p".into(),
            "c".into(),
            "line1".into(),
            LogEntryKind::Stdout,
        );
        let e2 = buf.push(
            None,
            "p".into(),
            "c".into(),
            "line2".into(),
            LogEntryKind::Stdout,
        );
        let e3 = buf.push(
            None,
            "p".into(),
            "c".into(),
            "line3".into(),
            LogEntryKind::Stdout,
        );
        let e4 = buf.push(
            None,
            "p".into(),
            "c".into(),
            "line4".into(),
            LogEntryKind::Stdout,
        );

        assert_eq!(e1.id, 1);
        assert_eq!(e2.id, 2);
        assert_eq!(e3.id, 3);
        assert_eq!(e4.id, 4);
        assert_eq!(buf.len(), 3);
        assert_eq!(buf.dropped_count(), 1);

        let (text, res) = buf.extract_selection(1, 4, &LogFilterCriteria::default(), false);
        assert_eq!(res.line_count, 3);
        assert!(res.truncated_from_start);
        assert_eq!(text, "line2\nline3\nline4");
    }

    #[test]
    fn extracts_200_lines_across_screens_in_50k_buffer_with_filter() {
        let mut buf = LogBuffer::new(50_000, 64 * 1024 * 1024);
        for i in 1..=50_000 {
            let tag = if i % 2 == 0 { "ERROR" } else { "INFO" };
            buf.push(
                Some("2026-12-07T02:00:00Z".into()),
                "web-1".into(),
                "app".into(),
                format!("{tag} row-{i}"),
                LogEntryKind::Stdout,
            );
        }

        let (text, res) =
            buf.extract_selection(10_001, 10_200, &LogFilterCriteria::default(), true);
        assert_eq!(res.line_count, 200);
        assert!(!res.truncated_from_start);
        let lines: Vec<&str> = text.lines().collect();
        assert_eq!(lines.len(), 200);
        assert_eq!(lines[0], "2026-12-07T02:00:00Z [web-1/app] INFO row-10001");
        assert_eq!(
            lines[199],
            "2026-12-07T02:00:00Z [web-1/app] ERROR row-10200"
        );

        let criteria = LogFilterCriteria {
            level_filter: LogLevelFilter::ErrorOnly,
            exclude_terms: vec!["row-10002".into()],
            ..Default::default()
        };
        let (_filtered, filtered_res) = buf.extract_selection(10_001, 10_200, &criteria, false);
        assert_eq!(filtered_res.line_count, 99);
    }

    #[test]
    fn context_window_strictly_isolates_same_pod_and_container() {
        let mut buf = LogBuffer::new(100, 1024 * 1024);
        let a1 = buf.push(
            None,
            "pod-a".into(),
            "app".into(),
            "a-1".into(),
            LogEntryKind::Stdout,
        );
        let _b1 = buf.push(
            None,
            "pod-b".into(),
            "app".into(),
            "b-1".into(),
            LogEntryKind::Stdout,
        );
        let _a_side = buf.push(
            None,
            "pod-a".into(),
            "sidecar".into(),
            "side-1".into(),
            LogEntryKind::Stdout,
        );
        let a2 = buf.push(
            None,
            "pod-a".into(),
            "app".into(),
            "a-2 ERROR".into(),
            LogEntryKind::Stdout,
        );
        let _b2 = buf.push(
            None,
            "pod-b".into(),
            "app".into(),
            "b-2".into(),
            LogEntryKind::Stdout,
        );
        let a3 = buf.push(
            None,
            "pod-a".into(),
            "app".into(),
            "a-3".into(),
            LogEntryKind::Stdout,
        );

        let ctx = buf.get_same_container_context(a2.id, 20).unwrap();
        assert_eq!(ctx.pod_name, "pod-a");
        assert_eq!(ctx.container_name, "app");
        let msgs: Vec<&str> = ctx.entries.iter().map(|e| e.message.as_str()).collect();
        assert_eq!(
            msgs,
            vec![a1.message.as_str(), "a-2 ERROR", a3.message.as_str()]
        );
    }
}
