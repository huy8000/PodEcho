import { create } from "zustand";
import {
  addCustomNamespace,
  checkEnvironment,
  getPreferences,
  listContexts,
  listNamespaces,
  listResources,
  saveLastSelection,
  setKubectlPath,
  startLogStream,
  stopLogStream,
} from "../api/tauri";
import type {
  AppPreferences,
  EnvironmentStatus,
  KubeContext,
  KubectlError,
  LogEntry,
  LogStreamEvent,
  NamespaceResourcesSnapshot,
  PodItem,
  SelectedTarget,
  StreamStatus,
  WorkloadKind,
} from "../types/k8s";

const MAX_CLIENT_LINES = 50_000;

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

  initialize: () => Promise<void>;
  updateKubectlPath: (path: string | null) => Promise<void>;
  selectContext: (contextName: string) => Promise<void>;
  selectNamespace: (namespace: string) => Promise<void>;
  addManualNamespace: (namespace: string) => Promise<void>;
  refreshResources: () => Promise<void>;
  setSidebarFilter: (val: string) => void;
  setCommandPaletteOpen: (open: boolean) => void;

  openTargetLogs: (params: {
    kind: WorkloadKind;
    name: string;
    pods: PodItem[];
    podName?: string;
    containerName?: string;
  }) => Promise<void>;
  switchPodOrContainer: (podName: string, containerName?: string) => Promise<void>;
  reconnectStream: () => Promise<void>;
  setFollowing: (following: boolean) => void;
  jumpToBottom: () => void;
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

  initialize: async () => {
    set({ loadingContexts: true, connectionError: null });
    try {
      const [envStatus, prefs] = await Promise.all([
        checkEnvironment(),
        getPreferences(),
      ]);
      set({ envStatus, preferences: prefs });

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
    await stopLogStream();
    set({
      selectedContext: contextName,
      selectedNamespace: "",
      namespaces: [],
      resources: null,
      selectedTarget: null,
      logs: [],
      droppedCount: 0,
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

    await stopLogStream();
    set({
      selectedNamespace: namespace,
      selectedTarget: null,
      logs: [],
      droppedCount: 0,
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
  setCommandPaletteOpen: (open) => set({ commandPaletteOpen: open }),

  openTargetLogs: async ({ kind, name, pods, podName, containerName }) => {
    const { selectedContext, selectedNamespace } = get();
    if (!selectedContext || !selectedNamespace || pods.length === 0) return;

    const chosenPod =
      (podName ? pods.find((p) => p.name === podName) : undefined) ?? pods[0];
    const chosenContainer =
      (containerName
        ? chosenPod.containers.find((c) => c.name === containerName)?.name
        : undefined) ??
      chosenPod.containers[0]?.name ??
      "";

    if (!chosenContainer) return;

    set({
      selectedTarget: {
        kind,
        name,
        pods,
        selectedPodName: chosenPod.name,
        selectedContainerName: chosenContainer,
      },
      following: true,
      unreadWhilePaused: 0,
      logs: [],
      droppedCount: 0,
      streamError: null,
      streamStatusReason: null,
    });

    await launchStream(
      selectedContext,
      selectedNamespace,
      chosenPod.name,
      chosenContainer,
      false,
      null,
      set,
      get,
    );
  },

  switchPodOrContainer: async (podName, containerName) => {
    const { selectedTarget, selectedContext, selectedNamespace } = get();
    if (!selectedTarget || !selectedContext || !selectedNamespace) return;

    const pod =
      selectedTarget.pods.find((p) => p.name === podName) ?? selectedTarget.pods[0];
    if (!pod) return;

    const container =
      (containerName && pod.containers.some((c) => c.name === containerName)
        ? containerName
        : pod.containers[0]?.name) ?? "";
    if (!container) return;

    set({
      selectedTarget: {
        ...selectedTarget,
        selectedPodName: pod.name,
        selectedContainerName: container,
      },
      following: true,
      unreadWhilePaused: 0,
      logs: [],
      droppedCount: 0,
      streamError: null,
      streamStatusReason: null,
    });

    await launchStream(
      selectedContext,
      selectedNamespace,
      pod.name,
      container,
      false,
      null,
      set,
      get,
    );
  },

  reconnectStream: async () => {
    const { selectedTarget, selectedContext, selectedNamespace, logs } = get();
    if (!selectedTarget || !selectedContext || !selectedNamespace) return;

    const lastTs = [...logs]
      .reverse()
      .find((l) => l.kind === "stdout" && l.timestamp)?.timestamp ?? null;

    await launchStream(
      selectedContext,
      selectedNamespace,
      selectedTarget.selectedPodName,
      selectedTarget.selectedContainerName,
      true,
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
}));

async function launchStream(
  context: string,
  namespace: string,
  podName: string,
  containerName: string,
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
    podName,
    containerName,
    tailLines: 500,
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
