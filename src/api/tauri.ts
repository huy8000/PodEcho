import { Channel, invoke } from "@tauri-apps/api/core";
import type {
  ApiResourceDescriptor,
  AppPreferences,
  ClusterTestResult,
  ConnectedClusterInfo,
  ContextWindowResult,
  CopySelectionResult,
  DiagnosticBundleRequest,
  DiagnosticBundleResult,
  DiscoverySnapshot,
  DynamicResourceListResult,
  DynamicWatchEvent,
  EnvironmentStatus,
  GlobalSearchResult,
  ImportClusterItem,
  ImportableCluster,
  K8sEventItem,
  K8sServiceItem,
  KubeContext,
  LogFilterCriteria,
  LogSourceTarget,
  LogStreamEvent,
  ManualClusterConfig,
  MetricsResult,
  NamespaceListResult,
  NamespaceNetworkTopology,
  NamespaceResourcesSnapshot,
  NodeMetricItem,
  ParsedClusterConfig,
  PinnedTarget,
  PodMetricItem,
  PortForwardEntry,
  PortForwardRequest,
  PortProbeResult,
  ResourceDescribeResult,
  ResourceLoadState,
  ResourceWatchEvent,
  ResourceYamlResult,
  RestartPermissionStatus,
  RolloutProgressEvent,
  SearchScope,
  TerminalEvent,
  TerminalStartRequest,
} from "../types/k8s";

let activeSourceId: number | null = null;

export function setActiveKubeconfigSource(id: number | null) {
  activeSourceId = id;
}

function invokeScoped<T>(command: string, args?: Record<string, unknown>): Promise<T> {
  return invoke<T>(command, { ...args, sourceId: activeSourceId });
}

export async function checkEnvironment(): Promise<EnvironmentStatus> {
  return invoke<EnvironmentStatus>("check_environment");
}

export function listSystemFontFamilies(): Promise<string[]> {
  return invoke("list_system_font_families");
}

export async function setKubectlPath(path: string | null): Promise<EnvironmentStatus> {
  return invoke<EnvironmentStatus>("set_kubectl_path", { path });
}

export async function getPreferences(): Promise<AppPreferences> {
  return invoke<AppPreferences>("get_preferences");
}

export function chooseKubeconfigFile(): Promise<string | null> {
  return invoke("choose_kubeconfig_file");
}

export function chooseKubectlBinary(): Promise<string | null> {
  return invoke("choose_kubectl_binary");
}

export function inspectSystemKubeconfig(): Promise<ImportableCluster[]> {
  return invoke("inspect_system_kubeconfig");
}

export function inspectKubeconfigFile(path: string): Promise<ImportableCluster[]> {
  return invoke("inspect_kubeconfig_file", { path });
}

export function importClusters(
  sourcePath: string | null,
  items: ImportClusterItem[],
): Promise<AppPreferences> {
  return invoke("import_clusters", { sourcePath, items });
}

export function addClusterFromYaml(
  name: string,
  yaml: string,
  group?: string | null,
  groupColor?: string | null,
  note?: string | null,
  safety?: {
    readOnly?: boolean;
    allowPortForwardInReadOnly?: boolean;
    isProduction?: boolean;
  },
): Promise<AppPreferences> {
  return invoke("add_cluster_from_yaml", {
    name,
    yaml,
    group: group ?? null,
    groupColor: groupColor ?? null,
    note: note ?? null,
    readOnly: safety?.readOnly ?? null,
    allowPortForwardInReadOnly: safety?.allowPortForwardInReadOnly ?? null,
    isProduction: safety?.isProduction ?? null,
  });
}

export function addClusterManual(
  name: string,
  config: ManualClusterConfig,
  group?: string | null,
  groupColor?: string | null,
  note?: string | null,
  safety?: {
    readOnly?: boolean;
    allowPortForwardInReadOnly?: boolean;
    isProduction?: boolean;
  },
): Promise<AppPreferences> {
  return invoke("add_cluster_manual", {
    name,
    group: group ?? null,
    groupColor: groupColor ?? null,
    note: note ?? null,
    readOnly: safety?.readOnly ?? null,
    allowPortForwardInReadOnly: safety?.allowPortForwardInReadOnly ?? null,
    isProduction: safety?.isProduction ?? null,
    config,
  });
}

export function exportClusterPreview(
  sourcePath: string | null,
  contextName: string,
): Promise<ParsedClusterConfig> {
  return invoke("export_cluster_preview", { sourcePath, contextName });
}

