use std::collections::HashMap;
use std::io::{Read, Write};
use std::sync::Arc;
use std::sync::atomic::{AtomicU64, Ordering};

use portable_pty::{ChildKiller, CommandBuilder, MasterPty, PtySize, native_pty_system};
use serde::{Deserialize, Serialize};
use tokio::sync::Mutex;

use crate::env::{KubectlOptions, resolve_environment};
use crate::kubectl::error::KubectlError;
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
    writer: Box<dyn Write + Send>,
    master: Box<dyn MasterPty + Send>,
    killer: Box<dyn ChildKiller + Send + Sync>,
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
        let target = KubectlTarget::namespaced(&request.context, &request.namespace);
        let (exec_args, resolved_shell) = build_exec_args(
            &target,
            &request.pod_name,
            &request.container_name,
            request.shell.as_deref(),
        )?;
        let env = resolve_environment(&options).await?;

        let rows = request.rows.clamp(5, 300);
        let cols = request.cols.clamp(20, 500);
        let pty_system = native_pty_system();
        let pair = pty_system
            .openpty(PtySize {
                rows,
                cols,
                pixel_width: 0,
                pixel_height: 0,
            })
            .map_err(|e| KubectlError::CommandFailed {
                exit_code: None,
                detail: format!("创建本地伪终端（PTY）失败: {e}"),
            })?;

        let mut cmd = CommandBuilder::new(&env.kubectl_path);
        if let Some(kubeconfig_path) = &env.kubeconfig_path {
            cmd.arg("--kubeconfig");
            cmd.arg(kubeconfig_path);
        }
        for arg in &exec_args {
            cmd.arg(arg);
        }
        cmd.env_clear();
        for (k, v) in &env.env_vars {
            cmd.env(k, v);
        }
        cmd.env("TERM", "xterm-256color");

        let mut child = pair
            .slave
            .spawn_command(cmd)
            .map_err(|e| KubectlError::CommandFailed {
                exit_code: None,
                detail: format!("启动容器终端进程失败: {e}"),
            })?;
        drop(pair.slave);

        let reader = pair
            .master
            .try_clone_reader()
            .map_err(|e| KubectlError::CommandFailed {
                exit_code: None,
                detail: format!("绑定终端输出流失败: {e}"),
            })?;
        let writer = pair
            .master
            .take_writer()
            .map_err(|e| KubectlError::CommandFailed {
                exit_code: None,
                detail: format!("绑定终端输入流失败: {e}"),
            })?;
        let killer = child.clone_killer();

        let session_id = self.next_id.fetch_add(1, Ordering::Relaxed);
        self.sessions.lock().await.insert(
            session_id,
            ActiveTerminalSession {
                source_id,
                writer,
                master: pair.master,
                killer,
            },
        );

        emit(TerminalEvent::Started {
            session_id,
            shell: resolved_shell,
        });

        let sessions = Arc::clone(&self.sessions);
        let emit = Arc::new(emit);
        tokio::task::spawn_blocking(move || {
            let mut reader = reader;
            let mut buf = [0u8; 4096];
            let mut tail_text = String::new();

            loop {
                match reader.read(&mut buf) {
                    Ok(0) => break,
                    Ok(n) => {
                        let chunk = &buf[..n];
                        let lossy = String::from_utf8_lossy(chunk);
                        append_tail(&mut tail_text, &lossy, 2048);
                        emit(TerminalEvent::Output {
                            session_id,
                            data_base64: encode_base64(chunk),
                        });
                    }
                    Err(_) => break,
                }
            }

            let exit_status = child.wait().ok();
            let exit_code = exit_status.as_ref().map(|s| s.exit_code());
            let hint = detect_terminal_exit_hint(&tail_text, exit_code);

            if let Ok(mut guard) = sessions.try_lock() {
                guard.remove(&session_id);
            } else {
                let sessions_bg = Arc::clone(&sessions);
                tokio::runtime::Handle::current().spawn(async move {
                    sessions_bg.lock().await.remove(&session_id);
                });
            }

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
        let mut sessions = self.sessions.lock().await;
        let session = sessions
            .get_mut(&session_id)
            .ok_or_else(|| "终端会话不存在或已结束".to_string())?;
        session
            .writer
            .write_all(data)
            .and_then(|_| session.writer.flush())
            .map_err(|e| format!("发送终端输入失败: {e}"))
    }

    pub async fn resize_session(&self, session_id: u64, cols: u16, rows: u16) -> Result<(), String> {
        let sessions = self.sessions.lock().await;
        let session = sessions
            .get(&session_id)
            .ok_or_else(|| "终端会话不存在或已结束".to_string())?;
        session
            .master
            .resize(PtySize {
                rows: rows.clamp(5, 300),
                cols: cols.clamp(20, 500),
                pixel_width: 0,
                pixel_height: 0,
            })
            .map_err(|e| format!("调整终端尺寸失败: {e}"))
    }

    pub async fn close_session(&self, session_id: u64) {
        let removed = self.sessions.lock().await.remove(&session_id);
        if let Some(mut session) = removed {
            let _ = session.killer.kill();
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
            let _ = session.killer.kill();
        }
    }

    pub async fn stop_all(&self) {
        let drained: Vec<ActiveTerminalSession> = {
            let mut sessions = self.sessions.lock().await;
            sessions.drain().map(|(_, s)| s).collect()
        };
        for mut session in drained {
            let _ = session.killer.kill();
        }
    }
}

