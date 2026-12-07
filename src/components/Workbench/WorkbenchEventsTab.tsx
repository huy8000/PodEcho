import { AlertTriangle, RefreshCw, ShieldAlert } from "lucide-react";
import { useI18n } from "../../i18n";
import { useAppStore } from "../../stores/appStore";
import { formatKubectlError } from "../../types/k8s";

export function WorkbenchEventsTab() {
  const { t } = useI18n();
  const { selectedTarget, eventsState, loadingEvents, loadTargetEvents } =
    useAppStore();

  if (!selectedTarget) return null;

  return (
    <div className="scroller flex-1 overflow-y-auto px-6 py-5">
      <div className="mx-auto max-w-4xl space-y-3">
        <div className="flex items-center justify-between">
          <span className="text-[11px] font-semibold uppercase tracking-wider text-[var(--text-muted)]">
            {t("ev.title")}
            {eventsState?.status === "loaded"
              ? ` (${eventsState.data.length})`
              : ""}
          </span>
          <button
            type="button"
            onClick={() => void loadTargetEvents()}
            disabled={loadingEvents}
            className="flex items-center gap-1 rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-2.5 py-1 text-[11px] text-[var(--text-secondary)] transition hover:border-[var(--border-strong)] hover:text-[var(--text-primary)]"
          >
            <RefreshCw
              className={`h-3 w-3 ${loadingEvents ? "animate-spin" : ""}`}
            />
            <span>{t("ev.refresh")}</span>
          </button>
        </div>

        {loadingEvents && !eventsState ? (
          <div className="rounded-2xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] py-14 text-center text-xs text-[var(--text-muted)]">
            {t("ev.loading")}
          </div>
        ) : !eventsState ? null : eventsState.status === "forbidden" ? (
          <div className="flex items-start gap-2.5 rounded-2xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-4 text-xs text-[var(--status-warn)]">
            <ShieldAlert className="mt-0.5 h-4 w-4 shrink-0" />
            <div>
              <div className="font-medium">{t("ev.forbiddenTitle")}</div>
              <div className="mt-1 text-[11px] text-[var(--text-secondary)]">
                {t("ev.forbiddenDesc")}
              </div>
            </div>
          </div>
        ) : eventsState.status === "error" ? (
          <div className="flex items-start gap-2.5 rounded-2xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-4 text-xs text-[var(--status-danger)]">
            <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" />
            <div>
              <div className="font-medium">
                {formatKubectlError(eventsState.data).title}
              </div>
              <div className="mt-1 text-[11px] text-[var(--text-secondary)]">
                {formatKubectlError(eventsState.data).detail}
              </div>
            </div>
          </div>
        ) : eventsState.data.length === 0 ? (
          <div className="rounded-2xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-4 py-14 text-center text-xs text-[var(--text-muted)]">
            {t("ev.empty")}
          </div>
        ) : (
          <div className="space-y-2">
            {eventsState.data.map((ev) => {
              const isWarning = ev.eventType === "Warning";
              return (
                <div
                  key={ev.uid}
                  className="rounded-2xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-4 py-3 text-xs"
                >
                  <div className="flex items-center justify-between gap-2">
                    <div className="flex items-center gap-2">
                      <span
                        className={`rounded-md px-2 py-0.5 text-[10px] font-semibold ${
                          isWarning
                            ? "bg-[var(--bg-log-error)] text-[var(--status-danger)]"
                            : "bg-[var(--bg-window)] text-[var(--text-secondary)]"
                        }`}
                      >
                        {ev.reason}
                      </span>
                      <span className="text-[11px] text-[var(--text-secondary)]">
                        {ev.involvedKind}/{ev.involvedName}
                      </span>
                    </div>
                    <span className="font-mono-log shrink-0 text-[10px] text-[var(--text-muted)]">
                      {ev.count > 1 ? `×${ev.count} · ` : ""}
                      {formatEventTime(ev.timestamp)}
                    </span>
                  </div>
                  <p className="mt-1.5 break-words text-[11px] leading-relaxed text-[var(--text-primary)]">
                    {ev.message}
                  </p>
                </div>
              );
            })}
          </div>
        )}
      </div>
    </div>
  );
}

function formatEventTime(ts: string | null): string {
  if (!ts) return "-";
  const tIdx = ts.indexOf("T");
  if (tIdx === -1) return ts;
  return ts.slice(tIdx + 1).replace("Z", "").slice(0, 8);
}
