import { useEffect, useMemo, useState } from "react";
import {
  AlertTriangle,
  ArrowLeft,
  ArrowRight,
  ArrowRightLeft,
  CheckCircle2,
  FileCode2,
  FileText,
  Info,
  Network,
  PanelLeftOpen,
  RefreshCw,
  ScrollText,
  Search,
  Server,
  WifiOff,
  X,
  XCircle,
} from "lucide-react";
import { describeResource, getResourceYaml } from "../../api/tauri";
import { useI18n } from "../../i18n";
import { isMacOS } from "../../utils/platform";
import { useAppStore } from "../../stores/appStore";
import {
  formatKubectlError,
  type KubectlError,
  type PortMappingStatus,
  type ServiceTopologyItem,
} from "../../types/k8s";

function summarizeContainerPorts(matched: string[]): {
  pills: string[];
  tooltip: string;
} {
  if (matched.length === 0) return { pills: [], tooltip: "" };
  const byContainerPort = new Map<string, number>();
  for (const item of matched) {
    const slash = item.indexOf("/");
    const label = slash !== -1 ? item.slice(slash + 1) : item;
    byContainerPort.set(label, (byContainerPort.get(label) ?? 0) + 1);
  }
  const pills = Array.from(byContainerPort.entries()).map(([cp, count]) =>
    count > 1 ? `${cp} (${count} Pod)` : cp,
  );
  return { pills, tooltip: matched.join("\n") };
}

function shortIssueBadge(svc: ServiceTopologyItem): string | null {
  if (svc.issues.length === 0) return null;
  const first = svc.issues[0];
  switch (first.code) {
    case "NO_MATCHING_PODS":
      return "无匹配 Pod";
    case "PODS_NOT_READY":
      return "Pod 未就绪";
    case "TARGET_PORT_MISMATCH":
      return "端口映射异常";
    case "EXTERNAL_NAME_SERVICE":
      return "ExternalName";
    case "SELECTORLESS_NO_ENDPOINTS":
    case "SELECTORLESS_MANUAL_ENDPOINTS":
      return "无 Selector";
    default:
      return null;
  }
}

