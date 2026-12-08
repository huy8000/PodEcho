use std::collections::HashMap;
use std::time::Duration;

use serde::{Deserialize, Serialize};

use crate::env::{KubectlOptions, resolve_environment};
use crate::kubectl::error::KubectlError;
use crate::kubectl::executor::{KubectlTarget, run_command};

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "PascalCase")]
pub enum InspectResourceKind {
    Deployment,
    StatefulSet,
    Job,
    ReplicaSet,
    Pod,
    Service,
    EndpointSlice,
    ConfigMap,
    Secret,
}

impl InspectResourceKind {
    pub fn parse(raw: &str) -> Result<Self, KubectlError> {
        match raw.trim().to_ascii_lowercase().as_str() {
            "deployment" | "deployments" | "deploy" => Ok(Self::Deployment),
            "statefulset" | "statefulsets" | "sts" => Ok(Self::StatefulSet),
            "job" | "jobs" => Ok(Self::Job),
            "replicaset" | "replicasets" | "rs" => Ok(Self::ReplicaSet),
            "pod" | "pods" | "po" => Ok(Self::Pod),
            "service" | "services" | "svc" => Ok(Self::Service),
            "endpointslice" | "endpointslices" => Ok(Self::EndpointSlice),
            "configmap" | "configmaps" | "cm" => Ok(Self::ConfigMap),
            "secret" | "secrets" => Ok(Self::Secret),
            other => Err(KubectlError::CommandFailed {
                exit_code: None,
                detail: format!("不支持查看该资源类型：{other}"),
            }),
        }
    }

