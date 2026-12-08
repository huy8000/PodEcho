use std::collections::HashSet;
use std::future::Future;
use std::path::{Path, PathBuf};
use std::time::Duration;

use http::header::{AUTHORIZATION, HeaderValue};
use kube::Client;
use kube::client::{Body, ClientBuilder};
use kube::config::{Config, KubeConfigOptions, Kubeconfig};
use secrecy::ExposeSecret;
use serde_json::{Map, Value};
use tokio::time::Instant;
use tower::util::MapRequestLayer;

use crate::env::KubectlOptions;
use crate::kubectl::error::KubectlError;

pub(crate) const REQUEST_TIMEOUT: Duration = Duration::from_secs(12);
const TOKEN_FILE_REFRESH: Duration = Duration::from_secs(60);

/// Bound an API call or a streaming handshake, without timing out an established stream.
pub(crate) async fn request_with_timeout<T>(
    request: impl Future<Output = Result<T, kube::Error>>,
) -> Result<T, kube::Error> {
    tokio::time::timeout(REQUEST_TIMEOUT, request)
        .await
        .map_err(|err| kube::Error::Service(Box::new(err)))?
}

/// 从托管 kubeconfig 文件与指定 context 构建 `kube::Client`。
pub async fn build_kube_client(
    kubeconfig_path: &Path,
    context: &str,
) -> Result<Client, KubectlError> {
    let kubeconfig =
        Kubeconfig::read_from(kubeconfig_path).map_err(|e| KubectlError::CommandFailed {
            exit_code: None,
            detail: format!("读取 kubeconfig 失败（{}）：{e}", kubeconfig_path.display()),
        })?;

    build_client_from_kubeconfig(kubeconfig, Some(context)).await
}

/// 从 `KubectlOptions`（支持托管 kubeconfig 或系统默认 kubeconfig）与指定 context 构建 `kube::Client`。
pub async fn build_kube_client_from_options(
    options: &KubectlOptions,
    context: &str,
) -> Result<Client, KubectlError> {
    let kubeconfig = load_kubeconfig(options.kubeconfig_path.as_deref())?;
    build_client_from_kubeconfig(kubeconfig, Some(context)).await
}

/// 从内存中的 kubeconfig YAML 文本构建 `kube::Client`（用于连接测试）。
pub async fn build_kube_client_from_yaml(
    yaml: &str,
    context: Option<&str>,
) -> Result<Client, KubectlError> {
    let kubeconfig = Kubeconfig::from_yaml(yaml).map_err(|e| KubectlError::CommandFailed {
        exit_code: None,
        detail: format!("解析 kubeconfig YAML 失败：{e}"),
    })?;
    build_client_from_kubeconfig(kubeconfig, context).await
}

/// 读取指定路径或系统默认位置（`KUBECONFIG` / `~/.kube/config`）的 `Kubeconfig`。
pub fn load_kubeconfig(path: Option<&Path>) -> Result<Kubeconfig, KubectlError> {
    match path {
        Some(p) => Kubeconfig::read_from(p).map_err(|e| KubectlError::CommandFailed {
            exit_code: None,
            detail: format!("读取 kubeconfig 失败（{}）：{e}", p.display()),
        }),
        None => Kubeconfig::read().map_err(|e| KubectlError::CommandFailed {
            exit_code: None,
            detail: format!("读取系统默认 kubeconfig 失败：{e}"),
        }),
    }
}

async fn build_client_from_kubeconfig(
    kubeconfig: Kubeconfig,
    context: Option<&str>,
) -> Result<Client, KubectlError> {
    let ctx_name = context
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(ToString::to_string);
    let options = KubeConfigOptions {
        context: ctx_name.clone(),
        ..Default::default()
    };

    let mut config = Config::from_custom_kubeconfig(kubeconfig, &options)
        .await
        .map_err(|e| map_kubeconfig_error(&e.to_string(), ctx_name.as_deref().unwrap_or("")))?;

    if config.connect_timeout.is_none() {
        config.connect_timeout = Some(Duration::from_secs(10));
    }
    // Watch / logs / exec / port-forward 长连接依赖服务端机制，必须保持 read_timeout 为 None
    config.read_timeout = None;

    let auth = &mut config.auth_info;
    if auth.auth_provider.is_none()
        && !(auth.username.is_some() && auth.password.is_some())
        && let Some(path) = auth.token_file.take()
    {
        return build_token_file_client(config, path);
    }

    Client::try_from(config).map_err(|e| map_kube_error(&e, "cluster", "connect"))
}

