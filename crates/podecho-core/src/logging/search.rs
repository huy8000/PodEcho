use crate::k8s::models::LogEntry;

pub fn matches_entry(entry: &LogEntry, query: &str, case_sensitive: bool) -> bool {
    let q = query.trim();
    if q.is_empty() {
        return true;
    }
    if case_sensitive {
        entry.message.contains(q)
    } else {
        entry
            .message
            .to_ascii_lowercase()
            .contains(&q.to_ascii_lowercase())
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::k8s::models::LogEntryKind;

    #[test]
    fn matches_case_sensitive_and_insensitive() {
        let entry = LogEntry {
            id: 1,
            timestamp: None,
            pod_name: "p".into(),
            container_name: "c".into(),
            message: "ERROR Database Timeout".into(),
            kind: LogEntryKind::Stdout,
            level: crate::k8s::models::LogLevel::Error,
            is_json: false,
            json_summary: None,
        };
        assert!(matches_entry(&entry, "error", false));
        assert!(!matches_entry(&entry, "error", true));
        assert!(matches_entry(&entry, "ERROR", true));
        assert!(matches_entry(&entry, "   ", true));
    }
}
