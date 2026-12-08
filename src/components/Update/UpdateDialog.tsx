import { useEffect, useRef } from "react";
import {
  AlertTriangle,
  CheckCircle2,
  Download,
  ExternalLink,
  Loader2,
  RefreshCw,
  RotateCcw,
  Sparkles,
  X,
} from "lucide-react";
import { ReleaseNotesMarkdown } from "./ReleaseNotesMarkdown";
import { useI18n } from "../../i18n";
import {
  getUpdateErrorMessageKey,
  useUpdaterStore,
} from "../../stores/updaterStore";

function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  const kb = bytes / 1024;
  if (kb < 1024) return `${kb.toFixed(1)} KB`;
  return `${(kb / 1024).toFixed(1)} MB`;
}

export function UpdateDialog() {
  const { t } = useI18n();
  const {
    currentVersion,
    status,
    dialogOpen,
    updateInfo,
    downloadedBytes,
    totalBytes,
    errorKind,
    errorMessage,
    downloadUpdate,
    retryUpdate,
    installAndRelaunch,
    ignoreCurrentUpdate,
    closeDialog,
    openReleasesPage,
  } = useUpdaterStore();

  const dialogRef = useRef<HTMLDialogElement>(null);

  useEffect(() => {
    const dialog = dialogRef.current;
    if (!dialog) return;

    if (dialogOpen) {
      if (!dialog.open) {
        dialog.showModal();
      }
    } else if (dialog.open) {
      dialog.close();
    }
  }, [dialogOpen]);

  const nonDismissible = status === "installing";

  const handlePointerDown = (e: React.PointerEvent<HTMLDialogElement>) => {
    if (nonDismissible) return;
    const dialog = dialogRef.current;
    if (!dialog) return;
    const rect = dialog.getBoundingClientRect();
    const outside =
      e.clientX < rect.left ||
      e.clientX > rect.right ||
      e.clientY < rect.top ||
      e.clientY > rect.bottom;
    if (outside) {
      closeDialog();
    }
  };

  const progressPct =
    totalBytes && totalBytes > 0
      ? Math.min(100, Math.round((downloadedBytes / totalBytes) * 100))
      : null;

  return (
    <dialog
      ref={dialogRef}
      aria-labelledby="update-dialog-title"
      onCancel={(e) => {
        if (nonDismissible) {
          e.preventDefault();
          return;
        }
        closeDialog();
      }}
      onClose={closeDialog}
      onPointerDown={handlePointerDown}
      className="w-[520px] max-w-[92vw] overflow-hidden outline-none"
    >
      <div className="bg-[var(--bg-surface)] p-5 text-[var(--text-primary)]">
        {/* Header */}
        <div className="flex items-center justify-between gap-3">
          <div className="flex items-center gap-2.5">
            <div className="flex h-8 w-8 shrink-0 items-center justify-center rounded-lg bg-[var(--bg-sidebar)] text-[var(--text-accent)]">
              {status === "error" ? (
                <AlertTriangle className="h-4 w-4 text-[var(--status-danger)]" />
              ) : status === "up_to_date" ? (
                <CheckCircle2 className="h-4 w-4 text-[var(--status-ok)]" />
              ) : (
                <Sparkles className="h-4 w-4" />
              )}
            </div>
            <h1
              id="update-dialog-title"
              className="text-base font-semibold leading-none"
            >
              {t("update.title")}
            </h1>
          </div>
          {!nonDismissible && (
            <button
              type="button"
              onClick={closeDialog}
              className="rounded-md p-1 text-[var(--text-muted)] outline-none transition hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
              title={t("common.close")}
            >
              <X className="h-4 w-4" />
            </button>
          )}
        </div>

        {/* Body */}
        <div className="mt-4 space-y-3 text-xs">
          {status === "checking" && (
            <div className="flex items-center gap-2.5 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-window)] px-4 py-5 text-[var(--text-secondary)]">
              <Loader2 className="h-4 w-4 shrink-0 animate-spin text-[var(--text-accent)]" />
              <span>{t("update.checking")}</span>
            </div>
          )}

          {status === "up_to_date" && (
            <div className="rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-window)] p-4">
              <div className="font-medium text-[var(--text-primary)]">
                {t("update.upToDateTitle")}
              </div>
              <p className="mt-1 text-[var(--text-secondary)]">
                {t("update.upToDateDesc", {
                  version: currentVersion || "—",
                })}
              </p>
            </div>
          )}

          {status === "available" && updateInfo && (
            <>
              <div className="rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-window)] px-4 py-3">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <span className="text-sm font-semibold text-[var(--text-primary)]">
                    {t("update.newVersionTitle", { version: updateInfo.version })}
                  </span>
                  <span className="font-mono-log rounded-full bg-[var(--bg-selected)] px-2 py-0.5 text-[11px] font-medium text-[var(--text-accent)]">
                    {t("update.versionTransition", {
                      current: updateInfo.currentVersion || currentVersion || "—",
                      latest: updateInfo.version,
                    })}
                  </span>
                </div>
              </div>

              <div className="space-y-1.5">
                <div className="flex items-center justify-between gap-2 text-[11px] font-medium text-[var(--text-muted)]">
                  <span>{t("update.releaseNotes")}</span>
                  <button
                    type="button"
                    onClick={() => void openReleasesPage()}
                    className="inline-flex items-center gap-1 font-normal text-[var(--text-muted)] transition hover:text-[var(--text-primary)]"
                  >
                    <ExternalLink className="h-3 w-3" />
                    {t("update.btn.manualDownload")}
                  </button>
                </div>
                <div className="scroller max-h-64 overflow-y-auto rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-window)] px-3.5 py-3 text-xs leading-relaxed text-[var(--text-secondary)]">
                  {updateInfo.body?.trim() ? (
                    <ReleaseNotesMarkdown content={updateInfo.body} />
                  ) : (
                    <span>{t("update.noReleaseNotes")}</span>
                  )}
                </div>
              </div>
            </>
          )}

          {status === "downloading" && (
            <div className="space-y-2.5 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-window)] p-4">
              <div className="flex items-center justify-between gap-2">
                <span className="flex items-center gap-2 font-medium text-[var(--text-primary)]">
                  <Loader2 className="h-3.5 w-3.5 animate-spin text-[var(--text-accent)]" />
                  {t("update.downloading")}
                </span>
                <span className="font-mono-log text-[11px] text-[var(--text-muted)]">
                  {totalBytes
                    ? `${formatBytes(downloadedBytes)} / ${formatBytes(totalBytes)} (${progressPct ?? 0}%)`
                    : formatBytes(downloadedBytes)}
                </span>
              </div>
              <div className="h-2 w-full overflow-hidden rounded-full bg-[var(--bg-hover)]">
                {progressPct !== null ? (
                  <div
                    className="h-full rounded-full bg-[var(--text-accent)] transition-[width] duration-150"
                    style={{ width: `${progressPct}%` }}
                  />
                ) : (
                  <div className="h-full w-1/3 animate-pulse rounded-full bg-[var(--text-accent)]" />
                )}
              </div>
            </div>
          )}

          {status === "downloaded" && (
            <div className="rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-window)] p-4">
              <div className="flex items-center gap-2 font-medium text-[var(--status-ok)]">
                <CheckCircle2 className="h-4 w-4 shrink-0" />
                <span>{t("update.downloadedTitle")}</span>
              </div>
              <p className="mt-1.5 leading-relaxed text-[var(--text-secondary)]">
                {t("update.downloadedDesc")}
              </p>
            </div>
          )}

          {status === "installing" && (
            <div className="flex items-center gap-2.5 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-window)] px-4 py-5 text-[var(--text-secondary)]">
              <Loader2 className="h-4 w-4 shrink-0 animate-spin text-[var(--text-accent)]" />
              <span>{t("update.installing")}</span>
            </div>
          )}

          {status === "error" && (
            <div className="space-y-2 rounded-xl border border-[var(--status-danger)]/35 bg-[var(--bg-log-error)] p-4">
              <div className="font-medium text-[var(--status-danger)]">
                {t("update.errorTitle")}
              </div>
              <p className="text-xs leading-relaxed text-[var(--text-primary)]">
                {t(getUpdateErrorMessageKey(errorKind))}
              </p>
              {errorMessage && (
                <details className="text-[11px] text-[var(--text-muted)]">
                  <summary className="cursor-pointer select-none hover:text-[var(--text-secondary)]">
                    {t("update.error.technicalDetails")}
                  </summary>
                  <div className="scroller mt-1.5 max-h-24 overflow-y-auto break-all rounded-lg bg-[var(--bg-surface)]/80 px-2.5 py-2 font-mono-log text-[11px] text-[var(--text-secondary)]">
                    {errorMessage}
                  </div>
                </details>
              )}
            </div>
          )}
        </div>

        {/* Footer actions */}
        <div className="mt-5 flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            {status === "error" && (
              <button
                type="button"
                onClick={() => void openReleasesPage()}
                className="inline-flex h-8 items-center gap-1.5 rounded-lg border border-[var(--border-strong)] bg-[var(--bg-window)] px-2.5 text-xs font-medium text-[var(--text-secondary)] transition hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
              >
                <ExternalLink className="h-3.5 w-3.5" />
                {t("update.btn.manualDownload")}
              </button>
            )}
            {status === "available" && (
              <button
                type="button"
                onClick={ignoreCurrentUpdate}
                className="h-8 rounded-lg px-2 text-xs text-[var(--text-muted)] transition hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
              >
                {t("update.btn.ignore")}
              </button>
            )}
          </div>

          <div className="ml-auto flex items-center gap-2">
            {(status === "up_to_date" || status === "error" || status === "checking") && (
              <button
                type="button"
                onClick={closeDialog}
                className="h-8 rounded-lg border border-[var(--border-strong)] bg-[var(--bg-window)] px-3 text-xs font-medium text-[var(--text-secondary)] transition hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
              >
                {t("common.close")}
              </button>
            )}

            {status === "downloading" && (
              <button
                type="button"
                onClick={closeDialog}
                className="h-8 rounded-lg border border-[var(--border-strong)] bg-[var(--bg-window)] px-3 text-xs font-medium text-[var(--text-secondary)] transition hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
              >
                {t("update.btn.backgroundDownload")}
              </button>
            )}

            {(status === "available" || status === "downloaded") && (
              <button
                type="button"
                onClick={closeDialog}
                className="h-8 rounded-lg border border-[var(--border-strong)] bg-[var(--bg-window)] px-3 text-xs font-medium text-[var(--text-secondary)] transition hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
              >
                {t("update.btn.later")}
              </button>
            )}

            {status === "available" && (
              <button
                type="button"
                onClick={() => void downloadUpdate()}
                className="inline-flex h-8 items-center gap-1.5 rounded-lg bg-[var(--text-accent)] px-3 text-xs font-medium text-white transition hover:brightness-110"
              >
                <Download className="h-3.5 w-3.5" />
                {t("update.btn.updateNow")}
              </button>
            )}

            {status === "downloaded" && (
              <button
                type="button"
                onClick={() => void installAndRelaunch()}
                className="inline-flex h-8 items-center gap-1.5 rounded-lg bg-[var(--text-accent)] px-3 text-xs font-medium text-white transition hover:brightness-110"
              >
                <RotateCcw className="h-3.5 w-3.5" />
                {t("update.btn.installRestart")}
              </button>
            )}

            {status === "error" && (
              <button
                type="button"
                onClick={() => void retryUpdate()}
                className="inline-flex h-8 items-center gap-1.5 rounded-lg bg-[var(--text-accent)] px-3 text-xs font-medium text-white transition hover:brightness-110"
              >
                <RefreshCw className="h-3.5 w-3.5" />
                {t("update.btn.retry")}
              </button>
            )}
          </div>
        </div>
      </div>
    </dialog>
  );
}
