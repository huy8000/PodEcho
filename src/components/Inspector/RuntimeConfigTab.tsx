import { useMemo } from "react";
import { ArrowRightLeft, Copy, Layers, ShieldCheck } from "lucide-react";
import { useI18n } from "../../i18n";
import { useAppStore } from "../../stores/appStore";

function shortDigest(imageId: string | null): string {
  if (!imageId) return "未知（尚未拉取或未上报）";
  const shaIdx = imageId.indexOf("sha256:");
  if (shaIdx !== -1) {
    return imageId.slice(shaIdx, shaIdx + 19) + "…";
  }
  return imageId.length > 32 ? `${imageId.slice(0, 28)}…` : imageId;
}

export function RuntimeConfigTab() {
  const { t } = useI18n();
  const {
    selectedTarget,
    preferences,
    copyTextToClipboard,
    openPortForwardForTarget,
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

  const distinctImageIds = useMemo(() => {
    if (!selectedTarget) return [];
    const set = new Set<string>();
    for (const p of selectedTarget.pods) {
      for (const c of p.containers) {
        if (c.imageId) set.add(c.imageId);
      }
    }
    return Array.from(set);
  }, [selectedTarget]);

  if (!selectedTarget) return null;

  const multiVersionDetected =
    selectedTarget.pods.length > 1 && distinctImageIds.length > 1;

  return (
    <div className="space-y-3">
      {multiVersionDetected && (
        <div className="flex items-center gap-2 rounded-lg border border-[var(--border-strong)] bg-[var(--bg-surface)] px-3 py-2 text-xs text-[var(--status-warn)]">
          <Layers className="h-4 w-4 shrink-0" />
          <span>
            {t("cfg.multiVersion", { count: distinctImageIds.length })}
          </span>
        </div>
      )}

      <div className="space-y-2">
        {selectedTarget.pods.map((pod) => (
          <div
            key={pod.uid}
            className="rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-3 text-xs"
          >
            <div className="flex items-center justify-between gap-2 border-b border-[var(--border-subtle)] pb-2">
              <span className="font-mono-log font-semibold text-[var(--text-primary)]">
                {pod.name}
              </span>
              <span className="text-[11px] text-[var(--text-muted)]">
                {pod.phase} · {pod.readyContainers}/{pod.totalContainers} 就绪
              </span>
            </div>

            <div className="mt-2.5 space-y-3">
              {pod.containers.map((c) => {
                const versionIdx = c.imageId
                  ? distinctImageIds.indexOf(c.imageId)
                  : -1;
                return (
                  <div key={c.name} className="space-y-2">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <div className="flex min-w-0 items-center gap-2">
                        <span className="font-mono-log rounded bg-[var(--bg-window)] px-1.5 py-0.5 text-[11px] font-semibold text-[var(--text-primary)]">
                          {c.name}
                        </span>
                        <span
                          className="font-mono-log truncate text-[11px] text-[var(--text-secondary)]"
                          title={c.image || "-"}
                        >
                          {c.image || "-"}
                        </span>
                      </div>

                      <div className="flex items-center gap-1.5">
                        <span
                          className={`font-mono-log rounded px-1.5 py-0.5 text-[10px] ${
                            multiVersionDetected && versionIdx === 0
                              ? "bg-[var(--bg-selected)] text-[var(--text-accent)]"
                              : multiVersionDetected && versionIdx > 0
                                ? "bg-[var(--bg-sidebar)] text-[var(--status-warn)]"
                                : "bg-[var(--bg-window)] text-[var(--text-muted)]"
                          }`}
                          title={c.imageId ?? "未上报 imageID"}
                        >
                          imageID: {shortDigest(c.imageId)}
                        </span>
                        {c.imageId && (
                          <button
                            type="button"
                            onClick={() =>
                              void copyTextToClipboard(
                                c.imageId!,
                                `已复制 ${c.name} imageID`,
                              )
                            }
                            className="rounded p-0.5 text-[var(--text-muted)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
                            title="复制完整 imageID"
                          >
                            <Copy className="h-3 w-3" />
                          </button>
                        )}
                      </div>
                    </div>

                    {/* 端口、配额、探针一行概览 */}
                    <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-[11px] text-[var(--text-secondary)]">
                      {c.ports.length > 0 && (
                        <div className="flex flex-wrap items-center gap-1.5">
                          <span className="text-[var(--text-muted)]">
                            {t("ov.portsLabel")}
                          </span>
                          {c.ports.map((p, idx) => (
                            <button
                              key={`${p.containerPort}-${idx}`}
                              type="button"
                              disabled={pfBlocked}
                              onClick={() =>
                                openPortForwardForTarget({
                                  targetKind:
                                    selectedTarget.kind === "Deployment"
                                      ? "deployment"
                                      : "pod",
                                  targetName:
                                    selectedTarget.kind === "Deployment"
                                      ? selectedTarget.name
                                      : pod.name,
                                  remotePort: p.containerPort,
                                })
                              }
                              className="inline-flex items-center gap-1 rounded border border-[var(--border-subtle)] bg-[var(--bg-window)] px-1.5 py-0.5 font-mono-log text-[10px] text-[var(--text-primary)] hover:border-[var(--text-accent)] hover:text-[var(--text-accent)] disabled:cursor-not-allowed disabled:opacity-45"
                              title={
                                pfBlocked
                                  ? t("safety.readOnlyBanner")
                                  : `点击一键转发容器端口 ${p.containerPort}`
                              }
                            >
                              <span>
                                {p.name ? `${p.name}:` : ""}
                                {p.containerPort}/{p.protocol}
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
                        <div className="font-mono-log">
                          <span className="font-sans text-[var(--text-muted)]">
                            配额:{" "}
                          </span>
                          CPU {c.resources.cpuRequest ?? "-"}/
                          {c.resources.cpuLimit ?? "-"} · Mem{" "}
                          {c.resources.memoryRequest ?? "-"}/
                          {c.resources.memoryLimit ?? "-"}
                        </div>
                      )}

                      {c.livenessProbe && (
                        <div>
                          <span className="text-[var(--text-muted)]">
                            存活探针:{" "}
                          </span>
                          <span className="font-mono-log">{c.livenessProbe}</span>
                        </div>
                      )}

                      {c.readinessProbe && (
                        <div>
                          <span className="text-[var(--text-muted)]">
                            就绪探针:{" "}
                          </span>
                          <span className="font-mono-log">
                            {c.readinessProbe}
                          </span>
                        </div>
                      )}
                    </div>

                    {/* 环境变量：仅显示键名与来源，不显示值 */}
                    {(c.envVars.length > 0 || c.envFrom.length > 0) && (
                      <div className="rounded-md border border-[var(--border-subtle)] bg-[var(--bg-window)] p-2">
                        <div className="mb-1.5 flex items-center justify-between text-[10px] text-[var(--text-muted)]">
                          <span>
                            环境变量（{c.envVars.length} 项
                            {c.envFrom.length > 0
                              ? ` · envFrom: ${c.envFrom.join(", ")}`
                              : ""}
                            ）
                          </span>
                          <span className="inline-flex items-center gap-1">
                            <ShieldCheck className="h-3 w-3" />
                            {t("cfg.envVarsSafeNotice")}
                          </span>
                        </div>
                        <div className="grid grid-cols-1 gap-1 sm:grid-cols-2">
                          {c.envVars.map((ev) => (
                            <div
                              key={ev.name}
                              className="flex items-center justify-between gap-2 rounded px-1.5 py-0.5 text-[11px] hover:bg-[var(--bg-hover)]"
                            >
                              <span
                                className="font-mono-log truncate text-[var(--text-primary)]"
                                title={ev.name}
                              >
                                {ev.name}
                              </span>
                              <span className="shrink-0 rounded bg-[var(--bg-surface)] px-1.5 py-0.5 text-[10px] text-[var(--text-secondary)]">
                                {ev.source}
                              </span>
                            </div>
                          ))}
                        </div>
                      </div>
                    )}
                  </div>
                );
              })}
            </div>
          </div>
        ))}
      </div>
    </div>
  );
}
