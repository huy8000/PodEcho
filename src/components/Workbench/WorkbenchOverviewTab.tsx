import { useMemo } from "react";
import {
  Activity,
  ArrowRightLeft,
  Bell,
  Copy,
  History,
  RotateCcw,
  RotateCw,
  ScrollText,
  Settings2,
} from "lucide-react";
import { useI18n } from "../../i18n";
import { useAppStore } from "../../stores/appStore";
import type { WorkloadItem } from "../../types/k8s";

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
    eventsState,
    restartPermission,
    checkingRestartPermission,
    setWorkbenchTab,
    openTargetLogs,
    switchPodOrContainer,
    setPreviousMode,
    openPortForwardForTarget,
    copyTextToClipboard,
    requestDeploymentRolloutRestart,
    requestPodDirectRestart,
  } = useAppStore();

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
              className="inline-flex items-center gap-1.5 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-window)] px-3.5 py-2 text-xs text-[var(--text-primary)] transition hover:border-[var(--border-strong)] hover:bg-[var(--bg-hover)]"
            >
              <ArrowRightLeft className="h-3.5 w-3.5 text-[var(--text-secondary)]" />
              <span>{t("ov.localPortForward")}</span>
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

            {selectedTarget.kind === "Deployment" && (
              <button
                type="button"
                disabled={
                  checkingRestartPermission || !restartPermission?.allowed
                }
                onClick={() =>
                  requestDeploymentRolloutRestart({
                    name: selectedTarget.name,
                    uid: selectedTarget.uid,
                    pods: selectedTarget.pods,
                    relatedUids: selectedTarget.relatedUids,
                    desiredReplicas: selectedTarget.desiredReplicas,
                    readyReplicas: selectedTarget.readyReplicas,
                  })
                }
                title={
                  !checkingRestartPermission &&
                  restartPermission &&
                  !restartPermission.allowed
                    ? (restartPermission.reason ?? undefined)
                    : undefined
                }
                className="inline-flex items-center gap-1.5 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-window)] px-3.5 py-2 text-xs font-medium text-[var(--status-danger)] transition hover:border-[var(--status-danger)]/50 hover:bg-[var(--bg-log-error)] disabled:cursor-not-allowed disabled:opacity-45 disabled:hover:bg-[var(--bg-window)]"
              >
                <RotateCw className="h-3.5 w-3.5" />
                <span>{t("ov.rolloutRestartBtn")}</span>
              </button>
            )}

            {selectedTarget.pods.length > 0 && (
              <button
                type="button"
                onClick={() => requestPodDirectRestart(selectedTarget.pods)}
                className="inline-flex items-center gap-1.5 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-window)] px-3.5 py-2 text-xs font-medium text-[var(--status-danger)] transition hover:border-[var(--status-danger)]/50 hover:bg-[var(--bg-log-error)]"
              >
                <RotateCcw className="h-3.5 w-3.5" />
                <span>{t("ov.directRestartPodBtn")}</span>
              </button>
            )}
          </div>
        </section>

        {/* Pod 与容器明细 */}
        <section className="space-y-3">
          <div className="flex items-center justify-between px-1">
            <span className="text-[11px] font-semibold uppercase tracking-wider text-[var(--text-muted)]">
              {t("ov.podsAndContainers", { count: selectedTarget.pods.length })}
            </span>
          </div>

          <div className="space-y-3">
            {selectedTarget.pods.map((pod) => {
              const podBad = pod.readyContainers < pod.totalContainers;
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
                    </div>

                    <div className="flex shrink-0 items-center gap-2">
                      <span className="font-mono-log text-[11px] text-[var(--text-secondary)]">
                        {pod.phase} · {pod.readyContainers}/{pod.totalContainers}{" "}
                        {t("ov.readySuffix")}
                      </span>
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
                            onClick={() => requestPodDirectRestart([pod])}
                            className="inline-flex items-center gap-1 rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-window)] px-2 py-1 text-[11px] text-[var(--status-danger)] transition hover:border-[var(--status-danger)]/45 hover:bg-[var(--bg-log-error)]"
                          >
                            <RotateCcw className="h-3 w-3" />
                            <span>{t("ov.restartSinglePodBtn")}</span>
                          </button>
                        </>
                      )}
                    </div>
                  </div>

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
                                    onClick={() =>
                                      openPortForwardForTarget({
                                        targetKind: "pod",
                                        targetName: pod.name,
                                        remotePort: port.containerPort,
                                      })
                                    }
                                    className="font-mono-log inline-flex items-center gap-1 rounded border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-1.5 py-0.5 text-[10px] text-[var(--text-primary)] hover:border-[var(--text-accent)] hover:text-[var(--text-accent)]"
                                    title={`点击转发端口 ${port.containerPort}`}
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
