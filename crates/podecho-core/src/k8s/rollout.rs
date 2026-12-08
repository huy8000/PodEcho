use std::collections::HashSet;
use std::sync::Arc;
use std::sync::atomic::{AtomicU64, Ordering};
use std::time::{Duration, Instant};

use tokio::sync::Mutex;
use tokio::task::JoinHandle;
use tokio_util::sync::CancellationToken;

use crate::env::{KubectlOptions, ResolvedEnv, resolve_environment};
use crate::k8s::models::{
    K8sDeployment, K8sList, K8sPod, K8sReplicaSet, LogSourceTarget, RestartPermissionStatus,
    RolloutPhase, RolloutProgressEvent,
};
use crate::kubectl::error::KubectlError;
use crate::kubectl::executor::{KubectlTarget, run_command};
use crate::logging::coordinator::LogStreamManager;

const DEFAULT_DEADLINE_SECS: u64 = 300;
const POLL_INTERVAL_MS: u64 = 1500;
const REVISION_ANNOTATION: &str = "deployment.kubernetes.io/revision";

#[derive(Debug, Clone)]
pub struct RolloutBinding {
    pub deployment_uid: String,
    pub target_generation: i64,
    pub target_revision: Option<String>,
    pub desired_replicas: u32,
    pub deadline_secs: u64,
}

/// 严格对齐 Kubernetes `rollout status` 语义评估单次滚动重启状态。
pub fn evaluate_rollout(
    binding: &RolloutBinding,
    dep: &K8sDeployment,
    elapsed_secs: u64,
) -> (RolloutPhase, String) {
    let current_gen = dep.metadata.generation.unwrap_or(0);
    if dep.metadata.uid != binding.deployment_uid || current_gen > binding.target_generation {
        return (
            RolloutPhase::Superseded,
            "本次重启已被后续发布取代".to_string(),
        );
    }

    for cond in &dep.status.conditions {
        if cond.condition_type == "Progressing"
            && cond.status == "False"
            && cond.reason.as_deref() == Some("ProgressDeadlineExceeded")
        {
            let detail = cond
                .message
                .clone()
                .unwrap_or_else(|| "Deployment 达到进度截止时间".to_string());
            return (
                RolloutPhase::TimedOut,
                format!("发布超时（ProgressDeadlineExceeded）：{detail}"),
            );
        }
    }

    if elapsed_secs >= binding.deadline_secs {
        return (
            RolloutPhase::TimedOut,
            format!("等待新副本就绪超时（已超过 {} 秒）", binding.deadline_secs),
        );
    }

    let observed_gen = dep.status.observed_generation.unwrap_or(0);
    if observed_gen < binding.target_generation {
        return (
            RolloutPhase::Initiated,
            "重启已发起，等待 Deployment 控制器处理新版本".to_string(),
        );
    }

    let desired = dep.spec.replicas.unwrap_or(binding.desired_replicas);
    let updated = dep.status.updated_replicas.unwrap_or(0);
    let available = dep.status.available_replicas.unwrap_or(0);
    let total = dep.status.replicas.unwrap_or(0);
    let old = total.saturating_sub(updated);

    if updated >= desired && available >= desired && total == updated {
        return (
            RolloutPhase::Succeeded,
            "新副本已全部可用，旧副本已退出".to_string(),
        );
    }

    (
        RolloutPhase::WaitingForNewPods,
        format!(
            "等待新副本就绪（已更新 {updated}/{desired}，可用 {available}/{desired}，旧副本剩余 {old}）"
        ),
    )
}

