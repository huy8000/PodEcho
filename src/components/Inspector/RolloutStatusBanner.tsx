import {
  AlertTriangle,
  Check,
  CheckCircle2,
  Loader2,
  ScrollText,
  X,
} from "lucide-react";
import { useI18n } from "../../i18n";
import { useAppStore } from "../../stores/appStore";
import type { RolloutPhase } from "../../types/k8s";

function computeProgressPercent(
  phase: RolloutPhase,
  desired: number,
  updated: number,
  available: number,
  oldReplicas: number,
): number {
  if (phase === "succeeded") return 100;
  if (phase === "superseded" || phase === "timed_out" || phase === "failed" || phase === "disconnected") {
    return 100;
  }
  if (phase === "initiated") return 14;
  const target = Math.max(desired, 1);
  // Deployment availability includes old replicas. Count only availability attributable to updated replicas.
  const updatedAvailable = Math.min(updated, Math.max(0, available - oldReplicas));
  const ratio =
    (Math.min(updated, target) * 0.45 +
      Math.min(updatedAvailable, target) * 0.45 +
      (oldReplicas === 0 ? target * 0.1 : 0)) /
    target;
  return Math.round(Math.max(22, Math.min(94, 18 + ratio * 76)));
}

export function RolloutStatusBanner() {
  const { t } = useI18n();
  const {
    rolloutProgress,
    rolloutTriggerError,
    workbenchTab,
    setWorkbenchTab,
    dismissRolloutBanner,
  } = useAppStore();

  if (!rolloutProgress && !rolloutTriggerError) return null;

  if (rolloutTriggerError) {
    return (
      <div className="flex items-center justify-between gap-3 border-b border-[var(--border-subtle)] bg-[var(--bg-log-error)] px-4 py-2 text-xs text-[var(--status-danger)]">
        <div className="flex min-w-0 items-center gap-2">
          <AlertTriangle className="h-3.5 w-3.5 shrink-0" />
          <span className="truncate font-medium">
            {t("rollout.triggerError", { error: rolloutTriggerError })}
          </span>
        </div>
        <button
          type="button"
          onClick={dismissRolloutBanner}
          className="shrink-0 rounded-md p-1 text-[var(--status-danger)]/80 transition hover:bg-[var(--bg-hover)] hover:text-[var(--status-danger)]"
          title={t("rollout.dismiss")}
        >
          <X className="h-3.5 w-3.5" />
        </button>
      </div>
    );
  }

  if (!rolloutProgress) return null;

  const {
    phase,
    message,
    desiredReplicas,
    updatedReplicas,
    availableReplicas,
    oldReplicas,
    newPodNames,
  } = rolloutProgress;

  const isSuccess = phase === "succeeded";
  const isSuperseded = phase === "superseded";
  const isError =
    phase === "timed_out" || phase === "failed" || phase === "disconnected";
  const isRunning = !isSuccess && !isSuperseded && !isError;

  const phaseLabel =
    phase === "initiated"
      ? t("rollout.phase.initiated")
      : phase === "waiting_for_new_pods"
        ? t("rollout.phase.waiting")
        : phase === "succeeded"
          ? t("rollout.phase.succeeded")
          : phase === "superseded"
            ? t("rollout.phase.superseded")
            : phase === "timed_out"
              ? t("rollout.phase.timed_out")
              : phase === "failed"
                ? t("rollout.phase.failed")
                : t("rollout.phase.disconnected");

  const activeStep = isSuccess ? 3 : phase === "waiting_for_new_pods" ? 2 : 1;
  const percent = computeProgressPercent(
    phase,
    desiredReplicas,
    updatedReplicas,
    availableReplicas,
    oldReplicas,
  );

  const barColorClass = isSuccess
    ? "bg-[var(--status-ok)]"
    : isSuperseded
      ? "bg-[var(--status-warn)]"
      : isError
        ? "bg-[var(--status-danger)]"
        : "bg-[var(--text-accent)]";

  const accentTextClass = isSuccess
    ? "text-[var(--status-ok)]"
    : isSuperseded
      ? "text-[var(--status-warn)]"
      : isError
        ? "text-[var(--status-danger)]"
        : "text-[var(--text-accent)]";

  return (
    <div className="relative shrink-0 border-b border-[var(--border-subtle)] bg-[var(--bg-surface)]">
      <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2 px-4 py-2.5 text-xs">
        {/* 左侧：状态图标 + 阶段标题 + 简洁副文案 */}
        <div className="flex min-w-0 items-center gap-2.5">
          <span className={`shrink-0 ${accentTextClass}`}>
            {isSuccess ? (
              <CheckCircle2 className="h-4 w-4" />
            ) : isError || isSuperseded ? (
              <AlertTriangle className="h-4 w-4" />
            ) : (
              <Loader2 className="h-4 w-4 animate-spin" />
            )}
          </span>

          <div className="flex min-w-0 items-center gap-2">
            <span className={`shrink-0 font-semibold ${accentTextClass}`}>
              {phaseLabel}
            </span>
            {(isError || isSuperseded) && message && (
              <span
                className="truncate text-[11px] text-[var(--text-secondary)]"
                title={message}
              >
                {message}
              </span>
            )}
          </div>

          {/* 精简三步进度节点 */}
          {!isSuperseded && !isError && (
            <div className="hidden items-center gap-1.5 sm:flex">
              <StepNode
                label={t("rollout.step.initiated")}
                state={activeStep > 1 || isSuccess ? "done" : "active"}
              />
              <span className="h-px w-3 bg-[var(--border-strong)]" />
              <StepNode
                label={t("rollout.step.waiting")}
                state={
                  isSuccess
                    ? "done"
                    : activeStep === 2
                      ? "active"
                      : "pending"
                }
              />
              <span className="h-px w-3 bg-[var(--border-strong)]" />
              <StepNode
                label={t("rollout.step.ready")}
                state={isSuccess ? "done" : "pending"}
              />
            </div>
          )}
        </div>

        {/* 右侧：副本指标 + 新副本标签 + 快捷跳转日志 + 关闭 */}
        <div className="flex shrink-0 items-center gap-2">
          {!isSuperseded && !isError && (
            <div className="font-mono-log flex items-center gap-1.5 text-[11px]">
              <span className="rounded-md bg-[var(--bg-window)] px-2 py-0.5 text-[var(--text-primary)]">
                {t("rollout.metric.updated", {
                  updated: updatedReplicas,
                  desired: desiredReplicas,
                })}
              </span>
              <span className="rounded-md bg-[var(--bg-window)] px-2 py-0.5 text-[var(--text-secondary)]">
                {t("rollout.metric.available", {
                  available: availableReplicas,
                  desired: desiredReplicas,
                })}
              </span>
              {oldReplicas > 0 && (
                <span className="rounded-md bg-[var(--bg-window)] px-2 py-0.5 text-[var(--status-warn)]">
                  {t("rollout.metric.old", { old: oldReplicas })}
                </span>
              )}
            </div>
          )}

          {newPodNames.length > 0 && (
            <span
              className="font-mono-log hidden max-w-[190px] truncate rounded-md border border-[var(--border-subtle)] bg-[var(--bg-window)] px-2 py-0.5 text-[10px] text-[var(--text-secondary)] md:inline-block"
              title={`${t("rollout.newPods")}: ${newPodNames.join(", ")}`}
            >
              {t("rollout.newPods")}: {newPodNames[0]}
              {newPodNames.length > 1 ? ` +${newPodNames.length - 1}` : ""}
            </span>
          )}

          {workbenchTab !== "logs" && (
            <button
              type="button"
              onClick={() => setWorkbenchTab("logs")}
              className="inline-flex items-center gap-1 rounded-md border border-[var(--border-subtle)] bg-[var(--bg-window)] px-2 py-0.5 text-[11px] font-medium text-[var(--text-accent)] transition hover:border-[var(--text-accent)]/50 hover:bg-[var(--bg-selected)]"
            >
              <ScrollText className="h-3 w-3" />
              <span>{t("rollout.viewLogs")}</span>
            </button>
          )}

          <button
            type="button"
            onClick={dismissRolloutBanner}
            className="rounded-md p-1 text-[var(--text-muted)] transition hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
            title={t("rollout.dismiss")}
          >
            <X className="h-3.5 w-3.5" />
          </button>
        </div>
      </div>

      {/* 底部 2px 平滑进度条 */}
      <div className="h-[2px] w-full overflow-hidden bg-[var(--border-subtle)]">
        <div
          style={{ width: `${percent}%` }}
          className={`h-full transition-all duration-500 ease-out ${barColorClass} ${
            isRunning ? "animate-pulse" : ""
          }`}
        />
      </div>
    </div>
  );
}

function StepNode({
  label,
  state,
}: {
  label: string;
  state: "done" | "active" | "pending";
}) {
  return (
    <span className="inline-flex items-center gap-1 text-[11px]">
      {state === "done" ? (
        <span className="flex h-3.5 w-3.5 items-center justify-center rounded-full bg-[var(--status-ok)]/15 text-[var(--status-ok)]">
          <Check className="h-2.5 w-2.5 stroke-[2.5]" />
        </span>
      ) : state === "active" ? (
        <span className="flex h-3.5 w-3.5 items-center justify-center rounded-full bg-[var(--bg-selected)]">
          <span className="h-1.5 w-1.5 animate-pulse rounded-full bg-[var(--text-accent)]" />
        </span>
      ) : (
        <span className="h-2 w-2 rounded-full border border-[var(--border-strong)]" />
      )}
      <span
        className={
          state === "active"
            ? "font-medium text-[var(--text-primary)]"
            : state === "done"
              ? "text-[var(--text-secondary)]"
              : "text-[var(--text-muted)]"
        }
      >
        {label}
      </span>
    </span>
  );
}
