import { useMemo, useState } from "react";
import { ArrowLeft, ChevronRight, FileArchive, PanelLeftOpen, RefreshCw, Star } from "lucide-react";
import { useI18n } from "../../i18n";
import { isMacOS } from "../../utils/platform";
import { useAppStore } from "../../stores/appStore";
import type { WorkloadItem } from "../../types/k8s";
import { RolloutStatusBanner } from "../Inspector/RolloutStatusBanner";
import { RuntimeConfigTab } from "../Inspector/RuntimeConfigTab";
import { ContextWindowDialog } from "../LogViewer/ContextWindowDialog";
import { ServicesView } from "../Overview/ServicesView";
import { ContainerTerminalTab } from "./ContainerTerminalTab";
import { DiagnosticExportDialog } from "./DiagnosticExportDialog";
import { LogStreamView } from "./LogStreamView";
import { WorkbenchEventsTab } from "./WorkbenchEventsTab";
import { WorkbenchInspectTab } from "./WorkbenchInspectTab";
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
    preferences,
    workbenchTab,
    sidebarCollapsed,
    pinnedTargets,
    loadingResources,
    loadingEvents,
    toggleSidebar,
    goBackInWorkbench,
    openTargetLogs,
    togglePinTarget,
    refreshResources,
    loadTargetEvents,
  } = useAppStore();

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

  const activeProfile = useMemo(
    () =>
      preferences?.kubeconfigs.find(
        (k) => k.id === preferences?.activeKubeconfigId,
      ) ?? null,
    [preferences],
  );
  const [diagOpen, setDiagOpen] = useState(false);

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
  const isRefreshing =
    loadingResources || (workbenchTab !== "logs" && loadingEvents);

  return (
    <div className="relative flex h-full min-h-0 min-w-0 flex-1 flex-col overflow-hidden bg-[var(--bg-window)]">
      {/* 单层极简顶栏 */}
      <header
        data-tauri-drag-region
        className={`flex h-12 shrink-0 items-center justify-between gap-3 border-b border-[var(--border-subtle)] bg-[var(--bg-surface)] pr-4 ${
          sidebarCollapsed && isMacOS() ? "pl-[76px]" : "pl-3"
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
            <span>
              {workbenchTab === "overview" ? t("wb.back") : t("wb.details")}
            </span>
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
                title={t("wb.jumpOwnerTooltip", {
                  kind: ownerWorkload.kind,
                  name: ownerWorkload.name,
                })}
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
          {activeProfile?.isProduction && (
            <span className="shrink-0 rounded bg-[var(--bg-log-error)] px-1.5 py-0.5 text-[10px] font-semibold text-[var(--status-danger)]">
              {t("safety.badgeProd")}
            </span>
          )}
          {activeProfile?.readOnly && (
            <span className="shrink-0 rounded bg-amber-500/15 px-1.5 py-0.5 text-[10px] font-semibold text-[var(--status-warn)]">
              {t("safety.badgeReadOnly")}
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
            title={isPinned ? t("sidebar.unpin") : t("services.pin")}
          >
            <Star className={`h-3.5 w-3.5 ${isPinned ? "fill-current" : ""}`} />
          </button>
        </div>

        <div className="flex shrink-0 items-center gap-2">
          <button
            type="button"
            onClick={() => setDiagOpen(true)}
            className="flex h-7 shrink-0 items-center gap-1 rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-window)] px-2.5 text-xs text-[var(--text-secondary)] transition hover:border-[var(--border-strong)] hover:text-[var(--text-primary)]"
          >
            <FileArchive className="h-3 w-3" />
            <span>{t("diag.button")}</span>
          </button>

          <button
            type="button"
            onClick={() => {
              void refreshResources().then(() => {
                if (useAppStore.getState().workbenchTab !== "logs") {
                  void loadTargetEvents();
                }
              });
            }}
            disabled={isRefreshing}
            className="flex h-7 shrink-0 items-center gap-1 rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-window)] px-2.5 text-xs text-[var(--text-secondary)] transition hover:border-[var(--border-strong)] hover:text-[var(--text-primary)] disabled:opacity-40"
            title={t("services.refreshTooltip")}
          >
            <RefreshCw
              className={`h-3 w-3 ${isRefreshing ? "animate-spin" : ""}`}
            />
            <span>{t("common.refresh")}</span>
          </button>
        </div>
      </header>

      <RolloutStatusBanner />
      <ContextWindowDialog />
      <DiagnosticExportDialog
        open={diagOpen}
        onClose={() => setDiagOpen(false)}
        context={selectedContext}
        namespace={selectedNamespace}
        targetKind={selectedTarget.kind}
        targetName={selectedTarget.name}
        podNames={selectedTarget.pods.map((p) => p.name)}
      />

      {/* 详情与子视图画布 */}
      {workbenchTab === "overview" ? (
        <WorkbenchOverviewTab />
      ) : workbenchTab === "logs" ? (
        <LogStreamView />
      ) : workbenchTab === "events" ? (
        <WorkbenchEventsTab />
      ) : workbenchTab === "inspect" ? (
        <WorkbenchInspectTab />
      ) : workbenchTab === "terminal" ? (
        <ContainerTerminalTab />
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
