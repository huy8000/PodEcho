use std::collections::HashMap;
use std::sync::Arc;
use std::sync::atomic::{AtomicU64, Ordering};

use futures::SinkExt;
use k8s_openapi::api::core::v1::Pod;
use kube::api::{Api, AttachParams, TerminalSize};
use serde::{Deserialize, Serialize};
use tokio::io::{AsyncReadExt, AsyncWrite, AsyncWriteExt};
use tokio::sync::{Mutex, oneshot};

use crate::env::KubectlOptions;
use crate::k8s::client::{
    build_kube_client_from_options, encode_base64, map_kube_error, request_with_timeout,
};
use crate::kubectl::error::KubectlError;
#[cfg(test)]
use crate::kubectl::executor::{KubectlTarget, build_args};

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct TerminalStartRequest {
    pub context: String,
    pub namespace: String,
    pub pod_name: String,
    pub container_name: String,
    pub shell: Option<String>,
    pub cols: u16,
    pub rows: u16,
}

#[derive(Debug, Clone, Serialize)]
#[serde(tag = "type", rename_all = "camelCase")]
pub enum TerminalEvent {
    Started {
        #[serde(rename = "sessionId")]
        session_id: u64,
        shell: String,
    },
    Output {
        #[serde(rename = "sessionId")]
        session_id: u64,
        #[serde(rename = "dataBase64")]
        data_base64: String,
    },
    Exited {
        #[serde(rename = "sessionId")]
        session_id: u64,
        #[serde(rename = "exitCode")]
        exit_code: Option<u32>,
        message: Option<String>,
        hint: Option<String>,
    },
    Error {
        #[serde(rename = "sessionId")]
        session_id: u64,
        error: KubectlError,
    },
}

struct ActiveTerminalSession {
    source_id: Option<u64>,
    stdin: Arc<Mutex<Box<dyn AsyncWrite + Send + Unpin>>>,
    resize_tx: Option<futures::channel::mpsc::Sender<TerminalSize>>,
    abort_tx: Option<oneshot::Sender<()>>,
}

pub struct TerminalManager {
    sessions: Arc<Mutex<HashMap<u64, ActiveTerminalSession>>>,
    next_id: AtomicU64,
}

impl Default for TerminalManager {
    fn default() -> Self {
        Self::new()
    }
}

impl TerminalManager {
    pub fn new() -> Self {
        Self {
            sessions: Arc::new(Mutex::new(HashMap::new())),
            next_id: AtomicU64::new(1),
        }
    }

