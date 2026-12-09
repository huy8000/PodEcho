import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from "react";
import { useVirtualizer } from "@tanstack/react-virtual";
import {
  ArrowDown,
  Box,
  ChevronDown,
  ChevronUp,
  Copy,
  History,
  Pause,
  Play,
  RefreshCw,
  RotateCw,
  Search,
  SlidersHorizontal,
  Sparkles,
  X,
} from "lucide-react";
import { useI18n } from "../../i18n";
import { resolveLogTargets, useAppStore } from "../../stores/appStore";
import {
  resolveLogFontStack,
  useSettingsStore,
} from "../../stores/settingsStore";
import {
  ALL_CONTAINERS_SCOPE,
  ALL_PODS_SCOPE,
  formatKubectlError,
  type LogEntry,
  type LogFieldFilter,
  type LogLevel,
  type LogLevelFilter,
  type LogTimeRange,
} from "../../types/k8s";
import { resolveLogCanvasTheme } from "../../utils/logCanvasTheme";
import { ContextWindowDialog } from "../LogViewer/ContextWindowDialog";
import { JsonInspectorDrawer } from "../LogViewer/JsonInspectorDrawer";
import { SelectMenu } from "../ui/SelectMenu";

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
    if (
      !entry.isJson ||
      !jsonFieldMatchesClient(entry.message, opts.fieldFilter)
    ) {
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

export function LogStreamView() {
  const { t } = useI18n();
  const {
    logFontPreset,
    logCustomFont,
    logFontSize,
    logLineHeight,
    logTheme,
    logBackground,
    logShowLineNumbers,
    logShowTimestamp,
    openSettings,
  } = useSettingsStore();

  const resolvedFontFamily = useMemo(
    () => resolveLogFontStack(logFontPreset, logCustomFont),
    [logFontPreset, logCustomFont],
  );
  const rowHeightPx = Math.max(16, Math.round(logFontSize * logLineHeight));
  const canvasTheme = useMemo(
    () => resolveLogCanvasTheme(logTheme, logBackground),
    [logTheme, logBackground],
  );

  const {
    selectedTarget,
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
    forceShowLogSource,
    rolloutProgress,
    logTimeRange,
    logSinceCustom,
    switchPodOrContainer,
    setPreviousMode,
    setLogTimeRange,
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
  } = useAppStore();

  const scrollParentRef = useRef<HTMLDivElement>(null);
  const lastScrollTopRef = useRef(0);
  const prevScrollTopRef = useRef(0);
  const programmaticScrollUntilRef = useRef(0);
  const searchInputRef = useRef<HTMLInputElement>(null);
  const optionsRef = useRef<HTMLDivElement>(null);
  const [optionsOpen, setOptionsOpen] = useState(false);
  const [newExcludeInput, setNewExcludeInput] = useState("");
  const [customTimeInput, setCustomTimeInput] = useState("");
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

  const lastRestartBoundaryIndex = useMemo(() => {
    for (let i = visibleLogs.length - 1; i >= 0; i--) {
      if (visibleLogs[i].kind === "restart_boundary") return i;
    }
    return -1;
  }, [visibleLogs]);

  const newPodNameSet = useMemo(() => {
    if (!rolloutProgress || rolloutProgress.newPodNames.length === 0) {
      return null;
    }
    return new Set(rolloutProgress.newPodNames);
  }, [rolloutProgress]);

  const previousTargetMeta = useMemo(() => {
    if (!selectedTarget?.previousMode) return null;
    const matchingPods =
      selectedTarget.selectedPodName === ALL_PODS_SCOPE
        ? selectedTarget.pods
        : selectedTarget.pods.filter(
            (p) => p.name === selectedTarget.selectedPodName,
          );
    const containers = matchingPods.flatMap((p) =>
      p.containers
        .filter(
          (c) =>
            selectedTarget.selectedContainerName === ALL_CONTAINERS_SCOPE ||
            c.name === selectedTarget.selectedContainerName,
        )
        .map((c) => ({ podName: p.name, container: c })),
    );
    const restarted = containers.find((x) => x.container.restartCount > 0) ?? containers[0];
    const totalRestarts = containers.reduce((sum, x) => sum + x.container.restartCount, 0);
    return {
      scopeLabel:
        selectedTarget.selectedPodName === ALL_PODS_SCOPE
          ? selectedTarget.name
          : selectedTarget.selectedContainerName === ALL_CONTAINERS_SCOPE
            ? selectedTarget.selectedPodName
            : `${selectedTarget.selectedPodName} / ${selectedTarget.selectedContainerName}`,
      totalRestarts,
      lastTerminationReason: restarted?.container.lastTerminationReason ?? null,
      lastExitCode: restarted?.container.lastExitCode ?? null,
    };
  }, [selectedTarget]);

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
    return [
      {
        value: ALL_PODS_SCOPE,
        label: t("log.allPods", { count: selectedTarget.pods.length }),
      },
      ...selectedTarget.pods.map((p) => ({
        value: p.name,
        label: p.name,
        hint: `${p.readyContainers}/${p.totalContainers}`,
      })),
    ];
  }, [selectedTarget, t]);

  const containerSelectOptions = useMemo(() => {
    const opts = containerOptions.map((c) => ({ value: c, label: c }));
    if (containerOptions.length > 1) {
      return [
        {
          value: ALL_CONTAINERS_SCOPE,
          label: t("log.allContainers", { count: containerOptions.length }),
        },
        ...opts,
      ];
    }
    return opts;
  }, [containerOptions, t]);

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
    estimateSize: () => rowHeightPx,
    overscan: 24,
    getItemKey: (index) => visibleLogs[index]?.id ?? index,
  });

  const lastLogId =
    visibleLogs.length > 0 ? visibleLogs[visibleLogs.length - 1].id : 0;
  const totalVirtualSize = virtualizer.getTotalSize();

  const scrollToBottom = useCallback(() => {
    if (visibleLogs.length === 0) return;
    programmaticScrollUntilRef.current = performance.now() + 240;
    virtualizer.scrollToIndex(visibleLogs.length - 1, { align: "end" });
    requestAnimationFrame(() => {
      const el = scrollParentRef.current;
      if (!el) return;
      if (el.scrollHeight - el.scrollTop - el.clientHeight > 2) {
        programmaticScrollUntilRef.current = performance.now() + 240;
        el.scrollTop = el.scrollHeight;
      }
      prevScrollTopRef.current = el.scrollTop;
      lastScrollTopRef.current = el.scrollTop;
    });
  }, [visibleLogs.length, virtualizer]);

  useEffect(() => {
    if (following && visibleLogs.length > 0) {
      scrollToBottom();
    }
  }, [following, lastLogId, visibleLogs.length, totalVirtualSize, scrollToBottom]);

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
    if (!optionsOpen) return;
    const onPointerDown = (e: PointerEvent) => {
      if (
        optionsRef.current &&
        !optionsRef.current.contains(e.target as Node)
      ) {
        setOptionsOpen(false);
      }
    };
    window.addEventListener("pointerdown", onPointerDown);
    return () => window.removeEventListener("pointerdown", onPointerDown);
  }, [optionsOpen]);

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

  if (!selectedTarget) return null;

  const handleScroll = () => {
    const el = scrollParentRef.current;
    if (!el) return;
    const curTop = el.scrollTop;
    const scrolledUp = curTop < prevScrollTopRef.current - 2;
    prevScrollTopRef.current = curTop;
    lastScrollTopRef.current = curTop;

    if (performance.now() < programmaticScrollUntilRef.current) {
      return;
    }

    const distanceToBottom = el.scrollHeight - curTop - el.clientHeight;
    if (scrolledUp && distanceToBottom > 36 && following) {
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

  const hasSecondaryOptionActive =
    onlyMatching || selectedTarget.previousMode || excludeTerms.length > 0;

  const showActiveChips =
    fieldFilter !== null ||
    excludeTerms.length > 0 ||
    onlyMatching;

  return (
    <div className="relative flex min-h-0 flex-1 flex-col">
      {/* 单条极简日志控制栏（严格 5 组视觉元素） */}
      <div className="flex h-10 shrink-0 items-center justify-between gap-2 border-b border-[var(--border-subtle)] bg-[var(--bg-surface)] px-4 text-xs">
        {/* 1. 范围选择器 */}
        <div className="flex shrink-0 items-center gap-1.5">
          {selectedTarget.pods.length > 1 && (
            <SelectMenu
              variant="pill"
              icon={<Box className="h-3 w-3" />}
              value={selectedTarget.selectedPodName}
              options={podSelectOptions}
              onChange={(val) => void switchPodOrContainer(val)}
              className="max-w-[180px]"
              title={t("log.switchPodTooltip")}
            />
          )}

          {containerOptions.length > 1 ? (
            <SelectMenu
              variant="pill"
              value={selectedTarget.selectedContainerName}
              options={containerSelectOptions}
              onChange={(val) =>
                void switchPodOrContainer(selectedTarget.selectedPodName, val)
              }
              className="max-w-[140px]"
              title={t("log.switchContainerTooltip")}
            />
          ) : (
            selectedTarget.pods.length === 1 &&
            containerOptions[0] && (
              <span className="font-mono-log rounded-full bg-[var(--bg-window)] px-2.5 py-0.5 text-[11px] text-[var(--text-secondary)]">
                {containerOptions[0]}
              </span>
            )
          )}
        </div>

        {/* 2. 一体化搜索药丸 */}
        <div className="flex h-7 min-w-[140px] max-w-[280px] flex-1 items-center rounded-full border border-[var(--border-subtle)] bg-[var(--bg-window)] pl-2.5 pr-1 transition focus-within:border-[var(--text-accent)]">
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
            placeholder={t("log.searchPlaceholder")}
            className="min-w-0 flex-1 bg-transparent px-2 text-xs text-[var(--text-primary)] outline-none placeholder:text-[var(--text-muted)]"
          />
          {searchQuery && (
            <button
              type="button"
              onClick={() => setSearchQuery("")}
              className="rounded-full p-0.5 text-[var(--text-muted)] hover:text-[var(--text-primary)]"
              title={t("log.clearSearch")}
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
              title={t("log.caseSensitive")}
            >
              Aa
            </button>
            <button
              type="button"
              disabled={matchedRowIndices.length === 0}
              onClick={() => stepMatch(-1)}
              className="rounded p-0.5 text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] disabled:opacity-35"
              title={t("log.prevMatch")}
            >
              <ChevronUp className="h-3.5 w-3.5" />
            </button>
            <button
              type="button"
              disabled={matchedRowIndices.length === 0}
              onClick={() => stepMatch(1)}
              className="rounded p-0.5 text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] disabled:opacity-35"
              title={t("log.nextMatch")}
            >
              <ChevronDown className="h-3.5 w-3.5" />
            </button>
          </div>
        </div>

        {/* 3/4/5. 级别分段 + 实时流控制 + 选项菜单 */}
        <div className="flex shrink-0 items-center gap-1.5">
          {/* 3. 级别分段 */}
          <div className="flex h-7 items-center rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-window)] p-0.5 text-[11px]">
            {(
              [
                { id: "all", label: t("log.levelAll") },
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

          {/* 3.5 时间范围选择 */}
          <div className="flex items-center gap-1">
            <select
              value={logTimeRange}
              disabled={selectedTarget.previousMode}
              title={t("logs.timeRange.hint")}
              onChange={(e) => {
                const next = e.target.value as LogTimeRange;
                if (next === "custom") {
                  if (!customTimeInput) {
                    const d = new Date(Date.now() - 15 * 60 * 1000);
                    const pad = (n: number) => String(n).padStart(2, "0");
                    setCustomTimeInput(
                      `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`,
                    );
                  }
                  void setLogTimeRange("custom", logSinceCustom ?? new Date(Date.now() - 15 * 60 * 1000).toISOString());
                } else {
                  void setLogTimeRange(next, null);
                }
              }}
              className="h-7 rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-window)] px-2 text-[11px] text-[var(--text-primary)] outline-none focus:border-[var(--text-accent)] disabled:opacity-45"
            >
              <option value="default">{t("logs.timeRange.default")}</option>
              <option value="5m">{t("logs.timeRange.5m")}</option>
              <option value="15m">{t("logs.timeRange.15m")}</option>
              <option value="1h">{t("logs.timeRange.1h")}</option>
              <option value="6h">{t("logs.timeRange.6h")}</option>
              <option value="24h">{t("logs.timeRange.24h")}</option>
              <option value="custom">{t("logs.timeRange.custom")}</option>
            </select>
          </div>

          {/* 4. 流控开关 */}
          {selectedTarget.previousMode ? (
            <button
              type="button"
              onClick={() => void setPreviousMode(false)}
              className="flex h-7 items-center gap-1.5 rounded-lg border border-[var(--text-accent)] bg-[var(--bg-selected)] px-2.5 text-[11px] font-medium text-[var(--text-accent)] transition hover:opacity-90"
            >
              <History className="h-3 w-3" />
              <span>{t("log.backToLive")}</span>
            </button>
          ) : streamStatus === "disconnected" ? (
            <button
              type="button"
              onClick={() => void reconnectStream()}
              className="flex h-7 items-center gap-1 rounded-lg bg-[var(--status-danger)] px-2.5 text-[11px] font-medium text-white transition hover:opacity-90"
            >
              <RefreshCw className="h-3 w-3" />
              <span>{t("log.reconnect")}</span>
            </button>
          ) : (
            <button
              type="button"
              onClick={() => {
                if (following) {
                  setFollowing(false);
                } else {
                  jumpToBottom();
                  scrollToBottom();
                }
              }}
              className={`flex h-7 items-center gap-1.5 rounded-lg border px-2.5 text-[11px] transition ${
                following
                  ? "border-[var(--text-accent)] bg-[var(--bg-selected)] font-medium text-[var(--text-accent)]"
                  : "border-[var(--border-subtle)] bg-[var(--bg-window)] text-[var(--text-primary)] hover:border-[var(--border-strong)]"
              }`}
            >
              <span
                className={`h-1.5 w-1.5 rounded-full ${
                  streamStatus === "streaming"
                    ? "bg-[var(--status-ok)]"
                    : streamStatus === "connecting"
                      ? "bg-[var(--status-warn)]"
                      : "bg-[var(--text-muted)]"
                }`}
              />
              {following ? (
                <>
                  <Pause className="h-3 w-3" />
                  <span>{t("log.pause")}</span>
                </>
              ) : (
                <>
                  <Play className="h-3 w-3" />
                  <span>{t("log.follow")}</span>
                </>
              )}
            </button>
          )}

          {/* 5. 选项与排除噪音 Popover */}
          <div ref={optionsRef} className="relative">
            <button
              type="button"
              onClick={() => setOptionsOpen((v) => !v)}
              className={`flex h-7 items-center gap-1.5 rounded-lg border px-2.5 text-[11px] transition ${
                optionsOpen || hasSecondaryOptionActive
                  ? "border-[var(--border-strong)] bg-[var(--bg-window)] font-medium text-[var(--text-primary)]"
                  : "border-[var(--border-subtle)] bg-[var(--bg-window)] text-[var(--text-secondary)] hover:border-[var(--border-strong)] hover:text-[var(--text-primary)]"
              }`}
              title={t("log.optionsTooltip")}
            >
              <SlidersHorizontal className="h-3 w-3" />
              <span>{t("log.options")}</span>
              {hasSecondaryOptionActive && (
                <span className="h-1.5 w-1.5 rounded-full bg-[var(--text-accent)]" />
              )}
            </button>

            {optionsOpen && (
              <div className="glass-panel absolute right-0 top-full z-40 mt-1.5 w-80 rounded-xl border border-[var(--border-strong)] p-3 text-xs">
                <div className="space-y-1.5">
                  <OptionToggleRow
                    label={t("log.onlyMatching")}
                    checked={onlyMatching}
                    onClick={toggleOnlyMatching}
                  />
                  <OptionToggleRow
                    label={t("log.previousLogs")}
                    checked={selectedTarget.previousMode}
                    onClick={() =>
                      void setPreviousMode(!selectedTarget.previousMode)
                    }
                  />
                  <OptionToggleRow
                    label={t("log.jsonSummary")}
                    checked={structuredJsonMode}
                    onClick={toggleStructuredJsonMode}
                  />
                  <OptionToggleRow
                    label={t("log.wrapLines")}
                    checked={wrapLines}
                    onClick={toggleWrapLines}
                  />
                  <button
                    type="button"
                    onClick={() => {
                      setOptionsOpen(false);
                      openSettings("log_style");
                    }}
                    className="flex w-full items-center gap-2 rounded-lg px-2 py-1.5 text-left text-xs text-[var(--text-accent)] transition hover:bg-[var(--bg-hover)]"
                  >
                    <Sparkles className="h-3.5 w-3.5" />
                    <span>{t("log.customizeStyle")}</span>
                  </button>
                </div>

                <div className="mt-3 border-t border-[var(--border-subtle)] pt-2.5">
                  <div className="text-[11px] font-medium text-[var(--text-primary)]">
                    {t("log.excludeNoiseTitle")}
                  </div>
                  <form
                    onSubmit={handleAddExclude}
                    className="mt-1.5 flex gap-1.5"
                  >
                    <input
                      type="text"
                      value={newExcludeInput}
                      onChange={(e) => setNewExcludeInput(e.target.value)}
                      placeholder={t("log.excludePlaceholder")}
                      className="min-w-0 flex-1 rounded-lg border border-[var(--border-strong)] bg-[var(--bg-surface)] px-2.5 py-1 text-xs outline-none focus:border-[var(--text-accent)]"
                    />
                    <button
                      type="submit"
                      className="rounded-lg bg-[var(--text-accent)] px-2.5 py-1 text-xs font-medium text-white hover:opacity-90"
                    >
                      {t("common.add")}
                    </button>
                  </form>
                  <div className="mt-2 flex flex-wrap gap-1">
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
              </div>
            )}
          </div>
        </div>
      </div>

      {/* 自定义时间范围二级条 */}
      {logTimeRange === "custom" && !selectedTarget.previousMode && (
        <div className="flex flex-wrap items-center justify-between gap-2 border-b border-[var(--border-subtle)] bg-[var(--bg-surface)] px-4 py-1.5 text-xs">
          <div className="flex items-center gap-2">
            <span className="text-[11px] font-medium text-[var(--text-secondary)]">
              {t("logs.timeRange.custom")}:
            </span>
            <input
              type="datetime-local"
              value={customTimeInput}
              onChange={(e) => setCustomTimeInput(e.target.value)}
              className="h-7 rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-window)] px-2 text-[11px] text-[var(--text-primary)] outline-none focus:border-[var(--text-accent)]"
            />
            <button
              type="button"
              onClick={() => {
                if (!customTimeInput) return;
                const iso = new Date(customTimeInput).toISOString();
                void setLogTimeRange("custom", iso);
              }}
              className="h-7 rounded-lg bg-[var(--text-accent)] px-2.5 text-[11px] font-medium text-white hover:opacity-90"
            >
              {t("logs.timeRange.apply")}
            </button>
          </div>
          <span className="text-[10.5px] text-[var(--text-muted)]">
            {t("logs.timeRange.hint")}
          </span>
        </div>
      )}

      {/* 上次重启前日志（--previous）专属上下文条 */}
      {selectedTarget.previousMode && previousTargetMeta && (
        <div className="flex flex-wrap items-center justify-between gap-2 border-b border-[var(--border-subtle)] bg-[var(--bg-log-warn)] px-4 py-2 text-xs">
          <div className="flex min-w-0 flex-wrap items-center gap-2">
            <span className="inline-flex items-center gap-1.5 font-medium text-[var(--status-warn)]">
              <History className="h-3.5 w-3.5 shrink-0" />
              <span>{t("log.previousBannerTitle")}</span>
            </span>
            <span className="font-mono-log truncate rounded-md bg-[var(--bg-surface)]/80 px-2 py-0.5 text-[11px] text-[var(--text-primary)]">
              {previousTargetMeta.scopeLabel}
            </span>
            {previousTargetMeta.totalRestarts > 0 && (
              <span className="rounded-md bg-[var(--bg-surface)]/80 px-2 py-0.5 text-[11px] font-medium text-[var(--status-warn)]">
                {t("log.previousBannerRestarts", {
                  count: previousTargetMeta.totalRestarts,
                })}
              </span>
            )}
            {previousTargetMeta.lastTerminationReason && (
              <span className="font-mono-log rounded-md bg-[var(--bg-surface)]/80 px-2 py-0.5 text-[11px] text-[var(--text-secondary)]">
                {t("log.previousBannerExit", {
                  reason:
                    previousTargetMeta.lastExitCode !== null
                      ? `${previousTargetMeta.lastTerminationReason} (#${previousTargetMeta.lastExitCode})`
                      : previousTargetMeta.lastTerminationReason,
                })}
              </span>
            )}
          </div>
          <button
            type="button"
            onClick={() => void setPreviousMode(false)}
            className="shrink-0 rounded-md border border-[var(--border-strong)] bg-[var(--bg-surface)] px-2.5 py-0.5 text-[11px] font-medium text-[var(--text-primary)] transition hover:border-[var(--text-accent)] hover:text-[var(--text-accent)]"
          >
            {t("log.backToLive")}
          </button>
        </div>
      )}

      {/* 仅在激活次级筛选时出现的可关闭胶囊条 */}
      {showActiveChips && (
        <div className="flex flex-wrap items-center gap-1.5 border-b border-[var(--border-subtle)] bg-[var(--bg-window)] px-4 py-1.5 text-[11px]">
          {onlyMatching && (
            <span className="inline-flex items-center gap-1 rounded-full border border-[var(--border-strong)] bg-[var(--bg-surface)] px-2.5 py-0.5 text-[var(--text-primary)]">
              <span>{t("log.onlyMatching")}</span>
              <button
                type="button"
                onClick={toggleOnlyMatching}
                className="hover:opacity-75"
              >
                <X className="h-3 w-3" />
              </button>
            </span>
          )}
          {fieldFilter && (
            <span className="inline-flex items-center gap-1 rounded-full border border-[var(--text-accent)] bg-[var(--bg-selected)] px-2.5 py-0.5 text-[var(--text-accent)]">
              <span>
                {t("log.chipField", {
                  key: fieldFilter.key,
                  value: fieldFilter.value,
                })}
              </span>
              <button
                type="button"
                onClick={() => setFieldFilter(null)}
                className="hover:opacity-75"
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
              <span>{t("log.chipExclude", { term })}</span>
              <button
                type="button"
                onClick={() => void removeExcludeTerm(term)}
                className="hover:text-[var(--text-primary)]"
              >
                <X className="h-3 w-3" />
              </button>
            </span>
          ))}
        </div>
      )}

      {droppedCount > 0 && (
        <div className="border-b border-[var(--border-subtle)] bg-[var(--bg-sidebar)] px-4 py-1 text-[11px] text-[var(--status-warn)]">
          {t("log.droppedNotice", { count: droppedCount.toLocaleString() })}
        </div>
      )}

      {streamStatus === "disconnected" && streamError && (
        <div className="border-b border-[var(--border-subtle)] bg-[var(--bg-sidebar)] px-4 py-1.5 text-[11px] text-[var(--status-danger)]">
          {formatKubectlError(streamError).title}：{streamStatusReason}
        </div>
      )}

      {/* 虚拟日志画布 + 悬浮 HUD + 右侧 JSON 抽屉 */}
      <div
        className={`relative flex min-h-0 flex-1 overflow-hidden ${canvasTheme.className}`}
        style={canvasTheme.style}
      >
        {copyToast && (
          <div className="glass-pill absolute right-4 top-3 z-30 rounded-full border border-[var(--border-strong)] px-3 py-1 text-[11px] font-medium text-[var(--status-ok)]">
            {copyToast}
          </div>
        )}

        <div
          ref={scrollParentRef}
          onScroll={handleScroll}
          onWheel={(e) => {
            if (e.deltaY < -2 && following) {
              const el = scrollParentRef.current;
              if (el && el.scrollHeight > el.clientHeight + 8) {
                setFollowing(false);
              }
            }
          }}
          style={{
            fontFamily: resolvedFontFamily,
            fontSize: `${logFontSize}px`,
            lineHeight: logLineHeight,
            fontVariantNumeric: "tabular-nums",
          }}
          className={`scroller relative flex-1 overflow-y-auto px-3 py-2.5 ${
            wrapLines ? "overflow-x-hidden" : "overflow-x-auto"
          }`}
        >
          {visibleLogs.length === 0 ? (
            <div className="py-16 text-center font-sans text-xs text-[var(--text-muted)]">
              {logs.length > 0
                ? t("log.emptyFiltered")
                : streamStatus === "connecting"
                  ? t("log.connecting")
                  : streamStatus === "streaming"
                    ? t("log.waitingOutput")
                    : t("log.noLogs")}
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
                  const cleanMessage = entry.message
                    .replace(/[═]+/g, "")
                    .trim();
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
                      className="flex select-none items-center gap-3 px-2 py-2.5 font-sans text-[11px]"
                    >
                      <span className="h-px flex-1 bg-gradient-to-r from-transparent via-[var(--border-strong)] to-[var(--text-accent)]/40" />
                      <span className="inline-flex shrink-0 items-center gap-1.5 rounded-full border border-[var(--text-accent)]/25 bg-[var(--bg-selected)]/80 px-3 py-0.5 font-medium text-[var(--text-accent)]">
                        <RotateCw className="h-3 w-3 shrink-0" />
                        <span>{cleanMessage}</span>
                        {entry.timestamp && (
                          <span className="font-mono-log text-[10px] opacity-75">
                            {formatShortTime(entry.timestamp)}
                          </span>
                        )}
                      </span>
                      <span className="h-px flex-1 bg-gradient-to-l from-transparent via-[var(--border-strong)] to-[var(--text-accent)]/40" />
                    </div>
                  );
                }

                const isSystem = entry.kind !== "stdout";
                const isPreRestart =
                  lastRestartBoundaryIndex !== -1 &&
                  vRow.index < lastRestartBoundaryIndex;
                const isNewRolloutPod =
                  !isSystem &&
                  !isPreRestart &&
                  Boolean(newPodNameSet?.has(entry.podName));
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
                      isPreRestart && !isSelected && !isFocusedMatch
                        ? "opacity-60 hover:opacity-100"
                        : ""
                    } ${
                      entry.kind === "system_disconnect"
                        ? "text-[var(--status-danger)]"
                        : isSystem
                          ? "text-[var(--text-secondary)]"
                          : "text-[var(--text-primary)]"
                    }`}
                  >
                    {logShowLineNumbers && (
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
                        className="log-line-meta w-10 shrink-0 select-none text-right text-[10px] text-[var(--text-muted)] opacity-45 transition hover:text-[var(--text-accent)] hover:opacity-100"
                        title={t("log.lineSelectTitle")}
                      >
                        {entry.id}
                      </button>
                    )}

                    {logShowTimestamp && (
                      <span
                        onMouseDown={(e) => {
                          if (e.button !== 0 || logShowLineNumbers) return;
                          if (e.shiftKey) {
                            selectLine(entry.id, true);
                          } else {
                            draggingRef.current = true;
                            dragAnchorRef.current = entry.id;
                            selectLine(entry.id, false);
                          }
                        }}
                        className="log-line-meta w-[96px] shrink-0 select-none text-[11px] text-[var(--text-muted)] opacity-55"
                      >
                        {formatShortTime(entry.timestamp)}
                      </span>
                    )}

                    {isMergedView && !isSystem && (
                      <span className="inline-flex max-w-[210px] shrink-0 items-center gap-1 select-none">
                        {isNewRolloutPod && (
                          <span className="log-rollout-badge rounded bg-[var(--status-ok)]/15 px-1 py-px font-sans text-[9px] font-semibold leading-tight text-[var(--status-ok)]">
                            {t("log.newPodBadge")}
                          </span>
                        )}
                        <span
                          className={`log-pod-label truncate text-[11px] font-medium ${podBadgeColor(entry.podName)}`}
                          title={`${entry.podName}/${entry.containerName}`}
                        >
                          [{formatPodShort(entry.podName)}/{entry.containerName}]
                        </span>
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
                            title={t("log.expandJson")}
                          >
                            JSON
                          </button>
                        )}
                        <button
                          type="button"
                          onClick={() => void openContextWindow(entry.id)}
                          className="flex items-center gap-0.5 rounded-md border border-[var(--border-strong)] bg-[var(--bg-surface)] px-1.5 py-0 text-[10px] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
                          title={t("log.contextWindowTitle")}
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
              scrollToBottom();
            }}
            style={{
              right: inspectedLogEntry ? "396px" : "20px",
            }}
            className="glass-pill absolute bottom-4 z-20 flex items-center gap-1.5 rounded-full border border-[var(--border-strong)] px-3.5 py-1.5 text-xs font-medium text-[var(--text-primary)] transition hover:border-[var(--text-accent)] hover:text-[var(--text-accent)]"
          >
            <ArrowDown className="h-3.5 w-3.5" />
            <span>
              {t("log.jumpToBottom")}
              {unreadWhilePaused > 0 ? ` (+${unreadWhilePaused})` : ""}
            </span>
          </button>
        )}

        {/* 底部居中毛玻璃「已选 N 行」悬浮操作条 */}
        {selectedLineCount > 0 && (
          <div className="glass-pill absolute bottom-4 left-1/2 z-20 flex -translate-x-1/2 items-center gap-2 rounded-full border border-[var(--border-strong)] px-3.5 py-1.5 text-xs">
            <span className="font-medium text-[var(--text-primary)]">
              {t("log.selectedLines", { count: selectedLineCount })}
            </span>
            <button
              type="button"
              onClick={() => void copySelectedLogs()}
              className="flex items-center gap-1 rounded-full bg-[var(--text-accent)] px-2.5 py-0.5 text-[11px] font-medium text-white transition hover:opacity-90"
            >
              <Copy className="h-3 w-3" />
              <span>{t("log.copyShortcut")}</span>
            </button>
            <button
              type="button"
              onClick={clearSelection}
              className="rounded-full p-1 text-[var(--text-muted)] transition hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
              title={t("log.clearSelectionTooltip")}
            >
              <X className="h-3.5 w-3.5" />
            </button>
          </div>
        )}

        <JsonInspectorDrawer />
      </div>

      <ContextWindowDialog />
    </div>
  );
}

function OptionToggleRow({
  label,
  checked,
  onClick,
}: {
  label: string;
  checked: boolean;
  onClick: () => void;
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      className="flex w-full items-center justify-between rounded-lg px-2 py-1.5 text-left text-xs text-[var(--text-primary)] transition hover:bg-[var(--bg-hover)]"
    >
      <span>{label}</span>
      <span
        className={`flex h-4 w-7 items-center rounded-full p-0.5 transition ${
          checked ? "bg-[var(--text-accent)]" : "bg-[var(--border-strong)]"
        }`}
      >
        <span
          className={`h-3 w-3 rounded-full bg-white transition-transform ${
            checked ? "translate-x-3" : "translate-x-0"
          }`}
        />
      </span>
    </button>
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
        className="log-search-match rounded-xs bg-amber-300/70 px-0.5 text-inherit dark:bg-amber-500/45"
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

function formatShortTime(ts: string | null): string {
  if (!ts) return "--:--:--.---";
  const tIdx = ts.indexOf("T");
  if (tIdx === -1) return ts;
  const timePart = ts.slice(tIdx + 1).replace("Z", "");
  return timePart.slice(0, 12);
}
