import { useEffect, useRef, useState } from "react";
import {
  CheckCircle2,
  FileArchive,
  Loader2,
  ShieldCheck,
  X,
} from "lucide-react";
import { exportDiagnosticBundle } from "../../api/tauri";
import { useI18n } from "../../i18n";
import { formatKubectlError, type DiagnosticBundleResult, type KubectlError } from "../../types/k8s";

interface DiagnosticExportDialogProps {
  open: boolean;
  onClose: () => void;
  context: string;
  namespace: string;
  targetKind: string;
  targetName: string;
  podNames: string[];
}

export function DiagnosticExportDialog({
  open,
  onClose,
  context,
  namespace,
  targetKind,
  targetName,
  podNames,
}: DiagnosticExportDialogProps) {
  const { t } = useI18n();
  const dialogRef = useRef<HTMLDialogElement>(null);

  const [includePreviousLogs, setIncludePreviousLogs] = useState(true);
  const [logTailLines, setLogTailLines] = useState(500);
  const [includeDescribe, setIncludeDescribe] = useState(true);
  const [includeEvents, setIncludeEvents] = useState(true);
  const [includeMetrics, setIncludeMetrics] = useState(true);
  const [exporting, setExporting] = useState(false);
  const [result, setResult] = useState<DiagnosticBundleResult | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    const dialog = dialogRef.current;
    if (!dialog) return;
    if (open) {
      setResult(null);
      setError(null);
      if (!dialog.open) dialog.showModal();
    } else if (dialog.open) {
      dialog.close();
    }
  }, [open]);

  const handleExport = async () => {
    setExporting(true);
    setError(null);
    setResult(null);
    try {
      const res = await exportDiagnosticBundle({
        context,
        namespace,
        targetKind,
        targetName,
        podNames,
        includePreviousLogs,
        logTailLines,
        includeDescribe,
        includeEvents,
        includeMetrics,
      });
      if (res) {
        setResult(res);
      }
    } catch (err) {
      if (typeof err === "object" && err !== null && "kind" in err) {
        const mapped = formatKubectlError(err as KubectlError);
        setError(`${mapped.title}: ${mapped.detail}`);
      } else {
        setError(String(err));
      }
    } finally {
      setExporting(false);
    }
  };

  const handlePointerDown = (e: React.PointerEvent<HTMLDialogElement>) => {
    if (exporting) return;
    const dialog = dialogRef.current;
    if (!dialog) return;
    const rect = dialog.getBoundingClientRect();
    const outside =
      e.clientX < rect.left ||
      e.clientX > rect.right ||
      e.clientY < rect.top ||
      e.clientY > rect.bottom;
    if (outside) {
      onClose();
    }
  };

  return (
    <dialog
      ref={dialogRef}
      onCancel={(e) => {
        if (exporting) {
          e.preventDefault();
          return;
        }
        onClose();
      }}
      onClose={onClose}
      onPointerDown={handlePointerDown}
      className="w-[500px] max-w-[92vw] overflow-hidden outline-none"
    >
      <div className="bg-[var(--bg-surface)] p-5 text-[var(--text-primary)]">
        <div className="flex items-center justify-between gap-3">
          <div className="flex items-center gap-2.5">
            <div className="flex h-8 w-8 items-center justify-center rounded-lg bg-[var(--bg-selected)] text-[var(--text-accent)]">
              <FileArchive className="h-4 w-4" />
            </div>
            <div>
              <h2 className="text-sm font-semibold">{t("diag.title")}</h2>
              <p className="text-[11px] text-[var(--text-muted)]">
                {targetKind}/{targetName} · {namespace}
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="rounded-md p-1 text-[var(--text-muted)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        <div className="mt-4 space-y-3 text-xs">
          <div className="flex items-start gap-2 rounded-xl border border-emerald-500/30 bg-emerald-500/8 p-3 text-[11px] text-emerald-700 dark:text-emerald-300">
            <ShieldCheck className="mt-0.5 h-4 w-4 shrink-0" />
            <span>{t("diag.redactionNotice")}</span>
          </div>

          <div className="space-y-2 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-window)] p-3.5">
            <div className="text-[11px] font-semibold text-[var(--text-muted)]">
              {t("diag.contentsTitle")}
            </div>
            <label className="flex cursor-pointer items-center gap-2 text-xs text-[var(--text-primary)]">
              <input
                type="checkbox"
                checked={includeDescribe}
                onChange={(e) => setIncludeDescribe(e.target.checked)}
                className="rounded border-[var(--border-strong)]"
              />
              {t("diag.opt.describe")}
            </label>
            <label className="flex cursor-pointer items-center gap-2 text-xs text-[var(--text-primary)]">
              <input
                type="checkbox"
                checked={includeEvents}
                onChange={(e) => setIncludeEvents(e.target.checked)}
                className="rounded border-[var(--border-strong)]"
              />
              {t("diag.opt.events")}
            </label>
            <label className="flex cursor-pointer items-center gap-2 text-xs text-[var(--text-primary)]">
              <input
                type="checkbox"
                checked={includeMetrics}
                onChange={(e) => setIncludeMetrics(e.target.checked)}
                className="rounded border-[var(--border-strong)]"
              />
              {t("diag.opt.metrics")}
            </label>
            <label className="flex cursor-pointer items-center gap-2 text-xs text-[var(--text-primary)]">
              <input
                type="checkbox"
                checked={includePreviousLogs}
                onChange={(e) => setIncludePreviousLogs(e.target.checked)}
                className="rounded border-[var(--border-strong)]"
              />
              {t("diag.opt.previousLogs")}
            </label>

            <div className="flex items-center justify-between pt-1">
              <span className="text-xs text-[var(--text-secondary)]">
                {t("diag.opt.tailLines")}
              </span>
              <select
                value={logTailLines}
                onChange={(e) => setLogTailLines(Number(e.target.value))}
                className="h-7 rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-2 text-xs text-[var(--text-primary)]"
              >
                <option value={200}>{t("diag.opt.linesUnit", { count: 200 })}</option>
                <option value={500}>{t("diag.opt.linesUnit", { count: 500 })}</option>
                <option value={1000}>{t("diag.opt.linesUnit", { count: 1000 })}</option>
              </select>
            </div>
          </div>

          {error && (
            <div className="rounded-xl border border-[var(--status-danger)]/35 bg-[var(--bg-log-error)] p-3 text-xs text-[var(--status-danger)]">
              {error}
            </div>
          )}

          {result && (
            <div className="space-y-1 rounded-xl border border-emerald-500/35 bg-emerald-500/10 p-3 text-xs text-emerald-700 dark:text-emerald-300">
              <div className="flex items-center gap-1.5 font-semibold">
                <CheckCircle2 className="h-4 w-4" />
                {t("diag.exportSuccess")}
              </div>
              <div className="font-mono-log break-all text-[11px]">
                {result.savedPath}
              </div>
              <div className="text-[11px]">
                {result.redactedCount > 0
                  ? t("diag.exportStats", {
                      files: result.fileCount,
                      kb: Math.max(1, Math.round(result.totalBytes / 1024)),
                      redacted: result.redactedCount,
                    })
                  : t("diag.exportStatsClean", {
                      files: result.fileCount,
                      kb: Math.max(1, Math.round(result.totalBytes / 1024)),
                    })}
              </div>
            </div>
          )}
        </div>

        <div className="mt-5 flex justify-end gap-2">
          <button
            type="button"
            onClick={onClose}
            className="h-8 rounded-lg border border-[var(--border-strong)] bg-[var(--bg-window)] px-3 text-xs font-medium text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
          >
            {t("common.close")}
          </button>
          <button
            type="button"
            onClick={() => void handleExport()}
            disabled={exporting}
            className="inline-flex h-8 items-center gap-1.5 rounded-lg bg-[var(--text-accent)] px-3.5 text-xs font-medium text-white transition hover:brightness-110 disabled:opacity-50"
          >
            {exporting ? (
              <>
                <Loader2 className="h-3.5 w-3.5 animate-spin" />
                {t("diag.exporting")}
              </>
            ) : (
              <>
                <FileArchive className="h-3.5 w-3.5" />
                {result ? t("diag.reexportBtn") : t("diag.exportBtn")}
              </>
            )}
          </button>
        </div>
      </div>
    </dialog>
  );
}
