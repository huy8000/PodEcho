use serde::{Deserialize, Serialize};
use thiserror::Error;

#[derive(Debug, Clone, PartialEq, Eq, Error, Serialize, Deserialize)]
#[serde(tag = "kind", rename_all = "snake_case")]
pub enum KubectlError {
    #[error("未检测到可用的 kubectl 可执行文件")]
    KubectlNotFound { searched_paths: Vec<String> },

    #[error("找不到 kubeconfig 登录凭据插件：{plugin}")]
    CredentialPluginMissing { plugin: String, detail: String },

    #[error("TLS 证书校验失败，请检查集群 CA 证书或证书有效期")]
    TlsError { detail: String },

    #[error("当前集群处于只读模式，已拦截操作：{action}")]
    ReadOnlyBlocked { action: String },

    #[error("无法连接到远程集群（网络不可达、VPN 未连接或超时）")]
    NetworkUnreachable { detail: String },

    #[error("集群认证失败，请检查本机凭据或重新登录")]
    AuthFailed { detail: String },

    #[error("权限不足（403 Forbidden）：无权执行 {verb} {resource}")]
    PermissionDenied {
        resource: String,
        verb: String,
        detail: String,
    },

    #[error("目标不存在（404 NotFound）：{resource}")]
    NotFound { resource: String, detail: String },

    #[error("无法获取上一次运行日志：{reason}")]
    PreviousLogUnavailable { reason: String },

    #[error("Kubernetes 操作失败：{detail}")]
    CommandFailed {
        exit_code: Option<i32>,
        detail: String,
    },
}

/// 根据退出码和 stderr 内容做精准错误分级。
pub fn classify_stderr(
    exit_code: Option<i32>,
    stderr: &str,
    resource_hint: &str,
    verb_hint: &str,
) -> KubectlError {
    let trimmed = stderr.trim();
    let lower = trimmed.to_ascii_lowercase();

    // 1. 凭据插件缺失
    if lower.contains("exec: executable") && lower.contains("not found")
        || (lower.contains("no such file or directory") && lower.contains("exec"))
        || lower.contains("getting credentials: exec")
            && (lower.contains("not found") || lower.contains("no such file"))
    {
        let plugin = extract_plugin_name(trimmed).unwrap_or_else(|| "exec 凭据插件".to_string());
        return KubectlError::CredentialPluginMissing {
            plugin,
            detail: trimmed.to_string(),
        };
    }

    // 2. 上次运行日志不可得
    if lower.contains("previous terminated container") && lower.contains("not found")
        || lower.contains("no previous terminated container")
    {
        return KubectlError::PreviousLogUnavailable {
            reason: "该容器尚未发生过重启或旧容器日志已被节点清理".to_string(),
        };
    }

    // 3. 权限不足 (403)
    if lower.contains("forbidden")
        || lower.contains("cannot ") && lower.contains("in the namespace")
    {
        return KubectlError::PermissionDenied {
            resource: resource_hint.to_string(),
            verb: verb_hint.to_string(),
            detail: trimmed.to_string(),
        };
    }

    // 4. 认证失败 (401 / exec plugin auth failed)
    if lower.contains("unauthorized")
        || lower.contains("error: you must be logged in to the server")
        || lower.contains("provide credentials")
        || lower.contains("token has expired")
        || lower.contains("invalid bearer token")
        || lower.contains("exec: ") && lower.contains("failed with exit code")
    {
        return KubectlError::AuthFailed {
            detail: trimmed.to_string(),
        };
    }

    // 5. 目标不存在 (404)
    if lower.contains("notfound")
        || lower.contains("not found")
        || lower.contains("context \"") && lower.contains("does not exist")
    {
        return KubectlError::NotFound {
            resource: resource_hint.to_string(),
            detail: trimmed.to_string(),
        };
    }

    // 5. TLS 证书错误（必须在通用网络错误之前检测）
    if lower.contains("x509:")
        || lower.contains("certificate signed by unknown authority")
        || lower.contains("certificate has expired")
        || lower.contains("bad certificate")
        || lower.contains("tls: ")
        || lower.contains("remote error: tls:")
    {
        return KubectlError::TlsError {
            detail: trimmed.to_string(),
        };
    }

    // 6. 网络不可达 / 超时 / DNS
    if lower.contains("unable to connect to the server")
        || lower.contains("connection refused")
        || lower.contains("i/o timeout")
        || lower.contains("context deadline exceeded")
        || lower.contains("no such host")
        || lower.contains("dial tcp")
        || lower.contains("tls handshake timeout")
        || lower.contains("eof")
        || lower.contains("network is unreachable")
    {
        return KubectlError::NetworkUnreachable {
            detail: trimmed.to_string(),
        };
    }

    KubectlError::CommandFailed {
        exit_code,
        detail: if trimmed.is_empty() {
            "未知错误".to_string()
        } else {
            trimmed.to_string()
        },
    }
}

fn extract_plugin_name(stderr: &str) -> Option<String> {
    if let Some(idx) = stderr.find("executable ") {
        let rest = &stderr[idx + "executable ".len()..];
        let name = rest.split_whitespace().next()?;
        return Some(
            name.trim_matches(|c| c == '"' || c == '\'' || c == ':')
                .to_string(),
        );
    }
    None
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn classifies_all_eight_error_kinds() {
        assert!(matches!(
            classify_stderr(
                Some(1),
                "Unable to connect to the server: dial tcp 10.0.0.1:6443: i/o timeout",
                "pods",
                "list"
            ),
            KubectlError::NetworkUnreachable { .. }
        ));

        assert!(matches!(
            classify_stderr(
                Some(1),
                "error: You must be logged in to the server (Unauthorized)",
                "pods",
                "list"
            ),
            KubectlError::AuthFailed { .. }
        ));

        assert!(matches!(
            classify_stderr(
                Some(1),
                "Error from server (Forbidden): pods is forbidden: User \"dev\" cannot list resource \"pods\"",
                "pods",
                "list"
            ),
            KubectlError::PermissionDenied { .. }
        ));

        assert!(matches!(
            classify_stderr(
                Some(1),
                "Error from server (NotFound): pods \"web-123\" not found",
                "pod/web-123",
                "get"
            ),
            KubectlError::NotFound { .. }
        ));

        assert!(matches!(
            classify_stderr(
                Some(1),
                "Unable to connect to the server: getting credentials: exec: executable gke-gcloud-auth-plugin not found",
                "pods",
                "list"
            ),
            KubectlError::CredentialPluginMissing { ref plugin, .. } if plugin == "gke-gcloud-auth-plugin"
        ));

        assert!(matches!(
            classify_stderr(
                Some(1),
                "Error from server (BadRequest): previous terminated container \"app\" in pod \"web-0\" not found",
                "pod/web-0",
                "logs"
            ),
            KubectlError::PreviousLogUnavailable { .. }
        ));

        assert!(matches!(
            classify_stderr(
                Some(1),
                "Unable to connect to the server: tls: failed to verify certificate: x509: certificate signed by unknown authority",
                "pods",
                "list"
            ),
            KubectlError::TlsError { .. }
        ));

        let ro = KubectlError::ReadOnlyBlocked {
            action: "重启 Deployment".into(),
        };
        assert!(ro.to_string().contains("只读模式"));

        assert!(matches!(
            classify_stderr(Some(2), "some unexpected kubectl error", "pods", "get"),
            KubectlError::CommandFailed {
                exit_code: Some(2),
                ..
            }
        ));
    }
}
