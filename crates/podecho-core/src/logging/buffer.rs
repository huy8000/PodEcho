use std::collections::VecDeque;

use crate::k8s::models::{LogEntry, LogEntryKind};

pub const DEFAULT_MAX_LINES: usize = 50_000;
pub const DEFAULT_MAX_BYTES: usize = 50 * 1024 * 1024;

#[derive(Debug)]
pub struct LogBuffer {
    entries: VecDeque<LogEntry>,
    next_id: u64,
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
            next_id: 1,
            total_bytes: 0,
            dropped_count: 0,
            max_lines: max_lines.max(1),
            max_bytes: max_bytes.max(1024),
        }
    }

    pub fn push(
        &mut self,
        timestamp: Option<String>,
        pod_name: String,
        container_name: String,
        message: String,
        kind: LogEntryKind,
    ) -> LogEntry {
        let id = self.next_id;
        self.next_id += 1;

        let entry_bytes = estimate_entry_bytes(
            timestamp.as_deref(),
            &pod_name,
            &container_name,
            &message,
        );
        let entry = LogEntry {
            id,
            timestamp,
            pod_name,
            container_name,
            message,
            kind,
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

    /// 根据稳定行 ID 区间提取完整文本（供阶段 2 跨屏选区复制直接从内存缓冲取数）。
    pub fn extract_range(&self, start_id: u64, end_id: u64) -> (String, usize) {
        let (lo, hi) = if start_id <= end_id {
            (start_id, end_id)
        } else {
            (end_id, start_id)
        };

        let mut lines = Vec::new();
        for e in &self.entries {
            if e.id >= lo && e.id <= hi {
                if let Some(ts) = &e.timestamp {
                    lines.push(format!("{ts} {}", e.message));
                } else {
                    lines.push(e.message.clone());
                }
            }
        }
        let count = lines.len();
        (lines.join("\n"), count)
    }
}

fn estimate_entry_bytes(
    timestamp: Option<&str>,
    pod: &str,
    container: &str,
    msg: &str,
) -> usize {
    timestamp.map_or(0, str::len) + pod.len() + container.len() + msg.len() + 64
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn enforces_max_lines_and_keeps_stable_ids() {
        let mut buf = LogBuffer::new(3, 1024 * 1024);
        let e1 = buf.push(None, "p".into(), "c".into(), "line1".into(), LogEntryKind::Stdout);
        let e2 = buf.push(None, "p".into(), "c".into(), "line2".into(), LogEntryKind::Stdout);
        let e3 = buf.push(None, "p".into(), "c".into(), "line3".into(), LogEntryKind::Stdout);
        let e4 = buf.push(None, "p".into(), "c".into(), "line4".into(), LogEntryKind::Stdout);

        assert_eq!(e1.id, 1);
        assert_eq!(e2.id, 2);
        assert_eq!(e3.id, 3);
        assert_eq!(e4.id, 4);
        assert_eq!(buf.len(), 3);
        assert_eq!(buf.dropped_count(), 1);

        // 即使头部淘汰了 id=1，剩余行 id 2..4 依然稳定可取
        let (text, count) = buf.extract_range(1, 4);
        assert_eq!(count, 3);
        assert_eq!(text, "line2\nline3\nline4");
    }
}
