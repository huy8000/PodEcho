import { CheckCircle2, Download, Loader2, RotateCcw, Sparkles, X } from "lucide-react";
import { useI18n } from "../../i18n";
import { useUpdaterStore } from "../../stores/updaterStore";

function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  const kb = bytes / 1024;
  if (kb < 1024) return `${kb.toFixed(1)} KB`;
  return `${(kb / 1024).toFixed(1)} MB`;
}

export function UpdateToast() {
  const { t } = useI18n();
  const {
    status,
    dialogOpen,
    toastDismissed,
    updateInfo,
    downloadedBytes,
    totalBytes,
    downloadUpdate,
    installAndRelaunch,
    ignoreCurrentUpdate,
    dismissToast,
    openDialog,
  } = useUpdaterStore();

  const visible =
    !dialogOpen &&
    !toastDismissed &&
    !!updateInfo &&
    (status === "available" ||
      status === "downloading" ||
      status === "downloaded");

  if (!visible || !updateInfo) return null;

  const progressPct =
    totalBytes && totalBytes > 0
      ? Math.min(100, Math.round((downloadedBytes / totalBytes) * 100))
      : null;

  return (
    <aside
      aria-live="polite"
      className="fixed right-4 bottom-4 z-50 w-[340px] max-w-[calc(100vw-2rem)] rounded-xl border border-[var(--border-strong)] bg-[var(--bg-surface)] p-3.5 text-xs text-[var(--text-primary)] shadow-xl"
    >
      {status === "available" && (
        <div className="space-y-2.5">
          <div className="flex items-start justify-between gap-2">
            <div className="flex items-center gap-2 font-semibold text-[var(--text-primary)]">
              <Sparkles className="h-4 w-4 shrink-0 text-[var(--text-accent)]" />
              <span>
                {t("update.toast.availableTitle", { version: updateInfo.version })}
              </span>
            </div>
            <button
              type="button"
              onClick={dismissToast}
              title={t("update.btn.later")}
              className="rounded-md p-0.5 text-[var(--text-muted)] transition hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
            >
              <X className="h-3.5 w-3.5" />
            </button>
          </div>
          <p className="text-[11px] leading-relaxed text-[var(--text-secondary)]">
            {t("update.toast.availableDesc")}
          </p>
          <div className="flex items-center justify-between gap-2 pt-0.5">
            <button
              type="button"
              onClick={ignoreCurrentUpdate}
              className="rounded-md px-1.5 py-1 text-[11px] text-[var(--text-muted)] transition hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
            >
              {t("update.btn.ignore")}
            </button>
            <div className="flex items-center gap-1.5">
              <button
                type="button"
                onClick={openDialog}
                className="h-7 rounded-lg border border-[var(--border-strong)] bg-[var(--bg-window)] px-2.5 text-[11px] font-medium text-[var(--text-secondary)] transition hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
              >
                {t("update.btn.viewDetails")}
              </button>
              <button
                type="button"
                onClick={() => void downloadUpdate()}
                className="inline-flex h-7 items-center gap-1 rounded-lg bg-[var(--text-accent)] px-2.5 text-[11px] font-medium text-white transition hover:brightness-110"
              >
                <Download className="h-3 w-3" />
                {t("update.btn.updateNow")}
              </button>
            </div>
          </div>
        </div>
      )}

      {status === "downloading" && (
        <div className="space-y-2">
          <div className="flex items-center justify-between gap-2">
            <div className="flex items-center gap-2 font-medium text-[var(--text-primary)]">
              <Loader2 className="h-3.5 w-3.5 shrink-0 animate-spin text-[var(--text-accent)]" />
              <span>
                {t("update.toast.downloadingTitle", {
                  version: updateInfo.version,
                })}
              </span>
            </div>
            <button
              type="button"
              onClick={openDialog}
              className="text-[11px] font-medium text-[var(--text-accent)] hover:underline"
            >
              {t("update.btn.viewDetails")}
            </button>
          </div>
          <div className="h-1.5 w-full overflow-hidden rounded-full bg-[var(--bg-hover)]">
            {progressPct !== null ? (
              <div
                className="h-full rounded-full bg-[var(--text-accent)] transition-[width] duration-150"
                style={{ width: `${progressPct}%` }}
              />
            ) : (
              <div className="h-full w-1/3 animate-pulse rounded-full bg-[var(--text-accent)]" />
            )}
          </div>
          <div className="text-right font-mono-log text-[10px] text-[var(--text-muted)]">
            {progressPct !== null
              ? `${progressPct}% · ${formatBytes(downloadedBytes)} / ${formatBytes(totalBytes!)}`
              : formatBytes(downloadedBytes)}
          </div>
        </div>
      )}

      {status === "downloaded" && (
        <div className="space-y-2.5">
          <div className="flex items-start justify-between gap-2">
            <div className="flex items-center gap-2 font-semibold text-[var(--status-ok)]">
              <CheckCircle2 className="h-4 w-4 shrink-0" />
              <span>
                {t("update.toast.readyTitle", { version: updateInfo.version })}
              </span>
            </div>
            <button
              type="button"
              onClick={dismissToast}
              title={t("update.btn.later")}
              className="rounded-md p-0.5 text-[var(--text-muted)] transition hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
            >
              <X className="h-3.5 w-3.5" />
            </button>
          </div>
          <p className="text-[11px] leading-relaxed text-[var(--text-secondary)]">
            {t("update.toast.readyDesc")}
          </p>
          <div className="flex items-center justify-end gap-1.5 pt-0.5">
            <button
              type="button"
              onClick={dismissToast}
              className="h-7 rounded-lg border border-[var(--border-strong)] bg-[var(--bg-window)] px-2.5 text-[11px] font-medium text-[var(--text-secondary)] transition hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
            >
              {t("update.btn.later")}
            </button>
            <button
              type="button"
              onClick={() => void installAndRelaunch()}
              className="inline-flex h-7 items-center gap-1 rounded-lg bg-[var(--text-accent)] px-2.5 text-[11px] font-medium text-white transition hover:brightness-110"
            >
              <RotateCcw className="h-3 w-3" />
              {t("update.btn.installRestart")}
            </button>
          </div>
        </div>
      )}
    </aside>
  );
}
