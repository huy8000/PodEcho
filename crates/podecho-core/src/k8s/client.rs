use std::path::Path;
use std::time::Duration;

use kube::Client;
use kube::config::{Config, KubeConfigOptions, Kubeconfig};

use crate::kubectl::error::KubectlError;

/// 从托管 kubeconfig 文件与指定 context 构建 `kube::Client`。
pub async fn build_kube_client(
    kubeconfig_path: &Path,
    context: &str,
) -> Result<Client, KubectlError> {
    let kubeconfig = Kubeconfig::read_from(kubeconfig_path).map_err(|e| KubectlError::CommandFailed {
        exit_code: None,
        detail: format!("读取 kubeconfig 失败（{}）：{e}", kubeconfig_path.display()),
    })?;

    let options = KubeConfigOptions {
        context: (!context.trim().is_empty()).then(|| context.trim().to_string()),
        ..Default::default()
    };

    let mut config = Config::from_custom_kubeconfig(kubeconfig, &options)
        .await
        .map_err(|e| map_kubeconfig_error(&e.to_string(), context))?;

    if config.connect_timeout.is_none() {
        config.connect_timeout = Some(Duration::from_secs(10));
    }
    // Watch 长连接依赖 API Server 的 timeoutSeconds 与 Bookmark 机制，必须保持 read_timeout 为 None
    config.read_timeout = None;

    Client::try_from(config).map_err(|e| map_kube_error(&e, "cluster", "connect"))
}

fn map_kubeconfig_error(detail: &str, context: &str) -> KubectlError {
    let lower = detail.to_ascii_lowercase();
    if lower.contains("exec") && (lower.contains("not found") || lower.contains("no such file")) {
        return KubectlError::CredentialPluginMissing {
            plugin: "exec 凭据插件".to_string(),
            detail: detail.to_string(),
        };
    }
    if lower.contains("certificate") || lower.contains("x509") || lower.contains("tls") {
        return KubectlError::TlsError {
            detail: detail.to_string(),
        };
    }
    if lower.contains("unauthorized") || lower.contains("auth") {
        return KubectlError::AuthFailed {
            detail: detail.to_string(),
        };
    }
    KubectlError::CommandFailed {
        exit_code: None,
        detail: format!("初始化上下文 {context} 的 kube-rs 客户端失败：{detail}"),
    }
}

/// 判断 `kube::Error` 是否对应指定的 HTTP 状态码。
pub fn is_http_status(err: &kube::Error, status_code: u16) -> bool {
    match err {
        kube::Error::Api(status) => status.code == status_code,
        _ => false,
    }
}

/// 将 `kube::Error` 映射为统一的 `KubectlError` 分级错误。
pub fn map_kube_error(err: &kube::Error, resource: &str, verb: &str) -> KubectlError {
    match err {
        kube::Error::Api(status) => match status.code {
            401 => KubectlError::AuthFailed {
                detail: status.message.clone(),
            },
            403 => KubectlError::PermissionDenied {
                resource: resource.to_string(),
                verb: verb.to_string(),
                detail: status.message.clone(),
            },
            404 => KubectlError::NotFound {
                resource: resource.to_string(),
                detail: status.message.clone(),
            },
            _ => KubectlError::CommandFailed {
                exit_code: Some(status.code as i32),
                detail: format!("{} ({}): {}", status.reason, status.code, status.message),
            },
        },
        kube::Error::Auth(_) => {
            let msg = err.to_string();
            let lower = msg.to_ascii_lowercase();
            if lower.contains("not found") || lower.contains("no such file") {
                KubectlError::CredentialPluginMissing {
                    plugin: "exec 凭据插件".to_string(),
                    detail: msg,
                }
            } else {
                KubectlError::AuthFailed { detail: msg }
            }
        }
        other => {
            let msg = other.to_string();
            let lower = msg.to_ascii_lowercase();
            if lower.contains("certificate")
                || lower.contains("x509")
                || lower.contains("tls")
                || lower.contains("invalid peer certificate")
                || lower.contains("unknown issuer")
            {
                KubectlError::TlsError { detail: msg }
            } else if lower.contains("timed out")
                || lower.contains("timeout")
                || lower.contains("connection refused")
                || lower.contains("dns error")
                || lower.contains("failed to lookup address")
                || lower.contains("network")
                || lower.contains("hyper")
                || lower.contains("connect")
            {
                KubectlError::NetworkUnreachable { detail: msg }
            } else {
                KubectlError::CommandFailed {
                    exit_code: None,
                    detail: msg,
                }
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use kube::core::Status;

    #[test]
    fn maps_api_401_403_404_errors() {
        let e401 = kube::Error::Api(Box::new(Status::failure("Unauthorized", "Unauthorized").with_code(401)));
        assert!(matches!(
            map_kube_error(&e401, "pods", "list"),
            KubectlError::AuthFailed { .. }
        ));

        let e403 = kube::Error::Api(Box::new(Status::failure("Forbidden", "Forbidden").with_code(403)));
        assert!(matches!(
            map_kube_error(&e403, "pods", "list"),
            KubectlError::PermissionDenied { .. }
        ));
        assert!(is_http_status(&e403, 403));

        let e404 = kube::Error::Api(Box::new(Status::failure("NotFound", "NotFound").with_code(404)));
        assert!(matches!(
            map_kube_error(&e404, "metrics", "get"),
            KubectlError::NotFound { .. }
        ));
        assert!(is_http_status(&e404, 404));
    }
}
