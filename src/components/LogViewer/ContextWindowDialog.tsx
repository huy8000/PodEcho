import { useEffect, useRef } from "react";
import { Copy, X } from "lucide-react";
import { useI18n } from "../../i18n";
import { useAppStore } from "../../stores/appStore";

export function ContextWindowDialog() {
  const { t } = useI18n();
  const { contextWindow, closeContextWindow, copyTextToClipboard } =
    useAppStore();
  const dialogRef = useRef<HTMLDialogElement>(null);

  useEffect(() => {
    const dialog = dialogRef.current;
    if (!dialog) return;
    if (contextWindow) {
      if (!dialog.open) {
        dialog.showModal();
      }
    } else if (dialog.open) {
      dialog.close();
    }
  }, [contextWindow]);

  const handlePointerDown = (e: React.PointerEvent<HTMLDialogElement>) => {
    const dialog = dialogRef.current;
    if (!dialog) return;
    const rect = dialog.getBoundingClientRect();
    const outside =
      e.clientX < rect.left ||
      e.clientX > rect.right ||
      e.clientY < rect.top ||
      e.clientY > rect.bottom;
    if (outside) {
      closeContextWindow();
    }
  };

  if (!contextWindow) return null;

  const copyAll = () => {
    const text = contextWindow.entries
      .map((e) => (e.timestamp ? `${e.timestamp} ${e.message}` : e.message))
      .join("\n");
    void copyTextToClipboard(
      text,
      t("ctx.copiedAll", { count: contextWindow.entries.length }),
    );
  };

  return (
    <dialog
      ref={dialogRef}
      aria-labelledby="ctx-window-title"
      onClose={closeContextWindow}
      onPointerDown={handlePointerDown}
      className="w-[820px] max-w-[92vw]"
    >
      <div className="flex max-h-[80vh] flex-col">
        <div className="flex shrink-0 items-center justify-between border-b border-[var(--border-subtle)] px-4 py-3">
          <div className="min-w-0">
            <h1
              id="ctx-window-title"
              className="text-sm font-semibold text-[var(--text-primary)]"
            >
              {t("ctx.title", {
                pod: contextWindow.podName,
                container: contextWindow.containerName,
              })}
            </h1>
            <p className="mt-0.5 text-[11px] text-[var(--text-muted)]">
              {t("ctx.subtitle", { anchorId: contextWindow.anchorId })}
            </p>
          </div>

          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={copyAll}
              className="flex items-center gap-1 rounded-md border border-[var(--border-strong)] bg-[var(--bg-window)] px-2.5 py-1 text-xs text-[var(--text-primary)] hover:bg-[var(--bg-hover)]"
            >
              <Copy className="h-3 w-3" />
              <span>{t("ctx.copyAll")}</span>
            </button>
            <button
              type="button"
              autoFocus
              onClick={closeContextWindow}
              className="rounded p-1 text-[var(--text-muted)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
              title={t("ctx.closeTooltip")}
            >
              <X className="h-4 w-4" />
            </button>
          </div>
        </div>

        <div className="scroller font-mono-log flex-1 overflow-y-auto px-3 py-2 text-[12px] leading-[20px]">
          {contextWindow.entries.map((entry) => {
            const isAnchor = entry.id === contextWindow.anchorId;
            return (
              <div
                key={entry.id}
                className={`flex items-baseline gap-2.5 rounded px-2 py-0.5 ${
                  isAnchor
                    ? "border-l-2 border-[var(--text-accent)] bg-[var(--bg-selected)] font-medium text-[var(--text-primary)]"
                    : "text-[var(--text-secondary)] hover:bg-[var(--bg-hover)]"
                }`}
              >
                <span className="w-11 shrink-0 select-none text-right text-[10px] opacity-55">
                  {entry.id}
                </span>
                <span className="w-[100px] shrink-0 select-none text-[11px] opacity-60">
                  {entry.timestamp
                    ? entry.timestamp.slice(entry.timestamp.indexOf("T") + 1).replace("Z", "").slice(0, 12)
                    : "--:--:--.---"}
                </span>
                <span className="min-w-0 flex-1 whitespace-pre-wrap break-all">
                  {entry.message}
                </span>
              </div>
            );
          })}
        </div>
      </div>
    </dialog>
  );
}
