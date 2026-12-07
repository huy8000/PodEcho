import { Channel, invoke } from "@tauri-apps/api/core";
import type {
  AppPreferences,
  ContextWindowResult,
  CopySelectionResult,
  EnvironmentStatus,
  K8sEventItem,
  K8sServiceItem,
  KubeContext,
  LogFilterCriteria,
  LogSourceTarget,
  LogStreamEvent,
  NamespaceListResult,
  NamespaceResourcesSnapshot,
  PinnedTarget,
  PortForwardEntry,
  PortForwardRequest,
  PortProbeResult,
  ResourceLoadState,
  RestartPermissionStatus,
  RolloutProgressEvent,
} from "../types/k8s";

export async function checkEnvironment(): Promise<EnvironmentStatus> {
  return invoke<EnvironmentStatus>("check_environment");
}

export async function setKubectlPath(path: string | null): Promise<EnvironmentStatus> {
  return invoke<EnvironmentStatus>("set_kubectl_path", { path });
}

export async function getPreferences(): Promise<AppPreferences> {
  return invoke<AppPreferences>("get_preferences");
}

export async function saveLastSelection(
  context: string,
  namespace: string | null,
): Promise<void> {
  return invoke("save_last_selection", { context, namespace });
}

export async function addCustomNamespace(
  context: string,
  namespace: string,
): Promise<string[]> {
  return invoke<string[]>("add_custom_namespace", { context, namespace });
}

export async function listContexts(): Promise<KubeContext[]> {
  return invoke<KubeContext[]>("list_contexts");
}

export async function listNamespaces(
  context: string,
  defaultNs: string | null,
): Promise<NamespaceListResult> {
  return invoke<NamespaceListResult>("list_namespaces", { context, defaultNs });
}

export async function listResources(
  context: string,
  namespace: string,
): Promise<NamespaceResourcesSnapshot> {
  return invoke<NamespaceResourcesSnapshot>("list_resources", { context, namespace });
}

export async function listTargetEvents(
  context: string,
  namespace: string,
  involvedUids: string[],
): Promise<ResourceLoadState<K8sEventItem[]>> {
  return invoke<ResourceLoadState<K8sEventItem[]>>("list_target_events", {
    context,
    namespace,
    involvedUids,
  });
}

export async function startLogStream(params: {
  context: string;
  namespace: string;
  targets: LogSourceTarget[];
  tailLines?: number;
  previous?: boolean;
  sinceTime?: string | null;
  preserveExisting?: boolean;
  onEvent: (event: LogStreamEvent) => void;
}): Promise<number> {
  const channel = new Channel<LogStreamEvent>();
  channel.onmessage = params.onEvent;
  return invoke<number>("start_log_stream", {
    context: params.context,
    namespace: params.namespace,
    targets: params.targets,
    tailLines: params.tailLines ?? (params.previous ? 2000 : 500),
    previous: params.previous ?? false,
    sinceTime: params.sinceTime ?? null,
    preserveExisting: params.preserveExisting ?? false,
    onEvent: channel,
  });
}

export async function stopLogStream(): Promise<void> {
  return invoke("stop_log_stream");
}

export async function copyLogSelection(params: {
  startId: number;
  endId: number;
  criteria: LogFilterCriteria;
  includeSource: boolean;
}): Promise<CopySelectionResult> {
  return invoke<CopySelectionResult>("copy_log_selection", params);
}

export async function getLogContextWindow(
  anchorId: number,
  radius = 20,
): Promise<ContextWindowResult | null> {
  return invoke<ContextWindowResult | null>("get_log_context_window", {
    anchorId,
    radius,
  });
}

export async function saveExcludeTerms(
  targetKey: string,
  terms: string[],
): Promise<void> {
  return invoke("save_exclude_terms", { targetKey, terms });
}

export async function copyPlainText(text: string): Promise<void> {
  return invoke("copy_plain_text", { text });
}

export async function checkDeploymentRestartPermission(
  context: string,
  namespace: string,
  deploymentName: string,
): Promise<RestartPermissionStatus> {
  return invoke<RestartPermissionStatus>("check_deployment_restart_permission", {
    context,
    namespace,
    deploymentName,
  });
}

export async function triggerDeploymentRolloutRestart(params: {
  context: string;
  namespace: string;
  deploymentName: string;
  containerFilter: string | null;
  onProgress: (event: RolloutProgressEvent) => void;
}): Promise<number> {
  const channel = new Channel<RolloutProgressEvent>();
  channel.onmessage = params.onProgress;
  return invoke<number>("trigger_deployment_rollout_restart", {
    context: params.context,
    namespace: params.namespace,
    deploymentName: params.deploymentName,
    containerFilter: params.containerFilter,
    onProgress: channel,
  });
}

export async function cancelRolloutTracking(): Promise<void> {
  return invoke("cancel_rollout_tracking");
}

export async function checkPodDeletePermission(
  context: string,
  namespace: string,
  podName: string,
): Promise<RestartPermissionStatus> {
  return invoke<RestartPermissionStatus>("check_pod_delete_permission", {
    context,
    namespace,
    podName,
  });
}

export async function restartPodDirect(
  context: string,
  namespace: string,
  podName: string,
): Promise<void> {
  return invoke("restart_pod_direct", {
    context,
    namespace,
    podName,
  });
}

export async function togglePinnedTarget(
  target: PinnedTarget,
): Promise<PinnedTarget[]> {
  return invoke<PinnedTarget[]>("toggle_pinned_target", { target });
}

export async function listServices(
  context: string,
  namespace: string,
): Promise<ResourceLoadState<K8sServiceItem[]>> {
  return invoke<ResourceLoadState<K8sServiceItem[]>>("list_services", {
    context,
    namespace,
  });
}

export async function probeLocalPort(port: number): Promise<PortProbeResult> {
  return invoke<PortProbeResult>("probe_local_port", { port });
}

export async function listPortForwards(): Promise<PortForwardEntry[]> {
  return invoke<PortForwardEntry[]>("list_port_forwards");
}

export async function startPortForward(
  request: PortForwardRequest,
  onUpdate: (entry: PortForwardEntry) => void,
): Promise<PortForwardEntry> {
  const channel = new Channel<PortForwardEntry>();
  channel.onmessage = onUpdate;
  return invoke<PortForwardEntry>("start_port_forward", {
    request,
    onUpdate: channel,
  });
}

export async function stopPortForward(id: number): Promise<void> {
  return invoke("stop_port_forward", { id });
}

export async function openLocalForwardUrl(port: number): Promise<void> {
  return invoke("open_local_forward_url", { port });
}
