import {
  AlertTriangle,
  ChevronDown,
  ChevronRight,
  History,
  RefreshCw,
  ShieldAlert,
} from "lucide-react";
import { useAppStore } from "../../stores/appStore";
import { formatKubectlError } from "../../types/k8s";
import { RuntimeConfigTab } from "./RuntimeConfigTab";

export function StatusEventsPanel() {
  const {
    selectedTarget,
    inspectorOpen,
    inspectorTab,
    eventsState,
    loadingEvents,
    toggleInspector,
    setInspectorTab,
    loadTargetEvents,
    setPreviousMode,
  } = useAppStore();

  if (!selectedTarget) return null;

  const totalRestarts = selectedTarget.pods.reduce(
    (sum, p) => sum + p.restartCount,
    0,
  );
  const readyPods = selectedTarget.pods.filter(
    (p) => p.totalContainers > 0 && p.readyContainers === p.totalContainers,
  ).length;
  const desired =
    selectedTarget.desiredReplicas ?? selectedTarget.pods.length;
  const ready = selectedTarget.readyReplicas ?? readyPods;

  const abnormalReasons = Array.from(
    new Set(
      selectedTarget.pods.flatMap((p) =>
        p.containers
          .map((c) => c.stateReason)
          .filter((r): r is string => Boolean(r)),
      ),
    ),
  );

  return (
    <section className="shrink-0 border-b border-[var(--border-subtle)] bg-[var(--bg-surface)]">
      {/* 折叠摘要条 */}
      <div className="flex h-8 items-center justify-between px-4 text-xs">
        <button
          type="button"
          onClick={toggleInspector}
          className="flex items-center gap-2 text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
        >
          {inspectorOpen ? (
            <ChevronDown className="h-3.5 w-3.5" />
          ) : (
            <ChevronRight className="h-3.5 w-3.5" />
          )}
          <span className="font-medium text-[var(--text-primary)]">
            状态与事件
          </span>
          <span className="text-[var(--text-muted)]">·</span>
          <span
            className={
              ready < desired
                ? "text-[var(--status-warn)]"
                : "text-[var(--status-ok)]"
            }
          >
            就绪 {ready}/{desired}
          </span>
          <span className="text-[var(--text-muted)]">·</span>
          <span
            className={
              totalRestarts > 0
                ? "text-[var(--status-warn)]"
                : "text-[var(--text-secondary)]"
            }
          >
            重启 {totalRestarts} 次
          </span>
          {abnormalReasons.length > 0 && (
            <>
              <span className="text-[var(--text-muted)]">·</span>
              <span className="rounded bg-[var(--bg-sidebar)] px-1.5 py-0.5 text-[11px] font-medium text-[var(--status-danger)]">
                {abnormalReasons.join(", ")}
              </span>
            </>
          )}
        </button>

        {inspectorOpen && (
          <div className="flex items-center gap-2">
            <div className="flex overflow-hidden rounded border border-[var(--border-strong)] bg-[var(--bg-window)] text-[11px]">
              <button
                type="button"
                onClick={() => setInspectorTab("status")}
                className={`px-2 py-0.5 transition ${
                  inspectorTab === "status"
                    ? "bg-[var(--bg-selected)] font-medium text-[var(--text-accent)]"
                    : "text-[var(--text-secondary)] hover:bg-[var(--bg-hover)]"
                }`}
              >
                状态与事件
              </button>
              <button
                type="button"
                onClick={() => setInspectorTab("runtime")}
                className={`border-l border-[var(--border-strong)] px-2 py-0.5 transition ${
                  inspectorTab === "runtime"
                    ? "bg-[var(--bg-selected)] font-medium text-[var(--text-accent)]"
                    : "text-[var(--text-secondary)] hover:bg-[var(--bg-hover)]"
                }`}
              >
                运行信息与版本
              </button>
            </div>

            {inspectorTab === "status" && (
              <button
                type="button"
                onClick={() => void loadTargetEvents()}
                disabled={loadingEvents}
                className="flex items-center gap-1 rounded px-2 py-0.5 text-[11px] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
              >
                <RefreshCw
                  className={`h-3 w-3 ${loadingEvents ? "animate-spin" : ""}`}
                />
                <span>刷新事件</span>
              </button>
            )}
          </div>
        )}
      </div>

      {/* 展开内容区（限制高度，确保日志主体占主导空间） */}
      {inspectorOpen && inspectorTab === "runtime" && (
        <div className="scroller max-h-64 overflow-y-auto border-t border-[var(--border-subtle)] bg-[var(--bg-window)] px-4 py-3">
          <RuntimeConfigTab />
        </div>
      )}

      {inspectorOpen && inspectorTab === "status" && (
        <div className="scroller grid max-h-60 grid-cols-1 gap-4 overflow-y-auto border-t border-[var(--border-subtle)] bg-[var(--bg-window)] px-4 py-3 md:grid-cols-2">
          {/* 左侧：Pod 与容器状态 */}
          <div className="space-y-2">
            <div className="text-[11px] font-semibold uppercase tracking-wider text-[var(--text-muted)]">
              副本与容器状态 ({selectedTarget.pods.length})
            </div>
            <div className="space-y-1.5">
              {selectedTarget.pods.map((pod) => (
                <div
                  key={pod.uid}
                  className="rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-3 py-2 text-xs"
                >
                  <div className="flex items-center justify-between gap-2">
                    <span className="truncate font-medium text-[var(--text-primary)]">
                      {pod.name}
                    </span>
                    <span className="shrink-0 text-[11px] text-[var(--text-secondary)]">
                      {pod.phase} · {pod.readyContainers}/{pod.totalContainers}
                    </span>
                  </div>
                  <div className="mt-1.5 space-y-1">
                    {pod.containers.map((c) => (
                      <div
                        key={c.name}
                        className="flex items-center justify-between gap-2 text-[11px]"
                      >
                        <div className="flex min-w-0 items-center gap-1.5">
                          <span
                            className={`h-1.5 w-1.5 shrink-0 rounded-full ${
                              c.ready
                                ? "bg-[var(--status-ok)]"
                                : "bg-[var(--status-warn)]"
                            }`}
                          />
                          <span className="truncate font-mono-log text-[var(--text-primary)]">
                            {c.name}
                          </span>
                          <span
                            className={
                              c.stateReason
                                ? "text-[var(--status-danger)]"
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
                            className={
                              c.restartCount > 0
                                ? "text-[var(--status-warn)]"
                                : "text-[var(--text-muted)]"
                            }
                          >
                            重启 {c.restartCount}
                          </span>
                          {c.restartCount > 0 && (
                            <button
                              type="button"
                              onClick={() =>
                                void setPreviousMode(true, pod.name, c.name)
                              }
                              className="flex items-center gap-1 rounded border border-[var(--border-strong)] px-1.5 py-0.5 text-[10px] text-[var(--text-primary)] hover:bg-[var(--bg-hover)]"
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
          </div>

          {/* 右侧：Kubernetes 事件（严格区分无事件 vs 无权限） */}
          <div className="space-y-2">
            <div className="text-[11px] font-semibold uppercase tracking-wider text-[var(--text-muted)]">
              相关 Kubernetes 事件
            </div>

            {loadingEvents && !eventsState ? (
              <div className="py-6 text-center text-xs text-[var(--text-muted)]">
                正在加载事件...
              </div>
            ) : !eventsState ? null : eventsState.status === "forbidden" ? (
              <div className="flex items-start gap-2 rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-3 text-xs text-[var(--status-warn)]">
                <ShieldAlert className="mt-0.5 h-4 w-4 shrink-0" />
                <div>
                  <div className="font-medium">没有权限查看事件</div>
                  <div className="mt-0.5 text-[11px] text-[var(--text-secondary)]">
                    当前账号缺少当前命名空间 Events 的读取权限，不影响正常查看日志。
                  </div>
                </div>
              </div>
            ) : eventsState.status === "error" ? (
              <div className="flex items-start gap-2 rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-3 text-xs text-[var(--status-danger)]">
                <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" />
                <div>
                  <div className="font-medium">
                    {formatKubectlError(eventsState.data).title}
                  </div>
                  <div className="mt-0.5 text-[11px] text-[var(--text-secondary)]">
                    {formatKubectlError(eventsState.data).detail}
                  </div>
                </div>
              </div>
            ) : eventsState.data.length === 0 ? (
              <div className="rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-3 py-5 text-center text-xs text-[var(--text-muted)]">
                当前对象暂无相关 Kubernetes 事件
              </div>
            ) : (
              <div className="space-y-1.5">
                {eventsState.data.map((ev) => {
                  const isWarning = ev.eventType === "Warning";
                  return (
                    <div
                      key={ev.uid}
                      className="rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-3 py-2 text-xs"
                    >
                      <div className="flex items-center justify-between gap-2">
                        <div className="flex items-center gap-1.5">
                          <span
                            className={`rounded px-1.5 py-0.5 text-[10px] font-semibold ${
                              isWarning
                                ? "bg-[var(--bg-sidebar)] text-[var(--status-danger)]"
                                : "bg-[var(--bg-window)] text-[var(--text-secondary)]"
                            }`}
                          >
                            {ev.reason}
                          </span>
                          <span className="text-[11px] text-[var(--text-secondary)]">
                            {ev.involvedKind}/{ev.involvedName}
                          </span>
                        </div>
                        <span className="shrink-0 text-[10px] text-[var(--text-muted)]">
                          {ev.count > 1 ? `×${ev.count} · ` : ""}
                          {formatEventTime(ev.timestamp)}
                        </span>
                      </div>
                      <p className="mt-1 break-words text-[11px] leading-relaxed text-[var(--text-primary)]">
                        {ev.message}
                      </p>
                    </div>
                  );
                })}
              </div>
            )}
          </div>
        </div>
      )}
    </section>
  );
}

function formatEventTime(ts: string | null): string {
  if (!ts) return "-";
  const tIdx = ts.indexOf("T");
  if (tIdx === -1) return ts;
  return ts.slice(tIdx + 1).replace("Z", "").slice(0, 8);
}
