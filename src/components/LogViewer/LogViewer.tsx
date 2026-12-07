import { useEffect, useRef } from "react";
import { useVirtualizer } from "@tanstack/react-virtual";
import {
  ArrowDown,
  Pause,
  Play,
  RefreshCw,
  Terminal,
  WifiOff,
} from "lucide-react";
import { useAppStore } from "../../stores/appStore";
import { formatKubectlError } from "../../types/k8s";

export function LogViewer() {
  const {
    selectedContext,
    selectedNamespace,
    selectedTarget,
    logs,
    droppedCount,
    following,
    unreadWhilePaused,
    streamStatus,
    streamStatusReason,
    streamError,
    connectionError,
    switchPodOrContainer,
    reconnectStream,
    setFollowing,
    jumpToBottom,
    setCommandPaletteOpen,
  } = useAppStore();

  const scrollParentRef = useRef<HTMLDivElement>(null);

  const virtualizer = useVirtualizer({
    count: logs.length,
    getScrollElement: () => scrollParentRef.current,
    estimateSize: () => 22,
    overscan: 20,
    getItemKey: (index) => logs[index]?.id ?? index,
  });

  useEffect(() => {
    if (following && logs.length > 0) {
      virtualizer.scrollToIndex(logs.length - 1, { align: "end" });
    }
  }, [following, logs.length, virtualizer]);

  const handleScroll = () => {
    const el = scrollParentRef.current;
    if (!el) return;
    const distanceToBottom = el.scrollHeight - el.scrollTop - el.clientHeight;
    if (distanceToBottom > 36 && following) {
      setFollowing(false);
    }
  };

  if (connectionError && !selectedTarget) {
    const formatted = formatKubectlError(connectionError);
    return (
      <div className="flex flex-1 flex-col items-center justify-center p-8 text-center">
        <WifiOff className="h-9 w-9 text-[var(--status-danger)]" />
        <h2 className="mt-3 text-base font-semibold text-[var(--text-primary)]">
          {formatted.title}
        </h2>
        <p className="mt-1.5 max-w-md text-xs leading-relaxed text-[var(--text-secondary)]">
          {formatted.detail}
        </p>
      </div>
    );
  }

  if (!selectedTarget) {
    return (
      <div className="flex flex-1 flex-col">
        <div
          data-tauri-drag-region
          className="flex h-11 items-center border-b border-[var(--border-subtle)] px-4 text-xs text-[var(--text-secondary)]"
        >
          <span>
            {selectedContext || "未选择集群"} / {selectedNamespace || "-"}
          </span>
        </div>
        <div className="flex flex-1 flex-col items-center justify-center p-8 text-center">
          <Terminal className="h-9 w-9 text-[var(--text-muted)] opacity-60" />
          <p className="mt-3 text-sm font-medium text-[var(--text-primary)]">
            按 <kbd className="rounded border border-[var(--border-strong)] px-1.5 py-0.5 text-xs">⌘K</kbd> 快速查找服务或 Pod
          </p>
          <p className="mt-1 text-xs text-[var(--text-secondary)]">
            也可以从左侧导航栏直接点击任意工作负载或 Pod 打开实时日志流
          </p>
          <button
            type="button"
            onClick={() => setCommandPaletteOpen(true)}
            className="mt-4 rounded-lg border border-[var(--border-strong)] bg-[var(--bg-surface)] px-3.5 py-1.5 text-xs font-medium text-[var(--text-primary)] hover:bg-[var(--bg-hover)]"
          >
            打开快速搜索 (⌘K)
          </button>
        </div>
      </div>
    );
  }

  const currentPod =
    selectedTarget.pods.find((p) => p.name === selectedTarget.selectedPodName) ??
    selectedTarget.pods[0];
  const containers = currentPod?.containers ?? [];

  return (
    <div className="flex min-w-0 flex-1 flex-col bg-[var(--bg-window)]">
      {/* 头部：目标与 Pod / Container 选择 */}
      <header
        data-tauri-drag-region
        className="flex h-11 shrink-0 items-center justify-between border-b border-[var(--border-subtle)] bg-[var(--bg-surface)] px-4"
      >
        <div className="flex min-w-0 items-center gap-2 text-xs">
          <span className="truncate text-[var(--text-secondary)]">
            {selectedContext} / {selectedNamespace}
          </span>
          <span className="text-[var(--text-muted)]">/</span>
          <span className="truncate font-semibold text-[var(--text-primary)]">
            {selectedTarget.kind} {selectedTarget.name}
          </span>
        </div>

        <div className="flex items-center gap-2">
          {selectedTarget.pods.length > 1 && (
            <select
              value={selectedTarget.selectedPodName}
              onChange={(e) => void switchPodOrContainer(e.target.value)}
              className="max-w-[220px] rounded border border-[var(--border-strong)] bg-[var(--bg-window)] px-2 py-1 text-xs text-[var(--text-primary)] outline-none"
              title="选择 Pod"
            >
              {selectedTarget.pods.map((p) => (
                <option key={p.uid} value={p.name}>
                  {p.name}
                </option>
              ))}
            </select>
          )}

          {containers.length > 0 && (
            <select
              value={selectedTarget.selectedContainerName}
              onChange={(e) =>
                void switchPodOrContainer(
                  selectedTarget.selectedPodName,
                  e.target.value,
                )
              }
              className="max-w-[160px] rounded border border-[var(--border-strong)] bg-[var(--bg-window)] px-2 py-1 text-xs text-[var(--text-primary)] outline-none"
              title="选择容器"
            >
              {containers.map((c) => (
                <option key={c.name} value={c.name}>
                  {c.name}
                </option>
              ))}
            </select>
          )}

          <StreamStatusBadge status={streamStatus} />
        </div>
      </header>

      {/* 工具栏 */}
      <div className="flex h-9 shrink-0 items-center justify-between border-b border-[var(--border-subtle)] bg-[var(--bg-surface)] px-4 text-xs">
        <div className="flex items-center gap-2">
          <button
            type="button"
            onClick={() => setFollowing(!following)}
            className={`flex items-center gap-1.5 rounded-md border px-2.5 py-1 transition ${
              following
                ? "border-[var(--text-accent)] bg-[var(--bg-selected)] text-[var(--text-accent)]"
                : "border-[var(--border-strong)] bg-[var(--bg-window)] text-[var(--text-primary)] hover:bg-[var(--bg-hover)]"
            }`}
          >
            {following ? (
              <>
                <Pause className="h-3 w-3" />
                <span>暂停滚动</span>
              </>
            ) : (
              <>
                <Play className="h-3 w-3" />
                <span>跟随滚动</span>
              </>
            )}
          </button>

          {!following && (
            <button
              type="button"
              onClick={() => {
                jumpToBottom();
                if (logs.length > 0) {
                  virtualizer.scrollToIndex(logs.length - 1, { align: "end" });
                }
              }}
              className="flex items-center gap-1 rounded-md border border-[var(--border-strong)] bg-[var(--bg-window)] px-2.5 py-1 text-[var(--text-primary)] hover:bg-[var(--bg-hover)]"
            >
              <ArrowDown className="h-3 w-3" />
              <span>
                跳到底部{unreadWhilePaused > 0 ? ` (+${unreadWhilePaused})` : ""}
              </span>
            </button>
          )}

          {streamStatus === "disconnected" && (
            <button
              type="button"
              onClick={() => void reconnectStream()}
              className="flex items-center gap-1 rounded-md bg-[var(--status-danger)] px-2.5 py-1 font-medium text-white hover:opacity-90"
            >
              <RefreshCw className="h-3 w-3" />
              <span>重新连接</span>
            </button>
          )}
        </div>

        <div className="text-[11px] text-[var(--text-muted)]">
          已缓存 {logs.length.toLocaleString()} 行（单容器最近 500 行起）
        </div>
      </div>

      {/* 缓冲丢行提示 & 断线详情 */}
      {droppedCount > 0 && (
        <div className="border-b border-[var(--border-subtle)] bg-[var(--bg-sidebar)] px-4 py-1 text-[11px] text-[var(--status-warn)]">
          内存缓冲已达上限，已从头部自动淘汰最早的 {droppedCount.toLocaleString()} 行旧日志。
        </div>
      )}

      {streamStatus === "disconnected" && streamError && (
        <div className="border-b border-[var(--border-subtle)] bg-[var(--bg-sidebar)] px-4 py-1.5 text-[11px] text-[var(--status-danger)]">
          {formatKubectlError(streamError).title}：{streamStatusReason}
        </div>
      )}

      {/* 虚拟滚动日志区 */}
      <div
        ref={scrollParentRef}
        onScroll={handleScroll}
        className="scroller font-mono-log relative flex-1 overflow-y-auto px-3 py-2 text-[12px] leading-[20px]"
      >
        {logs.length === 0 ? (
          <div className="py-8 text-center font-sans text-xs text-[var(--text-muted)]">
            {streamStatus === "connecting"
              ? "正在连接日志流..."
              : streamStatus === "streaming"
                ? "已连接，等待日志输出..."
                : "暂无日志"}
          </div>
        ) : (
          <div
            style={{
              height: `${virtualizer.getTotalSize()}px`,
              width: "100%",
              position: "relative",
            }}
          >
            {virtualizer.getVirtualItems().map((vRow) => {
              const entry = logs[vRow.index];
              if (!entry) return null;
              const isSystem = entry.kind !== "stdout";
              return (
                <div
                  key={vRow.key}
                  data-index={vRow.index}
                  ref={virtualizer.measureElement}
                  style={{
                    position: "absolute",
                    top: 0,
                    left: 0,
                    width: "100%",
                    transform: `translateY(${vRow.start}px)`,
                  }}
                  className={`flex items-baseline gap-2.5 rounded px-1.5 py-0.5 hover:bg-[var(--bg-hover)] ${
                    entry.kind === "system_disconnect"
                      ? "bg-[var(--bg-sidebar)] text-[var(--status-danger)]"
                      : isSystem
                        ? "text-[var(--text-secondary)]"
                        : "text-[var(--text-primary)]"
                  }`}
                >
                  <span className="w-[155px] shrink-0 select-none text-[11px] text-[var(--text-muted)]">
                    {formatShortTime(entry.timestamp)}
                  </span>
                  <span className="min-w-0 flex-1 whitespace-pre-wrap break-all">
                    {entry.message}
                  </span>
                </div>
              );
            })}
          </div>
        )}
      </div>
    </div>
  );
}

function StreamStatusBadge({ status }: { status: string }) {
  const cfg =
    status === "streaming"
      ? { label: "实时接收中", dot: "bg-[var(--status-ok)]" }
      : status === "connecting"
        ? { label: "连接中...", dot: "bg-[var(--status-warn)]" }
        : status === "disconnected"
          ? { label: "已断开", dot: "bg-[var(--status-danger)]" }
          : { label: "已停止", dot: "bg-[var(--text-muted)]" };

  return (
    <span className="flex items-center gap-1.5 rounded-full border border-[var(--border-subtle)] bg-[var(--bg-window)] px-2.5 py-0.5 text-[11px] text-[var(--text-secondary)]">
      <span className={`h-1.5 w-1.5 rounded-full ${cfg.dot}`} />
      <span>{cfg.label}</span>
    </span>
  );
}

function formatShortTime(ts: string | null): string {
  if (!ts) return "--:--:--.---";
  const tIdx = ts.indexOf("T");
  if (tIdx === -1) return ts;
  const timePart = ts.slice(tIdx + 1).replace("Z", "");
  return timePart.slice(0, 12);
}