/// 通过 `kubectl auth can-i patch deployments/<name>` 校验滚动重启权限。
pub async fn check_deployment_restart_permission(
    options: &KubectlOptions,
    context: &str,
    namespace: &str,
    deployment_name: &str,
) -> RestartPermissionStatus {
    let env = match resolve_environment(options).await {
        Ok(e) => e,
        Err(err) => {
            return RestartPermissionStatus {
                allowed: false,
                reason: Some(format!("环境未就绪，已禁用滚动重启：{err}")),
                degraded: true,
            };
        }
    };

    let target = KubectlTarget::namespaced(context, namespace);
    let resource_arg = format!("deployments/{deployment_name}");
    match run_command(
        &env,
        Some(&target),
        &["auth", "can-i", "patch", &resource_arg],
        Duration::from_secs(6),
        &resource_arg,
        "patch",
    )
    .await
    {
        Ok(out) => {
            if out.trim().eq_ignore_ascii_case("yes") {
                RestartPermissionStatus {
                    allowed: true,
                    reason: None,
                    degraded: false,
                }
            } else {
                RestartPermissionStatus {
                    allowed: false,
                    reason: Some("当前账号缺少 patch deployments 权限，已禁用滚动重启".to_string()),
                    degraded: false,
                }
            }
        }
        Err(KubectlError::CommandFailed {
            exit_code: Some(1),
            detail,
        }) if detail.trim().eq_ignore_ascii_case("no") || detail.trim().is_empty() => {
            RestartPermissionStatus {
                allowed: false,
                reason: Some("当前账号缺少 patch deployments 权限，已禁用滚动重启".to_string()),
                degraded: false,
            }
        }
        Err(KubectlError::PermissionDenied { .. }) => RestartPermissionStatus {
            allowed: false,
            reason: Some("当前账号无权执行滚动重启（403 Forbidden）".to_string()),
            degraded: false,
        },
        Err(err) => RestartPermissionStatus {
            allowed: false,
            reason: Some(format!("无法确认重启权限（已禁用重启，不影响日志查看）：{err}")),
            degraded: true,
        },
    }
}

/// 通过 `kubectl auth can-i delete pods/<name>` 校验直接重启 Pod 权限。
pub async fn check_pod_delete_permission(
    options: &KubectlOptions,
    context: &str,
    namespace: &str,
    pod_name: &str,
) -> RestartPermissionStatus {
    let env = match resolve_environment(options).await {
        Ok(e) => e,
        Err(err) => {
            return RestartPermissionStatus {
                allowed: false,
                reason: Some(format!("环境未就绪，已禁用重启 Pod：{err}")),
                degraded: true,
            };
        }
    };

    let target = KubectlTarget::namespaced(context, namespace);
    let resource_arg = format!("pods/{pod_name}");
    match run_command(
        &env,
        Some(&target),
        &["auth", "can-i", "delete", &resource_arg],
        Duration::from_secs(6),
        &resource_arg,
        "delete",
    )
    .await
    {
        Ok(out) => {
            if out.trim().eq_ignore_ascii_case("yes") {
                RestartPermissionStatus {
                    allowed: true,
                    reason: None,
                    degraded: false,
                }
            } else {
                RestartPermissionStatus {
                    allowed: false,
                    reason: Some("当前账号缺少 delete pods 权限，已禁用直接重启".to_string()),
                    degraded: false,
                }
            }
        }
        Err(KubectlError::CommandFailed {
            exit_code: Some(1),
            detail,
        }) if detail.trim().eq_ignore_ascii_case("no") || detail.trim().is_empty() => {
            RestartPermissionStatus {
                allowed: false,
                reason: Some("当前账号缺少 delete pods 权限，已禁用直接重启".to_string()),
                degraded: false,
            }
        }
        Err(KubectlError::PermissionDenied { .. }) => RestartPermissionStatus {
            allowed: false,
            reason: Some("当前账号无权删除 Pod（403 Forbidden）".to_string()),
            degraded: false,
        },
        Err(err) => RestartPermissionStatus {
            allowed: false,
            reason: Some(format!("无法确认删除 Pod 权限（已禁用重启，不影响日志查看）：{err}")),
            degraded: true,
        },
    }
}

/// 通过 `kubectl delete pod <name> --wait=false` 触发控制器重建 Pod。
pub async fn delete_pod_for_restart(
    options: &KubectlOptions,
    context: &str,
    namespace: &str,
    pod_name: &str,
) -> Result<(), KubectlError> {
    let env = resolve_environment(options).await?;
    let target = KubectlTarget::namespaced(context, namespace);
    let resource_arg = format!("pods/{pod_name}");
    run_command(
        &env,
        Some(&target),
        &["delete", "pod", pod_name, "--wait=false"],
        Duration::from_secs(12),
        &resource_arg,
        "delete",
    )
    .await?;
    Ok(())
}

#[derive(Default)]
struct RolloutTrackerState {
    epoch: u64,
    active_cancel: Option<CancellationToken>,
    active_task: Option<JoinHandle<()>>,
}

pub struct RolloutTracker {
    state: Mutex<RolloutTrackerState>,
    counter: AtomicU64,
}

impl Default for RolloutTracker {
    fn default() -> Self {
        Self::new()
    }
}

impl RolloutTracker {
    pub fn new() -> Self {
        Self {
            state: Mutex::new(RolloutTrackerState::default()),
            counter: AtomicU64::new(1),
        }
    }