export function getKubeconfigDetail(id: number): Promise<ParsedClusterConfig> {
  return invoke("get_kubeconfig_detail", { id });
}

export function testClusterConnection(params: {
  name?: string;
  yaml?: string;
  manualConfig?: ManualClusterConfig;
}): Promise<ClusterTestResult> {
  return invoke("test_cluster_connection", {
    name: params.name ?? null,
    yaml: params.yaml ?? null,
    manualConfig: params.manualConfig ?? null,
  });
}

export function updateKubeconfig(
  id: number,
  params: {
    name: string;
    group?: string | null;
    groupColor?: string | null;
    note?: string | null;
    readOnly?: boolean;
    allowPortForwardInReadOnly?: boolean;
    isProduction?: boolean;
    yaml?: string;
    manualConfig?: ManualClusterConfig;
  },
): Promise<AppPreferences> {
  return invoke("update_kubeconfig", {
    id,
    name: params.name,
    group: params.group ?? null,
    groupColor: params.groupColor ?? null,
    note: params.note ?? null,
    readOnly: params.readOnly ?? null,
    allowPortForwardInReadOnly: params.allowPortForwardInReadOnly ?? null,
    isProduction: params.isProduction ?? null,
    yaml: params.yaml ?? null,
    manualConfig: params.manualConfig ?? null,
  });
}

export function activateKubeconfig(id: number | null): Promise<AppPreferences> {
  return invoke("activate_kubeconfig", { id });
}

export function removeKubeconfig(id: number): Promise<AppPreferences> {
  return invoke("remove_kubeconfig", { id });
}

export function saveClusterGroup(
  name: string,
  color: string,
  oldName?: string | null,
): Promise<AppPreferences> {
  return invoke("save_cluster_group", {
    name,
    color,
    oldName: oldName ?? null,
  });
}

export function deleteClusterGroup(name: string): Promise<AppPreferences> {
  return invoke("delete_cluster_group", { name });
}

export async function saveLastSelection(
  context: string,
  namespace: string | null,
): Promise<void> {
  return invokeScoped("save_last_selection", { context, namespace });
}

export async function addCustomNamespace(
  context: string,
  namespace: string,
): Promise<string[]> {
  return invokeScoped<string[]>("add_custom_namespace", { context, namespace });
}

export async function listContexts(): Promise<KubeContext[]> {
  return invokeScoped<KubeContext[]>("list_contexts");
}

export async function listNamespaces(
  context: string,
  defaultNs: string | null,
): Promise<NamespaceListResult> {
  return invokeScoped<NamespaceListResult>("list_namespaces", { context, defaultNs });
}

export async function listResources(
  context: string,
  namespace: string,
): Promise<NamespaceResourcesSnapshot> {
  return invokeScoped<NamespaceResourcesSnapshot>("list_resources", { context, namespace });
}