export function NetworkTopologyView() {
  const { t } = useI18n();
  const {
    selectedContext,
    selectedNamespace,
    resources,
    networkTopology,
    loadingNetwork,
    networkError,
    sidebarCollapsed,
    preferences,
    pendingNetworkServiceName,
    toggleSidebar,
    loadNetworkTopology,
    clearPendingNetworkServiceName,
    openTargetLogs,
    openPortForwardForTarget,
    copyTextToClipboard,
  } = useAppStore();

  const activeProfile = useMemo(
    () =>
      preferences?.kubeconfigs.find(
        (k) => k.id === preferences?.activeKubeconfigId,
      ) ?? null,
    [preferences],
  );
  const pfBlocked = Boolean(
    activeProfile?.readOnly && !activeProfile?.allowPortForwardInReadOnly,
  );

  const [query, setQuery] = useState("");
  const [onlyIssues, setOnlyIssues] = useState(false);
  const [selectedServiceName, setSelectedServiceName] = useState<string | null>(
    null,
  );
  const [inspectModal, setInspectModal] = useState<{
    kind: string;
    name: string;
    mode: "yaml" | "describe";
    hideManagedFields: boolean;
    loading: boolean;
    content: string;
    error: KubectlError | null;
  } | null>(null);

  useEffect(() => {
    setSelectedServiceName(null);
  }, [selectedContext, selectedNamespace]);

  useEffect(() => {
    if (pendingNetworkServiceName) {
      setSelectedServiceName(pendingNetworkServiceName);
      clearPendingNetworkServiceName();
    }
  }, [pendingNetworkServiceName, clearPendingNetworkServiceName]);

  useEffect(() => {
    if (!inspectModal && !selectedServiceName) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        if (inspectModal) {
          setInspectModal(null);
        } else if (selectedServiceName) {
          setSelectedServiceName(null);
        }
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [inspectModal, selectedServiceName]);

  useEffect(() => {
    if (
      selectedContext &&
      selectedNamespace &&
      !networkTopology &&
      !loadingNetwork &&
      !networkError
    ) {
      void loadNetworkTopology();
    }
  }, [
    selectedContext,
    selectedNamespace,
    networkTopology,
    loadingNetwork,
    networkError,
    loadNetworkTopology,
  ]);

  const services: ServiceTopologyItem[] = useMemo(() => {
    if (networkTopology?.services.status !== "loaded") return [];
    return networkTopology.services.data;
  }, [networkTopology]);

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    return services.filter((svc) => {
      if (onlyIssues && svc.health !== "error" && svc.health !== "warn") {
        return false;
      }
      if (!q) return true;
      return (
        svc.name.toLowerCase().includes(q) ||
        (svc.clusterIp?.toLowerCase().includes(q) ?? false) ||
        svc.ports.some(
          (p) =>
            String(p.port).includes(q) ||
            p.targetPort.toLowerCase().includes(q),
        )
      );
    });
  }, [services, query, onlyIssues]);

  const issueCount = useMemo(
    () =>
      services.filter((s) => s.health === "error" || s.health === "warn").length,
    [services],
  );

  const selectedService = useMemo(() => {
    if (!selectedServiceName) return null;
    return services.find((s) => s.name === selectedServiceName) ?? null;
  }, [services, selectedServiceName]);

  const jumpToPod = (
    podName: string,
    initialTab: "overview" | "logs" = "overview",
  ) => {
    const pod = resources?.allPods.find((p) => p.name === podName);
    if (!pod) return;
    void openTargetLogs({
      uid: pod.uid,
      kind: "Pod",
      name: pod.name,
      pods: [pod],
      relatedUids: [pod.uid],
      desiredReplicas: pod.totalContainers,
      readyReplicas: pod.readyContainers,
      podName: pod.name,
      initialTab,
    });
  };

  const inspectServiceOrSlice = async (
    kind: string,
    name: string,
    mode: "yaml" | "describe" = "yaml",
    hideManagedFields = true,
  ) => {
    if (!selectedContext || !selectedNamespace) return;
    setInspectModal({
      kind,
      name,
      mode,
      hideManagedFields,
      loading: true,
      content: "",
      error: null,
    });
    try {
      const content =
        mode === "yaml"
          ? (
              await getResourceYaml({
                context: selectedContext,
                namespace: selectedNamespace,
                kind,
                name,
                revealSecrets: false,
                hideManagedFields,
              })
            ).yaml
          : (
              await describeResource({
                context: selectedContext,
                namespace: selectedNamespace,
                kind,
                name,
              })
            ).output;
      setInspectModal({
        kind,
        name,
        mode,
        hideManagedFields,
        loading: false,
        content,
        error: null,
      });
    } catch (err) {
      const kerr: KubectlError =
        typeof err === "object" && err !== null && "kind" in err
          ? (err as KubectlError)
          : {
              kind: "command_failed",
              exit_code: null,
              detail: typeof err === "string" ? err : String(err),
            };
      setInspectModal({
        kind,
        name,
        mode,
        hideManagedFields,
        loading: false,
        content: "",
        error: kerr,
      });
    }
  };

  const serviceLoadError =
    networkTopology?.services.status === "error"
      ? networkTopology.services.data
      : networkError;

  const selectedReadyEndpoints = selectedService
    ? selectedService.endpointSlices.reduce((sum, s) => sum + s.readyCount, 0)
    : 0;
  const selectedTotalEndpoints = selectedService
    ? selectedService.endpointSlices.reduce(
        (sum, s) => sum + s.endpoints.length,
        0,
      )
    : 0;

  return (
    <div className="flex h-full min-h-0 min-w-0 flex-1 flex-col overflow-hidden bg-[var(--bg-window)]">
      {/* 顶栏：列表视图对齐 ServicesView，详情视图对齐 ServiceWorkbench */}
      {selectedService ? (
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
              onClick={() => setSelectedServiceName(null)}
              className="flex shrink-0 items-center gap-1 rounded-lg px-2 py-1 text-xs text-[var(--text-secondary)] transition hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
            >
              <ArrowLeft className="h-3.5 w-3.5" />
              <span>{t("net.backToList")}</span>
            </button>
            <span className="h-3.5 w-px shrink-0 bg-[var(--border-subtle)]" />
            <span
              className={`ml-1 h-2 w-2 shrink-0 rounded-full ${
                selectedService.health === "error"
                  ? "bg-[var(--status-danger)]"
                  : selectedService.health === "warn"
                    ? "bg-[var(--status-warn)]"
                    : selectedService.health === "info"
                      ? "bg-slate-400"
                      : "bg-[var(--status-ok)]"
              }`}
            />
            <h1
              className="font-mono-log truncate text-[13.5px] font-semibold tracking-tight text-[var(--text-primary)]"
              title={selectedService.name}
            >
              {selectedService.name}
            </h1>
            <span className="shrink-0 rounded-md bg-[var(--bg-window)] px-1.5 py-0.5 text-[10px] font-medium text-[var(--text-secondary)]">
              {selectedService.serviceType}
            </span>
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
          </div>

          <div className="flex shrink-0 items-center gap-1.5">
            <button
              type="button"
              onClick={() =>
                void inspectServiceOrSlice(
                  "Service",
                  selectedService.name,
                  "yaml",
                )
              }
              className="inline-flex h-7 items-center gap-1 rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-window)] px-2.5 text-xs text-[var(--text-primary)] transition hover:border-[var(--border-strong)]"
            >
              <FileCode2 className="h-3 w-3" />
              <span>YAML</span>
            </button>
            <button
              type="button"
              onClick={() =>
                void inspectServiceOrSlice(
                  "Service",
                  selectedService.name,
                  "describe",
                )
              }
              className="inline-flex h-7 items-center gap-1 rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-window)] px-2.5 text-xs text-[var(--text-primary)] transition hover:border-[var(--border-strong)]"
            >
              <FileText className="h-3 w-3" />
              <span>Describe</span>
            </button>
            {selectedService.ports.length > 0 && !pfBlocked && (
              <button
                type="button"
                onClick={() =>
                  openPortForwardForTarget({
                    targetKind: "service",
                    targetName: selectedService.name,
                    remotePort: selectedService.ports[0].port,
                  })
                }
                className="inline-flex h-7 items-center gap-1 rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-window)] px-2.5 text-xs text-[var(--text-primary)] transition hover:border-[var(--text-accent)] hover:text-[var(--text-accent)]"
              >
                <ArrowRightLeft className="h-3 w-3" />
                <span>{t("ov.localPortForward")}</span>
              </button>
            )}
            <button
              type="button"
              disabled={loadingNetwork}
              onClick={() => void loadNetworkTopology()}
              className="flex h-7 items-center gap-1 rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-window)] px-2.5 text-xs text-[var(--text-secondary)] transition hover:border-[var(--border-strong)] hover:text-[var(--text-primary)] disabled:opacity-40"
            >
              <RefreshCw
                className={`h-3 w-3 ${loadingNetwork ? "animate-spin" : ""}`}
              />
              <span>{t("common.refresh")}</span>
            </button>
          </div>
        </header>
      ) : (
        <header
          data-tauri-drag-region
          className={`flex h-12 shrink-0 items-center justify-between gap-3 border-b border-[var(--border-subtle)] bg-[var(--bg-surface)] pr-4 ${
            sidebarCollapsed && isMacOS() ? "pl-[76px]" : "pl-5"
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
              {t("sidebar.nav.network")}
            </h1>
            {selectedContext && (
              <span
                className="hidden truncate rounded-full bg-[var(--bg-window)] px-2.5 py-0.5 text-[11px] text-[var(--text-secondary)] lg:inline-block"
                title={`${selectedContext} / ${selectedNamespace || "-"}`}
              >
                {selectedContext} / {selectedNamespace || "-"}
              </span>
            )}
            {activeProfile?.isProduction && (
              <span className="rounded bg-[var(--bg-log-error)] px-1.5 py-0.5 text-[10px] font-semibold text-[var(--status-danger)]">
                {t("safety.badgeProd")}
              </span>
            )}
            {activeProfile?.readOnly && (
              <span className="rounded bg-amber-500/15 px-1.5 py-0.5 text-[10px] font-semibold text-[var(--status-warn)]">
                {t("safety.badgeReadOnly")}
              </span>
            )}
          </div>

          <div className="flex shrink-0 items-center gap-2">
            <div className="flex h-7 w-52 items-center rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-window)] px-2.5 focus-within:border-[var(--text-accent)]">
              <Search className="h-3.5 w-3.5 shrink-0 text-[var(--text-muted)]" />
              <input
                type="text"
                value={query}
                onChange={(e) => setQuery(e.target.value)}
                placeholder={t("net.searchPlaceholder")}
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
                onClick={() => setOnlyIssues(false)}
                className={`rounded-md px-2.5 py-0.5 transition ${
                  !onlyIssues
                    ? "bg-[var(--bg-surface)] font-medium text-[var(--text-primary)] shadow-2xs"
                    : "text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
                }`}
              >
                {t("net.all", { count: services.length })}
              </button>
              <button
                type="button"
                onClick={() => setOnlyIssues(true)}
                className={`rounded-md px-2.5 py-0.5 transition ${
                  onlyIssues
                    ? "bg-[var(--bg-surface)] font-medium text-[var(--status-warn)] shadow-2xs"
                    : "text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
                }`}
              >
                {t("net.issues", { count: issueCount })}
              </button>
            </div>

            <button
              type="button"
              disabled={loadingNetwork}
              onClick={() => void loadNetworkTopology()}
              className="flex h-7 items-center gap-1 rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-window)] px-2.5 text-xs text-[var(--text-secondary)] transition hover:border-[var(--border-strong)] hover:text-[var(--text-primary)] disabled:opacity-40"
            >
              <RefreshCw
                className={`h-3 w-3 ${loadingNetwork ? "animate-spin" : ""}`}
              />
              <span>{t("common.refresh")}</span>
            </button>
          </div>
        </header>
      )}

      {/* 主体内容：与 ServicesView、PortForwardsView 统一的 px-6 py-5 + max-w-6xl 容器 */}
      <div className="scroller flex-1 overflow-y-auto px-6 py-5">
        {serviceLoadError ? (
          <div className="mx-auto mt-16 max-w-md rounded-2xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-6 text-center">
            <div className="mx-auto flex h-11 w-11 items-center justify-center rounded-2xl bg-[var(--bg-log-error)] text-[var(--status-danger)]">
              <WifiOff className="h-5 w-5" />
            </div>
            <h2 className="mt-3 text-sm font-semibold text-[var(--text-primary)]">
              {formatKubectlError(serviceLoadError).title}
            </h2>
            <p className="mt-1 text-xs leading-relaxed text-[var(--text-secondary)]">
              {formatKubectlError(serviceLoadError).detail}
            </p>
            <button
              type="button"
              onClick={() => void loadNetworkTopology()}
              className="mt-4 rounded-lg bg-[var(--text-accent)] px-3.5 py-1.5 text-xs font-medium text-white hover:opacity-90"
            >
              {t("services.reload")}
            </button>
          </div>
        ) : networkTopology?.services.status === "forbidden" ? (
          <div className="mx-auto mt-16 max-w-md rounded-2xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-6 text-center text-xs text-[var(--status-warn)]">
            {networkTopology.services.data}
          </div>
        ) : loadingNetwork && !networkTopology ? (
          <div className="py-20 text-center text-xs text-[var(--text-muted)]">
            {t("net.loading")}
          </div>
        ) : selectedService ? (
          /* 详情下钻视图 */
          <div className="mx-auto max-w-6xl space-y-4">
            {/* Service 摘要头卡片 */}
            <section className="rounded-2xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-4 text-xs">
              <div className="flex flex-wrap items-center justify-between gap-3">
                <div className="flex flex-wrap items-center gap-x-5 gap-y-1.5 text-[11px] text-[var(--text-secondary)]">
                  <span className="inline-flex items-center gap-1.5 font-semibold text-[var(--text-primary)]">
                    <Network className="h-3.5 w-3.5 text-[var(--text-accent)]" />
                    <span>{selectedService.serviceType}</span>
                  </span>
                  <span>
                    ClusterIP:{" "}
                    <span className="font-mono-log text-[var(--text-primary)]">
                      {selectedService.clusterIp ?? "-"}
                    </span>
                  </span>
                  <span>
                    Endpoints:{" "}
                    <span className="font-mono-log font-medium text-[var(--text-primary)]">
                      {selectedReadyEndpoints}/{selectedTotalEndpoints}
                    </span>
                  </span>
                  <span>
                    Pods:{" "}
                    <span className="font-mono-log font-medium text-[var(--text-primary)]">
                      {selectedService.targetPods.length}
                    </span>
                  </span>
                </div>

                <span
                  className={`shrink-0 rounded-full px-2.5 py-0.5 text-[10.5px] font-medium ${
                    selectedService.health === "error"
                      ? "bg-[var(--bg-log-error)] text-[var(--status-danger)]"
                      : selectedService.health === "warn"
                        ? "bg-amber-500/15 text-[var(--status-warn)]"
                        : selectedService.health === "info"
                          ? "bg-[var(--bg-window)] text-[var(--text-secondary)]"
                          : "bg-emerald-500/15 text-[var(--status-ok)]"
                  }`}
                >
                  {selectedService.health === "error" ||
                  selectedService.health === "warn"
                    ? t("net.issues", {
                        count: selectedService.issues.length,
                      })
                    : selectedService.health === "info"
                      ? t("net.status.selectorless")
                      : t("net.status.healthy")}
                </span>
              </div>

              <div className="mt-3 flex flex-wrap items-center gap-1.5 border-t border-[var(--border-subtle)] pt-2.5">
                <span className="mr-1 text-[10px] font-semibold uppercase tracking-wider text-[var(--text-muted)]">
                  Selector
                </span>
                {Object.keys(selectedService.selector).length === 0 ? (
                  <span className="text-[11px] text-[var(--text-muted)]">
                    {t("net.noSelector")}
                  </span>
                ) : (
                  Object.entries(selectedService.selector).map(([k, v]) => (
                    <span
                      key={k}
                      className="font-mono-log rounded-md bg-[var(--bg-window)] px-2 py-0.5 text-[10.5px] text-[var(--text-primary)]"
                    >
                      {k}={v}
                    </span>
                  ))
                )}
              </div>
            </section>

            {/* 诊断问题提示 */}
            {selectedService.issues.length > 0 && (
              <div className="space-y-2">
                {selectedService.issues.map((issue, idx) => (
                  <div
                    key={`${issue.code}-${idx}`}
                    className={`flex items-start gap-2.5 rounded-xl border px-3.5 py-2.5 text-xs ${
                      issue.severity === "error"
                        ? "border-[var(--status-danger)]/35 bg-[var(--bg-log-error)] text-[var(--status-danger)]"
                        : issue.severity === "warn"
                          ? "border-[var(--status-warn)]/35 bg-amber-500/10 text-[var(--status-warn)]"
                          : "border-[var(--border-subtle)] bg-[var(--bg-surface)] text-[var(--text-secondary)]"
                    }`}
                  >
                    {issue.severity === "error" ? (
                      <XCircle className="mt-0.5 h-4 w-4 shrink-0" />
                    ) : issue.severity === "warn" ? (
                      <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" />
                    ) : (
                      <Info className="mt-0.5 h-4 w-4 shrink-0" />
                    )}
                    <span>{issue.message}</span>
                  </div>
                ))}
              </div>
            )}

            {/* EndpointSlice -> Target Pods 两段式链路 */}
            <div className="grid grid-cols-1 gap-3 lg:grid-cols-[minmax(0,1fr)_auto_minmax(0,1fr)]">
              {/* EndpointSlice */}
              <div className="min-w-0 rounded-2xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-4 text-xs">
                <div className="flex items-center justify-between gap-2 border-b border-[var(--border-subtle)] pb-2">
                  <span className="font-semibold text-[var(--text-primary)]">
                    {t("net.stageEndpointSlice")}
                  </span>
                  <span className="rounded-full bg-[var(--bg-window)] px-2 py-0.5 text-[10px] font-medium text-[var(--text-secondary)]">
                    {selectedService.endpointSlices.length}
                  </span>
                </div>
                <div className="mt-2.5 space-y-2 text-[11px]">
                  {selectedService.endpointSlices.length === 0 ? (
                    <div className="py-3 text-center text-[var(--text-muted)]">
                      -
                    </div>
                  ) : (
                    selectedService.endpointSlices.map((slice) => (
                      <div
                        key={slice.name}
                        className="rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-window)]/70 p-2.5"
                      >
                        <div className="flex items-center justify-between gap-2">
                          <span
                            className="font-mono-log min-w-0 truncate font-medium text-[var(--text-primary)]"
                            title={slice.name}
                          >
                            {slice.name}
                          </span>
                          <div className="flex shrink-0 items-center gap-1.5">
                            <span className="whitespace-nowrap text-[10px] text-[var(--text-secondary)]">
                              Ready {slice.readyCount} / NotReady{" "}
                              {slice.notReadyCount}
                            </span>
                            <button
                              type="button"
                              onClick={() =>
                                void inspectServiceOrSlice(
                                  "EndpointSlice",
                                  slice.name,
                                  "yaml",
                                )
                              }
                              className="rounded border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-1.5 py-0.5 text-[10px] text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
                            >
                              YAML
                            </button>
                          </div>
                        </div>
                        {slice.ports.length > 0 && (
                          <div className="mt-1 flex flex-wrap gap-1">
                            {slice.ports.map((sp, pi) => (
                              <span
                                key={pi}
                                className="font-mono-log rounded bg-[var(--bg-surface)] px-1.5 py-0.5 text-[10px] text-[var(--text-secondary)]"
                              >
                                {sp.name ? `${sp.name}:` : ""}
                                {sp.port ?? "-"}/{sp.protocol}
                              </span>
                            ))}
                          </div>
                        )}
                        {slice.endpoints.length > 0 && (
                          <div className="mt-2 space-y-1 border-t border-[var(--border-subtle)] pt-1.5">
                            {slice.endpoints.map((ep, i) => (
                              <div
                                key={i}
                                className="flex items-center justify-between gap-2 text-[10.5px]"
                              >
                                <div className="flex min-w-0 items-center gap-2">
                                  <span className="font-mono-log shrink-0 text-[var(--text-primary)]">
                                    {ep.addresses.join(", ") || "-"}
                                  </span>
                                  {ep.podName && (
                                    <button
                                      type="button"
                                      onClick={() => jumpToPod(ep.podName!)}
                                      className="font-mono-log min-w-0 truncate text-[var(--text-accent)] hover:underline"
                                      title={ep.podName}
                                    >
                                      {ep.podName}
                                    </button>
                                  )}
                                </div>
                                <span
                                  className={`shrink-0 whitespace-nowrap rounded px-1.5 py-0.5 text-[10px] font-medium ${
                                    ep.terminating
                                      ? "bg-amber-500/15 text-[var(--status-warn)]"
                                      : ep.ready
                                        ? "bg-emerald-500/15 text-[var(--status-ok)]"
                                        : "bg-[var(--bg-log-error)] text-[var(--status-danger)]"
                                  }`}
                                >
                                  {ep.terminating
                                    ? "Terminating"
                                    : ep.ready
                                      ? "Ready"
                                      : "NotReady"}
                                </span>
                              </div>
                            ))}
                          </div>
                        )}
                      </div>
                    ))
                  )}
                </div>
              </div>

              <div className="hidden items-center justify-center lg:flex">
                <ArrowRight className="h-4 w-4 text-[var(--text-muted)]" />
              </div>

              {/* Target Pods */}
              <div className="min-w-0 rounded-2xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-4 text-xs">
                <div className="flex items-center justify-between gap-2 border-b border-[var(--border-subtle)] pb-2">
                  <div className="flex items-center gap-1.5 font-semibold text-[var(--text-primary)]">
                    <Server className="h-3.5 w-3.5 text-[var(--text-secondary)]" />
                    <span>{t("net.stagePods")}</span>
                  </div>
                  <span className="rounded-full bg-[var(--bg-window)] px-2 py-0.5 text-[10px] font-medium text-[var(--text-secondary)]">
                    {selectedService.targetPods.length}
                  </span>
                </div>
                <div className="mt-2.5 space-y-2 text-[11px]">
                  {selectedService.targetPods.length === 0 ? (
                    <div className="py-3 text-center text-[var(--text-muted)]">
                      -
                    </div>
                  ) : (
                    selectedService.targetPods.map((pod) => {
                      const podHealthy =
                        pod.readyContainers === pod.totalContainers &&
                        pod.totalContainers > 0;
                      return (
                        <div
                          key={pod.uid}
                          className="rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-window)]/70 p-2.5"
                        >
                          <div className="flex items-start justify-between gap-2">
                            <button
                              type="button"
                              onClick={() => jumpToPod(pod.name)}
                              className="font-mono-log min-w-0 flex-1 break-all text-left font-medium text-[var(--text-accent)] hover:underline"
                            >
                              {pod.name}
                            </button>
                            <span
                              className={`shrink-0 whitespace-nowrap rounded px-1.5 py-0.5 text-[10px] font-medium ${
                                podHealthy
                                  ? "bg-emerald-500/15 text-[var(--status-ok)]"
                                  : "bg-amber-500/15 text-[var(--status-warn)]"
                              }`}
                            >
                              {pod.phase} · {pod.readyContainers}/
                              {pod.totalContainers}
                            </span>
                          </div>
                          <div className="mt-1.5 flex flex-wrap items-center justify-between gap-2 text-[10.5px] text-[var(--text-muted)]">
                            <div className="flex flex-wrap items-center gap-1.5">
                              <span className="font-mono-log text-[var(--text-secondary)]">
                                {pod.podIp ?? "-"}
                              </span>
                              {pod.containerPorts.map((cp, ci) => (
                                <span
                                  key={ci}
                                  className="font-mono-log rounded bg-[var(--bg-surface)] px-1.5 py-0.5 text-[10px] text-[var(--text-primary)]"
                                >
                                  {cp.name ? `${cp.name}:` : ""}
                                  {cp.containerPort}/{cp.protocol}
                                </span>
                              ))}
                            </div>
                            <button
                              type="button"
                              onClick={() => jumpToPod(pod.name, "logs")}
                              className="inline-flex shrink-0 items-center gap-1 rounded border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-1.5 py-0.5 text-[10px] text-[var(--text-primary)] hover:border-[var(--text-accent)] hover:text-[var(--text-accent)]"
                            >
                              <ScrollText className="h-2.5 w-2.5" />
                              <span>{t("services.logs")}</span>
                            </button>
                          </div>
                        </div>
                      );
                    })
                  )}
                </div>
              </div>
            </div>

            {/* 端口映射核对表 */}
            <section className="overflow-hidden rounded-2xl border border-[var(--border-subtle)] bg-[var(--bg-surface)]">
              <div className="flex items-center justify-between border-b border-[var(--border-subtle)] px-4 py-3">
                <h2 className="text-xs font-semibold text-[var(--text-primary)]">
                  {t("net.portMappings")}
                </h2>
              </div>

              <div className="overflow-x-auto">
                <table className="w-full border-collapse text-left text-xs">
                  <thead>
                    <tr className="border-b border-[var(--border-subtle)] bg-[var(--bg-window)]/60 text-[10px] font-semibold uppercase tracking-wider text-[var(--text-muted)]">
                      <th className="whitespace-nowrap px-4 py-2">
                        {t("net.col.servicePort")}
                      </th>
                      <th className="whitespace-nowrap px-4 py-2">
                        {t("net.col.targetPort")}
                      </th>
                      <th className="whitespace-nowrap px-4 py-2">
                        {t("net.col.endpointPort")}
                      </th>
                      <th className="whitespace-nowrap px-4 py-2">
                        {t("net.col.matchedContainers")}
                      </th>
                      <th className="whitespace-nowrap px-4 py-2">
                        {t("net.col.status")}
                      </th>
                      {!pfBlocked && <th className="w-16 px-3 py-2" />}
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-[var(--border-subtle)]">
                    {selectedService.portMappings.map((pm, idx) => {
                      const summary = summarizeContainerPorts(
                        pm.matchedContainerPorts,
                      );
                      return (
                        <tr key={idx}>
                          <td className="font-mono-log whitespace-nowrap px-4 py-2.5 font-medium text-[var(--text-primary)]">
                            {pm.portName ? `${pm.portName}:` : ""}
                            {pm.servicePort}/{pm.protocol}
                            {pm.nodePort ? ` (NodePort:${pm.nodePort})` : ""}
                          </td>
                          <td className="font-mono-log whitespace-nowrap px-4 py-2.5 text-[var(--text-primary)]">
                            {pm.targetPort}
                          </td>
                          <td className="font-mono-log whitespace-nowrap px-4 py-2.5 text-[var(--text-secondary)]">
                            {pm.endpointPort ?? "-"}
                          </td>
                          <td
                            className="px-4 py-2.5 text-[11px] text-[var(--text-secondary)]"
                            title={summary.tooltip}
                          >
                            {summary.pills.length > 0 ? (
                              <div className="flex flex-wrap gap-1">
                                {summary.pills.map((pill, pi) => (
                                  <span
                                    key={pi}
                                    className="font-mono-log rounded bg-[var(--bg-window)] px-1.5 py-0.5 text-[10.5px] text-[var(--text-primary)]"
                                  >
                                    {pill}
                                  </span>
                                ))}
                              </div>
                            ) : (
                              "-"
                            )}
                          </td>
                          <td className="whitespace-nowrap px-4 py-2.5">
                            <PortMappingBadge status={pm.status} />
                          </td>
                          {!pfBlocked && (
                            <td className="whitespace-nowrap px-3 py-2.5 text-right">
                              <button
                                type="button"
                                onClick={() =>
                                  openPortForwardForTarget({
                                    targetKind: "service",
                                    targetName: selectedService.name,
                                    remotePort: pm.servicePort,
                                  })
                                }
                                className="inline-flex items-center gap-1 rounded-md border border-[var(--border-subtle)] bg-[var(--bg-window)] px-2 py-0.5 text-[10.5px] text-[var(--text-secondary)] hover:border-[var(--text-accent)] hover:text-[var(--text-accent)]"
                              >
                                <ArrowRightLeft className="h-2.5 w-2.5" />
                                <span>{t("services.forward")}</span>
                              </button>
                            </td>
                          )}
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            </section>
          </div>
        ) : (
          /* 列表视图：与 ServicesView 完全一致的表格卡片 */
          <div className="mx-auto max-w-6xl space-y-3">
            {networkTopology &&
              (networkTopology.endpointslicesForbidden ||
                networkTopology.warnings.length > 0) && (
                <div className="flex items-start gap-2 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-3.5 py-2.5 text-xs text-[var(--status-warn)]">
                  <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0" />
                  <div className="space-y-0.5 text-[11px]">
                    {networkTopology.endpointslicesForbidden && (
                      <div>{t("net.slicesForbidden")}</div>
                    )}
                    {networkTopology.warnings.map((w, idx) => (
                      <div key={idx}>{w}</div>
                    ))}
                  </div>
                </div>
              )}

            {filtered.length === 0 ? (
              <div className="rounded-2xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] py-16 text-center text-xs text-[var(--text-muted)]">
                {services.length === 0 ? t("net.empty") : t("net.emptyFiltered")}
              </div>
            ) : (
              <div className="overflow-hidden rounded-2xl border border-[var(--border-subtle)] bg-[var(--bg-surface)]">
                <table className="w-full border-collapse text-left text-xs">
                  <thead>
                    <tr className="border-b border-[var(--border-subtle)] text-[11px] font-medium text-[var(--text-muted)]">
                      <th className="py-2.5 pl-4 pr-3 font-medium">
                        {t("net.col.serviceName")}
                      </th>
                      <th className="px-3 py-2.5 font-medium">
                        {t("net.col.endpoints")}
                      </th>
                      <th className="px-3 py-2.5 font-medium">
                        {t("net.col.clusterIp")}
                      </th>
                      <th className="px-3 py-2.5 font-medium">
                        {t("net.col.ports")}
                      </th>
                      <th className="w-px whitespace-nowrap py-2.5 pl-3 pr-4 text-right font-medium">
                        {t("net.col.actions")}
                      </th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-[var(--border-subtle)]">
                    {filtered.map((svc) => {
                      const readyEndpoints = svc.endpointSlices.reduce(
                        (sum, s) => sum + s.readyCount,
                        0,
                      );
                      const totalEndpoints = svc.endpointSlices.reduce(
                        (sum, s) => sum + s.endpoints.length,
                        0,
                      );
                      const hasSelector = Object.keys(svc.selector).length > 0;
                      const slicesAvailable =
                        svc.endpointSlices.length > 0 ||
                        (!networkTopology?.endpointslicesForbidden &&
                          (networkTopology?.warnings.length ?? 0) === 0);
                      const issueText = shortIssueBadge(svc);
                      const dotCls =
                        svc.health === "error"
                          ? "bg-[var(--status-danger)]"
                          : svc.health === "warn"
                            ? "bg-[var(--status-warn)]"
                            : svc.health === "info"
                              ? "bg-slate-400"
                              : "bg-[var(--status-ok)]";

                      return (
                        <tr
                          key={svc.uid}
                          onClick={() => setSelectedServiceName(svc.name)}
                          className="group cursor-pointer transition hover:bg-[var(--bg-hover)]/65"
                        >
                          <td className="max-w-[320px] py-2.5 pl-4 pr-3">
                            <div className="flex items-center gap-2.5">
                              <span
                                className={`h-2 w-2 shrink-0 rounded-full ${dotCls}`}
                              />
                              <span
                                className="min-w-0 truncate font-medium text-[var(--text-primary)]"
                                title={svc.name}
                              >
                                {svc.name}
                              </span>
                              <span className="shrink-0 rounded-md bg-[var(--bg-window)] px-1.5 py-0.5 text-[10px] font-medium text-[var(--text-secondary)]">
                                {svc.serviceType}
                              </span>
                            </div>
                          </td>

                          <td className="px-3 py-2.5">
                            <div className="flex items-center gap-1.5 whitespace-nowrap">
                              {slicesAvailable ? (
                                <span
                                  className={`font-mono-log font-medium ${
                                    readyEndpoints > 0
                                      ? "text-[var(--text-primary)]"
                                      : hasSelector
                                        ? "text-[var(--status-danger)]"
                                        : "text-[var(--text-muted)]"
                                  }`}
                                >
                                  {readyEndpoints}/{totalEndpoints}
                                </span>
                              ) : (
                                <span className="font-mono-log text-[var(--text-secondary)]">
                                  {svc.targetPods.length} Pod
                                </span>
                              )}
                              {issueText && (
                                <span
                                  className={`rounded px-1.5 py-0.5 text-[10px] font-medium ${
                                    svc.health === "error"
                                      ? "bg-[var(--bg-log-error)] text-[var(--status-danger)]"
                                      : svc.health === "warn"
                                        ? "bg-amber-500/15 text-[var(--status-warn)]"
                                        : "bg-[var(--bg-window)] text-[var(--text-secondary)]"
                                  }`}
                                >
                                  {issueText}
                                </span>
                              )}
                            </div>
                          </td>

                          <td className="px-3 py-2.5">
                            <span className="font-mono-log text-[11px] text-[var(--text-secondary)]">
                              {svc.clusterIp ?? "-"}
                            </span>
                          </td>

                          <td className="max-w-[260px] px-3 py-2.5">
                            <span
                              className="font-mono-log block truncate text-[11px] text-[var(--text-secondary)]"
                              title={
                                svc.ports
                                  .map(
                                    (p) =>
                                      `${p.port}→${p.targetPort}/${p.protocol}`,
                                  )
                                  .join(", ") || "-"
                              }
                            >
                              {svc.ports
                                .map((p) => `${p.port}→${p.targetPort}`)
                                .join(", ") || "-"}
                            </span>
                          </td>

                          <td
                            className="py-2 pl-3 pr-4"
                            onClick={(e) => e.stopPropagation()}
                          >
                            <div className="inline-flex items-center gap-1.5">
                              <button
                                type="button"
                                onClick={() =>
                                  void inspectServiceOrSlice(
                                    "Service",
                                    svc.name,
                                    "yaml",
                                  )
                                }
                                className="inline-flex shrink-0 items-center gap-1 whitespace-nowrap rounded-md border border-[var(--border-subtle)] bg-[var(--bg-window)] px-2 py-1 text-[11px] text-[var(--text-primary)] transition hover:border-[var(--text-accent)] hover:text-[var(--text-accent)]"
                              >
                                <FileCode2 className="h-3 w-3 shrink-0" />
                                <span>YAML</span>
                              </button>

                              <button
                                type="button"
                                disabled={svc.ports.length === 0 || pfBlocked}
                                title={
                                  pfBlocked
                                    ? t("safety.readOnlyBanner")
                                    : undefined
                                }
                                onClick={() =>
                                  openPortForwardForTarget({
                                    targetKind: "service",
                                    targetName: svc.name,
                                    remotePort: svc.ports[0]?.port,
                                  })
                                }
                                className="inline-flex shrink-0 items-center gap-1 whitespace-nowrap rounded-md border border-[var(--border-subtle)] bg-[var(--bg-window)] px-2 py-1 text-[11px] text-[var(--text-secondary)] transition hover:border-[var(--border-strong)] hover:text-[var(--text-primary)] disabled:pointer-events-none disabled:opacity-35"
                              >
                                <ArrowRightLeft className="h-3 w-3 shrink-0" />
                                <span>{t("services.forward")}</span>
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

      {inspectModal && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-6"
          onClick={() => setInspectModal(null)}
        >
          <div
            className="flex max-h-[82vh] w-full max-w-4xl flex-col overflow-hidden rounded-2xl border border-[var(--border-strong)] bg-[var(--bg-surface)] shadow-xl"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="flex items-center justify-between border-b border-[var(--border-subtle)] px-4 py-3 text-xs">
              <div className="flex items-center gap-2">
                <span className="font-mono-log font-semibold text-[var(--text-primary)]">
                  {inspectModal.kind} / {inspectModal.name}
                </span>
                <div className="flex rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-window)] p-0.5 text-[11px]">
                  <button
                    type="button"
                    onClick={() =>
                      void inspectServiceOrSlice(
                        inspectModal.kind,
                        inspectModal.name,
                        "yaml",
                        inspectModal.hideManagedFields,
                      )
                    }
                    className={`rounded-md px-2 py-0.5 ${
                      inspectModal.mode === "yaml"
                        ? "bg-[var(--bg-surface)] font-medium text-[var(--text-primary)]"
                        : "text-[var(--text-secondary)]"
                    }`}
                  >
                    YAML
                  </button>
                  <button
                    type="button"
                    onClick={() =>
                      void inspectServiceOrSlice(
                        inspectModal.kind,
                        inspectModal.name,
                        "describe",
                        inspectModal.hideManagedFields,
                      )
                    }
                    className={`rounded-md px-2 py-0.5 ${
                      inspectModal.mode === "describe"
                        ? "bg-[var(--bg-surface)] font-medium text-[var(--text-primary)]"
                        : "text-[var(--text-secondary)]"
                    }`}
                  >
                    Describe
                  </button>
                </div>
                {inspectModal.mode === "yaml" && (
                  <label className="flex cursor-pointer items-center gap-1.5 pl-1 text-[11px] text-[var(--text-secondary)]">
                    <input
                      type="checkbox"
                      checked={inspectModal.hideManagedFields}
                      onChange={(e) =>
                        void inspectServiceOrSlice(
                          inspectModal.kind,
                          inspectModal.name,
                          "yaml",
                          e.target.checked,
                        )
                      }
                      className="h-3.5 w-3.5 accent-[var(--text-accent)]"
                    />
                    <span>{t("inspect.hideManagedFields")}</span>
                  </label>
                )}
              </div>
              <div className="flex items-center gap-2">
                {inspectModal.content && (
                  <button
                    type="button"
                    onClick={() =>
                      void copyTextToClipboard(
                        inspectModal.content,
                        `${inspectModal.kind}/${inspectModal.name}`,
                      )
                    }
                    className="rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-window)] px-2.5 py-1 text-[11px] text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
                  >
                    {t("common.copy")}
                  </button>
                )}
                <button
                  type="button"
                  onClick={() => setInspectModal(null)}
                  className="rounded-md p-1 text-[var(--text-muted)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
                >
                  <X className="h-4 w-4" />
                </button>
              </div>
            </div>
            <div className="scroller flex-1 overflow-auto p-4">
              {inspectModal.loading ? (
                <div className="py-12 text-center text-xs text-[var(--text-muted)]">
                  {t("inspect.loading")}
                </div>
              ) : inspectModal.error ? (
                <div className="rounded-xl border border-[var(--status-danger)]/30 bg-[var(--bg-log-error)] p-4 text-xs text-[var(--status-danger)]">
                  <div className="font-semibold">
                    {formatKubectlError(inspectModal.error).title}
                  </div>
                  <div className="mt-1 text-[var(--text-secondary)]">
                    {formatKubectlError(inspectModal.error).detail}
                  </div>
                </div>
              ) : (
                <pre className="font-mono-log overflow-x-auto text-[11.5px] leading-relaxed text-[var(--text-primary)]">
                  {inspectModal.content}
                </pre>
              )}
            </div>
          </div>
        </div>
      )}
    </div>
  );
}

function PortMappingBadge({ status }: { status: PortMappingStatus }) {
  const { t } = useI18n();
  switch (status) {
    case "healthy":
      return (
        <span className="inline-flex whitespace-nowrap items-center gap-1 rounded-full bg-emerald-500/15 px-2.5 py-0.5 text-[10.5px] font-medium text-[var(--status-ok)]">
          <CheckCircle2 className="h-3 w-3 shrink-0" />
          <span>{t("net.status.healthy")}</span>
        </span>
      );
    case "no_ready_endpoints":
      return (
        <span className="inline-flex whitespace-nowrap items-center gap-1 rounded-full bg-amber-500/15 px-2.5 py-0.5 text-[10.5px] font-medium text-[var(--status-warn)]">
          <AlertTriangle className="h-3 w-3 shrink-0" />
          <span>{t("net.status.noReady")}</span>
        </span>
      );
    case "target_port_mismatch":
      return (
        <span className="inline-flex whitespace-nowrap items-center gap-1 rounded-full bg-[var(--bg-log-error)] px-2.5 py-0.5 text-[10.5px] font-medium text-[var(--status-danger)]">
          <XCircle className="h-3 w-3 shrink-0" />
          <span>{t("net.status.mismatch")}</span>
        </span>
      );
    case "selectorless":
      return (
        <span className="inline-flex whitespace-nowrap items-center gap-1 rounded-full bg-[var(--bg-window)] px-2.5 py-0.5 text-[10.5px] font-medium text-[var(--text-secondary)]">
          <Info className="h-3 w-3 shrink-0" />
          <span>{t("net.status.selectorless")}</span>
        </span>
      );
  }
}
