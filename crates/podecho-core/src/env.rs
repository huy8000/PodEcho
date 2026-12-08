use std::collections::HashMap;
use std::path::{Path, PathBuf};
use std::process::Stdio;
use std::time::Duration;

use serde::{Deserialize, Serialize};
use tokio::process::Command;

use crate::kubectl::error::KubectlError;

#[derive(Debug, Clone, Default)]
pub struct KubectlOptions {
    pub binary_path: Option<PathBuf>,
    pub kubeconfig_path: Option<PathBuf>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ResolvedEnv {
    pub kubectl_path: PathBuf,
    pub kubeconfig_path: Option<PathBuf>,
    pub env_vars: HashMap<String, String>,
    pub searched_paths: Vec<String>,
    pub shell_env_loaded: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct EnvironmentStatus {
    pub ok: bool,
    pub kubectl_path: Option<String>,
    pub kubectl_version: Option<String>,
    pub searched_paths: Vec<String>,
    pub shell_env_loaded: bool,
    pub error: Option<KubectlError>,
}

/// 探测用户登录 shell 环境变量与常见路径，解决 macOS GUI 应用默认不继承终端 PATH 的问题。
pub async fn resolve_environment(options: &KubectlOptions) -> Result<ResolvedEnv, KubectlError> {
    let mut env_vars: HashMap<String, String> = std::env::vars().collect();
    #[cfg(unix)]
    let shell_env_loaded = merge_login_shell_env(&mut env_vars).await;
    #[cfg(not(unix))]
    let shell_env_loaded = false;

    let path_key = env_vars
        .keys()
        .find(|k| k.eq_ignore_ascii_case("PATH"))
        .cloned()
        .unwrap_or_else(|| "PATH".to_string());

    let mut search_dirs: Vec<PathBuf> = Vec::new();
    if let Some(path_val) = env_vars.get(&path_key) {
        for p in std::env::split_paths(path_val) {
            if !search_dirs.contains(&p) {
                search_dirs.push(p);
            }
        }
    }

    for extra in common_kubectl_dirs(&env_vars) {
        if !search_dirs.contains(&extra) {
            search_dirs.push(extra);
        }
    }

    if let Ok(joined) = std::env::join_paths(&search_dirs) {
        env_vars.insert(path_key, joined.to_string_lossy().into_owned());
    }

    let searched_paths: Vec<String> = search_dirs
        .iter()
        .map(|p| p.to_string_lossy().into_owned())
        .collect();

    if let Some(custom) = &options.binary_path {
        if is_executable_file(custom) {
            return Ok(ResolvedEnv {
                kubectl_path: custom.to_path_buf(),
                kubeconfig_path: options.kubeconfig_path.clone(),
                env_vars,
                searched_paths,
                shell_env_loaded,
            });
        }
        return Err(KubectlError::KubectlNotFound { searched_paths });
    }

    for dir in &search_dirs {
        let candidate = dir.join(if cfg!(windows) {
            "kubectl.exe"
        } else {
            "kubectl"
        });
        if is_executable_file(&candidate) {
            return Ok(ResolvedEnv {
                kubectl_path: candidate,
                kubeconfig_path: options.kubeconfig_path.clone(),
                env_vars,
                searched_paths,
                shell_env_loaded,
            });
        }
    }

    #[cfg(windows)]
    if let Some(found) = probe_windows_where_kubectl(&env_vars).await {
        return Ok(ResolvedEnv {
            kubectl_path: found,
            kubeconfig_path: options.kubeconfig_path.clone(),
            env_vars,
            searched_paths,
            shell_env_loaded,
        });
    }

    Err(KubectlError::KubectlNotFound { searched_paths })
}

pub async fn check_environment_status(options: &KubectlOptions) -> EnvironmentStatus {
    match resolve_environment(options).await {
        Ok(env) => {
            let version = probe_kubectl_client_version(&env).await;
            EnvironmentStatus {
                ok: true,
                kubectl_path: Some(env.kubectl_path.to_string_lossy().into_owned()),
                kubectl_version: version,
                searched_paths: env.searched_paths,
                shell_env_loaded: env.shell_env_loaded,
                error: None,
            }
        }
        Err(err) => {
            let searched = match &err {
                KubectlError::KubectlNotFound { searched_paths } => searched_paths.clone(),
                _ => Vec::new(),
            };
            EnvironmentStatus {
                ok: false,
                kubectl_path: None,
                kubectl_version: None,
                searched_paths: searched,
                shell_env_loaded: false,
                error: Some(err),
            }
        }
    }
}

async fn probe_kubectl_client_version(env: &ResolvedEnv) -> Option<String> {
    let mut cmd = Command::new(&env.kubectl_path);
    #[cfg(windows)]
    cmd.creation_flags(0x0800_0000);
    cmd.args(["version", "--client", "-o", "json"])
        .env_clear()
        .envs(&env.env_vars)
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .kill_on_drop(true);

    let out = tokio::time::timeout(Duration::from_secs(4), cmd.output())
        .await
        .ok()?
        .ok()?;
    if !out.status.success() {
        return None;
    }
    let val: serde_json::Value = serde_json::from_slice(&out.stdout).ok()?;
    val.get("clientVersion")
        .and_then(|c| c.get("gitVersion"))
        .and_then(|v| v.as_str())
        .map(|s| s.to_string())
}

#[cfg(unix)]
async fn merge_login_shell_env(env_vars: &mut HashMap<String, String>) -> bool {
    let shell = env_vars
        .get("SHELL")
        .cloned()
        .filter(|s| !s.is_empty())
        .unwrap_or_else(|| "/bin/zsh".to_string());

    let mut cmd = Command::new(&shell);
    cmd.args(["-l", "-c", "env -0"])
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::null())
        .kill_on_drop(true);

    let Ok(Ok(output)) = tokio::time::timeout(Duration::from_secs(3), cmd.output()).await else {
        return false;
    };

    if !output.status.success() {
        return false;
    }

    let mut loaded = false;
    for chunk in output.stdout.split(|&b| b == 0) {
        if chunk.is_empty() {
            continue;
        }
        let s = String::from_utf8_lossy(chunk);
        if let Some((k, v)) = s.split_once('=')
            && !k.is_empty()
        {
            env_vars.insert(k.to_string(), v.to_string());
            loaded = true;
        }
    }
    loaded
}

#[cfg(windows)]
fn get_env_ci<'a>(env_vars: &'a HashMap<String, String>, key: &str) -> Option<&'a str> {
    env_vars
        .iter()
        .find(|(k, _)| k.eq_ignore_ascii_case(key))
        .map(|(_, v)| v.as_str())
        .filter(|v| !v.trim().is_empty())
}