    async fn stop_inner(&self) -> u64 {
        let (epoch, cancel, handle) = {
            let mut guard = self.state.lock().await;
            guard.epoch = guard.epoch.wrapping_add(1);
            (
                guard.epoch,
                guard.active_cancel.take(),
                guard.active_task.take(),
            )
        };
        if let Some(cancel) = cancel {
            cancel.cancel();
        }
        if let Some(handle) = handle {
            let _ = handle.await;
        }
        epoch
    }

    pub async fn stop(&self) {
        let _ = self.stop_inner().await;
    }

    async fn is_epoch_current(&self, expected: u64) -> bool {
        self.state.lock().await.epoch == expected
    }

    #[allow(clippy::too_many_arguments)]
    pub async fn trigger_and_track<F>(
        &self,
        options: KubectlOptions,
        context: String,
        namespace: String,
        deployment_name: String,
        container_filter: Option<String>,
        stream_manager: Arc<LogStreamManager>,
        emit: F,
    ) -> Result<u64, KubectlError>
    where
        F: Fn(RolloutProgressEvent) + Send + Sync + 'static,
    {
        let my_epoch = self.stop_inner().await;

        let env = resolve_environment(&options).await?;
        let target = KubectlTarget::namespaced(&context, &namespace);
        let resource_hint = format!("deployment/{deployment_name}");

        let before_pods = get_pods_best_effort(&env, &target).await;
        let known_pod_uids: HashSet<String> =
            before_pods.iter().map(|p| p.metadata.uid.clone()).collect();

        if !self.is_epoch_current(my_epoch).await {
            return Ok(0);
        }

        // Bind to the API response for this patch. A later GET can already see a newer rollout.
        let raw = run_command(
            &env,
            Some(&target),
            &["rollout", "restart", &resource_hint, "-o", "json"],
            Duration::from_secs(12),
            &resource_hint,
            "patch",
        )
        .await?;

        let after_dep = parse_deployment(&raw)?;
        let Some(target_generation) = after_dep.metadata.generation else {
            return Err(KubectlError::CommandFailed {
                exit_code: None,
                detail: "重启响应缺少 Deployment generation，无法跟踪本次发布".to_string(),
            });
        };
        let desired_replicas = after_dep.spec.replicas.unwrap_or(1);
        let mut binding = RolloutBinding {
            deployment_uid: after_dep.metadata.uid,
            target_generation,
            target_revision: None,
            desired_replicas,
            deadline_secs: after_dep
                .spec
                .progress_deadline_seconds
                .unwrap_or(DEFAULT_DEADLINE_SECS)
                .clamp(30, 900),
        };
        let rollout_id = self.counter.fetch_add(1, Ordering::SeqCst);

        let mut guard = self.state.lock().await;
        if guard.epoch != my_epoch {
            return Ok(0);
        }

        let cancel = CancellationToken::new();
        guard.active_cancel = Some(cancel.clone());

        let init_updated = after_dep.status.updated_replicas.unwrap_or(0);
        let init_ready = after_dep.status.ready_replicas.unwrap_or(0);
        let init_available = after_dep.status.available_replicas.unwrap_or(0);
        let init_old = after_dep
            .status
            .replicas
            .unwrap_or(0)
            .saturating_sub(init_updated);

        let dep_name_for_task = deployment_name.clone();
        let handle = tokio::spawn(async move {
            if cancel.is_cancelled() {
                return;
            }

            // 在日志流中插入重启分界线，并开启 rollout guard 防止旧 Pod 退出关闭会话
            stream_manager.set_rollout_guard(true).await;
            stream_manager
                .insert_restart_boundary(format!(
                    "Deployment/{dep_name_for_task} 滚动重启已触发 · 自动接续新副本日志"
                ))
                .await;

            emit(RolloutProgressEvent {
                rollout_id,
                context: context.clone(),
                namespace: namespace.clone(),
                deployment_name: dep_name_for_task.clone(),
                phase: RolloutPhase::Initiated,
                desired_replicas,
                updated_replicas: init_updated,
                ready_replicas: init_ready,
                available_replicas: init_available,
                old_replicas: init_old,
                new_pod_names: Vec::new(),
                message: "重启已发起，正在等待新副本创建".to_string(),
                finished: false,
            });

            let started_at = Instant::now();
            let mut attached_pod_uids: HashSet<String> = HashSet::new();
            let mut discovered_new_pods: Vec<String> = Vec::new();

            loop {
                tokio::select! {
                    _ = cancel.cancelled() => {
                        stream_manager.set_rollout_guard(false).await;
                        return;
                    }
                    _ = tokio::time::sleep(Duration::from_millis(POLL_INTERVAL_MS)) => {}
                }

                let dep = match get_deployment(&env, &target, &dep_name_for_task).await {
                    Ok(d) => d,
                    Err(err) => {
                        stream_manager.set_rollout_guard(false).await;
                        emit(RolloutProgressEvent {
                            rollout_id,
                            context: context.clone(),
                            namespace: namespace.clone(),
                            deployment_name: deployment_name.clone(),
                            phase: RolloutPhase::Disconnected,
                            desired_replicas: binding.desired_replicas,
                            updated_replicas: 0,
                            ready_replicas: 0,
                            available_replicas: 0,
                            old_replicas: 0,
                            new_pod_names: discovered_new_pods.clone(),
                            message: format!("进度查询中断（不影响继续查看日志）：{err}"),
                            finished: true,
                        });
                        return;
                    }
                };

                let elapsed = started_at.elapsed().as_secs();
                let (phase, message) = evaluate_rollout(&binding, &dep, elapsed);

                // 若尚未被后续发布取代，则积极发现新 Pod 并立即接入日志流（不等 Ready）
                if !matches!(phase, RolloutPhase::Superseded) {
                    // The controller updates the revision asynchronously after the restart patch.
                    if dep.status.observed_generation == Some(binding.target_generation) {
                        binding.target_revision =
                            dep.metadata.annotations.get(REVISION_ANNOTATION).cloned();
                    }
                    let new_pods =
                        find_new_deployment_pods(&env, &target, &binding, &known_pod_uids).await;

                    let mut newly_attached_targets = Vec::new();
                    for pod in new_pods {
                        if attached_pod_uids.insert(pod.metadata.uid.clone()) {
                            discovered_new_pods.push(pod.metadata.name.clone());
                            for c in &pod.spec.containers {
                                if let Some(filter) = &container_filter
                                    && filter != &c.name
                                {
                                    continue;
                                }
                                newly_attached_targets.push(LogSourceTarget {
                                    pod_name: pod.metadata.name.clone(),
                                    container_name: c.name.clone(),
                                });
                            }
                        }
                    }
                    if !newly_attached_targets.is_empty() {
                        stream_manager
                            .attach_dynamic_targets(newly_attached_targets)
                            .await;
                    }
                }

                let desired = dep.spec.replicas.unwrap_or(binding.desired_replicas);
                let updated = dep.status.updated_replicas.unwrap_or(0);
                let ready = dep.status.ready_replicas.unwrap_or(0);
                let available = dep.status.available_replicas.unwrap_or(0);
                let total = dep.status.replicas.unwrap_or(0);
                let old = total.saturating_sub(updated);
                let finished = matches!(
                    phase,
                    RolloutPhase::Succeeded
                        | RolloutPhase::Superseded
                        | RolloutPhase::TimedOut
                        | RolloutPhase::Failed
                        | RolloutPhase::Disconnected
                );

                emit(RolloutProgressEvent {
                    rollout_id,
                    context: context.clone(),
                    namespace: namespace.clone(),
                    deployment_name: deployment_name.clone(),
                    phase,
                    desired_replicas: desired,
                    updated_replicas: updated,
                    ready_replicas: ready,
                    available_replicas: available,
                    old_replicas: old,
                    new_pod_names: discovered_new_pods.clone(),
                    message,
                    finished,
                });

                if finished {
                    stream_manager.set_rollout_guard(false).await;
                    return;
                }
            }
        });

        guard.active_task = Some(handle);
        Ok(rollout_id)
    }
}

