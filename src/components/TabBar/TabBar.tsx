import {
  ArrowRightLeft,
  Copy,
  PanelLeftOpen,
  Plus,
  Search,
  X,
} from "lucide-react";
import { useAppStore } from "../../stores/appStore";
import { PortForwardPopover } from "../LogViewer/PortForwardPopover";

interface TabBarProps {
  getScrollTop: () => number;
}

export function TabBar({ getScrollTop }: TabBarProps) {
  const {
    tabs,
    activeTabId,
    activeStreamKey,
    sidebarCollapsed,
    portForwards,
    portForwardOpen,
    toggleSidebar,
    createNewTab,
    duplicateTab,
    switchTab,
    closeTab,
    setCommandPaletteOpen,
    setPortForwardOpen,
  } = useAppStore();

  const activeForwardCount = portForwards.filter(
    (f) => f.status === "active",
  ).length;

  return (
    <div
      data-tauri-drag-region
      className={`flex h-11 shrink-0 items-center justify-between gap-2 border-b border-[var(--border-subtle)] bg-[var(--bg-sidebar)] px-2.5 select-none ${
        sidebarCollapsed ? "pl-20" : ""
      }`}
    >
      <div className="flex min-w-0 flex-1 items-center gap-1.5">
        {sidebarCollapsed && (
          <button
            type="button"
            onClick={toggleSidebar}
            className="mr-0.5 shrink-0 rounded-lg p-1.5 text-[var(--text-secondary)] transition hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
            title="展开侧栏 (⌘B)"
          >
            <PanelLeftOpen className="h-3.5 w-3.5" />
          </button>
        )}

        <div className="scroller flex min-w-0 items-center gap-1 overflow-x-auto">
          {tabs.map((tab) => {
            const isActive = tab.id === activeTabId;
            const hasFilter =
              tab.levelFilter !== "all" ||
              tab.excludeTerms.length > 0 ||
              tab.fieldFilter !== null ||
              (tab.onlyMatching && Boolean(tab.searchQuery.trim()));
            const isSharedStream =
              tab.streamKey !== null &&
              tab.streamKey === activeStreamKey &&
              tabs.filter((t) => t.streamKey === tab.streamKey).length > 1;

            return (
              <div
                key={tab.id}
                onMouseDown={(e) => {
                  if (e.button === 1) {
                    e.preventDefault();
                    void closeTab(tab.id);
                  }
                }}
                className={`group flex h-7 max-w-[205px] shrink-0 items-center gap-1.5 rounded-lg border px-2.5 text-xs transition ${
                  isActive
                    ? "border-[var(--border-strong)] bg-[var(--bg-surface)] font-medium text-[var(--text-primary)] shadow-xs"
                    : "border-transparent text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
                }`}
              >
                <button
                  type="button"
                  onClick={() => void switchTab(tab.id, getScrollTop())}
                  className="flex min-w-0 flex-1 items-center gap-1.5 text-left"
                  title={
                    tab.selectedTarget
                      ? `${tab.context} / ${tab.namespace} / ${tab.selectedTarget.kind} ${tab.title}`
                      : "新标签页"
                  }
                >
                  {hasFilter && (
                    <span
                      className="h-1.5 w-1.5 shrink-0 rounded-full bg-[var(--text-accent)]"
                      title="此标签页有生效的过滤条件"
                    />
                  )}
                  <span className="truncate">{tab.title}</span>
                  {isSharedStream && (
                    <span
                      className="shrink-0 rounded-full bg-[var(--bg-selected)] px-1.5 py-0.2 text-[9px] font-medium text-[var(--text-accent)]"
                      title="同目标日志流共用中"
                    >
                      共用
                    </span>
                  )}
                </button>

                {tab.selectedTarget && (
                  <button
                    type="button"
                    onClick={() => void duplicateTab(tab.id, getScrollTop())}
                    className="shrink-0 rounded p-0.5 text-[var(--text-muted)] opacity-0 transition hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)] group-hover:opacity-100"
                    title="克隆标签页（共用同一日志流，独立筛选）"
                  >
                    <Copy className="h-2.5 w-2.5" />
                  </button>
                )}

                <button
                  type="button"
                  onClick={() => void closeTab(tab.id)}
                  className="shrink-0 rounded p-0.5 text-[var(--text-muted)] opacity-55 transition hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)] group-hover:opacity-100"
                  title="关闭标签页 (⌘W)"
                >
                  <X className="h-3 w-3" />
                </button>
              </div>
            );
          })}
        </div>

        <button
          type="button"
          onClick={() => void createNewTab(getScrollTop())}
          className="shrink-0 rounded-lg p-1.5 text-[var(--text-secondary)] transition hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
          title="新建标签页 (⌘T)"
        >
          <Plus className="h-3.5 w-3.5" />
        </button>
      </div>

      {/* 右侧全局常驻工具入口：端口转发 & ⌘K */}
      <div className="flex shrink-0 items-center gap-1.5">
        <div className="relative">
          <button
            type="button"
            onClick={() => setPortForwardOpen(!portForwardOpen)}
            className={`flex h-7 items-center gap-1.5 rounded-full border px-2.5 text-xs transition ${
              activeForwardCount > 0
                ? "border-[var(--status-ok)] bg-[var(--bg-surface)] font-medium text-[var(--status-ok)] shadow-2xs"
                : portForwardOpen
                  ? "border-[var(--text-accent)] bg-[var(--bg-selected)] text-[var(--text-accent)]"
                  : "border-[var(--border-subtle)] bg-[var(--bg-surface)] text-[var(--text-secondary)] hover:border-[var(--border-strong)] hover:text-[var(--text-primary)]"
            }`}
            title="本地端口转发 (127.0.0.1)"
          >
            {activeForwardCount > 0 ? (
              <span className="h-1.5 w-1.5 rounded-full bg-[var(--status-ok)]" />
            ) : (
              <ArrowRightLeft className="h-3 w-3" />
            )}
            <span>
              转发{activeForwardCount > 0 ? ` · ${activeForwardCount}` : ""}
            </span>
          </button>
          <PortForwardPopover />
        </div>

        <button
          type="button"
          onClick={() => setCommandPaletteOpen(true)}
          className="flex h-7 items-center gap-1.5 rounded-full border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-2.5 text-xs text-[var(--text-secondary)] transition hover:border-[var(--border-strong)] hover:text-[var(--text-primary)]"
          title="快速查找服务或 Pod (⌘K)"
        >
          <Search className="h-3 w-3" />
          <span className="kbd-chip">⌘K</span>
        </button>
      </div>
    </div>
  );
}