#[cfg(windows)]
async fn probe_windows_where_kubectl(env_vars: &HashMap<String, String>) -> Option<PathBuf> {
    let mut cmd = Command::new("where.exe");
    cmd.creation_flags(0x0800_0000);
    cmd.arg("kubectl")
        .env_clear()
        .envs(env_vars)
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::null())
        .kill_on_drop(true);
    let out = tokio::time::timeout(Duration::from_secs(2), cmd.output())
        .await
        .ok()?
        .ok()?;
    if !out.status.success() {
        return None;
    }
    let stdout = String::from_utf8_lossy(&out.stdout);
    stdout
        .lines()
        .map(str::trim)
        .filter(|line| !line.is_empty())
        .map(PathBuf::from)
        .find(|p| is_executable_file(p))
}

fn common_kubectl_dirs(env_vars: &HashMap<String, String>) -> Vec<PathBuf> {
    #[cfg(unix)]
    let mut dirs = vec![
        PathBuf::from("/opt/homebrew/bin"),
        PathBuf::from("/usr/local/bin"),
        PathBuf::from("/usr/bin"),
        PathBuf::from("/bin"),
        PathBuf::from("/opt/homebrew/share/google-cloud-sdk/bin"),
        PathBuf::from("/usr/local/share/google-cloud-sdk/bin"),
    ];

    #[cfg(not(unix))]
    let mut dirs: Vec<PathBuf> = Vec::new();

    #[cfg(windows)]
    {
        if let Some(pf) = get_env_ci(env_vars, "ProgramFiles") {
            let pf_path = PathBuf::from(pf);
            dirs.push(pf_path.join("Docker\\Docker\\resources\\bin"));
            dirs.push(pf_path.join("Rancher Desktop\\resources\\resources\\win32\\bin"));
            dirs.push(pf_path.join("Kubernetes\\Minikube"));
            dirs.push(pf_path.join("kubectl"));
        }
        if let Some(local) = get_env_ci(env_vars, "LOCALAPPDATA") {
            let local_path = PathBuf::from(local);
            dirs.push(local_path.join("Programs\\Rancher Desktop\\resources\\resources\\win32\\bin"));
            dirs.push(local_path.join("Microsoft\\WinGet\\Links"));
        }
        if let Some(pdata) = get_env_ci(env_vars, "ProgramData") {
            dirs.push(PathBuf::from(pdata).join("chocolatey\\bin"));
        }
        if let Some(profile) = get_env_ci(env_vars, "USERPROFILE")
            .map(PathBuf::from)
            .or_else(dirs::home_dir)
        {
            dirs.push(profile.join("scoop\\shims"));
            dirs.push(profile.join(".azure-kubectl"));
            dirs.push(profile.join(".kube"));
            dirs.push(profile.join("bin"));
        }
        dirs.push(PathBuf::from("C:\\kubectl"));
        dirs.push(PathBuf::from("C:\\Program Files\\kubectl"));
    }

    #[cfg(unix)]
    if let Some(home) = env_vars
        .get("HOME")
        .map(PathBuf::from)
        .or_else(dirs::home_dir)
    {
        dirs.push(home.join(".local/bin"));
        dirs.push(home.join(".krew/bin"));
        dirs.push(home.join("bin"));
        dirs.push(home.join("google-cloud-sdk/bin"));
    }
    dirs
}

fn is_executable_file(path: &Path) -> bool {
    if !path.is_file() {
        return false;
    }
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        if let Ok(meta) = std::fs::metadata(path) {
            return meta.permissions().mode() & 0o111 != 0;
        }
        false
    }
    #[cfg(not(unix))]
    {
        true
    }
}
