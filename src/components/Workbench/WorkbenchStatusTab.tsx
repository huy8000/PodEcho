import { AlertTriangle, History, RefreshCw, ShieldAlert } from "lucide-react";
import { useAppStore } from "../../stores/appStore";
import { formatKubectlError } from "../../types/k8s";

export function WorkbenchStatusTab() {
  const {
    selectedTarget,
    eventsState,
    loadingEvents,
    loadTargetEvents,
    setPreviousMode,
    setWorkbenchTab,
  } = useAppStore();

  if (!selectedTarget) return null;

  return (
    <div className="scroller flex-1 overflow-y-auto px-6 py-5">
      <div className="mx-auto grid max-w-6xl grid-cols-1 gap-6 lg:grid-cols-2">
        {/* 左列：Pod 与容器状态 */}
        <section className="space-y-3">
          <div className="text-[11px] font-semibold uppercase tracking-wider text-[var(--text-muted)]">
            副本与容器状态 ({selectedTarget.pods.length})
          </div>

          <div className="space-y-2.5">
            {selectedTarget.pods.map((pod) => (
              <div
                key={pod.uid}
                className="rounded-2xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-4 py-3 text-xs"
              >
                <div className="flex items-center justify-between gap-2 border-b border-[var(--border-subtle)] pb-2">
                  <span className="font-mono-log truncate font-semibold text-[var(--text-primary)]">
                    {pod.name}
                  </span>
                  <span className="shrink-0 text-[11px] text-[var(--text-secondary)]">
                    {pod.phase} · {pod.readyContainers}/{pod.totalContainers} 就绪
                  </span>
                </div>

                <div className="mt-2.5 space-y-2">
                  {pod.containers.map((c) => (
                    <div
                      key={c.name}
                      className="flex items-center justify-between gap-2 text-[11px]"
                    >
                      <div className="flex min-w-0 items-center gap-2">
                        <span
                          className={`h-2 w-2 shrink-0 rounded-full ${
                            c.ready
                              ? "bg-[var(--status-ok)]"
                              : "bg-[var(--status-warn)]"
                          }`}
                        />
                        <span className="font-mono-log truncate font-medium text-[var(--text-primary)]">
                          {c.name}
                        </span>
                        <span
                          className={
                            c.stateReason
                              ? "font-medium text-[var(--status-danger)]"
                              : "text-[var(--text-muted)]"
                          }
                        >
                          {c.state}
                        </span>
                        {c.lastTerminationReason && (
                          <span className="truncate text-[var(--text-muted)]">
                            (上次：{c.lastTerminationReason}
                            {c.lastExitCode !== null
                              ? ` #${c.lastExitCode}`
                              : ""}
                            )
                          </span>
                        )}
                      </div>

                      <div className="flex shrink-0 items-center gap-2">
                        <span
                          className={`font-mono-log ${
                            c.restartCount > 0
                              ? "font-medium text-[var(--status-warn)]"
                              : "text-[var(--text-muted)]"
                          }`}
                        >
                          重启 {c.restartCount}
                        </span>
                        {c.restartCount > 0 && (
                          <button
                            type="button"
                            onClick={() => {
                              setWorkbenchTab("logs");
                              void setPreviousMode(true, pod.name, c.name);
                            }}
                            className="flex items-center gap-1 rounded-md border border-[var(--border-strong)] bg-[var(--bg-window)] px-2 py-0.5 text-[10px] text-[var(--text-primary)] transition hover:border-[var(--text-accent)] hover:text-[var(--text-accent)]"
                            title="查看该容器上一次运行日志 (--previous)"
                          >
                            <History className="h-2.5 w-2.5" />
                            <span>上次日志</span>
                          </button>
                        )}
                      </div>
                    </div>
                  ))}
                </div>
              </div>
            ))}
          </div>
        </section>

        {/* 右列：Kubernetes 事件 */}
        <section className="space-y-3">
          <div className="flex items-center justify-between">
            <span className="text-[11px] font-semibold uppercase tracking-wider text-[var(--text-muted)]">
              相关 Kubernetes 事件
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
              <span>刷新事件</span>
            </button>
          </div>

          {loadingEvents && !eventsState ? (
            <div className="rounded-2xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] py-12 text-center text-xs text-[var(--text-muted)]">
              正在加载事件...
            </div>
          ) : !eventsState ? null : eventsState.status === "forbidden" ? (
            <div className="flex items-start gap-2.5 rounded-2xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-4 text-xs text-[var(--status-warn)]">
              <ShieldAlert className="mt-0.5 h-4 w-4 shrink-0" />
              <div>
                <div className="font-medium">没有权限查看事件</div>
                <div className="mt-1 text-[11px] text-[var(--text-secondary)]">
                  当前账号缺少命名空间 Events 的读取权限，不影响正常查看日志。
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
            <div className="rounded-2xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-4 py-12 text-center text-xs text-[var(--text-muted)]">
              当前对象暂无相关 Kubernetes 事件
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
        </section>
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
