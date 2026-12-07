import { useMemo, useState } from "react";
import {
  AlertCircle,
  Box,
  Layers,
  Plus,
  RefreshCw,
  Search,
  Server,
  Star,
} from "lucide-react";
import { useAppStore } from "../../stores/appStore";
import type { PodItem, WorkloadItem, WorkloadKind } from "../../types/k8s";

export function Sidebar() {
  const {
    contexts,
    selectedContext,
    namespaces,
    namespacesRestricted,
    namespaceWarning,
    selectedNamespace,
    resources,
    loadingResources,
    sidebarFilter,
    selectedTarget,
    pinnedTargets,
    selectContext,
    selectNamespace,
    addManualNamespace,
    refreshResources,
    setSidebarFilter,
    setCommandPaletteOpen,
    openTargetLogs,
    openPinnedTarget,
    togglePinTarget,
  } = useAppStore();

  const [addingNs, setAddingNs] = useState(false);
  const [manualNs, setManualNs] = useState("");

  const filterLower = sidebarFilter.trim().toLowerCase();

  const filterWorkloads = (items: WorkloadItem[]) =>
    filterLower
      ? items.filter(
          (w) =>
            w.name.toLowerCase().includes(filterLower) ||
            w.pods.some((p) => p.name.toLowerCase().includes(filterLower)),
        )
      : items;

  const filterPods = (items: PodItem[]) =>
    filterLower
      ? items.filter((p) => p.name.toLowerCase().includes(filterLower))
      : items;

  const deployments = useMemo(
    () =>
      resources?.deployments.status === "loaded"
        ? filterWorkloads(resources.deployments.data)
        : [],
    [resources, filterLower],
  );
  const statefulsets = useMemo(
    () =>
      resources?.statefulsets.status === "loaded"
        ? filterWorkloads(resources.statefulsets.data)
        : [],
    [resources, filterLower],
  );
  const jobs = useMemo(
    () =>
      resources?.jobs.status === "loaded"
        ? filterWorkloads(resources.jobs.data)
        : [],
    [resources, filterLower],
  );
  const standalonePods = useMemo(
    () => (resources ? filterPods(resources.standalonePods) : []),
    [resources, filterLower],
  );

  const handleAddNamespace = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!manualNs.trim()) return;
    await addManualNamespace(manualNs);
    setManualNs("");
    setAddingNs(false);
  };

  const isTargetSelected = (kind: WorkloadKind, name: string) =>
    selectedTarget?.kind === kind && selectedTarget?.name === name;

  return (
    <aside className="flex h-full w-72 shrink-0 flex-col border-r border-[var(--border-subtle)] bg-[var(--bg-sidebar)] select-none">
      {/* macOS Overlay 标题栏安全区与快速搜索入口 */}
      <div
        data-tauri-drag-region
        className="flex h-11 items-center justify-between pl-20 pr-3 pt-1"
      >
        <span className="text-xs font-semibold tracking-wide text-[var(--text-secondary)]">
          PodEcho
        </span>
        <button
          type="button"
          onClick={() => setCommandPaletteOpen(true)}
          className="flex items-center gap-1.5 rounded-md border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-2 py-0.5 text-xs text-[var(--text-secondary)] hover:border-[var(--border-strong)] hover:text-[var(--text-primary)]"
          title="快速查找资源 (⌘K)"
        >
          <Search className="h-3 w-3" />
          <span>⌘K</span>
        </button>
      </div>

      {/* 集群与命名空间选择区 */}
      <div className="space-y-2 border-b border-[var(--border-subtle)] px-3 pb-3 pt-1">
        <div>
          <label className="mb-1 flex items-center gap-1 text-[11px] font-medium text-[var(--text-muted)]">
            <Server className="h-3 w-3" />
            集群 Context
          </label>
          <select
            value={selectedContext}
            onChange={(e) => selectContext(e.target.value)}
            className="w-full rounded-md border border-[var(--border-strong)] bg-[var(--bg-surface)] px-2 py-1 text-xs text-[var(--text-primary)] outline-none focus:border-[var(--text-accent)]"
          >
            {contexts.map((ctx) => (
              <option key={ctx.name} value={ctx.name}>
                {ctx.name}
              </option>
            ))}
          </select>
        </div>

        <div>
          <div className="mb-1 flex items-center justify-between">
            <label className="flex items-center gap-1 text-[11px] font-medium text-[var(--text-muted)]">
              <Layers className="h-3 w-3" />
              命名空间
            </label>
            <div className="flex items-center gap-1">
              <button
                type="button"
                onClick={() => setAddingNs((v) => !v)}
                className="rounded p-0.5 text-[var(--text-muted)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
                title="手动添加有权限的命名空间"
              >
                <Plus className="h-3.5 w-3.5" />
              </button>
              <button
                type="button"
                onClick={() => refreshResources()}
                className="rounded p-0.5 text-[var(--text-muted)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
                title="刷新当前命名空间资源"
              >
                <RefreshCw
                  className={`h-3.5 w-3.5 ${loadingResources ? "animate-spin" : ""}`}
                />
              </button>
            </div>
          </div>

          <select
            value={selectedNamespace}
            onChange={(e) => selectNamespace(e.target.value)}
            className="w-full rounded-md border border-[var(--border-strong)] bg-[var(--bg-surface)] px-2 py-1 text-xs text-[var(--text-primary)] outline-none focus:border-[var(--text-accent)]"
          >
            {namespaces.map((ns) => (
              <option key={ns} value={ns}>
                {ns}
              </option>
            ))}
          </select>

          {addingNs && (
            <form onSubmit={handleAddNamespace} className="mt-1.5 flex gap-1">
              <input
                type="text"
                value={manualNs}
                onChange={(e) => setManualNs(e.target.value)}
                placeholder="输入命名空间..."
                autoFocus
                className="min-w-0 flex-1 rounded border border-[var(--border-strong)] bg-[var(--bg-surface)] px-2 py-1 text-xs outline-none focus:border-[var(--text-accent)]"
              />
              <button
                type="submit"
                className="rounded bg-[var(--text-accent)] px-2 py-1 text-xs text-white"
              >
                确定
              </button>
            </form>
          )}

          {namespacesRestricted && namespaceWarning && (
            <p className="mt-1 text-[11px] leading-snug text-[var(--status-warn)]">
              {namespaceWarning}
            </p>
          )}
        </div>

        {/* 资源名称过滤 */}
        <div className="relative">
          <Search className="pointer-events-none absolute left-2 top-2 h-3.5 w-3.5 text-[var(--text-muted)]" />
          <input
            type="text"
            value={sidebarFilter}
            onChange={(e) => setSidebarFilter(e.target.value)}
            placeholder="过滤服务或 Pod 名称..."
            className="w-full rounded-md border border-[var(--border-subtle)] bg-[var(--bg-surface)] py-1 pl-7 pr-2 text-xs text-[var(--text-primary)] outline-none focus:border-[var(--text-accent)]"
          />
        </div>
      </div>

      {/* 按资源独立降级提示 */}
      {resources && resources.warnings.length > 0 && (
        <div className="space-y-1 border-b border-[var(--border-subtle)] bg-[var(--bg-window)] px-3 py-2">
          {resources.warnings.map((w, idx) => (
            <div
              key={idx}
              className="flex items-start gap-1.5 text-[11px] leading-snug text-[var(--status-warn)]"
            >
              <AlertCircle className="mt-0.5 h-3 w-3 shrink-0" />
              <span>{w}</span>
            </div>
          ))}
        </div>
      )}

      {/* 资源列表 */}
      <div className="scroller flex-1 overflow-y-auto px-2 py-2 space-y-4">
        {pinnedTargets.length > 0 && (
          <div>
            <div className="mb-1 flex items-center gap-1 px-2 text-[11px] font-medium uppercase tracking-wider text-[var(--text-muted)]">
              <Star className="h-3 w-3 text-amber-500" />
              <span>星标置顶</span>
            </div>
            <div className="space-y-0.5">
              {pinnedTargets.map((pin) => {
                const active =
                  pin.context === selectedContext &&
                  pin.namespace === selectedNamespace &&
                  selectedTarget?.kind === pin.kind &&
                  selectedTarget?.name === pin.name;
                return (
                  <div
                    key={`${pin.context}/${pin.namespace}/${pin.kind}/${pin.name}`}
                    className={`group flex items-center justify-between rounded-md px-2 py-1 text-xs transition ${
                      active
                        ? "bg-[var(--bg-selected)] font-medium text-[var(--text-accent)]"
                        : "text-[var(--text-primary)] hover:bg-[var(--bg-hover)]"
                    }`}
                  >
                    <button
                      type="button"
                      onClick={() => void openPinnedTarget(pin)}
                      className="min-w-0 flex-1 text-left"
                      title={`${pin.context} / ${pin.namespace} / ${pin.kind} ${pin.name}`}
                    >
                      <div className="truncate">{pin.name}</div>
                      {(pin.context !== selectedContext ||
                        pin.namespace !== selectedNamespace) && (
                        <div className="truncate text-[10px] text-[var(--text-muted)]">
                          {pin.context}/{pin.namespace}
                        </div>
                      )}
                    </button>
                    <button
                      type="button"
                      onClick={() => void togglePinTarget(pin)}
                      className="ml-1 shrink-0 rounded p-0.5 text-amber-500 opacity-0 transition group-hover:opacity-100"
                      title="取消置顶"
                    >
                      <Star className="h-3 w-3 fill-current" />
                    </button>
                  </div>
                );
              })}
            </div>
          </div>
        )}

        {!resources && loadingResources && (
          <div className="px-2 py-6 text-center text-xs text-[var(--text-muted)]">
            正在发现资源...
          </div>
        )}

        {deployments.length > 0 && (
          <ResourceSection
            title="Deployments"
            items={deployments}
            isSelected={(item) => isTargetSelected(item.kind, item.name)}
            onSelect={(item) =>
              openTargetLogs({
                uid: item.uid,
                kind: item.kind,
                name: item.name,
                pods: item.pods,
                relatedUids: item.relatedUids,
                desiredReplicas: item.desiredReplicas,
                readyReplicas: item.readyReplicas,
              })
            }
          />
        )}

        {statefulsets.length > 0 && (
          <ResourceSection
            title="StatefulSets"
            items={statefulsets}
            isSelected={(item) => isTargetSelected(item.kind, item.name)}
            onSelect={(item) =>
              openTargetLogs({
                uid: item.uid,
                kind: item.kind,
                name: item.name,
                pods: item.pods,
                relatedUids: item.relatedUids,
                desiredReplicas: item.desiredReplicas,
                readyReplicas: item.readyReplicas,
              })
            }
          />
        )}

        {jobs.length > 0 && (
          <ResourceSection
            title="Jobs"
            items={jobs}
            isSelected={(item) => isTargetSelected(item.kind, item.name)}
            onSelect={(item) =>
              openTargetLogs({
                uid: item.uid,
                kind: item.kind,
                name: item.name,
                pods: item.pods,
                relatedUids: item.relatedUids,
                desiredReplicas: item.desiredReplicas,
                readyReplicas: item.readyReplicas,
              })
            }
          />
        )}

        {standalonePods.length > 0 && (
          <div>
            <div className="mb-1 px-2 text-[11px] font-medium uppercase tracking-wider text-[var(--text-muted)]">
              {resources?.replicasetsForbidden ? "Pods" : "独立 Pods"}
            </div>
            <div className="space-y-0.5">
              {standalonePods.map((pod) => {
                const active = isTargetSelected("Pod", pod.name);
                return (
                  <button
                    key={pod.uid}
                    type="button"
                    onClick={() =>
                      openTargetLogs({
                        uid: pod.uid,
                        kind: "Pod",
                        name: pod.name,
                        pods: [pod],
                        relatedUids: [pod.uid],
                        podName: pod.name,
                      })
                    }
                    className={`flex w-full items-center justify-between rounded-md px-2 py-1.5 text-left text-xs transition ${
                      active
                        ? "bg-[var(--bg-selected)] font-medium text-[var(--text-accent)]"
                        : "text-[var(--text-primary)] hover:bg-[var(--bg-hover)]"
                    }`}
                  >
                    <span className="flex min-w-0 items-center gap-1.5">
                      <Box className="h-3.5 w-3.5 shrink-0 opacity-70" />
                      <span className="truncate">{pod.name}</span>
                    </span>
                    <span className="ml-2 shrink-0 text-[11px] text-[var(--text-muted)]">
                      {pod.readyContainers}/{pod.totalContainers}
                    </span>
                  </button>
                );
              })}
            </div>
          </div>
        )}
      </div>
    </aside>
  );
}

