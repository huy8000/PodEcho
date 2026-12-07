import { useEffect, useRef } from "react";
import { AlertTriangle, RotateCcw } from "lucide-react";
import { useI18n } from "../../i18n";
import { useAppStore } from "../../stores/appStore";

export function RestartConfirmDialog() {
  const { t } = useI18n();
  const {
    pendingRestart,
    setPendingRestartMode,
    closeRestartDialog,
    confirmRestart,
  } = useAppStore();

  const dialogRef = useRef<HTMLDialogElement>(null);

  useEffect(() => {
    const dialog = dialogRef.current;
    if (!dialog) return;

    if (pendingRestart) {
      if (!dialog.open) {
        dialog.showModal();
      }
    } else if (dialog.open) {
      dialog.close();
    }
  }, [pendingRestart]);

  if (!pendingRestart) return null;

  const {
    context,
    namespace,
    kind,
    name,
    pods,
    mode,
    rolloutPermission,
    checkingRolloutPerm,
    podDeletePermission,
    checkingPodDeletePerm,
    executing,
    completedPods,
    error,
  } = pendingRestart;

  const isDeployment = kind === "Deployment";
  const activeMode = isDeployment ? mode : "direct";
  const activeChecking =
    activeMode === "rollout" ? checkingRolloutPerm : checkingPodDeletePerm;
  const activePermission =
    activeMode === "rollout" ? rolloutPermission : podDeletePermission;

  const blockedByPerm = !activeChecking && activePermission?.allowed !== true;
  const noPodsForDirect = activeMode === "direct" && pods.length === 0;
  const hasStandalone =
    activeMode === "direct" && pods.some((p) => !p.ownerKind);

  const targetSummary =
    activeMode === "direct" && pods.length > 0
      ? pods.length === 1
        ? pods[0].name
        : t("restart.multiPods", { count: pods.length })
      : name;

  const confirmDisabled =
    executing || activeChecking || blockedByPerm || noPodsForDirect;

  return (
    <dialog
      ref={dialogRef}
      aria-labelledby="restart-confirm-title"
      onClose={closeRestartDialog}
      className="w-[460px] max-w-[92vw]"
    >
      <div className="p-5">
        <div className="flex items-center gap-2.5">
          <div className="flex h-8 w-8 shrink-0 items-center justify-center rounded-lg bg-[var(--bg-sidebar)] text-[var(--status-warn)]">
            <RotateCcw className="h-4 w-4" />
          </div>
          <h1
            id="restart-confirm-title"
            className="text-base font-semibold leading-none text-[var(--text-primary)]"
          >
            {t("restart.title")}
          </h1>
        </div>

        <dl className="mt-4 space-y-1.5 rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-window)] px-3 py-2.5 text-xs">
          <div className="flex justify-between gap-3">
            <dt className="shrink-0 text-[var(--text-muted)]">Context</dt>
            <dd
              className="font-mono-log truncate font-medium text-[var(--text-primary)]"
              data-tooltip={context}
            >
              {context}
            </dd>
          </div>
          <div className="flex justify-between gap-3">
            <dt className="shrink-0 text-[var(--text-muted)]">Namespace</dt>
            <dd
              className="font-mono-log truncate font-medium text-[var(--text-primary)]"
              data-tooltip={namespace}
            >
              {namespace}
            </dd>
          </div>
          <div className="flex justify-between gap-3">
            <dt className="shrink-0 text-[var(--text-muted)]">{kind}</dt>
            <dd
              className="font-mono-log truncate font-semibold text-[var(--status-warn)]"
              data-tooltip={targetSummary}
            >
              {targetSummary}
            </dd>
          </div>
        </dl>

        {isDeployment && (
          <div className="mt-3 space-y-2">
            <label
              className={`flex cursor-pointer items-center gap-2.5 rounded-lg border px-3 py-2.5 transition-colors ${
                activeMode === "rollout"
                  ? "border-[var(--text-accent)] bg-[var(--bg-selected)]/60"
                  : "border-[var(--border-subtle)] bg-[var(--bg-window)] hover:bg-[var(--bg-hover)]"
              }`}
            >
              <input
                type="radio"
                name="restart-mode"
                value="rollout"
                checked={activeMode === "rollout"}
                disabled={executing || completedPods > 0}
                onChange={() => setPendingRestartMode("rollout")}
                className="h-3.5 w-3.5 shrink-0 accent-[var(--text-accent)]"
              />
              <span className="text-xs font-medium text-[var(--text-primary)]">
                {t("restart.mode.rollout")}
              </span>
            </label>

            <label
              className={`flex cursor-pointer items-center gap-2.5 rounded-lg border px-3 py-2.5 transition-colors ${
                activeMode === "direct"
                  ? "border-[var(--text-accent)] bg-[var(--bg-selected)]/60"
                  : "border-[var(--border-subtle)] bg-[var(--bg-window)] hover:bg-[var(--bg-hover)]"
              }`}
            >
              <input
                type="radio"
                name="restart-mode"
                value="direct"
                checked={activeMode === "direct"}
                disabled={executing || completedPods > 0}
                onChange={() => setPendingRestartMode("direct")}
                className="h-3.5 w-3.5 shrink-0 accent-[var(--text-accent)]"
              />
              <span className="text-xs font-medium text-[var(--text-primary)]">
                {t("restart.mode.direct")}
              </span>
            </label>
          </div>
        )}

        {hasStandalone && (
          <div className="mt-3 flex items-start gap-2 rounded-lg border border-[var(--border-strong)] bg-[var(--bg-window)] px-3 py-2 text-[11px] text-[var(--status-warn)]">
            <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0" />
            <span>{t("restart.standaloneWarn")}</span>
          </div>
        )}

        {blockedByPerm && activePermission?.reason && (
          <p className="mt-3 text-[11px] text-[var(--status-danger)]">
            {activePermission.reason}
          </p>
        )}

        {error && (
          <p className="mt-3 text-[11px] text-[var(--status-danger)]">
            {error}
          </p>
        )}

        <div className="mt-5 flex justify-end gap-2">
          <button
            type="button"
            autoFocus
            disabled={executing}
            onClick={closeRestartDialog}
            className="rounded-lg border border-[var(--border-strong)] bg-[var(--bg-window)] px-3.5 py-1.5 text-xs font-medium text-[var(--text-primary)] hover:bg-[var(--bg-hover)] disabled:opacity-50"
          >
            {t("common.cancel")}
          </button>
          <button
            type="button"
            disabled={confirmDisabled}
            onClick={() => {
              void confirmRestart();
            }}
            className={`rounded-lg px-3.5 py-1.5 text-xs font-medium text-white disabled:cursor-not-allowed disabled:opacity-50 ${
              activeMode === "direct"
                ? "bg-[var(--status-danger)] hover:brightness-110"
                : "bg-[var(--status-warn)] hover:brightness-110"
            }`}
          >
            {activeChecking
              ? t("restart.checkingPerm")
              : executing
                ? t("restart.executing")
                : t("restart.confirmBtn")}
          </button>
        </div>
      </div>
    </dialog>
  );
}
