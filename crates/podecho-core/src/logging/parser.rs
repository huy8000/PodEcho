use serde_json::Value;

use crate::k8s::models::LogLevel;

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ParsedLogMeta {
    pub level: LogLevel,
    pub is_json: bool,
    pub json_summary: Option<String>,
}

/// 轻量解析单行日志：识别 JSON 对象（提炼级别与主消息摘要），或检测纯文本级别，
/// 不在内存中长期保留完整 JSON AST。
pub fn parse_log_meta(message: &str) -> ParsedLogMeta {
    let trimmed = message.trim();
    if trimmed.starts_with('{')
        && trimmed.ends_with('}')
        && let Ok(Value::Object(map)) = serde_json::from_str::<Value>(trimmed)
    {
        let level = extract_json_level(&map);
        let summary = extract_json_summary(&map);
        return ParsedLogMeta {
            level,
            is_json: true,
            json_summary: summary,
        };
    }

    ParsedLogMeta {
        level: detect_text_level(trimmed),
        is_json: false,
        json_summary: None,
    }
}

/// 按点路径（如 `request_id`、`http.request_id`）在 JSON 日志中精确匹配标量值。
pub fn json_field_matches(message: &str, key_path: &str, expected_value: &str) -> bool {
    let trimmed = message.trim();
    if !trimmed.starts_with('{') || !trimmed.ends_with('}') {
        return false;
    }
    let Ok(root) = serde_json::from_str::<Value>(trimmed) else {
        return false;
    };

    let mut current = &root;
    for seg in key_path.split('.') {
        let Some(obj) = current.as_object() else {
            return false;
        };
        let Some(next) = obj.get(seg) else {
            return false;
        };
        current = next;
    }

    match current {
        Value::String(s) => s == expected_value,
        Value::Number(n) => n.to_string() == expected_value,
        Value::Bool(b) => b.to_string() == expected_value,
        Value::Null => expected_value == "null",
        _ => false,
    }
}

fn extract_json_level(map: &serde_json::Map<String, Value>) -> LogLevel {
    for key in ["level", "lvl", "severity", "log_level"] {
        if let Some(val) = map.get(key) {
            let parsed = level_from_value(val);
            if parsed != LogLevel::Unknown {
                return parsed;
            }
        }
    }
    if let Some(Value::Object(log_obj)) = map.get("log")
        && let Some(val) = log_obj.get("level")
    {
        let parsed = level_from_value(val);
        if parsed != LogLevel::Unknown {
            return parsed;
        }
    }
    LogLevel::Unknown
}

fn level_from_value(val: &Value) -> LogLevel {
    match val {
        Value::String(s) => match s.trim().to_ascii_lowercase().as_str() {
            "error" | "err" | "fatal" | "panic" | "critical" | "crit" | "emerg" => LogLevel::Error,
            "warn" | "warning" => LogLevel::Warn,
            "info" | "notice" => LogLevel::Info,
            "debug" | "dbg" | "trace" => LogLevel::Debug,
            _ => LogLevel::Unknown,
        },
        Value::Number(n) => {
            if let Some(code) = n.as_i64() {
                if code >= 50 {
                    LogLevel::Error
                } else if code >= 40 {
                    LogLevel::Warn
                } else if code >= 30 {
                    LogLevel::Info
                } else {
                    LogLevel::Debug
                }
            } else {
                LogLevel::Unknown
            }
        }
        _ => LogLevel::Unknown,
    }
}

fn extract_json_summary(map: &serde_json::Map<String, Value>) -> Option<String> {
    let primary = ["msg", "message", "event", "title"]
        .iter()
        .find_map(|k| map.get(*k).and_then(Value::as_str))
        .map(str::trim)
        .filter(|s| !s.is_empty());

    let err_msg = ["error", "err"]
        .iter()
        .find_map(|k| map.get(*k).and_then(Value::as_str))
        .map(str::trim)
        .filter(|s| !s.is_empty());

    match (primary, err_msg) {
        (Some(p), Some(e)) if p != e => Some(format!("{p} — {e}")),
        (Some(p), _) => Some(p.to_string()),
        (None, Some(e)) => Some(e.to_string()),
        (None, None) => None,
    }
}

pub fn detect_text_level(line: &str) -> LogLevel {
    let prefix: String = line.chars().take(120).collect();
    let upper = prefix.to_ascii_uppercase();

    if has_level_token(
        &upper,
        &["ERROR", "FATAL", "PANIC", "LEVEL=ERROR", "LVL=ERROR"],
    ) {
        return LogLevel::Error;
    }
    if has_level_token(&upper, &["WARN", "WARNING", "LEVEL=WARN", "LVL=WARN"]) {
        return LogLevel::Warn;
    }
    if has_level_token(&upper, &["INFO", "LEVEL=INFO", "LVL=INFO"]) {
        return LogLevel::Info;
    }
    if has_level_token(&upper, &["DEBUG", "TRACE", "LEVEL=DEBUG", "LVL=DEBUG"]) {
        return LogLevel::Debug;
    }
    LogLevel::Unknown
}

fn has_level_token(upper: &str, tokens: &[&str]) -> bool {
    for tok in tokens {
        if let Some(idx) = upper.find(tok) {
            let before_ok = idx == 0 || !upper.as_bytes()[idx - 1].is_ascii_alphanumeric();
            let after_idx = idx + tok.len();
            let after_ok =
                after_idx >= upper.len() || !upper.as_bytes()[after_idx].is_ascii_alphanumeric();
            if before_ok && after_ok {
                return true;
            }
        }
    }
    false
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parses_json_level_summary_and_matches_nested_fields() {
        let line = r#"{"level":"error","msg":"payment failed","error":"timeout","http":{"request_id":"req-9981","status":502}}"#;
        let meta = parse_log_meta(line);
        assert!(meta.is_json);
        assert_eq!(meta.level, LogLevel::Error);
        assert_eq!(
            meta.json_summary.as_deref(),
            Some("payment failed — timeout")
        );

        assert!(json_field_matches(line, "http.request_id", "req-9981"));
        assert!(json_field_matches(line, "http.status", "502"));
        assert!(!json_field_matches(line, "http.request_id", "req-0000"));
        assert!(!json_field_matches(line, "missing", "x"));
    }

    #[test]
    fn detects_text_log_levels_accurately() {
        assert_eq!(
            parse_log_meta("2026-12-07 [ERROR] connection reset").level,
            LogLevel::Error
        );
        assert_eq!(
            parse_log_meta("level=warn msg=\"slow query\"").level,
            LogLevel::Warn
        );
        assert_eq!(
            parse_log_meta("INFO server listening on :8080").level,
            LogLevel::Info
        );
        assert_eq!(
            parse_log_meta("plain message without level").level,
            LogLevel::Unknown
        );
    }
}
