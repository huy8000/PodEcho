import { create } from "zustand";
import { useSettingsStore } from "./settingsStore";
import {
  activateKubeconfig,
  addCustomNamespace,
  cancelRolloutTracking,
  checkDeploymentRestartPermission,
  checkEnvironment,
  checkPodDeletePermission,
  copyLogSelection,
  copyPlainText,
  discoverApiResources,
  getLogContextWindow,
  getNodeMetrics,
  getPodMetrics,
  getPreferences,
  listContexts,
  listNamespaces,
  listNetworkTopology,
  listPortForwards,
  listResources,
  listServices,
  listTargetEvents,
  openLocalForwardUrl,
  restartPodDirect,
  saveExcludeTerms,
  saveLastSelection,
  setActiveKubeconfigSource,
  setKubectlPath,
  startLogStream,
  startNamespaceWatch,
  startPortForward,
  stopDynamicWatch,
  stopLogStream as stopBackendLogStream,
  stopNamespaceWatch as stopBackendNamespaceWatch,
  stopPortForward,
  togglePinnedTarget,
  triggerDeploymentRolloutRestart,
} from "../api/tauri";
import {
  ALL_CONTAINERS_SCOPE,
  ALL_PODS_SCOPE,
  type AppPreferences,
  type ClusterSearchItem,
  type ContextWindowResult,
  type DiscoverySnapshot,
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
  type LogTimeRange,
  type MetricsResult,
  type NamespaceNetworkTopology,
  type NamespaceResourcesSnapshot,
  type NavSection,
  type NodeMetricItem,
  type PinnedTarget,
  type PodItem,
  type PodMetricItem,
  type PortForwardEntry,
  type PortForwardPrefill,
  type PortForwardRequest,
  type ResourceLoadState,
  type RestartPermissionStatus,
  type RolloutProgressEvent,
  type SelectedTarget,
  type StreamStatus,
  type WatchState,
  type WorkbenchTab,
  type WorkloadKind,
} from "../types/k8s";

const MAX_CLIENT_LINES = 50_000;
let resourceRequest = 0;
let watchRequest = 0;
let scopeSelection = 0;
let sourceRevision = 0;
let initializationRequest = 0;
let restartDialogId = 0;
let logRequest = 0;
let pendingLogOperation = Promise.resolve();
let pendingNamespaceWatchOperation = Promise.resolve();

function queueLogOperation(operation: () => Promise<void>) {
  const next = pendingLogOperation.then(operation);
  pendingLogOperation = next.catch(() => {});
  return next;
}

function stopLogStream() {
  const request = ++logRequest;
  return queueLogOperation(async () => {
    if (request === logRequest) await stopBackendLogStream();
  });
}

function queueNamespaceWatch(operation: () => Promise<void>) {
  const next = pendingNamespaceWatchOperation.then(operation);
  pendingNamespaceWatchOperation = next.catch(() => {});
  return next;
}

function stopNamespaceWatch() {
  const request = ++watchRequest;
  return queueNamespaceWatch(async () => {
    if (request === watchRequest) await stopBackendNamespaceWatch();
  });
}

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
    logBufferId: null,
    logTimeRange: "default",
    logSinceCustom: null,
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
    } else if (
      pod.containers.some((c) => c.name === target.selectedContainerName) ||
      pod.initContainers.some((c) => c.name === target.selectedContainerName)
    ) {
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
  logTimeRange: LogTimeRange = "default",
  logSinceCustom: string | null = null,
): string | null {
  if (!context || !namespace || !target) return null;
  const resolved = resolveLogTargets(target)
    .map((t) => `${t.podName}/${t.containerName}`)
    .sort()
    .join(",");
  const timePart =
    target.previousMode
      ? "prev"
      : logTimeRange === "custom"
        ? `custom:${logSinceCustom ?? ""}`
        : logTimeRange;
  return `${context}|${namespace}|${target.previousMode ? "prev" : "live"}|${timePart}|${resolved}`;
}

function matchesScope(state: AppStoreState, context: string, namespace: string) {
  return state.selectedContext === context && state.selectedNamespace === namespace;
}

function updateTargetFromResources(
  target: SelectedTarget,
  snapshot: NamespaceResourcesSnapshot,
): SelectedTarget {
  if (target.kind === "Pod") {
    const pod = snapshot.allPods.find((item) => item.uid === target.uid);
    return pod
      ? {
          ...target,
          pods: [pod],
          desiredReplicas: pod.totalContainers,
          readyReplicas: pod.readyContainers,
        }
      : target;
  }

  const workloads = target.kind === "Deployment"
    ? snapshot.deployments
    : target.kind === "StatefulSet" ? snapshot.statefulsets : snapshot.jobs;
  const workload = workloads.status === "loaded"
    ? workloads.data.find((item) => item.uid === target.uid)
    : undefined;
  if (!workload || target.previousMode) return target;

  const next = {
    ...target,
    pods: workload.pods,
    relatedUids: workload.relatedUids,
    desiredReplicas: workload.desiredReplicas,
    readyReplicas: workload.readyReplicas,
  };

  if (workload.pods.length === 0) return next;
  if (
    target.selectedPodName !== ALL_PODS_SCOPE &&
    !workload.pods.some((pod) => pod.name === target.selectedPodName)
  ) {
    next.selectedPodName = workload.pods.length === 1
      ? workload.pods[0].name
      : ALL_PODS_SCOPE;
  }
  if (resolveLogTargets(next).length === 0) {
    next.selectedContainerName = ALL_CONTAINERS_SCOPE;
  }
  return next;
}

interface ConnectionWorkspace {
  tabs: LogTab[];
  activeTabId: string | null;
  activeNav: NavSection;
  context: string;
  namespace: string;
}

interface AppStoreState {
  envStatus: EnvironmentStatus | null;
  preferences: AppPreferences | null;
  appScreen: "home" | "workspace";
  connectionWorkspaces: Map<number | null, ConnectionWorkspace>;
  switchingKubeconfig: { id: number | null } | null;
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
  workbenchTab: WorkbenchTab;

  // 左侧垂直会话列表（无空白占位页）
  tabs: LogTab[];
  activeTabId: string | null;
  activeStreamKey: string | null;
  tabRestoreScrollNonce: number;

  selectedTarget: SelectedTarget | null;
  logBufferId: number | null;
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

  // v1.2: 网络拓扑、时间范围日志、YAML/Describe 与容器终端
  networkTopology: NamespaceNetworkTopology | null;
  loadingNetwork: boolean;
  networkError: KubectlError | null;
  logTimeRange: LogTimeRange;
  logSinceCustom: string | null;
  inspectTarget: { kind: string; name: string } | null;
  terminalTarget: { podName: string; containerName: string } | null;

  // v1.3: Watch 实时同步、API Discovery、通用资源与 Metrics
  namespaceWatchState: WatchState | "idle";
  namespaceWatchMessage: string | null;
  podMetrics: MetricsResult<PodMetricItem> | null;
  nodeMetrics: MetricsResult<NodeMetricItem> | null;
  discovery: DiscoverySnapshot | null;
  loadingDiscovery: boolean;
  discoveryError: KubectlError | null;
  selectedResourceId: string | null;
  pendingResourceDetail: {
    descriptorId: string;
    namespace: string;
    name: string;
  } | null;
  pendingNetworkServiceName: string | null;

