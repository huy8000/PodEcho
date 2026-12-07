import { useMemo, useState } from "react";
import {
  AlertTriangle,
  ArrowRightLeft,
  Copy,
  FileText,
  History,
  PanelLeftOpen,
  RefreshCw,
  RotateCcw,
  RotateCw,
  ScrollText,
  Search,
  ShieldAlert,
  Star,
  WifiOff,
  X,
} from "lucide-react";
import { useI18n } from "../../i18n";
import { useAppStore } from "../../stores/appStore";
import {
  formatKubectlError,
  type PodItem,
  type WorkloadItem,
  type WorkloadKind,
} from "../../types/k8s";
import { ContextMenu, type ContextMenuItem } from "../ui/ContextMenu";

interface UnifiedWorkloadRow {
  uid: string;
  kind: WorkloadKind;
  name: string;
  desiredReplicas: number;
  readyReplicas: number;
  pods: PodItem[];
  relatedUids: string[];
  totalRestarts: number;
  shortImage: string;
  fullImage: string;
  abnormalReason: string | null;
  isUnhealthy: boolean;
  firstPort: number | null;
}

const KIND_SHORT: Record<WorkloadKind, string> = {
  Deployment: "Deploy",
  StatefulSet: "Sts",
  Job: "Job",
  Pod: "Pod",
};

function formatShortImage(image: string | undefined): string {
  if (!image) return "-";
  const slashIdx = image.lastIndexOf("/");
  return slashIdx !== -1 ? image.slice(slashIdx + 1) : image;
}

function shortDigest(imageId: string | null | undefined): string | null {
  if (!imageId) return null;
  const idx = imageId.indexOf("sha256:");
  if (idx !== -1) return imageId.slice(idx, idx + 15);
  return imageId.slice(0, 14);
}

function getAbnormalReason(pods: PodItem[]): string | null {
  for (const pod of pods) {
    for (const c of pod.containers) {
      if (c.stateReason) return c.stateReason;
      if (!c.ready && c.state !== "Running" && c.state !== "Terminated") {
        return c.state;
      }
    }
    if (pod.phase !== "Running" && pod.phase !== "Succeeded") {
      return pod.phase;
    }
  }
  return null;
}

function getFirstPort(pods: PodItem[]): number | null {
  for (const p of pods) {
    for (const c of p.containers) {
      if (c.ports.length > 0) {
        return c.ports[0].containerPort;
      }
    }
  }
  return null;
}

function toUnifiedRow(w: WorkloadItem): UnifiedWorkloadRow {
  const totalRestarts = w.pods.reduce((sum, p) => sum + p.restartCount, 0);
  const fullImage = w.pods[0]?.containers[0]?.image ?? "";
  const abnormalReason = getAbnormalReason(w.pods);
  const isUnhealthy =
    w.readyReplicas < w.desiredReplicas ||
    totalRestarts > 0 ||
    abnormalReason !== null;

  return {
    uid: w.uid,
    kind: w.kind,
    name: w.name,
    desiredReplicas: w.desiredReplicas,
    readyReplicas: w.readyReplicas,
    pods: w.pods,
    relatedUids: w.relatedUids,
    totalRestarts,
    shortImage: formatShortImage(fullImage),
    fullImage,
    abnormalReason,
    isUnhealthy,
    firstPort: getFirstPort(w.pods),
  };
}

