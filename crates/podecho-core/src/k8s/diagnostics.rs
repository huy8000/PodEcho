use std::fs::File;
use std::io::Write;
use std::path::Path;

use chrono::Utc;
use k8s_openapi::api::core::v1::{Event, Pod};
use kube::api::{Api, ListParams, LogParams};
use kube::core::{ApiResource, DynamicObject};
use serde::{Deserialize, Serialize};
use serde_json::Value;
use zip::ZipWriter;
use zip::write::SimpleFileOptions;

use crate::env::KubectlOptions;
use crate::k8s::client::{build_kube_client_from_options, map_kube_error, request_with_timeout};
use crate::k8s::inspect::{
    InspectResourceKind, LAST_APPLIED_ANNOTATION, describe_resource_with_client,
    get_resource_yaml_with_client, validate_resource_name,
};
use crate::k8s::metrics::{
    MetricsAvailability, fetch_pod_metrics, format_cpu_millicores, format_memory_bytes,
};
use crate::k8s::session::ClusterSession;
use crate::kubectl::error::KubectlError;

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DiagnosticBundleRequest {
    pub context: String,
    pub namespace: String,
    pub target_kind: String,
    pub target_name: String,
    #[serde(default)]
    pub pod_names: Vec<String>,
    #[serde(default = "default_true")]
    pub include_previous_logs: bool,
    #[serde(default = "default_tail_lines")]
    pub log_tail_lines: u32,
    #[serde(default = "default_true")]
    pub include_describe: bool,
    #[serde(default = "default_true")]
    pub include_events: bool,
    #[serde(default = "default_true")]
    pub include_metrics: bool,
}

fn default_true() -> bool {
    true
}