    pub fn kubectl_resource(self) -> &'static str {
        match self {
            Self::Deployment => "deployment",
            Self::StatefulSet => "statefulset",
            Self::Job => "job",
            Self::ReplicaSet => "replicaset",
            Self::Pod => "pod",
            Self::Service => "service",
            Self::EndpointSlice => "endpointslice",
            Self::ConfigMap => "configmap",
            Self::Secret => "secret",
        }
    }

    pub fn display_name(self) -> &'static str {
        match self {
            Self::Deployment => "Deployment",
            Self::StatefulSet => "StatefulSet",
            Self::Job => "Job",
            Self::ReplicaSet => "ReplicaSet",
            Self::Pod => "Pod",
            Self::Service => "Service",
            Self::EndpointSlice => "EndpointSlice",
            Self::ConfigMap => "ConfigMap",
            Self::Secret => "Secret",
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ResourceYamlResult {
    pub kind: String,
    pub name: String,
    pub namespace: String,
    pub yaml: String,
    pub redacted: bool,
    pub secret_keys: Vec<String>,
    pub decoded_secrets: HashMap<String, String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ResourceDescribeResult {
    pub kind: String,
    pub name: String,
    pub namespace: String,
    pub output: String,
}

pub fn validate_resource_name(name: &str) -> Result<String, KubectlError> {
    let trimmed = name.trim();
    if trimmed.is_empty() || trimmed.starts_with('-') || trimmed.chars().any(char::is_whitespace) {
        return Err(KubectlError::CommandFailed {
            exit_code: None,
            detail: format!("无效的资源名称：{name}"),
        });
    }
    Ok(trimmed.to_string())
}

pub async fn get_resource_yaml(
    options: &KubectlOptions,
    context: &str,
    namespace: &str,
    kind: InspectResourceKind,
    name: &str,
    reveal_secrets: bool,
    hide_managed_fields: bool,
) -> Result<ResourceYamlResult, KubectlError> {
    let safe_name = validate_resource_name(name)?;
    let env = resolve_environment(options).await?;
    let target = KubectlTarget::namespaced(context, namespace);
    let kind_arg = kind.kubectl_resource();
    let hint = format!("{kind_arg}/{safe_name}");

    let raw = run_command(
        &env,
        Some(&target),
        &["get", kind_arg, &safe_name, "-o", "yaml"],
        Duration::from_secs(12),
        &hint,
        "get",
    )
    .await?;

    let cleaned = if hide_managed_fields {
        strip_managed_fields_yaml(&raw)
    } else {
        raw
    };

    let (yaml, redacted, secret_keys, decoded_secrets) = if kind == InspectResourceKind::Secret {
        if reveal_secrets {
            let decoded = decode_secret_yaml_data(&cleaned);
            let keys: Vec<String> = decoded.keys().cloned().collect();
            (cleaned, false, keys, decoded)
        } else {
            let (masked, keys) = redact_secret_yaml(&cleaned);
            (masked, true, keys, HashMap::new())
        }
    } else {
        (cleaned, false, Vec::new(), HashMap::new())
    };

    Ok(ResourceYamlResult {
        kind: kind.display_name().to_string(),
        name: safe_name,
        namespace: namespace.to_string(),
        yaml,
        redacted,
        secret_keys,
        decoded_secrets,
    })
}

pub async fn describe_resource(
    options: &KubectlOptions,
    context: &str,
    namespace: &str,
    kind: InspectResourceKind,
    name: &str,
) -> Result<ResourceDescribeResult, KubectlError> {
    let safe_name = validate_resource_name(name)?;
    let env = resolve_environment(options).await?;
    let target = KubectlTarget::namespaced(context, namespace);
    let kind_arg = kind.kubectl_resource();
    let hint = format!("{kind_arg}/{safe_name}");

    let output = run_command(
        &env,
        Some(&target),
        &["describe", kind_arg, &safe_name],
        Duration::from_secs(12),
        &hint,
        "get",
    )
    .await?;

    Ok(ResourceDescribeResult {
        kind: kind.display_name().to_string(),
        name: safe_name,
        namespace: namespace.to_string(),
        output,
    })
}

/// 移除 `metadata.managedFields:` 块，保留其余 YAML 结构。
pub fn strip_managed_fields_yaml(yaml: &str) -> String {
    let mut out = String::with_capacity(yaml.len());
    let mut in_metadata = false;
    let mut metadata_indent = 0usize;
    let mut skipping_indent: Option<usize> = None;

    for line in yaml.lines() {
        let trimmed = line.trim();
        let indent = line.len() - line.trim_start().len();

        if let Some(skip_indent) = skipping_indent {
            if trimmed.is_empty() || indent > skip_indent || (indent == skip_indent && trimmed.starts_with('-')) {
                continue;
            }
            skipping_indent = None;
        }

        if !trimmed.is_empty() && !trimmed.starts_with('#') {
            if indent == 0 {
                in_metadata = trimmed == "metadata:";
                metadata_indent = 0;
            } else if in_metadata && indent <= metadata_indent {
                in_metadata = false;
            }
        }

        if in_metadata && trimmed.starts_with("managedFields:") {
            skipping_indent = Some(indent);
            continue;
        }

        out.push_str(line);
        out.push('\n');
    }

    if !yaml.ends_with('\n') && out.ends_with('\n') {
        out.pop();
    }
    out
}

/// 对 Secret YAML 中的 `data:`、`stringData:` 与 `last-applied-configuration` 注解进行脱敏。
pub fn redact_secret_yaml(yaml: &str) -> (String, Vec<String>) {
    let mut out = String::with_capacity(yaml.len());
    let mut secret_keys = Vec::new();
    let mut active_section: Option<usize> = None;
    let mut skip_block_indent: Option<usize> = None;

    for line in yaml.lines() {
        let trimmed = line.trim();
        let indent = line.len() - line.trim_start().len();

        if let Some(block_indent) = skip_block_indent {
            if trimmed.is_empty() || indent > block_indent {
                continue;
            }
            skip_block_indent = None;
        }

        if !trimmed.is_empty() && !trimmed.starts_with('#') && indent == 0 {
            if trimmed == "data:" || trimmed == "stringData:" {
                active_section = Some(0);
                out.push_str(line);
                out.push('\n');
                continue;
            } else {
                active_section = None;
            }
        }

        // 脱敏 kubectl.kubernetes.io/last-applied-configuration 注解，防止泄漏 Secret 原文
        if let Some(colon_idx) = trimmed.find(':')
            && trimmed[..colon_idx].trim() == "kubectl.kubernetes.io/last-applied-configuration"
        {
            let key_part = &line[..line.len() - line.trim_start().len() + colon_idx + 1];
            let val_part = trimmed[colon_idx + 1..].trim();
            out.push_str(key_part);
            out.push_str(" \"<REDACTED>\"\n");
            if val_part.starts_with('|') || val_part.starts_with('>') {
                skip_block_indent = Some(indent);
            }
            continue;
        }

        if let Some(sec_indent) = active_section
            && indent > sec_indent
            && !trimmed.is_empty()
            && !trimmed.starts_with('#')
            && !trimmed.starts_with('-')
            && let Some(colon_idx) = trimmed.find(':')
        {
            let key = trimmed[..colon_idx].trim().to_string();
            if !secret_keys.contains(&key) {
                secret_keys.push(key);
            }
            let val_part = trimmed[colon_idx + 1..].trim();
            let prefix_len = line.len() - line.trim_start().len() + colon_idx + 1;
            out.push_str(&line[..prefix_len]);
            out.push_str(" \"<REDACTED>\"\n");
            if val_part.starts_with('|') || val_part.starts_with('>') {
                skip_block_indent = Some(indent);
            }
            continue;
        }

        out.push_str(line);
        out.push('\n');
    }

    if !yaml.ends_with('\n') && out.ends_with('\n') {
        out.pop();
    }
    (out, secret_keys)
}

/// 当显式查看 Secret 明文时，提取并解码顶层 `data:` 键的 Base64 值。
pub fn decode_secret_yaml_data(yaml: &str) -> HashMap<String, String> {
    let mut result = HashMap::new();
    let mut in_data = false;

    for line in yaml.lines() {
        let trimmed = line.trim();
        let indent = line.len() - line.trim_start().len();
        if trimmed.is_empty() || trimmed.starts_with('#') {
            continue;
        }
        if indent == 0 {
            in_data = trimmed == "data:";
            continue;
        }
        if in_data
            && indent > 0
            && !trimmed.starts_with('-')
            && let Some(colon_idx) = trimmed.find(':')
        {
            let key = trimmed[..colon_idx].trim().to_string();
            let raw_val = trimmed[colon_idx + 1..]
                .trim()
                .trim_matches('"')
                .trim_matches('\'');
            if let Ok(bytes) = decode_base64(raw_val) {
                let decoded = match String::from_utf8(bytes) {
                    Ok(text) => text,
                    Err(e) => format!("<binary {} bytes>", e.into_bytes().len()),
                };
                result.insert(key, decoded);
            }
        }
    }
    result
}

fn decode_base64(input: &str) -> Result<Vec<u8>, ()> {
    let clean: Vec<u8> = input.bytes().filter(|b| !b.is_ascii_whitespace()).collect();
    if !clean.len().is_multiple_of(4) {
        return Err(());
    }
    let mut out = Vec::with_capacity(clean.len() / 4 * 3);
    for chunk in clean.chunks_exact(4) {
        let v0 = b64_val(chunk[0])?;
        let v1 = b64_val(chunk[1])?;
        let pad2 = chunk[2] == b'=';
        let pad3 = chunk[3] == b'=';
        let v2 = if pad2 { 0 } else { b64_val(chunk[2])? };
        let v3 = if pad3 { 0 } else { b64_val(chunk[3])? };
        let triple = ((v0 as u32) << 18) | ((v1 as u32) << 12) | ((v2 as u32) << 6) | (v3 as u32);
        out.push(((triple >> 16) & 0xFF) as u8);
        if !pad2 {
            out.push(((triple >> 8) & 0xFF) as u8);
        }
        if !pad3 {
            out.push((triple & 0xFF) as u8);
        }
    }
    Ok(out)
}

fn b64_val(b: u8) -> Result<u8, ()> {
    match b {
        b'A'..=b'Z' => Ok(b - b'A'),
        b'a'..=b'z' => Ok(b - b'a' + 26),
        b'0'..=b'9' => Ok(b - b'0' + 52),
        b'+' => Ok(62),
        b'/' => Ok(63),
        _ => Err(()),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn validates_resource_kind_and_rejects_unsafe_names() {
        assert_eq!(
            InspectResourceKind::parse("endpointslice").unwrap(),
            InspectResourceKind::EndpointSlice
        );
        assert_eq!(
            InspectResourceKind::parse("Secret").unwrap(),
            InspectResourceKind::Secret
        );
        assert!(InspectResourceKind::parse("CustomUnknown").is_err());
        assert!(validate_resource_name("my-pod-1").is_ok());
        assert!(validate_resource_name("").is_err());
        assert!(validate_resource_name("--all").is_err());
        assert!(validate_resource_name("pod a").is_err());
    }

    #[test]
    fn strips_managed_fields_without_touching_sibling_fields() {
        let yaml = "\
apiVersion: v1
kind: Pod
metadata:
  name: web-0
  namespace: default
  managedFields:
  - manager: kubelet
    operation: Update
    fieldsV1:
      f:status: {}
  labels:
    app: web
spec:
  containers: []
";
        let stripped = strip_managed_fields_yaml(yaml);
        assert!(!stripped.contains("managedFields"));
        assert!(!stripped.contains("kubelet"));
        assert!(stripped.contains("name: web-0"));
        assert!(stripped.contains("app: web"));
        assert!(stripped.contains("containers: []"));
    }

    #[test]
    fn redacts_secret_data_multiline_string_data_and_last_applied_annotation() {
        let yaml = "\
apiVersion: v1
kind: Secret
metadata:
  name: db-creds
  annotations:
    kubectl.kubernetes.io/last-applied-configuration: |
      {\"data\":{\"password\":\"c3VwZXJzZWNyZXQ=\"}}
    other: keep-me
data:
  password: c3VwZXJzZWNyZXQ=
  token: dG9rZW4xMjM=
stringData:
  tls.key: |
    -----BEGIN KEY-----
    SECRET_BODY
    -----END KEY-----
type: Opaque
";
        let (redacted, keys) = redact_secret_yaml(yaml);
        assert!(!redacted.contains("c3VwZXJzZWNyZXQ="));
        assert!(!redacted.contains("dG9rZW4xMjM="));
        assert!(!redacted.contains("SECRET_BODY"));
        assert!(redacted.contains("other: keep-me"));
        assert!(redacted.contains("type: Opaque"));
        assert!(redacted.contains("\"<REDACTED>\""));
        assert_eq!(keys, vec!["password", "token", "tls.key"]);

        let decoded = decode_secret_yaml_data(yaml);
        assert_eq!(decoded.get("password").map(String::as_str), Some("supersecret"));
        assert_eq!(decoded.get("token").map(String::as_str), Some("token123"));
    }
}
