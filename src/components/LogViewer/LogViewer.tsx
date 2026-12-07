import { useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { useVirtualizer } from "@tanstack/react-virtual";
import {
  Activity,
  ArrowDown,
  Ban,
  Box,
  Braces,
  ChevronDown,
  ChevronUp,
  Copy,
  Filter,
  History,
  MoreHorizontal,
  Pause,
  Play,
  RefreshCw,
  RotateCw,
  Search,
  Star,
  WifiOff,
  WrapText,
  X,
} from "lucide-react";
import { resolveLogTargets, useAppStore } from "../../stores/appStore";
import {
  ALL_CONTAINERS_SCOPE,
  ALL_PODS_SCOPE,
  formatKubectlError,
  type LogEntry,
  type LogFieldFilter,
  type LogLevel,
  type LogLevelFilter,
} from "../../types/k8s";
import { RolloutConfirmDialog } from "../Inspector/RolloutConfirmDialog";
import { RolloutStatusBanner } from "../Inspector/RolloutStatusBanner";
import { StatusEventsPanel } from "../Inspector/StatusEventsPanel";
import { TabBar } from "../TabBar/TabBar";
import { BrandIcon } from "../ui/BrandIcon";
import { SelectMenu } from "../ui/SelectMenu";
import { ContextWindowDialog } from "./ContextWindowDialog";
import { JsonInspectorDrawer } from "./JsonInspectorDrawer";

const POD_BADGE_COLORS = [
  "text-sky-600 dark:text-sky-400",
  "text-emerald-600 dark:text-emerald-400",
  "text-violet-600 dark:text-violet-400",
  "text-amber-600 dark:text-amber-400",
  "text-rose-600 dark:text-rose-400",
  "text-cyan-600 dark:text-cyan-400",
];

const COMMON_NOISE_TERMS = ["/healthz", "/metrics", "kube-probe", "/readyz"];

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

function matchesSearchText(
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

function jsonFieldMatchesClient(
  message: string,
  filter: LogFieldFilter,
): boolean {
  const trimmed = message.trim();
  if (!trimmed.startsWith("{") || !trimmed.endsWith("}")) return false;
  try {
    let cur: unknown = JSON.parse(trimmed);
    for (const seg of filter.key.split(".")) {
      if (cur === null || typeof cur !== "object" || Array.isArray(cur)) {
        return false;
      }
      cur = (cur as Record<string, unknown>)[seg];
    }
    if (cur === null) return filter.value === "null";
    if (
      typeof cur === "string" ||
      typeof cur === "number" ||
      typeof cur === "boolean"
    ) {
      return String(cur) === filter.value;
    }
    return false;
  } catch {
    return false;
  }
}

function passesFilters(
  entry: LogEntry,
  opts: {
    query: string;
    caseSensitive: boolean;
    onlyMatching: boolean;
    levelFilter: LogLevelFilter;
    excludeTerms: string[];
    fieldFilter: LogFieldFilter | null;
  },
): boolean {
  if (
    entry.kind === "restart_boundary" ||
    entry.kind === "system_disconnect"
  ) {
    return true;
  }

  if (opts.levelFilter === "error_only" && entry.level !== "error") {
    return false;
  }
  if (
    opts.levelFilter === "warn_and_above" &&
    entry.level !== "warn" &&
    entry.level !== "error"
  ) {
    return false;
  }

  if (opts.excludeTerms.length > 0) {
    const lower = entry.message.toLowerCase();
    for (const term of opts.excludeTerms) {
      const t = term.trim().toLowerCase();
      if (t && lower.includes(t)) {
        return false;
      }
    }
  }

  if (opts.fieldFilter && opts.fieldFilter.key.trim()) {
    if (!entry.isJson || !jsonFieldMatchesClient(entry.message, opts.fieldFilter)) {
      return false;
    }
  }

  if (opts.onlyMatching && opts.query.trim()) {
    if (!matchesSearchText(entry, opts.query, opts.caseSensitive)) {
      return false;
    }
  }

  return true;
}

export function LogViewer() {
  const {
    selectedContext,
    selectedNamespace,
    selectedTarget,
    resources,
    tabs,
    activeTabId,
    tabRestoreScrollNonce,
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
    levelFilter,
    excludeTerms,
    fieldFilter,
    wrapLines,
    structuredJsonMode,
    inspectedLogEntry,
    selectionAnchorId,
    selectionFocusId,
    copyToast,
    inspectorOpen,
    restartPermission,
    checkingRestartPermission,
    forceShowLogSource,
    pinnedTargets,
    togglePinTarget,
    toggleInspector,
    refreshResources,
    openTargetLogs,
    switchPodOrContainer,
    setPreviousMode,
    reconnectStream,
    setFollowing,
    jumpToBottom,
    setSearchQuery,
    toggleCaseSensitive,
    toggleOnlyMatching,
    setActiveMatchIndex,
    setLevelFilter,
    addExcludeTerm,
    removeExcludeTerm,
    setFieldFilter,
    toggleWrapLines,
    toggleStructuredJsonMode,
    openJsonInspector,
    openContextWindow,
    selectLine,
    setSelectionRange,
    clearSelection,
    copySelectedLogs,
    setCommandPaletteOpen,
    setRolloutConfirmOpen,
  } = useAppStore();

  const scrollParentRef = useRef<HTMLDivElement>(null);
  const lastScrollTopRef = useRef(0);
  const searchInputRef = useRef<HTMLInputElement>(null);
  const menuRef = useRef<HTMLDivElement>(null);
  const excludeRef = useRef<HTMLDivElement>(null);
  const [opsMenuOpen, setOpsMenuOpen] = useState(false);
  const [excludePopoverOpen, setExcludePopoverOpen] = useState(false);
  const [newExcludeInput, setNewExcludeInput] = useState("");
  const draggingRef = useRef(false);
  const dragAnchorRef = useRef<number | null>(null);

  const trimmedQuery = searchQuery.trim();

  const visibleLogs = useMemo(() => {
    const hasFilter =
      (onlyMatching && Boolean(trimmedQuery)) ||
      levelFilter !== "all" ||
      excludeTerms.length > 0 ||
      fieldFilter !== null;

    if (!hasFilter) return logs;
    return logs.filter((entry) =>
      passesFilters(entry, {
        query: trimmedQuery,
        caseSensitive: searchCaseSensitive,
        onlyMatching,
        levelFilter,
        excludeTerms,
        fieldFilter,
      }),
    );
  }, [
    logs,
    onlyMatching,
    trimmedQuery,
    searchCaseSensitive,
    levelFilter,
    excludeTerms,
    fieldFilter,
  ]);

  const matchedRowIndices = useMemo(() => {
    if (!trimmedQuery) return [];
    const indices: number[] = [];
    for (let i = 0; i < visibleLogs.length; i++) {
      if (matchesSearchText(visibleLogs[i], trimmedQuery, searchCaseSensitive)) {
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

  const podSelectOptions = useMemo(() => {
    if (!selectedTarget) return [];
    const opts = [
      {
        value: ALL_PODS_SCOPE,
        label: `全部副本 (${selectedTarget.pods.length})`,
      },
      ...selectedTarget.pods.map((p) => ({
        value: p.name,
        label: p.name,
        hint: `${p.readyContainers}/${p.totalContainers}`,
      })),
    ];
    return opts;
  }, [selectedTarget]);

  const containerSelectOptions = useMemo(() => {
    const opts = containerOptions.map((c) => ({ value: c, label: c }));
    if (containerOptions.length > 1) {
      return [
        {
          value: ALL_CONTAINERS_SCOPE,
          label: `全部容器 (${containerOptions.length})`,
        },
        ...opts,
      ];
    }
    return opts;
  }, [containerOptions]);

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
    if (following && visibleLogs.length > 0 && !onlyMatching && !fieldFilter) {
      virtualizer.scrollToIndex(visibleLogs.length - 1, { align: "end" });
    }
  }, [following, visibleLogs.length, onlyMatching, fieldFilter, virtualizer]);

  useEffect(() => {
    const activeTab = tabs.find((t) => t.id === activeTabId);
    if (!activeTab || activeTab.following || activeTab.scrollTop <= 0) {
      lastScrollTopRef.current = 0;
      return;
    }
    const targetScroll = activeTab.scrollTop;
    requestAnimationFrame(() => {
      if (scrollParentRef.current) {
        scrollParentRef.current.scrollTop = targetScroll;
        lastScrollTopRef.current = targetScroll;
      }
    });
  }, [tabRestoreScrollNonce, activeTabId]);

  useEffect(() => {
    const onRequestScrollTop = (e: Event) => {
      const cb = (e as CustomEvent<(val: number) => void>).detail;
      cb(lastScrollTopRef.current);
    };
    window.addEventListener("podecho://get-scroll-top", onRequestScrollTop);
    return () =>
      window.removeEventListener("podecho://get-scroll-top", onRequestScrollTop);
  }, []);

  useEffect(() => {
    if (!opsMenuOpen && !excludePopoverOpen) return;
    const onPointerDown = (e: PointerEvent) => {
      if (opsMenuOpen && menuRef.current && !menuRef.current.contains(e.target as Node)) {
        setOpsMenuOpen(false);
      }
      if (
        excludePopoverOpen &&
        excludeRef.current &&
        !excludeRef.current.contains(e.target as Node)
      ) {
        setExcludePopoverOpen(false);
      }
    };
    window.addEventListener("pointerdown", onPointerDown);
    return () => window.removeEventListener("pointerdown", onPointerDown);
  }, [opsMenuOpen, excludePopoverOpen]);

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
      const inInput =
        activeTag === "INPUT" ||
        activeTag === "TEXTAREA" ||
        activeTag === "SELECT";

      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "a" && !inInput) {
        if (visibleLogs.length > 0) {
          e.preventDefault();
          setSelectionRange(
            visibleLogs[0].id,
            visibleLogs[visibleLogs.length - 1].id,
          );
        }
      } else if (
        (e.metaKey || e.ctrlKey) &&
        e.key.toLowerCase() === "c" &&
        !inInput
      ) {
        const nativeSelection = window.getSelection()?.toString();
        if (!nativeSelection && selectionRange) {
          e.preventDefault();
          void copySelectedLogs();
        }
      } else if (
        e.key === "Escape" &&
        !inInput &&
        selectionRange &&
        !inspectedLogEntry
      ) {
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
    inspectedLogEntry,
    setActiveMatchIndex,
    setFollowing,
    setSelectionRange,
    clearSelection,
    copySelectedLogs,
    virtualizer,
  ]);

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
    lastScrollTopRef.current = el.scrollTop;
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

  const handleAddExclude = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!newExcludeInput.trim()) return;
    await addExcludeTerm(newExcludeInput);
    setNewExcludeInput("");
  };

  const quickDeployments = useMemo(() => {
    if (!resources || resources.deployments.status !== "loaded") return [];
    return resources.deployments.data.filter((d) => d.pods.length > 0).slice(0, 4);
  }, [resources]);

  if (connectionError && !selectedTarget) {
    const formatted = formatKubectlError(connectionError);
    return (
      <div className="flex flex-1 flex-col bg-[var(--bg-window)]">
        <TabBar getScrollTop={() => lastScrollTopRef.current} />
        <div className="flex flex-1 flex-col items-center justify-center p-8 text-center">
          <div className="flex h-12 w-12 items-center justify-center rounded-2xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] text-[var(--status-danger)]">
            <WifiOff className="h-6 w-6" />
          </div>
          <h2 className="mt-4 text-base font-semibold text-[var(--text-primary)]">
            {formatted.title}
          </h2>
          <p className="mt-1.5 max-w-md text-xs leading-relaxed text-[var(--text-secondary)]">
            {formatted.detail}
          </p>
        </div>
      </div>
    );
  }

  if (!selectedTarget) {
    return (
      <div className="flex flex-1 flex-col bg-[var(--bg-window)]">
        <TabBar getScrollTop={() => lastScrollTopRef.current} />

        <div className="flex flex-1 flex-col items-center justify-center p-8 text-center">
          <div className="flex h-14 w-14 items-center justify-center rounded-2xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] text-[var(--text-accent)] shadow-sm">
            <BrandIcon className="h-7 w-7" />
          </div>
          <h2 className="mt-4 text-base font-semibold tracking-tight text-[var(--text-primary)]">
            {selectedContext
              ? `${selectedContext} / ${selectedNamespace || "-"}`
              : "欢迎使用 PodEcho"}
          </h2>
          <p className="mt-1.5 max-w-sm text-xs leading-relaxed text-[var(--text-secondary)]">
            按快捷键快速直达任意服务日志，或从左侧导航栏点选工作负载与 Pod
          </p>

          <button
            type="button"
            onClick={() => setCommandPaletteOpen(true)}
            className="mt-5 inline-flex items-center gap-2 rounded-full bg-[var(--text-accent)] px-4 py-2 text-xs font-medium text-white shadow-sm transition hover:opacity-90"
          >
            <Search className="h-3.5 w-3.5" />
            <span>快速查找服务或 Pod</span>
            <span className="rounded bg-white/20 px-1.5 py-0.5 text-[10px]">
              ⌘K
            </span>
          </button>

          {quickDeployments.length > 0 && (
            <div className="mt-6 flex max-w-lg flex-wrap justify-center gap-1.5">
              {quickDeployments.map((dep) => (
                <button
                  key={dep.uid}
                  type="button"
                  onClick={() =>
                    void openTargetLogs({
                      uid: dep.uid,
                      kind: dep.kind,
                      name: dep.name,
                      pods: dep.pods,
                      relatedUids: dep.relatedUids,
                      desiredReplicas: dep.desiredReplicas,
                      readyReplicas: dep.readyReplicas,
                    })
                  }
                  className="inline-flex items-center gap-1.5 rounded-full border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-3 py-1 text-xs text-[var(--text-primary)] transition hover:border-[var(--border-strong)] hover:bg-[var(--bg-hover)]"
                >
                  <span className="h-1.5 w-1.5 rounded-full bg-[var(--status-ok)]" />
                  <span>{dep.name}</span>
                </button>
              ))}
            </div>
          )}

          <div className="mt-8 grid grid-cols-2 gap-2 text-left sm:grid-cols-4">
            {[
              { kbd: "⌘K", desc: "快速搜索服务" },
              { kbd: "⌘T", desc: "新建标签页" },
              { kbd: "⌘B", desc: "折叠/展开侧栏" },
              { kbd: "⌘F", desc: "搜索当前日志" },
            ].map((item) => (
              <div
                key={item.kbd}
                className="flex items-center gap-2 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-3 py-2 text-[11px]"
              >
                <span className="kbd-chip">{item.kbd}</span>
                <span className="text-[var(--text-secondary)]">{item.desc}</span>
              </div>
            ))}
          </div>
        </div>
      </div>
    );
  }

  const hasActiveFilterBadges =
    fieldFilter !== null || excludeTerms.length > 0;

  const isPinned = pinnedTargets.some(
    (p) =>
      p.context === selectedContext &&
      p.namespace === selectedNamespace &&
      p.kind === selectedTarget.kind &&
      p.name === selectedTarget.name,
  );

  const totalRestarts = selectedTarget.pods.reduce(
    (sum, p) => sum + p.restartCount,
    0,
  );
  const readyPodsCount = selectedTarget.pods.filter(
    (p) => p.totalContainers > 0 && p.readyContainers === p.totalContainers,
  ).length;
  const desiredCount =
    selectedTarget.desiredReplicas ?? selectedTarget.pods.length;
  const readyCount = selectedTarget.readyReplicas ?? readyPodsCount;
  const hasHealthWarning = readyCount < desiredCount || totalRestarts > 0;

  return (
    <div className="relative flex min-w-0 flex-1 flex-col bg-[var(--bg-window)]">
      <TabBar getScrollTop={() => lastScrollTopRef.current} />

      {/* 极简对象上下文顶栏 */}
      <header className="flex h-11 shrink-0 items-center justify-between gap-3 border-b border-[var(--border-subtle)] bg-[var(--bg-surface)] px-4">
        <div className="flex min-w-0 items-center gap-2 text-xs">
          <span className="truncate text-[var(--text-muted)]">
            {selectedContext} / {selectedNamespace}
          </span>
          <span className="text-[var(--border-strong)]">/</span>
          <span className="truncate font-semibold text-[var(--text-primary)]">
            {selectedTarget.kind} {selectedTarget.name}
          </span>
          <button
            type="button"
            onClick={() =>
              void togglePinTarget({
                context: selectedContext,
                namespace: selectedNamespace,
                kind: selectedTarget.kind,
                name: selectedTarget.name,
              })
            }
            className={`shrink-0 rounded-md p-1 transition ${
              isPinned
                ? "text-amber-500"
                : "text-[var(--text-muted)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
            }`}
            title={isPinned ? "取消星标置顶" : "星标置顶此服务"}
          >
            <Star className={`h-3.5 w-3.5 ${isPinned ? "fill-current" : ""}`} />
          </button>
        </div>

        <div className="flex shrink-0 items-center gap-2">
          {selectedTarget.pods.length > 1 && (
            <SelectMenu
              variant="pill"
              align="right"
              icon={<Box className="h-3 w-3" />}
              value={selectedTarget.selectedPodName}
              options={podSelectOptions}
              onChange={(val) => void switchPodOrContainer(val)}
              className="max-w-[190px]"
              title="选择观察的副本范围"
            />
          )}

          {containerOptions.length > 0 && (
            <SelectMenu
              variant="pill"
              align="right"
              value={selectedTarget.selectedContainerName}
              options={containerSelectOptions}
              onChange={(val) =>
                void switchPodOrContainer(selectedTarget.selectedPodName, val)
              }
              className="max-w-[140px]"
              title="选择容器"
            />
          )}

          {/* 实时 / 上次运行分段胶囊 */}
          <div className="flex h-7 items-center rounded-full border border-[var(--border-subtle)] bg-[var(--bg-window)] p-0.5 text-[11px]">
            <button
              type="button"
              onClick={() => void setPreviousMode(false)}
              className={`rounded-full px-2.5 py-0.5 transition ${
                !selectedTarget.previousMode
                  ? "bg-[var(--bg-surface)] font-medium text-[var(--text-primary)] shadow-2xs"
                  : "text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
              }`}
            >
              实时
            </button>
            <button
              type="button"
              onClick={() => void setPreviousMode(true)}
              className={`rounded-full px-2.5 py-0.5 transition ${
                selectedTarget.previousMode
                  ? "bg-[var(--bg-surface)] font-medium text-[var(--text-primary)] shadow-2xs"
                  : "text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
              }`}
              title="查看容器重启前的上一次运行日志 (--previous)"
            >
              上次运行
            </button>
          </div>

          {/* 零占高状态/事件/版本抽屉触发胶囊 */}
          <button
            type="button"
            onClick={toggleInspector}
            className={`flex h-7 items-center gap-1.5 rounded-full border px-2.5 text-[11px] transition ${
              inspectorOpen
                ? "border-[var(--text-accent)] bg-[var(--bg-selected)] font-medium text-[var(--text-accent)]"
                : hasHealthWarning
                  ? "border-[var(--border-strong)] bg-[var(--bg-window)] text-[var(--status-warn)] hover:bg-[var(--bg-hover)]"
                  : "border-[var(--border-subtle)] bg-[var(--bg-window)] text-[var(--text-secondary)] hover:border-[var(--border-strong)] hover:text-[var(--text-primary)]"
            }`}
            title="展开状态、事件与版本运行信息"
          >
            <Activity className="h-3 w-3" />
            <span className="font-mono-log">
              {readyCount}/{desiredCount}
            </span>
            {totalRestarts > 0 && (
              <span className="text-[10px]">· {totalRestarts}次重启</span>
            )}
          </button>

          <StreamStatusBadge status={streamStatus} />

          {/* 独立操作菜单（与日志工具栏物理隔离） */}
          <div ref={menuRef} className="relative">
            <button
              type="button"
              onClick={() => setOpsMenuOpen((v) => !v)}
              className="flex h-7 items-center gap-1 rounded-full border border-[var(--border-subtle)] bg-[var(--bg-window)] px-2.5 text-xs text-[var(--text-secondary)] transition hover:border-[var(--border-strong)] hover:text-[var(--text-primary)]"
              title="资源操作菜单"
            >
              <MoreHorizontal className="h-3.5 w-3.5" />
            </button>

            {opsMenuOpen && (
              <div className="glass-panel absolute right-0 top-full z-40 mt-1.5 w-64 rounded-xl border border-[var(--border-strong)] p-1.5">
                <button
                  type="button"
                  onClick={() => {
                    setOpsMenuOpen(false);
                    void refreshResources();
                  }}
                  className="flex w-full items-center gap-2 rounded-lg px-2.5 py-1.5 text-left text-xs text-[var(--text-primary)] transition hover:bg-[var(--bg-hover)]"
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
                      className="flex w-full items-center gap-2 rounded-lg px-2.5 py-1.5 text-left text-xs text-[var(--status-danger)] transition hover:bg-[var(--bg-hover)] disabled:cursor-not-allowed disabled:text-[var(--text-muted)] disabled:hover:bg-transparent"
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

      {/* 滚动重启进度横幅 & 强确认弹窗 & 同副本上下文弹窗 */}
      <RolloutStatusBanner />
      <RolloutConfirmDialog />
      <ContextWindowDialog />

      {/* 按需展开的状态/事件/运行信息抽屉 */}
      <StatusEventsPanel />

      {/* 极简一体化工具栏 */}
      <div className="flex h-10 shrink-0 items-center justify-between gap-2 border-b border-[var(--border-subtle)] bg-[var(--bg-surface)] px-3 text-xs">
        <div className="flex shrink-0 items-center gap-1.5">
          {!selectedTarget.previousMode && (
            <button
              type="button"
              onClick={() => setFollowing(!following)}
              className={`flex h-7 items-center gap-1.5 rounded-lg border px-2.5 transition ${
                following
                  ? "border-[var(--text-accent)] bg-[var(--bg-selected)] font-medium text-[var(--text-accent)]"
                  : "border-[var(--border-subtle)] bg-[var(--bg-window)] text-[var(--text-primary)] hover:border-[var(--border-strong)]"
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

          {streamStatus === "disconnected" && (
            <button
              type="button"
              onClick={() => void reconnectStream()}
              className="flex h-7 items-center gap-1 rounded-lg bg-[var(--status-danger)] px-2.5 font-medium text-white transition hover:opacity-90"
            >
              <RefreshCw className="h-3 w-3" />
              <span>重连</span>
            </button>
          )}

          <div className="flex h-7 items-center rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-window)] p-0.5 text-[11px]">
            {(
              [
                { id: "all", label: "全部" },
                { id: "warn_and_above", label: "WARN+" },
                { id: "error_only", label: "ERROR" },
              ] as const
            ).map((opt) => (
              <button
                key={opt.id}
                type="button"
                onClick={() => setLevelFilter(opt.id)}
                className={`rounded-md px-2 py-0.5 transition ${
                  levelFilter === opt.id
                    ? "bg-[var(--bg-surface)] font-medium text-[var(--text-primary)] shadow-2xs"
                    : "text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
                }`}
              >
                {opt.label}
              </button>
            ))}
          </div>
        </div>

        {/* 一体化搜索药丸 */}
        <div className="flex min-w-0 flex-1 items-center justify-center gap-1.5">
          <div className="flex h-7 w-[340px] max-w-full items-center rounded-full border border-[var(--border-subtle)] bg-[var(--bg-window)] pl-2.5 pr-1 transition focus-within:border-[var(--text-accent)]">
            <Search className="h-3.5 w-3.5 shrink-0 text-[var(--text-muted)]" />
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
              className="min-w-0 flex-1 bg-transparent px-2 text-xs text-[var(--text-primary)] outline-none placeholder:text-[var(--text-muted)]"
            />
            {searchQuery && (
              <button
                type="button"
                onClick={() => setSearchQuery("")}
                className="rounded-full p-0.5 text-[var(--text-muted)] hover:text-[var(--text-primary)]"
                title="清除搜索"
              >
                <X className="h-3 w-3" />
              </button>
            )}
            {trimmedQuery && (
              <span className="font-mono-log px-1.5 text-[10px] text-[var(--text-secondary)]">
                {matchedRowIndices.length === 0
                  ? "0/0"
                  : `${safeMatchIndex + 1}/${matchedRowIndices.length}`}
              </span>
            )}
            <div className="flex items-center border-l border-[var(--border-subtle)] pl-1">
              <button
                type="button"
                onClick={toggleCaseSensitive}
                className={`rounded px-1 py-0.5 font-mono-log text-[10px] transition ${
                  searchCaseSensitive
                    ? "bg-[var(--bg-selected)] font-semibold text-[var(--text-accent)]"
                    : "text-[var(--text-muted)] hover:text-[var(--text-primary)]"
                }`}
                title="区分大小写"
              >
                Aa
              </button>
              <button
                type="button"
                disabled={matchedRowIndices.length === 0}
                onClick={() => stepMatch(-1)}
                className="rounded p-0.5 text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] disabled:opacity-35"
                title="上一个匹配 (⇧⌘G)"
              >
                <ChevronUp className="h-3.5 w-3.5" />
              </button>
              <button
                type="button"
                disabled={matchedRowIndices.length === 0}
                onClick={() => stepMatch(1)}
                className="rounded p-0.5 text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] disabled:opacity-35"
                title="下一个匹配 (⌘G)"
              >
                <ChevronDown className="h-3.5 w-3.5" />
              </button>
            </div>
          </div>

          <button
            type="button"
            onClick={toggleOnlyMatching}
            className={`flex h-7 items-center gap-1 rounded-full border px-2.5 transition ${
              onlyMatching
                ? "border-[var(--text-accent)] bg-[var(--bg-selected)] font-medium text-[var(--text-accent)]"
                : "border-[var(--border-subtle)] bg-[var(--bg-window)] text-[var(--text-secondary)] hover:border-[var(--border-strong)] hover:text-[var(--text-primary)]"
            }`}
            title="仅显示匹配行"
          >
            <Filter className="h-3 w-3" />
            <span>仅匹配</span>
          </button>

          {/* 排除噪音 Popover */}
          <div ref={excludeRef} className="relative">
            <button
              type="button"
              onClick={() => setExcludePopoverOpen((v) => !v)}
              className={`flex h-7 items-center gap-1 rounded-full border px-2.5 transition ${
                excludeTerms.length > 0
                  ? "border-[var(--status-warn)] bg-[var(--bg-selected)] font-medium text-[var(--status-warn)]"
                  : "border-[var(--border-subtle)] bg-[var(--bg-window)] text-[var(--text-secondary)] hover:border-[var(--border-strong)] hover:text-[var(--text-primary)]"
              }`}
              title="排除心跳等噪音日志（按服务记忆）"
            >
              <Ban className="h-3 w-3" />
              <span>
                排除{excludeTerms.length > 0 ? ` (${excludeTerms.length})` : ""}
              </span>
            </button>

            {excludePopoverOpen && (
              <div className="glass-panel absolute right-0 top-full z-40 mt-1.5 w-72 rounded-xl border border-[var(--border-strong)] p-3">
                <div className="text-xs font-medium text-[var(--text-primary)]">
                  排除噪音关键字（按服务自动记忆）
                </div>
                <form onSubmit={handleAddExclude} className="mt-2 flex gap-1.5">
                  <input
                    type="text"
                    value={newExcludeInput}
                    onChange={(e) => setNewExcludeInput(e.target.value)}
                    placeholder="如 /healthz 或 kube-probe"
                    className="min-w-0 flex-1 rounded-lg border border-[var(--border-strong)] bg-[var(--bg-surface)] px-2.5 py-1 text-xs outline-none focus:border-[var(--text-accent)]"
                  />
                  <button
                    type="submit"
                    className="rounded-lg bg-[var(--text-accent)] px-2.5 py-1 text-xs font-medium text-white hover:opacity-90"
                  >
                    添加
                  </button>
                </form>
                <div className="mt-2.5 flex flex-wrap gap-1">
                  {COMMON_NOISE_TERMS.map((term) => {
                    const active = excludeTerms.includes(term);
                    return (
                      <button
                        key={term}
                        type="button"
                        onClick={() =>
                          void (active
                            ? removeExcludeTerm(term)
                            : addExcludeTerm(term))
                        }
                        className={`rounded-full border px-2 py-0.5 text-[11px] transition ${
                          active
                            ? "border-[var(--status-warn)] bg-[var(--bg-selected)] text-[var(--status-warn)]"
                            : "border-[var(--border-subtle)] bg-[var(--bg-surface)] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)]"
                        }`}
                      >
                        {active ? `✓ ${term}` : `+ ${term}`}
                      </button>
                    );
                  })}
                </div>
              </div>
            )}
          </div>
        </div>

        {/* 右侧：JSON 摘要 & 换行切换 & 提示 */}
        <div className="flex shrink-0 items-center gap-1.5">
          {copyToast && (
            <span className="rounded-full bg-[var(--bg-selected)] px-2.5 py-0.5 text-[11px] font-medium text-[var(--status-ok)]">
              {copyToast}
            </span>
          )}
          <button
            type="button"
            onClick={toggleStructuredJsonMode}
            className={`flex h-7 w-7 items-center justify-center rounded-lg border transition ${
              structuredJsonMode
                ? "border-[var(--text-accent)] bg-[var(--bg-selected)] text-[var(--text-accent)]"
                : "border-[var(--border-subtle)] bg-[var(--bg-window)] text-[var(--text-secondary)] hover:border-[var(--border-strong)]"
            }`}
            title={
              structuredJsonMode
                ? "当前：JSON 结构化摘要（点击切回原始文本）"
                : "当前：原始文本（点击开启 JSON 摘要）"
            }
          >
            <Braces className="h-3.5 w-3.5" />
          </button>

          <button
            type="button"
            onClick={toggleWrapLines}
            className={`flex h-7 w-7 items-center justify-center rounded-lg border transition ${
              wrapLines
                ? "border-[var(--text-accent)] bg-[var(--bg-selected)] text-[var(--text-accent)]"
                : "border-[var(--border-subtle)] bg-[var(--bg-window)] text-[var(--text-secondary)] hover:border-[var(--border-strong)]"
            }`}
            title={wrapLines ? "当前：自动换行（点击切为单行横滚）" : "当前：单行对齐"}
          >
            <WrapText className="h-3.5 w-3.5" />
          </button>
        </div>
      </div>

      {/* 生效中的字段精确匹配 / 排除词轻量胶囊条 */}
      {hasActiveFilterBadges && (
        <div className="flex flex-wrap items-center gap-1.5 border-b border-[var(--border-subtle)] bg-[var(--bg-window)] px-4 py-1 text-[11px]">
          {fieldFilter && (
            <span className="inline-flex items-center gap-1 rounded-full border border-[var(--text-accent)] bg-[var(--bg-selected)] px-2.5 py-0.5 text-[var(--text-accent)]">
              <span>
                字段精确匹配：{fieldFilter.key} = {fieldFilter.value}
              </span>
              <button
                type="button"
                onClick={() => setFieldFilter(null)}
                className="hover:opacity-75"
                title="清除字段筛选"
              >
                <X className="h-3 w-3" />
              </button>
            </span>
          )}
          {excludeTerms.map((term) => (
            <span
              key={term}
              className="inline-flex items-center gap-1 rounded-full border border-[var(--border-strong)] bg-[var(--bg-surface)] px-2.5 py-0.5 text-[var(--text-secondary)]"
            >
              <span>排除：{term}</span>
              <button
                type="button"
                onClick={() => void removeExcludeTerm(term)}
                className="hover:text-[var(--text-primary)]"
                title="移除排除词"
              >
                <X className="h-3 w-3" />
              </button>
            </span>
          ))}
        </div>
      )}

      {/* 缓冲丢行提示 & 断线提示 */}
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

      {/* 主区域：虚拟日志画布 + 悬浮 HUD + 右侧 JSON 详情抽屉 */}
      <div className="relative flex min-h-0 flex-1 overflow-hidden">
        <div
          ref={scrollParentRef}
          onScroll={handleScroll}
          className={`scroller font-mono-log relative flex-1 overflow-y-auto px-3 py-2.5 text-[12px] leading-[22px] ${
            wrapLines ? "overflow-x-hidden" : "overflow-x-auto"
          }`}
        >
          {visibleLogs.length === 0 ? (
            <div className="py-12 text-center font-sans text-xs text-[var(--text-muted)]">
              {logs.length > 0
                ? "当前过滤条件下无匹配日志"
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
                width: wrapLines ? "100%" : "max-content",
                minWidth: "100%",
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
                      className="my-1.5 flex items-center gap-3 rounded-lg bg-[var(--bg-selected)] px-3 py-1.5 text-[11px] font-medium text-[var(--text-accent)]"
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
                const isInspected = inspectedLogEntry?.id === entry.id;

                const levelRowStyle = isFocusedMatch
                  ? "bg-[var(--bg-selected)] ring-1 ring-[var(--text-accent)]"
                  : isSelected || isInspected
                    ? "bg-[var(--bg-selected)]"
                    : entry.kind === "system_disconnect"
                      ? "bg-[var(--bg-sidebar)] text-[var(--status-danger)]"
                      : entry.level === "error"
                        ? "border-l-2 border-[var(--status-danger)] bg-[var(--bg-log-error)] hover:brightness-95"
                        : entry.level === "warn"
                          ? "border-l-2 border-[var(--status-warn)] bg-[var(--bg-log-warn)] hover:brightness-95"
                          : "hover:bg-[var(--bg-hover)]";

                const showStructured =
                  structuredJsonMode && entry.isJson && entry.jsonSummary;

                return (
                  <div
                    key={vRow.key}
                    data-index={vRow.index}
                    ref={virtualizer.measureElement}
                    onMouseEnter={() => {
                      if (
                        draggingRef.current &&
                        dragAnchorRef.current !== null
                      ) {
                        setSelectionRange(dragAnchorRef.current, entry.id);
                      }
                    }}
                    style={{
                      position: "absolute",
                      top: 0,
                      left: 0,
                      width: wrapLines ? "100%" : "max-content",
                      minWidth: "100%",
                      transform: `translateY(${vRow.start}px)`,
                    }}
                    className={`group flex items-baseline gap-2.5 rounded-md px-2 py-0.5 transition-colors ${levelRowStyle} ${
                      entry.kind === "system_disconnect"
                        ? "text-[var(--status-danger)]"
                        : isSystem
                          ? "text-[var(--text-secondary)]"
                          : "text-[var(--text-primary)]"
                    }`}
                  >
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
                      className="w-10 shrink-0 select-none text-right text-[10px] text-[var(--text-muted)] opacity-45 transition hover:text-[var(--text-accent)] hover:opacity-100"
                      title="点击或拖拽选择多行；Shift+点击可跨屏连选"
                    >
                      {entry.id}
                    </button>

                    <span className="w-[96px] shrink-0 select-none text-[11px] text-[var(--text-muted)] opacity-55">
                      {formatShortTime(entry.timestamp)}
                    </span>

                    {isMergedView && !isSystem && (
                      <span
                        className={`max-w-[185px] shrink-0 truncate select-none text-[11px] font-medium ${podBadgeColor(entry.podName)}`}
                        title={`${entry.podName}/${entry.containerName}`}
                      >
                        [{formatPodShort(entry.podName)}/{entry.containerName}]
                      </span>
                    )}

                    {!isSystem && entry.level !== "unknown" && (
                      <LevelBadge level={entry.level} />
                    )}

                    <span
                      onClick={() => {
                        if (entry.isJson && !window.getSelection()?.toString()) {
                          openJsonInspector(entry);
                        }
                      }}
                      className={`min-w-0 flex-1 ${
                        wrapLines
                          ? "whitespace-pre-wrap break-all"
                          : "whitespace-pre"
                      } ${entry.isJson ? "cursor-pointer" : ""}`}
                    >
                      {showStructured ? (
                        <span>
                          {trimmedQuery
                            ? renderHighlighted(
                                entry.jsonSummary!,
                                trimmedQuery,
                                searchCaseSensitive,
                              )
                            : entry.jsonSummary}
                        </span>
                      ) : trimmedQuery ? (
                        renderHighlighted(
                          entry.message,
                          trimmedQuery,
                          searchCaseSensitive,
                        )
                      ) : (
                        entry.message
                      )}
                    </span>

                    {!isSystem && (
                      <div className="flex shrink-0 items-center gap-1 opacity-0 transition group-hover:opacity-100">
                        {entry.isJson && (
                          <button
                            type="button"
                            onClick={() => openJsonInspector(entry)}
                            className="rounded-md border border-[var(--border-strong)] bg-[var(--bg-surface)] px-1.5 py-0 text-[10px] font-medium text-[var(--text-accent)] hover:bg-[var(--bg-hover)]"
                            title="展开 JSON 字段详情"
                          >
                            JSON
                          </button>
                        )}
                        <button
                          type="button"
                          onClick={() => void openContextWindow(entry.id)}
                          className="flex items-center gap-0.5 rounded-md border border-[var(--border-strong)] bg-[var(--bg-surface)] px-1.5 py-0 text-[10px] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
                          title="查看同一个 Pod 实例、同一个容器的前后 ±20 行原始日志"
                        >
                          <History className="h-2.5 w-2.5" />
                          <span>±20</span>
                        </button>
                      </div>
                    )}
                  </div>
                );
              })}
            </div>
          )}
        </div>

        {/* 右下角毛玻璃「跳到底部」悬浮药丸 */}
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
            style={{
              right: inspectedLogEntry ? "396px" : "20px",
            }}
            className="glass-pill absolute bottom-4 z-20 flex items-center gap-1.5 rounded-full border border-[var(--border-strong)] px-3.5 py-1.5 text-xs font-medium text-[var(--text-primary)] transition hover:border-[var(--text-accent)] hover:text-[var(--text-accent)]"
          >
            <ArrowDown className="h-3.5 w-3.5" />
            <span>
              跳到底部{unreadWhilePaused > 0 ? ` (+${unreadWhilePaused})` : ""}
            </span>
          </button>
        )}

        {/* 底部居中毛玻璃「已选 N 行」悬浮操作条 */}
        {selectedLineCount > 0 && (
          <div className="glass-pill absolute bottom-4 left-1/2 z-20 flex -translate-x-1/2 items-center gap-2 rounded-full border border-[var(--border-strong)] px-3.5 py-1.5 text-xs">
            <span className="font-medium text-[var(--text-primary)]">
              已选 {selectedLineCount} 行
            </span>
            <button
              type="button"
              onClick={() => void copySelectedLogs()}
              className="flex items-center gap-1 rounded-full bg-[var(--text-accent)] px-2.5 py-0.5 text-[11px] font-medium text-white transition hover:opacity-90"
            >
              <Copy className="h-3 w-3" />
              <span>复制 (⌘C)</span>
            </button>
            <button
              type="button"
              onClick={clearSelection}
              className="rounded-full p-1 text-[var(--text-muted)] transition hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
              title="取消选区 (Esc)"
            >
              <X className="h-3.5 w-3.5" />
            </button>
          </div>
        )}

        <JsonInspectorDrawer />
      </div>
    </div>
  );
}

function LevelBadge({ level }: { level: LogLevel }) {
  const map: Record<Exclude<LogLevel, "unknown">, { label: string; cls: string }> =
    {
      error: { label: "ERR", cls: "text-[var(--status-danger)]" },
      warn: { label: "WRN", cls: "text-[var(--status-warn)]" },
      info: { label: "INF", cls: "text-[var(--text-accent)]" },
      debug: { label: "DBG", cls: "text-[var(--text-muted)]" },
    };
  if (level === "unknown") return null;
  const cfg = map[level];
  return (
    <span
      className={`w-7 shrink-0 select-none text-[10px] font-semibold ${cfg.cls}`}
    >
      {cfg.label}
    </span>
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
      ? { label: "实时", dot: "bg-[var(--status-ok)]" }
      : status === "completed"
        ? { label: "上次日志", dot: "bg-[var(--text-accent)]" }
        : status === "connecting"
          ? { label: "连接中", dot: "bg-[var(--status-warn)]" }
          : status === "disconnected"
            ? { label: "已断开", dot: "bg-[var(--status-danger)]" }
            : { label: "已停止", dot: "bg-[var(--text-muted)]" };

  return (
    <span className="flex h-7 items-center gap-1.5 rounded-full border border-[var(--border-subtle)] bg-[var(--bg-window)] px-2.5 text-[11px] text-[var(--text-secondary)]">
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