fn build_token_file_client(mut config: Config, token_file: String) -> Result<Client, KubectlError> {
    // kube-rs prefers the inline token and uses file contents verbatim. Match kubeconfig semantics
    // by trimming the file, preferring its contents, and retaining the last valid token.
    let fallback = config.auth_info.token.take();
    let mut header = token_file_header(&token_file)
        .or_else(|| {
            fallback
                .as_ref()
                .and_then(|token| bearer_header(token.expose_secret()))
        })
        .ok_or_else(|| KubectlError::AuthFailed {
            detail: format!("无法从 tokenFile 读取有效令牌（{token_file}）"),
        })?;
    config.auth_info.exec = None;
    let mut refresh_at = Instant::now() + TOKEN_FILE_REFRESH;
    let layer = MapRequestLayer::new(move |mut request: http::Request<Body>| {
        let now = Instant::now();
        if now >= refresh_at {
            if let Some(updated) = token_file_header(&token_file) {
                header = updated;
            }
            refresh_at = now + TOKEN_FILE_REFRESH;
        }
        request.headers_mut().insert(AUTHORIZATION, header.clone());
        request
    });
    let builder =
        ClientBuilder::try_from(config).map_err(|e| map_kube_error(&e, "cluster", "connect"))?;
    Ok(builder.with_layer(&layer).build())
}

fn token_file_header(path: &str) -> Option<HeaderValue> {
    let token = std::fs::read_to_string(path).ok()?;
    bearer_header(token.trim())
}

fn bearer_header(token: &str) -> Option<HeaderValue> {
    if token.is_empty() {
        return None;
    }
    let mut header = HeaderValue::from_str(&format!("Bearer {token}")).ok()?;
    header.set_sensitive(true);
    Some(header)
}

/// 读取指定路径或系统默认位置（`KUBECONFIG` / `~/.kube/config`）的 kubeconfig 为合并后的 JSON Value，
/// 同时返回参与合并的文件列表（用于解析相对证书路径）。
pub fn read_kubeconfig_as_json(path: Option<&Path>) -> Result<(Value, Vec<PathBuf>), KubectlError> {
    let files = resolve_kubeconfig_files(path)?;
    if files.is_empty() {
        return Err(KubectlError::CommandFailed {
            exit_code: None,
            detail: "未找到可用的 kubeconfig 文件（请检查 ~/.kube/config 或 KUBECONFIG 环境变量）"
                .to_string(),
        });
    }

    let mut merged_clusters: Vec<Value> = Vec::new();
    let mut seen_clusters: HashSet<String> = HashSet::new();
    let mut merged_contexts: Vec<Value> = Vec::new();
    let mut seen_contexts: HashSet<String> = HashSet::new();
    let mut merged_users: Vec<Value> = Vec::new();
    let mut seen_users: HashSet<String> = HashSet::new();
    let mut current_context: Option<String> = None;
    let mut loaded_files: Vec<PathBuf> = Vec::new();

    for file in files {
        let file = std::path::absolute(&file).map_err(|e| KubectlError::CommandFailed {
            exit_code: None,
            detail: format!("无法解析 kubeconfig 路径（{}）：{e}", file.display()),
        })?;
        let raw = match std::fs::read_to_string(&file) {
            Ok(s) => s,
            Err(e) => {
                if path.is_some() {
                    return Err(KubectlError::CommandFailed {
                        exit_code: None,
                        detail: format!("读取 kubeconfig 文件失败（{}）：{e}", file.display()),
                    });
                }
                continue;
            }
        };
        let doc: Value =
            serde_yaml_ng::from_str(&raw).map_err(|e| KubectlError::CommandFailed {
                exit_code: None,
                detail: format!("解析 kubeconfig YAML 失败（{}）：{e}", file.display()),
            })?;
        let base_dir = file.parent().map(Path::to_path_buf);
        loaded_files.push(file);

        if current_context.is_none()
            && let Some(cc) = doc.get("current-context").and_then(Value::as_str)
            && !cc.trim().is_empty()
        {
            current_context = Some(cc.to_string());
        }

        if let Some(arr) = doc.get("clusters").and_then(Value::as_array) {
            for item in arr {
                if let Some(name) = item.get("name").and_then(Value::as_str)
                    && seen_clusters.insert(name.to_string())
                {
                    let mut cloned = item.clone();
                    if let Some(dir) = &base_dir {
                        resolve_cluster_relative_paths(&mut cloned, dir);
                    }
                    merged_clusters.push(cloned);
                }
            }
        }

        if let Some(arr) = doc.get("contexts").and_then(Value::as_array) {
            for item in arr {
                if let Some(name) = item.get("name").and_then(Value::as_str)
                    && seen_contexts.insert(name.to_string())
                {
                    merged_contexts.push(item.clone());
                }
            }
        }

        if let Some(arr) = doc.get("users").and_then(Value::as_array) {
            for item in arr {
                if let Some(name) = item.get("name").and_then(Value::as_str)
                    && seen_users.insert(name.to_string())
                {
                    let mut cloned = item.clone();
                    if let Some(dir) = &base_dir {
                        resolve_user_relative_paths(&mut cloned, dir);
                    }
                    merged_users.push(cloned);
                }
            }
        }
    }

    if loaded_files.is_empty() {
        return Err(KubectlError::CommandFailed {
            exit_code: None,
            detail: "未找到可读取的 kubeconfig 文件".to_string(),
        });
    }

    let mut root = Map::new();
    root.insert("apiVersion".to_string(), Value::String("v1".to_string()));
    root.insert("kind".to_string(), Value::String("Config".to_string()));
    if let Some(cc) = current_context {
        root.insert("current-context".to_string(), Value::String(cc));
    }
    root.insert("clusters".to_string(), Value::Array(merged_clusters));
    root.insert("contexts".to_string(), Value::Array(merged_contexts));
    root.insert("users".to_string(), Value::Array(merged_users));

    Ok((Value::Object(root), loaded_files))
}

