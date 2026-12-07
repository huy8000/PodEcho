use crate::k8s::models::{LogEntry, LogEntryKind, LogFilterCriteria, LogLevel, LogLevelFilter};
use crate::logging::parser::json_field_matches;
use crate::logging::search::matches_entry;

/// 统一多维过滤谓词：同时用于日志展示判断与后端跨屏选区复制。
pub fn matches_criteria(entry: &LogEntry, criteria: &LogFilterCriteria) -> bool {
    if matches!(
        entry.kind,
        LogEntryKind::RestartBoundary | LogEntryKind::SystemDisconnect
    ) {
        return true;
    }

    match criteria.level_filter {
        LogLevelFilter::All => {}
        LogLevelFilter::WarnAndAbove => {
            if !matches!(entry.level, LogLevel::Warn | LogLevel::Error) {
                return false;
            }
        }
        LogLevelFilter::ErrorOnly => {
            if entry.level != LogLevel::Error {
                return false;
            }
        }
    }

    if !criteria.exclude_terms.is_empty() {
        let lower_msg = entry.message.to_ascii_lowercase();
        for term in &criteria.exclude_terms {
            let t = term.trim();
            if !t.is_empty() && lower_msg.contains(&t.to_ascii_lowercase()) {
                return false;
            }
        }
    }

    if let Some(field) = &criteria.field_filter
        && !field.key.trim().is_empty()
    {
        if !entry.is_json || !json_field_matches(&entry.message, &field.key, &field.value) {
            return false;
        }
    }

    if criteria.only_matching
        && let Some(query) = &criteria.query
        && !query.trim().is_empty()
        && !matches_entry(entry, query, criteria.case_sensitive)
    {
        return false;
    }

    true
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::k8s::models::LogFieldFilter;

    fn sample_entry(msg: &str, level: LogLevel, is_json: bool) -> LogEntry {
        LogEntry {
            id: 1,
            timestamp: None,
            pod_name: "api-1".into(),
            container_name: "app".into(),
            message: msg.into(),
            kind: LogEntryKind::Stdout,
            level,
            is_json,
            json_summary: None,
        }
    }

    #[test]
    fn applies_level_exclude_field_and_query_filters() {
        let err_json = sample_entry(
            r#"{"level":"error","request_id":"r-1","msg":"boom"}"#,
            LogLevel::Error,
            true,
        );
        let warn_health = sample_entry(
            r#"{"level":"warn","request_id":"r-1","msg":"GET /healthz slow"}"#,
            LogLevel::Warn,
            true,
        );

        let criteria = LogFilterCriteria {
            query: Some("boom".into()),
            case_sensitive: false,
            only_matching: true,
            level_filter: LogLevelFilter::WarnAndAbove,
            exclude_terms: vec!["/healthz".into()],
            field_filter: Some(LogFieldFilter {
                key: "request_id".into(),
                value: "r-1".into(),
            }),
        };

        assert!(matches_criteria(&err_json, &criteria));
        assert!(!matches_criteria(&warn_health, &criteria));
    }
}
