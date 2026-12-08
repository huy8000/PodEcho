import { useEffect, useMemo } from "react";
import {
  Activity,
  AlertTriangle,
  ArrowRightLeft,
  Bell,
  CheckCircle2,
  Copy,
  Cpu,
  FileCode2,
  History,
  Network,
  RotateCcw,
  RotateCw,
  ScrollText,
  Settings2,
  Terminal,
} from "lucide-react";
import { useI18n } from "../../i18n";
import { useAppStore } from "../../stores/appStore";
import {
  formatCpuMillicores,
  formatMemoryBytes,
  type PodMetricItem,
  type WorkloadItem,
} from "../../types/k8s";

function shortDigest(imageId: string | null): string | null {
  if (!imageId) return null;
  const idx = imageId.indexOf("sha256:");
  if (idx !== -1) return imageId.slice(idx, idx + 19) + "…";
  return imageId.length > 28 ? `${imageId.slice(0, 24)}…` : imageId;
}

export function WorkbenchOverviewTab() {
  const { t } = useI18n();
  const {
    selectedContext,
    selectedNamespace,
    selectedTarget,
    resources,
    preferences,
    eventsState,
    networkTopology,
    loadingNetwork,
    podMetrics,
    setWorkbenchTab,
    navigateTo,
    openTargetLogs,
    openInspectFor,
    openTerminalFor,
    loadNetworkTopology,
    switchPodOrContainer,
    setPreviousMode,
    openPortForwardForTarget,
    copyTextToClipboard,
    openRestartDialog,
  } = useAppStore();

  const activeProfile = useMemo(
    () =>
      preferences?.kubeconfigs.find(
        (k) => k.id === preferences?.activeKubeconfigId,
      ) ?? null,
    [preferences],
  );
  const isReadOnly = Boolean(activeProfile?.readOnly);
  const pfBlocked = Boolean(
    activeProfile?.readOnly && !activeProfile?.allowPortForwardInReadOnly,
  );

  const warningEventsCount = useMemo(() => {
    if (eventsState?.status !== "loaded") return 0;
    return eventsState.data.filter((e) => e.eventType === "Warning").length;
  }, [eventsState]);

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

  const podMetricMap = useMemo(() => {
    const map = new Map<string, PodMetricItem>();
    if (podMetrics?.availability === "available") {
      for (const item of podMetrics.items) {
        map.set(item.podName, item);
      }
    }
    return map;
  }, [podMetrics]);

  const firstRunningTerminalTarget = useMemo(() => {
    if (!selectedTarget) return null;
    for (const p of selectedTarget.pods) {
      for (const c of p.containers) {
        if (c.state === "Running") {
          return { podName: p.name, containerName: c.name };
        }
      }
    }
    return null;
  }, [selectedTarget]);

  const relatedServices = useMemo(() => {
    if (!selectedTarget || networkTopology?.services.status !== "loaded") return [];
    const podNames = new Set(selectedTarget.pods.map((p) => p.name));
    return networkTopology.services.data.filter((svc) =>
      svc.targetPods.some((tp) => podNames.has(tp.name)),
    );
  }, [networkTopology, selectedTarget]);

  useEffect(() => {
    if (
      selectedTarget &&
      selectedContext &&
      selectedNamespace &&
      !networkTopology &&
      !loadingNetwork
    ) {
      void loadNetworkTopology();
    }
  }, [
    selectedTarget,
    selectedContext,
    selectedNamespace,
    networkTopology,
    loadingNetwork,
    loadNetworkTopology,
  ]);

  if (!selectedTarget) return null;

  const isSinglePod = selectedTarget.kind === "Pod" && selectedTarget.pods.length === 1;
  const singlePod = isSinglePod ? selectedTarget.pods[0] : null;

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

  const firstAbnormalReason = (() => {
    for (const pod of selectedTarget.pods) {
      for (const c of pod.containers) {
        if (c.stateReason) return c.stateReason;
      }
      if (pod.phase !== "Running" && pod.phase !== "Succeeded") {
        return pod.phase;
      }
    }
    return null;
  })();

  const restartedTarget = (() => {
    for (const p of selectedTarget.pods) {
      for (const c of p.containers) {
        if (c.restartCount > 0) {
          return { podName: p.name, containerName: c.name };
        }
      }
    }
    return null;
  })();

  const firstPort =
    selectedTarget.pods[0]?.containers.flatMap((c) => c.ports)[0]
      ?.containerPort ?? null;

  const isStandaloneSinglePod = Boolean(
    isSinglePod && singlePod && !singlePod.ownerKind,
  );

  return (
    <div className="scroller flex-1 overflow-y-auto px-6 py-5">
      <div className="mx-auto max-w-5xl space-y-5">
        {/* 顶部 4 格状态摘要 */}
        <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
          <SummaryCard
            label={t("ov.status")}
            value={
              isSinglePod && singlePod
                ? `${singlePod.phase} · ${singlePod.readyContainers}/${singlePod.totalContainers}`
                : t("ov.readyRatio", {
                    ready: readyCount,
                    desired: desiredCount,
                  })
            }
            badge={firstAbnormalReason}
            tone={
              firstAbnormalReason
                ? "danger"
                : readyCount < desiredCount
                  ? "warn"
                  : "ok"
            }
          />
          <SummaryCard
            label={
              isSinglePod ? t("ov.ownerWorkload") : t("ov.workloadType")
            }
            value={
              isSinglePod && singlePod
                ? singlePod.ownerKind && singlePod.ownerName
                  ? `${singlePod.ownerKind}/${singlePod.ownerName}`
                  : t("services.standalonePod")
                : `${selectedTarget.kind} · ${t("ov.podCount", { count: selectedTarget.pods.length })}`
            }
            onClick={
              ownerWorkload
                ? () =>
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
                : undefined
            }
          />
          <SummaryCard
            label={t("ov.totalRestarts")}
            value={t("ov.restartCountTimes", { count: totalRestarts })}
            tone={totalRestarts > 0 ? "warn" : "neutral"}
          />
          <SummaryCard
            label={t("ov.environment")}
            value={`${selectedContext || "-"} / ${selectedNamespace || "-"}`}
          />
        </div>

        {/* 快捷操作菜单 */}
        <section className="rounded-2xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-4">
          <div className="mb-3 text-[11px] font-semibold uppercase tracking-wider text-[var(--text-muted)]">
            {t("ov.debugActions")}
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              onClick={() => setWorkbenchTab("logs")}
              className="inline-flex items-center gap-1.5 rounded-xl bg-[var(--text-accent)] px-3.5 py-2 text-xs font-medium text-white shadow-2xs transition hover:opacity-90"
            >
              <ScrollText className="h-3.5 w-3.5" />
              <span>{t("ov.viewLiveLogs")}</span>
            </button>

            {restartedTarget && (
              <button
                type="button"
                onClick={() => {
                  setWorkbenchTab("logs");
                  void setPreviousMode(
                    true,
                    restartedTarget.podName,
                    restartedTarget.containerName,
                  );
                }}
                className="inline-flex items-center gap-1.5 rounded-xl border border-[var(--border-strong)] bg-[var(--bg-window)] px-3.5 py-2 text-xs font-medium text-[var(--status-warn)] transition hover:bg-[var(--bg-hover)]"
              >
                <History className="h-3.5 w-3.5" />
                <span>{t("ov.previousCrashLogs")}</span>
              </button>
            )}

            <button
              type="button"
              disabled={pfBlocked}
              title={pfBlocked ? t("safety.readOnlyBanner") : undefined}
              onClick={() =>
                openPortForwardForTarget({
                  targetKind:
                    selectedTarget.kind === "Deployment" ? "deployment" : "pod",
                  targetName:
                    selectedTarget.kind === "Deployment"
                      ? selectedTarget.name
                      : (selectedTarget.pods[0]?.name ?? selectedTarget.name),
                  remotePort: firstPort,
                })
              }
              className="inline-flex items-center gap-1.5 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-window)] px-3.5 py-2 text-xs text-[var(--text-primary)] transition hover:border-[var(--border-strong)] hover:bg-[var(--bg-hover)] disabled:cursor-not-allowed disabled:opacity-45"
            >
              <ArrowRightLeft className="h-3.5 w-3.5 text-[var(--text-secondary)]" />
              <span>{t("ov.localPortForward")}</span>
            </button>

            <button
              type="button"
              onClick={() =>
                openInspectFor(selectedTarget.kind, selectedTarget.name)
              }
              className="inline-flex items-center gap-1.5 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-window)] px-3.5 py-2 text-xs text-[var(--text-primary)] transition hover:border-[var(--border-strong)] hover:bg-[var(--bg-hover)]"
            >
              <FileCode2 className="h-3.5 w-3.5 text-[var(--text-secondary)]" />
              <span>{t("ov.yamlDescribe")}</span>
            </button>

            <button
              type="button"
              disabled={isReadOnly || !firstRunningTerminalTarget}
              title={
                isReadOnly
                  ? t("ov.terminalDisabledRo")
                  : !firstRunningTerminalTarget
                    ? t("ov.terminalDisabledNotRunning")
                    : undefined
              }
              onClick={() => {
                if (firstRunningTerminalTarget) {
                  openTerminalFor(
                    firstRunningTerminalTarget.podName,
                    firstRunningTerminalTarget.containerName,
                  );
                }
              }}
              className="inline-flex items-center gap-1.5 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-window)] px-3.5 py-2 text-xs text-[var(--text-primary)] transition hover:border-[var(--border-strong)] hover:bg-[var(--bg-hover)] disabled:cursor-not-allowed disabled:opacity-45"
            >
              <Terminal className="h-3.5 w-3.5 text-[var(--text-secondary)]" />
              <span>{t("ov.terminal")}</span>
            </button>

            <button
              type="button"
              onClick={() => setWorkbenchTab("events")}
              className="inline-flex items-center gap-1.5 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-window)] px-3.5 py-2 text-xs text-[var(--text-primary)] transition hover:border-[var(--border-strong)] hover:bg-[var(--bg-hover)]"
            >
              <Bell className="h-3.5 w-3.5 text-[var(--text-secondary)]" />
              <span>{t("ov.k8sEvents")}</span>
              {warningEventsCount > 0 && (
                <span className="rounded-full bg-[var(--bg-log-error)] px-1.5 py-0.2 text-[10px] font-semibold text-[var(--status-danger)]">
                  {warningEventsCount}
                </span>
              )}
            </button>

            <button
              type="button"
              onClick={() => setWorkbenchTab("config")}
              className="inline-flex items-center gap-1.5 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-window)] px-3.5 py-2 text-xs text-[var(--text-primary)] transition hover:border-[var(--border-strong)] hover:bg-[var(--bg-hover)]"
            >
              <Settings2 className="h-3.5 w-3.5 text-[var(--text-secondary)]" />
              <span>{t("ov.configAndEnv")}</span>
            </button>

            {(selectedTarget.kind === "Deployment" ||
              selectedTarget.pods.length > 0) && (
              <button
                type="button"
                disabled={isReadOnly}
                title={isReadOnly ? t("safety.readOnlyBanner") : undefined}
                onClick={() =>
                  openRestartDialog({
                    context: selectedContext,
                    namespace: selectedNamespace,
                    kind: selectedTarget.kind,
                    name: selectedTarget.name,
                    uid: selectedTarget.uid,
                    pods: selectedTarget.pods,
                    relatedUids: selectedTarget.relatedUids,
                    desiredReplicas: selectedTarget.desiredReplicas,
                    readyReplicas: selectedTarget.readyReplicas,
                  })
                }
                className="inline-flex items-center gap-1.5 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-window)] px-3.5 py-2 text-xs font-medium text-[var(--status-danger)] transition hover:border-[var(--status-danger)]/50 hover:bg-[var(--bg-log-error)] disabled:cursor-not-allowed disabled:opacity-45"
              >
                <RotateCw className="h-3.5 w-3.5" />
                <span>
                  {isStandaloneSinglePod
                    ? t("restart.deleteStandaloneBtn")
                    : t("restart.btn")}
                </span>
              </button>
            )}
          </div>
        </section>

        {relatedServices.length > 0 && (
          <section className="rounded-2xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-4 text-xs">
            <div className="mb-2.5 flex items-center justify-between">
              <span className="text-[11px] font-semibold uppercase tracking-wider text-[var(--text-muted)]">
                {t("ov.relatedServices")}
              </span>
              <button
                type="button"
                onClick={() => navigateTo("network")}
                className="inline-flex items-center gap-1 text-[11px] text-[var(--text-accent)] hover:underline"
              >
                <Network className="h-3 w-3" />
                <span>{t("sidebar.nav.network")}</span>
              </button>
            </div>
            <div className="flex flex-wrap gap-2">
              {relatedServices.map((svc) => (
                <button
                  key={svc.uid}
                  type="button"
                  onClick={() => openInspectFor("Service", svc.name)}
                  className="inline-flex items-center gap-1.5 rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-window)] px-2.5 py-1 text-[11px] text-[var(--text-primary)] hover:border-[var(--text-accent)]"
                >
                  <span
                    className={`h-1.5 w-1.5 rounded-full ${
                      svc.health === "error"
                        ? "bg-[var(--status-danger)]"
                        : svc.health === "warn"
                          ? "bg-[var(--status-warn)]"
                          : "bg-[var(--status-ok)]"
                    }`}
                  />
                  <span className="font-mono-log font-medium">{svc.name}</span>
                  <span className="text-[var(--text-muted)]">
                    ({svc.ports.map((p) => `${p.port}→${p.targetPort}`).join(", ")})
                  </span>
                </button>
              ))}
            </div>
          </section>
        )}

        {/* Pod 与容器明细 */}
        <section className="space-y-3">
          <div className="flex items-center justify-between px-1">
            <span className="text-[11px] font-semibold uppercase tracking-wider text-[var(--text-muted)]">
              {t("ov.podsAndContainers", { count: selectedTarget.pods.length })}
            </span>
            {podMetrics && podMetrics.availability !== "available" && (
              <span className="text-[11px] text-[var(--text-muted)]">
                {podMetrics.availability === "not_installed"
                  ? t("metrics.notInstalled")
                  : podMetrics.availability === "forbidden"
                    ? t("metrics.forbidden")
                    : t("metrics.error")}
              </span>
            )}
          </div>

          <div className="space-y-3">
            {selectedTarget.pods.map((pod) => {
              const podBad = pod.readyContainers < pod.totalContainers;
              const podMetric = podMetricMap.get(pod.name);
              return (
                <div
                  key={pod.uid}
                  className="rounded-2xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-4 text-xs"
                >
                  <div className="flex flex-wrap items-center justify-between gap-2 border-b border-[var(--border-subtle)] pb-2.5">
                    <div className="flex min-w-0 items-center gap-2">
                      <span
                        className={`h-2 w-2 shrink-0 rounded-full ${
                          podBad
                            ? "bg-[var(--status-warn)]"
                            : "bg-[var(--status-ok)]"
                        }`}
                      />
                      <span
                        className="font-mono-log truncate font-semibold text-[var(--text-primary)]"
                        title={pod.name}
                      >
                        {pod.name}
                      </span>
                      {podMetric && (
                        <span className="inline-flex items-center gap-1 rounded bg-[var(--bg-window)] px-1.5 py-0.5 font-mono-log text-[10px] text-[var(--text-secondary)]">
                          <Cpu className="h-2.5 w-2.5 text-[var(--text-accent)]" />
                          {formatCpuMillicores(podMetric.cpuMillicores)} ·{" "}
                          {formatMemoryBytes(podMetric.memoryBytes)}
                        </span>
                      )}
                      {pod.nodeName && (
                        <span className="hidden rounded bg-[var(--bg-window)] px-1.5 py-0.5 font-mono-log text-[10px] text-[var(--text-muted)] sm:inline-block">
                          {pod.nodeName}
                        </span>
                      )}
                      {pod.podIp && (
                        <span className="hidden rounded bg-[var(--bg-window)] px-1.5 py-0.5 font-mono-log text-[10px] text-[var(--text-muted)] md:inline-block">
                          {pod.podIp}
                        </span>
                      )}
                      {pod.qosClass && (
                        <span className="hidden rounded bg-[var(--bg-window)] px-1.5 py-0.5 text-[10px] text-[var(--text-muted)] lg:inline-block">
                          {pod.qosClass}
                        </span>
                      )}
                    </div>

                    <div className="flex shrink-0 items-center gap-2">
                      <span className="font-mono-log text-[11px] text-[var(--text-secondary)]">
                        {pod.phase} · {pod.readyContainers}/{pod.totalContainers}{" "}
                        {t("ov.readySuffix")}
                      </span>
                      <button
                        type="button"
                        onClick={() => openInspectFor("Pod", pod.name)}
                        className="inline-flex items-center gap-1 rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-window)] px-2 py-1 text-[11px] text-[var(--text-secondary)] transition hover:border-[var(--border-strong)] hover:text-[var(--text-primary)]"
                      >
                        <FileCode2 className="h-3 w-3" />
                        <span>YAML</span>
                      </button>
                      {selectedTarget.pods.length > 1 && (
                        <>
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
                                initialTab: "overview",
                              })
                            }
                            className="inline-flex items-center gap-1 rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-window)] px-2 py-1 text-[11px] text-[var(--text-secondary)] transition hover:border-[var(--border-strong)] hover:text-[var(--text-primary)]"
                          >
                            <span>{t("wb.details")}</span>
                          </button>
                          <button
                            type="button"
                            onClick={() => {
                              setWorkbenchTab("logs");
                              void switchPodOrContainer(pod.name);
                            }}
                            className="inline-flex items-center gap-1 rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-window)] px-2 py-1 text-[11px] text-[var(--text-primary)] transition hover:border-[var(--text-accent)] hover:text-[var(--text-accent)]"
                          >
                            <ScrollText className="h-3 w-3" />
                            <span>{t("ov.podLogs")}</span>
                          </button>
                          <button
                            type="button"
                            disabled={isReadOnly}
                            title={
                              isReadOnly ? t("safety.readOnlyBanner") : undefined
                            }
                            onClick={() =>
                              openRestartDialog({
                                context: selectedContext,
                                namespace: selectedNamespace,
                                kind: "Pod",
                                name: pod.name,
                                uid: pod.uid,
                                pods: [pod],
                              })
                            }
                            className="inline-flex items-center gap-1 rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-window)] px-2 py-1 text-[11px] text-[var(--status-danger)] transition hover:border-[var(--status-danger)]/45 hover:bg-[var(--bg-log-error)] disabled:cursor-not-allowed disabled:opacity-45"
                          >
                            <RotateCcw className="h-3 w-3" />
                            <span>{t("ov.restartSinglePodBtn")}</span>
                          </button>
                        </>
                      )}
                    </div>
                  </div>

                  {/* Pod 状态条件 */}
                  {pod.conditions.length > 0 && (
                    <div className="mt-2.5 space-y-1.5 border-b border-[var(--border-subtle)] pb-2.5">
                      <div className="flex flex-wrap items-center gap-1.5">
                        <span className="mr-1 text-[10px] font-semibold uppercase tracking-wider text-[var(--text-muted)]">
                          {t("ov.podConditions")}
                        </span>
                        {pod.conditions.map((cond) => {
                          const ok = cond.status === "True";
                          return (
                            <span
                              key={cond.conditionType}
                              title={
                                [cond.reason, cond.message]
                                  .filter(Boolean)
                                  .join(" - ") || cond.status
                              }
                              className={`inline-flex items-center gap-1 rounded-md px-1.5 py-0.5 text-[10px] font-medium ${
                                ok
                                  ? "bg-emerald-500/10 text-[var(--status-ok)]"
                                  : cond.status === "False"
                                    ? "bg-[var(--bg-log-error)] text-[var(--status-danger)]"
                                    : "bg-amber-500/15 text-[var(--status-warn)]"
                              }`}
                            >
                              {ok ? (
                                <CheckCircle2 className="h-2.5 w-2.5" />
                              ) : (
                                <AlertTriangle className="h-2.5 w-2.5" />
                              )}
                              <span>
                                {cond.conditionType}: {cond.status}
                              </span>
                            </span>
                          );
                        })}
                      </div>
                      {pod.conditions
                        .filter(
                          (c) => c.status !== "True" && (c.reason || c.message),
                        )
                        .map((c) => (
                          <div
                            key={`${c.conditionType}-detail`}
                            className="flex items-start gap-1.5 rounded-lg bg-[var(--bg-log-error)]/70 px-2.5 py-1.5 text-[11px] text-[var(--status-danger)]"
                          >
                            <AlertTriangle className="mt-0.5 h-3 w-3 shrink-0" />
                            <span>
                              <strong className="font-semibold">
                                {c.conditionType}
                              </strong>
                              {c.reason ? ` (${c.reason})` : ""}
                              {c.message ? `：${c.message}` : ""}
                            </span>
                          </div>
                        ))}
                    </div>
                  )}

                  {/* Init 容器 */}
                  {pod.initContainers.length > 0 && (
                    <div className="mt-2.5 space-y-1.5 border-b border-[var(--border-subtle)] pb-2.5">
                      <div className="text-[10px] font-semibold uppercase tracking-wider text-[var(--text-muted)]">
                        {t("ov.initContainers")} ({pod.initContainers.length})
                      </div>
                      <div className="space-y-1.5">
                        {pod.initContainers.map((ic) => (
                          <div
                            key={ic.name}
                            className="space-y-1 rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-window)]/50 px-2.5 py-1.5 text-[11px]"
                          >
                            <div className="flex flex-wrap items-center justify-between gap-2">
                              <div className="flex min-w-0 items-center gap-2">
                                <span
                                  className={`h-1.5 w-1.5 shrink-0 rounded-full ${
                                    ic.state === "Completed"
                                      ? "bg-[var(--status-ok)]"
                                      : ic.stateReason
                                        ? "bg-[var(--status-danger)]"
                                        : "bg-[var(--status-warn)]"
                                  }`}
                                />
                                <span className="font-mono-log font-semibold text-[var(--text-primary)]">
                                  {ic.name}
                                </span>
                                <span className="rounded bg-[var(--bg-surface)] px-1.5 py-0.5 text-[10px] text-[var(--text-secondary)]">
                                  {ic.state}
                                  {ic.stateReason ? ` (${ic.stateReason})` : ""}
                                </span>
                                <span className="font-mono-log truncate text-[10px] text-[var(--text-muted)]">
                                  {ic.image}
                                </span>
                              </div>
                              <button
                                type="button"
                                onClick={() => {
                                  setWorkbenchTab("logs");
                                  void switchPodOrContainer(pod.name, ic.name);
                                }}
                                className="inline-flex items-center gap-1 rounded-md border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-2 py-0.5 text-[10px] text-[var(--text-primary)] hover:border-[var(--text-accent)] hover:text-[var(--text-accent)]"
                              >
                                <ScrollText className="h-2.5 w-2.5" />
                                <span>{t("services.logs")}</span>
                              </button>
                            </div>
                            {ic.stateMessage && (
                              <div className="font-mono-log text-[10.5px] text-[var(--status-danger)]">
                                {ic.stateMessage}
                              </div>
                            )}
                          </div>
                        ))}
                      </div>
                    </div>
                  )}

                  <div className="mt-3 space-y-2.5">
                    {pod.containers.map((c) => {
                      const digest = shortDigest(c.imageId);
                      return (
                        <div
                          key={c.name}
                          className="rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-window)]/70 p-3"
                        >
                          <div className="flex flex-wrap items-center justify-between gap-2">
                            <div className="flex min-w-0 items-center gap-2">
                              <span
                                className={`h-2 w-2 shrink-0 rounded-full ${
                                  c.ready
                                    ? "bg-[var(--status-ok)]"
                                    : "bg-[var(--status-warn)]"
                                }`}
                              />
                              <span className="font-mono-log font-semibold text-[var(--text-primary)]">
                                {c.name}
                              </span>
                              <span
                                className={`rounded-md px-1.5 py-0.5 text-[10px] font-medium ${
                                  c.stateReason
                                    ? "bg-[var(--bg-log-error)] text-[var(--status-danger)]"
                                    : "bg-[var(--bg-surface)] text-[var(--text-secondary)]"
                                }`}
                              >
                                {c.state}
                                {c.stateReason ? ` (${c.stateReason})` : ""}
                              </span>
                              {c.lastTerminationReason && (
                                <span className="text-[11px] text-[var(--text-muted)]">
                                  上次退出: {c.lastTerminationReason}
                                  {c.lastExitCode !== null
                                    ? ` #${c.lastExitCode}`
                                    : ""}
                                </span>
                              )}
                            </div>

                            <div className="flex shrink-0 items-center gap-1.5">
                              <span
                                className={`font-mono-log text-[11px] ${
                                  c.restartCount > 0
                                    ? "font-medium text-[var(--status-warn)]"
                                    : "text-[var(--text-muted)]"
                                }`}
                              >
                                {t("ov.restartsN", { count: c.restartCount })}
                              </span>
                              <button
                                type="button"
                                disabled={isReadOnly || c.state !== "Running"}
                                title={
                                  isReadOnly
                                    ? t("ov.terminalDisabledRo")
                                    : c.state !== "Running"
                                      ? t("ov.terminalDisabledNotRunning")
                                      : undefined
                                }
                                onClick={() => openTerminalFor(pod.name, c.name)}
                                className="inline-flex items-center gap-1 rounded-md border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-2 py-0.5 text-[11px] text-[var(--text-primary)] hover:border-[var(--text-accent)] hover:text-[var(--text-accent)] disabled:cursor-not-allowed disabled:opacity-45"
                              >
                                <Terminal className="h-3 w-3" />
                                <span>{t("ov.terminal")}</span>
                              </button>
                              <button
                                type="button"
                                onClick={() => {
                                  setWorkbenchTab("logs");
                                  void switchPodOrContainer(pod.name, c.name);
                                }}
                                className="inline-flex items-center gap-1 rounded-md border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-2 py-0.5 text-[11px] text-[var(--text-primary)] hover:border-[var(--text-accent)] hover:text-[var(--text-accent)]"
                              >
                                <ScrollText className="h-3 w-3" />
                                <span>{t("services.logs")}</span>
                              </button>
                              {c.restartCount > 0 && (
                                <button
                                  type="button"
                                  onClick={() => {
                                    setWorkbenchTab("logs");
                                    void setPreviousMode(true, pod.name, c.name);
                                  }}
                                  className="inline-flex items-center gap-1 rounded-md border border-[var(--border-strong)] bg-[var(--bg-surface)] px-2 py-0.5 text-[11px] text-[var(--status-warn)] hover:bg-[var(--bg-hover)]"
                                >
                                  <History className="h-3 w-3" />
                                  <span>{t("ov.previousLogsBtn")}</span>
                                </button>
                              )}
                            </div>
                          </div>

                          {(c.stateMessage || c.lastTerminationMessage) && (
                            <div className="mt-2 space-y-1 rounded-lg bg-[var(--bg-log-error)]/55 px-2.5 py-1.5 font-mono-log text-[10.5px] text-[var(--status-danger)]">
                              {c.stateMessage && <div>{c.stateMessage}</div>}
                              {c.lastTerminationMessage && (
                                <div className="text-[var(--text-secondary)]">
                                  Last: {c.lastTerminationMessage}
                                </div>
                              )}
                            </div>
                          )}

                          <div className="mt-2 flex flex-wrap items-center gap-x-4 gap-y-1.5 text-[11px] text-[var(--text-secondary)]">
                            <div className="flex min-w-0 items-center gap-1.5">
                              <span className="text-[var(--text-muted)]">
                                {t("ov.imageLabel")}
                              </span>
                              <span
                                className="font-mono-log truncate text-[var(--text-primary)]"
                                title={c.image}
                              >
                                {c.image || "-"}
                              </span>
                              {digest && (
                                <button
                                  type="button"
                                  onClick={() =>
                                    void copyTextToClipboard(
                                      c.imageId!,
                                      t("ov.copyImageId", { name: c.name }),
                                    )
                                  }
                                  className="inline-flex shrink-0 items-center gap-1 rounded bg-[var(--bg-surface)] px-1.5 py-0.5 font-mono-log text-[10px] text-[var(--text-muted)] hover:text-[var(--text-primary)]"
                                  title={t("ov.copyImageIdTitle", {
                                    id: c.imageId!,
                                  })}
                                >
                                  <span>{digest}</span>
                                  <Copy className="h-2.5 w-2.5" />
                                </button>
                              )}
                            </div>

                            {c.ports.length > 0 && (
                              <div className="flex flex-wrap items-center gap-1">
                                <span className="text-[var(--text-muted)]">
                                  {t("ov.portsLabel")}
                                </span>
                                {c.ports.map((port, idx) => (
                                  <button
                                    key={`${port.containerPort}-${idx}`}
                                    type="button"
                                    disabled={pfBlocked}
                                    onClick={() =>
                                      openPortForwardForTarget({
                                        targetKind: "pod",
                                        targetName: pod.name,
                                        remotePort: port.containerPort,
                                      })
                                    }
                                    className="font-mono-log inline-flex items-center gap-1 rounded border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-1.5 py-0.5 text-[10px] text-[var(--text-primary)] hover:border-[var(--text-accent)] hover:text-[var(--text-accent)] disabled:cursor-not-allowed disabled:opacity-45"
                                    title={
                                      pfBlocked
                                        ? t("safety.readOnlyBanner")
                                        : `点击转发端口 ${port.containerPort}`
                                    }
                                  >
                                    <span>
                                      {port.name ? `${port.name}:` : ""}
                                      {port.containerPort}/{port.protocol}
                                    </span>
                                    <ArrowRightLeft className="h-2.5 w-2.5 opacity-70" />
                                  </button>
                                ))}
                              </div>
                            )}

                            {(c.resources.cpuRequest ||
                              c.resources.cpuLimit ||
                              c.resources.memoryRequest ||
                              c.resources.memoryLimit) && (
                              <div className="font-mono-log flex items-center gap-1">
                                <Activity className="h-3 w-3 text-[var(--text-muted)]" />
                                <span>
                                  CPU {c.resources.cpuRequest ?? "-"}/
                                  {c.resources.cpuLimit ?? "-"} · Mem{" "}
                                  {c.resources.memoryRequest ?? "-"}/
                                  {c.resources.memoryLimit ?? "-"}
                                </span>
                              </div>
                            )}
                          </div>
                        </div>
                      );
                    })}
                  </div>
                </div>
              );
            })}
          </div>
        </section>
      </div>
    </div>
  );
}

