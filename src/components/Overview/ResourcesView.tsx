import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  AlertTriangle,
  ArrowLeft,
  Blocks,
  ChevronDown,
  ChevronRight,
  Copy,
  Eye,
  EyeOff,
  FileCode2,
  FileText,
  PanelLeftOpen,
  Radio,
  RefreshCw,
  Search,
  Sparkles,
  X,
} from "lucide-react";
import {
  describeDynamicResource,
  getDynamicResourceYaml,
  listDynamicResources,
  startDynamicWatch,
  stopDynamicWatch,
} from "../../api/tauri";
import { useI18n } from "../../i18n";
import { isMacOS } from "../../utils/platform";
import { useAppStore } from "../../stores/appStore";
import {
  formatCpuMillicores,
  formatKubectlError,
  formatMemoryBytes,
  type ApiResourceDescriptor,
  type DynamicResourceListResult,
  type DynamicResourceRow,
  type KubectlError,
  type ResourceCategory,
  type ResourceDescribeResult,
  type ResourceYamlResult,
  type WatchState,
} from "../../types/k8s";

const CATEGORY_ORDER: ResourceCategory[] = [
  "workloads",
  "network",
  "config_storage",
  "cluster",
  "custom",
];

const STATUS_DOT: Record<string, string> = {
  ok: "bg-[var(--status-ok)]",
  warn: "bg-[var(--status-warn)]",
  danger: "bg-[var(--status-danger)]",
  neutral: "bg-[var(--text-muted)]",
};