/// 裁剪为单上下文，内联证书和密钥，并保留 tokenFile 引用以支持轮换。
pub fn flatten_and_minify_kubeconfig(
    path: Option<&Path>,
    context_name: &str,
) -> Result<String, KubectlError> {
    let (doc, _) = read_kubeconfig_as_json(path)?;
    let target_ctx = doc
        .get("contexts")
        .and_then(Value::as_array)
        .and_then(|arr| {
            arr.iter()
                .find(|item| item.get("name").and_then(Value::as_str) == Some(context_name))
        })
        .cloned()
        .ok_or_else(|| KubectlError::NotFound {
            resource: "context".to_string(),
            detail: format!("未找到名为 {context_name} 的上下文"),
        })?;

    let cluster_name = target_ctx
        .get("context")
        .and_then(|c| c.get("cluster"))
        .and_then(Value::as_str)
        .unwrap_or("")
        .to_string();
    let user_name = target_ctx
        .get("context")
        .and_then(|c| c.get("user"))
        .and_then(Value::as_str)
        .unwrap_or("")
        .to_string();

    let mut clusters: Vec<Value> = Vec::new();
    if !cluster_name.is_empty()
        && let Some(mut cluster_entry) = doc
            .get("clusters")
            .and_then(Value::as_array)
            .and_then(|arr| {
                arr.iter()
                    .find(|item| item.get("name").and_then(Value::as_str) == Some(&cluster_name))
            })
            .cloned()
    {
        inline_cluster_files(&mut cluster_entry)?;
        clusters.push(cluster_entry);
    }

    let mut users: Vec<Value> = Vec::new();
    if !user_name.is_empty()
        && let Some(mut user_entry) = doc
            .get("users")
            .and_then(Value::as_array)
            .and_then(|arr| {
                arr.iter()
                    .find(|item| item.get("name").and_then(Value::as_str) == Some(&user_name))
            })
            .cloned()
    {
        inline_user_files(&mut user_entry)?;
        users.push(user_entry);
    }

    let mut out = Map::new();
    out.insert("apiVersion".to_string(), Value::String("v1".to_string()));
    out.insert("kind".to_string(), Value::String("Config".to_string()));
    out.insert(
        "current-context".to_string(),
        Value::String(context_name.to_string()),
    );
    out.insert("clusters".to_string(), Value::Array(clusters));
    out.insert("contexts".to_string(), Value::Array(vec![target_ctx]));
    out.insert("users".to_string(), Value::Array(users));

    let yaml =
        serde_yaml_ng::to_string(&Value::Object(out)).map_err(|e| KubectlError::CommandFailed {
            exit_code: None,
            detail: format!("序列化精简 kubeconfig 失败：{e}"),
        })?;

    Kubeconfig::from_yaml(&yaml).map_err(|e| KubectlError::CommandFailed {
        exit_code: None,
        detail: format!("生成的 kubeconfig 校验失败：{e}"),
    })?;

    Ok(yaml)
}

