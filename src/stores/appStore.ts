import { create } from "zustand";
import {
  addCustomNamespace,
  cancelRolloutTracking,
  checkDeploymentRestartPermission,
  checkEnvironment,
  checkPodDeletePermission,
  copyLogSelection,
  copyPlainText,
  getLogContextWindow,
  getPreferences,
  listContexts,
  listNamespaces,
  listPortForwards,
  listResources,
  listServices,
  listTargetEvents,
  openLocalForwardUrl,
  restartPodDirect,
  saveExcludeTerms,
  saveLastSelection,
  setKubectlPath,
  startLogStream,
  startPortForward,
  stopLogStream,
  stopPortForward,
  togglePinnedTarget,
  triggerDeploymentRolloutRestart,
} from "../api/tauri";
import {
  ALL_CONTAINERS_SCOPE,
  ALL_PODS_SCOPE,
  type AppPreferences,
  type ContextWindowResult,
  type EnvironmentStatus,
  type K8sEventItem,
  type K8sServiceItem,
  type KubeContext,
  type KubectlError,
  type LogEntry,
  type LogFieldFilter,
  type LogFilterCriteria,
  type LogLevelFilter,
  type LogSourceTarget,
  type LogStreamEvent,
  type LogTab,
  type NamespaceResourcesSnapshot,
  type NavSection,
  type PinnedTarget,
  type PodItem,
  type PortForwardEntry,
  type PortForwardPrefill,
  type PortForwardRequest,
  type ResourceLoadState,
  type RestartPermissionStatus,
  type RolloutProgressEvent,
  type SelectedTarget,
  type ServicesViewMode,
  type StreamStatus,
  type WorkbenchTab,
  type WorkloadKind,
} from "../types/k8s";

const MAX_CLIENT_LINES = 50_000;
const MAX_BACKGROUND_CACHED_TABS = 4;

let tabSeq = 0;
function nextTabId(): string {
  tabSeq += 1;
  return `tab-${tabSeq}`;
}

function createEmptyTab(
  id: string,
  context = "",
  namespace = "",
  workbenchTab: WorkbenchTab = "overview",
): LogTab {
  return {
    id,
    title: "新会话",
    context,
    namespace,
    selectedTarget: null,
    streamKey: null,
    searchQuery: "",
    searchCaseSensitive: false,
    onlyMatching: false,
    levelFilter: "all",
    excludeTerms: [],
    fieldFilter: null,
    following: true,
    scrollTop: 0,
    wrapLines: true,
    structuredJsonMode: true,
    workbenchTab,
    selectionAnchorId: null,
    selectionFocusId: null,
    cachedLogs: [],
    cachedDroppedCount: 0,
  };
}

export function resolveLogTargets(target: SelectedTarget): LogSourceTarget[] {
  const pods =
    target.selectedPodName === ALL_PODS_SCOPE
      ? target.pods
      : target.pods.filter((p) => p.name === target.selectedPodName);

  const result: LogSourceTarget[] = [];
  for (const pod of pods) {
    if (target.selectedContainerName === ALL_CONTAINERS_SCOPE) {
      for (const c of pod.containers) {
        result.push({ podName: pod.name, containerName: c.name });
      }
    } else if (pod.containers.some((c) => c.name === target.selectedContainerName)) {
      result.push({
        podName: pod.name,
        containerName: target.selectedContainerName,
      });
    }
  }
  return result;
}

export function computeStreamKey(
  context: string,
  namespace: string,
  target: SelectedTarget | null,
): string | null {
  if (!context || !namespace || !target) return null;
  const resolved = resolveLogTargets(target)
    .map((t) => `${t.podName}/${t.containerName}`)
    .sort()
    .join(",");
  return `${context}|${namespace}|${target.previousMode ? "prev" : "live"}|${resolved}`;
}

interface AppStoreState {
  envStatus: EnvironmentStatus | null;
  preferences: AppPreferences | null;
  contexts: KubeContext[];
  selectedContext: string;
  namespaces: string[];
  namespacesRestricted: boolean;
  namespaceWarning: string | null;
  selectedNamespace: string;

  resources: NamespaceResourcesSnapshot | null;
  loadingContexts: boolean;
  loadingResources: boolean;
  connectionError: KubectlError | null;

  sidebarFilter: string;
  sidebarCollapsed: boolean;
  commandPaletteOpen: boolean;

  // OrbStack 风格主导航与工作台视图
  activeNav: NavSection;
  servicesViewMode: ServicesViewMode;
  workbenchTab: WorkbenchTab;

  // 左侧垂直会话列表（无空白占位页）
  tabs: LogTab[];
  activeTabId: string | null;
  activeStreamKey: string | null;
  tabRestoreScrollNonce: number;

  selectedTarget: SelectedTarget | null;
  activeSessionId: number;
  logs: LogEntry[];
  droppedCount: number;
  following: boolean;
  unreadWhilePaused: number;
  streamStatus: StreamStatus;
  streamStatusReason: string | null;
  streamError: KubectlError | null;

  // 搜索、级别、排除词、字段精确匹配与排版
  searchQuery: string;
  searchCaseSensitive: boolean;
  onlyMatching: boolean;
  activeMatchIndex: number;
  levelFilter: LogLevelFilter;
  excludeTerms: string[];
  fieldFilter: LogFieldFilter | null;
  wrapLines: boolean;
  structuredJsonMode: boolean;

  // 稳定行 ID 选区与剪贴板反馈
  selectionAnchorId: number | null;
  selectionFocusId: number | null;
  copyToast: string | null;

  // JSON 详情抽屉与同副本上下文窗口
  inspectedLogEntry: LogEntry | null;
  contextWindow: ContextWindowResult | null;

  // 调试事件缓存
  eventsState: ResourceLoadState<K8sEventItem[]> | null;
  loadingEvents: boolean;

  // 星标置顶与端口转发
  pinnedTargets: PinnedTarget[];
  portForwards: PortForwardEntry[];
  servicesState: ResourceLoadState<K8sServiceItem[]> | null;
  portForwardPrefill: PortForwardPrefill | null;

  // 统一重启弹窗状态（支持滚动重启与直接重启 Pod）
  restartPermission: RestartPermissionStatus | null;
  checkingRestartPermission: boolean;
  pendingRestart: {
    context: string;
    namespace: string;
    kind: WorkloadKind;
    name: string;
    uid?: string;
    pods: PodItem[];
    relatedUids?: string[];
    desiredReplicas?: number;
    readyReplicas?: number;
    mode: "rollout" | "direct";
    rolloutPermission: RestartPermissionStatus | null;
    checkingRolloutPerm: boolean;
    podDeletePermission: RestartPermissionStatus | null;
    checkingPodDeletePerm: boolean;
    executing: boolean;
    error: string | null;
  } | null;
  rolloutProgress: RolloutProgressEvent | null;
  rolloutTriggerError: string | null;
  forceShowLogSource: boolean;

  initialize: () => Promise<void>;
  updateKubectlPath: (path: string | null) => Promise<void>;
  selectContext: (contextName: string) => Promise<void>;
  selectNamespace: (namespace: string) => Promise<void>;
  addManualNamespace: (namespace: string) => Promise<void>;
  refreshResources: () => Promise<void>;
  setSidebarFilter: (val: string) => void;
  toggleSidebar: () => void;
  setCommandPaletteOpen: (open: boolean) => void;

