import { useEffect, useMemo, useState } from "react";
import {
  ArrowRightLeft,
  Copy,
  ExternalLink,
  Loader2,
  Square,
  X,
} from "lucide-react";
import { probeLocalPort } from "../../api/tauri";
import { useAppStore } from "../../stores/appStore";
import type { PortForwardTargetKind, PortProbeResult } from "../../types/k8s";

export function PortForwardPopover() {
  const {
    selectedContext,
    selectedNamespace,
    selectedTarget,
    preferences,
    portForwards,
    servicesState,
    portForwardOpen,
    portForwardPrefillPort,
    setPortForwardOpen,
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

  const services = useMemo(
    () => (servicesState?.status === "loaded" ? servicesState.data : []),
    [servicesState],
  );

  // 打开浮层或切换目标时智能预填目标与端口
  useEffect(() => {
    if (!portForwardOpen || !selectedTarget) return;
    if (selectedTarget.kind === "Deployment") {
      setTargetKind("deployment");
      setTargetName(selectedTarget.name);
    } else {
      setTargetKind("pod");
      setTargetName(selectedTarget.pods[0]?.name ?? selectedTarget.name);
    }

    const firstContainerPort =
      selectedTarget.pods[0]?.containers.flatMap((c) => c.ports)[0]
        ?.containerPort ?? 8080;
    const remote = portForwardPrefillPort ?? firstContainerPort;
    setRemotePort(String(remote));
    setLocalPort(String(remote < 1024 ? remote + 10000 : remote));
  }, [portForwardOpen, selectedTarget, portForwardPrefillPort]);

  // 事前本地端口探测（仅作提示）
  useEffect(() => {
    if (!portForwardOpen) return;
    const portNum = Number(localPort);
    if (!Number.isInteger(portNum) || portNum <= 0 || portNum > 65535) {
      setProbe(null);
      return;
    }
    const timer = setTimeout(() => {
      void probeLocalPort(portNum).then(setProbe).catch(() => setProbe(null));
    }, 180);
    return () => clearTimeout(timer);
  }, [localPort, portForwardOpen]);

  const savedRules = useMemo(() => {
    if (!selectedContext || !selectedNamespace) return [];
    const key = `${selectedContext}/${selectedNamespace}`;
    return preferences?.savedPortForwardsByTarget?.[key] ?? [];
  }, [preferences, selectedContext, selectedNamespace]);

  if (!portForwardOpen || !selectedTarget) return null;

  const targetOptions = (() => {
    if (targetKind === "deployment") {
      return selectedTarget.kind === "Deployment" ? [selectedTarget.name] : [];
    }
    if (targetKind === "pod") {
      return selectedTarget.pods.map((p) => p.name);
    }
    return services.map((s) => s.name);
  })();

  const availableRemotePorts = (() => {
    if (targetKind === "service") {
      const svc = services.find((s) => s.name === targetName);
      return svc ? svc.ports.map((p) => p.port) : [];
    }
    return Array.from(
      new Set(
        selectedTarget.pods.flatMap((p) =>
          p.containers.flatMap((c) => c.ports.map((cp) => cp.containerPort)),
        ),
      ),
    );
  })();

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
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
    <div className="absolute right-0 top-full z-40 mt-1.5 w-[410px] rounded-xl border border-[var(--border-strong)] bg-[var(--bg-surface)] p-3.5 shadow-xl">
      <div className="flex items-center justify-between border-b border-[var(--border-subtle)] pb-2">
        <div>
          <div className="text-xs font-semibold text-[var(--text-primary)]">
            本地端口转发（仅监听 127.0.0.1）
          </div>
          <div className="text-[10px] text-[var(--text-muted)]">
            Deployment / Service 掉线可重选 Pod；指定 Pod 消失不静默切换
          </div>
        </div>
        <button
          type="button"
          onClick={() => setPortForwardOpen(false)}
          className="rounded p-1 text-[var(--text-muted)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
        >
          <X className="h-3.5 w-3.5" />
        </button>
      </div>

      {/* 新建转发表单 */}
      <form onSubmit={handleSubmit} className="mt-3 space-y-2.5 text-xs">
        <div className="grid grid-cols-3 gap-1.5">
          <select
            value={targetKind}
            onChange={(e) => {
              const nextKind = e.target.value as PortForwardTargetKind;
              setTargetKind(nextKind);
              if (nextKind === "deployment" && selectedTarget.kind === "Deployment") {
                setTargetName(selectedTarget.name);
              } else if (nextKind === "pod") {
                setTargetName(selectedTarget.pods[0]?.name ?? "");
              } else if (nextKind === "service") {
                setTargetName(services[0]?.name ?? "");
              }
            }}
            className="rounded border border-[var(--border-strong)] bg-[var(--bg-window)] px-2 py-1 text-xs outline-none"
          >
            {selectedTarget.kind === "Deployment" && (
              <option value="deployment">Deployment</option>
            )}
            <option value="pod">指定 Pod</option>
            <option value="service">Service</option>
          </select>

          <select
            value={targetName}
            onChange={(e) => setTargetName(e.target.value)}
            className="col-span-2 rounded border border-[var(--border-strong)] bg-[var(--bg-window)] px-2 py-1 text-xs outline-none"
          >
            {targetOptions.length === 0 ? (
              <option value="">暂无可用目标</option>
            ) : (
              targetOptions.map((name) => (
                <option key={name} value={name}>
                  {name}
                </option>
              ))
            )}
          </select>
        </div>

        <div className="flex items-center gap-2">
          <div className="flex-1">
            <label className="mb-0.5 block text-[10px] text-[var(--text-muted)]">
              本地端口
            </label>
            <input
              type="number"
              min={1}
              max={65535}
              value={localPort}
              onChange={(e) => setLocalPort(e.target.value)}
              className="font-mono-log w-full rounded border border-[var(--border-strong)] bg-[var(--bg-window)] px-2 py-1 text-xs outline-none focus:border-[var(--text-accent)]"
            />
          </div>
          <ArrowRightLeft className="mt-4 h-3.5 w-3.5 shrink-0 text-[var(--text-muted)]" />
          <div className="flex-1">
            <label className="mb-0.5 block text-[10px] text-[var(--text-muted)]">
              远程端口
            </label>
            <input
              type="number"
              min={1}
              max={65535}
              value={remotePort}
              onChange={(e) => setRemotePort(e.target.value)}
              className="font-mono-log w-full rounded border border-[var(--border-strong)] bg-[var(--bg-window)] px-2 py-1 text-xs outline-none focus:border-[var(--text-accent)]"
            />
          </div>
          <button
            type="submit"
            disabled={submitting || !targetName}
            className="mt-4 rounded-md bg-[var(--text-accent)] px-3 py-1.5 text-xs font-medium text-white hover:opacity-90 disabled:opacity-40"
          >
            {submitting ? "启动中..." : "转发"}
          </button>
        </div>

        {availableRemotePorts.length > 0 && (
          <div className="flex flex-wrap items-center gap-1 text-[10px] text-[var(--text-muted)]">
            <span>常用端口:</span>
            {availableRemotePorts.map((p) => (
              <button
                key={p}
                type="button"
                onClick={() => setRemotePort(String(p))}
                className="font-mono-log rounded border border-[var(--border-subtle)] bg-[var(--bg-window)] px-1.5 py-0.5 text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
              >
                {p}
              </button>
            ))}
          </div>
        )}

        {probe && !probe.available && probe.warning && (
          <div className="flex items-center justify-between gap-2 rounded bg-[var(--bg-window)] px-2 py-1 text-[11px] text-[var(--status-warn)]">
            <span>{probe.warning}</span>
            <button
              type="button"
              onClick={() => setLocalPort(String(probe.suggestedPort))}
              className="shrink-0 font-medium underline"
            >
              用 {probe.suggestedPort}
            </button>
          </div>
        )}

        {targetKind !== "pod" && (
          <label className="flex items-center gap-1.5 text-[11px] text-[var(--text-secondary)]">
            <input
              type="checkbox"
              checked={autoReconnect}
              onChange={(e) => setAutoReconnect(e.target.checked)}
            />
            <span>掉线或 Pod 重建时自动重选 Pod 续连</span>
          </label>
        )}
      </form>

      {/* 历史常用映射 */}
      {savedRules.length > 0 && (
        <div className="mt-3 border-t border-[var(--border-subtle)] pt-2">
          <div className="mb-1 text-[10px] text-[var(--text-muted)]">
            历史映射（当前命名空间）
          </div>
          <div className="flex flex-wrap gap-1">
            {savedRules.slice(0, 4).map((r, idx) => (
              <button
                key={idx}
                type="button"
                onClick={() => {
                  setTargetKind(r.targetKind);
                  setTargetName(r.targetName);
                  setLocalPort(String(r.localPort));
                  setRemotePort(String(r.remotePort));
                }}
                className="font-mono-log rounded border border-[var(--border-subtle)] bg-[var(--bg-window)] px-1.5 py-0.5 text-[10px] text-[var(--text-secondary)] hover:border-[var(--text-accent)] hover:text-[var(--text-primary)]"
              >
                {r.targetKind}/{r.targetName} {r.localPort}:{r.remotePort}
              </button>
            ))}
          </div>
        </div>
      )}

      {/* 活跃转发列表 */}
      <div className="mt-3 border-t border-[var(--border-subtle)] pt-2.5">
        <div className="mb-1.5 text-[10px] font-medium uppercase tracking-wider text-[var(--text-muted)]">
          活跃转发 ({portForwards.length})
        </div>
        {portForwards.length === 0 ? (
          <div className="py-3 text-center text-[11px] text-[var(--text-muted)]">
            暂无本地端口转发
          </div>
        ) : (
          <div className="scroller max-h-48 space-y-1.5 overflow-y-auto">
            {portForwards.map((pf) => {
              const displayPort = pf.boundLocalPort ?? pf.requestedLocalPort;
              const isActive = pf.status === "active";
              const isReconnecting = pf.status === "reconnecting" || pf.status === "starting";
              return (
                <div
                  key={pf.id}
                  className="rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-window)] px-2.5 py-2 text-xs"
                >
                  <div className="flex items-center justify-between gap-2">
                    <div className="flex min-w-0 items-center gap-1.5">
                      {isReconnecting ? (
                        <Loader2 className="h-3 w-3 shrink-0 animate-spin text-[var(--status-warn)]" />
                      ) : (
                        <span
                          className={`h-2 w-2 shrink-0 rounded-full ${
                            isActive
                              ? "bg-[var(--status-ok)]"
                              : "bg-[var(--status-danger)]"
                          }`}
                        />
                      )}
                      <span className="font-mono-log truncate font-medium text-[var(--text-primary)]">
                        127.0.0.1:{displayPort} → {pf.targetKind}/{pf.targetName}:{pf.remotePort}
                      </span>
                    </div>

                    <div className="flex shrink-0 items-center gap-1">
                      {isActive && pf.boundLocalPort && (
                        <>
                          <button
                            type="button"
                            onClick={() =>
                              void copyTextToClipboard(
                                `http://127.0.0.1:${pf.boundLocalPort}`,
                                `已复制 127.0.0.1:${pf.boundLocalPort}`,
                              )
                            }
                            className="rounded p-1 text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
                            title="复制本地地址"
                          >
                            <Copy className="h-3 w-3" />
                          </button>
                          <button
                            type="button"
                            onClick={() =>
                              void openForwardInBrowser(pf.boundLocalPort!)
                            }
                            className="rounded p-1 text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
                            title="在浏览器打开 http://127.0.0.1"
                          >
                            <ExternalLink className="h-3 w-3" />
                          </button>
                        </>
                      )}
                      <button
                        type="button"
                        onClick={() => void stopPortForwardById(pf.id)}
                        className="rounded p-1 text-[var(--status-danger)] hover:bg-[var(--bg-hover)]"
                        title="停止转发"
                      >
                        <Square className="h-3 w-3" />
                      </button>
                    </div>
                  </div>
                  {pf.message && (
                    <div
                      className={`mt-1 text-[10px] ${
                        pf.status === "target_missing" || pf.status === "error"
                          ? "text-[var(--status-danger)]"
                          : "text-[var(--text-muted)]"
                      }`}
                    >
                      {pf.message}
                    </div>
                  )}
                </div>
              );
            })}
          </div>
        )}
      </div>
    </div>
  );
}