fn resolve_kubeconfig_files(path: Option<&Path>) -> Result<Vec<PathBuf>, KubectlError> {
    if let Some(p) = path {
        return Ok(vec![p.to_path_buf()]);
    }
    if let Some(raw) = std::env::var_os("KUBECONFIG") {
        let list: Vec<PathBuf> = std::env::split_paths(&raw)
            .filter(|p| !p.as_os_str().is_empty())
            .collect();
        if !list.is_empty() {
            return Ok(list);
        }
    }
    if let Some(home) = dirs::home_dir() {
        let default_path = home.join(".kube").join("config");
        if default_path.is_file() {
            return Ok(vec![default_path]);
        }
    }
    Ok(Vec::new())
}

fn absolutize_field(obj: &mut Map<String, Value>, key: &str, base_dir: &Path) {
    if let Some(Value::String(raw)) = obj.get(key) {
        let trimmed = raw.trim();
        if !trimmed.is_empty() {
            if let Some(rest) = trimmed
                .strip_prefix("~/")
                .or_else(|| trimmed.strip_prefix("~\\"))
                && let Some(home) = dirs::home_dir()
            {
                obj.insert(
                    key.to_string(),
                    Value::String(home.join(rest).to_string_lossy().into_owned()),
                );
                return;
            }
            let p = Path::new(trimmed);
            if p.is_relative() {
                obj.insert(
                    key.to_string(),
                    Value::String(base_dir.join(p).to_string_lossy().into_owned()),
                );
            }
        }
    }
}

fn resolve_cluster_relative_paths(entry: &mut Value, base_dir: &Path) {
    if let Some(cluster_obj) = entry.get_mut("cluster").and_then(Value::as_object_mut) {
        absolutize_field(cluster_obj, "certificate-authority", base_dir);
    }
}

fn resolve_user_relative_paths(entry: &mut Value, base_dir: &Path) {
    if let Some(user_obj) = entry.get_mut("user").and_then(Value::as_object_mut) {
        absolutize_field(user_obj, "client-certificate", base_dir);
        absolutize_field(user_obj, "client-key", base_dir);
        absolutize_field(user_obj, "tokenFile", base_dir);
        if let Some(exec) = user_obj.get_mut("exec").and_then(Value::as_object_mut)
            && exec
                .get("command")
                .and_then(Value::as_str)
                .is_some_and(|command| command.chars().any(std::path::is_separator))
        {
            absolutize_field(exec, "command", base_dir);
        }
    }
}

fn inline_pem_file_field(
    obj: &mut Map<String, Value>,
    path_key: &str,
    data_key: &str,
) -> Result<(), KubectlError> {
    if obj
        .get(data_key)
        .and_then(Value::as_str)
        .is_some_and(|s| !s.trim().is_empty())
    {
        obj.remove(path_key);
        return Ok(());
    }
    if let Some(path_str) = obj
        .get(path_key)
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(ToString::to_string)
    {
        let bytes = std::fs::read(&path_str).map_err(|e| KubectlError::CommandFailed {
            exit_code: None,
            detail: format!("读取凭据文件失败（{path_str}）：{e}"),
        })?;
        obj.insert(data_key.to_string(), Value::String(encode_base64(&bytes)));
        obj.remove(path_key);
    }
    Ok(())
}

fn inline_cluster_files(entry: &mut Value) -> Result<(), KubectlError> {
    if let Some(cluster_obj) = entry.get_mut("cluster").and_then(Value::as_object_mut) {
        inline_pem_file_field(
            cluster_obj,
            "certificate-authority",
            "certificate-authority-data",
        )?;
    }
    Ok(())
}

fn inline_user_files(entry: &mut Value) -> Result<(), KubectlError> {
    if let Some(user_obj) = entry.get_mut("user").and_then(Value::as_object_mut) {
        inline_pem_file_field(user_obj, "client-certificate", "client-certificate-data")?;
        inline_pem_file_field(user_obj, "client-key", "client-key-data")?;
    }
    Ok(())
}