    pub async fn start_session<F>(
        &self,
        source_id: Option<u64>,
        options: KubectlOptions,
        request: TerminalStartRequest,
        emit: F,
    ) -> Result<u64, KubectlError>
    where
        F: Fn(TerminalEvent) + Send + Sync + 'static,
    {
        let (pod_trimmed, container_trimmed, command, resolved_shell) = build_exec_command(
            &request.pod_name,
            &request.container_name,
            request.shell.as_deref(),
        )?;

        let client = build_kube_client_from_options(&options, &request.context).await?;
        let pods: Api<Pod> = Api::namespaced(client, &request.namespace);
        let ap = AttachParams::interactive_tty().container(&container_trimmed);
        let hint = format!("pod/{pod_trimmed}");

        let mut attached = request_with_timeout(pods.exec(&pod_trimmed, command, &ap))
            .await
            .map_err(|e| map_kube_error(&e, &hint, "exec"))?;

        let stdin = attached
            .stdin()
            .ok_or_else(|| KubectlError::CommandFailed {
                exit_code: None,
                detail: "无法绑定容器终端标准输入流".to_string(),
            })?;
        let mut stdout = attached
            .stdout()
            .ok_or_else(|| KubectlError::CommandFailed {
                exit_code: None,
                detail: "无法绑定容器终端标准输出流".to_string(),
            })?;
        let mut resize_tx = attached.terminal_size();
        let status_fut = attached.take_status();

        let rows = request.rows.clamp(5, 300);
        let cols = request.cols.clamp(20, 500);
        if let Some(tx) = resize_tx.as_mut() {
            let _ = tx
                .send(TerminalSize {
                    width: cols,
                    height: rows,
                })
                .await;
        }

        let (abort_tx, mut abort_rx) = oneshot::channel::<()>();
        let session_id = self.next_id.fetch_add(1, Ordering::Relaxed);
        self.sessions.lock().await.insert(
            session_id,
            ActiveTerminalSession {
                source_id,
                stdin: Arc::new(Mutex::new(Box::new(stdin))),
                resize_tx,
                abort_tx: Some(abort_tx),
            },
        );

        emit(TerminalEvent::Started {
            session_id,
            shell: resolved_shell,
        });

        let sessions = Arc::clone(&self.sessions);
        let emit = Arc::new(emit);
        tokio::spawn(async move {
            let mut buf = [0u8; 4096];
            let mut tail_text = String::new();
            let mut manually_aborted = false;

            loop {
                tokio::select! {
                    _ = &mut abort_rx => {
                        manually_aborted = true;
                        attached.abort();
                        break;
                    }
                    read_res = stdout.read(&mut buf) => {
                        match read_res {
                            Ok(0) | Err(_) => break,
                            Ok(n) => {
                                let chunk = &buf[..n];
                                let lossy = String::from_utf8_lossy(chunk);
                                append_tail(&mut tail_text, &lossy, 2048);
                                emit(TerminalEvent::Output {
                                    session_id,
                                    data_base64: encode_base64(chunk),
                                });
                            }
                        }
                    }
                }
            }

            let exit_code = if manually_aborted {
                None
            } else if let Some(fut) = status_fut {
                match fut.await {
                    Some(status) => {
                        if let Some(msg) = &status.message
                            && status.status.as_deref() != Some("Success")
                        {
                            append_tail(&mut tail_text, msg, 2048);
                        }
                        parse_exec_status_exit_code(&status)
                    }
                    None => None,
                }
            } else {
                None
            };

            let _ = attached.join().await;
            let hint = detect_terminal_exit_hint(&tail_text, exit_code);
            sessions.lock().await.remove(&session_id);

            let message = match exit_code {
                Some(0) => Some("终端会话已正常退出".to_string()),
                Some(code) => Some(format!("终端会话已退出（退出码 {code}）")),
                None => Some("终端会话已断开".to_string()),
            };

            emit(TerminalEvent::Exited {
                session_id,
                exit_code,
                message,
                hint,
            });
        });

        Ok(session_id)
    }

    pub async fn write_input(&self, session_id: u64, data: &[u8]) -> Result<(), String> {
        let stdin = {
            let sessions = self.sessions.lock().await;
            let session = sessions
                .get(&session_id)
                .ok_or_else(|| "终端会话不存在或已结束".to_string())?;
            Arc::clone(&session.stdin)
        };
        let mut writer = stdin.lock().await;
        tokio::time::timeout(std::time::Duration::from_secs(5), async {
            writer
                .write_all(data)
                .await
                .map_err(|e| format!("发送终端输入失败: {e}"))?;
            writer
                .flush()
                .await
                .map_err(|e| format!("刷新终端输入失败: {e}"))
        })
        .await
        .map_err(|_| "发送终端输入超时（会话可能已关闭）".to_string())?
    }

    pub async fn resize_session(
        &self,
        session_id: u64,
        cols: u16,
        rows: u16,
    ) -> Result<(), String> {
        let mut tx = {
            let sessions = self.sessions.lock().await;
            let session = sessions
                .get(&session_id)
                .ok_or_else(|| "终端会话不存在或已结束".to_string())?;
            session.resize_tx.clone()
        };
        if let Some(ref mut sender) = tx {
            sender
                .send(TerminalSize {
                    width: cols.clamp(20, 500),
                    height: rows.clamp(5, 300),
                })
                .await
                .map_err(|e| format!("调整终端尺寸失败: {e}"))?;
        }
        Ok(())
    }

