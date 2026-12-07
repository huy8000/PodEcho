import { useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { useVirtualizer } from "@tanstack/react-virtual";
import {
  ArrowDown,
  ChevronDown,
  ChevronUp,
  Copy,
  Filter,
  MoreHorizontal,
  Pause,
  Play,
  RefreshCw,
  RotateCw,
  Search,
  Terminal,
  WifiOff,
  X,
} from "lucide-react";
import { resolveLogTargets, useAppStore } from "../../stores/appStore";
import {
  ALL_CONTAINERS_SCOPE,
  ALL_PODS_SCOPE,
  formatKubectlError,
  type LogEntry,
} from "../../types/k8s";
import { RolloutConfirmDialog } from "../Inspector/RolloutConfirmDialog";
import { RolloutStatusBanner } from "../Inspector/RolloutStatusBanner";
import { StatusEventsPanel } from "../Inspector/StatusEventsPanel";

const POD_BADGE_COLORS = [
  "text-sky-600 dark:text-sky-400",
  "text-emerald-600 dark:text-emerald-400",
  "text-violet-600 dark:text-violet-400",
  "text-amber-600 dark:text-amber-400",
  "text-rose-600 dark:text-rose-400",
  "text-cyan-600 dark:text-cyan-400",
];

function podBadgeColor(podName: string): string {
  let hash = 0;
  for (let i = 0; i < podName.length; i++) {
    hash = (hash * 31 + podName.charCodeAt(i)) | 0;
  }
  return POD_BADGE_COLORS[Math.abs(hash) % POD_BADGE_COLORS.length];
}

function formatPodShort(podName: string): string {
  if (podName.length <= 22) return podName;
  return `…${podName.slice(-18)}`;
}

function matchesSearch(
  entry: LogEntry,
  query: string,
  caseSensitive: boolean,
): boolean {
  const q = query.trim();
  if (!q) return true;
  if (caseSensitive) {
    return entry.message.includes(q);
  }
  return entry.message.toLowerCase().includes(q.toLowerCase());
}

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
    searchQuery,
    searchCaseSensitive,
    onlyMatching,
    activeMatchIndex,
    selectionAnchorId,
    selectionFocusId,
    copyToast,
    restartPermission,
    checkingRestartPermission,
    forceShowLogSource,
    refreshResources,
    switchPodOrContainer,
    setPreviousMode,
    reconnectStream,
    setFollowing,
    jumpToBottom,
    setSearchQuery,
    toggleCaseSensitive,
    toggleOnlyMatching,
    setActiveMatchIndex,
    selectLine,
    setSelectionRange,
    clearSelection,
    copySelectedLogs,
    setCommandPaletteOpen,
    setRolloutConfirmOpen,
  } = useAppStore();

  const scrollParentRef = useRef<HTMLDivElement>(null);
  const searchInputRef = useRef<HTMLInputElement>(null);
  const menuRef = useRef<HTMLDivElement>(null);
  const [opsMenuOpen, setOpsMenuOpen] = useState(false);
  const draggingRef = useRef(false);
  const dragAnchorRef = useRef<number | null>(null);

  const trimmedQuery = searchQuery.trim();

  const visibleLogs = useMemo(() => {
    if (!onlyMatching || !trimmedQuery) return logs;
    return logs.filter((entry) =>
      matchesSearch(entry, trimmedQuery, searchCaseSensitive),
    );
  }, [logs, onlyMatching, trimmedQuery, searchCaseSensitive]);

  const matchedRowIndices = useMemo(() => {
    if (!trimmedQuery) return [];
    const indices: number[] = [];
    for (let i = 0; i < visibleLogs.length; i++) {
      if (matchesSearch(visibleLogs[i], trimmedQuery, searchCaseSensitive)) {
        indices.push(i);
      }
    }
    return indices;
  }, [visibleLogs, trimmedQuery, searchCaseSensitive]);

  const safeMatchIndex =
    matchedRowIndices.length === 0
      ? 0
      : Math.min(activeMatchIndex, matchedRowIndices.length - 1);
  const focusedVisibleRowIndex =
    matchedRowIndices.length > 0 ? matchedRowIndices[safeMatchIndex] : -1;

  const isMergedView = useMemo(() => {
    if (!selectedTarget) return false;
    return forceShowLogSource || resolveLogTargets(selectedTarget).length > 1;
  }, [selectedTarget, forceShowLogSource]);

  useEffect(() => {
    if (!opsMenuOpen) return;
    const onPointerDown = (e: PointerEvent) => {
      if (menuRef.current && !menuRef.current.contains(e.target as Node)) {
        setOpsMenuOpen(false);
      }
    };
    window.addEventListener("pointerdown", onPointerDown);
    return () => window.removeEventListener("pointerdown", onPointerDown);
  }, [opsMenuOpen]);

  const containerOptions = useMemo(() => {
    if (!selectedTarget) return [];
    if (selectedTarget.selectedPodName === ALL_PODS_SCOPE) {
      return Array.from(
        new Set(
          selectedTarget.pods.flatMap((p) => p.containers.map((c) => c.name)),
        ),
      );
    }
    const pod = selectedTarget.pods.find(
      (p) => p.name === selectedTarget.selectedPodName,
    );
    return pod ? pod.containers.map((c) => c.name) : [];
  }, [selectedTarget]);

  const selectionRange = useMemo(() => {
    if (selectionAnchorId === null || selectionFocusId === null) return null;
    return {
      lo: Math.min(selectionAnchorId, selectionFocusId),
      hi: Math.max(selectionAnchorId, selectionFocusId),
    };
  }, [selectionAnchorId, selectionFocusId]);

  const selectedLineCount = useMemo(() => {
    if (!selectionRange) return 0;
    let count = 0;
    for (const entry of visibleLogs) {
      if (entry.id >= selectionRange.lo && entry.id <= selectionRange.hi) {
        count++;
      }
    }
    return count;
  }, [visibleLogs, selectionRange]);

  const virtualizer = useVirtualizer({
    count: visibleLogs.length,
    getScrollElement: () => scrollParentRef.current,
    estimateSize: () => 22,
    overscan: 24,
    getItemKey: (index) => visibleLogs[index]?.id ?? index,
  });

  useEffect(() => {
    if (following && visibleLogs.length > 0 && !onlyMatching) {
      virtualizer.scrollToIndex(visibleLogs.length - 1, { align: "end" });
    }
  }, [following, visibleLogs.length, onlyMatching, virtualizer]);

  // 监听聚焦搜索框与全局 ⌘G / ⌘A / ⌘C 交互
  useEffect(() => {
    const onFocusSearch = () => {
      searchInputRef.current?.focus();
      searchInputRef.current?.select();
    };
    const onStepMatch = (e: Event) => {
      const delta = (e as CustomEvent<number>).detail;
      if (matchedRowIndices.length === 0) return;
      const next =
        (safeMatchIndex + delta + matchedRowIndices.length) %
        matchedRowIndices.length;
      setActiveMatchIndex(next);
      setFollowing(false);
      virtualizer.scrollToIndex(matchedRowIndices[next], { align: "center" });
    };
    const onKeyDown = (e: KeyboardEvent) => {
      const activeTag = document.activeElement?.tagName;
      const inInput = activeTag === "INPUT" || activeTag === "TEXTAREA" || activeTag === "SELECT";

      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "a" && !inInput) {
        if (visibleLogs.length > 0) {
          e.preventDefault();
          setSelectionRange(
            visibleLogs[0].id,
            visibleLogs[visibleLogs.length - 1].id,
          );
        }
      } else if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "c" && !inInput) {
        const nativeSelection = window.getSelection()?.toString();
        if (!nativeSelection && selectionRange) {
          e.preventDefault();
          void copySelectedLogs();
        }
      } else if (e.key === "Escape" && !inInput && selectionRange) {
        clearSelection();
      }
    };

    window.addEventListener("podecho://focus-search", onFocusSearch);
    window.addEventListener("podecho://step-match", onStepMatch);
    window.addEventListener("keydown", onKeyDown);
    return () => {
      window.removeEventListener("podecho://focus-search", onFocusSearch);
      window.removeEventListener("podecho://step-match", onStepMatch);
      window.removeEventListener("keydown", onKeyDown);
    };
  }, [
    matchedRowIndices,
    safeMatchIndex,
    visibleLogs,
    selectionRange,
    setActiveMatchIndex,
    setFollowing,
    setSelectionRange,
    clearSelection,
    copySelectedLogs,
    virtualizer,
  ]);

  // 拖拽行号槽自动滚屏连选
  useEffect(() => {
    const onMouseUp = () => {
      draggingRef.current = false;
      dragAnchorRef.current = null;
    };
    const onMouseMove = (e: MouseEvent) => {
      if (!draggingRef.current || dragAnchorRef.current === null) return;
      const el = scrollParentRef.current;
      if (!el) return;
      const rect = el.getBoundingClientRect();
      if (e.clientY < rect.top + 24) {
        el.scrollTop -= 24;
      } else if (e.clientY > rect.bottom - 24) {
        el.scrollTop += 24;
      }
    };
    window.addEventListener("mouseup", onMouseUp);
    window.addEventListener("mousemove", onMouseMove);
    return () => {
      window.removeEventListener("mouseup", onMouseUp);
      window.removeEventListener("mousemove", onMouseMove);
    };
  }, []);

  const handleScroll = () => {
    const el = scrollParentRef.current;
    if (!el) return;
    const distanceToBottom = el.scrollHeight - el.scrollTop - el.clientHeight;
    if (distanceToBottom > 36 && following) {
      setFollowing(false);
    }
  };

  const stepMatch = (delta: number) => {
    if (matchedRowIndices.length === 0) return;
    const next =
      (safeMatchIndex + delta + matchedRowIndices.length) %
      matchedRowIndices.length;
    setActiveMatchIndex(next);
    setFollowing(false);
    virtualizer.scrollToIndex(matchedRowIndices[next], { align: "center" });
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
            按{" "}
            <kbd className="rounded border border-[var(--border-strong)] px-1.5 py-0.5 text-xs">
              ⌘K
            </kbd>{" "}
            快速查找服务或 Pod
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

  return (
    <div className="flex min-w-0 flex-1 flex-col bg-[var(--bg-window)]">
      {/* 头部：目标、Pod/容器范围、实时/上次日志切换 */}
      <header
        data-tauri-drag-region
        className="flex h-11 shrink-0 items-center justify-between gap-3 border-b border-[var(--border-subtle)] bg-[var(--bg-surface)] px-4"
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

        <div className="flex shrink-0 items-center gap-2">
          {selectedTarget.pods.length > 1 && (
            <select
              value={selectedTarget.selectedPodName}
              onChange={(e) => void switchPodOrContainer(e.target.value)}
              className="max-w-[200px] rounded border border-[var(--border-strong)] bg-[var(--bg-window)] px-2 py-1 text-xs text-[var(--text-primary)] outline-none"
              title="选择观察的副本范围"
            >
              <option value={ALL_PODS_SCOPE}>
                全部副本 ({selectedTarget.pods.length})
              </option>
              {selectedTarget.pods.map((p) => (
                <option key={p.uid} value={p.name}>
                  {p.name}
                </option>
              ))}
            </select>
          )}

          {containerOptions.length > 0 && (
            <select
              value={selectedTarget.selectedContainerName}
              onChange={(e) =>
                void switchPodOrContainer(
                  selectedTarget.selectedPodName,
                  e.target.value,
                )
              }
              className="max-w-[150px] rounded border border-[var(--border-strong)] bg-[var(--bg-window)] px-2 py-1 text-xs text-[var(--text-primary)] outline-none"
              title="选择容器"
            >
              {containerOptions.length > 1 && (
                <option value={ALL_CONTAINERS_SCOPE}>
                  全部容器 ({containerOptions.length})
                </option>
              )}
              {containerOptions.map((c) => (
                <option key={c} value={c}>
                  {c}
                </option>
              ))}
            </select>
          )}

          {/* 实时 / 上次运行日志切换 */}
          <div className="flex overflow-hidden rounded-md border border-[var(--border-strong)] bg-[var(--bg-window)] text-[11px]">
            <button
              type="button"
              onClick={() => void setPreviousMode(false)}
              className={`px-2 py-1 transition ${
                !selectedTarget.previousMode
                  ? "bg-[var(--bg-selected)] font-medium text-[var(--text-accent)]"
                  : "text-[var(--text-secondary)] hover:bg-[var(--bg-hover)]"
              }`}
            >
              实时日志
            </button>
            <button
              type="button"
              onClick={() => void setPreviousMode(true)}
              className={`border-l border-[var(--border-strong)] px-2 py-1 transition ${
                selectedTarget.previousMode
                  ? "bg-[var(--bg-selected)] font-medium text-[var(--text-accent)]"
                  : "text-[var(--text-secondary)] hover:bg-[var(--bg-hover)]"
              }`}
              title="查看容器重启前的上一次运行日志 (--previous)"
            >
              上次运行
            </button>
          </div>

          <StreamStatusBadge status={streamStatus} />

          {/* 独立操作菜单（与日志工具栏物理隔离） */}
          <div ref={menuRef} className="relative">
            <button
              type="button"
              onClick={() => setOpsMenuOpen((v) => !v)}
              className="flex items-center gap-1 rounded-md border border-[var(--border-strong)] bg-[var(--bg-window)] px-2 py-1 text-xs text-[var(--text-primary)] hover:bg-[var(--bg-hover)]"
              title="资源操作菜单"
            >
              <MoreHorizontal className="h-3.5 w-3.5" />
              <span>操作</span>
            </button>

            {opsMenuOpen && (
              <div className="absolute right-0 top-full z-30 mt-1.5 w-64 rounded-lg border border-[var(--border-strong)] bg-[var(--bg-surface)] p-1.5 shadow-lg">
                <button
                  type="button"
                  onClick={() => {
                    setOpsMenuOpen(false);
                    void refreshResources();
                  }}
                  className="flex w-full items-center gap-2 rounded-md px-2.5 py-1.5 text-left text-xs text-[var(--text-primary)] hover:bg-[var(--bg-hover)]"
                >
                  <RefreshCw className="h-3.5 w-3.5 text-[var(--text-secondary)]" />
                  <span>刷新当前命名空间状态</span>
                </button>

                {selectedTarget.kind === "Deployment" && (
                  <>
                    <div className="my-1 border-t border-[var(--border-subtle)]" />
                    <button
                      type="button"
                      disabled={
                        checkingRestartPermission ||
                        !restartPermission?.allowed
                      }
                      onClick={() => {
                        setOpsMenuOpen(false);
                        setRolloutConfirmOpen(true);
                      }}
                      className="flex w-full items-center gap-2 rounded-md px-2.5 py-1.5 text-left text-xs text-[var(--status-danger)] hover:bg-[var(--bg-hover)] disabled:cursor-not-allowed disabled:text-[var(--text-muted)] disabled:hover:bg-transparent"
                    >
                      <RotateCw className="h-3.5 w-3.5 shrink-0" />
                      <span>
                        {checkingRestartPermission
                          ? "正在校验重启权限..."
                          : "滚动重启 Deployment…"}
                      </span>
                    </button>
                    {!checkingRestartPermission &&
                      restartPermission &&
                      !restartPermission.allowed &&
                      restartPermission.reason && (
                        <p className="px-2.5 pb-1.5 pt-0.5 text-[11px] leading-snug text-[var(--text-muted)]">
                          {restartPermission.reason}
                        </p>
                      )}
                  </>
                )}
              </div>
            )}
          </div>
        </div>
      </header>

      {/* 滚动重启进度横幅 & 强确认弹窗 */}
      <RolloutStatusBanner />
      <RolloutConfirmDialog />

      {/* 可展开状态与事件面板 */}
      <StatusEventsPanel />

      {/* 日志工具栏 */}
      <div className="flex h-10 shrink-0 items-center justify-between gap-2 border-b border-[var(--border-subtle)] bg-[var(--bg-surface)] px-4 text-xs">
        <div className="flex items-center gap-1.5">
          {!selectedTarget.previousMode && (
            <button
              type="button"
              onClick={() => setFollowing(!following)}
              className={`flex items-center gap-1 rounded-md border px-2 py-1 transition ${
                following
                  ? "border-[var(--text-accent)] bg-[var(--bg-selected)] text-[var(--text-accent)]"
                  : "border-[var(--border-strong)] bg-[var(--bg-window)] text-[var(--text-primary)] hover:bg-[var(--bg-hover)]"
              }`}
            >
              {following ? (
                <>
                  <Pause className="h-3 w-3" />
                  <span>暂停</span>
                </>
              ) : (
                <>
                  <Play className="h-3 w-3" />
                  <span>跟随</span>
                </>
              )}
            </button>
          )}

          {!selectedTarget.previousMode && !following && (
            <button
              type="button"
              onClick={() => {
                jumpToBottom();
                if (visibleLogs.length > 0) {
                  virtualizer.scrollToIndex(visibleLogs.length - 1, {
                    align: "end",
                  });
                }
              }}
              className="flex items-center gap-1 rounded-md border border-[var(--border-strong)] bg-[var(--bg-window)] px-2 py-1 text-[var(--text-primary)] hover:bg-[var(--bg-hover)]"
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
              className="flex items-center gap-1 rounded-md bg-[var(--status-danger)] px-2 py-1 font-medium text-white hover:opacity-90"
            >
              <RefreshCw className="h-3 w-3" />
              <span>重连</span>
            </button>
          )}
        </div>

        {/* 搜索、匹配跳转与仅看匹配 */}
        <div className="flex min-w-0 flex-1 items-center justify-center gap-1.5">
          <div className="relative flex w-72 max-w-full items-center">
            <Search className="pointer-events-none absolute left-2 h-3.5 w-3.5 text-[var(--text-muted)]" />
            <input
              ref={searchInputRef}
              type="text"
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === "Enter") {
                  e.preventDefault();
                  stepMatch(e.shiftKey ? -1 : 1);
                }
              }}
              placeholder="搜索日志 (⌘F)..."
              className="w-full rounded-md border border-[var(--border-strong)] bg-[var(--bg-window)] py-1 pl-7 pr-6 text-xs text-[var(--text-primary)] outline-none focus:border-[var(--text-accent)]"
            />
            {searchQuery && (
              <button
                type="button"
                onClick={() => setSearchQuery("")}
                className="absolute right-1.5 rounded p-0.5 text-[var(--text-muted)] hover:text-[var(--text-primary)]"
                title="清除搜索"
              >
                <X className="h-3 w-3" />
              </button>
            )}
          </div>

          <button
            type="button"
            onClick={toggleCaseSensitive}
            className={`rounded border px-1.5 py-1 font-mono-log text-[11px] transition ${
              searchCaseSensitive
                ? "border-[var(--text-accent)] bg-[var(--bg-selected)] text-[var(--text-accent)]"
                : "border-[var(--border-strong)] bg-[var(--bg-window)] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)]"
            }`}
            title="区分大小写"
          >
            Aa
          </button>

          {trimmedQuery && (
            <span className="min-w-[48px] text-center text-[11px] text-[var(--text-secondary)]">
              {matchedRowIndices.length === 0
                ? "0/0"
                : `${safeMatchIndex + 1}/${matchedRowIndices.length}`}
            </span>
          )}

          <button
            type="button"
            disabled={matchedRowIndices.length === 0}
            onClick={() => stepMatch(-1)}
            className="rounded border border-[var(--border-strong)] bg-[var(--bg-window)] p-1 text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] disabled:opacity-40"
            title="上一个匹配 (⇧⌘G)"
          >
            <ChevronUp className="h-3.5 w-3.5" />
          </button>
          <button
            type="button"
            disabled={matchedRowIndices.length === 0}
            onClick={() => stepMatch(1)}
            className="rounded border border-[var(--border-strong)] bg-[var(--bg-window)] p-1 text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] disabled:opacity-40"
            title="下一个匹配 (⌘G)"
          >
            <ChevronDown className="h-3.5 w-3.5" />
          </button>

          <button
            type="button"
            onClick={toggleOnlyMatching}
            className={`flex items-center gap-1 rounded-md border px-2 py-1 transition ${
              onlyMatching
                ? "border-[var(--text-accent)] bg-[var(--bg-selected)] text-[var(--text-accent)]"
                : "border-[var(--border-strong)] bg-[var(--bg-window)] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)]"
            }`}
            title="仅显示匹配行"
          >
            <Filter className="h-3 w-3" />
            <span>仅匹配</span>
          </button>
        </div>

        {/* 右侧：跨屏选区复制 */}
        <div className="flex shrink-0 items-center gap-2">
          {copyToast && (
            <span className="text-[11px] font-medium text-[var(--status-ok)]">
              {copyToast}
            </span>
          )}
          <button
            type="button"
            disabled={selectedLineCount === 0}
            onClick={() => void copySelectedLogs()}
            className="flex items-center gap-1 rounded-md border border-[var(--border-strong)] bg-[var(--bg-window)] px-2.5 py-1 text-[var(--text-primary)] hover:bg-[var(--bg-hover)] disabled:opacity-40"
            title="从缓冲区复制完整选中行 (⌘C)；行内局部选词可直接 ⌘C"
          >
            <Copy className="h-3 w-3" />
            <span>
              {selectedLineCount > 0 ? `复制 (${selectedLineCount})` : "复制选中"}
            </span>
          </button>
        </div>
      </div>

      {/* 缓冲丢行提示 & 断线/上次运行失败提示 */}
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
        className="scroller font-mono-log relative flex-1 overflow-y-auto px-2 py-2 text-[12px] leading-[20px]"
      >
        {visibleLogs.length === 0 ? (
          <div className="py-10 text-center font-sans text-xs text-[var(--text-muted)]">
            {onlyMatching && trimmedQuery
              ? "没有匹配当前搜索条件的日志行"
              : streamStatus === "connecting"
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
              const entry = visibleLogs[vRow.index];
              if (!entry) return null;
              if (entry.kind === "restart_boundary") {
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
                    className="my-1 flex items-center gap-3 rounded bg-[var(--bg-selected)] px-3 py-1.5 text-[11px] font-medium text-[var(--text-accent)]"
                  >
                    <span className="h-px flex-1 bg-[var(--border-strong)]" />
                    <span className="shrink-0">{entry.message}</span>
                    <span className="h-px flex-1 bg-[var(--border-strong)]" />
                  </div>
                );
              }
              const isSystem = entry.kind !== "stdout";
              const isSelected =
                selectionRange !== null &&
                entry.id >= selectionRange.lo &&
                entry.id <= selectionRange.hi;
              const isFocusedMatch = vRow.index === focusedVisibleRowIndex;

              return (
                <div
                  key={vRow.key}
                  data-index={vRow.index}
                  ref={virtualizer.measureElement}
                  onMouseEnter={() => {
                    if (draggingRef.current && dragAnchorRef.current !== null) {
                      setSelectionRange(dragAnchorRef.current, entry.id);
                    }
                  }}
                  style={{
                    position: "absolute",
                    top: 0,
                    left: 0,
                    width: "100%",
                    transform: `translateY(${vRow.start}px)`,
                  }}
                  className={`flex items-baseline gap-2 rounded px-1.5 py-0.5 ${
                    isFocusedMatch
                      ? "bg-[var(--bg-selected)] ring-1 ring-[var(--text-accent)]"
                      : isSelected
                        ? "bg-[var(--bg-selected)]"
                        : entry.kind === "system_disconnect"
                          ? "bg-[var(--bg-sidebar)] text-[var(--status-danger)]"
                          : "hover:bg-[var(--bg-hover)]"
                  } ${
                    entry.kind === "system_disconnect"
                      ? "text-[var(--status-danger)]"
                      : isSystem
                        ? "text-[var(--text-secondary)]"
                        : "text-[var(--text-primary)]"
                  }`}
                >
                  {/* 左侧稳定 ID 选区槽：支持点击、Shift+点击、拖拽连选 */}
                  <button
                    type="button"
                    onMouseDown={(e) => {
                      if (e.button !== 0) return;
                      if (e.shiftKey) {
                        selectLine(entry.id, true);
                      } else {
                        draggingRef.current = true;
                        dragAnchorRef.current = entry.id;
                        selectLine(entry.id, false);
                      }
                    }}
                    className="w-11 shrink-0 select-none text-right text-[10px] text-[var(--text-muted)] hover:text-[var(--text-accent)]"
                    title="点击或拖拽选择多行；Shift+点击可跨屏连选"
                  >
                    {entry.id}
                  </button>

                  <span className="w-[104px] shrink-0 select-none text-[11px] text-[var(--text-muted)]">
                    {formatShortTime(entry.timestamp)}
                  </span>

                  {isMergedView && !isSystem && (
                    <span
                      className={`max-w-[190px] shrink-0 truncate select-none text-[11px] font-medium ${podBadgeColor(entry.podName)}`}
                      title={`${entry.podName}/${entry.containerName}`}
                    >
                      [{formatPodShort(entry.podName)}/{entry.containerName}]
                    </span>
                  )}

                  <span className="min-w-0 flex-1 whitespace-pre-wrap break-all">
                    {trimmedQuery
                      ? renderHighlighted(
                          entry.message,
                          trimmedQuery,
                          searchCaseSensitive,
                        )
                      : entry.message}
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

function renderHighlighted(
  text: string,
  query: string,
  caseSensitive: boolean,
): ReactNode {
  if (!query) return text;
  const hay = caseSensitive ? text : text.toLowerCase();
  const needle = caseSensitive ? query : query.toLowerCase();
  const parts: ReactNode[] = [];
  let cursor = 0;
  let idx = hay.indexOf(needle, cursor);
  let key = 0;

  while (idx !== -1) {
    if (idx > cursor) {
      parts.push(text.slice(cursor, idx));
    }
    parts.push(
      <mark
        key={key++}
        className="rounded-xs bg-amber-300/70 px-0.5 text-inherit dark:bg-amber-500/45"
      >
        {text.slice(idx, idx + query.length)}
      </mark>,
    );
    cursor = idx + query.length;
    idx = hay.indexOf(needle, cursor);
  }
  if (cursor < text.length) {
    parts.push(text.slice(cursor));
  }
  return parts.length > 0 ? parts : text;
}

function StreamStatusBadge({ status }: { status: string }) {
  const cfg =
    status === "streaming"
      ? { label: "实时接收中", dot: "bg-[var(--status-ok)]" }
      : status === "completed"
        ? { label: "已加载上次日志", dot: "bg-[var(--text-accent)]" }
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