export async function listTargetEvents(
  context: string,
  namespace: string,
  involvedUids: string[],
): Promise<ResourceLoadState<K8sEventItem[]>> {
  return invokeScoped<ResourceLoadState<K8sEventItem[]>>("list_target_events", {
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
  sinceSeconds?: number | null;
  sinceTime?: string | null;
  resumeBufferId: number | null;
  afterLogId: number | null;
  onEvent: (event: LogStreamEvent) => void;
}): Promise<number> {
  const channel = new Channel<LogStreamEvent>();
  channel.onmessage = params.onEvent;
  return invokeScoped<number>("start_log_stream", {
    context: params.context,
    namespace: params.namespace,
    targets: params.targets,
    tailLines: params.tailLines ?? (params.previous ? 2000 : 500),
    previous: params.previous ?? false,
    sinceSeconds: params.sinceSeconds ?? null,
    sinceTime: params.sinceTime ?? null,
    resumeBufferId: params.resumeBufferId,
    afterLogId: params.afterLogId,
    onEvent: channel,
  });
}

export async function stopLogStream(): Promise<void> {
  return invokeScoped("stop_log_stream");
}

export async function copyLogSelection(params: {
  bufferId: number;
  startId: number;
  endId: number;
  criteria: LogFilterCriteria;
  includeSource: boolean;
}): Promise<CopySelectionResult> {
  return invokeScoped<CopySelectionResult>("copy_log_selection", params);
}

export async function getLogContextWindow(
  bufferId: number,
  anchorId: number,
  radius = 20,
): Promise<ContextWindowResult | null> {
  return invokeScoped<ContextWindowResult | null>("get_log_context_window", {
    bufferId,
    anchorId,
    radius,
  });
}

export async function saveExcludeTerms(
  targetKey: string,
  terms: string[],
): Promise<void> {
  return invokeScoped("save_exclude_terms", { targetKey, terms });
}

export async function copyPlainText(text: string): Promise<void> {
  return invoke("copy_plain_text", { text });
}

export async function checkDeploymentRestartPermission(
  context: string,
  namespace: string,
  deploymentName: string,
): Promise<RestartPermissionStatus> {
  return invokeScoped<RestartPermissionStatus>("check_deployment_restart_permission", {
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
  return invokeScoped<number>("trigger_deployment_rollout_restart", {
    context: params.context,
    namespace: params.namespace,
    deploymentName: params.deploymentName,
    containerFilter: params.containerFilter,
    onProgress: channel,
  });
}

export async function cancelRolloutTracking(): Promise<void> {
  return invokeScoped("cancel_rollout_tracking");
}

export async function checkPodDeletePermission(
  context: string,
  namespace: string,
  podName: string,
): Promise<RestartPermissionStatus> {
  return invokeScoped<RestartPermissionStatus>("check_pod_delete_permission", {
    context,
    namespace,
    podName,
  });
}

export async function restartPodDirect(
  context: string,
  namespace: string,
  podName: string,
  podUid: string,
): Promise<void> {
  return invokeScoped("restart_pod_direct", {
    context,
    namespace,
    podName,
    podUid,
  });
}

export async function togglePinnedTarget(
  target: PinnedTarget,
): Promise<PinnedTarget[]> {
  return invokeScoped<PinnedTarget[]>("toggle_pinned_target", { target });
}

export async function listServices(
  context: string,
  namespace: string,
): Promise<ResourceLoadState<K8sServiceItem[]>> {
  return invokeScoped<ResourceLoadState<K8sServiceItem[]>>("list_services", {
    context,
    namespace,
  });
}

export async function listNetworkTopology(
  context: string,
  namespace: string,
): Promise<NamespaceNetworkTopology> {
  return invokeScoped<NamespaceNetworkTopology>("list_network_topology", {
    context,
    namespace,
  });
}

export async function getResourceYaml(params: {
  context: string;
  namespace: string;
  kind: string;
  name: string;
  revealSecrets?: boolean;
  hideManagedFields?: boolean;
}): Promise<ResourceYamlResult> {
  return invokeScoped<ResourceYamlResult>("get_resource_yaml", {
    context: params.context,
    namespace: params.namespace,
    kind: params.kind,
    name: params.name,
    revealSecrets: params.revealSecrets ?? false,
    hideManagedFields: params.hideManagedFields ?? true,
  });
}

export async function describeResource(params: {
  context: string;
  namespace: string;
  kind: string;
  name: string;
}): Promise<ResourceDescribeResult> {
  return invokeScoped<ResourceDescribeResult>("describe_resource", {
    context: params.context,
    namespace: params.namespace,
    kind: params.kind,
    name: params.name,
  });
}

export async function startTerminalSession(
  request: TerminalStartRequest,
  onEvent: (event: TerminalEvent) => void,
): Promise<number> {
  const channel = new Channel<TerminalEvent>();
  channel.onmessage = onEvent;
  return invokeScoped<number>("start_terminal_session", {
    request,
    onEvent: channel,
  });
}

export async function writeTerminalInput(
  sessionId: number,
  data: number[],
): Promise<void> {
  return invokeScoped("write_terminal_input", { sessionId, data });
}

export async function resizeTerminalSession(
  sessionId: number,
  cols: number,
  rows: number,
): Promise<void> {
  return invokeScoped("resize_terminal_session", { sessionId, cols, rows });
}

export async function closeTerminalSession(sessionId: number): Promise<void> {
  return invokeScoped("close_terminal_session", { sessionId });
}

export async function probeLocalPort(port: number): Promise<PortProbeResult> {
  return invoke<PortProbeResult>("probe_local_port", { port });
}

export async function listPortForwards(): Promise<PortForwardEntry[]> {
  return invokeScoped<PortForwardEntry[]>("list_port_forwards");
}

export async function startPortForward(
  request: PortForwardRequest,
  onUpdate: (entry: PortForwardEntry) => void,
): Promise<PortForwardEntry> {
  const channel = new Channel<PortForwardEntry>();
  channel.onmessage = onUpdate;
  return invokeScoped<PortForwardEntry>("start_port_forward", {
    request,
    onUpdate: channel,
  });
}

export async function stopPortForward(id: number): Promise<void> {
  return invokeScoped("stop_port_forward", { id });
}

export async function openLocalForwardUrl(port: number): Promise<void> {
  return invoke("open_local_forward_url", { port });
}

export const GITHUB_RELEASES_URL = "https://github.com/huy8000/PodEcho/releases";

export async function openExternalUrl(url: string): Promise<void> {
  return invoke("open_external_url", { url });
}

export async function cleanupBeforeRelaunch(): Promise<void> {
  return invoke("cleanup_before_relaunch");
}

export async function startNamespaceWatch(
  context: string,
  namespace: string,
  onEvent: (event: ResourceWatchEvent) => void,
): Promise<void> {
  const channel = new Channel<ResourceWatchEvent>();
  channel.onmessage = onEvent;
  return invokeScoped("start_namespace_watch", {
    context,
    namespace,
    onEvent: channel,
  });
}

export async function stopNamespaceWatch(): Promise<void> {
  return invoke("stop_namespace_watch");
}

export async function startDynamicWatch(
  context: string,
  descriptor: ApiResourceDescriptor,
  namespace: string | null,
  onEvent: (event: DynamicWatchEvent) => void,
): Promise<void> {
  const channel = new Channel<DynamicWatchEvent>();
  channel.onmessage = onEvent;
  return invokeScoped("start_dynamic_watch", {
    context,
    descriptor,
    namespace,
    onEvent: channel,
  });
}

export async function stopDynamicWatch(): Promise<void> {
  return invoke("stop_dynamic_watch");
}

export async function discoverApiResources(
  context: string,
  forceRefresh = false,
): Promise<DiscoverySnapshot> {
  return invokeScoped<DiscoverySnapshot>("discover_api_resources", {
    context,
    forceRefresh,
  });
}

export async function listDynamicResources(
  context: string,
  descriptor: ApiResourceDescriptor,
  namespace: string | null,
): Promise<DynamicResourceListResult> {
  return invokeScoped<DynamicResourceListResult>("list_dynamic_resources", {
    context,
    descriptor,
    namespace,
  });
}

export async function getDynamicResourceYaml(params: {
  context: string;
  descriptor: ApiResourceDescriptor;
  namespace: string | null;
  name: string;
  revealSecrets?: boolean;
  hideManagedFields?: boolean;
}): Promise<ResourceYamlResult> {
  return invokeScoped<ResourceYamlResult>("get_dynamic_resource_yaml", {
    context: params.context,
    descriptor: params.descriptor,
    namespace: params.namespace,
    name: params.name,
    revealSecrets: params.revealSecrets ?? false,
    hideManagedFields: params.hideManagedFields ?? true,
  });
}

export async function describeDynamicResource(params: {
  context: string;
  namespace: string | null;
  plural: string;
  group: string;
  name: string;
}): Promise<ResourceDescribeResult> {
  return invokeScoped<ResourceDescribeResult>("describe_dynamic_resource", {
    context: params.context,
    namespace: params.namespace,
    plural: params.plural,
    group: params.group,
    name: params.name,
  });
}

export async function getPodMetrics(
  context: string,
  namespace: string | null,
): Promise<MetricsResult<PodMetricItem>> {
  return invokeScoped<MetricsResult<PodMetricItem>>("get_pod_metrics", {
    context,
    namespace,
  });
}

export async function getNodeMetrics(
  context: string,
): Promise<MetricsResult<NodeMetricItem>> {
  return invokeScoped<MetricsResult<NodeMetricItem>>("get_node_metrics", {
    context,
  });
}

export async function searchGlobalResources(params: {
  context: string;
  namespace: string | null;
  scope: SearchScope;
  query: string;
  limit?: number;
}): Promise<GlobalSearchResult> {
  return invokeScoped<GlobalSearchResult>("search_global_resources", {
    context: params.context,
    namespace: params.namespace,
    scope: params.scope,
    query: params.query,
    limit: params.limit ?? 60,
  });
}

export async function listConnectedSessions(): Promise<ConnectedClusterInfo[]> {
  return invokeScoped<ConnectedClusterInfo[]>("list_connected_sessions");
}

export async function disconnectClusterSession(
  targetSourceId: number,
): Promise<void> {
  return invoke("disconnect_cluster_session", { targetSourceId });
}

export async function exportDiagnosticBundle(
  request: DiagnosticBundleRequest,
): Promise<DiagnosticBundleResult | null> {
  return invokeScoped<DiagnosticBundleResult | null>(
    "export_diagnostic_bundle",
    { request },
  );
}
