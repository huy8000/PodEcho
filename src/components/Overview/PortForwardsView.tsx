import { useEffect, useMemo, useState } from "react";
import {
  ArrowRightLeft,
  Copy,
  ExternalLink,
  Loader2,
  PanelLeftOpen,
  RefreshCw,
  ShieldCheck,
  Square,
} from "lucide-react";
import { probeLocalPort } from "../../api/tauri";
import { useI18n } from "../../i18n";
import { isMacOS } from "../../utils/platform";
import { useAppStore } from "../../stores/appStore";
import type { PortForwardTargetKind, PortProbeResult } from "../../types/k8s";
import { SelectMenu } from "../ui/SelectMenu";

export function PortForwardsView() {
  const { t } = useI18n();
  const {
    selectedContext,
    selectedNamespace,
    resources,
    preferences,
    portForwards,
    servicesState,
    portForwardPrefill,
    sidebarCollapsed,
    copyToast,
    toggleSidebar,
    refreshResources,
    loadServices,
    clearPortForwardPrefill,
    createPortForward,
    stopPortForwardById,
    openForwardInBrowser,
    copyTextToClipboard,
  } = useAppStore();

  const [targetKind, setTargetKind] =
    useState<PortForwardTargetKind>("deployment");
  const [targetName, setTargetName] = useState("");
  const [localPort, setLocalPort] = useState("18080");
  const [remotePort, setRemotePort] = useState("8080");
  const [autoReconnect, setAutoReconnect] = useState(true);
  const [probe, setProbe] = useState<PortProbeResult | null>(null);
  const [submitting, setSubmitting] = useState(false);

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

  const deployments = useMemo(
    () =>
      resources?.deployments.status === "loaded"
        ? resources.deployments.data
        : [],
    [resources],
  );
  const pods = useMemo(() => resources?.allPods ?? [], [resources]);
  const services = useMemo(
    () => (servicesState?.status === "loaded" ? servicesState.data : []),
    [servicesState],
  );

  // 响应从工作负载/Pod/工作台带入的快捷预填
  useEffect(() => {
    if (!portForwardPrefill) return;
    setTargetKind(portForwardPrefill.targetKind);
    setTargetName(portForwardPrefill.targetName);
    const rp = portForwardPrefill.remotePort ?? 8080;
    setRemotePort(String(rp));
    setLocalPort(String(rp < 1024 ? rp + 10000 : rp));
    clearPortForwardPrefill();
  }, [portForwardPrefill, clearPortForwardPrefill]);

  // 无选中目标时自动填充当前命名空间的第一个可用对象
  useEffect(() => {
    if (targetName) return;
    if (targetKind === "deployment" && deployments.length > 0) {
      setTargetName(deployments[0].name);
    } else if (targetKind === "service" && services.length > 0) {
      setTargetName(services[0].name);
    } else if (targetKind === "pod" && pods.length > 0) {
      setTargetName(pods[0].name);
    }
  }, [targetKind, targetName, deployments, services, pods]);

  // 事前本地端口探测（仅提示，不阻止实际绑定）
  useEffect(() => {
    const portNum = Number(localPort);
    if (!Number.isInteger(portNum) || portNum <= 0 || portNum > 65535) {
      setProbe(null);
      return;
    }
    const timer = setTimeout(() => {
      void probeLocalPort(portNum).then(setProbe).catch(() => setProbe(null));
    }, 180);
    return () => clearTimeout(timer);
  }, [localPort]);

  const targetOptions = useMemo(() => {
    if (targetKind === "deployment") return deployments.map((d) => d.name);
    if (targetKind === "service") return services.map((s) => s.name);
    return pods.map((p) => p.name);
  }, [targetKind, deployments, services, pods]);

  const suggestedRemotePorts = useMemo(() => {
    if (!targetName) return [];
    if (targetKind === "service") {
      const svc = services.find((s) => s.name === targetName);
      return svc ? svc.ports.map((p) => p.port) : [];
    }
    if (targetKind === "deployment") {
      const dep = deployments.find((d) => d.name === targetName);
      if (!dep) return [];
      return Array.from(
        new Set(
          dep.pods.flatMap((p) =>
            p.containers.flatMap((c) => c.ports.map((cp) => cp.containerPort)),
          ),
        ),
      );
    }
    const pod = pods.find((p) => p.name === targetName);
    if (!pod) return [];
    return Array.from(
      new Set(
        pod.containers.flatMap((c) => c.ports.map((cp) => cp.containerPort)),
      ),
    );
  }, [targetKind, targetName, services, deployments, pods]);

  const savedRules = useMemo(() => {
    if (!selectedContext || !selectedNamespace) return [];
    const key = `${selectedContext}/${selectedNamespace}`;
    return preferences?.savedPortForwardsByTarget?.[key] ?? [];
  }, [preferences, selectedContext, selectedNamespace]);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (pfBlocked) return;
    const lp = Number(localPort);
    const rp = Number(remotePort);
    if (
      !selectedContext ||
      !selectedNamespace ||
      !targetName ||
      !Number.isInteger(lp) ||
      !Number.isInteger(rp) ||
      lp <= 0 ||
      rp <= 0
    ) {
      return;
    }
    setSubmitting(true);
    try {
      await createPortForward({
        context: selectedContext,
        namespace: selectedNamespace,
        targetKind,
        targetName,
        localPort: lp,
        remotePort: rp,
        autoReconnect: targetKind !== "pod" && autoReconnect,
      });
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div className="flex h-full min-h-0 min-w-0 flex-1 flex-col overflow-hidden bg-[var(--bg-window)]">
      <header
        data-tauri-drag-region
        className={`flex h-12 shrink-0 items-center justify-between gap-4 border-b border-[var(--border-subtle)] bg-[var(--bg-surface)] pr-4 ${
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
            {t("pf.title")}
          </h1>
          {selectedContext && (
            <span className="hidden truncate rounded-full bg-[var(--bg-window)] px-2.5 py-0.5 text-[11px] text-[var(--text-secondary)] lg:inline-block">
              {selectedContext} / {selectedNamespace || "-"}
            </span>
          )}
          <span className="inline-flex items-center gap-1 rounded-full bg-[var(--bg-window)] px-2.5 py-0.5 text-[11px] text-[var(--text-secondary)]">
            <ShieldCheck className="h-3 w-3 text-[var(--status-ok)]" />
            {t("pf.localhostOnly")}
          </span>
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

        <div className="flex items-center gap-2">
          {copyToast && (
            <span className="rounded-full bg-[var(--bg-selected)] px-2.5 py-0.5 text-[11px] font-medium text-[var(--status-ok)]">
              {copyToast}
            </span>
          )}
          <button
            type="button"
            onClick={() => {
              void refreshResources();
              void loadServices();
            }}
            className="flex h-7 items-center gap-1 rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-window)] px-2.5 text-xs text-[var(--text-secondary)] transition hover:border-[var(--border-strong)] hover:text-[var(--text-primary)]"
          >
            <RefreshCw className="h-3 w-3" />
            <span>{t("pf.refreshTargets")}</span>
          </button>
        </div>
      </header>

      <div className="scroller flex-1 overflow-y-auto px-6 py-5">
        <div className="mx-auto max-w-6xl space-y-5">
          {/* 创建转发卡片 */}
          <section className="rounded-2xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-5">
            <div>
              <h2 className="text-xs font-semibold text-[var(--text-primary)]">
                {t("pf.createTitle")}
              </h2>
              <p className="mt-0.5 text-[11px] text-[var(--text-muted)]">
                {t("pf.createDesc")}
              </p>
            </div>

            <form onSubmit={handleSubmit} className="mt-4 space-y-3 text-xs">
              {pfBlocked && (
                <div className="rounded-xl border border-amber-500/40 bg-amber-500/10 px-3 py-2 text-[11px] text-[var(--status-warn)]">
                  {t("safety.readOnlyBanner")}
                </div>
              )}
              <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-12">
                <div className="sm:col-span-3">
                  <label className="mb-1 block text-[10px] text-[var(--text-muted)]">
                    {t("pf.targetType")}
                  </label>
                  <SelectMenu
                    variant="compact"
                    value={targetKind}
                    options={[
                      { value: "deployment", label: t("pf.targetKind.deployment") },
                      { value: "service", label: t("pf.targetKind.service") },
                      { value: "pod", label: t("pf.targetKind.pod") },
                    ]}
                    onChange={(val) => {
                      const nextKind = val as PortForwardTargetKind;
                      setTargetKind(nextKind);
                      if (nextKind === "deployment") {
                        setTargetName(deployments[0]?.name ?? "");
                      } else if (nextKind === "service") {
                        setTargetName(services[0]?.name ?? "");
                      } else {
                        setTargetName(pods[0]?.name ?? "");
                      }
                    }}
                  />
                </div>

                <div className="sm:col-span-4">
                  <label className="mb-1 block text-[10px] text-[var(--text-muted)]">
                    {t("pf.targetResource")}
                  </label>
                  <SelectMenu
                    variant="compact"
                    value={targetName}
                    placeholder={t("pf.noTargets")}
                    options={targetOptions.map((name) => ({
                      value: name,
                      label: name,
                    }))}
                    onChange={setTargetName}
                  />
                </div>

                <div className="sm:col-span-2">
                  <label className="mb-1 block text-[10px] text-[var(--text-muted)]">
                    {t("pf.localPort")}
                  </label>
                  <input
                    type="number"
                    min={1}
                    max={65535}
                    value={localPort}
                    onChange={(e) => setLocalPort(e.target.value)}
                    className="font-mono-log h-7 w-full rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-window)] px-2.5 text-xs outline-none focus:border-[var(--text-accent)]"
                  />
                </div>

                <div className="sm:col-span-2">
                  <label className="mb-1 block text-[10px] text-[var(--text-muted)]">
                    {t("pf.remotePort")}
                  </label>
                  <input
                    type="number"
                    min={1}
                    max={65535}
                    value={remotePort}
                    onChange={(e) => setRemotePort(e.target.value)}
                    className="font-mono-log h-7 w-full rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-window)] px-2.5 text-xs outline-none focus:border-[var(--text-accent)]"
                  />
                </div>

                <div className="flex items-end sm:col-span-1">
                  <button
                    type="submit"
                    disabled={submitting || !targetName || pfBlocked}
                    className="h-7 w-full rounded-lg bg-[var(--text-accent)] px-2 text-xs font-medium text-white transition hover:opacity-90 disabled:opacity-40"
                  >
                    {submitting ? "…" : t("pf.start")}
                  </button>
                </div>
              </div>

              <div className="flex flex-wrap items-center justify-between gap-2 pt-0.5">
                <div className="flex flex-wrap items-center gap-2">
                  {suggestedRemotePorts.length > 0 && (
                    <div className="flex items-center gap-1 text-[11px] text-[var(--text-muted)]">
                      <span>{t("pf.exposedPorts")}</span>
                      {suggestedRemotePorts.map((p) => (
                        <button
                          key={p}
                          type="button"
                          onClick={() => {
                            setRemotePort(String(p));
                            setLocalPort(String(p < 1024 ? p + 10000 : p));
                          }}
                          className="font-mono-log rounded-md border border-[var(--border-subtle)] bg-[var(--bg-window)] px-1.5 py-0.5 text-[10px] text-[var(--text-secondary)] hover:border-[var(--text-accent)] hover:text-[var(--text-accent)]"
                        >
                          {p}
                        </button>
                      ))}
                    </div>
                  )}

                  {targetKind !== "pod" && (
                    <label className="flex items-center gap-1.5 text-[11px] text-[var(--text-secondary)]">
                      <input
                        type="checkbox"
                        checked={autoReconnect}
                        onChange={(e) => setAutoReconnect(e.target.checked)}
                      />
                      <span>{t("pf.autoReconnect")}</span>
                    </label>
                  )}
                </div>

                {probe && !probe.available && probe.warning && (
                  <div className="flex items-center gap-2 rounded-lg bg-[var(--bg-window)] px-2.5 py-1 text-[11px] text-[var(--status-warn)]">
                    <span>{probe.warning}</span>
                    <button
                      type="button"
                      onClick={() => setLocalPort(String(probe.suggestedPort))}
                      className="font-medium underline"
                    >
                      {t("pf.useSuggestedPort", { port: probe.suggestedPort })}
                    </button>
                  </div>
                )}
              </div>
            </form>

            {savedRules.length > 0 && (
              <div className="mt-4 border-t border-[var(--border-subtle)] pt-3">
                <div className="mb-1.5 text-[10px] font-medium uppercase tracking-wider text-[var(--text-muted)]">
                  {t("pf.recentRules")}
                </div>
                <div className="flex flex-wrap gap-1.5">
                  {savedRules.slice(0, 6).map((r, idx) => (
                    <button
                      key={idx}
                      type="button"
                      onClick={() => {
                        setTargetKind(r.targetKind);
                        setTargetName(r.targetName);
                        setLocalPort(String(r.localPort));
                        setRemotePort(String(r.remotePort));
                      }}
                      className="font-mono-log rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-window)] px-2.5 py-1 text-[11px] text-[var(--text-secondary)] transition hover:border-[var(--text-accent)] hover:text-[var(--text-primary)]"
                    >
                      {r.targetKind}/{r.targetName} · {r.localPort}:{r.remotePort}
                    </button>
                  ))}
                </div>
              </div>
            )}
          </section>

          {/* 活跃转发列表 */}
          <section className="space-y-2.5">
            <div className="flex items-center justify-between px-1">
              <h2 className="text-xs font-semibold text-[var(--text-primary)]">
                {t("pf.listTitle", { count: portForwards.length })}
              </h2>
            </div>

            {portForwards.length === 0 ? (
              <div className="rounded-2xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] py-12 text-center text-xs text-[var(--text-muted)]">
                {t("pf.emptyList")}
              </div>
            ) : (
              <div className="overflow-hidden rounded-2xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] divide-y divide-[var(--border-subtle)]">
                {portForwards.map((pf) => {
                  const displayPort = pf.boundLocalPort ?? pf.requestedLocalPort;
                  const isActive = pf.status === "active";
                  const isReconnecting =
                    pf.status === "reconnecting" || pf.status === "starting";
                  return (
                    <div
                      key={pf.id}
                      className="flex items-center justify-between gap-4 px-4 py-3 text-xs"
                    >
                      <div className="min-w-0 space-y-0.5">
                        <div className="flex items-center gap-2.5">
                          {isReconnecting ? (
                            <Loader2 className="h-3.5 w-3.5 shrink-0 animate-spin text-[var(--status-warn)]" />
                          ) : (
                            <span
                              className={`h-2 w-2 shrink-0 rounded-full ${
                                isActive
                                  ? "bg-[var(--status-ok)]"
                                  : "bg-[var(--status-danger)]"
                              }`}
                            />
                          )}
                          <span className="font-mono-log font-semibold text-[var(--text-primary)]">
                            127.0.0.1:{displayPort}
                          </span>
                          <ArrowRightLeft className="h-3 w-3 shrink-0 text-[var(--text-muted)]" />
                          <span
                            className="font-mono-log truncate text-[var(--text-secondary)]"
                            title={`${pf.targetKind}/${pf.targetName}:${pf.remotePort}`}
                          >
                            {pf.targetKind}/{pf.targetName}:{pf.remotePort}
                          </span>
                          <span className="shrink-0 rounded-md bg-[var(--bg-window)] px-1.5 py-0.5 text-[10px] text-[var(--text-muted)]">
                            {pf.context} / {pf.namespace}
                          </span>
                        </div>
                        {pf.message && (
                          <p
                            className={`pl-4.5 text-[11px] ${
                              pf.status === "target_missing" ||
                              pf.status === "error"
                                ? "text-[var(--status-danger)]"
                                : "text-[var(--text-muted)]"
                            }`}
                          >
                            {pf.message}
                          </p>
                        )}
                      </div>

                      <div className="flex shrink-0 items-center gap-1.5">
                        {isActive && pf.boundLocalPort && (
                          <>
                            <button
                              type="button"
                              onClick={() =>
                                void copyTextToClipboard(
                                  `http://127.0.0.1:${pf.boundLocalPort}`,
                                  t("pf.copiedUrl", {
                                    port: pf.boundLocalPort!,
                                  }),
                                )
                              }
                              className="inline-flex items-center gap-1 rounded-md border border-[var(--border-subtle)] bg-[var(--bg-window)] px-2 py-1 text-[11px] text-[var(--text-secondary)] hover:border-[var(--border-strong)] hover:text-[var(--text-primary)]"
                            >
                              <Copy className="h-3 w-3" />
                              <span>{t("common.copy")}</span>
                            </button>
                            <button
                              type="button"
                              onClick={() =>
                                void openForwardInBrowser(pf.boundLocalPort!)
                              }
                              className="inline-flex items-center gap-1 rounded-md border border-[var(--border-subtle)] bg-[var(--bg-window)] px-2 py-1 text-[11px] text-[var(--text-secondary)] hover:border-[var(--border-strong)] hover:text-[var(--text-primary)]"
                            >
                              <ExternalLink className="h-3 w-3" />
                              <span>{t("common.open")}</span>
                            </button>
                          </>
                        )}
                        <button
                          type="button"
                          onClick={() => void stopPortForwardById(pf.id)}
                          className="inline-flex items-center gap-1 rounded-md border border-[var(--border-subtle)] bg-[var(--bg-window)] px-2 py-1 text-[11px] text-[var(--status-danger)] hover:bg-[var(--bg-log-error)]"
                        >
                          <Square className="h-3 w-3" />
                          <span>{t("common.stop")}</span>
                        </button>
                      </div>
                    </div>
                  );
                })}
              </div>
            )}
          </section>
        </div>
      </div>
    </div>
  );
}