  // 导航与会话操作
  navigateTo: (nav: Exclude<NavSection, "session">, currentScrollTop?: number) => void;
  setServicesViewMode: (mode: ServicesViewMode) => void;
  goBackToOverview: (currentScrollTop?: number) => void;
  goBackInWorkbench: (currentScrollTop?: number) => void;
  setWorkbenchTab: (tab: WorkbenchTab) => void;
  duplicateTab: (tabId: string, currentScrollTop?: number) => Promise<void>;
  switchTab: (tabId: string, currentScrollTop?: number) => Promise<void>;
  closeTab: (tabId: string) => Promise<void>;
  switchTabByIndex: (index: number, currentScrollTop?: number) => Promise<void>;

  openTargetLogs: (params: {
    uid: string;
    kind: WorkloadKind;
    name: string;
    pods: PodItem[];
    relatedUids: string[];
    desiredReplicas?: number;
    readyReplicas?: number;
    podName?: string;
    containerName?: string;
    previousMode?: boolean;
    initialTab?: WorkbenchTab;
    forceNewTab?: boolean;
  }) => Promise<void>;
  switchPodOrContainer: (podName: string, containerName?: string) => Promise<void>;
  setPreviousMode: (
    previous: boolean,
    podName?: string,
    containerName?: string,
  ) => Promise<void>;
  reconnectStream: () => Promise<void>;
  setFollowing: (following: boolean) => void;
  jumpToBottom: () => void;

  setSearchQuery: (query: string) => void;
  toggleCaseSensitive: () => void;
  toggleOnlyMatching: () => void;
  setActiveMatchIndex: (idx: number) => void;
  setLevelFilter: (levelFilter: LogLevelFilter) => void;
  addExcludeTerm: (term: string) => Promise<void>;
  removeExcludeTerm: (term: string) => Promise<void>;
  setFieldFilter: (filter: LogFieldFilter | null) => void;
  toggleWrapLines: () => void;
  toggleStructuredJsonMode: () => void;
  openJsonInspector: (entry: LogEntry | null) => void;
  openContextWindow: (anchorId: number) => Promise<void>;
  closeContextWindow: () => void;
  copyTextToClipboard: (text: string, toastLabel?: string) => Promise<void>;

  selectLine: (id: number, extendShift: boolean) => void;
  setSelectionRange: (anchorId: number, focusId: number) => void;
  clearSelection: () => void;
  copySelectedLogs: () => Promise<void>;

  loadTargetEvents: () => Promise<void>;

  togglePinTarget: (target: PinnedTarget) => Promise<void>;
  openPinnedTarget: (pin: PinnedTarget) => Promise<void>;
  openPortForwardForTarget: (
    prefill: PortForwardPrefill,
    currentScrollTop?: number,
  ) => void;
  clearPortForwardPrefill: () => void;
  loadServices: () => Promise<void>;
  createPortForward: (req: PortForwardRequest) => Promise<void>;
  stopPortForwardById: (id: number) => Promise<void>;
  openForwardInBrowser: (port: number) => Promise<void>;

  openRestartDialog: (params: {
    kind: WorkloadKind;
    name: string;
    uid?: string;
    pods: PodItem[];
    relatedUids?: string[];
    desiredReplicas?: number;
    readyReplicas?: number;
  }) => void;
  setPendingRestartMode: (mode: "rollout" | "direct") => void;
  closeRestartDialog: () => void;
  confirmRestart: () => Promise<void>;
  dismissRolloutBanner: () => void;
}

function saveCurrentTabIntoList(
  state: AppStoreState,
  currentScrollTop?: number,
): LogTab[] {
  if (!state.activeTabId) return state.tabs;
  const updated = state.tabs.map((tab) => {
    if (tab.id !== state.activeTabId) return tab;
    const streamKey = computeStreamKey(
      state.selectedContext,
      state.selectedNamespace,
      state.selectedTarget,
    );
    return {
      ...tab,
      title: state.selectedTarget ? state.selectedTarget.name : tab.title,
      context: state.selectedContext,
      namespace: state.selectedNamespace,
      selectedTarget: state.selectedTarget,
      streamKey,
      searchQuery: state.searchQuery,
      searchCaseSensitive: state.searchCaseSensitive,
      onlyMatching: state.onlyMatching,
      levelFilter: state.levelFilter,
      excludeTerms: state.excludeTerms,
      fieldFilter: state.fieldFilter,
      following: state.following,
      scrollTop: currentScrollTop ?? tab.scrollTop,
      wrapLines: state.wrapLines,
      structuredJsonMode: state.structuredJsonMode,
      workbenchTab: state.workbenchTab,
      selectionAnchorId: state.selectionAnchorId,
      selectionFocusId: state.selectionFocusId,
      cachedLogs: state.logs,
      cachedDroppedCount: state.droppedCount,
    };
  });

  // 限制后台非活跃异目标 Tab 快照数量，防止多 Tab 内存膨胀
  let kept = 0;
  for (let i = updated.length - 1; i >= 0; i--) {
    if (updated[i].id === state.activeTabId) continue;
    if (updated[i].cachedLogs.length > 0) {
      kept++;
      if (kept > MAX_BACKGROUND_CACHED_TABS) {
        updated[i] = { ...updated[i], cachedLogs: [], cachedDroppedCount: 0 };
      }
    }
  }
  return updated;
}

