import { useEffect, useRef, useState } from "react";
import {
  ArrowLeft,
  ArrowRightLeft,
  CopyPlus,
  MoreHorizontal,
  PanelLeftOpen,
  RefreshCw,
  RotateCw,
  Star,
} from "lucide-react";
import { useAppStore } from "../../stores/appStore";
import type { WorkbenchTab } from "../../types/k8s";
import { RolloutConfirmDialog } from "../Inspector/RolloutConfirmDialog";
import { RolloutStatusBanner } from "../Inspector/RolloutStatusBanner";
import { RuntimeConfigTab } from "../Inspector/RuntimeConfigTab";
import { WorkloadsView } from "../Overview/WorkloadsView";
import { ContextWindowDialog } from "../LogViewer/ContextWindowDialog";
import { LogStreamView } from "./LogStreamView";
import { WorkbenchEventsTab } from "./WorkbenchEventsTab";
import { WorkbenchOverviewTab } from "./WorkbenchOverviewTab";

function readScrollTop(): number {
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

export function ServiceWorkbench() {
  const {
    selectedContext,
    selectedNamespace,
    selectedTarget,
    workbenchTab,
    sidebarCollapsed,
    activeTabId,
    pinnedTargets,
    restartPermission,
    checkingRestartPermission,
    toggleSidebar,
    goBackToOverview,
    setWorkbenchTab,
    togglePinTarget,
    openPortForwardForTarget,
    duplicateTab,
    refreshResources,
    setRolloutConfirmOpen,
  } = useAppStore();

  const [moreOpen, setMoreOpen] = useState(false);
  const moreRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!moreOpen) return;
    const onPointerDown = (e: PointerEvent) => {
      if (moreRef.current && !moreRef.current.contains(e.target as Node)) {
        setMoreOpen(false);
      }
    };
    window.addEventListener("pointerdown", onPointerDown);
    return () => window.removeEventListener("pointerdown", onPointerDown);
  }, [moreOpen]);

  if (!selectedTarget) {
    return <WorkloadsView />;
  }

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

  const firstPort =
    selectedTarget.pods[0]?.containers.flatMap((c) => c.ports)[0]
      ?.containerPort ?? null;

  return (
    <div className="relative flex min-w-0 flex-1 flex-col bg-[var(--bg-window)]">
      {/* 单层极简工作台顶栏 */}
      <header
        data-tauri-drag-region
        className={`flex h-12 shrink-0 items-center justify-between gap-3 border-b border-[var(--border-subtle)] bg-[var(--bg-surface)] pr-4 ${
          sidebarCollapsed ? "pl-[76px]" : "pl-3"
        }`}
      >
        {/* 左侧：返回 + 服务身份 + 星标 */}
        <div className="flex min-w-0 flex-1 items-center gap-1.5">
          {sidebarCollapsed && (
            <button
              type="button"
              onClick={toggleSidebar}
              className="rounded-md p-1 text-[var(--text-muted)] transition hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
              title="展开侧栏 (⌘B)"
            >
              <PanelLeftOpen className="h-4 w-4" />
            </button>
          )}

          <button
            type="button"
            onClick={() => goBackToOverview(readScrollTop())}
            className="flex shrink-0 items-center gap-1 rounded-lg px-2 py-1 text-xs text-[var(--text-secondary)] transition hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
            title="返回概览列表 (⌘[)"
          >
            <ArrowLeft className="h-3.5 w-3.5" />
            <span>返回</span>
          </button>

          <span className="h-3.5 w-px shrink-0 bg-[var(--border-subtle)]" />

          <span
            className={`ml-1 h-2 w-2 shrink-0 rounded-full ${
              hasHealthWarning
                ? "bg-[var(--status-warn)]"
                : "bg-[var(--status-ok)]"
            }`}
          />
          <h1 className="truncate text-[13.5px] font-semibold tracking-tight text-[var(--text-primary)]">
            {selectedTarget.name}
          </h1>
          <span className="shrink-0 rounded-md bg-[var(--bg-window)] px-1.5 py-0.5 text-[10px] font-medium text-[var(--text-secondary)]">
            {selectedTarget.kind}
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
            title={isPinned ? "取消星标置顶" : "星标置顶"}
          >
            <Star className={`h-3.5 w-3.5 ${isPinned ? "fill-current" : ""}`} />
          </button>
        </div>

        {/* 中央：清晰的分段菜单 */}
        <div className="flex h-8 shrink-0 items-center rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-window)] p-0.5 text-xs">
          {(
            [
              { id: "overview", label: "概览" },
              { id: "logs", label: "日志" },
              { id: "events", label: "事件", warn: hasHealthWarning },
              { id: "config", label: "配置与镜像" },
            ] as Array<{ id: WorkbenchTab; label: string; warn?: boolean }>
          ).map((item) => {
            const active = workbenchTab === item.id;
            return (
              <button
                key={item.id}
                type="button"
                onClick={() => setWorkbenchTab(item.id)}
                className={`flex items-center gap-1.5 rounded-lg px-3 py-1 transition ${
                  active
                    ? "bg-[var(--bg-surface)] font-medium text-[var(--text-primary)] shadow-2xs"
                    : "text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
                }`}
              >
                <span>{item.label}</span>
                {item.warn && (
                  <span
                    className="h-1.5 w-1.5 rounded-full bg-[var(--status-warn)]"
                    title={`${readyCount}/${desiredCount} 就绪 · ${totalRestarts} 次重启`}
                  />
                )}
              </button>
            );
          })}
        </div>

        {/* 右侧：快捷端口转发 + 更多操作 */}
        <div className="flex flex-1 items-center justify-end gap-1.5">
          <button
            type="button"
            onClick={() =>
              openPortForwardForTarget(
                {
                  targetKind:
                    selectedTarget.kind === "Deployment" ? "deployment" : "pod",
                  targetName:
                    selectedTarget.kind === "Deployment"
                      ? selectedTarget.name
                      : (selectedTarget.pods[0]?.name ?? selectedTarget.name),
                  remotePort: firstPort,
                },
                readScrollTop(),
              )
            }
            className="flex h-7 items-center gap-1 rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-window)] px-2.5 text-xs text-[var(--text-secondary)] transition hover:border-[var(--border-strong)] hover:text-[var(--text-primary)]"
            title="新建或查看端口转发"
          >
            <ArrowRightLeft className="h-3 w-3" />
            <span>转发</span>
          </button>

          <div ref={moreRef} className="relative">
            <button
              type="button"
              onClick={() => setMoreOpen((v) => !v)}
              className="flex h-7 w-7 items-center justify-center rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-window)] text-[var(--text-secondary)] transition hover:border-[var(--border-strong)] hover:text-[var(--text-primary)]"
              title="更多操作"
            >
              <MoreHorizontal className="h-3.5 w-3.5" />
            </button>

            {moreOpen && (
              <div className="glass-panel absolute right-0 top-full z-40 mt-1.5 w-64 rounded-xl border border-[var(--border-strong)] p-1.5">
                {activeTabId && (
                  <button
                    type="button"
                    onClick={() => {
                      setMoreOpen(false);
                      void duplicateTab(activeTabId, readScrollTop());
                    }}
                    className="flex w-full items-center gap-2 rounded-lg px-2.5 py-1.5 text-left text-xs text-[var(--text-primary)] transition hover:bg-[var(--bg-hover)]"
                  >
                    <CopyPlus className="h-3.5 w-3.5 text-[var(--text-secondary)]" />
                    <span>复制当前会话（共用日志流）</span>
                  </button>
                )}

                <button
                  type="button"
                  onClick={() => {
                    setMoreOpen(false);
                    void refreshResources();
                  }}
                  className="flex w-full items-center gap-2 rounded-lg px-2.5 py-1.5 text-left text-xs text-[var(--text-primary)] transition hover:bg-[var(--bg-hover)]"
                >
                  <RefreshCw className="h-3.5 w-3.5 text-[var(--text-secondary)]" />
                  <span>刷新命名空间资源</span>
                </button>

                {selectedTarget.kind === "Deployment" && (
                  <>
                    <div className="my-1 border-t border-[var(--border-subtle)]" />
                    <button
                      type="button"
                      disabled={
                        checkingRestartPermission || !restartPermission?.allowed
                      }
                      onClick={() => {
                        setMoreOpen(false);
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

      <RolloutStatusBanner />
      <RolloutConfirmDialog />
      <ContextWindowDialog />

      {/* 四选一主画布 */}
      {workbenchTab === "overview" ? (
        <WorkbenchOverviewTab />
      ) : workbenchTab === "logs" ? (
        <LogStreamView />
      ) : workbenchTab === "events" ? (
        <WorkbenchEventsTab />
      ) : (
        <div className="scroller flex-1 overflow-y-auto px-6 py-5">
          <div className="mx-auto max-w-5xl">
            <RuntimeConfigTab />
          </div>
        </div>
      )}
    </div>
  );
}
