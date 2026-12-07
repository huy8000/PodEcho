import { create } from "zustand";
import {
  addCustomNamespace,
  cancelRolloutTracking,
  checkDeploymentRestartPermission,
  checkEnvironment,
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
  type NamespaceResourcesSnapshot,
  type PinnedTarget,
  type PodItem,
  type PortForwardEntry,
  type PortForwardRequest,
  type ResourceLoadState,
  type RestartPermissionStatus,
  type RolloutProgressEvent,
  type SelectedTarget,
  type StreamStatus,
  type WorkloadKind,
} from "../types/k8s";

const MAX_CLIENT_LINES = 50_000;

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

  // JSON 详情抽屉与同副本上下文窗口
  inspectedLogEntry: LogEntry | null;
  contextWindow: ContextWindowResult | null;

  // 稳定行 ID 选区与剪贴板反馈
  selectionAnchorId: number | null;
  selectionFocusId: number | null;
  copyToast: string | null;

  // 可展开状态、事件与运行信息面板
  inspectorOpen: boolean;
  inspectorTab: "status" | "runtime";
  eventsState: ResourceLoadState<K8sEventItem[]> | null;
  loadingEvents: boolean;

  // 星标置顶与端口转发
  pinnedTargets: PinnedTarget[];
  portForwards: PortForwardEntry[];
  servicesState: ResourceLoadState<K8sServiceItem[]> | null;
  portForwardOpen: boolean;
  portForwardPrefillPort: number | null;

  // Deployment 滚动重启
  restartPermission: RestartPermissionStatus | null;
  checkingRestartPermission: boolean;
  rolloutConfirmOpen: boolean;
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

  toggleInspector: () => void;
  setInspectorTab: (tab: "status" | "runtime") => void;
  loadTargetEvents: () => Promise<void>;

  togglePinTarget: (target: PinnedTarget) => Promise<void>;
  openPinnedTarget: (pin: PinnedTarget) => Promise<void>;
  setPortForwardOpen: (open: boolean, prefillRemotePort?: number | null) => void;
  loadServices: () => Promise<void>;
  createPortForward: (req: PortForwardRequest) => Promise<void>;
  stopPortForwardById: (id: number) => Promise<void>;
  openForwardInBrowser: (port: number) => Promise<void>;

  setRolloutConfirmOpen: (open: boolean) => void;
  executeDeploymentRestart: () => Promise<void>;
  dismissRolloutBanner: () => void;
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

  inspectedLogEntry: null,
  contextWindow: null,

  selectionAnchorId: null,
  selectionFocusId: null,
  copyToast: null,

  inspectorOpen: false,
  inspectorTab: "status",
  eventsState: null,
  loadingEvents: false,

  pinnedTargets: [],
  portForwards: [],
  servicesState: null,
  portForwardOpen: false,
  portForwardPrefillPort: null,

  restartPermission: null,
  checkingRestartPermission: false,
  rolloutConfirmOpen: false,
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
    set({
      selectedContext: contextName,
      selectedNamespace: "",
      namespaces: [],
      resources: null,
      selectedTarget: null,
      logs: [],
      droppedCount: 0,
      selectionAnchorId: null,
      selectionFocusId: null,
      eventsState: null,
      restartPermission: null,
      rolloutConfirmOpen: false,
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
    set({
      selectedNamespace: namespace,
      selectedTarget: null,
      logs: [],
      droppedCount: 0,
      selectionAnchorId: null,
      selectionFocusId: null,
      eventsState: null,
      restartPermission: null,
      rolloutConfirmOpen: false,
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
      set({ resources: snapshot, loadingResources: false });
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
  }) => {
    const { selectedContext, selectedNamespace, inspectorOpen } = get();
    if (!selectedContext || !selectedNamespace || pods.length === 0) return;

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

    const targetKey = `${selectedContext}/${selectedNamespace}/${kind}/${name}`;
    const savedExcludes = get().preferences?.excludeTermsByTarget?.[targetKey] ?? [];

    await cancelRolloutTracking().catch(() => {});
    set({
      selectedTarget: nextTarget,
      following: !previousMode,
      unreadWhilePaused: 0,
      logs: [],
      droppedCount: 0,
      selectionAnchorId: null,
      selectionFocusId: null,
      activeMatchIndex: 0,
      excludeTerms: savedExcludes,
      fieldFilter: null,
      inspectedLogEntry: null,
      contextWindow: null,
      streamError: null,
      streamStatusReason: null,
      eventsState: null,
      restartPermission: null,
      checkingRestartPermission: kind === "Deployment",
      rolloutConfirmOpen: false,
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

    if (inspectorOpen) {
      void get().loadTargetEvents();
    }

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
  },

  switchPodOrContainer: async (podName, containerName) => {
    const { selectedTarget, selectedContext, selectedNamespace } = get();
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

    set({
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
    const { selectedTarget, selectedContext, selectedNamespace } = get();
    if (!selectedTarget || !selectedContext || !selectedNamespace) return;

    const nextTarget: SelectedTarget = {
      ...selectedTarget,
      selectedPodName: podName ?? selectedTarget.selectedPodName,
      selectedContainerName: containerName ?? selectedTarget.selectedContainerName,
      previousMode: previous,
    };
    const resolved = resolveLogTargets(nextTarget);
    if (resolved.length === 0) return;

    set({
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
    const { excludeTerms, selectedContext, selectedNamespace, selectedTarget, preferences } = get();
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
    const { excludeTerms, selectedContext, selectedNamespace, selectedTarget, preferences } = get();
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
  toggleStructuredJsonMode: () => set((s) => ({ structuredJsonMode: !s.structuredJsonMode })),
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

    const includeSource = forceShowLogSource || resolveLogTargets(selectedTarget).length > 1;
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

  toggleInspector: () => {
    const nextOpen = !get().inspectorOpen;
    set({ inspectorOpen: nextOpen });
    if (
      nextOpen &&
      get().inspectorTab === "status" &&
      get().selectedTarget &&
      !get().eventsState
    ) {
      void get().loadTargetEvents();
    }
  },

  setInspectorTab: (tab) => {
    set({ inspectorTab: tab, inspectorOpen: true });
    if (tab === "status" && get().selectedTarget && !get().eventsState) {
      void get().loadTargetEvents();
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

  setPortForwardOpen: (open, prefillRemotePort = null) => {
    set({
      portForwardOpen: open,
      portForwardPrefillPort: prefillRemotePort ?? null,
    });
    if (open) {
      void get().loadServices();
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

    // 同步本地偏好中的 savedPortForwardsByTarget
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

  setRolloutConfirmOpen: (open) =>
    set({ rolloutConfirmOpen: open, rolloutTriggerError: null }),

  executeDeploymentRestart: async () => {
    const { selectedContext, selectedNamespace, selectedTarget } = get();
    if (
      !selectedContext ||
      !selectedNamespace ||
      !selectedTarget ||
      selectedTarget.kind !== "Deployment"
    ) {
      return;
    }

    set({
      rolloutConfirmOpen: false,
      rolloutTriggerError: null,
      forceShowLogSource: true,
    });

    if (selectedTarget.previousMode) {
      await get().setPreviousMode(false);
    }

    const containerFilter =
      selectedTarget.selectedContainerName === ALL_CONTAINERS_SCOPE
        ? null
        : selectedTarget.selectedContainerName;

    let knownNewPods = 0;
    try {
      await triggerDeploymentRolloutRestart({
        context: selectedContext,
        namespace: selectedNamespace,
        deploymentName: selectedTarget.name,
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
  },

  dismissRolloutBanner: () => {
    void cancelRolloutTracking().catch(() => {});
    set({ rolloutProgress: null, rolloutTriggerError: null });
  },
}));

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
