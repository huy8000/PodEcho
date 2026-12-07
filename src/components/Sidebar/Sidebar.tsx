import { useMemo, useState } from "react";
import {
  ArrowRightLeft,
  Box,
  CopyPlus,
  Layers,
  PanelLeftClose,
  Plus,
  RefreshCw,
  Search,
  Server,
  Star,
  X,
} from "lucide-react";
import { useAppStore } from "../../stores/appStore";
import { BrandIcon } from "../ui/BrandIcon";
import { SelectMenu } from "../ui/SelectMenu";

function requestCurrentScrollTop(): number {
  let current = 0;
  window.dispatchEvent(
    new CustomEvent("podecho://get-scroll-top", {
      detail: (val: number) => {
        current = val;
      },
    }),
  );
  return current;
}

export function Sidebar() {
  const {
    contexts,
    selectedContext,
    namespaces,
    namespacesRestricted,
    namespaceWarning,
    selectedNamespace,
    resources,
    loadingContexts,
    loadingResources,
    activeNav,
    tabs,
    activeTabId,
    streamStatus,
    pinnedTargets,
    portForwards,
    selectContext,
    selectNamespace,
    addManualNamespace,
    refreshResources,
    toggleSidebar,
    setCommandPaletteOpen,
    navigateTo,
    switchTab,
    duplicateTab,
    closeTab,
    openPinnedTarget,
    togglePinTarget,
  } = useAppStore();

  const [addingNamespace, setAddingNamespace] = useState(false);
  const [manualNs, setManualNs] = useState("");

  const handleAddNamespace = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!manualNs.trim()) return;
    await addManualNamespace(manualNs);
    setManualNs("");
    setAddingNamespace(false);
  };

  const contextOptions = useMemo(
    () =>
      contexts.map((ctx) => ({
        value: ctx.name,
        label: ctx.name,
        hint: ctx.isCurrent ? "当前" : undefined,
      })),
    [contexts],
  );

  const namespaceOptions = useMemo(
    () => namespaces.map((ns) => ({ value: ns, label: ns })),
    [namespaces],
  );

  const workloadCount = useMemo(() => {
    if (!resources) return 0;
    const deps =
      resources.deployments.status === "loaded"
        ? resources.deployments.data.length
        : 0;
    const sts =
      resources.statefulsets.status === "loaded"
        ? resources.statefulsets.data.length
        : 0;
    const jobs =
      resources.jobs.status === "loaded" ? resources.jobs.data.length : 0;
    return deps + sts + jobs + resources.standalonePods.length;
  }, [resources]);

  const podsCount = resources?.allPods.length ?? 0;

  const activeForwardsCount = useMemo(
    () =>
      portForwards.filter(
        (pf) =>
          pf.status === "active" ||
          pf.status === "starting" ||
          pf.status === "reconnecting",
      ).length,
    [portForwards],
  );

  const streamKeyCounts = useMemo(() => {
    const counts = new Map<string, number>();
    for (const t of tabs) {
      if (t.streamKey) {
        counts.set(t.streamKey, (counts.get(t.streamKey) ?? 0) + 1);
      }
    }
    return counts;
  }, [tabs]);

  return (
    <aside className="flex h-full w-[224px] shrink-0 flex-col border-r border-[var(--border-subtle)] bg-[var(--bg-sidebar)] select-none">
      {/* 顶部 macOS 红绿灯安全拖拽区 */}
      <div
        data-tauri-drag-region
        className="flex h-10 shrink-0 items-center justify-between pl-[74px] pr-2.5"
      >
        <div className="flex items-center gap-1.5 text-[var(--text-primary)]">
          <BrandIcon className="h-4 w-4 text-[var(--text-accent)]" />
          <span className="text-[12.5px] font-semibold tracking-tight">
            PodEcho
          </span>
        </div>
        <button
          type="button"
          onClick={toggleSidebar}
          className="rounded-md p-1 text-[var(--text-muted)] transition hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
          title="收起侧栏 (⌘B)"
        >
          <PanelLeftClose className="h-3.5 w-3.5" />
        </button>
      </div>

      {/* 集群与命名空间切换 */}
      <div className="min-w-0 space-y-1.5 overflow-visible px-2.5 pb-2.5">
        <SelectMenu
          variant="compact"
          icon={<Server className="h-3.5 w-3.5" />}
          value={selectedContext}
          placeholder={loadingContexts ? "加载集群..." : "选择集群"}
          options={contextOptions}
          disabled={loadingContexts || contexts.length === 0}
          onChange={(val) => void selectContext(val)}
          className="w-full"
          title="切换 Kubernetes 上下文"
        />

        <div className="flex items-center gap-1">
          <SelectMenu
            variant="compact"
            icon={<Layers className="h-3.5 w-3.5" />}
            value={selectedNamespace}
            placeholder="命名空间"
            options={namespaceOptions}
            disabled={!selectedContext || namespaces.length === 0}
            onChange={(val) => void selectNamespace(val)}
            className="min-w-0 flex-1"
            title="切换命名空间"
          />

          <button
            type="button"
            onClick={() => setAddingNamespace((v) => !v)}
            className={`flex h-7 w-7 shrink-0 items-center justify-center rounded-lg border transition ${
              addingNamespace
                ? "border-[var(--text-accent)] bg-[var(--bg-selected)] text-[var(--text-accent)]"
                : "border-[var(--border-subtle)] bg-[var(--bg-surface)] text-[var(--text-secondary)] hover:border-[var(--border-strong)] hover:text-[var(--text-primary)]"
            }`}
            title="手动添加命名空间"
          >
            <Plus className="h-3.5 w-3.5" />
          </button>

          <button
            type="button"
            onClick={() => void refreshResources()}
            disabled={loadingResources || !selectedNamespace}
            className="flex h-7 w-7 shrink-0 items-center justify-center rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-surface)] text-[var(--text-secondary)] transition hover:border-[var(--border-strong)] hover:text-[var(--text-primary)] disabled:opacity-40"
            title="刷新当前命名空间资源"
          >
            <RefreshCw
              className={`h-3 w-3 ${loadingResources ? "animate-spin" : ""}`}
            />
          </button>
        </div>

        {addingNamespace && (
          <form onSubmit={handleAddNamespace} className="flex gap-1 pt-0.5">
            <input
              type="text"
              autoFocus
              value={manualNs}
              onChange={(e) => setManualNs(e.target.value)}
              placeholder="输入命名空间名称"
              className="min-w-0 flex-1 rounded-lg border border-[var(--border-strong)] bg-[var(--bg-surface)] px-2 py-1 text-xs outline-none focus:border-[var(--text-accent)]"
            />
            <button
              type="submit"
              className="rounded-lg bg-[var(--text-accent)] px-2 py-1 text-[11px] font-medium text-white"
            >
              进入
            </button>
          </form>
        )}

        {(namespacesRestricted || namespaceWarning) && (
          <p
            className="truncate px-1 text-[10px] text-[var(--status-warn)]"
            title={namespaceWarning ?? "无权列出全部命名空间"}
          >
            {namespaceWarning ?? "受限权限：仅显示已知命名空间"}
          </p>
        )}
      </div>

      {/* 主导航列表 */}
      <div className="scroller flex-1 overflow-y-auto px-2 pb-2">
        <nav className="space-y-0.5" aria-label="主导航">
          <NavRow
            active={activeNav === "workloads"}
            icon={<Layers className="h-3.5 w-3.5" />}
            label="工作负载"
            badge={resources ? String(workloadCount) : undefined}
            onClick={() => navigateTo("workloads", requestCurrentScrollTop())}
          />
          <NavRow
            active={activeNav === "pods"}
            icon={<Box className="h-3.5 w-3.5" />}
            label="Pods"
            badge={resources ? String(podsCount) : undefined}
            onClick={() => navigateTo("pods", requestCurrentScrollTop())}
          />
          <NavRow
            active={activeNav === "port_forwards"}
            icon={<ArrowRightLeft className="h-3.5 w-3.5" />}
            label="端口转发"
            badge={
              activeForwardsCount > 0 ? String(activeForwardsCount) : undefined
            }
            badgeAccent={activeForwardsCount > 0}
            onClick={() =>
              navigateTo("port_forwards", requestCurrentScrollTop())
            }
          />
        </nav>

        {/* 星标服务 */}
        {pinnedTargets.length > 0 && (
          <div className="mt-4">
            <div className="px-2 pb-1 text-[10px] font-semibold uppercase tracking-wider text-[var(--text-muted)]">
              星标
            </div>
            <div className="space-y-0.5">
              {pinnedTargets.map((pin) => (
                <div
                  key={`${pin.context}/${pin.namespace}/${pin.kind}/${pin.name}`}
                  className="group flex items-center gap-1 rounded-lg px-2 py-1.5 text-xs transition hover:bg-[var(--bg-hover)]"
                >
                  <button
                    type="button"
                    onClick={() => void openPinnedTarget(pin)}
                    className="flex min-w-0 flex-1 items-center gap-2 text-left"
                    title={`${pin.context} / ${pin.namespace} / ${pin.kind} ${pin.name}`}
                  >
                    <Star className="h-3 w-3 shrink-0 fill-amber-400 text-amber-500" />
                    <span className="truncate font-medium text-[var(--text-primary)]">
                      {pin.name}
                    </span>
                    {pin.namespace !== selectedNamespace && (
                      <span className="shrink-0 rounded bg-[var(--bg-surface)] px-1 py-0.2 text-[9px] text-[var(--text-muted)]">
                        {pin.namespace}
                      </span>
                    )}
                  </button>
                  <button
                    type="button"
                    onClick={() => void togglePinTarget(pin)}
                    className="rounded p-0.5 text-[var(--text-muted)] opacity-0 transition hover:text-[var(--text-primary)] group-hover:opacity-100"
                    title="取消星标"
                  >
                    <X className="h-3 w-3" />
                  </button>
                </div>
              ))}
            </div>
          </div>
        )}

        {/* Arc 风格已打开垂直会话 */}
        {tabs.length > 0 && (
          <div className="mt-4">
            <div className="flex items-center justify-between px-2 pb-1 text-[10px] font-semibold uppercase tracking-wider text-[var(--text-muted)]">
              <span>已打开</span>
              <span>{tabs.length}</span>
            </div>
            <div className="space-y-0.5">
              {tabs.map((tab) => {
                const isActive =
                  activeNav === "session" && tab.id === activeTabId;
                const isSharedStream = Boolean(
                  tab.streamKey && (streamKeyCounts.get(tab.streamKey) ?? 0) > 1,
                );
                const hasFilter =
                  Boolean(tab.searchQuery.trim()) ||
                  tab.levelFilter !== "all" ||
                  tab.fieldFilter !== null ||
                  tab.excludeTerms.length > 0;
                const isLiveStreaming =
                  tab.id === activeTabId && streamStatus === "streaming";

                return (
                  <div
                    key={tab.id}
                    className={`group flex items-center gap-1 rounded-lg px-2 py-1.5 text-xs transition ${
                      isActive
                        ? "bg-[var(--bg-selected)] font-medium text-[var(--text-accent)]"
                        : "text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
                    }`}
                  >
                    <button
                      type="button"
                      onClick={() =>
                        void switchTab(tab.id, requestCurrentScrollTop())
                      }
                      className="flex min-w-0 flex-1 items-center gap-2 text-left"
                      title={`${tab.context || "-"} / ${tab.namespace || "-"} / ${tab.title}`}
                    >
                      <span
                        className={`h-1.5 w-1.5 shrink-0 rounded-full ${
                          isLiveStreaming
                            ? "bg-[var(--status-ok)]"
                            : isActive
                              ? "bg-[var(--text-accent)]"
                              : "bg-[var(--text-muted)] opacity-50"
                        }`}
                      />
                      <span className="truncate">{tab.title}</span>
                      {isSharedStream && (
                        <span className="shrink-0 rounded bg-[var(--bg-surface)] px-1 text-[9px] text-[var(--text-muted)]">
                          共用
                        </span>
                      )}
                      {hasFilter && (
                        <span
                          className="h-1.5 w-1.5 shrink-0 rounded-full bg-[var(--status-warn)]"
                          title="此会话包含筛选条件"
                        />
                      )}
                    </button>

                    <div className="flex shrink-0 items-center opacity-0 transition group-hover:opacity-100">
                      <button
                        type="button"
                        onClick={(e) => {
                          e.stopPropagation();
                          void duplicateTab(tab.id, requestCurrentScrollTop());
                        }}
                        className="rounded p-0.5 text-[var(--text-muted)] hover:bg-[var(--bg-surface)] hover:text-[var(--text-primary)]"
                        title="复制会话以对比不同筛选（共用日志流）"
                      >
                        <CopyPlus className="h-3 w-3" />
                      </button>
                      <button
                        type="button"
                        onClick={(e) => {
                          e.stopPropagation();
                          void closeTab(tab.id);
                        }}
                        className="rounded p-0.5 text-[var(--text-muted)] hover:bg-[var(--bg-surface)] hover:text-[var(--status-danger)]"
                        title="关闭会话"
                      >
                        <X className="h-3 w-3" />
                      </button>
                    </div>
                  </div>
                );
              })}
            </div>
          </div>
        )}
      </div>

      {/* 底部快速查找入口 */}
      <div className="shrink-0 border-t border-[var(--border-subtle)] p-2">
        <button
          type="button"
          onClick={() => setCommandPaletteOpen(true)}
          className="flex w-full items-center justify-between rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-2.5 py-1.5 text-xs text-[var(--text-secondary)] transition hover:border-[var(--border-strong)] hover:text-[var(--text-primary)]"
        >
          <span className="flex items-center gap-1.5">
            <Search className="h-3.5 w-3.5 text-[var(--text-muted)]" />
            <span>快速查找...</span>
          </span>
          <span className="kbd-chip">⌘K</span>
        </button>
      </div>
    </aside>
  );
}

function NavRow({
  active,
  icon,
  label,
  badge,
  badgeAccent = false,
  onClick,
}: {
  active: boolean;
  icon: React.ReactNode;
  label: string;
  badge?: string;
  badgeAccent?: boolean;
  onClick: () => void;
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      className={`flex w-full items-center justify-between rounded-lg px-2.5 py-1.5 text-[12.5px] transition ${
        active
          ? "bg-[var(--bg-selected)] font-medium text-[var(--text-accent)]"
          : "text-[var(--text-primary)] hover:bg-[var(--bg-hover)]"
      }`}
    >
      <span className="flex items-center gap-2">
        <span className={active ? "text-[var(--text-accent)]" : "text-[var(--text-secondary)]"}>
          {icon}
        </span>
        <span>{label}</span>
      </span>
      {badge !== undefined && (
        <span
          className={`font-mono-log rounded-full px-1.5 py-0.2 text-[10px] ${
            badgeAccent
              ? "bg-[var(--status-ok)]/15 font-semibold text-[var(--status-ok)]"
              : "text-[var(--text-muted)]"
          }`}
        >
          {badge}
        </span>
      )}
    </button>
  );
}