export const useAppStore = create<AppStoreState>((set, get) => ({
  envStatus: null,
  preferences: null,
  contexts: [],
  selectedContext: "",
  namespaces: [],
  namespacesRestricted: false,
  namespaceWarning: null,
  selectedNamespace: "",

  resources: null,
  loadingContexts: false,
  loadingResources: false,
  connectionError: null,

  sidebarFilter: "",
  sidebarCollapsed: false,
  commandPaletteOpen: false,

  activeNav: "services",
  servicesViewMode: "workloads",
  workbenchTab: "overview",

  tabs: [],
  activeTabId: null,
  activeStreamKey: null,
  tabRestoreScrollNonce: 0,

  selectedTarget: null,
  activeSessionId: 0,
  logs: [],
  droppedCount: 0,
  following: true,
  unreadWhilePaused: 0,
  streamStatus: "stopped",
  streamStatusReason: null,
  streamError: null,

  searchQuery: "",
  searchCaseSensitive: false,
  onlyMatching: false,
  activeMatchIndex: 0,
  levelFilter: "all",
  excludeTerms: [],
  fieldFilter: null,
  wrapLines: true,
  structuredJsonMode: true,

  selectionAnchorId: null,
  selectionFocusId: null,
  copyToast: null,

  inspectedLogEntry: null,
  contextWindow: null,

  eventsState: null,
  loadingEvents: false,

  pinnedTargets: [],
  portForwards: [],
  servicesState: null,
  portForwardPrefill: null,

  restartPermission: null,
  checkingRestartPermission: false,
  pendingRestart: null,
  rolloutProgress: null,
  rolloutTriggerError: null,
  forceShowLogSource: false,

  initialize: async () => {
    set({ loadingContexts: true, connectionError: null });
    try {
      const [envStatus, prefs, activeForwards] = await Promise.all([
        checkEnvironment(),
        getPreferences(),
        listPortForwards().catch(() => [] as PortForwardEntry[]),
      ]);
      set({
        envStatus,
        preferences: prefs,
        pinnedTargets: prefs.pinnedTargets ?? [],
        portForwards: activeForwards,
      });

      if (!envStatus.ok) {
        set({ loadingContexts: false });
        return;
      }

      const contexts = await listContexts();
      set({ contexts });

      if (contexts.length === 0) {
        set({ loadingContexts: false });
        return;
      }

      const chosen =
        (prefs.lastContext && contexts.some((c) => c.name === prefs.lastContext)
          ? prefs.lastContext
          : contexts.find((c) => c.isCurrent)?.name) ?? contexts[0].name;

      set({ loadingContexts: false });
      await get().selectContext(chosen);
    } catch (err) {
      set({
        loadingContexts: false,
        connectionError: asKubectlError(err),
      });
    }
  },

  updateKubectlPath: async (path) => {
    const envStatus = await setKubectlPath(path);
    set({ envStatus });
    if (envStatus.ok) {
      await get().initialize();
    }
  },

  selectContext: async (contextName) => {
    await cancelRolloutTracking().catch(() => {});
    await stopLogStream();
    const curNav = get().activeNav;
    const nextNav = curNav === "session" ? "services" : curNav;
    set({
      selectedContext: contextName,
      selectedNamespace: "",
      namespaces: [],
      resources: null,
      servicesState: null,
      selectedTarget: null,
      activeTabId: null,
      activeStreamKey: null,
      activeNav: nextNav,
      logs: [],
      droppedCount: 0,
      selectionAnchorId: null,
      selectionFocusId: null,
      eventsState: null,
      restartPermission: null,
      pendingRestart: null,
      rolloutProgress: null,
      rolloutTriggerError: null,
      forceShowLogSource: false,
      streamStatus: "stopped",
      connectionError: null,
      loadingResources: true,
    });

    const ctxObj = get().contexts.find((c) => c.name === contextName);
    const defaultNs = ctxObj?.defaultNamespace ?? null;

    try {
      const nsResult = await listNamespaces(contextName, defaultNs);
      const prefs = get().preferences;
      const remembered = prefs?.lastNamespaceByContext?.[contextName];
      const chosenNs =
        (remembered && nsResult.namespaces.includes(remembered)
          ? remembered
          : defaultNs && nsResult.namespaces.includes(defaultNs)
            ? defaultNs
            : nsResult.namespaces[0]) ?? "default";

      set({
        namespaces: nsResult.namespaces,
        namespacesRestricted: nsResult.restricted,
        namespaceWarning: nsResult.warning,
      });

      await get().selectNamespace(chosenNs);
    } catch (err) {
      set({
        loadingResources: false,
        connectionError: asKubectlError(err),
      });
    }
  },

  selectNamespace: async (namespace) => {
    const context = get().selectedContext;
    if (!context || !namespace) return;

    await cancelRolloutTracking().catch(() => {});
    await stopLogStream();
    const curNav = get().activeNav;
    const nextNav = curNav === "session" ? "services" : curNav;
    set({
      selectedNamespace: namespace,
      selectedTarget: null,
      servicesState: null,
      activeTabId: null,
      activeStreamKey: null,
      activeNav: nextNav,
      logs: [],
      droppedCount: 0,
      selectionAnchorId: null,
      selectionFocusId: null,
      eventsState: null,
      restartPermission: null,
      pendingRestart: null,
      rolloutProgress: null,
      rolloutTriggerError: null,
      forceShowLogSource: false,
      streamStatus: "stopped",
      connectionError: null,
      loadingResources: true,
    });

    await saveLastSelection(context, namespace).catch(() => {});
    const prefs = get().preferences;
    if (prefs) {
      set({
        preferences: {
          ...prefs,
          lastContext: context,
          lastNamespaceByContext: {
            ...prefs.lastNamespaceByContext,
            [context]: namespace,
          },
        },
      });
    }

    await get().refreshResources();
    if (get().activeNav === "port_forwards") {
      void get().loadServices();
    }
  },

  addManualNamespace: async (namespace) => {
    const context = get().selectedContext;
    const trimmed = namespace.trim();
    if (!context || !trimmed) return;
    await addCustomNamespace(context, trimmed);
    const cur = get().namespaces;
    if (!cur.includes(trimmed)) {
      set({ namespaces: [...cur, trimmed].sort() });
    }
    await get().selectNamespace(trimmed);
  },

  refreshResources: async () => {
    const { selectedContext, selectedNamespace } = get();
    if (!selectedContext || !selectedNamespace) return;

    set({ loadingResources: true, connectionError: null });
    try {
      const snapshot = await listResources(selectedContext, selectedNamespace);
      const curTarget = get().selectedTarget;
      let nextTarget = curTarget;

      if (curTarget) {
        if (
          curTarget.kind === "Deployment" &&
          snapshot.deployments.status === "loaded"
        ) {
          const found = snapshot.deployments.data.find(
            (d) => d.name === curTarget.name,
          );
          if (found) {
            nextTarget = {
              ...curTarget,
              pods: found.pods,
              relatedUids: found.relatedUids,
              desiredReplicas: found.desiredReplicas,
              readyReplicas: found.readyReplicas,
            };
          }
        } else if (
          curTarget.kind === "StatefulSet" &&
          snapshot.statefulsets.status === "loaded"
        ) {
          const found = snapshot.statefulsets.data.find(
            (s) => s.name === curTarget.name,
          );
          if (found) {
            nextTarget = {
              ...curTarget,
              pods: found.pods,
              relatedUids: found.relatedUids,
              desiredReplicas: found.desiredReplicas,
              readyReplicas: found.readyReplicas,
            };
          }
        } else if (
          curTarget.kind === "Job" &&
          snapshot.jobs.status === "loaded"
        ) {
          const found = snapshot.jobs.data.find(
            (j) => j.name === curTarget.name,
          );
          if (found) {
            nextTarget = {
              ...curTarget,
              pods: found.pods,
              relatedUids: found.relatedUids,
              desiredReplicas: found.desiredReplicas,
              readyReplicas: found.readyReplicas,
            };
          }
        } else if (curTarget.kind === "Pod") {
          const found = snapshot.allPods.find((p) => p.name === curTarget.name);
          if (found) {
            nextTarget = {
              ...curTarget,
              pods: [found],
              relatedUids: [found.uid],
              desiredReplicas: found.totalContainers,
              readyReplicas: found.readyContainers,
            };
          }
        }
      }

      set((state) => ({
        resources: snapshot,
        loadingResources: false,
        selectedTarget: nextTarget,
        tabs:
          nextTarget && nextTarget !== curTarget && state.activeTabId
            ? state.tabs.map((tab) =>
                tab.id === state.activeTabId
                  ? { ...tab, selectedTarget: nextTarget }
                  : tab,
              )
            : state.tabs,
      }));
    } catch (err) {
      set({
        loadingResources: false,
        connectionError: asKubectlError(err),
      });
    }
  },

  setSidebarFilter: (val) => set({ sidebarFilter: val }),
  toggleSidebar: () => set((s) => ({ sidebarCollapsed: !s.sidebarCollapsed })),
  setCommandPaletteOpen: (open) => set({ commandPaletteOpen: open }),

  navigateTo: (nav, currentScrollTop) => {
    const state = get();
    const savedTabs =
      state.activeNav === "session" && state.activeTabId
        ? saveCurrentTabIntoList(state, currentScrollTop)
        : state.tabs;
    set({
      tabs: savedTabs,
      activeNav: nav,
    });
    if (nav === "port_forwards") {
      void get().loadServices();
    }
  },

  setServicesViewMode: (mode) => set({ servicesViewMode: mode }),

  goBackToOverview: (currentScrollTop) => {
    get().navigateTo("services", currentScrollTop);
  },

  goBackInWorkbench: (currentScrollTop) => {
    const state = get();
    if (state.workbenchTab !== "overview") {
      const savedTabs = state.activeTabId
        ? saveCurrentTabIntoList(state, currentScrollTop)
        : state.tabs;
      set({
        tabs: savedTabs.map((t) =>
          t.id === state.activeTabId ? { ...t, workbenchTab: "overview" } : t,
        ),
        workbenchTab: "overview",
      });
      if (state.selectedTarget && !state.eventsState) {
        void get().loadTargetEvents();
      }
      return;
    }
    get().goBackToOverview(currentScrollTop);
  },

  setWorkbenchTab: (tab) => {
    const state = get();
    set({
      workbenchTab: tab,
      tabs: state.tabs.map((t) =>
        t.id === state.activeTabId ? { ...t, workbenchTab: tab } : t,
      ),
    });
    if ((tab === "events" || tab === "overview") && state.selectedTarget && !state.eventsState) {
      void get().loadTargetEvents();
    }
    if (tab === "logs") {
      void ensureActiveLogStream(get, set);
    }
  },

  duplicateTab: async (tabId, currentScrollTop) => {
    const state = get();
    const savedTabs = saveCurrentTabIntoList(state, currentScrollTop);
    const source = savedTabs.find((t) => t.id === tabId);
    if (!source) return;

    const newId = nextTabId();
    const cloned: LogTab = {
      ...source,
      id: newId,
      title: source.selectedTarget ? source.selectedTarget.name : source.title,
    };

    const insertIdx = savedTabs.findIndex((t) => t.id === tabId) + 1;
    const nextTabs = [
      ...savedTabs.slice(0, insertIdx),
      cloned,
      ...savedTabs.slice(insertIdx),
    ];

    set({ tabs: nextTabs });
    await get().switchTab(newId);
  },

  switchTab: async (tabId, currentScrollTop) => {
    const state = get();
    if (tabId === state.activeTabId) {
      set({ activeNav: "session" });
      return;
    }

    const savedTabs = saveCurrentTabIntoList(state, currentScrollTop);
    const targetTab = savedTabs.find((t) => t.id === tabId);
    if (!targetTab) return;

    const canReuseStream =
      targetTab.streamKey !== null &&
      targetTab.streamKey === state.activeStreamKey;

    if (!canReuseStream) {
      await cancelRolloutTracking().catch(() => {});
    }

    const needContextSync =
      targetTab.context && targetTab.context !== state.selectedContext;
    const needNamespaceSync =
      targetTab.namespace && targetTab.namespace !== state.selectedNamespace;

    set({
      tabs: savedTabs,
      activeTabId: tabId,
      activeNav: "session",
      selectedTarget: targetTab.selectedTarget,
      searchQuery: targetTab.searchQuery,
      searchCaseSensitive: targetTab.searchCaseSensitive,
      onlyMatching: targetTab.onlyMatching,
      activeMatchIndex: 0,
      levelFilter: targetTab.levelFilter,
      excludeTerms: targetTab.excludeTerms,
      fieldFilter: targetTab.fieldFilter,
      following: targetTab.following,
      wrapLines: targetTab.wrapLines,
      structuredJsonMode: targetTab.structuredJsonMode,
      workbenchTab: targetTab.workbenchTab,
      selectionAnchorId: targetTab.selectionAnchorId,
      selectionFocusId: targetTab.selectionFocusId,
      inspectedLogEntry: null,
      contextWindow: null,
      eventsState: null,
      rolloutProgress: null,
      rolloutTriggerError: null,
      forceShowLogSource: false,
      tabRestoreScrollNonce: state.tabRestoreScrollNonce + 1,
    });

    if (needContextSync) {
      set({ selectedContext: targetTab.context });
      const ctxObj = get().contexts.find((c) => c.name === targetTab.context);
      const nsRes = await listNamespaces(
        targetTab.context,
        ctxObj?.defaultNamespace ?? null,
      ).catch(() => null);
      if (nsRes) {
        set({
          namespaces: nsRes.namespaces,
          namespacesRestricted: nsRes.restricted,
          namespaceWarning: nsRes.warning,
        });
      }
    }
    if (needContextSync || needNamespaceSync) {
      if (targetTab.namespace) {
        set({ selectedNamespace: targetTab.namespace });
        void get().refreshResources();
      }
    }

    if (targetTab.workbenchTab === "events" || targetTab.workbenchTab === "overview") {
      void get().loadTargetEvents();
    }

    if (canReuseStream) {
      if (
        targetTab.selectedTarget?.kind === "Deployment" &&
        targetTab.context &&
        targetTab.namespace
      ) {
        void checkDeploymentRestartPermission(
          targetTab.context,
          targetTab.namespace,
          targetTab.selectedTarget.name,
        ).then((perm) => set({ restartPermission: perm }));
      }
      return;
    }

    if (!targetTab.selectedTarget || !targetTab.context || !targetTab.namespace) {
      await stopLogStream();
      set({
        activeStreamKey: null,
        logs: [],
        droppedCount: 0,
        streamStatus: "stopped",
        streamStatusReason: null,
        streamError: null,
      });
      return;
    }

    const cached = targetTab.cachedLogs;
    const hasCachedLive = cached.length > 0 && !targetTab.selectedTarget.previousMode;

    set({
      logs: hasCachedLive ? cached : [],
      droppedCount: hasCachedLive ? targetTab.cachedDroppedCount : 0,
      unreadWhilePaused: 0,
      streamError: null,
      streamStatusReason: null,
      restartPermission: null,
      checkingRestartPermission:
        targetTab.selectedTarget.kind === "Deployment",
    });

    if (targetTab.selectedTarget.kind === "Deployment") {
      void checkDeploymentRestartPermission(
        targetTab.context,
        targetTab.namespace,
        targetTab.selectedTarget.name,
      )
        .then((perm) => set({ restartPermission: perm, checkingRestartPermission: false }))
        .catch(() => set({ checkingRestartPermission: false }));
    }

    if (targetTab.workbenchTab !== "logs") {
      await stopLogStream();
      set({
        activeStreamKey: null,
        streamStatus: "stopped",
      });
      return;
    }

    const resolved = resolveLogTargets(targetTab.selectedTarget);
    if (resolved.length === 0) return;

    const sinceTime = hasCachedLive
      ? ([...cached]
          .reverse()
          .find((l) => l.kind === "stdout" && l.timestamp)?.timestamp ?? null)
      : null;

    set({ activeStreamKey: targetTab.streamKey });

    await launchStream(
      targetTab.context,
      targetTab.namespace,
      resolved,
      targetTab.selectedTarget.previousMode,
      hasCachedLive,
      sinceTime,
      set,
      get,
    );
  },

  closeTab: async (tabId) => {
    const state = get();
    const idx = state.tabs.findIndex((t) => t.id === tabId);
    if (idx === -1) return;

    const remaining = state.tabs.filter((t) => t.id !== tabId);
    if (tabId !== state.activeTabId) {
      set({ tabs: remaining });
      return;
    }

    if (remaining.length === 0) {
      await cancelRolloutTracking().catch(() => {});
      await stopLogStream();
      set({
        tabs: [],
        activeTabId: null,
        activeStreamKey: null,
        activeNav: "services",
        selectedTarget: null,
        logs: [],
        droppedCount: 0,
        streamStatus: "stopped",
        streamStatusReason: null,
        streamError: null,
        selectionAnchorId: null,
        selectionFocusId: null,
        inspectedLogEntry: null,
        contextWindow: null,
        eventsState: null,
      });
      return;
    }

    const nextTab = remaining[Math.min(idx, remaining.length - 1)];
    set({ tabs: remaining });
    await get().switchTab(nextTab.id);
  },

  switchTabByIndex: async (index, currentScrollTop) => {
    const { tabs } = get();
    if (tabs.length === 0) return;
    const target =
      index >= tabs.length ? tabs[tabs.length - 1] : tabs[Math.max(0, index)];
    if (target) {
      await get().switchTab(target.id, currentScrollTop);
    }
  },

  openTargetLogs: async ({
    uid,
    kind,
    name,
    pods,
    relatedUids,
    desiredReplicas,
    readyReplicas,
    podName,
    containerName,
    previousMode = false,
    initialTab = "overview",
    forceNewTab = false,
  }) => {
    const state = get();
    const { selectedContext, selectedNamespace, tabs } = state;
    if (!selectedContext || !selectedNamespace || pods.length === 0) return;

    // 若已存在同目标会话且非强制新开：直接切回该会话，不重复拉流
    if (!forceNewTab) {
      const existing = tabs.find(
        (t) =>
          t.context === selectedContext &&
          t.namespace === selectedNamespace &&
          t.selectedTarget?.kind === kind &&
          t.selectedTarget?.name === name,
      );
      if (existing) {
        await get().switchTab(existing.id);
        get().setWorkbenchTab(initialTab);
        if (
          podName &&
          containerName &&
          (get().selectedTarget?.selectedPodName !== podName ||
            get().selectedTarget?.selectedContainerName !== containerName)
        ) {
          await get().switchPodOrContainer(podName, containerName);
        }
        if (previousMode !== get().selectedTarget?.previousMode) {
          await get().setPreviousMode(previousMode, podName, containerName);
        }
        return;
      }
    }

    const defaultPod =
      podName ?? (pods.length > 1 ? ALL_PODS_SCOPE : pods[0].name);
    const allContainerNames = new Set(
      pods.flatMap((p) => p.containers.map((c) => c.name)),
    );
    const defaultContainer =
      containerName ??
      (allContainerNames.size > 1
        ? ALL_CONTAINERS_SCOPE
        : (pods[0].containers[0]?.name ?? ""));

    if (!defaultContainer) return;

    const nextTarget: SelectedTarget = {
      uid,
      kind,
      name,
      pods,
      relatedUids,
      desiredReplicas,
      readyReplicas,
      selectedPodName: defaultPod,
      selectedContainerName: defaultContainer,
      previousMode,
    };

    const resolved = resolveLogTargets(nextTarget);
    if (resolved.length === 0) return;

    const streamKey = computeStreamKey(
      selectedContext,
      selectedNamespace,
      nextTarget,
    );
    const targetKey = `${selectedContext}/${selectedNamespace}/${kind}/${name}`;
    const savedExcludes =
      state.preferences?.excludeTermsByTarget?.[targetKey] ?? [];

    await cancelRolloutTracking().catch(() => {});

    const savedTabs =
      state.activeNav === "session" && state.activeTabId
        ? saveCurrentTabIntoList(state)
        : tabs;
    const newId = nextTabId();
    const newTab: LogTab = {
      ...createEmptyTab(newId, selectedContext, selectedNamespace, initialTab),
      title: name,
      selectedTarget: nextTarget,
      streamKey,
      excludeTerms: savedExcludes,
      following: !previousMode,
    };

    if (initialTab !== "logs") {
      await stopLogStream();
    }

    set({
      tabs: [...savedTabs, newTab],
      activeTabId: newId,
      activeNav: "session",
      workbenchTab: initialTab,
      activeStreamKey: initialTab === "logs" ? streamKey : null,
      streamStatus: initialTab === "logs" ? "connecting" : "stopped",
      selectedTarget: nextTarget,
      following: !previousMode,
      unreadWhilePaused: 0,
      logs: [],
      droppedCount: 0,
      selectionAnchorId: null,
      selectionFocusId: null,
      searchQuery: "",
      searchCaseSensitive: false,
      onlyMatching: false,
      activeMatchIndex: 0,
      levelFilter: "all",
      excludeTerms: savedExcludes,
      fieldFilter: null,
      inspectedLogEntry: null,
      contextWindow: null,
      streamError: null,
      streamStatusReason: null,
      eventsState: null,
      restartPermission: null,
      checkingRestartPermission: kind === "Deployment",
      pendingRestart: null,
      rolloutProgress: null,
      rolloutTriggerError: null,
      forceShowLogSource: false,
    });

    if (kind === "Deployment") {
      void checkDeploymentRestartPermission(selectedContext, selectedNamespace, name)
        .then((perm) => {
          const cur = get().selectedTarget;
          if (cur?.kind === "Deployment" && cur.name === name) {
            set({ restartPermission: perm, checkingRestartPermission: false });
          }
        })
        .catch(() => {
          set({
            restartPermission: {
              allowed: false,
              reason: "无法确认重启权限（已禁用重启，不影响日志查看）",
              degraded: true,
            },
            checkingRestartPermission: false,
          });
        });
    }

    if (initialTab === "events" || initialTab === "overview") {
      void get().loadTargetEvents();
    }

    if (initialTab === "logs") {
      await launchStream(
        selectedContext,
        selectedNamespace,
        resolved,
        previousMode,
        false,
        null,
        set,
        get,
      );
    }
  },

  switchPodOrContainer: async (podName, containerName) => {
    const { selectedTarget, selectedContext, selectedNamespace, activeTabId, tabs } =
      get();
    if (!selectedTarget || !selectedContext || !selectedNamespace) return;

    let nextContainer = containerName ?? selectedTarget.selectedContainerName;
    if (podName !== ALL_PODS_SCOPE) {
      const pod = selectedTarget.pods.find((p) => p.name === podName);
      if (
        pod &&
        nextContainer !== ALL_CONTAINERS_SCOPE &&
        !pod.containers.some((c) => c.name === nextContainer)
      ) {
        nextContainer =
          pod.containers.length > 1
            ? ALL_CONTAINERS_SCOPE
            : (pod.containers[0]?.name ?? "");
      }
    }

    const nextTarget: SelectedTarget = {
      ...selectedTarget,
      selectedPodName: podName,
      selectedContainerName: nextContainer,
    };
    const resolved = resolveLogTargets(nextTarget);
    if (resolved.length === 0) return;

    const streamKey = computeStreamKey(
      selectedContext,
      selectedNamespace,
      nextTarget,
    );

    set({
      tabs: tabs.map((t) =>
        t.id === activeTabId
          ? { ...t, selectedTarget: nextTarget, streamKey }
          : t,
      ),
      activeStreamKey: streamKey,
      selectedTarget: nextTarget,
      following: !nextTarget.previousMode,
      unreadWhilePaused: 0,
      logs: [],
      droppedCount: 0,
      selectionAnchorId: null,
      selectionFocusId: null,
      activeMatchIndex: 0,
      streamError: null,
      streamStatusReason: null,
    });

    await launchStream(
      selectedContext,
      selectedNamespace,
      resolved,
      nextTarget.previousMode,
      false,
      null,
      set,
      get,
    );
  },

  setPreviousMode: async (previous, podName, containerName) => {
    const { selectedTarget, selectedContext, selectedNamespace, activeTabId, tabs } =
      get();
    if (!selectedTarget || !selectedContext || !selectedNamespace) return;

    const nextTarget: SelectedTarget = {
      ...selectedTarget,
      selectedPodName: podName ?? selectedTarget.selectedPodName,
      selectedContainerName: containerName ?? selectedTarget.selectedContainerName,
      previousMode: previous,
    };
    const resolved = resolveLogTargets(nextTarget);
    if (resolved.length === 0) return;

    const streamKey = computeStreamKey(
      selectedContext,
      selectedNamespace,
      nextTarget,
    );

    set({
      tabs: tabs.map((t) =>
        t.id === activeTabId
          ? { ...t, selectedTarget: nextTarget, streamKey }
          : t,
      ),
      activeStreamKey: streamKey,
      selectedTarget: nextTarget,
      following: !previous,
      unreadWhilePaused: 0,
      logs: [],
      droppedCount: 0,
      selectionAnchorId: null,
      selectionFocusId: null,
      activeMatchIndex: 0,
      streamError: null,
      streamStatusReason: null,
    });

    await launchStream(
      selectedContext,
      selectedNamespace,
      resolved,
      previous,
      false,
      null,
      set,
      get,
    );
  },

  reconnectStream: async () => {
    const { selectedTarget, selectedContext, selectedNamespace, logs } = get();
    if (!selectedTarget || !selectedContext || !selectedNamespace) return;

    const resolved = resolveLogTargets(selectedTarget);
    if (resolved.length === 0) return;

    const lastTs =
      !selectedTarget.previousMode
        ? ([...logs]
            .reverse()
            .find((l) => l.kind === "stdout" && l.timestamp)?.timestamp ?? null)
        : null;

    await launchStream(
      selectedContext,
      selectedNamespace,
      resolved,
      selectedTarget.previousMode,
      !selectedTarget.previousMode,
      lastTs,
      set,
      get,
    );
  },

  setFollowing: (following) =>
    set((state) => ({
      following,
      unreadWhilePaused: following ? 0 : state.unreadWhilePaused,
    })),

  jumpToBottom: () =>
    set({
      following: true,
      unreadWhilePaused: 0,
    }),

  setSearchQuery: (query) => set({ searchQuery: query, activeMatchIndex: 0 }),
  toggleCaseSensitive: () =>
    set((state) => ({
      searchCaseSensitive: !state.searchCaseSensitive,
      activeMatchIndex: 0,
    })),
  toggleOnlyMatching: () =>
    set((state) => ({
      onlyMatching: !state.onlyMatching,
      activeMatchIndex: 0,
    })),
  setActiveMatchIndex: (idx) => set({ activeMatchIndex: idx }),
  setLevelFilter: (levelFilter) => set({ levelFilter, activeMatchIndex: 0 }),

  addExcludeTerm: async (term) => {
    const cleaned = term.trim();
    const { excludeTerms, selectedContext, selectedNamespace, selectedTarget, preferences } =
      get();
    if (!cleaned || excludeTerms.includes(cleaned)) return;
    const next = [...excludeTerms, cleaned];
    set({ excludeTerms: next, activeMatchIndex: 0 });
    if (selectedContext && selectedNamespace && selectedTarget) {
      const targetKey = `${selectedContext}/${selectedNamespace}/${selectedTarget.kind}/${selectedTarget.name}`;
      await saveExcludeTerms(targetKey, next).catch(() => {});
      if (preferences) {
        set({
          preferences: {
            ...preferences,
            excludeTermsByTarget: {
              ...preferences.excludeTermsByTarget,
              [targetKey]: next,
            },
          },
        });
      }
    }
  },

  removeExcludeTerm: async (term) => {
    const { excludeTerms, selectedContext, selectedNamespace, selectedTarget, preferences } =
      get();
    const next = excludeTerms.filter((t) => t !== term);
    set({ excludeTerms: next, activeMatchIndex: 0 });
    if (selectedContext && selectedNamespace && selectedTarget) {
      const targetKey = `${selectedContext}/${selectedNamespace}/${selectedTarget.kind}/${selectedTarget.name}`;
      await saveExcludeTerms(targetKey, next).catch(() => {});
      if (preferences) {
        set({
          preferences: {
            ...preferences,
            excludeTermsByTarget: {
              ...preferences.excludeTermsByTarget,
              [targetKey]: next,
            },
          },
        });
      }
    }
  },

  setFieldFilter: (fieldFilter) => set({ fieldFilter, activeMatchIndex: 0 }),
  toggleWrapLines: () => set((s) => ({ wrapLines: !s.wrapLines })),
  toggleStructuredJsonMode: () =>
    set((s) => ({ structuredJsonMode: !s.structuredJsonMode })),
  openJsonInspector: (entry) => set({ inspectedLogEntry: entry }),

  openContextWindow: async (anchorId) => {
    try {
      const res = await getLogContextWindow(anchorId, 20);
      if (res) {
        set({ contextWindow: res });
      }
    } catch {
      // 忽略单次提取异常
    }
  },

  closeContextWindow: () => set({ contextWindow: null }),

  copyTextToClipboard: async (text, toastLabel = "已复制") => {
    try {
      await copyPlainText(text);
      set({ copyToast: toastLabel });
      setTimeout(() => {
        if (get().copyToast === toastLabel) {
          set({ copyToast: null });
        }
      }, 2200);
    } catch (err) {
      const msg = `复制失败：${String(err)}`;
      set({ copyToast: msg });
      setTimeout(() => {
        if (get().copyToast === msg) {
          set({ copyToast: null });
        }
      }, 2800);
    }
  },

  selectLine: (id, extendShift) =>
    set((state) => {
      if (extendShift && state.selectionAnchorId !== null) {
        return { selectionFocusId: id };
      }
      return { selectionAnchorId: id, selectionFocusId: id };
    }),

  setSelectionRange: (anchorId, focusId) =>
    set({ selectionAnchorId: anchorId, selectionFocusId: focusId }),

  clearSelection: () => set({ selectionAnchorId: null, selectionFocusId: null }),

  copySelectedLogs: async () => {
    const {
      selectionAnchorId,
      selectionFocusId,
      searchQuery,
      searchCaseSensitive,
      onlyMatching,
      levelFilter,
      excludeTerms,
      fieldFilter,
      selectedTarget,
      forceShowLogSource,
    } = get();

    if (selectionAnchorId === null || selectionFocusId === null || !selectedTarget) {
      return;
    }

    const includeSource =
      forceShowLogSource || resolveLogTargets(selectedTarget).length > 1;
    const criteria: LogFilterCriteria = {
      query: searchQuery.trim() || null,
      caseSensitive: searchCaseSensitive,
      onlyMatching,
      levelFilter,
      excludeTerms,
      fieldFilter,
    };
    try {
      const res = await copyLogSelection({
        startId: selectionAnchorId,
        endId: selectionFocusId,
        criteria,
        includeSource,
      });
      const msg = res.truncatedFromStart
        ? `已复制 ${res.lineCount} 行（部分早期行已超出内存上限）`
        : `已复制 ${res.lineCount} 行`;
      set({ copyToast: msg });
      setTimeout(() => {
        if (get().copyToast === msg) {
          set({ copyToast: null });
        }
      }, 2400);
    } catch (err) {
      const msg = `复制失败：${String(err)}`;
      set({ copyToast: msg });
      setTimeout(() => {
        if (get().copyToast === msg) {
          set({ copyToast: null });
        }
      }, 3000);
    }
  },

  openPortForwardForTarget: (prefill, currentScrollTop) => {
    const state = get();
    const savedTabs =
      state.activeNav === "session" && state.activeTabId
        ? saveCurrentTabIntoList(state, currentScrollTop)
        : state.tabs;
    set({
      tabs: savedTabs,
      portForwardPrefill: prefill,
      activeNav: "port_forwards",
    });
    void get().loadServices();
  },

  clearPortForwardPrefill: () => set({ portForwardPrefill: null }),

  loadTargetEvents: async () => {
    const { selectedContext, selectedNamespace, selectedTarget } = get();
    if (!selectedContext || !selectedNamespace || !selectedTarget) return;

    set({ loadingEvents: true });
    try {
      const state = await listTargetEvents(
        selectedContext,
        selectedNamespace,
        selectedTarget.relatedUids,
      );
      set({ eventsState: state, loadingEvents: false });
    } catch (err) {
      set({
        eventsState: { status: "error", data: asKubectlError(err) },
        loadingEvents: false,
      });
    }
  },

  togglePinTarget: async (target) => {
    try {
      const updated = await togglePinnedTarget(target);
      set({ pinnedTargets: updated });
    } catch {
      // 忽略
    }
  },

  openPinnedTarget: async (pin) => {
    if (get().selectedContext !== pin.context) {
      await get().selectContext(pin.context);
    }
    if (get().selectedNamespace !== pin.namespace) {
      await get().selectNamespace(pin.namespace);
    }
    const snap = get().resources;
    if (!snap) return;

    if (pin.kind === "Deployment" && snap.deployments.status === "loaded") {
      const dep = snap.deployments.data.find((d) => d.name === pin.name);
      if (dep && dep.pods.length > 0) {
        await get().openTargetLogs({
          uid: dep.uid,
          kind: dep.kind,
          name: dep.name,
          pods: dep.pods,
          relatedUids: dep.relatedUids,
          desiredReplicas: dep.desiredReplicas,
          readyReplicas: dep.readyReplicas,
        });
      }
      return;
    }
    if (pin.kind === "StatefulSet" && snap.statefulsets.status === "loaded") {
      const sts = snap.statefulsets.data.find((s) => s.name === pin.name);
      if (sts && sts.pods.length > 0) {
        await get().openTargetLogs({
          uid: sts.uid,
          kind: sts.kind,
          name: sts.name,
          pods: sts.pods,
          relatedUids: sts.relatedUids,
          desiredReplicas: sts.desiredReplicas,
          readyReplicas: sts.readyReplicas,
        });
      }
      return;
    }
    if (pin.kind === "Job" && snap.jobs.status === "loaded") {
      const job = snap.jobs.data.find((j) => j.name === pin.name);
      if (job && job.pods.length > 0) {
        await get().openTargetLogs({
          uid: job.uid,
          kind: job.kind,
          name: job.name,
          pods: job.pods,
          relatedUids: job.relatedUids,
          desiredReplicas: job.desiredReplicas,
          readyReplicas: job.readyReplicas,
        });
      }
      return;
    }
    const pod = snap.allPods.find((p) => p.name === pin.name);
    if (pod) {
      await get().openTargetLogs({
        uid: pod.uid,
        kind: "Pod",
        name: pod.name,
        pods: [pod],
        relatedUids: [pod.uid],
        podName: pod.name,
      });
    }
  },

  loadServices: async () => {
    const { selectedContext, selectedNamespace } = get();
    if (!selectedContext || !selectedNamespace) return;
    try {
      const res = await listServices(selectedContext, selectedNamespace);
      set({ servicesState: res });
    } catch (err) {
      set({ servicesState: { status: "error", data: asKubectlError(err) } });
    }
  },

  createPortForward: async (req) => {
    const created = await startPortForward(req, (updated) => {
      set((state) => {
        const idx = state.portForwards.findIndex((f) => f.id === updated.id);
        if (idx === -1) {
          return { portForwards: [...state.portForwards, updated] };
        }
        const next = [...state.portForwards];
        next[idx] = updated;
        return { portForwards: next };
      });
    });
    set((state) => ({
      portForwards: state.portForwards.some((f) => f.id === created.id)
        ? state.portForwards
        : [...state.portForwards, created],
    }));

    const prefs = get().preferences;
    if (prefs) {
      const key = `${req.context}/${req.namespace}`;
      const existing = prefs.savedPortForwardsByTarget[key] ?? [];
      const rule = {
        targetKind: req.targetKind,
        targetName: req.targetName,
        localPort: req.localPort,
        remotePort: req.remotePort,
      };
      const dup = existing.some(
        (r) =>
          r.targetKind === rule.targetKind &&
          r.targetName === rule.targetName &&
          r.localPort === rule.localPort &&
          r.remotePort === rule.remotePort,
      );
      if (!dup) {
        set({
          preferences: {
            ...prefs,
            savedPortForwardsByTarget: {
              ...prefs.savedPortForwardsByTarget,
              [key]: [rule, ...existing].slice(0, 8),
            },
          },
        });
      }
    }
  },

  stopPortForwardById: async (id) => {
    await stopPortForward(id);
    set((state) => ({
      portForwards: state.portForwards.filter((f) => f.id !== id),
    }));
  },

  openForwardInBrowser: async (port) => {
    await openLocalForwardUrl(port);
  },

  openRestartDialog: (params) => {
    const { selectedContext, selectedNamespace, selectedTarget, restartPermission } =
      get();
    if (!selectedContext || !selectedNamespace) return;

    const isDeployment = params.kind === "Deployment";
    const defaultMode: "rollout" | "direct" = isDeployment ? "rollout" : "direct";
    const sameCurrentDeployment =
      isDeployment &&
      selectedTarget?.kind === "Deployment" &&
      selectedTarget.name === params.name;

    const firstPodName = params.pods[0]?.name;
    const needRolloutCheck =
      isDeployment && (!sameCurrentDeployment || !restartPermission);
    const needPodDeleteCheck = Boolean(firstPodName);

    set({
      rolloutTriggerError: null,
      pendingRestart: {
        context: selectedContext,
        namespace: selectedNamespace,
        kind: params.kind,
        name: params.name,
        uid: params.uid,
        pods: params.pods,
        relatedUids: params.relatedUids,
        desiredReplicas: params.desiredReplicas,
        readyReplicas: params.readyReplicas,
        mode: defaultMode,
        rolloutPermission: isDeployment
          ? sameCurrentDeployment
            ? restartPermission
            : null
          : null,
        checkingRolloutPerm: needRolloutCheck,
        podDeletePermission: needPodDeleteCheck
          ? null
          : {
              allowed: false,
              reason: "当前无可重启的 Pod",
              degraded: false,
            },
        checkingPodDeletePerm: needPodDeleteCheck,
        executing: false,
        error: null,
      },
    });

    if (needRolloutCheck) {
      void checkDeploymentRestartPermission(
        selectedContext,
        selectedNamespace,
        params.name,
      )
        .then((perm) => {
          const cur = get().pendingRestart;
          if (
            cur &&
            cur.kind === params.kind &&
            cur.name === params.name &&
            cur.namespace === selectedNamespace
          ) {
            set({
              pendingRestart: {
                ...cur,
                rolloutPermission: perm,
                checkingRolloutPerm: false,
              },
            });
          }
        })
        .catch(() => {
          const cur = get().pendingRestart;
          if (cur && cur.kind === params.kind && cur.name === params.name) {
            set({
              pendingRestart: {
                ...cur,
                rolloutPermission: {
                  allowed: false,
                  reason: "无法确认重启权限（已禁用重启，不影响日志查看）",
                  degraded: true,
                },
                checkingRolloutPerm: false,
              },
            });
          }
        });
    }

    if (needPodDeleteCheck && firstPodName) {
      void checkPodDeletePermission(
        selectedContext,
        selectedNamespace,
        firstPodName,
      )
        .then((perm) => {
          const cur = get().pendingRestart;
          if (
            cur &&
            cur.pods[0]?.name === firstPodName &&
            cur.namespace === selectedNamespace
          ) {
            set({
              pendingRestart: {
                ...cur,
                podDeletePermission: perm,
                checkingPodDeletePerm: false,
              },
            });
          }
        })
        .catch(() => {
          const cur = get().pendingRestart;
          if (cur && cur.pods[0]?.name === firstPodName) {
            set({
              pendingRestart: {
                ...cur,
                podDeletePermission: {
                  allowed: false,
                  reason: "无法确认删除 Pod 权限（已禁用重启）",
                  degraded: true,
                },
                checkingPodDeletePerm: false,
              },
            });
          }
        });
    }
  },

  setPendingRestartMode: (mode) =>
    set((s) =>
      s.pendingRestart
        ? {
            pendingRestart: {
              ...s.pendingRestart,
              mode: s.pendingRestart.kind === "Deployment" ? mode : "direct",
              error: null,
            },
          }
        : {},
    ),

  closeRestartDialog: () => set({ pendingRestart: null }),

  confirmRestart: async () => {
    const pending = get().pendingRestart;
    if (!pending || pending.executing) return;

    if (pending.mode === "rollout" && pending.kind === "Deployment") {
      const { context, namespace, name: deploymentName } = pending;
      set({
        pendingRestart: null,
        rolloutTriggerError: null,
        forceShowLogSource: true,
      });

      // 若从外部列表右键触发滚动重启：自动打开该 Deployment 的日志页以实时跟踪新副本
      const curTarget = get().selectedTarget;
      if (
        (!curTarget ||
          curTarget.kind !== "Deployment" ||
          curTarget.name !== deploymentName ||
          get().activeNav !== "session") &&
        pending.pods.length > 0 &&
        pending.uid
      ) {
        await get().openTargetLogs({
          uid: pending.uid,
          kind: "Deployment",
          name: deploymentName,
          pods: pending.pods,
          relatedUids: pending.relatedUids ?? [pending.uid],
          desiredReplicas: pending.desiredReplicas,
          readyReplicas: pending.readyReplicas,
          initialTab: "logs",
        });
      }

      const latestTarget = get().selectedTarget;
      if (latestTarget?.previousMode) {
        await get().setPreviousMode(false);
      }

      const containerFilter =
        latestTarget &&
        latestTarget.kind === "Deployment" &&
        latestTarget.name === deploymentName &&
        latestTarget.selectedContainerName !== ALL_CONTAINERS_SCOPE
          ? latestTarget.selectedContainerName
          : null;

      let knownNewPods = 0;
      try {
        await triggerDeploymentRolloutRestart({
          context,
          namespace,
          deploymentName,
          containerFilter,
          onProgress: (ev) => {
            set({ rolloutProgress: ev });
            if (ev.newPodNames.length > knownNewPods || ev.finished) {
              knownNewPods = ev.newPodNames.length;
              void get().refreshResources();
            }
          },
        });
      } catch (err) {
        const kerr = asKubectlError(err);
        set({
          rolloutTriggerError: `${kerr.kind}: ${"detail" in kerr ? kerr.detail : ""}`,
        });
      }
      return;
    }

    // 直接重启 Pod（delete pod，由控制器拉起新 Pod）
    if (pending.pods.length === 0) return;
    set({
      pendingRestart: { ...pending, executing: true, error: null },
    });

    try {
      for (const pod of pending.pods) {
        await restartPodDirect(pending.context, pending.namespace, pod.name);
      }
      const msg =
        pending.pods.length === 1
          ? `已触发重启 ${pending.pods[0].name}`
          : `已触发重启 ${pending.pods.length} 个 Pod`;

      set({
        pendingRestart: null,
        copyToast: msg,
      });
      setTimeout(() => {
        if (get().copyToast === msg) {
          set({ copyToast: null });
        }
      }, 2800);

      void get().refreshResources();
      setTimeout(() => {
        void get().refreshResources();
      }, 2500);
    } catch (err) {
      const kerr = asKubectlError(err);
      const detail = "detail" in kerr ? kerr.detail : String(err);
      const cur = get().pendingRestart;
      if (cur) {
        set({
          pendingRestart: {
            ...cur,
            executing: false,
            error: detail || kerr.kind,
          },
        });
      }
    }
  },

  dismissRolloutBanner: () => {
    void cancelRolloutTracking().catch(() => {});
    set({ rolloutProgress: null, rolloutTriggerError: null });
  },
}));