function ResourceSection({
  title,
  items,
  isSelected,
  onSelect,
}: {
  title: string;
  items: WorkloadItem[];
  isSelected: (item: WorkloadItem) => boolean;
  onSelect: (item: WorkloadItem) => void;
}) {
  return (
    <div>
      <div className="mb-1 px-2 text-[11px] font-medium uppercase tracking-wider text-[var(--text-muted)]">
        {title}
      </div>
      <div className="space-y-0.5">
        {items.map((item) => {
          const active = isSelected(item);
          const hasPods = item.pods.length > 0;
          const healthy =
            item.desiredReplicas > 0 && item.readyReplicas >= item.desiredReplicas;
          return (
            <button
              key={item.uid}
              type="button"
              disabled={!hasPods}
              onClick={() => onSelect(item)}
              className={`flex w-full items-center justify-between rounded-md px-2 py-1.5 text-left text-xs transition ${
                active
                  ? "bg-[var(--bg-selected)] font-medium text-[var(--text-accent)]"
                  : hasPods
                    ? "text-[var(--text-primary)] hover:bg-[var(--bg-hover)]"
                    : "cursor-not-allowed text-[var(--text-muted)] opacity-60"
              }`}
              title={hasPods ? item.name : `${item.name}（当前无关联 Pod）`}
            >
              <span className="flex min-w-0 items-center gap-1.5">
                <span
                  className={`h-1.5 w-1.5 shrink-0 rounded-full ${
                    healthy
                      ? "bg-[var(--status-ok)]"
                      : hasPods
                        ? "bg-[var(--status-warn)]"
                        : "bg-[var(--text-muted)]"
                  }`}
                />
                <span className="truncate">{item.name}</span>
              </span>
              <span className="ml-2 shrink-0 text-[11px] text-[var(--text-muted)]">
                {item.readyReplicas}/{item.desiredReplicas}
              </span>
            </button>
          );
        })}
      </div>
    </div>
  );
}
