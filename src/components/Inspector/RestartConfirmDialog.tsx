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
    desiredReplicas,
    readyReplicas,
    mode,
    rolloutPermission,
    checkingRolloutPerm,
    podDeletePermission,
    checkingPodDeletePerm,
    executing,
    error,
  } = pendingRestart;

  const isDeployment = kind === "Deployment";
  const activeMode = isDeployment ? mode : "direct";
  const activeChecking =
    activeMode === "rollout" ? checkingRolloutPerm : checkingPodDeletePerm;
  const activePermission =
    activeMode === "rollout" ? rolloutPermission : podDeletePermission;

  const blockedByPerm = Boolean(activePermission && !activePermission.allowed);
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
        <div className="flex items-start gap-3">
          <div className="mt-0.5 rounded-lg bg-[var(--bg-sidebar)] p-2 text-[var(--status-warn)]">
            <RotateCcw className="h-5 w-5" />
          </div>
          <div className="min-w-0 flex-1">
            <h1
              id="restart-confirm-title"
              className="text-base font-semibold text-[var(--text-primary)]"
            >
              {t("restart.title")}
            </h1>

            <dl className="mt-3 space-y-1.5 rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-window)] px-3 py-2.5 text-xs">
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

            {isDeployment ? (
              <div className="mt-3 space-y-2">
                <label
                  className={`flex cursor-pointer items-start gap-2.5 rounded-lg border px-3 py-2.5 transition-colors ${
                    activeMode === "rollout"
                      ? "border-[var(--accent)] bg-[var(--bg-active)]"
                      : "border-[var(--border-subtle)] bg-[var(--bg-window)] hover:bg-[var(--bg-hover)]"
                  }`}
                >
                  <input
                    type="radio"
                    name="restart-mode"
                    value="rollout"
                    checked={activeMode === "rollout"}
                    disabled={executing}
                    onChange={() => setPendingRestartMode("rollout")}
                    className="mt-0.5 accent-[var(--accent)]"
                  />
                  <div className="min-w-0 flex-1">
                    <div className="text-xs font-medium text-[var(--text-primary)]">
                      {t("restart.mode.rollout")}
                    </div>
                    <p className="mt-0.5 text-[11px] leading-relaxed text-[var(--text-secondary)]">
                      {t("restart.mode.rolloutDesc", {
                        ready: readyReplicas ?? 0,
                        desired: desiredReplicas ?? 0,
                      })}
                    </p>
                  </div>
                </label>

                <label
                  className={`flex cursor-pointer items-start gap-2.5 rounded-lg border px-3 py-2.5 transition-colors ${
                    activeMode === "direct"
                      ? "border-[var(--accent)] bg-[var(--bg-active)]"
                      : "border-[var(--border-subtle)] bg-[var(--bg-window)] hover:bg-[var(--bg-hover)]"
                  }`}
                >
                  <input
                    type="radio"
                    name="restart-mode"
                    value="direct"
                    checked={activeMode === "direct"}
                    disabled={executing}
                    onChange={() => setPendingRestartMode("direct")}
                    className="mt-0.5 accent-[var(--accent)]"
                  />
                  <div className="min-w-0 flex-1">
                    <div className="text-xs font-medium text-[var(--text-primary)]">
                      {t("restart.mode.direct")}
                    </div>
                    <p className="mt-0.5 text-[11px] leading-relaxed text-[var(--text-secondary)]">
                      {t("restart.mode.directDesc")}
                    </p>
                  </div>
                </label>
              </div>
            ) : (
              <p className="mt-3 text-xs leading-relaxed text-[var(--text-secondary)]">
                {t("restart.mode.directDesc")}
              </p>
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
          </div>
        </div>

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