pub(crate) fn encode_base64(bytes: &[u8]) -> String {
    const TABLE: &[u8; 64] = b"ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
    let mut out = String::with_capacity(bytes.len().div_ceil(3) * 4);
    for chunk in bytes.chunks(3) {
        let b0 = chunk[0] as u32;
        let b1 = if chunk.len() > 1 { chunk[1] as u32 } else { 0 };
        let b2 = if chunk.len() > 2 { chunk[2] as u32 } else { 0 };
        let triple = (b0 << 16) | (b1 << 8) | b2;
        out.push(TABLE[((triple >> 18) & 0x3f) as usize] as char);
        out.push(TABLE[((triple >> 12) & 0x3f) as usize] as char);
        out.push(if chunk.len() > 1 {
            TABLE[((triple >> 6) & 0x3f) as usize] as char
        } else {
            '='
        });
        out.push(if chunk.len() > 2 {
            TABLE[(triple & 0x3f) as usize] as char
        } else {
            '='
        });
    }
    out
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
        kube::Error::Service(source) if source.is::<tokio::time::error::Elapsed>() => {
            KubectlError::NetworkUnreachable {
                detail: format!("{verb} {resource} 超时（{} 秒）", REQUEST_TIMEOUT.as_secs()),
            }
        }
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
        let e401 = kube::Error::Api(Box::new(
            Status::failure("Unauthorized", "Unauthorized").with_code(401),
        ));
        assert!(matches!(
            map_kube_error(&e401, "pods", "list"),
            KubectlError::AuthFailed { .. }
        ));

        let e403 = kube::Error::Api(Box::new(
            Status::failure("Forbidden", "Forbidden").with_code(403),
        ));
        assert!(matches!(
            map_kube_error(&e403, "pods", "list"),
            KubectlError::PermissionDenied { .. }
        ));
        assert!(is_http_status(&e403, 403));

        let e404 = kube::Error::Api(Box::new(
            Status::failure("NotFound", "NotFound").with_code(404),
        ));
        assert!(matches!(
            map_kube_error(&e404, "metrics", "get"),
            KubectlError::NotFound { .. }
        ));
        assert!(is_http_status(&e404, 404));
    }

    #[test]
    fn flattens_and_minifies_kubeconfig_with_relative_certs() {
        let dir = tempfile::tempdir().unwrap();
        let ca_path = dir.path().join("ca.crt");
        let cert_path = dir.path().join("client.crt");
        let key_path = dir.path().join("client.key");
        std::fs::write(&ca_path, b"CA_PEM_DATA").unwrap();
        std::fs::write(&cert_path, b"CERT_PEM_DATA").unwrap();
        std::fs::write(&key_path, b"KEY_PEM_DATA").unwrap();

        let kubeconfig_path = dir.path().join("config");
        let raw = r#"
apiVersion: v1
kind: Config
current-context: ctx-a
clusters:
  - name: cluster-a
    cluster:
      server: https://a.example.com:6443
      certificate-authority: ca.crt
  - name: cluster-b
    cluster:
      server: https://b.example.com:6443
contexts:
  - name: ctx-a
    context:
      cluster: cluster-a
      user: user-a
      namespace: prod
  - name: ctx-b
    context:
      cluster: cluster-b
      user: user-b
users:
  - name: user-a
    user:
      client-certificate: client.crt
      client-key: client.key
      token: my-secret-token
      exec:
        apiVersion: client.authentication.k8s.io/v1
        command: ./credentials/plugin
        interactiveMode: Never
  - name: user-b
    user:
      token: other-token
"#;
        std::fs::write(&kubeconfig_path, raw).unwrap();

        let minified = flatten_and_minify_kubeconfig(Some(&kubeconfig_path), "ctx-a").unwrap();
        let parsed = Kubeconfig::from_yaml(&minified).unwrap();
        assert_eq!(parsed.current_context.as_deref(), Some("ctx-a"));
        assert_eq!(parsed.contexts.len(), 1);
        assert_eq!(parsed.clusters.len(), 1);
        assert_eq!(parsed.auth_infos.len(), 1);

        let cluster = parsed.clusters[0].cluster.as_ref().unwrap();
        assert!(cluster.certificate_authority.is_none());
        assert_eq!(
            cluster.certificate_authority_data.as_deref(),
            Some(encode_base64(b"CA_PEM_DATA").as_str())
        );

        let user = parsed.auth_infos[0].auth_info.as_ref().unwrap();
        assert!(user.client_certificate.is_none());
        assert!(user.client_key.is_none());
        assert_eq!(
            user.client_certificate_data.as_deref(),
            Some(encode_base64(b"CERT_PEM_DATA").as_str())
        );
        assert!(user.client_key_data.is_some());
        assert!(user.token.is_some());
        let command = user.exec.as_ref().unwrap().command.as_deref().unwrap();
        assert_eq!(
            std::path::absolute(command).unwrap(),
            dir.path().join("credentials").join("plugin")
        );
        assert!(Path::new(command).is_absolute());
    }
}