async function ensureActiveLogStream(
  get: () => AppStoreState,
  set: (
    partial:
      | Partial<AppStoreState>
      | ((state: AppStoreState) => Partial<AppStoreState>),
  ) => void,
) {
  const state = get();
  const { selectedContext, selectedNamespace, selectedTarget, activeStreamKey, streamStatus, logs } =
    state;
  if (!selectedContext || !selectedNamespace || !selectedTarget) return;

  const targetKey = computeStreamKey(selectedContext, selectedNamespace, selectedTarget);
  if (!targetKey) return;
  if (
    activeStreamKey === targetKey &&
    (streamStatus === "streaming" || streamStatus === "connecting" || streamStatus === "completed")
  ) {
    return;
  }

  const resolved = resolveLogTargets(selectedTarget);
  if (resolved.length === 0) return;

  const hasCachedLive = logs.length > 0 && !selectedTarget.previousMode;
  const sinceTime = hasCachedLive
    ? ([...logs]
        .reverse()
        .find((l) => l.kind === "stdout" && l.timestamp)?.timestamp ?? null)
    : null;

  set({ activeStreamKey: targetKey });
  await launchStream(
    selectedContext,
    selectedNamespace,
    resolved,
    selectedTarget.previousMode,
    hasCachedLive,
    sinceTime,
    set,
    get,
  );
}

