import { useEffect, useRef } from "react";
import { RotateCw } from "lucide-react";
import { useI18n } from "../../i18n";
import { useAppStore } from "../../stores/appStore";

export function RolloutConfirmDialog() {
  const { t } = useI18n();
  const {
    selectedContext,
    selectedNamespace,
    selectedTarget,
    rolloutConfirmOpen,
    pendingRolloutTarget,
    restartPermission,
    checkingRestartPermission,
    setRolloutConfirmOpen,
    executeDeploymentRestart,
  } = useAppStore();

  const dialogRef = useRef<HTMLDialogElement>(null);

  useEffect(() => {
    const dialog = dialogRef.current;
    if (!dialog) return;

    if (rolloutConfirmOpen) {
      if (!dialog.open) {
        dialog.showModal();
      }
    } else if (dialog.open) {
      dialog.close();
    }
  }, [rolloutConfirmOpen]);

  const targetName =
    pendingRolloutTarget?.name ??
    (selectedTarget?.kind === "Deployment" ? selectedTarget.name : null);
  const targetContext = pendingRolloutTarget?.context ?? selectedContext;
  const targetNamespace = pendingRolloutTarget?.namespace ?? selectedNamespace;

  const perm = pendingRolloutTarget
    ? pendingRolloutTarget.permission
    : restartPermission;
  const checkingPerm = pendingRolloutTarget
    ? pendingRolloutTarget.checkingPermission
    : checkingRestartPermission;
  const blockedByPerm = Boolean(perm && !perm.allowed);

  if (!targetName) return null;

  return (
    <dialog
      ref={dialogRef}
      aria-labelledby="rollout-confirm-title"
      onClose={() => setRolloutConfirmOpen(false)}
      className="w-[460px] max-w-[92vw]"
    >
      <div className="p-5">
        <div className="flex items-start gap-3">
          <div className="mt-0.5 rounded-lg bg-[var(--bg-sidebar)] p-2 text-[var(--status-warn)]">
            <RotateCw className="h-5 w-5" />
          </div>
          <div className="min-w-0 flex-1">
            <h1
              id="rollout-confirm-title"
              className="text-base font-semibold text-[var(--text-primary)]"
            >
              {t("rollout.confirmTitle")}
            </h1>
            <p className="mt-1.5 text-xs leading-relaxed text-[var(--text-secondary)]">
              {t("rollout.confirmBody", {
                ns: targetNamespace,
                name: targetName,
              })}
            </p>

            <dl className="mt-3 space-y-1.5 rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-window)] px-3 py-2.5 text-xs">
              <div className="flex justify-between gap-3">
                <dt className="text-[var(--text-muted)]">Context</dt>
                <dd className="font-mono-log font-medium text-[var(--text-primary)]">
                  {targetContext}
                </dd>
              </div>
              <div className="flex justify-between gap-3">
                <dt className="text-[var(--text-muted)]">Namespace</dt>
                <dd className="font-mono-log font-medium text-[var(--text-primary)]">
                  {targetNamespace}
                </dd>
              </div>
              <div className="flex justify-between gap-3">
                <dt className="text-[var(--text-muted)]">Deployment</dt>
                <dd className="font-mono-log font-semibold text-[var(--status-danger)]">
                  {targetName}
                </dd>
              </div>
            </dl>

            {blockedByPerm && perm?.reason && (
              <p className="mt-3 text-[11px] text-[var(--status-danger)]">
                {perm.reason}
              </p>
            )}
          </div>
        </div>

        <div className="mt-5 flex justify-end gap-2">
          <button
            type="button"
            autoFocus
            onClick={() => setRolloutConfirmOpen(false)}
            className="rounded-lg border border-[var(--border-strong)] bg-[var(--bg-window)] px-3.5 py-1.5 text-xs font-medium text-[var(--text-primary)] hover:bg-[var(--bg-hover)]"
          >
            {t("common.cancel")}
          </button>
          <button
            type="button"
            disabled={checkingPerm || blockedByPerm}
            onClick={() => void executeDeploymentRestart()}
            className="rounded-lg bg-[var(--status-danger)] px-3.5 py-1.5 text-xs font-medium text-white hover:opacity-90 disabled:cursor-not-allowed disabled:opacity-45"
          >
            {checkingPerm
              ? t("wb.checkingRestartPerm")
              : t("rollout.confirmBtn")}
          </button>
        </div>
      </div>
    </dialog>
  );
}