  // 统一重启弹窗状态（支持滚动重启与直接重启 Pod）
  restartPermission: RestartPermissionStatus | null;
  checkingRestartPermission: boolean;
  pendingRestart: {
    id: number;
    completedPods: number;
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

  initialize: (preferences?: AppPreferences) => Promise<void>;
  openCluster: (id: number, currentScrollTop?: number) => Promise<void>;
  returnToClustersHome: (currentScrollTop?: number) => void;
  applyKubeconfigPreferences: (
    preferences: AppPreferences,
    currentScrollTop?: number,
    options?: { openWorkspace?: boolean; changedSourceId?: number },
  ) => Promise<void>;
  switchKubeconfig: (id: number, currentScrollTop?: number) => Promise<void>;
  updateKubectlPath: (path: string | null) => Promise<void>;
  selectContext: (contextName: string, preferredNamespace?: string) => Promise<void>;
  selectNamespace: (namespace: string) => Promise<void>;
  addManualNamespace: (namespace: string) => Promise<void>;
  refreshResources: () => Promise<void>;
  setSidebarFilter: (val: string) => void;
  toggleSidebar: () => void;
  setCommandPaletteOpen: (open: boolean) => void;

  // 导航与会话操作
  navigateTo: (nav: Exclude<NavSection, "session">, currentScrollTop?: number) => void;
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
  setLogTimeRange: (range: LogTimeRange, customIso?: string | null) => Promise<void>;
  startNamespaceWatchSession: (context: string, namespace: string) => Promise<void>;
  loadPodMetrics: (context?: string, namespace?: string) => Promise<void>;
  loadNodeMetrics: (context?: string) => Promise<void>;
  loadDiscovery: (forceRefresh?: boolean) => Promise<void>;
  setSelectedResourceId: (id: string | null) => void;
  clearPendingResourceDetail: () => void;
  clearPendingNetworkServiceName: () => void;
  openGlobalSearchItem: (item: ClusterSearchItem) => Promise<void>;
  openInspectFor: (kind: string, name: string) => void;
  openTerminalFor: (podName: string, containerName: string) => void;
  loadNetworkTopology: () => Promise<void>;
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
    context: string;
    namespace: string;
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
  return state.tabs.map((tab) => {
    if (tab.id !== state.activeTabId) return tab;
    const streamKey = computeStreamKey(
      state.selectedContext,
      state.selectedNamespace,
      state.selectedTarget,
      state.logTimeRange,
      state.logSinceCustom,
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
      logBufferId: state.logBufferId,
      logTimeRange: state.logTimeRange,
      logSinceCustom: state.logSinceCustom,
    };
  });
}

export const useAppStore = create<AppStoreState>((set, get) => ({
  envStatus: null,
  preferences: null,
  appScreen: "home",
  connectionWorkspaces: new Map(),
  switchingKubeconfig: null,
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
  workbenchTab: "overview",

  tabs: [],
  activeTabId: null,
  activeStreamKey: null,
  tabRestoreScrollNonce: 0,

  selectedTarget: null,
  logBufferId: null,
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

  networkTopology: null,
  loadingNetwork: false,
  networkError: null,
  logTimeRange: "default",
  logSinceCustom: null,
  inspectTarget: null,
  terminalTarget: null,

  namespaceWatchState: "idle",
  namespaceWatchMessage: null,
  podMetrics: null,
  nodeMetrics: null,
  discovery: null,
  loadingDiscovery: false,
  discoveryError: null,
  selectedResourceId: null,
  pendingResourceDetail: null,
  pendingNetworkServiceName: null,

  restartPermission: null,
  checkingRestartPermission: false,
  pendingRestart: null,
  rolloutProgress: null,
  rolloutTriggerError: null,
  forceShowLogSource: false,

  initialize: async (preferences) => {
    const request = ++initializationRequest;
    const workspace = preferences
      ? get().connectionWorkspaces.get(preferences.activeKubeconfigId)
      : undefined;
    const previousEnv = get().envStatus;
    set({ loadingContexts: true, connectionError: null });
    try {
      const [envStatus, prefs] = await Promise.all([
        preferences && previousEnv?.ok ? previousEnv : checkEnvironment(),
        preferences ?? getPreferences(),
      ]);
      if (request !== initializationRequest) return;
      setActiveKubeconfigSource(prefs.activeKubeconfigId ?? null);
      set({
        envStatus,
        preferences: prefs,
        pinnedTargets: prefs.pinnedTargets ?? [],
      });

      if (!envStatus.ok) {
        set({ loadingContexts: false });
        return;
      }

      let activePrefs = prefs;
      if (
        !preferences &&
        useSettingsStore.getState().autoOpenLastCluster &&
        activePrefs.kubeconfigs.length > 0
      ) {
        set({ appScreen: "workspace" });
      }

      if (get().appScreen === "home" || activePrefs.kubeconfigs.length === 0) {
        set({
          appScreen: "home",
          contexts: [],
          namespaces: [],
          selectedContext: "",
          selectedNamespace: "",
          resources: null,
          portForwards: [],
          loadingContexts: false,
          loadingResources: false,
        });
        return;
      }

      if (activePrefs.activeKubeconfigId === null) {
        activePrefs = await activateKubeconfig(activePrefs.kubeconfigs[0].id);
        if (request !== initializationRequest) return;
        setActiveKubeconfigSource(activePrefs.activeKubeconfigId ?? null);
        set({
          preferences: activePrefs,
          pinnedTargets: activePrefs.pinnedTargets ?? [],
        });
      }

      const [contexts, portForwards] = await Promise.all([
        listContexts(),
        listPortForwards().catch(() => [] as PortForwardEntry[]),
      ]);
      if (request !== initializationRequest) return;
      set({ contexts, portForwards, loadingContexts: false });
      if (contexts.length === 0) return;

      const restoredTab =
        workspace?.activeNav === "session"
          ? workspace.tabs.find((tab) => tab.id === workspace.activeTabId)
          : undefined;
      if (restoredTab && contexts.some((context) => context.name === restoredTab.context)) {
        await get().switchTab(restoredTab.id);
        return;
      }

      const remembered = workspace?.context || activePrefs.lastContext;
      const chosen =
        contexts.find((context) => context.name === remembered) ??
        contexts.find((context) => context.isCurrent) ??
        contexts[0];
      if (workspace?.activeNav === "port_forwards") set({ activeNav: "port_forwards" });
      await get().selectContext(
        chosen.name,
        workspace?.context === chosen.name ? workspace.namespace : undefined,
      );
    } catch (err) {
      if (request !== initializationRequest) return;
      set({ loadingContexts: false, connectionError: asKubectlError(err) });
    }
  },

  openCluster: async (id, currentScrollTop) => {
    const state = get();
    if (state.appScreen === "workspace") {
      return get().switchKubeconfig(id, currentScrollTop);
    }
    if (state.switchingKubeconfig) return;
    set({ switchingKubeconfig: { id } });
    try {
      const updated = await activateKubeconfig(id);
      get().applyKubeconfigPreferences(updated, undefined, { openWorkspace: true });
    } finally {
      set({ switchingKubeconfig: null });
    }
  },

  returnToClustersHome: (currentScrollTop) => {
    const state = get();
    const currentId = state.preferences?.activeKubeconfigId ?? null;
    const workspaces = new Map(state.connectionWorkspaces);
    if (
      state.appScreen === "workspace" &&
      currentId !== null &&
      state.selectedContext &&
      state.selectedNamespace
    ) {
      workspaces.set(currentId, {
        tabs: saveCurrentTabIntoList(state, currentScrollTop),
        activeTabId: state.activeTabId,
        activeNav: state.activeNav,
        context: state.selectedContext,
        namespace: state.selectedNamespace,
      });
    }
    initializationRequest++;
    sourceRevision++;
    scopeSelection++;
    resourceRequest++;
    watchRequest++;
    logRequest++;
    void cancelRolloutTracking().catch(() => {});
    void stopNamespaceWatch().catch(() => {});
    void stopDynamicWatch().catch(() => {});
    void stopLogStream().catch(() => {});
    set({
      appScreen: "home",
      connectionWorkspaces: workspaces,
      namespaceWatchState: "idle",
      namespaceWatchMessage: null,
      streamStatus: "stopped",
      rolloutProgress: null,
      rolloutTriggerError: null,
      commandPaletteOpen: false,
      pendingRestart: null,
      loadingContexts: false,
      loadingResources: false,
      connectionError: null,
    });
  },

  switchKubeconfig: async (id, currentScrollTop) => {
    const state = get();
    if (state.switchingKubeconfig || state.preferences?.activeKubeconfigId === id) return;
    set({ switchingKubeconfig: { id } });
    try {
      const preferences = await activateKubeconfig(id);
      await get().applyKubeconfigPreferences(preferences, currentScrollTop);
    } finally {
      set({ switchingKubeconfig: null });
    }
  },

  applyKubeconfigPreferences: (
    preferences,
    currentScrollTop,
    { openWorkspace = false, changedSourceId } = {},
  ) => {
    const state = get();
    const currentId = state.preferences?.activeKubeconfigId ?? null;
    const activeId = preferences.activeKubeconfigId;
    const availableIds = new Set(preferences.kubeconfigs.map((profile) => profile.id));
    const workspaces = new Map(
      [...state.connectionWorkspaces].filter(
        ([id]) => id !== null && id !== changedSourceId && availableIds.has(id),
      ),
    );
    if (preferences.kubeconfigs.length === 0) {
      initializationRequest++;
      sourceRevision++;
      scopeSelection++;
      resourceRequest++;
      watchRequest++;
      logRequest++;
      void cancelRolloutTracking().catch(() => {});
      void stopNamespaceWatch().catch(() => {});
      void stopDynamicWatch().catch(() => {});
      void stopLogStream().catch(() => {});
      setActiveKubeconfigSource(null);
      set({
        appScreen: "home",
        preferences,
        connectionWorkspaces: workspaces,
        selectedContext: "",
        selectedNamespace: "",
        contexts: [],
        namespaces: [],
        resources: null,
        discovery: null,
        loadingDiscovery: false,
        discoveryError: null,
        nodeMetrics: null,
        podMetrics: null,
        namespaceWatchState: "idle",
        namespaceWatchMessage: null,
        selectedResourceId: null,
        pendingResourceDetail: null,
        pendingNetworkServiceName: null,
        tabs: [],
        activeTabId: null,
        activeStreamKey: null,
        selectedTarget: null,
        logs: [],
        streamStatus: "stopped",
        pinnedTargets: [],
        portForwards: [],
        servicesState: null,
        loadingContexts: false,
        loadingResources: false,
        connectionError: null,
      });
      return Promise.resolve();
    }
    if (state.appScreen === "home" && !openWorkspace) {
      setActiveKubeconfigSource(activeId);
      set({
        preferences,
        pinnedTargets: preferences.pinnedTargets,
        connectionWorkspaces: workspaces,
      });
      return Promise.resolve();
    }
    if (currentId === activeId && !openWorkspace && activeId !== changedSourceId) {
      set({ preferences, connectionWorkspaces: workspaces });
      return Promise.resolve();
    }
    if (
      currentId !== null &&
      availableIds.has(currentId) &&
      state.appScreen === "workspace" &&
      currentId !== changedSourceId &&
      state.selectedContext &&
      state.selectedNamespace
    ) {
      workspaces.set(currentId, {
        tabs: saveCurrentTabIntoList(state, currentScrollTop),
        activeTabId: state.activeTabId,
        activeNav: state.activeNav,
        context: state.selectedContext,
        namespace: state.selectedNamespace,
      });
    }
    sourceRevision++;
    scopeSelection++;
    resourceRequest++;
    watchRequest++;
    logRequest++;
    void stopNamespaceWatch().catch(() => {});
    void stopDynamicWatch().catch(() => {});
    setActiveKubeconfigSource(activeId);
    set({
      appScreen: "workspace",
      preferences,
      connectionWorkspaces: workspaces,
      selectedContext: "",
      selectedNamespace: "",
      contexts: [],
      namespaces: [],
      namespacesRestricted: false,
      namespaceWarning: null,
      resources: null,
      loadingResources: false,
      activeNav: "services",
      commandPaletteOpen: false,
      tabs: workspaces.get(activeId)?.tabs ?? [],
      activeTabId: null,
      activeStreamKey: null,
      selectedTarget: null,
      logBufferId: null,
      logs: [],
      droppedCount: 0,
      unreadWhilePaused: 0,
      streamStatus: "stopped",
      streamStatusReason: null,
      streamError: null,
      eventsState: null,
      loadingEvents: false,
      selectionAnchorId: null,
      selectionFocusId: null,
      inspectedLogEntry: null,
      contextWindow: null,
      pinnedTargets: preferences.pinnedTargets,
      portForwards: [],
      servicesState: null,
      portForwardPrefill: null,
      networkTopology: null,
      loadingNetwork: false,
      networkError: null,
      logTimeRange: "default",
      logSinceCustom: null,
      inspectTarget: null,
      terminalTarget: null,
      discovery: null,
      loadingDiscovery: false,
      discoveryError: null,
      nodeMetrics: null,
      podMetrics: null,
      namespaceWatchState: "idle",
      namespaceWatchMessage: null,
      selectedResourceId: null,
      pendingResourceDetail: null,
      pendingNetworkServiceName: null,
      restartPermission: null,
      checkingRestartPermission: false,
      pendingRestart: null,
      rolloutProgress: null,
      rolloutTriggerError: null,
      forceShowLogSource: false,
      copyToast: null,
    });
    return get().initialize(preferences);
  },

  updateKubectlPath: async (path) => {
    const envStatus = await setKubectlPath(path);
    set({ envStatus });
    if (envStatus.ok) {
      if (get().appScreen === "workspace") {
        await get().initialize();
      } else if (!get().preferences) {
        const prefs = await getPreferences().catch(() => null);
        if (prefs) set({ preferences: prefs });
      }
    }
  },

  selectContext: async (contextName, preferredNamespace) => {
    const selection = ++scopeSelection;
    resourceRequest++;
    watchRequest++;
    const stopping = Promise.all([
      cancelRolloutTracking().catch(() => {}),
      stopNamespaceWatch().catch(() => {}),
      stopDynamicWatch().catch(() => {}),
      stopLogStream(),
    ]);
    const curNav = get().activeNav;
    const nextNav = curNav === "session" ? "services" : curNav;
    set({
      selectedContext: contextName,
      selectedNamespace: "",
      namespaces: [],
      resources: null,
      servicesState: null,
      networkTopology: null,
      networkError: null,
      loadingNetwork: false,
      inspectTarget: null,
      terminalTarget: null,
      discovery: null,
      loadingDiscovery: false,
      discoveryError: null,
      nodeMetrics: null,
      podMetrics: null,
      namespaceWatchState: "idle",
      namespaceWatchMessage: null,
      selectedResourceId: null,
      pendingResourceDetail: null,
      pendingNetworkServiceName: null,
      selectedTarget: null,
      activeTabId: null,
      tabs: saveCurrentTabIntoList(get()),
      activeStreamKey: null,
      logBufferId: null,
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
    const defaultNs = ctxObj?.defaultNamespace || "default";

    try {
      const [nsResult] = await Promise.all([listNamespaces(contextName, defaultNs), stopping]);
      if (selection !== scopeSelection) return;
      const prefs = get().preferences;
      const remembered = preferredNamespace || prefs?.lastNamespaceByContext?.[contextName];
      const chosenNs =
        (remembered && nsResult.namespaces.includes(remembered)
          ? remembered
          : defaultNs && nsResult.namespaces.includes(defaultNs)
            ? defaultNs
            : nsResult.namespaces.includes("default")
              ? "default"
              : nsResult.namespaces[0]) ?? "default";

      set({
        namespaces: nsResult.namespaces,
        namespacesRestricted: nsResult.restricted,
        namespaceWarning: nsResult.warning,
      });

      await get().selectNamespace(chosenNs);
    } catch (err) {
      if (selection !== scopeSelection) return;
      set({
        loadingResources: false,
        connectionError: asKubectlError(err),
      });
    }
  },

  selectNamespace: async (namespace) => {
    const context = get().selectedContext;
    if (!context || !namespace) return;

    const selection = ++scopeSelection;
    resourceRequest++;
    watchRequest++;
    const stopping = Promise.all([
      cancelRolloutTracking().catch(() => {}),
      stopNamespaceWatch().catch(() => {}),
      stopLogStream(),
    ]);
    const curNav = get().activeNav;
    const nextNav = curNav === "session" ? "services" : curNav;
    set({
      selectedNamespace: namespace,
      resources: null,
      podMetrics: null,
      namespaceWatchState: "connecting",
      namespaceWatchMessage: null,
      selectedTarget: null,
      servicesState: null,
      networkTopology: null,
      networkError: null,
      loadingNetwork: false,
      inspectTarget: null,
      terminalTarget: null,
      activeTabId: null,
      tabs: saveCurrentTabIntoList(get()),
      activeStreamKey: null,
      logBufferId: null,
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

    await stopping.catch(() => {});
    if (selection !== scopeSelection) return;
    await saveLastSelection(context, namespace).catch(() => {});
    if (selection !== scopeSelection) return;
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
    if (selection === scopeSelection) {
      void get().startNamespaceWatchSession(context, namespace);
      void get().loadPodMetrics(context, namespace);
    }
    if (get().activeNav === "port_forwards") {
      void get().loadServices();
    }
  },

  addManualNamespace: async (namespace) => {
    const context = get().selectedContext;
    const trimmed = namespace.trim();
    if (!context || !trimmed) return;
    const selectedSource = sourceRevision;
    await addCustomNamespace(context, trimmed);
    if (selectedSource !== sourceRevision || get().selectedContext !== context) return;
    const cur = get().namespaces;
    if (!cur.includes(trimmed)) {
      set({ namespaces: [...cur, trimmed].sort() });
    }
    await get().selectNamespace(trimmed);
  },

  refreshResources: async () => {
    const { selectedContext, selectedNamespace } = get();
    if (!selectedContext || !selectedNamespace) return;

    const request = ++resourceRequest;
    const current = () => request === resourceRequest &&
      matchesScope(get(), selectedContext, selectedNamespace);
    set({ loadingResources: true, connectionError: null });
    try {
      const snapshot = await listResources(selectedContext, selectedNamespace);
      if (!current()) return;
      const { selectedTarget, activeTabId, tabs } = get();
      const nextTarget = selectedTarget
        ? updateTargetFromResources(selectedTarget, snapshot)
        : null;

      set({
        resources: snapshot,
        loadingResources: false,
        selectedTarget: nextTarget,
        tabs: nextTarget && nextTarget !== selectedTarget
          ? tabs.map((tab) => tab.id === activeTabId
            ? { ...tab, selectedTarget: nextTarget }
            : tab)
          : tabs,
      });
      if (get().podMetrics?.availability === "available") {
        void get().loadPodMetrics(selectedContext, selectedNamespace);
      }
    } catch (err) {
      if (current()) {
        set({ loadingResources: false, connectionError: asKubectlError(err) });
      }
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
    } else if (nav === "network") {
      void get().loadNetworkTopology();
    }
  },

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
    const source = sourceRevision;
    const isCurrent = () => source === sourceRevision && get().activeTabId === tabId;
    if (tabId === state.activeTabId) {
      set({ activeNav: "session" });
      return;
    }

    const savedTabs = saveCurrentTabIntoList(state, currentScrollTop);
    const targetTab = savedTabs.find((tab) => tab.id === tabId);
    if (!targetTab) return;

    const scopeChanged = !matchesScope(state, targetTab.context, targetTab.namespace);
    const canReuseStream = Boolean(
      targetTab.streamKey && targetTab.streamKey === state.activeStreamKey,
    );
    if (scopeChanged) {
      scopeSelection++;
      resourceRequest++;
      watchRequest++;
    }
    const selection = scopeSelection;
    if (!canReuseStream) logRequest++;

    set({
      tabs: savedTabs,
      activeTabId: tabId,
      activeNav: "session",
      selectedContext: targetTab.context,
      selectedNamespace: targetTab.namespace,
      ...(scopeChanged && {
        resources: null,
        servicesState: null,
        networkTopology: null,
        networkError: null,
        loadingNetwork: false,
        podMetrics: null,
        namespaceWatchState: "connecting" as const,
        namespaceWatchMessage: null,
        connectionError: null,
      }),
      ...(targetTab.context !== state.selectedContext && {
        namespaces: [],
        namespacesRestricted: false,
        namespaceWarning: null,
        discovery: null,
        discoveryError: null,
        loadingDiscovery: false,
        nodeMetrics: null,
      }),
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
      logTimeRange: targetTab.logTimeRange ?? "default",
      logSinceCustom: targetTab.logSinceCustom ?? null,
      inspectTarget: null,
      terminalTarget: null,
      selectionAnchorId: !canReuseStream || state.logBufferId === targetTab.logBufferId
        ? targetTab.selectionAnchorId : null,
      selectionFocusId: !canReuseStream || state.logBufferId === targetTab.logBufferId
        ? targetTab.selectionFocusId : null,
      inspectedLogEntry: null,
      contextWindow: null,
      eventsState: null,
      pendingRestart: null,
      rolloutProgress: null,
      rolloutTriggerError: null,
      forceShowLogSource: false,
      restartPermission: null,
      checkingRestartPermission: targetTab.selectedTarget?.kind === "Deployment",
      tabRestoreScrollNonce: state.tabRestoreScrollNonce + 1,
      ...(!canReuseStream && {
        logBufferId: targetTab.logBufferId,
        activeStreamKey: null,
        logs: [],
        droppedCount: 0,
        unreadWhilePaused: 0,
        streamStatus: "stopped",
        streamStatusReason: null,
        streamError: null,
      }),
    });

    if (targetTab.context !== state.selectedContext) {
      const ctxObj = state.contexts.find((context) => context.name === targetTab.context);
      void listNamespaces(targetTab.context, ctxObj?.defaultNamespace || "default")
        .then((result) => {
          if (source !== sourceRevision || get().selectedContext !== targetTab.context) return;
          set({
            namespaces: result.namespaces,
            namespacesRestricted: result.restricted,
            namespaceWarning: result.warning,
          });
        })
        .catch(() => {});
    }
    if (scopeChanged) {
      const { context, namespace } = targetTab;
      void stopNamespaceWatch().catch(() => {});
      void get()
        .refreshResources()
        .then(() => {
          if (
            selection !== scopeSelection ||
            !matchesScope(get(), context, namespace)
          )
            return;
          void get().startNamespaceWatchSession(context, namespace);
          void get().loadPodMetrics(context, namespace);
        });
    }
    if (targetTab.workbenchTab !== "logs") void get().loadTargetEvents();
    if (targetTab.selectedTarget?.kind === "Deployment") {
      void checkDeploymentRestartPermission(
        targetTab.context, targetTab.namespace, targetTab.selectedTarget.name,
      ).then((permission) => {
        if (isCurrent()) {
          set({ restartPermission: permission, checkingRestartPermission: false });
        }
      }).catch(() => {
        if (isCurrent()) set({ checkingRestartPermission: false });
      });
    }

    if (canReuseStream) return;
    if (targetTab.workbenchTab !== "logs") {
      await Promise.all([cancelRolloutTracking().catch(() => {}), stopLogStream()]);
      return;
    }

    await cancelRolloutTracking().catch(() => {});
    if (isCurrent()) await ensureActiveLogStream(get, set);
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
        logBufferId: null,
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
    const selectedSource = sourceRevision;
    const { selectedContext, selectedNamespace, tabs } = state;
    if (!selectedContext || !selectedNamespace || pods.length === 0) return;

    // 若已存在同目标会话且非强制新开：直接切回该会话，不重复拉流
    if (!forceNewTab) {
      const existing = tabs.find(
        (t) =>
          t.context === selectedContext &&
          t.namespace === selectedNamespace &&
          t.selectedTarget?.uid === uid,
      );
      if (existing) {
        await get().switchTab(existing.id);
        if (selectedSource !== sourceRevision || get().activeTabId !== existing.id) return;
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

    logRequest++;
    await cancelRolloutTracking().catch(() => {});
    if (selectedSource !== sourceRevision || !matchesScope(get(), selectedContext, selectedNamespace) ||
        get().activeTabId !== state.activeTabId) return;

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
      if (selectedSource !== sourceRevision || !matchesScope(get(), selectedContext, selectedNamespace) ||
          get().activeTabId !== state.activeTabId) return;
    }

    set({
      tabs: [...savedTabs, newTab],
      activeTabId: newId,
      activeNav: "session",
      workbenchTab: initialTab,
      activeStreamKey: null,
      logBufferId: null,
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
      logTimeRange: "default",
      logSinceCustom: null,
      inspectTarget: null,
      terminalTarget: null,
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
          if (get().activeTabId === newId && cur?.uid === uid) {
            set({ restartPermission: perm, checkingRestartPermission: false });
          }
        })
        .catch(() => {
          if (get().activeTabId !== newId) return;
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

    if (initialTab === "logs") await ensureActiveLogStream(get, set);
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
          ? { ...t, selectedTarget: nextTarget, streamKey, logBufferId: null }
          : t,
      ),
      activeStreamKey: null,
      logBufferId: null,
      selectedTarget: nextTarget,
      following: !nextTarget.previousMode,
      unreadWhilePaused: 0,
      logs: [],
      droppedCount: 0,
      selectionAnchorId: null,
      selectionFocusId: null,
      inspectedLogEntry: null,
      contextWindow: null,
      activeMatchIndex: 0,
      streamError: null,
      streamStatusReason: null,
    });

    await ensureActiveLogStream(get, set);
  },

  setPreviousMode: async (previous, podName, containerName) => {
    const { selectedTarget, selectedContext, selectedNamespace, activeTabId, tabs } =
      get();
    if (!selectedTarget || !selectedContext || !selectedNamespace) return;

    let nextTarget: SelectedTarget = {
      ...selectedTarget,
      selectedPodName: podName ?? selectedTarget.selectedPodName,
      selectedContainerName: containerName ?? selectedTarget.selectedContainerName,
      previousMode: previous,
    };
    const resources = get().resources;
    if (!previous && resources) nextTarget = updateTargetFromResources(nextTarget, resources);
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
          ? { ...t, selectedTarget: nextTarget, streamKey, logBufferId: null }
          : t,
      ),
      activeStreamKey: null,
      logBufferId: null,
      selectedTarget: nextTarget,
      following: !previous,
      unreadWhilePaused: 0,
      logs: [],
      droppedCount: 0,
      selectionAnchorId: null,
      selectionFocusId: null,
      inspectedLogEntry: null,
      contextWindow: null,
      activeMatchIndex: 0,
      streamError: null,
      streamStatusReason: null,
    });

    await ensureActiveLogStream(get, set);
  },

  setLogTimeRange: async (range, customIso) => {
    const { selectedTarget, selectedContext, selectedNamespace, activeTabId, tabs } = get();
    if (!selectedTarget || !selectedContext || !selectedNamespace) return;
    const nextCustom = range === "custom" ? (customIso ?? get().logSinceCustom) : null;
    const streamKey = computeStreamKey(
      selectedContext,
      selectedNamespace,
      selectedTarget,
      range,
      nextCustom,
    );
    set({
      logTimeRange: range,
      logSinceCustom: nextCustom,
      tabs: tabs.map((t) =>
        t.id === activeTabId
          ? { ...t, logTimeRange: range, logSinceCustom: nextCustom, streamKey, logBufferId: null }
          : t,
      ),
      activeStreamKey: null,
      logBufferId: null,
      logs: [],
      droppedCount: 0,
      unreadWhilePaused: 0,
      selectionAnchorId: null,
      selectionFocusId: null,
      inspectedLogEntry: null,
      contextWindow: null,
      activeMatchIndex: 0,
      streamError: null,
      streamStatusReason: null,
    });
    if (get().workbenchTab === "logs" && !selectedTarget.previousMode) {
      await ensureActiveLogStream(get, set, true);
    }
  },

  openInspectFor: (kind, name) => {
    set({ inspectTarget: { kind, name } });
    get().setWorkbenchTab("inspect");
  },

  openTerminalFor: (podName, containerName) => {
    const state = get();
    const activeProfile = state.preferences?.kubeconfigs.find(
      (k) => k.id === state.preferences?.activeKubeconfigId,
    );
    if (activeProfile?.readOnly) {
      const msg = "当前集群处于只读模式，已禁止打开容器终端";
      set({ copyToast: msg });
      setTimeout(() => {
        if (get().copyToast === msg) set({ copyToast: null });
      }, 2800);
      return;
    }
    set({ terminalTarget: { podName, containerName } });
    get().setWorkbenchTab("terminal");
  },

  reconnectStream: async () => {
    await ensureActiveLogStream(get, set, true);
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
    const selectedSource = sourceRevision;
    const { excludeTerms, selectedContext, selectedNamespace, selectedTarget } =
      get();
    if (!cleaned || excludeTerms.includes(cleaned)) return;
    const next = [...excludeTerms, cleaned];
    set({ excludeTerms: next, activeMatchIndex: 0 });
    if (selectedContext && selectedNamespace && selectedTarget) {
      const targetKey = `${selectedContext}/${selectedNamespace}/${selectedTarget.kind}/${selectedTarget.name}`;
      await saveExcludeTerms(targetKey, next).catch(() => {});
      const { preferences } = get();
      if (selectedSource !== sourceRevision) return;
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
    const selectedSource = sourceRevision;
    const { excludeTerms, selectedContext, selectedNamespace, selectedTarget } =
      get();
    const next = excludeTerms.filter((t) => t !== term);
    set({ excludeTerms: next, activeMatchIndex: 0 });
    if (selectedContext && selectedNamespace && selectedTarget) {
      const targetKey = `${selectedContext}/${selectedNamespace}/${selectedTarget.kind}/${selectedTarget.name}`;
      await saveExcludeTerms(targetKey, next).catch(() => {});
      const { preferences } = get();
      if (selectedSource !== sourceRevision) return;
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
    const { logBufferId, activeTabId } = get();
    if (logBufferId === null) return;
    try {
      const res = await getLogContextWindow(logBufferId, anchorId, 20);
      if (res && get().logBufferId === logBufferId && get().activeTabId === activeTabId) {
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
      logBufferId,
    } = get();

    if (logBufferId === null || selectionAnchorId === null || selectionFocusId === null || !selectedTarget) {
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
        bufferId: logBufferId,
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
    const selectedSource = sourceRevision;
    const current = () => selectedSource === sourceRevision && matchesScope(get(), selectedContext, selectedNamespace) &&
      get().selectedTarget?.uid === selectedTarget.uid;

    set({ loadingEvents: true });
    try {
      const state = await listTargetEvents(
        selectedContext,
        selectedNamespace,
        selectedTarget.relatedUids,
      );
      if (current()) set({ eventsState: state, loadingEvents: false });
    } catch (err) {
      if (!current()) return;
      set({
        eventsState: { status: "error", data: asKubectlError(err) },
        loadingEvents: false,
      });
    }
  },

  togglePinTarget: async (target) => {
    const selectedSource = sourceRevision;
    try {
      const updated = await togglePinnedTarget(target);
      if (selectedSource === sourceRevision) set({ pinnedTargets: updated });
    } catch {
      // 忽略
    }
  },

  openPinnedTarget: async (pin) => {
    const selectedSource = sourceRevision;
    if (get().selectedContext !== pin.context) {
      await get().selectContext(pin.context);
    }
    if (selectedSource !== sourceRevision) return;
    if (get().selectedNamespace !== pin.namespace) {
      await get().selectNamespace(pin.namespace);
    }
    const snap = get().resources;
    if (selectedSource !== sourceRevision || !snap) return;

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
    const selectedSource = sourceRevision;
    const current = () => selectedSource === sourceRevision && matchesScope(get(), selectedContext, selectedNamespace);
    try {
      const res = await listServices(selectedContext, selectedNamespace);
      if (current()) set({ servicesState: res });
    } catch (err) {
      if (current()) {
        set({ servicesState: { status: "error", data: asKubectlError(err) } });
      }
    }
  },

  loadNetworkTopology: async () => {
    const { selectedContext, selectedNamespace } = get();
    if (!selectedContext || !selectedNamespace) return;
    const selectedSource = sourceRevision;
    const selection = scopeSelection;
    const current = () =>
      selectedSource === sourceRevision &&
      selection === scopeSelection &&
      matchesScope(get(), selectedContext, selectedNamespace);
    set({ loadingNetwork: true, networkError: null });
    try {
      const topo = await listNetworkTopology(selectedContext, selectedNamespace);
      if (current()) {
        set({ networkTopology: topo, loadingNetwork: false });
      }
    } catch (err) {
      if (current()) {
        set({
          loadingNetwork: false,
          networkError: asKubectlError(err),
        });
      }
    }
  },

  createPortForward: async (req) => {
    const sourceId = get().preferences?.activeKubeconfigId ?? null;
    const isActiveSource = () => (get().preferences?.activeKubeconfigId ?? null) === sourceId;
    const created = await startPortForward(req, (updated) => {
      if (!isActiveSource()) return;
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
    if (!isActiveSource()) return;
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

  startNamespaceWatchSession: async (context, namespace) => {
    if (!context || !namespace) return;
    const req = ++watchRequest;
    set({ namespaceWatchState: "connecting", namespaceWatchMessage: null });
    try {
      await queueNamespaceWatch(async () => {
        const current = () =>
          req === watchRequest && matchesScope(get(), context, namespace);
        if (!current()) return;
        await startNamespaceWatch(context, namespace, (event) => {
          if (!current()) return;
          const nextState: Partial<AppStoreState> = {
            namespaceWatchState: event.state,
            namespaceWatchMessage: event.message,
          };
          if (event.snapshot) {
            const { selectedTarget, activeTabId, tabs } = get();
            const nextTarget = selectedTarget
              ? updateTargetFromResources(selectedTarget, event.snapshot)
              : null;
            nextState.resources = event.snapshot;
            nextState.loadingResources = false;
            nextState.connectionError = null;
            nextState.selectedTarget = nextTarget;
            if (nextTarget && nextTarget !== selectedTarget) {
              nextState.tabs = tabs.map((tab) =>
                tab.id === activeTabId
                  ? { ...tab, selectedTarget: nextTarget }
                  : tab,
              );
            }
          }
          set(nextState);
        });
      });
    } catch (err) {
      if (req === watchRequest && matchesScope(get(), context, namespace)) {
        const kerr = asKubectlError(err);
        set({
          namespaceWatchState: "error",
          namespaceWatchMessage:
            kerr.kind === "command_failed" ? kerr.detail : kerr.kind,
        });
      }
    }
  },

  loadPodMetrics: async (ctxArg, nsArg) => {
    const context = ctxArg ?? get().selectedContext;
    const namespace = nsArg ?? get().selectedNamespace;
    if (!context || !namespace) return;
    try {
      const res = await getPodMetrics(context, namespace);
      if (matchesScope(get(), context, namespace)) {
        set({ podMetrics: res });
      }
    } catch {
      // Metrics 失败绝不阻塞业务视图
    }
  },

  loadNodeMetrics: async (ctxArg) => {
    const context = ctxArg ?? get().selectedContext;
    if (!context) return;
    try {
      const res = await getNodeMetrics(context);
      if (get().selectedContext === context) {
        set({ nodeMetrics: res });
      }
    } catch {
      // Metrics 失败绝不阻塞业务视图
    }
  },

  loadDiscovery: async (forceRefresh = false) => {
    const context = get().selectedContext;
    if (!context) return;
    set({ loadingDiscovery: true, discoveryError: null });
    try {
      const snapshot = await discoverApiResources(context, forceRefresh);
      if (get().selectedContext === context) {
        set({ discovery: snapshot, loadingDiscovery: false });
      }
    } catch (err) {
      if (get().selectedContext === context) {
        set({
          loadingDiscovery: false,
          discoveryError: asKubectlError(err),
        });
      }
    }
  },

  setSelectedResourceId: (id) => set({ selectedResourceId: id }),
  clearPendingResourceDetail: () => set({ pendingResourceDetail: null }),
  clearPendingNetworkServiceName: () => set({ pendingNetworkServiceName: null }),

  openGlobalSearchItem: async (item) => {
    set({ commandPaletteOpen: false });
    const currentSourceId = get().preferences?.activeKubeconfigId;
    if (item.sourceId && item.sourceId !== currentSourceId) {
      await get().switchKubeconfig(item.sourceId);
    }
    if (item.context && item.context !== get().selectedContext) {
      await get().selectContext(
        item.context,
        item.namespaced && item.namespace ? item.namespace : undefined,
      );
    } else if (
      item.namespaced &&
      item.namespace &&
      item.namespace !== get().selectedNamespace
    ) {
      await get().selectNamespace(item.namespace);
    }

    if (
      item.kind === "Deployment" ||
      item.kind === "StatefulSet" ||
      item.kind === "Job" ||
      item.kind === "Pod"
    ) {
      const res = get().resources;
      if (res) {
        if (item.kind === "Deployment" && res.deployments.status === "loaded") {
          const found = res.deployments.data.find((d) => d.name === item.name);
          if (found) {
            await get().openTargetLogs({ ...found, initialTab: "overview" });
            return;
          }
        } else if (
          item.kind === "StatefulSet" &&
          res.statefulsets.status === "loaded"
        ) {
          const found = res.statefulsets.data.find((d) => d.name === item.name);
          if (found) {
            await get().openTargetLogs({ ...found, initialTab: "overview" });
            return;
          }
        } else if (item.kind === "Job" && res.jobs.status === "loaded") {
          const found = res.jobs.data.find((d) => d.name === item.name);
          if (found) {
            await get().openTargetLogs({ ...found, initialTab: "overview" });
            return;
          }
        } else if (item.kind === "Pod") {
          const allWorkloads = [
            ...(res.deployments.status === "loaded" ? res.deployments.data : []),
            ...(res.statefulsets.status === "loaded" ? res.statefulsets.data : []),
            ...(res.jobs.status === "loaded" ? res.jobs.data : []),
          ];
          const owner = allWorkloads.find((w) =>
            w.pods.some((p) => p.name === item.name),
          );
          if (owner) {
            await get().openTargetLogs({
              ...owner,
              podName: item.name,
              initialTab: "overview",
            });
            return;
          }
          const standalone = res.standalonePods.find((p) => p.name === item.name);
          if (standalone) {
            await get().openTargetLogs({
              uid: standalone.uid,
              kind: "Pod",
              name: standalone.name,
              pods: [standalone],
              relatedUids: [standalone.uid],
              desiredReplicas: 1,
              readyReplicas:
                standalone.readyContainers >= standalone.totalContainers ? 1 : 0,
              podName: standalone.name,
              initialTab: "overview",
            });
            return;
          }
        }
      }
      get().navigateTo("services");
      return;
    }

    if (item.kind === "Service" && item.group === "") {
      set({ pendingNetworkServiceName: item.name });
      get().navigateTo("network");
      return;
    }

    const groupPart = item.group ? item.group : "core";
    const descriptorId = `${groupPart}/${item.version || "v1"}/${item.plural}`;
    set({
      selectedResourceId: descriptorId,
      pendingResourceDetail: {
        descriptorId,
        namespace: item.namespace,
        name: item.name,
      },
    });
    get().navigateTo("resources");
  },

  openRestartDialog: (params) => {
    const { context, namespace } = params;
    const state = get();
    if (!context || !namespace || !matchesScope(state, context, namespace) ||
        state.pendingRestart?.executing) return;

    const id = ++restartDialogId;
    const isDeployment = params.kind === "Deployment";
    set({
      rolloutTriggerError: null,
      pendingRestart: {
        ...params,
        id,
        completedPods: 0,
        mode: isDeployment ? "rollout" : "direct",
        rolloutPermission: null,
        checkingRolloutPerm: isDeployment,
        podDeletePermission: null,
        checkingPodDeletePerm: params.pods.length > 0,
        executing: false,
        error: null,
      },
    });

    if (isDeployment) {
      void checkDeploymentRestartPermission(context, namespace, params.name)
        .catch(() => ({
          allowed: false,
          reason: "无法确认重启权限（已禁用重启，不影响日志查看）",
          degraded: true,
        }))
        .then((permission) => {
          const pending = get().pendingRestart;
          if (pending?.id === id) {
            set({ pendingRestart: {
              ...pending, rolloutPermission: permission, checkingRolloutPerm: false,
            } });
          }
        });
    }

    if (params.pods.length > 0) {
      void checkDirectRestartPermissions(context, namespace, params.pods)
        .then((permission) => {
          const pending = get().pendingRestart;
          if (pending?.id === id) {
            set({ pendingRestart: {
              ...pending, podDeletePermission: permission, checkingPodDeletePerm: false,
            } });
          }
        });
    }
  },

  setPendingRestartMode: (mode) =>
    set((s) =>
      s.pendingRestart && !s.pendingRestart.executing && s.pendingRestart.completedPods === 0
        ? {
            pendingRestart: {
              ...s.pendingRestart,
              mode: s.pendingRestart.kind === "Deployment" ? mode : "direct",
              error: null,
            },
          }
        : {},
    ),

  closeRestartDialog: () => {
    if (!get().pendingRestart?.executing) set({ pendingRestart: null });
  },

  confirmRestart: async () => {
    const pending = get().pendingRestart;
    const selectedSource = sourceRevision;
    if (!pending || pending.executing || !matchesScope(get(), pending.context, pending.namespace)) return;

    if (pending.mode === "rollout" && pending.kind === "Deployment") {
      if (!pending.rolloutPermission?.allowed) return;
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

      if (selectedSource !== sourceRevision || !matchesScope(get(), context, namespace)) return;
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

      if (selectedSource !== sourceRevision || !matchesScope(get(), context, namespace)) return;
      const rolloutTabId = get().activeTabId;
      const isCurrent = () => selectedSource === sourceRevision && matchesScope(get(), context, namespace) &&
        get().activeTabId === rolloutTabId;
      let knownNewPods = 0;
      try {
        await triggerDeploymentRolloutRestart({
          context,
          namespace,
          deploymentName,
          containerFilter,
          onProgress: (ev) => {
            if (!isCurrent()) return;
            set({ rolloutProgress: ev });
            if (ev.newPodNames.length > knownNewPods || ev.finished) {
              knownNewPods = ev.newPodNames.length;
              void get().refreshResources();
            }
          },
        });
      } catch (err) {
        if (!isCurrent()) return;
        const kerr = asKubectlError(err);
        set({
          rolloutTriggerError: `${kerr.kind}: ${"detail" in kerr ? kerr.detail : ""}`,
        });
      }
      return;
    }

    if (!pending.podDeletePermission?.allowed || pending.pods.length === 0) return;
    set({ pendingRestart: { ...pending, executing: true, error: null } });

    for (const pod of pending.pods) {
      if (get().pendingRestart?.id !== pending.id) return;
      try {
        await restartPodDirect(
          pending.context,
          pending.namespace,
          pod.name,
          pod.uid,
        );
      } catch (err) {
        const current = get().pendingRestart;
        if (current?.id === pending.id) {
          const error = asKubectlError(err);
          const detail = "detail" in error ? error.detail : error.kind;
          set({
            pendingRestart: {
              ...current,
              executing: false,
              error: `已提交 ${current.completedPods} 个 Pod 的重启请求，${pod.name} 失败：${detail}`,
            },
          });
          if (current.completedPods > 0) void get().refreshResources();
        }
        return;
      }

      const current = get().pendingRestart;
      if (current?.id !== pending.id) return;
      set({
        pendingRestart: {
          ...current,
          pods: current.pods.slice(1),
          completedPods: current.completedPods + 1,
        },
      });
    }

    const count = pending.completedPods + pending.pods.length;
    const msg = count === 1
      ? `已触发重启 ${pending.pods[0].name}`
      : `已触发重启 ${count} 个 Pod`;
    set({ pendingRestart: null, copyToast: msg });
    setTimeout(() => {
      if (get().copyToast === msg) set({ copyToast: null });
    }, 2800);

    void get().refreshResources();
    setTimeout(() => {
      if (selectedSource === sourceRevision && matchesScope(get(), pending.context, pending.namespace)) {
        void get().refreshResources();
      }
    }, 2500);
  },

  dismissRolloutBanner: () => {
    void cancelRolloutTracking().catch(() => {});
    set({ rolloutProgress: null, rolloutTriggerError: null });
  },
}));

async function checkDirectRestartPermissions(
  context: string,
  namespace: string,
  pods: PodItem[],
): Promise<RestartPermissionStatus> {
  // Bound simultaneous kubectl processes for large workloads.
  for (let index = 0; index < pods.length; index += 6) {
    const permissions = await Promise.all(
      pods.slice(index, index + 6).map(async (pod) => {
        const permission = await checkPodDeletePermission(context, namespace, pod.name)
          .catch(() => ({ allowed: false, reason: "无法确认删除权限", degraded: true }));
        return { pod, permission };
      }),
    );
    const denied = permissions.find(({ permission }) => !permission.allowed);
    if (denied) {
      return {
        ...denied.permission,
        reason: `${denied.pod.name}：${denied.permission.reason ?? "无权删除 Pod"}`,
      };
    }
  }
  return { allowed: true, reason: null, degraded: false };
}

async function ensureActiveLogStream(
  get: () => AppStoreState,
  set: (
    partial:
      | Partial<AppStoreState>
      | ((state: AppStoreState) => Partial<AppStoreState>),
  ) => void,
  reconnect = false,
) {
  const state = get();
  const { selectedContext, selectedNamespace, selectedTarget } = state;
  if (state.appScreen !== "workspace" || !selectedContext || !selectedNamespace || !selectedTarget) {
    return;
  }

  const targets = resolveLogTargets(selectedTarget);
  if (targets.length === 0) return;

  const streamKey = computeStreamKey(
    selectedContext,
    selectedNamespace,
    selectedTarget,
    state.logTimeRange,
    state.logSinceCustom,
  );
  if (
    !reconnect && state.activeStreamKey === streamKey &&
    (state.streamStatus === "streaming" || state.streamStatus === "connecting" ||
      state.streamStatus === "completed")
  ) return;

  const previous = selectedTarget.previousMode;
  const sinceSeconds = previous
    ? null
    : state.logTimeRange === "5m"
      ? 300
      : state.logTimeRange === "15m"
        ? 900
        : state.logTimeRange === "1h"
          ? 3600
          : state.logTimeRange === "6h"
            ? 21600
            : state.logTimeRange === "24h"
              ? 86400
              : null;
  const sinceTime =
    !previous && state.logTimeRange === "custom" && state.logSinceCustom
      ? state.logSinceCustom
      : null;
  const request = ++logRequest;
  const resumeBufferId = previous ? null : state.logBufferId;
  const afterLogId = resumeBufferId === null ? null : (state.logs.at(-1)?.id ?? null);
  set({
    activeStreamKey: streamKey,
    streamStatus: "connecting",
    streamStatusReason: null,
    streamError: null,
  });

  const onEvent = (event: LogStreamEvent) => {
    // Each invoke owns its channel. It can deliver events before the invoke returns.
    if (request !== logRequest) return;

    if (event.type === "reset") {
      set({
        logBufferId: event.sessionId,
        logs: [],
        droppedCount: 0,
        selectionAnchorId: null,
        selectionFocusId: null,
        inspectedLogEntry: null,
        contextWindow: null,
      });
    } else if (event.type === "statusChanged") {
      const restored = event.status === "connecting" && afterLogId === null &&
        event.sessionId === resumeBufferId;
      set((current) => ({
        logBufferId: event.sessionId,
        streamStatus: event.status,
        streamStatusReason: event.reason,
        streamError: event.error,
        tabRestoreScrollNonce: current.tabRestoreScrollNonce + Number(restored),
      }));
    } else {
      set((current) => {
        const firstId = event.firstRetainedId;
        const retainedIndex = firstId === null ? -1 : current.logs.findIndex((entry) => entry.id >= firstId);
        const retained = retainedIndex <= 0
          ? (retainedIndex === 0 ? current.logs : [])
          : current.logs.slice(retainedIndex);
        const merged = [...retained, ...event.entries];
        return {
          logBufferId: event.sessionId,
          logs: merged.length > MAX_CLIENT_LINES ? merged.slice(-MAX_CLIENT_LINES) : merged,
          droppedCount: event.droppedCount,
          unreadWhilePaused: current.following || current.streamStatus === "connecting"
            ? 0
            : current.unreadWhilePaused + event.entries.length,
        };
      });
    }
  };

  await queueLogOperation(async () => {
    if (request !== logRequest) return;
    try {
      await startLogStream({
        context: selectedContext,
        namespace: selectedNamespace,
        targets,
        previous,
        sinceSeconds,
        sinceTime,
        resumeBufferId,
        afterLogId,
        onEvent,
      });
    } catch (err) {
      if (request === logRequest) {
        const error = asKubectlError(err);
        set({ streamStatus: "disconnected", streamError: error });
      }
    }
  });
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
