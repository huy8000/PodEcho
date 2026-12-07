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

  if (!selectedTarget || selectedTarget.kind !== "Deployment") return null;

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
                ns: selectedNamespace,
                name: selectedTarget.name,
              })}
            </p>

            <dl className="mt-3 space-y-1.5 rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-window)] px-3 py-2.5 text-xs">
              <div className="flex justify-between gap-3">
                <dt className="text-[var(--text-muted)]">集群 Context</dt>
                <dd className="font-mono-log font-medium text-[var(--text-primary)]">
                  {selectedContext}
                </dd>
              </div>
              <div className="flex justify-between gap-3">
                <dt className="text-[var(--text-muted)]">命名空间</dt>
                <dd className="font-mono-log font-medium text-[var(--text-primary)]">
                  {selectedNamespace}
                </dd>
              </div>
              <div className="flex justify-between gap-3">
                <dt className="text-[var(--text-muted)]">Deployment</dt>
                <dd className="font-mono-log font-semibold text-[var(--status-danger)]">
                  {selectedTarget.name}
                </dd>
              </div>
            </dl>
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
            onClick={() => void executeDeploymentRestart()}
            className="rounded-lg bg-[var(--status-danger)] px-3.5 py-1.5 text-xs font-medium text-white hover:opacity-90"
          >
            {t("rollout.confirmBtn")}
          </button>
        </div>
      </div>
    </dialog>
  );
}
