import { useEffect, useMemo, useRef, useState } from "react";
import {
  ArrowLeft,
  ArrowRightLeft,
  ChevronRight,
  CopyPlus,
  MoreHorizontal,
  PanelLeftOpen,
  RefreshCw,
  RotateCcw,
  RotateCw,
  Star,
} from "lucide-react";
import { useI18n } from "../../i18n";
import { useAppStore } from "../../stores/appStore";
import type { WorkloadItem } from "../../types/k8s";
import { RolloutStatusBanner } from "../Inspector/RolloutStatusBanner";
import { RuntimeConfigTab } from "../Inspector/RuntimeConfigTab";
import { ContextWindowDialog } from "../LogViewer/ContextWindowDialog";
import { ServicesView } from "../Overview/ServicesView";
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
  const { t } = useI18n();
  const {
    selectedContext,
    selectedNamespace,
    selectedTarget,
    resources,
    workbenchTab,
    sidebarCollapsed,
    activeTabId,
    pinnedTargets,
    restartPermission,
    checkingRestartPermission,
    toggleSidebar,
    goBackInWorkbench,
    openTargetLogs,
    togglePinTarget,
    openPortForwardForTarget,
    duplicateTab,
    refreshResources,
    requestDeploymentRolloutRestart,
    requestPodDirectRestart,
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

  const ownerWorkload = useMemo<WorkloadItem | null>(() => {
    if (
      !selectedTarget ||
      selectedTarget.kind !== "Pod" ||
      selectedTarget.pods.length !== 1 ||
      !resources
    ) {
      return null;
    }
    const pod = selectedTarget.pods[0];
    if (!pod.ownerKind || !pod.ownerName) return null;
    if (
      pod.ownerKind === "Deployment" &&
      resources.deployments.status === "loaded"
    ) {
      return (
        resources.deployments.data.find((d) => d.name === pod.ownerName) ?? null
      );
    }
    if (
      pod.ownerKind === "StatefulSet" &&
      resources.statefulsets.status === "loaded"
    ) {
      return (
        resources.statefulsets.data.find((s) => s.name === pod.ownerName) ?? null
      );
    }
    if (pod.ownerKind === "Job" && resources.jobs.status === "loaded") {
      return resources.jobs.data.find((j) => j.name === pod.ownerName) ?? null;
    }
    return null;
  }, [selectedTarget, resources]);

  if (!selectedTarget) {
    return <ServicesView />;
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
    <div className="relative flex h-full min-h-0 min-w-0 flex-1 flex-col overflow-hidden bg-[var(--bg-window)]">
      {/* 单层极简顶栏（无冗余页签切换） */}
      <header
        data-tauri-drag-region
        className={`flex h-12 shrink-0 items-center justify-between gap-3 border-b border-[var(--border-subtle)] bg-[var(--bg-surface)] pr-4 ${
          sidebarCollapsed ? "pl-[76px]" : "pl-3"
        }`}
      >
        <div className="flex min-w-0 flex-1 items-center gap-1.5">
          {sidebarCollapsed && (
            <button
              type="button"
              onClick={toggleSidebar}
              className="rounded-md p-1 text-[var(--text-muted)] transition hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
              title={t("sidebar.expand")}
            >
              <PanelLeftOpen className="h-4 w-4" />
            </button>
          )}

          <button
            type="button"
            onClick={() => goBackInWorkbench(readScrollTop())}
            className="flex shrink-0 items-center gap-1 rounded-lg px-2 py-1 text-xs text-[var(--text-secondary)] transition hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
            title={
              workbenchTab === "overview"
                ? t("wb.backToServicesTooltip")
                : t("wb.backToDetailsTooltip")
            }
          >
            <ArrowLeft className="h-3.5 w-3.5" />
            <span>{workbenchTab === "overview" ? t("wb.back") : t("wb.details")}</span>
          </button>

          <span className="h-3.5 w-px shrink-0 bg-[var(--border-subtle)]" />

          {ownerWorkload && (
            <>
              <button
                type="button"
                onClick={() =>
                  void openTargetLogs({
                    uid: ownerWorkload.uid,
                    kind: ownerWorkload.kind,
                    name: ownerWorkload.name,
                    pods: ownerWorkload.pods,
                    relatedUids: ownerWorkload.relatedUids,
                    desiredReplicas: ownerWorkload.desiredReplicas,
                    readyReplicas: ownerWorkload.readyReplicas,
                    initialTab: "overview",
                  })
                }
                className="ml-1 shrink-0 truncate rounded-md px-1.5 py-0.5 text-xs text-[var(--text-secondary)] transition hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
                title={`跳到所属 ${ownerWorkload.kind}: ${ownerWorkload.name}`}
              >
                {ownerWorkload.name}
              </button>
              <ChevronRight className="h-3 w-3 shrink-0 text-[var(--text-muted)]" />
            </>
          )}

          <span
            className={`ml-1 h-2 w-2 shrink-0 rounded-full ${
              hasHealthWarning
                ? "bg-[var(--status-warn)]"
                : "bg-[var(--status-ok)]"
            }`}
          />
          <h1
            className="truncate text-[13.5px] font-semibold tracking-tight text-[var(--text-primary)]"
            title={selectedTarget.name}
          >
            {selectedTarget.name}
          </h1>
          <span className="shrink-0 rounded-md bg-[var(--bg-window)] px-1.5 py-0.5 text-[10px] font-medium text-[var(--text-secondary)]">
            {selectedTarget.kind}
          </span>
          {workbenchTab !== "overview" && (
            <span className="shrink-0 rounded-md bg-[var(--bg-selected)] px-1.5 py-0.5 text-[10px] font-medium text-[var(--text-accent)]">
              {t(`wb.subview.${workbenchTab}`)}
            </span>
          )}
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

        {/* 右侧：快捷端口转发 + 更多操作 */}
        <div className="flex shrink-0 items-center gap-1.5">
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
          >
            <ArrowRightLeft className="h-3 w-3" />
            <span>{t("wb.forward")}</span>
          </button>

          <div ref={moreRef} className="relative">
            <button
              type="button"
              onClick={() => setMoreOpen((v) => !v)}
              className="flex h-7 w-7 items-center justify-center rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-window)] text-[var(--text-secondary)] transition hover:border-[var(--border-strong)] hover:text-[var(--text-primary)]"
              title={t("wb.more")}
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
                    <span>{t("wb.duplicateSession")}</span>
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
                  <span>{t("wb.refreshNamespace")}</span>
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
                        requestDeploymentRolloutRestart({
                          name: selectedTarget.name,
                          uid: selectedTarget.uid,
                          pods: selectedTarget.pods,
                          relatedUids: selectedTarget.relatedUids,
                          desiredReplicas: selectedTarget.desiredReplicas,
                          readyReplicas: selectedTarget.readyReplicas,
                        });
                      }}
                      className="flex w-full items-center gap-2 rounded-lg px-2.5 py-1.5 text-left text-xs text-[var(--status-danger)] transition hover:bg-[var(--bg-hover)] disabled:cursor-not-allowed disabled:text-[var(--text-muted)] disabled:hover:bg-transparent"
                    >
                      <RotateCw className="h-3.5 w-3.5 shrink-0" />
                      <span>
                        {checkingRestartPermission
                          ? t("wb.checkingRestartPerm")
                          : t("wb.rollingRestart")}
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

                {selectedTarget.pods.length > 0 && (
                  <>
                    {selectedTarget.kind !== "Deployment" && (
                      <div className="my-1 border-t border-[var(--border-subtle)]" />
                    )}
                    <button
                      type="button"
                      onClick={() => {
                        setMoreOpen(false);
                        requestPodDirectRestart(selectedTarget.pods);
                      }}
                      className="flex w-full items-center gap-2 rounded-lg px-2.5 py-1.5 text-left text-xs text-[var(--status-danger)] transition hover:bg-[var(--bg-hover)]"
                    >
                      <RotateCcw className="h-3.5 w-3.5 shrink-0" />
                      <span>{t("ctxMenu.directRestartPod")}</span>
                    </button>
                  </>
                )}
              </div>
            )}
          </div>
        </div>
      </header>

      <RolloutStatusBanner />
      <ContextWindowDialog />

      {/* 详情与子视图画布 */}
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