async function launchStream(
  context: string,
  namespace: string,
  targets: LogSourceTarget[],
  previous: boolean,
  preserveExisting: boolean,
  sinceTime: string | null,
  set: (
    partial:
      | Partial<AppStoreState>
      | ((state: AppStoreState) => Partial<AppStoreState>),
  ) => void,
  get: () => AppStoreState,
) {
  const sessionId = await startLogStream({
    context,
    namespace,
    targets,
    tailLines: previous ? 2000 : 500,
    previous,
    sinceTime,
    preserveExisting,
    onEvent: (ev: LogStreamEvent) => {
      const current = get().activeSessionId;
      if (ev.sessionId !== current) return;

      if (ev.type === "reset") {
        set({ logs: [], droppedCount: 0 });
        return;
      }

      if (ev.type === "statusChanged") {
        set({
          streamStatus: ev.status,
          streamStatusReason: ev.reason,
          streamError: ev.error,
        });
        return;
      }

      if (ev.type === "batch") {
        set((state) => {
          const merged =
            state.logs.length + ev.entries.length > MAX_CLIENT_LINES
              ? [
                  ...state.logs.slice(
                    state.logs.length + ev.entries.length - MAX_CLIENT_LINES,
                  ),
                  ...ev.entries,
                ]
              : [...state.logs, ...ev.entries];

          return {
            logs: merged,
            droppedCount: ev.droppedCount,
            unreadWhilePaused: state.following
              ? 0
              : state.unreadWhilePaused + ev.entries.length,
          };
        });
      }
    },
  });

  set({ activeSessionId: sessionId });
}

function asKubectlError(err: unknown): KubectlError {
  if (typeof err === "object" && err !== null && "kind" in err) {
    return err as KubectlError;
  }
  return {
    kind: "command_failed",
    exit_code: null,
    detail: typeof err === "string" ? err : String(err),
  };
}