export function ResourcesView() {
  const { t } = useI18n();
  const {
    selectedContext,
    selectedNamespace,
    preferences,
    sidebarCollapsed,
    discovery,
    loadingDiscovery,
    discoveryError,
    selectedResourceId,
    pendingResourceDetail,
    nodeMetrics,
    toggleSidebar,
    loadDiscovery,
    loadNodeMetrics,
    setSelectedResourceId,
    clearPendingResourceDetail,
    copyTextToClipboard,
  } = useAppStore();

  const activeProfile = useMemo(
    () =>
      preferences?.kubeconfigs.find(
        (k) => k.id === preferences.activeKubeconfigId,
      ) ?? null,
    [preferences],
  );

  const [catalogFilter, setCatalogFilter] = useState("");
  const [collapsedCats, setCollapsedCats] = useState<Record<string, boolean>>({});
  const [allNamespaces, setAllNamespaces] = useState(false);
  const [rowFilter, setRowFilter] = useState("");
  const [listResult, setListResult] = useState<DynamicResourceListResult | null>(
    null,
  );
  const [loadingList, setLoadingList] = useState(false);
  const [listError, setListError] = useState<KubectlError | null>(null);
  const [watchState, setWatchState] = useState<WatchState | "idle">("idle");

  // 详情下钻状态
  const [selectedRow, setSelectedRow] = useState<DynamicResourceRow | null>(null);
  const [detailTab, setDetailTab] = useState<"yaml" | "describe">("yaml");
  const [yamlResult, setYamlResult] = useState<ResourceYamlResult | null>(null);
  const [describeResult, setDescribeResult] =
    useState<ResourceDescribeResult | null>(null);
  const [loadingDetail, setLoadingDetail] = useState(false);
  const [detailError, setDetailError] = useState<string | null>(null);
  const [revealSecrets, setRevealSecrets] = useState(false);
  const [hideManagedFields, setHideManagedFields] = useState(true);
  const [yamlSearch, setYamlSearch] = useState("");

  const listReqRef = useRef(0);
  const detailReqRef = useRef(0);
  const usesServerTable = useRef(false);

  // 初始化加载 API Discovery
  useEffect(() => {
    if (selectedContext && !discovery && !loadingDiscovery && !discoveryError) {
      void loadDiscovery(false);
    }
  }, [selectedContext, discovery, loadingDiscovery, discoveryError, loadDiscovery]);

  // 自动选中默认资源（优先 Node 或第一个 featured）
  const activeDescriptor = useMemo<ApiResourceDescriptor | null>(() => {
    if (!discovery?.resources.length) return null;
    if (selectedResourceId) {
      const matched = discovery.resources.find((r) => r.id === selectedResourceId);
      if (matched) return matched;
    }
    return (
      discovery.resources.find((r) => r.isFeatured) ?? discovery.resources[0]
    );
  }, [discovery, selectedResourceId]);

  useEffect(() => {
    if (activeDescriptor && activeDescriptor.id !== selectedResourceId) {
      setSelectedResourceId(activeDescriptor.id);
    }
  }, [activeDescriptor, selectedResourceId, setSelectedResourceId]);

  const effectiveNamespace = useMemo(() => {
    if (!activeDescriptor?.namespaced || allNamespaces) return null;
    return selectedNamespace || null;
  }, [activeDescriptor, allNamespaces, selectedNamespace]);

  const fetchList = useCallback(
    async (background = false) => {
      if (!selectedContext || !activeDescriptor) return;
      const reqId = ++listReqRef.current;
      if (!background) {
        setLoadingList(true);
        setListError(null);
      }
      try {
        const res = await listDynamicResources(
          selectedContext,
          activeDescriptor,
          effectiveNamespace,
        );
        if (reqId !== listReqRef.current) return;
        usesServerTable.current = res.usedServerTable;
        setListResult(res);
        setLoadingList(false);
        setListError(null);

        if (activeDescriptor.id === "core/v1/nodes") {
          void loadNodeMetrics(selectedContext);
        }
      } catch (err) {
        if (reqId !== listReqRef.current) return;
        setLoadingList(false);
        setListError(
          typeof err === "object" && err !== null && "kind" in err
            ? (err as KubectlError)
            : { kind: "command_failed", exit_code: null, detail: String(err) },
        );
      }
    },
    [selectedContext, activeDescriptor, effectiveNamespace, loadNodeMetrics],
  );

  // 切换资源类型或命名空间范围时拉取列表 + 启动 Watch
  useEffect(() => {
    if (!selectedContext || !activeDescriptor) return;
    usesServerTable.current = false;
    setSelectedRow(null);
    setListResult(null);
    setWatchState("idle");

    let cancelled = false;
    let refreshing = false;
    let refreshPending = false;
    const refreshTable = async () => {
      refreshPending = true;
      if (refreshing) return;
      refreshing = true;
      try {
        while (refreshPending && !cancelled) {
          refreshPending = false;
          await fetchList(true);
        }
      } finally {
        refreshing = false;
      }
    };
    void fetchList().then(() => {
      if (cancelled) return;
      void startDynamicWatch(
        selectedContext,
        activeDescriptor,
        effectiveNamespace,
        (ev) => {
          if (cancelled) return;
          setWatchState(ev.state);
          if (ev.result) {
            if (usesServerTable.current) {
              // Preserve the columns provided by the API Server.
              void refreshTable();
            } else {
              setListResult(ev.result);
              setListError(null);
            }
          }
        },
      ).catch(() => {});
    });

    return () => {
      cancelled = true;
      listReqRef.current++;
      void stopDynamicWatch().catch(() => {});
    };
  }, [selectedContext, activeDescriptor, effectiveNamespace, fetchList]);

  // 响应从 Cmd+K 全局搜索跳转过来的详情打开请求
  useEffect(() => {
    if (!pendingResourceDetail || !listResult || !activeDescriptor) return;
    if (
      pendingResourceDetail.descriptorId !== activeDescriptor.id ||
      listResult.descriptor.id !== pendingResourceDetail.descriptorId
    ) {
      return;
    }
    const matched = listResult.rows.find(
      (r) =>
        r.name === pendingResourceDetail.name &&
        (!pendingResourceDetail.namespace ||
          r.namespace === pendingResourceDetail.namespace),
    );
    if (matched) {
      setSelectedRow(matched);
      setDetailTab("yaml");
      setRevealSecrets(false);
    }
    clearPendingResourceDetail();
  }, [
    pendingResourceDetail,
    listResult,
    activeDescriptor,
    clearPendingResourceDetail,
  ]);

  useEffect(() => {
    if (!selectedRow) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        setSelectedRow(null);
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [selectedRow]);

  // 加载详情（YAML / Describe）
  useEffect(() => {
    if (!selectedRow || !selectedContext || !activeDescriptor) return;
    const reqId = ++detailReqRef.current;
    setLoadingDetail(true);
    setDetailError(null);

    if (detailTab === "yaml") {
      setYamlResult(null);
      void getDynamicResourceYaml({
        context: selectedContext,
        descriptor: activeDescriptor,
        namespace: activeDescriptor.namespaced
          ? selectedRow.namespace || effectiveNamespace
          : null,
        name: selectedRow.name,
        revealSecrets,
        hideManagedFields,
      })
        .then((res) => {
          if (reqId === detailReqRef.current) {
            setYamlResult(res);
            setLoadingDetail(false);
          }
        })
        .catch((err) => {
          if (reqId === detailReqRef.current) {
            setDetailError(
              typeof err === "object" && err !== null && "kind" in err
                ? formatKubectlError(err as KubectlError).title
                : String(err),
            );
            setLoadingDetail(false);
          }
        });
    } else {
      setDescribeResult(null);
      void describeDynamicResource({
        context: selectedContext,
        namespace: activeDescriptor.namespaced
          ? selectedRow.namespace || effectiveNamespace
          : null,
        plural: activeDescriptor.plural,
        group: activeDescriptor.group,
        name: selectedRow.name,
      })
        .then((res) => {
          if (reqId === detailReqRef.current) {
            setDescribeResult(res);
            setLoadingDetail(false);
          }
        })
        .catch((err) => {
          if (reqId === detailReqRef.current) {
            setDetailError(
              typeof err === "object" && err !== null && "kind" in err
                ? formatKubectlError(err as KubectlError).title
                : String(err),
            );
            setLoadingDetail(false);
          }
        });
    }
  }, [
    selectedRow,
    selectedContext,
    activeDescriptor,
    effectiveNamespace,
    detailTab,
    revealSecrets,
    hideManagedFields,
  ]);

  const featuredResources = useMemo(() => {
    const list = discovery?.resources.filter((r) => r.isFeatured) ?? [];
    const q = catalogFilter.trim().toLowerCase();
    if (!q) return list;
    return list.filter(
      (r) =>
        r.kind.toLowerCase().includes(q) ||
        r.plural.toLowerCase().includes(q) ||
        r.group.toLowerCase().includes(q),
    );
  }, [discovery, catalogFilter]);

  const groupedResources = useMemo(() => {
    const q = catalogFilter.trim().toLowerCase();
    const groups = new Map<ResourceCategory, ApiResourceDescriptor[]>();
    for (const cat of CATEGORY_ORDER) groups.set(cat, []);

    for (const r of discovery?.resources ?? []) {
      if (
        q &&
        !r.kind.toLowerCase().includes(q) &&
        !r.plural.toLowerCase().includes(q) &&
        !r.group.toLowerCase().includes(q)
      ) {
        continue;
      }
      groups.get(r.category)?.push(r);
    }
    return groups;
  }, [discovery, catalogFilter]);

  const nodeMetricByName = useMemo(() => {
    const map = new Map<string, { cpu: number; mem: number }>();
    if (nodeMetrics?.availability === "available") {
      for (const item of nodeMetrics.items) {
        map.set(item.nodeName, {
          cpu: item.cpuMillicores,
          mem: item.memoryBytes,
        });
      }
    }
    return map;
  }, [nodeMetrics]);

  const filteredRows = useMemo(() => {
    const rows = listResult?.rows ?? [];
    const q = rowFilter.trim().toLowerCase();
    if (!q) return rows;
    return rows.filter(
      (r) =>
        r.name.toLowerCase().includes(q) ||
        r.namespace.toLowerCase().includes(q) ||
        r.status.toLowerCase().includes(q) ||
        Object.values(r.cells).some((v) => v.toLowerCase().includes(q)),
    );
  }, [listResult, rowFilter]);

  const filteredYamlLines = useMemo(() => {
    const text =
      detailTab === "yaml"
        ? yamlResult?.yaml ?? ""
        : describeResult?.output ?? "";
    if (!text) return [];
    const lines = text.split("\n");
    const q = yamlSearch.trim().toLowerCase();
    if (!q) return lines;
    return lines.filter((line) => line.toLowerCase().includes(q));
  }, [detailTab, yamlResult, describeResult, yamlSearch]);

  const isSecret =
    activeDescriptor?.group === "" && activeDescriptor?.plural === "secrets";

  return (
    <div className="flex min-w-0 flex-1 flex-col overflow-hidden bg-[var(--bg-window)]">
      {/* 顶部栏（与服务/网络/端口转发对齐） */}
      <header
        data-tauri-drag-region
        className={`flex h-12 shrink-0 items-center justify-between gap-3 border-b border-[var(--border-subtle)] bg-[var(--bg-surface)] ${
          sidebarCollapsed && isMacOS() ? "pl-[76px] pr-4" : "px-4"
        }`}
      >
        <div className="flex min-w-0 items-center gap-2">
          {sidebarCollapsed && (
            <button
              type="button"
              onClick={toggleSidebar}
              className="rounded-md p-1 text-[var(--text-muted)] transition hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
            >
              <PanelLeftOpen className="h-4 w-4" />
            </button>
          )}
          <Blocks className="h-4 w-4 shrink-0 text-[var(--text-accent)]" />
          <h1 className="shrink-0 text-sm font-semibold text-[var(--text-primary)]">
            {t("resources.title")}
          </h1>
          {selectedContext && (
            <span className="truncate rounded-md bg-[var(--bg-window)] px-2 py-0.5 text-[11px] text-[var(--text-muted)]">
              {selectedContext} / {selectedNamespace || "default"}
            </span>
          )}
          {activeProfile?.isProduction && (
            <span className="shrink-0 rounded bg-rose-500/15 px-1.5 py-0.5 text-[10px] font-bold tracking-wide text-rose-600 dark:text-rose-400">
              PROD
            </span>
          )}
          {activeProfile?.readOnly && (
            <span className="shrink-0 rounded bg-amber-500/15 px-1.5 py-0.5 text-[10px] font-semibold text-amber-700 dark:text-amber-300">
              {t("safety.badgeReadOnly")}
            </span>
          )}
        </div>

        <div className="flex items-center gap-2">
          {watchState === "synced" && (
            <span className="inline-flex items-center gap-1 rounded-full bg-emerald-500/10 px-2 py-0.5 text-[11px] font-medium text-emerald-600 dark:text-emerald-400">
              <Radio className="h-3 w-3" />
              {t("watch.synced")}
            </span>
          )}
          {watchState === "reconnecting" && (
            <span className="inline-flex items-center gap-1 rounded-full bg-amber-500/15 px-2 py-0.5 text-[11px] font-medium text-amber-600 dark:text-amber-400">
              <RefreshCw className="h-3 w-3 animate-spin" />
              {t("watch.reconnecting")}
            </span>
          )}
          <button
            type="button"
            onClick={() => void loadDiscovery(true)}
            disabled={loadingDiscovery}
            className="inline-flex h-7 items-center gap-1 rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-window)] px-2.5 text-xs text-[var(--text-secondary)] transition hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)] disabled:opacity-50"
          >
            <Sparkles
              className={`h-3.5 w-3.5 ${loadingDiscovery ? "animate-pulse text-[var(--text-accent)]" : ""}`}
            />
            {t("resources.rediscover")}
          </button>
          <button
            type="button"
            onClick={() => void fetchList()}
            disabled={loadingList || !activeDescriptor}
            className="inline-flex h-7 items-center gap-1 rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-window)] px-2.5 text-xs text-[var(--text-secondary)] transition hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)] disabled:opacity-50"
          >
            <RefreshCw
              className={`h-3.5 w-3.5 ${loadingList ? "animate-spin" : ""}`}
            />
            {t("common.refresh")}
          </button>
        </div>
      </header>

      {/* 主体：左侧资源目录 + 右侧列表/详情 */}
      <div className="flex min-h-0 flex-1 overflow-hidden">
        {/* 左侧资源目录栏 */}
        <aside className="flex w-56 shrink-0 flex-col border-r border-[var(--border-subtle)] bg-[var(--bg-sidebar)]/50">
          <div className="p-2.5">
            <div className="relative">
              <Search className="pointer-events-none absolute left-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-[var(--text-muted)]" />
              <input
                type="text"
                value={catalogFilter}
                onChange={(e) => setCatalogFilter(e.target.value)}
                placeholder={t("resources.filterCatalog")}
                className="h-7 w-full rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-window)] pl-7 pr-6 text-xs text-[var(--text-primary)] placeholder:text-[var(--text-muted)] focus:border-[var(--border-strong)] focus:outline-none"
              />
              {catalogFilter && (
                <button
                  type="button"
                  onClick={() => setCatalogFilter("")}
                  className="absolute right-1.5 top-1/2 -translate-y-1/2 text-[var(--text-muted)] hover:text-[var(--text-primary)]"
                >
                  <X className="h-3 w-3" />
                </button>
              )}
            </div>
          </div>

          <div className="scroller flex-1 space-y-3 overflow-y-auto px-2 pb-3">
            {discoveryError ? (
              <div className="rounded-lg border border-[var(--status-danger)]/30 bg-[var(--bg-log-error)] p-2.5 text-[11px] text-[var(--status-danger)]">
                {formatKubectlError(discoveryError).title}
              </div>
            ) : loadingDiscovery && !discovery ? (
              <div className="px-2 py-4 text-center text-xs text-[var(--text-muted)]">
                {t("resources.discovering")}
              </div>
            ) : (
              <>
                {featuredResources.length > 0 && (
                  <div>
                    <div className="px-2 pb-1 text-[10px] font-semibold uppercase tracking-wider text-[var(--text-muted)]">
                      {t("resources.featured")}
                    </div>
                    <div className="space-y-0.5">
                      {featuredResources.map((res) => (
                        <button
                          key={`feat-${res.id}`}
                          type="button"
                          onClick={() => setSelectedResourceId(res.id)}
                          className={`flex w-full items-center justify-between gap-2 rounded-lg px-2 py-1.5 text-left text-xs transition ${
                            activeDescriptor?.id === res.id
                              ? "bg-[var(--bg-selected)] font-medium text-[var(--text-accent)]"
                              : "text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
                          }`}
                        >
                          <span className="truncate">{res.kind}</span>
                          {!res.namespaced && (
                            <span className="shrink-0 rounded bg-[var(--bg-window)] px-1 py-0.2 text-[9px] text-[var(--text-muted)]">
                              Cluster
                            </span>
                          )}
                        </button>
                      ))}
                    </div>
                  </div>
                )}

                {CATEGORY_ORDER.map((cat) => {
                  const items = groupedResources.get(cat) ?? [];
                  if (items.length === 0) return null;
                  const collapsed = !!collapsedCats[cat];
                  return (
                    <div key={cat}>
                      <button
                        type="button"
                        onClick={() =>
                          setCollapsedCats((prev) => ({
                            ...prev,
                            [cat]: !prev[cat],
                          }))
                        }
                        className="flex w-full items-center justify-between px-2 py-1 text-[10px] font-semibold uppercase tracking-wider text-[var(--text-muted)] hover:text-[var(--text-primary)]"
                      >
                        <span className="flex items-center gap-1">
                          {collapsed ? (
                            <ChevronRight className="h-3 w-3" />
                          ) : (
                            <ChevronDown className="h-3 w-3" />
                          )}
                          {t(`resources.cat.${cat}` as Parameters<typeof t>[0])}
                        </span>
                        <span>{items.length}</span>
                      </button>
                      {!collapsed && (
                        <div className="mt-0.5 space-y-0.5">
                          {items.map((res) => (
                            <button
                              key={res.id}
                              type="button"
                              onClick={() => setSelectedResourceId(res.id)}
                              title={`${res.kind} (${res.group || "core"}/${res.version})`}
                              className={`flex w-full items-center justify-between gap-1.5 rounded-lg px-2 py-1.5 text-left text-xs transition ${
                                activeDescriptor?.id === res.id
                                  ? "bg-[var(--bg-selected)] font-medium text-[var(--text-accent)]"
                                  : "text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
                              }`}
                            >
                              <span className="truncate">{res.kind}</span>
                              {res.isCrd && (
                                <span className="shrink-0 rounded bg-violet-500/12 px-1 py-0.2 text-[9px] font-medium text-violet-600 dark:text-violet-400">
                                  CRD
                                </span>
                              )}
                            </button>
                          ))}
                        </div>
                      )}
                    </div>
                  );
                })}
              </>
            )}
          </div>
        </aside>

        {/* 右侧主内容区 */}
        <div className="flex min-w-0 flex-1 flex-col overflow-hidden">
          {selectedRow && activeDescriptor ? (
            /* 全宽详情下钻（YAML / Describe） */
            <div className="flex min-h-0 flex-1 flex-col overflow-hidden">
              <div className="flex shrink-0 items-center justify-between gap-3 border-b border-[var(--border-subtle)] bg-[var(--bg-surface)] px-5 py-2.5">
                <div className="flex min-w-0 items-center gap-2.5">
                  <button
                    type="button"
                    onClick={() => setSelectedRow(null)}
                    className="inline-flex items-center gap-1 rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-window)] px-2.5 py-1 text-xs text-[var(--text-secondary)] transition hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
                  >
                    <ArrowLeft className="h-3.5 w-3.5" />
                    {t("common.back")}
                  </button>
                  <div className="min-w-0">
                    <div className="flex items-center gap-2">
                      <span className="truncate text-sm font-semibold text-[var(--text-primary)]">
                        {selectedRow.name}
                      </span>
                      <span className="rounded bg-[var(--bg-window)] px-1.5 py-0.5 text-[10px] font-medium text-[var(--text-muted)]">
                        {activeDescriptor.kind}
                      </span>
                      {selectedRow.namespace && (
                        <span className="rounded bg-[var(--bg-window)] px-1.5 py-0.5 text-[10px] text-[var(--text-muted)]">
                          {selectedRow.namespace}
                        </span>
                      )}
                    </div>
                  </div>
                </div>

                <div className="flex items-center gap-2">
                  <div className="inline-flex rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-window)] p-0.5">
                    <button
                      type="button"
                      onClick={() => setDetailTab("yaml")}
                      className={`inline-flex items-center gap-1 rounded-md px-2.5 py-1 text-xs font-medium transition ${
                        detailTab === "yaml"
                          ? "bg-[var(--bg-surface)] text-[var(--text-primary)] shadow-sm"
                          : "text-[var(--text-muted)] hover:text-[var(--text-primary)]"
                      }`}
                    >
                      <FileCode2 className="h-3.5 w-3.5" />
                      YAML
                    </button>
                    <button
                      type="button"
                      onClick={() => setDetailTab("describe")}
                      className={`inline-flex items-center gap-1 rounded-md px-2.5 py-1 text-xs font-medium transition ${
                        detailTab === "describe"
                          ? "bg-[var(--bg-surface)] text-[var(--text-primary)] shadow-sm"
                          : "text-[var(--text-muted)] hover:text-[var(--text-primary)]"
                      }`}
                    >
                      <FileText className="h-3.5 w-3.5" />
                      Describe
                    </button>
                  </div>
                </div>
              </div>

              <div className="flex shrink-0 flex-wrap items-center justify-between gap-2 border-b border-[var(--border-subtle)] bg-[var(--bg-window)] px-5 py-2">
                <div className="flex items-center gap-2">
                  <div className="relative w-56">
                    <Search className="pointer-events-none absolute left-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-[var(--text-muted)]" />
                    <input
                      type="text"
                      value={yamlSearch}
                      onChange={(e) => setYamlSearch(e.target.value)}
                      placeholder={t("inspect.searchPlaceholder")}
                      className="h-7 w-full rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-surface)] pl-7 pr-2 text-xs text-[var(--text-primary)] focus:border-[var(--border-strong)] focus:outline-none"
                    />
                  </div>
                  {detailTab === "yaml" && (
                    <label className="inline-flex cursor-pointer items-center gap-1.5 text-xs text-[var(--text-secondary)]">
                      <input
                        type="checkbox"
                        checked={hideManagedFields}
                        onChange={(e) => setHideManagedFields(e.target.checked)}
                        className="rounded border-[var(--border-strong)]"
                      />
                      {t("inspect.hideManagedFields")}
                    </label>
                  )}
                  {detailTab === "yaml" && isSecret && (
                    <button
                      type="button"
                      onClick={() => setRevealSecrets((v) => !v)}
                      className={`inline-flex h-7 items-center gap-1 rounded-lg border px-2.5 text-xs font-medium transition ${
                        revealSecrets
                          ? "border-amber-500/40 bg-amber-500/15 text-amber-700 dark:text-amber-300"
                          : "border-[var(--border-subtle)] bg-[var(--bg-surface)] text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
                      }`}
                    >
                      {revealSecrets ? (
                        <>
                          <EyeOff className="h-3.5 w-3.5" />
                          {t("inspect.hideSecrets")}
                        </>
                      ) : (
                        <>
                          <Eye className="h-3.5 w-3.5" />
                          {t("inspect.revealSecrets")}
                        </>
                      )}
                    </button>
                  )}
                </div>

                <button
                  type="button"
                  onClick={() => {
                    const raw =
                      detailTab === "yaml"
                        ? yamlResult?.yaml
                        : describeResult?.output;
                    if (raw) void copyTextToClipboard(raw);
                  }}
                  className="inline-flex h-7 items-center gap-1 rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-2.5 text-xs text-[var(--text-secondary)] transition hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
                >
                  <Copy className="h-3.5 w-3.5" />
                  {t("common.copy")}
                </button>
              </div>

              <div className="scroller flex-1 overflow-auto bg-[var(--bg-window)] p-5">
                {loadingDetail ? (
                  <div className="py-10 text-center text-xs text-[var(--text-muted)]">
                    {t("common.loading")}
                  </div>
                ) : detailError ? (
                  <div className="rounded-xl border border-[var(--status-danger)]/35 bg-[var(--bg-log-error)] p-4 text-xs text-[var(--status-danger)]">
                    {detailError}
                  </div>
                ) : (
                  <div className="space-y-4">
                    {detailTab === "yaml" &&
                      isSecret &&
                      revealSecrets &&
                      yamlResult &&
                      Object.keys(yamlResult.decodedSecrets).length > 0 && (
                        <div className="rounded-xl border border-amber-500/35 bg-amber-500/10 p-3.5 text-xs">
                          <div className="mb-2 font-semibold text-amber-800 dark:text-amber-200">
                            {t("inspect.decodedPreview")}
                          </div>
                          <div className="space-y-2">
                            {Object.entries(yamlResult.decodedSecrets).map(
                              ([k, v]) => (
                                <div
                                  key={k}
                                  className="rounded-lg border border-amber-500/20 bg-[var(--bg-surface)] p-2.5"
                                >
                                  <div className="mb-1 flex items-center justify-between gap-2">
                                    <span className="font-mono-log font-semibold text-[var(--text-primary)]">
                                      {k}
                                    </span>
                                    <button
                                      type="button"
                                      onClick={() => void copyTextToClipboard(v)}
                                      className="inline-flex items-center gap-1 rounded px-1.5 py-0.5 text-[10px] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
                                    >
                                      <Copy className="h-3 w-3" />
                                      {t("common.copy")}
                                    </button>
                                  </div>
                                  <pre className="font-mono-log max-h-40 overflow-auto whitespace-pre-wrap break-all text-[11px] text-[var(--text-secondary)]">
                                    {v}
                                  </pre>
                                </div>
                              ),
                            )}
                          </div>
                        </div>
                      )}
                    <pre className="font-mono-log rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-4 text-[11px] leading-relaxed text-[var(--text-primary)]">
                      {filteredYamlLines.join("\n")}
                    </pre>
                  </div>
                )}
              </div>
            </div>
          ) : (
            /* 资源列表视图 */
            <div className="scroller flex-1 overflow-y-auto px-6 py-5">
              <div className="mx-auto max-w-6xl space-y-4">
                {/* 列表工具栏 */}
                {activeDescriptor && (
                  <div className="flex flex-wrap items-center justify-between gap-3">
                    <div className="flex items-center gap-2">
                      <h2 className="text-sm font-semibold text-[var(--text-primary)]">
                        {activeDescriptor.kind}
                      </h2>
                      <span className="rounded bg-[var(--bg-surface)] px-2 py-0.5 text-[11px] text-[var(--text-muted)]">
                        {activeDescriptor.group || "core"}/{activeDescriptor.version}
                      </span>
                      {activeDescriptor.isCrd && (
                        <span className="rounded bg-violet-500/12 px-1.5 py-0.5 text-[10px] font-medium text-violet-600 dark:text-violet-400">
                          CRD
                        </span>
                      )}
                      {listResult?.usedServerTable && (
                        <span className="rounded bg-sky-500/12 px-1.5 py-0.5 text-[10px] font-medium text-sky-600 dark:text-sky-400">
                          Server Table
                        </span>
                      )}
                      <span className="text-xs text-[var(--text-muted)]">
                        ({filteredRows.length})
                      </span>
                    </div>

                    <div className="flex items-center gap-2.5">
                      {activeDescriptor.namespaced && (
                        <label className="inline-flex cursor-pointer items-center gap-1.5 rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-2.5 py-1 text-xs text-[var(--text-secondary)]">
                          <input
                            type="checkbox"
                            checked={allNamespaces}
                            onChange={(e) => setAllNamespaces(e.target.checked)}
                            className="rounded border-[var(--border-strong)]"
                          />
                          {t("resources.allNamespaces")}
                        </label>
                      )}

                      <div className="relative w-56">
                        <Search className="pointer-events-none absolute left-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-[var(--text-muted)]" />
                        <input
                          type="text"
                          value={rowFilter}
                          onChange={(e) => setRowFilter(e.target.value)}
                          placeholder={t("resources.filterRows")}
                          className="h-8 w-full rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-surface)] pl-8 pr-7 text-xs text-[var(--text-primary)] placeholder:text-[var(--text-muted)] focus:border-[var(--border-strong)] focus:outline-none"
                        />
                        {rowFilter && (
                          <button
                            type="button"
                            onClick={() => setRowFilter("")}
                            className="absolute right-2 top-1/2 -translate-y-1/2 text-[var(--text-muted)] hover:text-[var(--text-primary)]"
                          >
                            <X className="h-3.5 w-3.5" />
                          </button>
                        )}
                      </div>
                    </div>
                  </div>
                )}

                {/* Node Metrics 状态区分提示 */}
                {activeDescriptor?.id === "core/v1/nodes" &&
                  nodeMetrics &&
                  nodeMetrics.availability !== "available" && (
                    <div
                      className={`flex items-center gap-2 rounded-xl border px-3.5 py-2 text-xs ${
                        nodeMetrics.availability === "forbidden"
                          ? "border-amber-500/35 bg-amber-500/10 text-amber-700 dark:text-amber-300"
                          : "border-[var(--border-subtle)] bg-[var(--bg-surface)] text-[var(--text-secondary)]"
                      }`}
                    >
                      <AlertTriangle className="h-3.5 w-3.5 shrink-0" />
                      <span>
                        {nodeMetrics.availability === "not_installed"
                          ? t("metrics.notInstalled")
                          : nodeMetrics.availability === "forbidden"
                            ? t("metrics.forbidden")
                            : nodeMetrics.message || t("metrics.error")}
                      </span>
                    </div>
                  )}

                {listError ? (
                  <div className="rounded-xl border border-[var(--status-danger)]/35 bg-[var(--bg-log-error)] p-4 text-xs">
                    <div className="font-semibold text-[var(--status-danger)]">
                      {formatKubectlError(listError).title}
                    </div>
                    <p className="mt-1 text-[var(--text-secondary)]">
                      {formatKubectlError(listError).detail}
                    </p>
                  </div>
                ) : loadingList && !listResult ? (
                  <div className="rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] py-12 text-center text-xs text-[var(--text-muted)]">
                    {t("common.loading")}
                  </div>
                ) : filteredRows.length === 0 ? (
                  <div className="rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] py-12 text-center text-xs text-[var(--text-muted)]">
                    {t("resources.empty")}
                  </div>
                ) : (
                  <div className="overflow-x-auto rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-surface)]">
                    <table className="w-full border-collapse text-left text-xs">
                      <thead>
                        <tr className="border-b border-[var(--border-subtle)] bg-[var(--bg-window)]/60 text-[11px] font-medium text-[var(--text-muted)]">
                          <th className="px-4 py-2.5">Name</th>
                          {listResult?.columns
                            .filter(
                              (col) =>
                                col.key !== "name" &&
                                (allNamespaces || col.key !== "_namespace") &&
                                !(
                                  listResult.usedServerTable &&
                                  col.label.toLowerCase() === "name"
                                ),
                            )
                            .map((col) => (
                              <th key={col.key} className="px-3 py-2.5 whitespace-nowrap">
                                {col.label}
                              </th>
                            ))}
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-[var(--border-subtle)]">
                        {filteredRows.map((row) => {
                          const nodeUsage =
                            activeDescriptor?.id === "core/v1/nodes"
                              ? nodeMetricByName.get(row.name)
                              : undefined;
                          return (
                            <tr
                              key={row.uid}
                              onClick={() => {
                                setSelectedRow(row);
                                setDetailTab("yaml");
                                setRevealSecrets(false);
                              }}
                              className="cursor-pointer transition hover:bg-[var(--bg-hover)]"
                            >
                              <td className="px-4 py-2.5 font-medium text-[var(--text-primary)]">
                                <div className="flex items-center gap-2">
                                  <span
                                    className={`h-2 w-2 shrink-0 rounded-full ${
                                      STATUS_DOT[row.statusLevel] ??
                                      STATUS_DOT.neutral
                                    }`}
                                  />
                                  <span className="truncate">{row.name}</span>
                                </div>
                              </td>
                              {listResult?.columns
                                .filter(
                                  (col) =>
                                    col.key !== "name" &&
                                    (allNamespaces || col.key !== "_namespace") &&
                                    !(
                                      listResult.usedServerTable &&
                                      col.label.toLowerCase() === "name"
                                    ),
                                )
                                .map((col) => {
                                  let cellVal = row.cells[col.key] ?? "-";
                                  if (
                                    activeDescriptor?.id === "core/v1/nodes" &&
                                    nodeUsage
                                  ) {
                                    if (col.key === "cpu") {
                                      cellVal = `${formatCpuMillicores(nodeUsage.cpu)} / ${cellVal}`;
                                    } else if (col.key === "memory") {
                                      cellVal = `${formatMemoryBytes(nodeUsage.mem)} / ${cellVal}`;
                                    }
                                  }
                                  return (
                                    <td
                                      key={col.key}
                                      className="max-w-[260px] truncate px-3 py-2.5 text-[var(--text-secondary)]"
                                      title={cellVal}
                                    >
                                      {cellVal}
                                    </td>
                                  );
                                })}
                            </tr>
                          );
                        })}
                      </tbody>
                    </table>
                  </div>
                )}
              </div>
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
