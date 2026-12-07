import { useEffect, useRef } from "react";
import { AlertTriangle, RotateCcw } from "lucide-react";
import { useI18n } from "../../i18n";
import { useAppStore } from "../../stores/appStore";

export function PodRestartConfirmDialog() {
  const { t } = useI18n();
  const {
    pendingPodRestart,
    closePodRestartDialog,
    executePodDirectRestart,
  } = useAppStore();

  const dialogRef = useRef<HTMLDialogElement>(null);

  useEffect(() => {
    const dialog = dialogRef.current;
    if (!dialog) return;

    if (pendingPodRestart) {
      if (!dialog.open) {
        dialog.showModal();
      }
    } else if (dialog.open) {
      dialog.close();
    }
  }, [pendingPodRestart]);

  if (!pendingPodRestart) return null;

  const {
    context,
    namespace,
    pods,
    permission,
    checkingPermission,
    executing,
    error,
  } = pendingPodRestart;

  const hasStandalone = pods.some((p) => !p.ownerKind);
  const blockedByPerm = Boolean(permission && !permission.allowed);

  return (
    <dialog
      ref={dialogRef}
      aria-labelledby="pod-restart-confirm-title"
      onClose={closePodRestartDialog}
      className="w-[460px] max-w-[92vw]"
    >
      <div className="p-5">
        <div className="flex items-start gap-3">
          <div className="mt-0.5 rounded-lg bg-[var(--bg-sidebar)] p-2 text-[var(--status-danger)]">
            <RotateCcw className="h-5 w-5" />
          </div>
          <div className="min-w-0 flex-1">
            <h1
              id="pod-restart-confirm-title"
              className="text-base font-semibold text-[var(--text-primary)]"
            >
              {t("podRestart.title")}
            </h1>
            <p className="mt-1.5 text-xs leading-relaxed text-[var(--text-secondary)]">
              {t("podRestart.desc")}
            </p>

            <dl className="mt-3 space-y-1.5 rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-window)] px-3 py-2.5 text-xs">
              <div className="flex justify-between gap-3">
                <dt className="text-[var(--text-muted)]">Context</dt>
                <dd className="font-mono-log font-medium text-[var(--text-primary)]">
                  {context}
                </dd>
              </div>
              <div className="flex justify-between gap-3">
                <dt className="text-[var(--text-muted)]">Namespace</dt>
                <dd className="font-mono-log font-medium text-[var(--text-primary)]">
                  {namespace}
                </dd>
              </div>
              <div className="flex justify-between gap-3">
                <dt className="shrink-0 text-[var(--text-muted)]">Pod</dt>
                <dd className="font-mono-log truncate font-semibold text-[var(--status-danger)]">
                  {pods.length === 1
                    ? pods[0].name
                    : t("podRestart.multiPods", { count: pods.length })}
                </dd>
              </div>
            </dl>

            {hasStandalone && (
              <div className="mt-3 flex items-start gap-2 rounded-lg border border-[var(--border-strong)] bg-[var(--bg-window)] px-3 py-2 text-[11px] text-[var(--status-warn)]">
                <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0" />
                <span>{t("podRestart.standaloneWarn")}</span>
              </div>
            )}

            {blockedByPerm && permission?.reason && (
              <p className="mt-3 text-[11px] text-[var(--status-danger)]">
                {permission.reason}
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
            onClick={closePodRestartDialog}
            className="rounded-lg border border-[var(--border-strong)] bg-[var(--bg-window)] px-3.5 py-1.5 text-xs font-medium text-[var(--text-primary)] hover:bg-[var(--bg-hover)] disabled:opacity-50"
          >
            {t("common.cancel")}
          </button>
          <button
            type="button"
            disabled={checkingPermission || blockedByPerm || executing}
            onClick={() => void executePodDirectRestart()}
            className="rounded-lg bg-[var(--status-danger)] px-3.5 py-1.5 text-xs font-medium text-white hover:opacity-90 disabled:cursor-not-allowed disabled:opacity-45"
          >
            {checkingPermission
              ? t("podRestart.checkingPerm")
              : executing
                ? t("podRestart.executing")
                : t("podRestart.confirmBtn")}
          </button>
        </div>
      </div>
    </dialog>
  );
}