async fn get_deployment(
    env: &ResolvedEnv,
    target: &KubectlTarget,
    name: &str,
) -> Result<K8sDeployment, KubectlError> {
    let hint = format!("deployment/{name}");
    let raw = run_command(
        env,
        Some(target),
        &["get", "deployment", name, "-o", "json"],
        Duration::from_secs(8),
        &hint,
        "get",
    )
    .await?;
    parse_deployment(&raw)
}

fn parse_deployment(raw: &str) -> Result<K8sDeployment, KubectlError> {
    serde_json::from_str(raw).map_err(|e| KubectlError::CommandFailed {
        exit_code: None,
        detail: format!("解析 Deployment JSON 失败: {e}"),
    })
}

async fn get_pods_best_effort(env: &ResolvedEnv, target: &KubectlTarget) -> Vec<K8sPod> {
    let Ok(raw) = run_command(
        env,
        Some(target),
        &["get", "pods", "-o", "json"],
        Duration::from_secs(8),
        "pods",
        "list",
    )
    .await
    else {
        return Vec::new();
    };
    serde_json::from_str::<K8sList<K8sPod>>(&raw)
        .map(|l| l.items)
        .unwrap_or_default()
}

async fn find_new_deployment_pods(
    env: &ResolvedEnv,
    target: &KubectlTarget,
    binding: &RolloutBinding,
    known_pod_uids: &HashSet<String>,
) -> Vec<K8sPod> {
    let pods = get_pods_best_effort(env, target).await;
    if pods.is_empty() {
        return Vec::new();
    }

    // 优先通过 ReplicaSet 精确归属定位新副本；若 ReplicaSet 无权限则降级识别重启后新创建的 ReplicaSet 所属 Pod
    let rs_raw = run_command(
        env,
        Some(target),
        &["get", "replicasets", "-o", "json"],
        Duration::from_secs(8),
        "replicasets",
        "list",
    )
    .await;

    if let Ok(raw) = rs_raw
        && let Ok(rs_list) = serde_json::from_str::<K8sList<K8sReplicaSet>>(&raw)
    {
        let mut owned_rs_uids: HashSet<String> = HashSet::new();
        for rs in rs_list.items {
            let owned_by_dep = rs
                .metadata
                .owner_references
                .iter()
                .any(|o| o.kind == "Deployment" && o.uid == binding.deployment_uid);
            if !owned_by_dep {
                continue;
            }
            if let Some(target_rev) = &binding.target_revision {
                let rs_rev = rs.metadata.annotations.get(REVISION_ANNOTATION);
                if rs_rev == Some(target_rev) {
                    owned_rs_uids.insert(rs.metadata.uid);
                }
            } else {
                owned_rs_uids.insert(rs.metadata.uid);
            }
        }

        if !owned_rs_uids.is_empty() {
            return pods
                .into_iter()
                .filter(|p| {
                    !known_pod_uids.contains(&p.metadata.uid)
                        && p.metadata
                            .owner_references
                            .iter()
                            .any(|o| o.kind == "ReplicaSet" && owned_rs_uids.contains(&o.uid))
                })
                .collect();
        }
    }

    // 降级：ReplicaSet 403 或 revision 尚未同步时，取重启后新出现且由 ReplicaSet 控制的 Pod
    pods.into_iter()
        .filter(|p| {
            !known_pod_uids.contains(&p.metadata.uid)
                && p.metadata
                    .owner_references
                    .iter()
                    .any(|o| o.kind == "ReplicaSet")
        })
        .collect()
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::k8s::models::{K8sDeploymentCondition, K8sDeploymentSpec, K8sDeploymentStatus, K8sObjectMeta};

    fn make_binding() -> RolloutBinding {
        RolloutBinding {
            deployment_uid: "dep-uid-1".to_string(),
            target_generation: 5,
            target_revision: Some("5".to_string()),
            desired_replicas: 2,
            deadline_secs: 300,
        }
    }

    fn make_dep(
        uid: &str,
        generation: i64,
        observed_generation: i64,
        desired: u32,
        total: u32,
        updated: u32,
        ready: u32,
        available: u32,
    ) -> K8sDeployment {
        K8sDeployment {
            metadata: K8sObjectMeta {
                uid: uid.to_string(),
                name: "web".to_string(),
                namespace: "default".to_string(),
                generation: Some(generation),
                creation_timestamp: None,
                labels: Default::default(),
                annotations: Default::default(),
                owner_references: vec![],
            },
            spec: K8sDeploymentSpec {
                replicas: Some(desired),
                progress_deadline_seconds: Some(300),
                template: None,
            },
            status: K8sDeploymentStatus {
                observed_generation: Some(observed_generation),
                replicas: Some(total),
                updated_replicas: Some(updated),
                ready_replicas: Some(ready),
                available_replicas: Some(available),
                unavailable_replicas: None,
                conditions: vec![],
            },
        }
    }

    #[test]
    fn stays_initiated_until_observed_generation_catches_up() {
        let b = make_binding();
        let dep = make_dep("dep-uid-1", 5, 4, 2, 2, 2, 2, 2);
        let (phase, _) = evaluate_rollout(&b, &dep, 2);
        assert_eq!(phase, RolloutPhase::Initiated);
    }

    #[test]
    fn waits_when_ready_but_not_yet_available() {
        let b = make_binding();
        let dep = make_dep("dep-uid-1", 5, 5, 2, 2, 2, 2, 1);
        let (phase, _) = evaluate_rollout(&b, &dep, 10);
        assert_eq!(phase, RolloutPhase::WaitingForNewPods);
    }

    #[test]
    fn waits_until_old_replicas_terminate() {
        let b = make_binding();
        let dep = make_dep("dep-uid-1", 5, 5, 2, 3, 2, 2, 2);
        let (phase, _) = evaluate_rollout(&b, &dep, 15);
        assert_eq!(phase, RolloutPhase::WaitingForNewPods);
    }

    #[test]
    fn succeeds_only_when_all_new_available_and_old_gone() {
        let b = make_binding();
        let dep = make_dep("dep-uid-1", 5, 5, 2, 2, 2, 2, 2);
        let (phase, _) = evaluate_rollout(&b, &dep, 20);
        assert_eq!(phase, RolloutPhase::Succeeded);
    }

    #[test]
    fn reports_superseded_when_newer_generation_appears() {
        let b = make_binding();
        let dep = make_dep("dep-uid-1", 6, 6, 2, 2, 2, 2, 2);
        let (phase, msg) = evaluate_rollout(&b, &dep, 20);
        assert_eq!(phase, RolloutPhase::Superseded);
        assert!(msg.contains("取代"));
    }

    #[cfg(unix)]
    #[tokio::test]
    async fn tracks_the_generation_returned_by_the_restart_patch() {
        use std::os::unix::fs::PermissionsExt;

        let dir = tempfile::tempdir().unwrap();
        let kubectl = dir.path().join("kubectl");
        std::fs::write(
            &kubectl,
            r#"#!/bin/sh
case " $* " in
  *" rollout restart deployment/web -o json "*) generation=6 ;;
  *" get deployment web "*) generation=7 ;;
  *" get pods "*) printf '{"items":[]}\n'; exit 0 ;;
  *) exit 2 ;;