pub fn build_exec_args(
    target: &KubectlTarget,
    pod: &str,
    container: &str,
    shell: Option<&str>,
) -> Result<(Vec<String>, String), KubectlError> {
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

    let shell_req = shell.map(str::trim).filter(|s| !s.is_empty() && *s != "auto");
    let mut sub_args: Vec<&str> = vec![
        "exec",
        "-it",
        pod_trimmed,
        "-c",
        container_trimmed,
        "--",
    ];
    let resolved_label = match shell_req {
        None => {
            sub_args.extend_from_slice(&[
                "/bin/sh",
                "-c",
                "if command -v bash >/dev/null 2>&1; then exec bash; else exec sh; fi",
            ]);
            "auto (bash/sh)".to_string()
        }
        Some(s @ ("/bin/sh" | "/bin/bash" | "/bin/ash" | "sh" | "bash" | "ash")) => {
            sub_args.push(s);
            s.to_string()
        }
        Some(other) => {
            return Err(KubectlError::CommandFailed {
                exit_code: None,
                detail: format!("不支持的 Shell：{other}（仅允许 auto / sh / bash / ash）"),
            });
        }
    };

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
        return Some("当前凭据缺少 pods/exec 权限（403 Forbidden），请联系管理员授予权限。".to_string());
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

fn encode_base64(bytes: &[u8]) -> String {
    const TABLE: &[u8; 64] = b"ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
    let mut out = String::with_capacity(bytes.len().div_ceil(3) * 4);
    for chunk in bytes.chunks(3) {
        let b0 = chunk[0] as u32;
        let b1 = if chunk.len() > 1 { chunk[1] as u32 } else { 0 };
        let b2 = if chunk.len() > 2 { chunk[2] as u32 } else { 0 };
        let triple = (b0 << 16) | (b1 << 8) | b2;
        out.push(TABLE[((triple >> 18) & 0x3F) as usize] as char);
        out.push(TABLE[((triple >> 12) & 0x3F) as usize] as char);
        out.push(if chunk.len() > 1 {
            TABLE[((triple >> 6) & 0x3F) as usize] as char
        } else {
            '='
        });
        out.push(if chunk.len() > 2 {
            TABLE[(triple & 0x3F) as usize] as char
        } else {
            '='
        });
    }
    out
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

        let (sh_args, sh_label) = build_exec_args(&target, "api-0", "app", Some("/bin/ash")).unwrap();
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
