import { useMemo, useState } from "react";
import {
  AlertCircle,
  Box,
  Layers,
  PanelLeftClose,
  Plus,
  RefreshCw,
  Search,
  Server,
  Star,
} from "lucide-react";
import { useAppStore } from "../../stores/appStore";
import type { PodItem, WorkloadItem, WorkloadKind } from "../../types/k8s";
import { BrandIcon } from "../ui/BrandIcon";
import { SelectMenu } from "../ui/SelectMenu";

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
    toggleSidebar,
    selectContext,
    selectNamespace,
    addManualNamespace,
    refreshResources,
    setSidebarFilter,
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

  const isPinned = (kind: WorkloadKind, name: string) =>
    pinnedTargets.some(
      (p) =>
        p.context === selectedContext &&
        p.namespace === selectedNamespace &&
        p.kind === kind &&
        p.name === name,
    );

  const contextOptions = useMemo(
    () =>
      contexts.map((c) => ({
        value: c.name,
        label: c.name,
        hint: c.defaultNamespace ?? undefined,
      })),
    [contexts],
  );

  const namespaceOptions = useMemo(
    () => namespaces.map((ns) => ({ value: ns, label: ns })),
    [namespaces],
  );

  return (
    <aside className="flex h-full w-64 shrink-0 flex-col border-r border-[var(--border-subtle)] bg-[var(--bg-sidebar)] select-none">
      {/* macOS 交通灯安全区 + 品牌与收起侧栏 */}
      <div
        data-tauri-drag-region
        className="flex h-11 shrink-0 items-center justify-between pl-20 pr-2.5"
      >
        <div className="flex items-center gap-1.5 text-[var(--text-primary)]">
          <BrandIcon className="h-4 w-4 text-[var(--text-accent)]" />
          <span className="text-xs font-semibold tracking-tight">PodEcho</span>
        </div>
        <button
          type="button"
          onClick={toggleSidebar}
          className="rounded-lg p-1 text-[var(--text-muted)] transition hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
          title="收起侧栏 (⌘B)"
        >
          <PanelLeftClose className="h-3.5 w-3.5" />
        </button>
      </div>

      {/* 集群与命名空间一体化切换区 */}
      <div className="space-y-2 border-b border-[var(--border-subtle)] px-2.5 pb-2.5">
        <div className="space-y-1.5 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-window)] p-2">
          <SelectMenu
            value={selectedContext}
            options={contextOptions}
            onChange={(val) => void selectContext(val)}
            placeholder="选择集群 Context"
            icon={<Server className="h-3 w-3" />}
            title="切换远程集群 Context"
          />

          <div className="flex items-center gap-1">
            <SelectMenu
              value={selectedNamespace}
              options={namespaceOptions}
              onChange={(val) => void selectNamespace(val)}
              placeholder="选择命名空间"
              icon={<Layers className="h-3 w-3" />}
              className="min-w-0 flex-1"
              title="切换命名空间"
            />
            <button
              type="button"
              onClick={() => setAddingNs((v) => !v)}
              className={`flex h-7 w-7 shrink-0 items-center justify-center rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-surface)] text-[var(--text-muted)] transition hover:border-[var(--border-strong)] hover:text-[var(--text-primary)] ${
                addingNs ? "border-[var(--text-accent)] text-[var(--text-accent)]" : ""
              }`}
              title="手动添加有权限的命名空间"
            >
              <Plus className="h-3.5 w-3.5" />
            </button>
            <button
              type="button"
              onClick={() => void refreshResources()}
              className="flex h-7 w-7 shrink-0 items-center justify-center rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-surface)] text-[var(--text-muted)] transition hover:border-[var(--border-strong)] hover:text-[var(--text-primary)]"
              title="刷新资源列表"
            >
              <RefreshCw
                className={`h-3.5 w-3.5 ${loadingResources ? "animate-spin" : ""}`}
              />
            </button>
          </div>

          {addingNs && (
            <form onSubmit={handleAddNamespace} className="flex gap-1 pt-0.5">
              <input
                type="text"
                value={manualNs}
                onChange={(e) => setManualNs(e.target.value)}
                placeholder="输入命名空间名称..."
                autoFocus
                className="min-w-0 flex-1 rounded-lg border border-[var(--border-strong)] bg-[var(--bg-surface)] px-2 py-1 text-xs outline-none focus:border-[var(--text-accent)]"
              />
              <button
                type="submit"
                className="rounded-lg bg-[var(--text-accent)] px-2.5 py-1 text-xs font-medium text-white hover:opacity-90"
              >
                添加
              </button>
            </form>
          )}

          {namespacesRestricted && namespaceWarning && (
            <p className="px-0.5 text-[11px] leading-snug text-[var(--status-warn)]">
              {namespaceWarning}
            </p>
          )}
        </div>

        {/* 极简过滤框 */}
        <div className="relative">
          <Search className="pointer-events-none absolute left-2.5 top-2 h-3.5 w-3.5 text-[var(--text-muted)]" />
          <input
            type="text"
            value={sidebarFilter}
            onChange={(e) => setSidebarFilter(e.target.value)}
            placeholder="过滤服务或 Pod..."
            className="h-7.5 w-full rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-surface)] pl-8 pr-2.5 text-xs text-[var(--text-primary)] outline-none transition placeholder:text-[var(--text-muted)] focus:border-[var(--text-accent)]"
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

      {/* 扁平化资源列表 */}
      <div className="scroller flex-1 space-y-4 overflow-y-auto px-2 py-2.5">
        {pinnedTargets.length > 0 && (
          <div>
            <div className="mb-1 flex items-center gap-1.5 px-2 text-[10px] font-semibold uppercase tracking-wider text-[var(--text-muted)]">
              <Star className="h-2.5 w-2.5 fill-amber-500 text-amber-500" />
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
                    className={`group flex items-center justify-between rounded-lg px-2 py-1.5 text-xs transition ${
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
          <div className="px-2 py-8 text-center text-xs text-[var(--text-muted)]">
            正在发现资源...
          </div>
        )}

        {deployments.length > 0 && (
          <ResourceSection
            title="Deployments"
            items={deployments}
            isSelected={(item) => isTargetSelected(item.kind, item.name)}
            isPinned={(item) => isPinned(item.kind, item.name)}
            onTogglePin={(item) =>
              void togglePinTarget({
                context: selectedContext,
                namespace: selectedNamespace,
                kind: item.kind,
                name: item.name,
              })
            }
            onSelect={(item) =>
              void openTargetLogs({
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
            isPinned={(item) => isPinned(item.kind, item.name)}
            onTogglePin={(item) =>
              void togglePinTarget({
                context: selectedContext,
                namespace: selectedNamespace,
                kind: item.kind,
                name: item.name,
              })
            }
            onSelect={(item) =>
              void openTargetLogs({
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
            isPinned={(item) => isPinned(item.kind, item.name)}
            onTogglePin={(item) =>
              void togglePinTarget({
                context: selectedContext,
                namespace: selectedNamespace,
                kind: item.kind,
                name: item.name,
              })
            }
            onSelect={(item) =>
              void openTargetLogs({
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
            <div className="mb-1 px-2 text-[10px] font-semibold uppercase tracking-wider text-[var(--text-muted)]">
              {resources?.replicasetsForbidden ? "Pods" : "独立 Pods"}
            </div>
            <div className="space-y-0.5">
              {standalonePods.map((pod) => {
                const active = isTargetSelected("Pod", pod.name);
                const pinned = isPinned("Pod", pod.name);
                return (
                  <div
                    key={pod.uid}
                    className={`group flex items-center justify-between rounded-lg px-2 py-1.5 text-xs transition ${
                      active
                        ? "bg-[var(--bg-selected)] font-medium text-[var(--text-accent)]"
                        : "text-[var(--text-primary)] hover:bg-[var(--bg-hover)]"
                    }`}
                  >
                    <button
                      type="button"
                      onClick={() =>
                        void openTargetLogs({
                          uid: pod.uid,
                          kind: "Pod",
                          name: pod.name,
                          pods: [pod],
                          relatedUids: [pod.uid],
                          podName: pod.name,
                        })
                      }
                      className="flex min-w-0 flex-1 items-center gap-1.5 text-left"
                    >
                      <Box className="h-3.5 w-3.5 shrink-0 opacity-65" />
                      <span className="truncate">{pod.name}</span>
                    </button>
                    <div className="ml-2 flex shrink-0 items-center gap-1">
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
                        className={`rounded p-0.5 transition ${
                          pinned
                            ? "text-amber-500 opacity-100"
                            : "text-[var(--text-muted)] opacity-0 group-hover:opacity-100 hover:text-[var(--text-primary)]"
                        }`}
                        title={pinned ? "取消置顶" : "星标置顶"}
                      >
                        <Star
                          className={`h-3 w-3 ${pinned ? "fill-current" : ""}`}
                        />
                      </button>
                      <span className="font-mono-log text-[11px] text-[var(--text-muted)]">
                        {pod.readyContainers}/{pod.totalContainers}
                      </span>
                    </div>
                  </div>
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
  isPinned,
  onTogglePin,
  onSelect,
}: {
  title: string;
  items: WorkloadItem[];
  isSelected: (item: WorkloadItem) => boolean;
  isPinned: (item: WorkloadItem) => boolean;
  onTogglePin: (item: WorkloadItem) => void;
  onSelect: (item: WorkloadItem) => void;
}) {
  return (
    <div>
      <div className="mb-1 px-2 text-[10px] font-semibold uppercase tracking-wider text-[var(--text-muted)]">
        {title}
      </div>
      <div className="space-y-0.5">
        {items.map((item) => {
          const active = isSelected(item);
          const pinned = isPinned(item);
          const hasPods = item.pods.length > 0;
          const healthy =
            item.desiredReplicas > 0 &&
            item.readyReplicas >= item.desiredReplicas;
          return (
            <div
              key={item.uid}
              className={`group flex items-center justify-between rounded-lg px-2 py-1.5 text-xs transition ${
                active
                  ? "bg-[var(--bg-selected)] font-medium text-[var(--text-accent)]"
                  : hasPods
                    ? "text-[var(--text-primary)] hover:bg-[var(--bg-hover)]"
                    : "cursor-not-allowed text-[var(--text-muted)] opacity-55"
              }`}
            >
              <button
                type="button"
                disabled={!hasPods}
                onClick={() => onSelect(item)}
                className="flex min-w-0 flex-1 items-center gap-2 text-left disabled:cursor-not-allowed"
                title={hasPods ? item.name : `${item.name}（当前无关联 Pod）`}
              >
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
              </button>

              <div className="ml-2 flex shrink-0 items-center gap-1">
                {hasPods && (
                  <button
                    type="button"
                    onClick={() => onTogglePin(item)}
                    className={`rounded p-0.5 transition ${
                      pinned
                        ? "text-amber-500 opacity-100"
                        : "text-[var(--text-muted)] opacity-0 group-hover:opacity-100 hover:text-[var(--text-primary)]"
                    }`}
                    title={pinned ? "取消置顶" : "星标置顶"}
                  >
                    <Star
                      className={`h-3 w-3 ${pinned ? "fill-current" : ""}`}
                    />
                  </button>
                )}
                <span className="font-mono-log text-[11px] text-[var(--text-muted)]">
                  {item.readyReplicas}/{item.desiredReplicas}
                </span>
              </div>
            </div>
          );
        })}
      </div>
    </div>
  );
}