    pub async fn close_session(&self, session_id: u64) {
        let removed = self.sessions.lock().await.remove(&session_id);
        if let Some(mut session) = removed
            && let Some(tx) = session.abort_tx.take()
        {
            let _ = tx.send(());
        }
    }

    pub async fn stop_source(&self, source_id: u64) {
        let mut removed = Vec::new();
        {
            let mut sessions = self.sessions.lock().await;
            let ids: Vec<u64> = sessions
                .iter()
                .filter_map(|(&id, s)| (s.source_id == Some(source_id)).then_some(id))
                .collect();
            for id in ids {
                if let Some(s) = sessions.remove(&id) {
                    removed.push(s);
                }
            }
        }
        for mut session in removed {
            if let Some(tx) = session.abort_tx.take() {
                let _ = tx.send(());
            }
        }
    }

    pub async fn stop_all(&self) {
        let drained: Vec<ActiveTerminalSession> = {
            let mut sessions = self.sessions.lock().await;
            sessions.drain().map(|(_, s)| s).collect()
        };
        for mut session in drained {
            if let Some(tx) = session.abort_tx.take() {
                let _ = tx.send(());
            }
        }
    }
}

fn parse_exec_status_exit_code(
    status: &k8s_openapi::apimachinery::pkg::apis::meta::v1::Status,
) -> Option<u32> {
    if status.status.as_deref() == Some("Success") {
        return Some(0);
    }
    if let Some(details) = &status.details
        && let Some(causes) = &details.causes
    {
        for cause in causes {
            if cause.reason.as_deref() == Some("ExitCode")
                && let Some(msg) = &cause.message
                && let Ok(code) = msg.trim().parse::<u32>()
            {
                return Some(code);
            }
        }
    }
    Some(1)
}

pub fn build_exec_command(
    pod: &str,
    container: &str,
    shell: Option<&str>,
) -> Result<(String, String, Vec<String>, String), KubectlError> {
    let pod_trimmed = pod.trim();
    let container_trimmed = container.trim();
    if pod_trimmed.is_empty()
        || pod_trimmed.starts_with('-')
        || pod_trimmed.chars().any(char::is_whitespace)
    {
        return Err(KubectlError::CommandFailed {
            exit_code: None,
            detail: format!("无效的 Pod 名称：{pod}"),
        });
    }
    if container_trimmed.is_empty()
        || container_trimmed.starts_with('-')
        || container_trimmed.chars().any(char::is_whitespace)
    {
        return Err(KubectlError::CommandFailed {
            exit_code: None,
            detail: format!("无效的容器名称：{container}"),
        });
    }

    let shell_req = shell
        .map(str::trim)
        .filter(|s| !s.is_empty() && *s != "auto");
    let (command, resolved_label) = match shell_req {
        None => (
            vec![
                "/bin/sh".to_string(),
                "-c".to_string(),
                "export TERM=xterm-256color; if command -v bash >/dev/null 2>&1; then exec bash; else exec sh; fi".to_string(),
            ],
            "auto (bash/sh)".to_string(),
        ),
        Some(s @ ("/bin/sh" | "/bin/bash" | "/bin/ash" | "sh" | "bash" | "ash")) => {
            (vec![s.to_string()], s.to_string())
        }
        Some(other) => {
            return Err(KubectlError::CommandFailed {
                exit_code: None,
                detail: format!("不支持的 Shell：{other}（仅允许 auto / sh / bash / ash）"),
            });
        }
    };

    Ok((
        pod_trimmed.to_string(),
        container_trimmed.to_string(),
        command,
        resolved_label,
    ))
}

