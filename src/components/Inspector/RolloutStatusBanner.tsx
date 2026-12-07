import { AlertTriangle, CheckCircle2, Loader2, X } from "lucide-react";
import { useI18n } from "../../i18n";
import { useAppStore } from "../../stores/appStore";

export function RolloutStatusBanner() {
  const { t } = useI18n();
  const { rolloutProgress, rolloutTriggerError, dismissRolloutBanner } =
    useAppStore();

  if (!rolloutProgress && !rolloutTriggerError) return null;

  if (rolloutTriggerError) {
    return (
      <div className="flex items-center justify-between gap-3 border-b border-[var(--border-subtle)] bg-[var(--bg-sidebar)] px-4 py-2 text-xs text-[var(--status-danger)]">
        <div className="flex items-center gap-2">
          <AlertTriangle className="h-4 w-4 shrink-0" />
          <span>{t("rollout.triggerError", { error: rolloutTriggerError })}</span>
        </div>
        <button
          type="button"
          onClick={dismissRolloutBanner}
          className="rounded p-0.5 hover:bg-[var(--bg-hover)]"
          title={t("rollout.dismiss")}
        >
          <X className="h-3.5 w-3.5" />
        </button>
      </div>
    );
  }

  if (!rolloutProgress) return null;

  const { phase, message, desiredReplicas, updatedReplicas, availableReplicas, oldReplicas } =
    rolloutProgress;

  const isSuccess = phase === "succeeded";
  const isSuperseded = phase === "superseded";
  const isError =
    phase === "timed_out" || phase === "failed" || phase === "disconnected";

  const stepIndex = isSuccess
    ? 3
    : phase === "waiting_for_new_pods"
      ? 2
      : 1;

  return (
    <div
      className={`flex items-center justify-between gap-4 border-b border-[var(--border-subtle)] px-4 py-2 text-xs ${
        isSuccess
          ? "bg-[var(--bg-surface)] text-[var(--status-ok)]"
          : isSuperseded
            ? "bg-[var(--bg-sidebar)] text-[var(--status-warn)]"
            : isError
              ? "bg-[var(--bg-sidebar)] text-[var(--status-danger)]"
              : "bg-[var(--bg-surface)] text-[var(--text-accent)]"
      }`}
    >
      <div className="flex min-w-0 flex-1 flex-wrap items-center gap-3">
        <div className="flex items-center gap-1.5 font-medium">
          {isSuccess ? (
            <CheckCircle2 className="h-4 w-4 shrink-0" />
          ) : isError || isSuperseded ? (
            <AlertTriangle className="h-4 w-4 shrink-0" />
          ) : (
            <Loader2 className="h-4 w-4 shrink-0 animate-spin" />
          )}
          <span>{message}</span>
        </div>

        {/* 三步进度指示 */}
        <div className="flex items-center gap-1.5 text-[11px] text-[var(--text-secondary)]">
          <StepPill active={stepIndex >= 1} label="1. 重启已发起" />
          <span>→</span>
          <StepPill active={stepIndex >= 2} label="2. 等待新副本" />
          <span>→</span>
          <StepPill active={stepIndex >= 3} label="3. 新副本就绪" />
        </div>

        {!isSuperseded && !isError && (
          <span className="text-[11px] text-[var(--text-muted)]">
            已更新 {updatedReplicas}/{desiredReplicas} · 可用 {availableReplicas}/{desiredReplicas} · 旧副本 {oldReplicas}
          </span>
        )}
      </div>

      <button
        type="button"
        onClick={dismissRolloutBanner}
        className="shrink-0 rounded p-0.5 text-[var(--text-muted)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
        title={t("rollout.dismiss")}
      >
        <X className="h-3.5 w-3.5" />
      </button>
    </div>
  );
}

function StepPill({ active, label }: { active: boolean; label: string }) {
  return (
    <span
      className={`rounded px-1.5 py-0.5 ${
        active
          ? "bg-[var(--bg-selected)] font-medium text-[var(--text-accent)]"
          : "bg-[var(--bg-window)] text-[var(--text-muted)]"
      }`}
    >
      {label}
    </span>
  );
}
