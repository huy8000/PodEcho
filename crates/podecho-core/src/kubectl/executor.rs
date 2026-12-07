use std::process::Stdio;
use std::time::Duration;

use tokio::io::{AsyncBufReadExt, BufReader};
use tokio::process::{Child, Command};
use tokio::sync::mpsc;
use tokio_util::sync::CancellationToken;

use crate::env::ResolvedEnv;
use crate::kubectl::error::{KubectlError, classify_stderr};

/// 每次 kubectl 调用绑定的显式目标；绝不修改本机 kubeconfig 的 current-context。
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct KubectlTarget {
    pub context: String,
    pub namespace: Option<String>,
}

impl KubectlTarget {
    pub fn cluster_scoped(context: impl Into<String>) -> Self {
        Self {
            context: context.into(),
            namespace: None,
        }
    }

    pub fn namespaced(context: impl Into<String>, namespace: impl Into<String>) -> Self {
        Self {
            context: context.into(),
            namespace: Some(namespace.into()),
        }
    }
}

/// 构造结构化参数数组，确保始终显式传入 --context（及可选 -n）。
pub fn build_args(target: Option<&KubectlTarget>, sub_args: &[&str]) -> Vec<String> {
    let mut args = Vec::with_capacity(sub_args.len() + 4);
    if let Some(t) = target {
        args.push("--context".to_string());
        args.push(t.context.clone());
        if let Some(ns) = &t.namespace {
            args.push("-n".to_string());
            args.push(ns.clone());
        }
    }
    for s in sub_args {
        args.push((*s).to_string());
    }
    args
}

fn kubectl_command(env: &ResolvedEnv) -> Command {
    let mut cmd = Command::new(&env.kubectl_path);
    #[cfg(windows)]
    cmd.creation_flags(0x0800_0000);
    if let Some(path) = &env.kubeconfig_path {
        cmd.arg("--kubeconfig").arg(path);
    }
    cmd
}

/// 执行一次性 kubectl 命令并返回标准输出。
pub async fn run_command(
    env: &ResolvedEnv,
    target: Option<&KubectlTarget>,
    sub_args: &[&str],
    timeout: Duration,
    resource_hint: &str,
    verb_hint: &str,
) -> Result<String, KubectlError> {
    let args = build_args(target, sub_args);
    let mut cmd = kubectl_command(env);
    cmd.args(&args)
        .env_clear()
        .envs(&env.env_vars)
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .kill_on_drop(true);

    configure_process_group(&mut cmd);

    let child = cmd.spawn().map_err(|e| KubectlError::CommandFailed {
        exit_code: None,
        detail: format!("启动 kubectl 失败: {e}"),
    })?;
    let pid = child.id();

    let output = match tokio::time::timeout(timeout, child.wait_with_output()).await {
        Ok(res) => res.map_err(|e| KubectlError::CommandFailed {
            exit_code: None,
            detail: format!("等待 kubectl 输出失败: {e}"),
        })?,
        Err(_) => {
            if let Some(pid) = pid {
                terminate_process_group(pid).await;
            }
            return Err(KubectlError::NetworkUnreachable {
                detail: format!("kubectl 命令执行超时（{}s）", timeout.as_secs()),
            });
        }
    };

    if output.status.success() {
        Ok(String::from_utf8_lossy(&output.stdout).into_owned())
    } else {
        let stderr = String::from_utf8_lossy(&output.stderr);
        Err(classify_stderr(
            output.status.code(),
            &stderr,
            resource_hint,
            verb_hint,
        ))
    }
}

#[derive(Debug)]
pub enum StreamOutput {
    Line(String),
    Ended(Result<(), KubectlError>),
}