#[cfg(test)]
pub fn build_exec_args(
    target: &KubectlTarget,
    pod: &str,
    container: &str,
    shell: Option<&str>,
) -> Result<(Vec<String>, String), KubectlError> {
    let (pod_trimmed, container_trimmed, cmd, resolved_label) =
        build_exec_command(pod, container, shell)?;
    let mut sub_args: Vec<&str> = vec!["exec", "-it", &pod_trimmed, "-c", &container_trimmed, "--"];
    for c in &cmd {
        sub_args.push(c.as_str());
    }
    Ok((build_args(Some(target), &sub_args), resolved_label))
}

pub fn detect_terminal_exit_hint(recent_output: &str, exit_code: Option<u32>) -> Option<String> {
    let lower = recent_output.to_ascii_lowercase();
    if lower.contains("executable file not found")
        || lower.contains("no such file or directory")
        || lower.contains("stat /bin/sh")
        || lower.contains("stat /bin/bash")
        || (lower.contains("oci runtime exec failed") && lower.contains("not found"))
    {
        return Some(
            "该容器可能为 distroless / 精简镜像或未安装 sh/bash，无法打开交互终端。".to_string(),
        );
    }
    if lower.contains("forbidden") || lower.contains("pods/exec") {
        return Some(
            "当前凭据缺少 pods/exec 权限（403 Forbidden），请联系管理员授予权限。".to_string(),
        );
    }
    if lower.contains("unable to upgrade connection")
        || lower.contains("container not found")
        || lower.contains("is not valid for pod")
    {
        return Some("容器当前未处于可 exec 状态，请确认容器已启动（Running）。".to_string());
    }
    if exit_code == Some(126) || exit_code == Some(127) {
        return Some(
            "容器内未找到所选 Shell 可执行文件，请尝试切换 /bin/sh 或检查镜像内容。".to_string(),
        );
    }
    None
}

fn append_tail(buf: &mut String, chunk: &str, max_bytes: usize) {
    buf.push_str(chunk);
    if buf.len() > max_bytes {
        let mut cut = buf.len() - max_bytes;
        while !buf.is_char_boundary(cut) {
            cut += 1;
        }
        buf.drain(..cut);
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn builds_exec_args_with_allowlisted_shells_and_rejects_unsafe_inputs() {
        let target = KubectlTarget::namespaced("dev-ctx", "payments");
        let (args, label) = build_exec_args(&target, "api-0", "app", None).unwrap();
        assert_eq!(label, "auto (bash/sh)");
        assert_eq!(
            &args[..10],
            &[
                "--context",
                "dev-ctx",
                "-n",
                "payments",
                "exec",
                "-it",
                "api-0",
                "-c",
                "app",
                "--"
            ]
        );
        assert!(args.last().unwrap().contains("exec bash"));

        let (sh_args, sh_label) =
            build_exec_args(&target, "api-0", "app", Some("/bin/ash")).unwrap();
        assert_eq!(sh_label, "/bin/ash");
        assert_eq!(sh_args.last().map(String::as_str), Some("/bin/ash"));

        assert!(build_exec_args(&target, "--all", "app", None).is_err());
        assert!(build_exec_args(&target, "api-0", "app", Some("/bin/rm")).is_err());
    }

    #[test]
    fn detects_distroless_and_rbac_exit_hints() {
        let distroless = detect_terminal_exit_hint(
            "OCI runtime exec failed: exec failed: unable to start container process: exec: \"/bin/sh\": stat /bin/sh: no such file or directory",
            Some(126),
        );
        assert!(distroless.unwrap().contains("distroless"));

        let rbac = detect_terminal_exit_hint(
            "Error from server (Forbidden): pods \"api-0\" is forbidden: User cannot create resource \"pods/exec\"",
            Some(1),
        );
        assert!(rbac.unwrap().contains("pods/exec"));

        assert!(detect_terminal_exit_hint("logout\n", Some(0)).is_none());
    }
}