function SummaryCard({
  label,
  value,
  badge,
  tone = "neutral",
  onClick,
}: {
  label: string;
  value: string;
  badge?: string | null;
  tone?: "ok" | "warn" | "danger" | "neutral";
  onClick?: () => void;
}) {
  const dotClass =
    tone === "ok"
      ? "bg-[var(--status-ok)]"
      : tone === "warn"
        ? "bg-[var(--status-warn)]"
        : tone === "danger"
          ? "bg-[var(--status-danger)]"
          : null;

  const cls = `rounded-2xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-4 py-3 text-left ${
    onClick ? "cursor-pointer transition hover:border-[var(--border-strong)]" : ""
  }`;

  const inner = (
    <>
      <div className="text-[11px] text-[var(--text-muted)]">{label}</div>
      <div className="mt-1 flex items-center gap-1.5">
        {dotClass && <span className={`h-2 w-2 shrink-0 rounded-full ${dotClass}`} />}
        <span
          className="truncate text-[13px] font-semibold text-[var(--text-primary)]"
          title={value}
        >
          {value}
        </span>
      </div>
      {badge && (
        <div className="mt-1 inline-block rounded bg-[var(--bg-log-error)] px-1.5 py-0.5 text-[10px] font-medium text-[var(--status-danger)]">
          {badge}
        </div>
      )}
    </>
  );

  if (onClick) {
    return (
      <button type="button" onClick={onClick} className={cls}>
        {inner}
      </button>
    );
  }
  return <div className={cls}>{inner}</div>;
}
