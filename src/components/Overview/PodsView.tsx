import { useMemo, useState } from "react";
import {
  ArrowRightLeft,
  PanelLeftOpen,
  RefreshCw,
  ScrollText,
  Search,
  ShieldAlert,
  Star,
  X,
} from "lucide-react";
import { useAppStore } from "../../stores/appStore";
import type { PodItem } from "../../types/k8s";

function shortImage(image: string | undefined): string {
  if (!image) return "-";
  const idx = image.lastIndexOf("/");
  return idx !== -1 ? image.slice(idx + 1) : image;
}

function shortDigest(imageId: string | null | undefined): string | null {
  if (!imageId) return null;
  const idx = imageId.indexOf("sha256:");
  if (idx !== -1) return imageId.slice(idx, idx + 15);
  return imageId.slice(0, 14);
}

function getPodAbnormalReason(pod: PodItem): string | null {
  for (const c of pod.containers) {
    if (c.stateReason) return c.stateReason;
    if (!c.ready && c.state !== "Running" && c.state !== "Terminated") {
      return c.state;
    }
  }
  if (pod.phase !== "Running" && pod.phase !== "Succeeded") {
    return pod.phase;
  }
  return null;
}

export function PodsView() {
  const {
    selectedContext,
    selectedNamespace,
    resources,
    loadingResources,
    sidebarCollapsed,
    pinnedTargets,
    toggleSidebar,
    refreshResources,
    openTargetLogs,
    openPortForwardForTarget,
    togglePinTarget,
  } = useAppStore();

  const [query, setQuery] = useState("");
  const [onlyAbnormal, setOnlyAbnormal] = useState(false);

  const pods = resources?.allPods ?? [];

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    const list = pods.filter((p) => {
      const abnormal =
        p.readyContainers < p.totalContainers ||
        p.restartCount > 0 ||
        getPodAbnormalReason(p) !== null;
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
        getPodAbnormalReason(a) !== null;
      const bBad =
        b.readyContainers < b.totalContainers ||
        b.restartCount > 0 ||
        getPodAbnormalReason(b) !== null;
      if (aBad !== bBad) return aBad ? -1 : 1;
      return a.name.localeCompare(b.name);
    });
  }, [pods, query, onlyAbnormal]);

  const abnormalCount = useMemo(
    () =>
      pods.filter(
        (p) =>
          p.readyContainers < p.totalContainers ||
          p.restartCount > 0 ||
          getPodAbnormalReason(p) !== null,
      ).length,
    [pods],
  );

  return (
    <div className="flex min-w-0 flex-1 flex-col bg-[var(--bg-window)]">
      <header
        data-tauri-drag-region
        className={`flex h-12 shrink-0 items-center justify-between gap-4 border-b border-[var(--border-subtle)] bg-[var(--bg-surface)] pr-4 ${
          sidebarCollapsed ? "pl-[76px]" : "pl-5"
        }`}
      >
        <div className="flex min-w-0 items-center gap-2.5">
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
          <h1 className="text-[14px] font-semibold tracking-tight text-[var(--text-primary)]">
            Pods
          </h1>
          <span className="font-mono-log rounded-full bg-[var(--bg-window)] px-2 py-0.5 text-[11px] text-[var(--text-secondary)]">
            {pods.length}
          </span>
        </div>

        <div className="flex shrink-0 items-center gap-2">
          <div className="flex h-7 w-56 items-center rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-window)] px-2.5 focus-within:border-[var(--text-accent)]">
            <Search className="h-3.5 w-3.5 shrink-0 text-[var(--text-muted)]" />
            <input
              type="text"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder="筛选 Pod / 所属负载..."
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
              全部 ({pods.length})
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
              异常 ({abnormalCount})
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
            <span>刷新</span>
          </button>
        </div>
      </header>

      <div className="scroller flex-1 overflow-y-auto px-6 py-5">
        <div className="mx-auto max-w-6xl">
          {resources?.podsState.status === "forbidden" ? (
            <div className="flex items-start gap-2.5 rounded-2xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-5 text-xs text-[var(--status-warn)]">
              <ShieldAlert className="mt-0.5 h-4 w-4 shrink-0" />
              <div>
                <div className="font-medium">没有权限列出 Pods</div>
                <p className="mt-1 text-[11px] text-[var(--text-secondary)]">
                  {resources.podsState.data}
                </p>
              </div>
            </div>
          ) : filtered.length === 0 ? (
            <div className="rounded-2xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] py-16 text-center text-xs text-[var(--text-muted)]">
              {pods.length === 0
                ? "当前命名空间暂无 Pod"
                : "没有匹配当前筛选条件的 Pod"}
            </div>
          ) : (
            <div className="overflow-hidden rounded-2xl border border-[var(--border-subtle)] bg-[var(--bg-surface)]">
              <table className="w-full border-collapse text-left text-xs">
                <thead>
                  <tr className="border-b border-[var(--border-subtle)] bg-[var(--bg-window)]/60 text-[11px] font-medium text-[var(--text-muted)]">
                    <th className="min-w-[220px] max-w-[320px] py-2.5 pl-4 pr-3 font-medium">
                      Pod 名称
                    </th>
                    <th className="px-3 py-2.5 font-medium">所属负载</th>
                    <th className="w-36 px-3 py-2.5 font-medium">状态</th>
                    <th className="w-16 px-3 py-2.5 font-medium">重启</th>
                    <th className="px-3 py-2.5 font-medium">镜像与版本</th>
                    <th className="w-36 py-2.5 pl-3 pr-4 text-right font-medium">
                      快捷操作
                    </th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-[var(--border-subtle)]">
                  {filtered.map((pod) => {
                    const reason = getPodAbnormalReason(pod);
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
                        className="group cursor-pointer transition hover:bg-[var(--bg-hover)]/65"
                      >
                        <td className="py-3 pl-4 pr-3">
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
                            <span className="font-mono-log font-medium text-[var(--text-primary)]">
                              {pod.name}
                            </span>
                          </div>
                        </td>

                        <td className="px-3 py-3 text-[11px] text-[var(--text-secondary)]">
                          {pod.ownerKind && pod.ownerName
                            ? `${pod.ownerKind}/${pod.ownerName}`
                            : "独立 Pod"}
                        </td>

                        <td className="px-3 py-3">
                          <div className="flex items-center gap-1.5">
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

                        <td className="px-3 py-3">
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

                        <td className="max-w-[260px] px-3 py-3">
                          <div className="flex items-center gap-1.5 truncate">
                            <span
                              className="font-mono-log truncate text-[11px] text-[var(--text-secondary)]"
                              title={firstContainer?.image ?? "-"}
                            >
                              {shortImage(firstContainer?.image)}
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
                          className="py-2.5 pl-3 pr-4 text-right"
                          onClick={(e) => e.stopPropagation()}
                        >
                          <div className="inline-flex items-center justify-end gap-1">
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
                              className="inline-flex items-center gap-1 rounded-md border border-[var(--border-subtle)] bg-[var(--bg-window)] px-2 py-1 text-[11px] text-[var(--text-primary)] opacity-80 transition hover:border-[var(--text-accent)] hover:text-[var(--text-accent)] group-hover:opacity-100"
                            >
                              <ScrollText className="h-3 w-3" />
                              <span>日志</span>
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
                              className="inline-flex items-center gap-1 rounded-md border border-[var(--border-subtle)] bg-[var(--bg-window)] px-2 py-1 text-[11px] text-[var(--text-secondary)] opacity-0 transition hover:border-[var(--border-strong)] hover:text-[var(--text-primary)] group-hover:opacity-100"
                              title="端口转发到该 Pod"
                            >
                              <ArrowRightLeft className="h-3 w-3" />
                              <span>转发</span>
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
                                  ? "text-amber-500 opacity-100"
                                  : "text-[var(--text-muted)] opacity-0 hover:bg-[var(--bg-window)] hover:text-[var(--text-primary)] group-hover:opacity-100"
                              }`}
                              title={isPinned ? "取消星标" : "星标置顶"}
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
      </div>
    </div>
  );
}