esac
printf '{"metadata":{"name":"web","uid":"dep-uid","generation":%s},"status":{"observedGeneration":%s,"replicas":1,"updatedReplicas":1,"readyReplicas":1,"availableReplicas":1}}\n' "$generation" "$generation"
"#,
        )
        .unwrap();
        std::fs::set_permissions(&kubectl, std::fs::Permissions::from_mode(0o700)).unwrap();

        let tracker = RolloutTracker::new();
        let (send, mut events) = tokio::sync::mpsc::unbounded_channel();
        tracker
            .trigger_and_track(
                KubectlOptions {
                    binary_path: Some(kubectl),
                    kubeconfig_path: None,
                },
                "context".into(),
                "default".into(),
                "web".into(),
                None,
                Arc::new(LogStreamManager::new()),
                move |event| {
                    let _ = send.send(event);
                },
            )
            .await
            .unwrap();

        let finished = tokio::time::timeout(Duration::from_secs(10), async {
            loop {
                let event = events.recv().await.unwrap();
                if event.finished {
                    break event;
                }
            }
        })
        .await
        .unwrap();
        tracker.stop().await;
        assert_eq!(finished.phase, RolloutPhase::Superseded);
    }

    #[test]
    fn reports_timed_out_on_progress_deadline_or_elapsed() {
        let b = make_binding();
        let mut dep = make_dep("dep-uid-1", 5, 5, 2, 2, 1, 1, 1);
        dep.status.conditions.push(K8sDeploymentCondition {
            condition_type: "Progressing".to_string(),
            status: "False".to_string(),
            reason: Some("ProgressDeadlineExceeded".to_string()),
            message: Some("ReplicaSet timed out".to_string()),
        });
        let (phase, _) = evaluate_rollout(&b, &dep, 30);
        assert_eq!(phase, RolloutPhase::TimedOut);

        let dep2 = make_dep("dep-uid-1", 5, 5, 2, 2, 1, 1, 1);
        let (phase2, _) = evaluate_rollout(&b, &dep2, 300);
        assert_eq!(phase2, RolloutPhase::TimedOut);
    }

    #[tokio::test]
    async fn stop_bumps_epoch_and_invalidates_previous_epoch() {
        let tracker = RolloutTracker::new();
        let e1 = tracker.stop_inner().await;
        assert!(tracker.is_epoch_current(e1).await);
        tracker.stop().await;
        assert!(!tracker.is_epoch_current(e1).await);
    }
}