/// 启动长连接流式 kubectl 命令（例如 `logs -f`），并在取消时通过 Unix 进程组可靠回收整个子进程树。
pub async fn stream_lines(
    env: &ResolvedEnv,
    target: &KubectlTarget,
    sub_args: &[&str],
    resource_hint: &str,
    cancel: CancellationToken,
    tx: mpsc::Sender<StreamOutput>,
) {
    let args = build_args(Some(target), sub_args);
    let mut cmd = kubectl_command(env);
    cmd.args(&args)
        .env_clear()
        .envs(&env.env_vars)
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .kill_on_drop(true);

    configure_process_group(&mut cmd);

    let mut child: Child = match cmd.spawn() {
        Ok(c) => c,
        Err(e) => {
            let _ = tx
                .send(StreamOutput::Ended(Err(KubectlError::CommandFailed {
                    exit_code: None,
                    detail: format!("启动 kubectl 日志流失败: {e}"),
                })))
                .await;
            return;
        }
    };

    let pid = child.id();
    let stdout = child.stdout.take();
    let stderr = child.stderr.take();

    let stderr_handle = tokio::spawn(async move {
        let mut buf = String::new();
        if let Some(err) = stderr {
            let mut reader = BufReader::new(err);
            let mut line = String::new();
            while let Ok(n) = reader.read_line(&mut line).await {
                if n == 0 {
                    break;
                }
                buf.push_str(&line);
                line.clear();
            }
        }
        buf
    });

    if let Some(out) = stdout {
        let mut reader = BufReader::new(out).lines();
        loop {
            tokio::select! {
                _ = cancel.cancelled() => {
                    if let Some(pid) = pid {
                        terminate_process_group(pid).await;
                    }
                    let _ = child.kill().await;
                    let _ = child.wait().await;
                    stderr_handle.abort();
                    return;
                }
                line_res = reader.next_line() => {
                    match line_res {
                        Ok(Some(line)) => {
                            if tx.send(StreamOutput::Line(line)).await.is_err() {
                                if let Some(pid) = pid {
                                    terminate_process_group(pid).await;
                                }
                                let _ = child.kill().await;
                                let _ = child.wait().await;
                                stderr_handle.abort();
                                return;
                            }
                        }
                        Ok(None) => break,
                        Err(e) => {
                            let _ = tx.send(StreamOutput::Ended(Err(KubectlError::CommandFailed {
                                exit_code: None,
                                detail: format!("读取日志流失败: {e}"),
                            }))).await;
                            return;
                        }
                    }
                }
            }
        }
    }

    if cancel.is_cancelled() {
        if let Some(pid) = pid {
            terminate_process_group(pid).await;
        }
        let _ = child.kill().await;
        let _ = child.wait().await;
        stderr_handle.abort();
        return;
    }

    let status = child.wait().await;
    let stderr_text = stderr_handle.await.unwrap_or_default();

    match status {
        Ok(s) if s.success() => {
            let _ = tx.send(StreamOutput::Ended(Ok(()))).await;
        }
        Ok(s) => {
            let err = classify_stderr(s.code(), &stderr_text, resource_hint, "logs");
            let _ = tx.send(StreamOutput::Ended(Err(err))).await;
        }
        Err(e) => {
            let _ = tx
                .send(StreamOutput::Ended(Err(KubectlError::CommandFailed {
                    exit_code: None,
                    detail: format!("等待 kubectl 日志流结束失败: {e}"),
                })))
                .await;
        }
    }
}

#[cfg(unix)]
fn configure_process_group(cmd: &mut Command) {
    unsafe {
        cmd.pre_exec(|| {
            if libc::setpgid(0, 0) != 0 {
                return Err(std::io::Error::last_os_error());
            }
            Ok(())
        });
    }
}

#[cfg(not(unix))]
fn configure_process_group(_cmd: &mut Command) {}

#[cfg(unix)]
async fn terminate_process_group(pid: u32) {
    let pgid = -(pid as i32);
    unsafe {
        libc::kill(pgid, libc::SIGTERM);
    }
    tokio::time::sleep(Duration::from_millis(120)).await;
    unsafe {
        libc::kill(pgid, libc::SIGKILL);
    }
}

#[cfg(not(unix))]
async fn terminate_process_group(_pid: u32) {}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn passes_managed_kubeconfig_as_one_argument_without_changing_the_system_default() {
        let mut env = ResolvedEnv {
            kubectl_path: "kubectl".into(),
            kubeconfig_path: None,
            env_vars: Default::default(),
            searched_paths: Vec::new(),
            shell_env_loaded: false,
        };
        assert_eq!(kubectl_command(&env).as_std().get_args().count(), 0);
        let path = std::path::PathBuf::from("local files/kubeconfig.yaml");
        env.kubeconfig_path = Some(path.clone());
        let command = kubectl_command(&env);
        assert_eq!(
            command.as_std().get_args().collect::<Vec<_>>(),
            vec![std::ffi::OsStr::new("--kubeconfig"), path.as_os_str()]
        );
    }

    #[test]
    fn builds_explicit_context_and_namespace_args() {
        let cluster = KubectlTarget::cluster_scoped("prod-us");
        assert_eq!(
            build_args(Some(&cluster), &["get", "namespaces", "-o", "json"]),
            vec!["--context", "prod-us", "get", "namespaces", "-o", "json"]
        );

        let ns = KubectlTarget::namespaced("staging", "payments");
        assert_eq!(
            build_args(Some(&ns), &["logs", "api-0", "-c", "app", "--tail=500"]),
            vec![
                "--context",
                "staging",
                "-n",
                "payments",
                "logs",
                "api-0",
                "-c",
                "app",
                "--tail=500"
            ]
        );
    }
}