export function ServicesView() {
  const { t } = useI18n();
  const {
    selectedContext,
    selectedNamespace,
    resources,
    loadingResources,
    connectionError,
    sidebarCollapsed,
    servicesViewMode,
    pinnedTargets,
    copyToast,
    toggleSidebar,
    setServicesViewMode,
    refreshResources,
    openTargetLogs,
    openPortForwardForTarget,
    togglePinTarget,
    copyTextToClipboard,
    requestDeploymentRolloutRestart,
    requestPodDirectRestart,
  } = useAppStore();

  const [query, setQuery] = useState("");
  const [onlyAbnormal, setOnlyAbnormal] = useState(false);
  const [menuState, setMenuState] = useState<{
    x: number;
    y: number;
    items: ContextMenuItem[];
  } | null>(null);

  const workloadRows = useMemo<UnifiedWorkloadRow[]>(() => {
    if (!resources) return [];
    const list: UnifiedWorkloadRow[] = [];

    if (resources.deployments.status === "loaded") {
      for (const d of resources.deployments.data) list.push(toUnifiedRow(d));
    }
    if (resources.statefulsets.status === "loaded") {
      for (const s of resources.statefulsets.data) list.push(toUnifiedRow(s));
    }
    if (resources.jobs.status === "loaded") {
      for (const j of resources.jobs.data) list.push(toUnifiedRow(j));
    }

    const fallbackPods =
      resources.replicasetsForbidden ||
      (resources.deployments.status !== "loaded" &&
        resources.statefulsets.status !== "loaded")
        ? resources.allPods
        : resources.standalonePods;

    for (const p of fallbackPods) {
      const fullImage = p.containers[0]?.image ?? "";
      const abnormalReason = getAbnormalReason([p]);
      const isUnhealthy =
        p.readyContainers < p.totalContainers ||
        p.restartCount > 0 ||
        abnormalReason !== null;
      list.push({
        uid: p.uid,
        kind: "Pod",
        name: p.name,
        desiredReplicas: p.totalContainers,
        readyReplicas: p.readyContainers,
        pods: [p],
        relatedUids: [p.uid],
        totalRestarts: p.restartCount,
        shortImage: formatShortImage(fullImage),
        fullImage,
        abnormalReason,
        isUnhealthy,
        firstPort: getFirstPort([p]),
      });
    }

    list.sort((a, b) => {
      if (a.isUnhealthy !== b.isUnhealthy) return a.isUnhealthy ? -1 : 1;
      const order: Record<WorkloadKind, number> = {
        Deployment: 0,
        StatefulSet: 1,
        Job: 2,
        Pod: 3,
      };
      if (order[a.kind] !== order[b.kind]) return order[a.kind] - order[b.kind];
      return a.name.localeCompare(b.name);
    });

    return list;
  }, [resources]);

  const pods = resources?.allPods ?? [];

  const filteredWorkloads = useMemo(() => {
    const q = query.trim().toLowerCase();
    return workloadRows.filter((r) => {
      if (onlyAbnormal && !r.isUnhealthy) return false;
      if (!q) return true;
      return (
        r.name.toLowerCase().includes(q) ||
        r.fullImage.toLowerCase().includes(q) ||
        r.kind.toLowerCase().includes(q)
      );
    });
  }, [workloadRows, query, onlyAbnormal]);

  const filteredPods = useMemo(() => {
    const q = query.trim().toLowerCase();
    const list = pods.filter((p) => {
      const abnormal =
        p.readyContainers < p.totalContainers ||
        p.restartCount > 0 ||
        getAbnormalReason([p]) !== null;
      if (onlyAbnormal && !abnormal) return false;
      if (!q) return true;
      return (
        p.name.toLowerCase().includes(q) ||
        (p.ownerName?.toLowerCase().includes(q) ?? false) ||
        p.containers.some((c) => c.image.toLowerCase().includes(q))
      );
    });

    return [...list].sort((a, b) => {
      const aBad =
        a.readyContainers < a.totalContainers ||
        a.restartCount > 0 ||
        getAbnormalReason([a]) !== null;
      const bBad =
        b.readyContainers < b.totalContainers ||
        b.restartCount > 0 ||
        getAbnormalReason([b]) !== null;
      if (aBad !== bBad) return aBad ? -1 : 1;
      return a.name.localeCompare(b.name);
    });
  }, [pods, query, onlyAbnormal]);

  const totalCount =
    servicesViewMode === "workloads" ? workloadRows.length : pods.length;
  const abnormalCount =
    servicesViewMode === "workloads"
      ? workloadRows.filter((r) => r.isUnhealthy).length
      : pods.filter(
          (p) =>
            p.readyContainers < p.totalContainers ||
            p.restartCount > 0 ||
            getAbnormalReason([p]) !== null,
        ).length;

  return (
    <div className="flex h-full min-h-0 min-w-0 flex-1 flex-col overflow-hidden bg-[var(--bg-window)]">
      {/* 顶部栏 */}
      <header
        data-tauri-drag-region
        className={`flex h-12 shrink-0 items-center justify-between gap-3 border-b border-[var(--border-subtle)] bg-[var(--bg-surface)] pr-4 ${
          sidebarCollapsed ? "pl-[76px]" : "pl-5"
        }`}
      >
        <div className="flex min-w-0 items-center gap-2.5">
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
          <h1 className="text-[14px] font-semibold tracking-tight text-[var(--text-primary)]">
            {t("services.title")}
          </h1>
          {selectedContext && (
            <span
              className="hidden truncate rounded-full bg-[var(--bg-window)] px-2.5 py-0.5 text-[11px] text-[var(--text-secondary)] lg:inline-block"
              title={`${selectedContext} / ${selectedNamespace || "-"}`}
            >
              {selectedContext} / {selectedNamespace || "-"}
            </span>
          )}

          {/* 按服务 / 全部 Pod 视角切换 */}
          <div className="flex h-7 items-center rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-window)] p-0.5 text-[11px]">
            <button
              type="button"
              onClick={() => setServicesViewMode("workloads")}
              className={`rounded-md px-2.5 py-0.5 transition ${
                servicesViewMode === "workloads"
                  ? "bg-[var(--bg-surface)] font-medium text-[var(--text-primary)] shadow-2xs"
                  : "text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
              }`}
            >
              {t("services.byService")}
            </button>
            <button
              type="button"
              onClick={() => setServicesViewMode("pods")}
              className={`rounded-md px-2.5 py-0.5 transition ${
                servicesViewMode === "pods"
                  ? "bg-[var(--bg-surface)] font-medium text-[var(--text-primary)] shadow-2xs"
                  : "text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
              }`}
            >
              {t("services.allPods", { count: pods.length })}
            </button>
          </div>
        </div>

        <div className="flex shrink-0 items-center gap-2">
          {copyToast && (
            <span className="rounded-full bg-[var(--bg-selected)] px-2.5 py-0.5 text-[11px] font-medium text-[var(--status-ok)]">
              {copyToast}
            </span>
          )}
          <div className="flex h-7 w-52 items-center rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-window)] px-2.5 focus-within:border-[var(--text-accent)]">
            <Search className="h-3.5 w-3.5 shrink-0 text-[var(--text-muted)]" />
            <input
              type="text"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder={
                servicesViewMode === "workloads"
                  ? t("services.searchService")
                  : t("services.searchPod")
              }
              className="min-w-0 flex-1 bg-transparent px-1.5 text-xs text-[var(--text-primary)] outline-none placeholder:text-[var(--text-muted)]"
            />
            {query && (
              <button
                type="button"
                onClick={() => setQuery("")}
                className="text-[var(--text-muted)] hover:text-[var(--text-primary)]"
              >
                <X className="h-3 w-3" />
              </button>
            )}
          </div>

          <div className="flex h-7 items-center rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-window)] p-0.5 text-[11px]">
            <button
              type="button"
              onClick={() => setOnlyAbnormal(false)}
              className={`rounded-md px-2.5 py-0.5 transition ${
                !onlyAbnormal
                  ? "bg-[var(--bg-surface)] font-medium text-[var(--text-primary)] shadow-2xs"
                  : "text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
              }`}
            >
              {t("services.all", { count: totalCount })}
            </button>
            <button
              type="button"
              onClick={() => setOnlyAbnormal(true)}
              className={`rounded-md px-2.5 py-0.5 transition ${
                onlyAbnormal
                  ? "bg-[var(--bg-surface)] font-medium text-[var(--status-warn)] shadow-2xs"
                  : "text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
              }`}
            >
              {t("services.abnormal", { count: abnormalCount })}
            </button>
          </div>

          <button
            type="button"
            onClick={() => void refreshResources()}
            disabled={loadingResources}
            className="flex h-7 items-center gap-1 rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-window)] px-2.5 text-xs text-[var(--text-secondary)] transition hover:border-[var(--border-strong)] hover:text-[var(--text-primary)] disabled:opacity-40"
          >
            <RefreshCw
              className={`h-3 w-3 ${loadingResources ? "animate-spin" : ""}`}
            />
            <span>{t("common.refresh")}</span>
          </button>
        </div>
      </header>

      {/* 主体内容 */}
      <div className="scroller flex-1 overflow-y-auto px-6 py-5">
        {connectionError ? (
          <div className="mx-auto mt-16 max-w-md rounded-2xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-6 text-center">
            <div className="mx-auto flex h-11 w-11 items-center justify-center rounded-2xl bg-[var(--bg-log-error)] text-[var(--status-danger)]">
              <WifiOff className="h-5 w-5" />
            </div>
            <h2 className="mt-3 text-sm font-semibold text-[var(--text-primary)]">
              {formatKubectlError(connectionError).title}
            </h2>
            <p className="mt-1 text-xs leading-relaxed text-[var(--text-secondary)]">
              {formatKubectlError(connectionError).detail}
            </p>
            <button
              type="button"
              onClick={() => void refreshResources()}
              className="mt-4 rounded-lg bg-[var(--text-accent)] px-3.5 py-1.5 text-xs font-medium text-white hover:opacity-90"
            >
              {t("services.reload")}
            </button>
          </div>
        ) : (
          <div className="mx-auto max-w-6xl space-y-3">
            {resources &&
              (resources.warnings.length > 0 ||
                resources.replicasetsForbidden) && (
                <div className="flex items-start gap-2 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-3.5 py-2.5 text-xs text-[var(--status-warn)]">
                  <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0" />
                  <div className="space-y-0.5 text-[11px]">
                    {resources.replicasetsForbidden && (
                      <div>{t("services.rsForbidden")}</div>
                    )}
                    {resources.warnings.map((w, i) => (
                      <div key={i}>{w}</div>
                    ))}
                  </div>
                </div>
              )}

            {loadingResources && !resources ? (
              <div className="py-20 text-center text-xs text-[var(--text-muted)]">
                {t("services.loading")}
              </div>
            ) : servicesViewMode === "workloads" ? (
              filteredWorkloads.length === 0 ? (
                <div className="rounded-2xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] py-16 text-center text-xs text-[var(--text-muted)]">
                  {workloadRows.length === 0
                    ? t("services.emptyWorkloads")
                    : t("services.emptyWorkloadsFiltered")}
                </div>
              ) : (
                <div className="overflow-hidden rounded-2xl border border-[var(--border-subtle)] bg-[var(--bg-surface)]">
                  <table className="w-full border-collapse text-left text-xs">
                    <thead>
                      <tr className="border-b border-[var(--border-subtle)] bg-[var(--bg-window)]/60 text-[11px] font-medium text-[var(--text-muted)]">
                        <th className="py-2.5 pl-4 pr-3 font-medium">
                          {t("services.col.serviceName")}
                        </th>
                        <th className="w-32 px-3 py-2.5 font-medium">
                          {t("services.col.replicaStatus")}
                        </th>
                        <th className="w-16 px-3 py-2.5 font-medium">
                          {t("services.col.restarts")}
                        </th>
                        <th className="px-3 py-2.5 font-medium">
                          {t("services.col.image")}
                        </th>
                        <th className="w-[176px] py-2.5 pl-3 pr-4 font-medium">
                          {t("services.col.actions")}
                        </th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-[var(--border-subtle)]">
                      {filteredWorkloads.map((row) => {
                        const isPinned = pinnedTargets.some(
                          (p) =>
                            p.context === selectedContext &&
                            p.namespace === selectedNamespace &&
                            p.kind === row.kind &&
                            p.name === row.name,
                        );
                        const hasPods = row.pods.length > 0;
                        return (
                          <tr
                            key={`${row.kind}:${row.uid}`}
                            onClick={() => {
                              if (!hasPods) return;
                              void openTargetLogs({
                                uid: row.uid,
                                kind: row.kind,
                                name: row.name,
                                pods: row.pods,
                                relatedUids: row.relatedUids,
                                desiredReplicas: row.desiredReplicas,
                                readyReplicas: row.readyReplicas,
                              });
                            }}
                            onContextMenu={(e) => {
                              e.preventDefault();
                              const items: ContextMenuItem[] = [
                                {
                                  key: "details",
                                  label: t("ctxMenu.viewDetails"),
                                  icon: <FileText className="h-3.5 w-3.5" />,
                                  disabled: !hasPods,
                                  onClick: () =>
                                    void openTargetLogs({
                                      uid: row.uid,
                                      kind: row.kind,
                                      name: row.name,
                                      pods: row.pods,
                                      relatedUids: row.relatedUids,
                                      desiredReplicas: row.desiredReplicas,
                                      readyReplicas: row.readyReplicas,
                                    }),
                                },
                                {
                                  key: "logs",
                                  label: t("ctxMenu.viewLogs"),
                                  icon: <ScrollText className="h-3.5 w-3.5" />,
                                  disabled: !hasPods,
                                  onClick: () =>
                                    void openTargetLogs({
                                      uid: row.uid,
                                      kind: row.kind,
                                      name: row.name,
                                      pods: row.pods,
                                      relatedUids: row.relatedUids,
                                      desiredReplicas: row.desiredReplicas,
                                      readyReplicas: row.readyReplicas,
                                      initialTab: "logs",
                                    }),
                                },
                                {
                                  key: "pf",
                                  label: t("ctxMenu.portForward"),
                                  icon: (
                                    <ArrowRightLeft className="h-3.5 w-3.5" />
                                  ),
                                  disabled: !hasPods,
                                  onClick: () =>
                                    openPortForwardForTarget({
                                      targetKind:
                                        row.kind === "Deployment"
                                          ? "deployment"
                                          : "pod",
                                      targetName:
                                        row.kind === "Deployment"
                                          ? row.name
                                          : (row.pods[0]?.name ?? row.name),
                                      remotePort: row.firstPort,
                                    }),
                                },
                                {
                                  key: "pin",
                                  label: isPinned
                                    ? t("sidebar.unpin")
                                    : t("services.pin"),
                                  icon: <Star className="h-3.5 w-3.5" />,
                                  onClick: () =>
                                    void togglePinTarget({
                                      context: selectedContext,
                                      namespace: selectedNamespace,
                                      kind: row.kind,
                                      name: row.name,
                                    }),
                                },
                                {
                                  key: "copy",
                                  label: t("ctxMenu.copyName"),
                                  icon: <Copy className="h-3.5 w-3.5" />,
                                  onClick: () =>
                                    void copyTextToClipboard(
                                      row.name,
                                      t("ctxMenu.copiedName", { name: row.name }),
                                    ),
                                },
                              ];

                              if (row.kind === "Deployment" || hasPods) {
                                items.push({ type: "divider", key: "div-ops" });
                              }
                              if (row.kind === "Deployment") {
                                items.push({
                                  key: "rollout",
                                  label: t("ctxMenu.rolloutRestart"),
                                  icon: <RotateCw className="h-3.5 w-3.5" />,
                                  danger: true,
                                  onClick: () =>
                                    requestDeploymentRolloutRestart({
                                      name: row.name,
                                      uid: row.uid,
                                      pods: row.pods,
                                      relatedUids: row.relatedUids,
                                      desiredReplicas: row.desiredReplicas,
                                      readyReplicas: row.readyReplicas,
                                    }),
                                });
                              }
                              if (hasPods) {
                                items.push({
                                  key: "direct-restart",
                                  label: t("ctxMenu.directRestartPod"),
                                  icon: <RotateCcw className="h-3.5 w-3.5" />,
                                  danger: true,
                                  onClick: () =>
                                    requestPodDirectRestart(row.pods),
                                });
                              }

                              setMenuState({
                                x: e.clientX,
                                y: e.clientY,
                                items,
                              });
                            }}
                            className={`group transition ${
                              hasPods
                                ? "cursor-pointer hover:bg-[var(--bg-hover)]/65"
                                : "opacity-65"
                            }`}
                          >
                            <td className="max-w-[300px] py-2.5 pl-4 pr-3">
                              <div className="flex items-center gap-2.5">
                                <span
                                  className={`h-2 w-2 shrink-0 rounded-full ${
                                    row.abnormalReason
                                      ? "bg-[var(--status-danger)]"
                                      : row.isUnhealthy
                                        ? "bg-[var(--status-warn)]"
                                        : "bg-[var(--status-ok)]"
                                  }`}
                                />
                                <span
                                  className="min-w-0 truncate font-medium text-[var(--text-primary)]"
                                  title={row.name}
                                >
                                  {row.name}
                                </span>
                                <span className="shrink-0 rounded-md bg-[var(--bg-window)] px-1.5 py-0.5 text-[10px] font-medium text-[var(--text-secondary)]">
                                  {KIND_SHORT[row.kind]}
                                </span>
                              </div>
                            </td>

                            <td className="px-3 py-2.5">
                              <div className="flex items-center gap-1.5 whitespace-nowrap">
                                <span
                                  className={`font-mono-log font-medium ${
                                    row.readyReplicas < row.desiredReplicas
                                      ? "text-[var(--status-warn)]"
                                      : "text-[var(--text-primary)]"
                                  }`}
                                >
                                  {row.readyReplicas}/{row.desiredReplicas}
                                </span>
                                {row.abnormalReason && (
                                  <span className="rounded bg-[var(--bg-log-error)] px-1.5 py-0.5 text-[10px] font-medium text-[var(--status-danger)]">
                                    {row.abnormalReason}
                                  </span>
                                )}
                                {!hasPods && (
                                  <span className="text-[10px] text-[var(--text-muted)]">
                                    {t("services.zeroReplicas")}
                                  </span>
                                )}
                              </div>
                            </td>

                            <td className="px-3 py-2.5">
                              <span
                                className={`font-mono-log ${
                                  row.totalRestarts > 0
                                    ? "font-semibold text-[var(--status-warn)]"
                                    : "text-[var(--text-muted)]"
                                }`}
                              >
                                {row.totalRestarts}
                              </span>
                            </td>

                            <td className="max-w-[260px] px-3 py-2.5">
                              <span
                                className="font-mono-log block truncate text-[11px] text-[var(--text-secondary)]"
                                title={row.fullImage || "-"}
                              >
                                {row.shortImage}
                              </span>
                            </td>

                            <td
                              className="py-2 pl-3 pr-4"
                              onClick={(e) => e.stopPropagation()}
                            >
                              <div className="inline-flex items-center gap-1.5">
                                <button
                                  type="button"
                                  disabled={!hasPods}
                                  onClick={() =>
                                    void openTargetLogs({
                                      uid: row.uid,
                                      kind: row.kind,
                                      name: row.name,
                                      pods: row.pods,
                                      relatedUids: row.relatedUids,
                                      desiredReplicas: row.desiredReplicas,
                                      readyReplicas: row.readyReplicas,
                                      initialTab: "logs",
                                    })
                                  }
                                  className="inline-flex shrink-0 items-center gap-1 whitespace-nowrap rounded-md border border-[var(--border-subtle)] bg-[var(--bg-window)] px-2 py-1 text-[11px] text-[var(--text-primary)] transition hover:border-[var(--text-accent)] hover:text-[var(--text-accent)] disabled:pointer-events-none disabled:opacity-35"
                                >
                                  <ScrollText className="h-3 w-3 shrink-0" />
                                  <span>{t("services.logs")}</span>
                                </button>

                                <button
                                  type="button"
                                  disabled={!hasPods}
                                  onClick={() =>
                                    openPortForwardForTarget({
                                      targetKind:
                                        row.kind === "Deployment"
                                          ? "deployment"
                                          : "pod",
                                      targetName:
                                        row.kind === "Deployment"
                                          ? row.name
                                          : (row.pods[0]?.name ?? row.name),
                                      remotePort: row.firstPort,
                                    })
                                  }
                                  className="inline-flex shrink-0 items-center gap-1 whitespace-nowrap rounded-md border border-[var(--border-subtle)] bg-[var(--bg-window)] px-2 py-1 text-[11px] text-[var(--text-secondary)] transition hover:border-[var(--border-strong)] hover:text-[var(--text-primary)] disabled:pointer-events-none disabled:opacity-35"
                                >
                                  <ArrowRightLeft className="h-3 w-3 shrink-0" />
                                  <span>{t("services.forward")}</span>
                                </button>

                                <button
                                  type="button"
                                  onClick={() =>
                                    void togglePinTarget({
                                      context: selectedContext,
                                      namespace: selectedNamespace,
                                      kind: row.kind,
                                      name: row.name,
                                    })
                                  }
                                  className={`rounded-md p-1 transition ${
                                    isPinned
                                      ? "text-amber-500"
                                      : "text-[var(--text-muted)] hover:bg-[var(--bg-window)] hover:text-[var(--text-primary)]"
                                  }`}
                                  title={
                                    isPinned
                                      ? t("sidebar.unpin")
                                      : t("services.pin")
                                  }
                                >
                                  <Star
                                    className={`h-3.5 w-3.5 ${
                                      isPinned ? "fill-current" : ""
                                    }`}
                                  />
                                </button>
                              </div>
                            </td>
                          </tr>
                        );
                      })}
                    </tbody>
                  </table>
                </div>
              )
            ) : resources?.podsState.status === "forbidden" ? (
              <div className="flex items-start gap-2.5 rounded-2xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-5 text-xs text-[var(--status-warn)]">
                <ShieldAlert className="mt-0.5 h-4 w-4 shrink-0" />
                <div>
                  <div className="font-medium">{t("services.podsForbidden")}</div>
                  <p className="mt-1 text-[11px] text-[var(--text-secondary)]">
                    {resources.podsState.data}
                  </p>
                </div>
              </div>
            ) : filteredPods.length === 0 ? (
              <div className="rounded-2xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] py-16 text-center text-xs text-[var(--text-muted)]">
                {pods.length === 0
                  ? t("services.emptyPods")
                  : t("services.emptyPodsFiltered")}
              </div>
            ) : (
              <div className="overflow-hidden rounded-2xl border border-[var(--border-subtle)] bg-[var(--bg-surface)]">
                <table className="w-full border-collapse text-left text-xs">
                  <thead>
                    <tr className="border-b border-[var(--border-subtle)] bg-[var(--bg-window)]/60 text-[11px] font-medium text-[var(--text-muted)]">
                      <th className="py-2.5 pl-4 pr-3 font-medium">
                        {t("services.col.podName")}
                      </th>
                      <th className="px-3 py-2.5 font-medium">
                        {t("services.col.owner")}
                      </th>
                      <th className="w-36 px-3 py-2.5 font-medium">
                        {t("services.col.status")}
                      </th>
                      <th className="w-16 px-3 py-2.5 font-medium">
                        {t("services.col.restarts")}
                      </th>
                      <th className="px-3 py-2.5 font-medium">
                        {t("services.col.imageAndVersion")}
                      </th>
                      <th className="w-[176px] py-2.5 pl-3 pr-4 font-medium">
                        {t("services.col.actions")}
                      </th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-[var(--border-subtle)]">
                    {filteredPods.map((pod) => {
                      const reason = getAbnormalReason([pod]);
                      const firstContainer = pod.containers[0];
                      const digest = shortDigest(firstContainer?.imageId);
                      const firstPort =
                        pod.containers.flatMap((c) => c.ports)[0]
                          ?.containerPort ?? null;
                      const isPinned = pinnedTargets.some(
                        (p) =>
                          p.context === selectedContext &&
                          p.namespace === selectedNamespace &&
                          p.kind === "Pod" &&
                          p.name === pod.name,
                      );

                      return (
                        <tr
                          key={pod.uid}
                          onClick={() =>
                            void openTargetLogs({
                              uid: pod.uid,
                              kind: "Pod",
                              name: pod.name,
                              pods: [pod],
                              relatedUids: [pod.uid],
                              desiredReplicas: pod.totalContainers,
                              readyReplicas: pod.readyContainers,
                              podName: pod.name,
                            })
                          }
                          onContextMenu={(e) => {
                            e.preventDefault();
                            const items: ContextMenuItem[] = [
                              {
                                key: "details",
                                label: t("ctxMenu.viewDetails"),
                                icon: <FileText className="h-3.5 w-3.5" />,
                                onClick: () =>
                                  void openTargetLogs({
                                    uid: pod.uid,
                                    kind: "Pod",
                                    name: pod.name,
                                    pods: [pod],
                                    relatedUids: [pod.uid],
                                    desiredReplicas: pod.totalContainers,
                                    readyReplicas: pod.readyContainers,
                                    podName: pod.name,
                                  }),
                              },
                              {
                                key: "logs",
                                label: t("ctxMenu.viewLogs"),
                                icon: <ScrollText className="h-3.5 w-3.5" />,
                                onClick: () =>
                                  void openTargetLogs({
                                    uid: pod.uid,
                                    kind: "Pod",
                                    name: pod.name,
                                    pods: [pod],
                                    relatedUids: [pod.uid],
                                    desiredReplicas: pod.totalContainers,
                                    readyReplicas: pod.readyContainers,
                                    podName: pod.name,
                                    initialTab: "logs",
                                  }),
                              },
                            ];

                            if (pod.restartCount > 0) {
                              items.push({
                                key: "prev-logs",
                                label: t("ctxMenu.previousLogs"),
                                icon: <History className="h-3.5 w-3.5" />,
                                onClick: () =>
                                  void openTargetLogs({
                                    uid: pod.uid,
                                    kind: "Pod",
                                    name: pod.name,
                                    pods: [pod],
                                    relatedUids: [pod.uid],
                                    desiredReplicas: pod.totalContainers,
                                    readyReplicas: pod.readyContainers,
                                    podName: pod.name,
                                    previousMode: true,
                                    initialTab: "logs",
                                  }),
                              });
                            }

                            items.push(
                              {
                                key: "pf",
                                label: t("ctxMenu.portForward"),
                                icon: <ArrowRightLeft className="h-3.5 w-3.5" />,
                                onClick: () =>
                                  openPortForwardForTarget({
                                    targetKind: "pod",
                                    targetName: pod.name,
                                    remotePort: firstPort,
                                  }),
                              },
                              {
                                key: "pin",
                                label: isPinned
                                  ? t("sidebar.unpin")
                                  : t("services.pin"),
                                icon: <Star className="h-3.5 w-3.5" />,
                                onClick: () =>
                                  void togglePinTarget({
                                    context: selectedContext,
                                    namespace: selectedNamespace,
                                    kind: "Pod",
                                    name: pod.name,
                                  }),
                              },
                              {
                                key: "copy",
                                label: t("ctxMenu.copyName"),
                                icon: <Copy className="h-3.5 w-3.5" />,
                                onClick: () =>
                                  void copyTextToClipboard(
                                    pod.name,
                                    t("ctxMenu.copiedName", { name: pod.name }),
                                  ),
                              },
                              { type: "divider", key: "div-restart" },
                              {
                                key: "direct-restart",
                                label: t("ctxMenu.directRestartPod"),
                                icon: <RotateCcw className="h-3.5 w-3.5" />,
                                danger: true,
                                onClick: () => requestPodDirectRestart([pod]),
                              },
                            );

                            setMenuState({
                              x: e.clientX,
                              y: e.clientY,
                              items,
                            });
                          }}
                          className="group cursor-pointer transition hover:bg-[var(--bg-hover)]/65"
                        >
                          <td className="max-w-[280px] py-2.5 pl-4 pr-3">
                            <div className="flex items-center gap-2.5">
                              <span
                                className={`h-2 w-2 shrink-0 rounded-full ${
                                  reason
                                    ? "bg-[var(--status-danger)]"
                                    : pod.readyContainers < pod.totalContainers
                                      ? "bg-[var(--status-warn)]"
                                      : "bg-[var(--status-ok)]"
                                }`}
                              />
                              <span
                                className="font-mono-log min-w-0 truncate font-medium text-[var(--text-primary)]"
                                title={pod.name}
                              >
                                {pod.name}
                              </span>
                            </div>
                          </td>

                          <td className="max-w-[200px] px-3 py-2.5 text-[11px] text-[var(--text-secondary)]">
                            <span
                              className="block truncate"
                              title={
                                pod.ownerKind && pod.ownerName
                                  ? `${pod.ownerKind}/${pod.ownerName}`
                                  : t("services.standalonePod")
                              }
                            >
                              {pod.ownerKind && pod.ownerName
                                ? `${pod.ownerKind}/${pod.ownerName}`
                                : t("services.standalonePod")}
                            </span>
                          </td>

                          <td className="px-3 py-2.5">
                            <div className="flex items-center gap-1.5 whitespace-nowrap">
                              <span className="font-mono-log text-[11px] text-[var(--text-primary)]">
                                {pod.phase} · {pod.readyContainers}/
                                {pod.totalContainers}
                              </span>
                              {reason && (
                                <span className="rounded bg-[var(--bg-log-error)] px-1.5 py-0.5 text-[10px] font-medium text-[var(--status-danger)]">
                                  {reason}
                                </span>
                              )}
                            </div>
                          </td>

                          <td className="px-3 py-2.5">
                            <span
                              className={`font-mono-log ${
                                pod.restartCount > 0
                                  ? "font-semibold text-[var(--status-warn)]"
                                  : "text-[var(--text-muted)]"
                              }`}
                            >
                              {pod.restartCount}
                            </span>
                          </td>

                          <td className="max-w-[240px] px-3 py-2.5">
                            <div className="flex items-center gap-1.5 truncate">
                              <span
                                className="font-mono-log truncate text-[11px] text-[var(--text-secondary)]"
                                title={firstContainer?.image ?? "-"}
                              >
                                {formatShortImage(firstContainer?.image)}
                              </span>
                              {digest && (
                                <span
                                  className="font-mono-log shrink-0 rounded bg-[var(--bg-window)] px-1 py-0.5 text-[10px] text-[var(--text-muted)]"
                                  title={firstContainer?.imageId ?? undefined}
                                >
                                  {digest}
                                </span>
                              )}
                            </div>
                          </td>

                          <td
                            className="py-2 pl-3 pr-4"
                            onClick={(e) => e.stopPropagation()}
                          >
                            <div className="inline-flex items-center gap-1.5">
                              <button
                                type="button"
                                onClick={() =>
                                  void openTargetLogs({
                                    uid: pod.uid,
                                    kind: "Pod",
                                    name: pod.name,
                                    pods: [pod],
                                    relatedUids: [pod.uid],
                                    desiredReplicas: pod.totalContainers,
                                    readyReplicas: pod.readyContainers,
                                    podName: pod.name,
                                    initialTab: "logs",
                                  })
                                }
                                className="inline-flex shrink-0 items-center gap-1 whitespace-nowrap rounded-md border border-[var(--border-subtle)] bg-[var(--bg-window)] px-2 py-1 text-[11px] text-[var(--text-primary)] transition hover:border-[var(--text-accent)] hover:text-[var(--text-accent)]"
                              >
                                <ScrollText className="h-3 w-3 shrink-0" />
                                <span>{t("services.logs")}</span>
                              </button>

                              <button
                                type="button"
                                onClick={() =>
                                  openPortForwardForTarget({
                                    targetKind: "pod",
                                    targetName: pod.name,
                                    remotePort: firstPort,
                                  })
                                }
                                className="inline-flex shrink-0 items-center gap-1 whitespace-nowrap rounded-md border border-[var(--border-subtle)] bg-[var(--bg-window)] px-2 py-1 text-[11px] text-[var(--text-secondary)] transition hover:border-[var(--border-strong)] hover:text-[var(--text-primary)]"
                              >
                                <ArrowRightLeft className="h-3 w-3 shrink-0" />
                                <span>{t("services.forward")}</span>
                              </button>

                              <button
                                type="button"
                                onClick={() =>
                                  void togglePinTarget({
                                    context: selectedContext,
                                    namespace: selectedNamespace,
                                    kind: "Pod",
                                    name: pod.name,
                                  })
                                }
                                className={`rounded-md p-1 transition ${
                                  isPinned
                                    ? "text-amber-500"
                                    : "text-[var(--text-muted)] hover:bg-[var(--bg-window)] hover:text-[var(--text-primary)]"
                                }`}
                                title={
                                  isPinned
                                    ? t("sidebar.unpin")
                                    : t("services.pin")
                                }
                              >
                                <Star
                                  className={`h-3.5 w-3.5 ${
                                    isPinned ? "fill-current" : ""
                                  }`}
                                />
                              </button>
                            </div>
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            )}
          </div>
        )}
      </div>
      <ContextMenu
        open={menuState !== null}
        x={menuState?.x ?? 0}
        y={menuState?.y ?? 0}
        items={menuState?.items ?? []}
        onClose={() => setMenuState(null)}
      />
    </div>
  );
}
