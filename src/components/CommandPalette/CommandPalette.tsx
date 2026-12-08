import { useEffect, useMemo, useRef, useState } from "react";
import { Box, CornerDownLeft, Globe, Loader2, Search, Server } from "lucide-react";
import { searchGlobalResources } from "../../api/tauri";
import { useI18n } from "../../i18n";
import { useAppStore } from "../../stores/appStore";
import type {
  ClusterSearchItem,
  ConnectedClusterInfo,
  SearchScope,
} from "../../types/k8s";

const KIND_BADGE_MAP: Record<string, string> = {
  Deployment: "text-[var(--text-accent)] bg-[var(--bg-selected)]",
  StatefulSet: "text-violet-600 dark:text-violet-400 bg-[var(--bg-window)]",
  Job: "text-[var(--status-warn)] bg-[var(--bg-window)]",
  Pod: "text-[var(--text-secondary)] bg-[var(--bg-window)]",
  Service: "text-sky-600 dark:text-sky-400 bg-[var(--bg-window)]",
  Node: "text-emerald-600 dark:text-emerald-400 bg-[var(--bg-window)]",
};

export function CommandPalette() {
  const { t } = useI18n();
  const {
    commandPaletteOpen,
    setCommandPaletteOpen,
    resources,
    selectedContext,
    selectedNamespace,
    preferences,
    openGlobalSearchItem,
  } = useAppStore();

  const dialogRef = useRef<HTMLDialogElement>(null);
  const inputRef = useRef<HTMLInputElement>(null);
  const [query, setQuery] = useState("");
  const [scope, setScope] = useState<SearchScope>("current_namespace");
  const [activeIndex, setActiveIndex] = useState(0);
  const [remoteItems, setRemoteItems] = useState<ClusterSearchItem[] | null>(null);
  const [connectedClusters, setConnectedClusters] = useState<
    ConnectedClusterInfo[]
  >([]);
  const [searching, setSearching] = useState(false);
  const reqRef = useRef(0);

  const activeSourceId = preferences?.activeKubeconfigId ?? 0;
  const activeClusterName =
    preferences?.kubeconfigs.find((k) => k.id === activeSourceId)?.name ??
    selectedContext;

  const localCandidates = useMemo<ClusterSearchItem[]>(() => {
    if (!resources) return [];
    const list: ClusterSearchItem[] = [];

    if (resources.deployments.status === "loaded") {
      for (const d of resources.deployments.data) {
        list.push({
          id: `local:deploy:${d.uid}`,
          sourceId: activeSourceId,
          clusterName: activeClusterName,
          context: selectedContext,
          namespace: selectedNamespace,
          kind: "Deployment",
          group: "apps",
          version: "v1",
          plural: "deployments",
          namespaced: true,
          name: d.name,
          subtitle: `${d.readyReplicas}/${d.desiredReplicas} 就绪 · ${d.pods.length} 个 Pod`,
          statusLevel: d.readyReplicas >= d.desiredReplicas ? "ok" : "warn",
          ip: null,
          labels: {},
        });
      }
    }
    if (resources.statefulsets.status === "loaded") {
      for (const s of resources.statefulsets.data) {
        list.push({
          id: `local:sts:${s.uid}`,
          sourceId: activeSourceId,
          clusterName: activeClusterName,
          context: selectedContext,
          namespace: selectedNamespace,
          kind: "StatefulSet",
          group: "apps",
          version: "v1",
          plural: "statefulsets",
          namespaced: true,
          name: s.name,
          subtitle: `${s.readyReplicas}/${s.desiredReplicas} 就绪 · ${s.pods.length} 个 Pod`,
          statusLevel: s.readyReplicas >= s.desiredReplicas ? "ok" : "warn",
          ip: null,
          labels: {},
        });
      }
    }
    if (resources.jobs.status === "loaded") {
      for (const j of resources.jobs.data) {
        list.push({
          id: `local:job:${j.uid}`,
          sourceId: activeSourceId,
          clusterName: activeClusterName,
          context: selectedContext,
          namespace: selectedNamespace,
          kind: "Job",
          group: "batch",
          version: "v1",
          plural: "jobs",
          namespaced: true,
          name: j.name,
          subtitle: `${j.pods.length} 个 Pod`,
          statusLevel: "neutral",
          ip: null,
          labels: {},
        });
      }
    }
    for (const p of resources.allPods) {
      list.push({
        id: `local:pod:${p.uid}`,
        sourceId: activeSourceId,
        clusterName: activeClusterName,
        context: selectedContext,
        namespace: selectedNamespace,
        kind: "Pod",
        group: "",
        version: "v1",
        plural: "pods",
        namespaced: true,
        name: p.name,
        subtitle: `${p.phase} · ${p.restartCount} 次重启`,
        statusLevel: p.readyContainers >= p.totalContainers ? "ok" : "warn",
        ip: p.podIp ?? null,
        labels: {},
      });
    }
    return list;
  }, [
    resources,
    activeSourceId,
    activeClusterName,
    selectedContext,
    selectedNamespace,
  ]);

  useEffect(() => {
    if (!commandPaletteOpen || !selectedContext) return;
    const reqId = ++reqRef.current;
    const timer = window.setTimeout(() => {
      setSearching(true);
      void searchGlobalResources({
        context: selectedContext,
        namespace: selectedNamespace || null,
        scope,
        query,
        limit: 60,
      })
        .then((res) => {
          if (reqId !== reqRef.current) return;
          setRemoteItems(res.items);
          setConnectedClusters(res.connectedClusters);
          setSearching(false);
        })
        .catch(() => {
          if (reqId !== reqRef.current) return;
          setRemoteItems(null);
          setSearching(false);
        });
    }, 150);
    return () => window.clearTimeout(timer);
  }, [commandPaletteOpen, selectedContext, selectedNamespace, scope, query]);

  const filtered = useMemo(() => {
    if (remoteItems !== null) {
      // 如果当前命名空间后端尚未同步，融合本地候选去重
      if (scope === "current_namespace" && remoteItems.length === 0) {
        const q = query.trim().toLowerCase();
        if (!q) return localCandidates.slice(0, 40);
        return localCandidates
          .filter(
            (c) =>
              c.name.toLowerCase().includes(q) ||
              c.kind.toLowerCase().includes(q) ||
              (c.ip && c.ip.toLowerCase().includes(q)),
          )
          .slice(0, 40);
      }
      return remoteItems;
    }
    const q = query.trim().toLowerCase();
    if (!q) return localCandidates.slice(0, 40);
    return localCandidates
      .filter(
        (c) =>
          c.name.toLowerCase().includes(q) ||
          c.kind.toLowerCase().includes(q) ||
          (c.ip && c.ip.toLowerCase().includes(q)),
      )
      .slice(0, 40);
  }, [remoteItems, localCandidates, scope, query]);

  useEffect(() => {
    setActiveIndex(0);
  }, [query, scope, commandPaletteOpen]);

  useEffect(() => {
    const dialog = dialogRef.current;
    if (!dialog) return;

    if (commandPaletteOpen) {
      if (!dialog.open) {
        dialog.showModal();
      }
      setQuery("");
      setActiveIndex(0);
      requestAnimationFrame(() => inputRef.current?.focus());
    } else if (dialog.open) {
      dialog.close();
    }
  }, [commandPaletteOpen]);

  const handleSelect = async (item: ClusterSearchItem) => {
    await openGlobalSearchItem(item);
  };

  const handleKeyDown = (e: React.KeyboardEvent) => {
    if (e.key === "ArrowDown") {
      e.preventDefault();
      setActiveIndex((idx) =>
        filtered.length === 0 ? 0 : (idx + 1) % filtered.length,
      );
    } else if (e.key === "ArrowUp") {
      e.preventDefault();
      setActiveIndex((idx) =>
        filtered.length === 0
          ? 0
          : (idx - 1 + filtered.length) % filtered.length,
      );
    } else if (e.key === "Enter" && filtered[activeIndex]) {
      e.preventDefault();
      void handleSelect(filtered[activeIndex]);
    }
  };

  const handlePointerDown = (e: React.PointerEvent<HTMLDialogElement>) => {
    const dialog = dialogRef.current;
    if (!dialog) return;
    const rect = dialog.getBoundingClientRect();
    const outside =
      e.clientX < rect.left ||
      e.clientX > rect.right ||
      e.clientY < rect.top ||
      e.clientY > rect.bottom;
    if (outside) {
      setCommandPaletteOpen(false);
    }
  };

  return (
    <dialog
      ref={dialogRef}
      aria-label={t("cmd.ariaLabel")}
      onClose={() => setCommandPaletteOpen(false)}
      onPointerDown={handlePointerDown}
      className="w-[640px] max-w-[94vw]"
    >
      <div className="flex flex-col" onKeyDown={handleKeyDown}>
        <div className="flex items-center gap-3 border-b border-[var(--border-subtle)] px-4 py-3">
          {searching ? (
            <Loader2 className="h-4 w-4 shrink-0 animate-spin text-[var(--text-accent)]" />
          ) : (
            <Search className="h-4 w-4 shrink-0 text-[var(--text-accent)]" />
          )}
          <input
            ref={inputRef}
            type="text"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder={t("cmd.placeholder", {
              context: selectedContext || "-",
              namespace: selectedNamespace || "-",
            })}
            className="min-w-0 flex-1 bg-transparent text-sm text-[var(--text-primary)] outline-none placeholder:text-[var(--text-muted)]"
          />
          <span className="kbd-chip">Esc</span>
        </div>

        {/* 搜索范围切换 */}
        <div className="flex flex-wrap items-center justify-between gap-2 border-b border-[var(--border-subtle)] bg-[var(--bg-window)]/60 px-4 py-2">
          <div className="inline-flex rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-0.5 text-[11px]">
            {(
              [
                ["current_namespace", t("cmd.scope.namespace")],
                ["current_cluster", t("cmd.scope.cluster")],
                [
                  "connected_clusters",
                  t("cmd.scope.connected", {
                    count: Math.max(1, connectedClusters.length),
                  }),
                ],
              ] as const
            ).map(([key, label]) => (
              <button
                key={key}
                type="button"
                onClick={() => setScope(key)}
                className={`rounded-md px-2.5 py-1 font-medium transition ${
                  scope === key
                    ? "bg-[var(--bg-selected)] text-[var(--text-accent)]"
                    : "text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
                }`}
              >
                {label}
              </button>
            ))}
          </div>

          {scope === "connected_clusters" && (
            <span className="inline-flex items-center gap-1 text-[10px] text-[var(--text-muted)]">
              <Globe className="h-3 w-3" />
              {t("cmd.scope.connectedHint")}
            </span>
          )}
        </div>

        <div className="scroller max-h-[360px] overflow-y-auto p-2">
          {filtered.length === 0 ? (
            <div className="py-12 text-center text-xs text-[var(--text-muted)]">
              {t("cmd.empty")}
            </div>
          ) : (
            filtered.map((item, idx) => {
              const active = idx === activeIndex;
              return (
                <button
                  key={item.id}
                  type="button"
                  onMouseEnter={() => setActiveIndex(idx)}
                  onClick={() => void handleSelect(item)}
                  className={`flex w-full items-center justify-between rounded-xl px-3 py-2 text-left transition ${
                    active
                      ? "bg-[var(--bg-selected)] text-[var(--text-accent)]"
                      : "text-[var(--text-primary)] hover:bg-[var(--bg-hover)]"
                  }`}
                >
                  <div className="flex min-w-0 items-center gap-2.5">
                    <Box className="h-4 w-4 shrink-0 opacity-65" />
                    <div className="min-w-0">
                      <div
                        className="truncate text-[13px] font-medium"
                        title={item.name}
                      >
                        {item.name}
                      </div>
                      <div
                        className="truncate text-[11px] text-[var(--text-secondary)]"
                        title={item.subtitle}
                      >
                        {item.subtitle}
                      </div>
                    </div>
                  </div>
                  <div className="ml-3 flex shrink-0 items-center gap-1.5">
                    {scope === "connected_clusters" && (
                      <span className="inline-flex items-center gap-1 rounded bg-[var(--bg-window)] px-1.5 py-0.5 text-[10px] text-[var(--text-muted)]">
                        <Server className="h-2.5 w-2.5" />
                        {item.clusterName}
                      </span>
                    )}
                    {item.namespace && scope !== "current_namespace" && (
                      <span className="rounded bg-[var(--bg-window)] px-1.5 py-0.5 text-[10px] text-[var(--text-muted)]">
                        {item.namespace}
                      </span>
                    )}
                    <span
                      className={`rounded-md px-2 py-0.5 text-[10px] font-medium ${
                        KIND_BADGE_MAP[item.kind] ??
                        "bg-[var(--bg-window)] text-[var(--text-secondary)]"
                      }`}
                    >
                      {item.kind}
                    </span>
                    {active && <CornerDownLeft className="h-3.5 w-3.5 opacity-70" />}
                  </div>
                </button>
              );
            })
          )}
        </div>

        <div className="flex items-center justify-between border-t border-[var(--border-subtle)] bg-[var(--bg-window)] px-4 py-2 text-[11px] text-[var(--text-muted)]">
          <div className="flex items-center gap-3">
            <span className="inline-flex items-center gap-1">
              <span className="kbd-chip">↑↓</span> {t("cmd.selectHint")}
            </span>
            <span className="inline-flex items-center gap-1">
              <span className="kbd-chip">↵</span> {t("cmd.openLogsHint")}
            </span>
          </div>
          <span>{t("cmd.totalCount", { count: filtered.length })}</span>
        </div>
      </div>
    </dialog>
  );
}