fn default_tail_lines() -> u32 {
    500
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DiagnosticBundleResult {
    pub saved_path: String,
    pub file_count: usize,
    pub total_bytes: u64,
    pub redacted_count: usize,
    pub warnings: Vec<String>,
}

/// 对文本中的敏感凭据执行多层级脱敏：
/// 1. PEM 私钥块
/// 2. Authorization / Bearer Token 与 JWT
/// 3. URL 内嵌 user:password@ 凭据
/// 4. 常见密码/密钥/Token 键值对
pub fn redact_sensitive_text(input: &str) -> (String, usize) {
    let mut count = 0usize;
    let mut lines_out = Vec::new();
    let mut in_pem_key = false;
    let mut pending_sensitive_env = false;
    let mut sensitive_block_indent = None;

    for raw_line in input.lines() {
        let trimmed = raw_line.trim();
        let indent = raw_line.len() - raw_line.trim_start().len();
        if let Some(block_indent) = sensitive_block_indent {
            if trimmed.is_empty() || indent > block_indent {
                continue;
            }
            sensitive_block_indent = None;
        }
        if trimmed.contains("-----BEGIN") && trimmed.contains("PRIVATE KEY-----") {
            in_pem_key = true;
            pending_sensitive_env = false;
            count += 1;
            lines_out.push("[REDACTED_PRIVATE_KEY]".to_string());
            continue;
        }
        if in_pem_key {
            if trimmed.contains("-----END") && trimmed.contains("PRIVATE KEY-----") {
                in_pem_key = false;
            }
            continue;
        }

        if let Some(env_name) = extract_k8s_env_name(trimmed) {
            pending_sensitive_env = is_sensitive_env_name(env_name);
            lines_out.push(raw_line.to_string());
            continue;
        }

        if pending_sensitive_env && !trimmed.is_empty() {
            pending_sensitive_env = false;
            if let Some(redacted_line) = redact_k8s_env_value_line(raw_line) {
                if trimmed
                    .strip_prefix("value:")
                    .is_some_and(|value| value.trim_start().starts_with(['|', '>']))
                {
                    sensitive_block_indent = Some(indent);
                }
                count += 1;
                lines_out.push(redacted_line);
                continue;
            }
        }

        let mut line = raw_line.to_string();
        let (next, c1) = redact_bearer_and_jwt(&line);
        line = next;
        count += c1;

        let (next, c2) = redact_url_credentials(&line);
        line = next;
        count += c2;

        let (next, c3) = redact_sensitive_kv(&line);
        line = next;
        count += c3;

        lines_out.push(line);
    }

    (lines_out.join("\n"), count)
}

fn extract_k8s_env_name(trimmed: &str) -> Option<&str> {
    let rest = trimmed
        .strip_prefix("- name:")
        .or_else(|| trimmed.strip_prefix("name:"))
        .or_else(|| trimmed.strip_prefix("\"name\":"))?;
    let val = rest
        .trim()
        .trim_end_matches(',')
        .trim_matches('"')
        .trim_matches('\'');
    (!val.is_empty()).then_some(val)
}

fn is_sensitive_env_name(name: &str) -> bool {
    let upper = name.to_ascii_uppercase();
    [
        "PASSWORD",
        "PASSWD",
        "SECRET",
        "TOKEN",
        "API_KEY",
        "ACCESS_KEY",
        "PRIVATE_KEY",
        "CREDENTIAL",
    ]
    .iter()
    .any(|kw| upper.contains(kw))
}

fn redact_k8s_env_value_line(raw_line: &str) -> Option<String> {
    let trimmed = raw_line.trim();
    if trimmed.starts_with("valueFrom:") || trimmed.starts_with("\"valueFrom\":") {
        return None;
    }
    if let Some(idx) = raw_line.find("value:") {
        let prefix = &raw_line[..idx + 6];
        let val = raw_line[idx + 6..].trim();
        if val.is_empty() || val == "<REDACTED>" {
            return None;
        }
        return Some(format!("{prefix} <REDACTED>"));
    }
    if let Some(idx) = raw_line.find("\"value\":") {
        let prefix = &raw_line[..idx + 8];
        let rest = raw_line[idx + 8..].trim();
        let trailing = if rest.ends_with(',') { "," } else { "" };
        return Some(format!("{prefix} \"<REDACTED>\"{trailing}"));
    }
    None
}

fn redact_resource_yaml(yaml: &str) -> Result<(String, usize), serde_yaml_ng::Error> {
    let mut resource: Value = serde_yaml_ng::from_str(yaml)?;
    if let Some(annotations) = resource
        .pointer_mut("/metadata/annotations")
        .and_then(|value| value.as_object_mut())
    {
        annotations.remove(LAST_APPLIED_ANNOTATION);
    }
    let structured_count = redact_resource_env(&mut resource);
    let (clean, count) = redact_sensitive_text(&serde_yaml_ng::to_string(&resource)?);
    Ok((clean, structured_count + count))
}

fn redact_resource_env(resource: &mut Value) -> usize {
    match resource {
        Value::Object(fields) => {
            let mut count = 0;
            if let Some(Value::Array(env)) = fields.get_mut("env") {
                for entry in env {
                    if entry
                        .get("name")
                        .and_then(Value::as_str)
                        .is_some_and(is_sensitive_env_name)
                        && let Some(value) = entry.get_mut("value")
                    {
                        *value = Value::String("<REDACTED>".into());
                        count += 1;
                    }
                }
            }
            count + fields.values_mut().map(redact_resource_env).sum::<usize>()
        }
        Value::Array(items) => items.iter_mut().map(redact_resource_env).sum(),
        _ => 0,
    }
}

fn redact_bearer_and_jwt(line: &str) -> (String, usize) {
    let mut out = line.to_string();
    let mut count = 0usize;
    let lower = out.to_ascii_lowercase();
    if let Some(pos) = lower.find("bearer ") {
        let prefix = &out[..pos + 7];
        let rest = &out[pos + 7..];
        let token_end = rest
            .find(|c: char| c.is_whitespace() || matches!(c, '"' | '\'' | ',' | ';'))
            .unwrap_or(rest.len());
        if token_end > 0 {
            out = format!("{prefix}<REDACTED_TOKEN>{}", &rest[token_end..]);
            count += 1;
        }
    }
    // 裸 JWT (eyJ...eyJ...sig)
    let tokens: Vec<String> = out
        .split_whitespace()
        .filter(|w| {
            let clean = w.trim_matches(|c: char| {
                !c.is_ascii_alphanumeric() && c != '.' && c != '-' && c != '_'
            });
            clean.starts_with("eyJ") && clean.matches('.').count() == 2 && clean.len() > 30
        })
        .map(ToString::to_string)
        .collect();
    for jwt in tokens {
        let clean = jwt
            .trim_matches(|c: char| !c.is_ascii_alphanumeric() && c != '.' && c != '-' && c != '_');
        if out.contains(clean) {
            out = out.replace(clean, "<REDACTED_JWT>");
            count += 1;
        }
    }
    (out, count)
}

fn redact_url_credentials(line: &str) -> (String, usize) {
    let mut out = line.to_string();
    let mut count = 0usize;
    let mut search_from = 0usize;
    while let Some(rel) = out[search_from..].find("://") {
        let scheme_end = search_from + rel + 3;
        let rest = &out[scheme_end..];
        let authority_end = rest
            .find(|c: char| c.is_whitespace() || matches!(c, '/' | '"' | '\'' | ','))
            .unwrap_or(rest.len());
        let authority = &rest[..authority_end];
        if let Some(at_pos) = authority.find('@')
            && authority[..at_pos].contains(':')
        {
            let redacted = format!(
                "{}<REDACTED>@{}",
                &out[..scheme_end],
                &out[scheme_end + at_pos + 1..]
            );
            out = redacted;
            count += 1;
            search_from = scheme_end + "<REDACTED>@".len();
            continue;
        }
        search_from = scheme_end;
    }
    (out, count)
}

fn redact_sensitive_kv(line: &str) -> (String, usize) {
    const SENSITIVE_KEYS: &[&str] = &[
        "password",
        "passwd",
        "pwd",
        "secret",
        "api_key",
        "apikey",
        "access_key",
        "secret_key",
        "private_key",
        "client_secret",
        "token",
        "auth_token",
    ];
    let lower = line.to_ascii_lowercase();
    let bytes = lower.as_bytes();
    for key in SENSITIVE_KEYS {
        for sep in ["=", ":", "\":"] {
            let pattern = format!("{key}{sep}");
            let mut search_pos = 0usize;
            while let Some(rel) = lower[search_pos..].find(&pattern) {
                let pos = search_pos + rel;
                search_pos = pos + pattern.len();
                // 要求敏感键前为非字母数字边界（允许 DB_PASSWORD 等下划线前缀，避免误伤 automountServiceAccountToken）
                if pos > 0 && bytes[pos - 1].is_ascii_alphanumeric() {
                    continue;
                }
                let val_start = pos + pattern.len();
                let val_part = line[val_start..].trim();
                let unquoted = val_part
                    .trim_end_matches([',', '}', ']'])
                    .trim()
                    .trim_matches('"')
                    .trim_matches('\'');
                if unquoted.is_empty()
                    || matches!(unquoted, "true" | "false" | "null" | "{" | "[")
                    || unquoted.starts_with("<REDACTED")
                {
                    continue;
                }
                let prefix = &line[..val_start];
                if sep == "\":" || val_part.starts_with('"') {
                    let trailing = if val_part.ends_with(',') { "," } else { "" };
                    return (format!("{prefix} \"<REDACTED>\"{trailing}"), 1);
                }
                return (format!("{prefix} <REDACTED>"), 1);
            }
        }
    }
    (line.to_string(), 0)
}

pub async fn build_diagnostic_bundle_zip(
    output_path: &Path,
    options: &KubectlOptions,
    session: Option<&ClusterSession>,
    request: &DiagnosticBundleRequest,
) -> Result<DiagnosticBundleResult, KubectlError> {
    let mut entries: Vec<(String, String)> = Vec::new();
    let mut warnings = Vec::new();
    let mut total_redacted = 0usize;

    let safe_target_name = validate_resource_name(&request.target_name)?;
    let client = match session {
        Some(sess)
            if sess.context == request.context
                && options.kubeconfig_path.as_deref() == Some(sess.kubeconfig_path.as_path()) =>
        {
            sess.client.clone()
        }
        _ => build_kube_client_from_options(options, &request.context).await?,
    };
    let mut summary_lines = vec![
        "# PodEcho 脱敏诊断包摘要".to_string(),
        String::new(),
        format!("- 生成时间（UTC）：{}", Utc::now().to_rfc3339()),
        format!("- 目标上下文：{}", request.context),
        format!("- 命名空间：{}", request.namespace),
        format!("- 目标资源：{}/{}", request.target_kind, safe_target_name),
        format!("- 目标 Pod 数：{}", request.pod_names.len()),
        String::new(),
    ];

    // 1. 目标资源 YAML & Describe
    if let Ok(kind) = InspectResourceKind::parse(&request.target_kind) {
        match get_resource_yaml_with_client(
            &client,
            &request.namespace,
            kind,
            &safe_target_name,
            false,
            true,
        )
        .await
        {
            Ok(res) => match redact_resource_yaml(&res.yaml) {
                Ok((clean, count)) => {
                    total_redacted += count + res.secret_keys.len();
                    entries.push((
                        format!("yaml/{}-{}.yaml", kind.kubectl_resource(), safe_target_name),
                        clean,
                    ));
                }
                Err(_) => warnings.push(format!("无法安全脱敏 {safe_target_name} YAML")),
            },
            Err(e) => warnings.push(format!("获取 {safe_target_name} YAML 失败：{e}")),
        }

        if request.include_describe {
            let mut structured_count = 0;
            match describe_resource_with_client(
                &client,
                &request.namespace,
                kind,
                &safe_target_name,
                |resource| structured_count = redact_resource_env(resource),
            )
            .await
            {
                Ok(desc) => {
                    let (clean, c) = redact_sensitive_text(&desc.output);
                    total_redacted += c + structured_count;
                    entries.push((
                        format!(
                            "describe/{}-{}.txt",
                            kind.kubectl_resource(),
                            safe_target_name
                        ),
                        clean,
                    ));
                }
                Err(e) => warnings.push(format!("获取 {safe_target_name} Describe 失败：{e}")),
            }
        }
    }

    // 2. Pod YAML / Describe / Logs
    let pods_api: Api<Pod> = Api::namespaced(client.clone(), &request.namespace);
    let tail_lines = request.log_tail_lines.clamp(50, 5000) as i64;

    for pod_name in request.pod_names.iter().take(12) {
        let Ok(safe_pod) = validate_resource_name(pod_name) else {
            continue;
        };

        if let Ok(yaml_res) = get_resource_yaml_with_client(
            &client,
            &request.namespace,
            InspectResourceKind::Pod,
            &safe_pod,
            false,
            true,
        )
        .await
        {
            match redact_resource_yaml(&yaml_res.yaml) {
                Ok((clean, count)) => {
                    total_redacted += count;
                    entries.push((format!("yaml/pod-{safe_pod}.yaml"), clean));
                }
                Err(_) => warnings.push(format!("无法安全脱敏 Pod {safe_pod} YAML")),
            }
        }

        let mut structured_count = 0;
        if request.include_describe
            && let Ok(desc) = describe_resource_with_client(
                &client,
                &request.namespace,
                InspectResourceKind::Pod,
                &safe_pod,
                |resource| structured_count = redact_resource_env(resource),
            )
            .await
        {
            let (clean, c) = redact_sensitive_text(&desc.output);
            total_redacted += c + structured_count;
            entries.push((format!("describe/pod-{safe_pod}.txt"), clean));
        }

        let containers = match request_with_timeout(pods_api.get(&safe_pod)).await {
            Ok(pod_obj) => pod_obj
                .spec
                .map(|s| s.containers.into_iter().map(|c| c.name).collect::<Vec<_>>())
                .unwrap_or_default(),
            Err(_) => Vec::new(),
        };

        match collect_pod_logs_text(&pods_api, &safe_pod, &containers, tail_lines, false).await {
            Ok(logs) => {
                let (clean, c) = redact_sensitive_text(&logs);
                total_redacted += c;
                entries.push((format!("logs/{safe_pod}.log"), clean));
            }
            Err(e) => warnings.push(format!("采集 Pod {safe_pod} 日志失败：{e}")),
        }

        if request.include_previous_logs
            && let Ok(prev_logs) =
                collect_pod_logs_text(&pods_api, &safe_pod, &containers, tail_lines, true).await
            && !prev_logs.trim().is_empty()
        {
            let (clean, c) = redact_sensitive_text(&prev_logs);
            total_redacted += c;
            entries.push((format!("logs/{safe_pod}-previous.log"), clean));
        }
    }

    // 3. 命名空间 Events
    if request.include_events {
        let ev_ar = ApiResource::erase::<Event>(&());
        let ev_api: Api<DynamicObject> =
            Api::namespaced_with(client.clone(), &request.namespace, &ev_ar);
        match request_with_timeout(ev_api.list(&ListParams::default())).await {
            Ok(list) => match serde_json::to_string_pretty(&list) {
                Ok(raw_events) => {
                    let (clean, c) = redact_sensitive_text(&raw_events);
                    total_redacted += c;
                    entries.push(("events.json".to_string(), clean));
                }
                Err(e) => warnings.push(format!("序列化命名空间 Events 失败：{e}")),
            },
            Err(e) => warnings.push(format!(
                "采集命名空间 Events 失败：{}",
                map_kube_error(&e, "events", "list")
            )),
        }
    }

    // 4. Metrics 快照
    if request.include_metrics {
        let m = fetch_pod_metrics(&client, Some(&request.namespace)).await;
        summary_lines.push("## 实时资源指标（Metrics API）".to_string());
        match m.availability {
            MetricsAvailability::Available => {
                for item in m.items.iter().filter(|p| {
                    request.pod_names.is_empty() || request.pod_names.contains(&p.pod_name)
                }) {
                    summary_lines.push(format!(
                        "- `{}`：CPU {}，内存 {}",
                        item.pod_name,
                        format_cpu_millicores(item.cpu_millicores),
                        format_memory_bytes(item.memory_bytes)
                    ));
                }
            }
            _ => {
                summary_lines.push(format!(
                    "- 状态：{:?}（{}）",
                    m.availability,
                    m.message.unwrap_or_default()
                ));
            }
        }
        summary_lines.push(String::new());
    }

    summary_lines.push("## 脱敏与采集统计".to_string());
    summary_lines.push(format!("- 已自动脱敏敏感条目数：{total_redacted}"));
    if !warnings.is_empty() {
        summary_lines.push(String::new());
        summary_lines.push("## 采集告警".to_string());
        for w in &warnings {
            summary_lines.push(format!("- {w}"));
        }
    }

    entries.insert(0, ("summary.md".to_string(), summary_lines.join("\n")));

    let file = File::create(output_path).map_err(|e| KubectlError::CommandFailed {
        exit_code: None,
        detail: format!("创建诊断包文件失败（{}）：{e}", output_path.display()),
    })?;
    let mut zip = ZipWriter::new(file);
    let zip_opts =
        SimpleFileOptions::default().compression_method(zip::CompressionMethod::Deflated);

    let file_count = entries.len();
    for (name, content) in entries {
        zip.start_file(&name, zip_opts)
            .map_err(|e| KubectlError::CommandFailed {
                exit_code: None,
                detail: format!("写入 ZIP 条目 {name} 失败：{e}"),
            })?;
        zip.write_all(content.as_bytes())
            .map_err(|e| KubectlError::CommandFailed {
                exit_code: None,
                detail: format!("写入 ZIP 数据失败：{e}"),
            })?;
    }
    zip.finish().map_err(|e| KubectlError::CommandFailed {
        exit_code: None,
        detail: format!("完成诊断包归档失败：{e}"),
    })?;

    let total_bytes = std::fs::metadata(output_path).map(|m| m.len()).unwrap_or(0);

    Ok(DiagnosticBundleResult {
        saved_path: output_path.display().to_string(),
        file_count,
        total_bytes,
        redacted_count: total_redacted,
        warnings,
    })
}

async fn collect_pod_logs_text(
    pods_api: &Api<Pod>,
    pod_name: &str,
    containers: &[String],
    tail_lines: i64,
    previous: bool,
) -> Result<String, KubectlError> {
    if containers.is_empty() {
        let lp = LogParams {
            tail_lines: Some(tail_lines),
            previous,
            timestamps: true,
            ..Default::default()
        };
        return request_with_timeout(pods_api.logs(pod_name, &lp))
            .await
            .map_err(|e| map_kube_error(&e, pod_name, "logs"));
    }

    let mut out = String::new();
    let multi = containers.len() > 1;
    let mut last_err: Option<KubectlError> = None;
    let mut any_ok = false;

    for container in containers {
        let lp = LogParams {
            container: Some(container.clone()),
            tail_lines: Some(tail_lines),
            previous,
            timestamps: true,
            ..Default::default()
        };
        match request_with_timeout(pods_api.logs(pod_name, &lp)).await {
            Ok(text) => {
                any_ok = true;
                if multi {
                    out.push_str(&format!("=== container: {container} ===\n"));
                }
                out.push_str(&text);
                if !out.ends_with('\n') {
                    out.push('\n');
                }
            }
            Err(e) => {
                last_err = Some(map_kube_error(&e, pod_name, "logs"));
            }
        }
    }

    if any_ok {
        Ok(out)
    } else if let Some(err) = last_err {
        Err(err)
    } else {
        Ok(out)
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::io::Read;

    #[test]
    fn redacts_tokens_pem_keys_urls_and_passwords() {
        let sample = "\
Authorization: Bearer eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJzdWIiOiIxMjM0NTY3ODkwIn0.signature123
postgres://admin:superSecretPass@db.internal:5432/orders
DB_PASSWORD=my-db-secret-value
automountServiceAccountToken: true
env:
  - name: REDIS_PASSWORD
    value: redis-secret-pw
-----BEGIN RSA PRIVATE KEY-----
MIIEowIBAAKCAQEA1234567890
-----END RSA PRIVATE KEY-----
normal log line ok";

        let (redacted, count) = redact_sensitive_text(sample);
        assert!(count >= 5);
        assert!(!redacted.contains("superSecretPass"));
        assert!(!redacted.contains("my-db-secret-value"));
        assert!(!redacted.contains("redis-secret-pw"));
        assert!(!redacted.contains("MIIEowIBAAKCAQEA1234567890"));
        assert!(!redacted.contains("signature123"));
        assert!(redacted.contains("automountServiceAccountToken: true"));
        assert!(redacted.contains("normal log line ok"));

        let json_sample = "{\n  \"password\": \"json-secret\",\n  \"ok\": true\n}";
        let (json_redacted, jcount) = redact_sensitive_text(json_sample);
        assert_eq!(jcount, 1);
        assert!(!json_redacted.contains("json-secret"));
        let parsed: serde_json::Value = serde_json::from_str(&json_redacted).unwrap();
        assert_eq!(parsed["ok"], true);
    }

    #[test]
    fn writes_valid_zip_with_redacted_content() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("diag.zip");
        let file = File::create(&path).unwrap();
        let mut zip = ZipWriter::new(file);
        let opts = SimpleFileOptions::default();
        zip.start_file("summary.md", opts).unwrap();
        let (clean, _) = redact_sensitive_text("token=topsecret123");
        zip.write_all(clean.as_bytes()).unwrap();
        zip.finish().unwrap();

        let f = File::open(&path).unwrap();
        let mut archive = zip::ZipArchive::new(f).unwrap();
        let mut s = String::new();
        archive
            .by_name("summary.md")
            .unwrap()
            .read_to_string(&mut s)
            .unwrap();
        assert!(!s.contains("topsecret123"));
        assert!(s.contains("<REDACTED>"));
    }
}
