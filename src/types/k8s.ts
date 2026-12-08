export type KubectlError =
  | { kind: "kubectl_not_found"; searched_paths: string[] }
  | { kind: "credential_plugin_missing"; plugin: string; detail: string }
  | { kind: "network_unreachable"; detail: string }
  | { kind: "tls_error"; detail: string }
  | { kind: "read_only_blocked"; action: string }
  | { kind: "auth_failed"; detail: string }
  | { kind: "permission_denied"; resource: string; verb: string; detail: string }
  | { kind: "not_found"; resource: string; detail: string }
  | { kind: "previous_log_unavailable"; reason: string }
  | { kind: "command_failed"; exit_code: number | null; detail: string };

export interface EnvironmentStatus {
  ok: boolean;
  kubectlPath: string | null;
  kubectlVersion: string | null;
  searchedPaths: string[];
  shellEnvLoaded: boolean;
  error: KubectlError | null;
}

export interface KubeconfigProfile {
  id: number;
  name: string;
  path: string;
  contextName?: string | null;
  server?: string | null;
  group?: string | null;
  note?: string | null;
  readOnly: boolean;
  allowPortForwardInReadOnly: boolean;
  isProduction: boolean;
}

export interface ImportableCluster {
  contextName: string;
  cluster: string;
  user: string;
  server: string | null;
  defaultNamespace: string | null;
  isCurrent: boolean;
}

export type ClusterGroupColor =
  | "blue"
  | "emerald"
  | "amber"
  | "rose"
  | "violet"
  | "cyan"
  | "slate";

export interface ClusterGroup {
  name: string;
  color: ClusterGroupColor;
}

export interface ImportClusterItem {
  contextName: string;
  name: string;
  group?: string | null;
  groupColor?: string | null;
  note?: string | null;
  readOnly?: boolean;
  allowPortForwardInReadOnly?: boolean;
  isProduction?: boolean;
}

export interface ManualClusterConfig {
  server: string;
  authType: "token" | "client_cert";
  token?: string | null;
  clientCert?: string | null;
  clientKey?: string | null;
  caCert?: string | null;
  insecureSkipTlsVerify: boolean;
  defaultNamespace?: string | null;
}

export interface ParsedClusterConfig {
  contextName: string;
  server: string;
  authType: "token" | "client_cert" | null;
  token: string | null;
  clientCert: string | null;
  clientKey: string | null;
  caCert: string | null;
  insecureSkipTlsVerify: boolean;
  defaultNamespace: string | null;
  yaml: string;
}

export interface ClusterTestResult {
  serverVersion: string | null;
  latencyMs: number;
}

export interface AppPreferences {
  lastContext: string | null;
  lastNamespaceByContext: Record<string, string>;
  customNamespacesByContext: Record<string, string[]>;
  excludeTermsByTarget: Record<string, string[]>;
  pinnedTargets: PinnedTarget[];
  savedPortForwardsByTarget: Record<string, SavedPortForwardRule[]>;
  customKubectlPath: string | null;
  activeKubeconfigId: number | null;
  kubeconfigs: KubeconfigProfile[];
  clusterGroups: ClusterGroup[];
}

export interface KubeContext {
  name: string;
  cluster: string;
  user: string;
  defaultNamespace: string | null;
  isCurrent: boolean;
}

export interface NamespaceListResult {
  namespaces: string[];
  restricted: boolean;
  warning: string | null;
}

export type ResourceLoadState<T> =
  | { status: "loaded"; data: T }
  | { status: "forbidden"; data: string }
  | { status: "error"; data: KubectlError };

export interface ContainerPortInfo {
  name: string | null;
  containerPort: number;
  protocol: string;
}

export interface EnvVarSummary {
  name: string;
  source: string;
}

export interface ResourceRequirementsSummary {
  cpuRequest: string | null;
  cpuLimit: string | null;
  memoryRequest: string | null;
  memoryLimit: string | null;
}

export interface PodConditionInfo {
  conditionType: string;
  status: string;
  reason: string | null;
  message: string | null;
  lastTransitionTime: string | null;
}

export interface ContainerInfo {
  name: string;
  ready: boolean;
  restartCount: number;
  state: string;
  stateReason: string | null;
  stateMessage: string | null;
  startedAt: string | null;
  lastTerminationReason: string | null;
  lastTerminationMessage: string | null;
  lastExitCode: number | null;
  lastFinishedAt: string | null;
  image: string;
  imageId: string | null;
  ports: ContainerPortInfo[];
  envVars: EnvVarSummary[];
  envFrom: string[];
  livenessProbe: string | null;
  readinessProbe: string | null;
  resources: ResourceRequirementsSummary;
}

export interface ServicePortInfo {
  name: string | null;
  port: number;
  targetPort: string;
  protocol: string;
}

export interface K8sServiceItem {
  uid: string;
  name: string;
  namespace: string;
  ports: ServicePortInfo[];
}

export type PortForwardTargetKind = "deployment" | "service" | "pod";

export type PortForwardStatus =
  | "starting"
  | "active"
  | "reconnecting"
  | "target_missing"
  | "error"
  | "stopped";

export interface PortForwardRequest {
  context: string;
  namespace: string;
  targetKind: PortForwardTargetKind;
  targetName: string;
  localPort: number;
  remotePort: number;
  autoReconnect: boolean;
}

export interface PortForwardEntry {
  id: number;
  context: string;
  namespace: string;
  targetKind: PortForwardTargetKind;
  targetName: string;
  requestedLocalPort: number;
  boundLocalPort: number | null;
  remotePort: number;
  status: PortForwardStatus;
  message: string | null;
  autoReconnect: boolean;
}

export interface PortProbeResult {
  requestedPort: number;
  available: boolean;
  suggestedPort: number;
  warning: string | null;
}

export interface SavedPortForwardRule {
  targetKind: PortForwardTargetKind;
  targetName: string;
  localPort: number;
  remotePort: number;
}

export interface PinnedTarget {
  context: string;
  namespace: string;
  kind: WorkloadKind;
  name: string;
}

export type WorkloadKind = "Deployment" | "StatefulSet" | "Job" | "Pod";

export interface PodItem {
  uid: string;
  name: string;
  namespace: string;
  phase: string;
  readyContainers: number;
  totalContainers: number;
  restartCount: number;
  containers: ContainerInfo[];
  initContainers: ContainerInfo[];
  conditions: PodConditionInfo[];
  nodeName: string | null;
  podIp: string | null;
  qosClass: string | null;
  startTime: string | null;
  ownerKind: WorkloadKind | null;
  ownerName: string | null;
}

export interface WorkloadItem {
  uid: string;
  kind: WorkloadKind;
  name: string;
  namespace: string;
  desiredReplicas: number;
  readyReplicas: number;
  pods: PodItem[];
  relatedUids: string[];
}

export interface NamespaceResourcesSnapshot {
  context: string;
  namespace: string;
  deployments: ResourceLoadState<WorkloadItem[]>;
  statefulsets: ResourceLoadState<WorkloadItem[]>;
  jobs: ResourceLoadState<WorkloadItem[]>;
  podsState: ResourceLoadState<PodItem[]>;
  replicasetsForbidden: boolean;
  standalonePods: PodItem[];
  allPods: PodItem[];
  warnings: string[];
}

export interface K8sEventItem {
  uid: string;
  eventType: string;
  reason: string;
  message: string;
  count: number;
  timestamp: string | null;
  involvedKind: string;
  involvedName: string;
  involvedUid: string;
}

export interface LogSourceTarget {
  podName: string;
  containerName: string;
}

export interface CopySelectionResult {
  lineCount: number;
  charCount: number;
  truncatedFromStart: boolean;
}

export interface RestartPermissionStatus {
  allowed: boolean;
  reason: string | null;
  degraded: boolean;
}

export type RolloutPhase =
  | "initiated"
  | "waiting_for_new_pods"
  | "succeeded"
  | "superseded"
  | "timed_out"
  | "failed"
  | "disconnected";

export interface RolloutProgressEvent {
  rolloutId: number;
  context: string;
  namespace: string;
  deploymentName: string;
  phase: RolloutPhase;
  desiredReplicas: number;
  updatedReplicas: number;
  readyReplicas: number;
  availableReplicas: number;
  oldReplicas: number;
  newPodNames: string[];
  message: string;
  finished: boolean;
}

export type LogLevel = "error" | "warn" | "info" | "debug" | "unknown";

export type LogLevelFilter = "all" | "warn_and_above" | "error_only";

export interface LogFieldFilter {
  key: string;
  value: string;
}

export interface LogFilterCriteria {
  query: string | null;
  caseSensitive: boolean;
  onlyMatching: boolean;
  levelFilter: LogLevelFilter;
  excludeTerms: string[];
  fieldFilter: LogFieldFilter | null;
}

export interface ContextWindowResult {
  anchorId: number;
  podName: string;
  containerName: string;
  entries: LogEntry[];
}

export type LogEntryKind =
  | "stdout"
  | "system_info"
  | "system_disconnect"
  | "restart_boundary";

export interface LogEntry {
  id: number;
  timestamp: string | null;
  podName: string;
  containerName: string;
  message: string;
  kind: LogEntryKind;
  level: LogLevel;
  isJson: boolean;
  jsonSummary: string | null;
}

export type StreamStatus =
  | "connecting"
  | "streaming"
  | "completed"
  | "disconnected"
  | "stopped";

export type LogStreamEvent =
  | { type: "reset"; sessionId: number }
  | {
      type: "batch";
      sessionId: number;
      entries: LogEntry[];
      droppedCount: number;
      firstRetainedId: number | null;
    }
  | {
      type: "statusChanged";
      sessionId: number;
      status: StreamStatus;
      reason: string | null;
      error: KubectlError | null;
    };

export const ALL_PODS_SCOPE = "__ALL__";
export const ALL_CONTAINERS_SCOPE = "__ALL__";

export interface SelectedTarget {
  uid: string;
  kind: WorkloadKind;
  name: string;
  pods: PodItem[];
  relatedUids: string[];
  desiredReplicas?: number;
  readyReplicas?: number;
  selectedPodName: string;
  selectedContainerName: string;
  previousMode: boolean;
}

export type NavSection =
  | "services"
  | "network"
  | "resources"
  | "port_forwards"
  | "session";
export type WorkbenchTab =
  | "overview"
  | "logs"
  | "events"
  | "config"
  | "inspect"
  | "terminal";

export type LogTimeRange =
  | "default"
  | "5m"
  | "15m"
  | "1h"
  | "6h"
  | "24h"
  | "custom";

export interface ResourceYamlResult {
  kind: string;
  name: string;
  namespace: string;
  yaml: string;
  redacted: boolean;
  secretKeys: string[];
  decodedSecrets: Record<string, string>;
}

export interface ResourceDescribeResult {
  kind: string;
  name: string;
  namespace: string;
  output: string;
}

export type NetworkDiagnosticSeverity = "error" | "warn" | "info";

export interface NetworkDiagnosticIssue {
  severity: NetworkDiagnosticSeverity;
  code: string;
  message: string;
}

export type PortMappingStatus =
  | "healthy"
  | "no_ready_endpoints"
  | "target_port_mismatch"
  | "selectorless";

export interface ServicePortMapping {
  portName: string | null;
  servicePort: number;
  targetPort: string;
  nodePort: number | null;
  protocol: string;
  endpointPort: number | null;
  matchedContainerPorts: string[];
  status: PortMappingStatus;
  detail: string | null;
}

export interface EndpointTargetItem {
  addresses: string[];
  ready: boolean;
  serving: boolean | null;
  terminating: boolean | null;
  podName: string | null;
  podUid: string | null;
  nodeName: string | null;
}

export interface EndpointSlicePortInfo {
  name: string | null;
  port: number | null;
  protocol: string;
}

export interface EndpointSliceSummary {
  name: string;
  addressType: string;
  readyCount: number;
  notReadyCount: number;
  terminatingCount: number;
  ports: EndpointSlicePortInfo[];
  endpoints: EndpointTargetItem[];
}

export interface TopologyPodSummary {
  uid: string;
  name: string;
  phase: string;
  readyContainers: number;
  totalContainers: number;
  podIp: string | null;
  containerPorts: ContainerPortInfo[];
  referencedByEndpoint: boolean;
  matchedBySelector: boolean;
}

export interface ServiceTopologyItem {
  uid: string;
  name: string;
  namespace: string;
  serviceType: string;
  clusterIp: string | null;
  selector: Record<string, string>;
  ports: ServicePortInfo[];
  endpointSlices: EndpointSliceSummary[];
  targetPods: TopologyPodSummary[];
  portMappings: ServicePortMapping[];
  issues: NetworkDiagnosticIssue[];
  health: "healthy" | "warn" | "error" | "info";
}

export interface NamespaceNetworkTopology {
  context: string;
  namespace: string;
  services: ResourceLoadState<ServiceTopologyItem[]>;
  endpointslicesForbidden: boolean;
  warnings: string[];
}

export interface TerminalStartRequest {
  context: string;
  namespace: string;
  podName: string;
  containerName: string;
  shell: string | null;
  cols: number;
  rows: number;
}

export type TerminalEvent =
  | { type: "started"; sessionId: number; shell: string }
  | { type: "output"; sessionId: number; dataBase64: string }
  | {
      type: "exited";
      sessionId: number;
      exitCode: number | null;
      message: string | null;
      hint: string | null;
    }
  | { type: "error"; sessionId: number; error: KubectlError };

export interface PortForwardPrefill {
  targetKind: PortForwardTargetKind;
  targetName: string;
  remotePort?: number | null;
}

export interface LogTab {
  id: string;
  title: string;
  context: string;
  namespace: string;
  selectedTarget: SelectedTarget | null;
  streamKey: string | null;
  searchQuery: string;
  searchCaseSensitive: boolean;
  onlyMatching: boolean;
  levelFilter: LogLevelFilter;
  excludeTerms: string[];
  fieldFilter: LogFieldFilter | null;
  following: boolean;
  scrollTop: number;
  wrapLines: boolean;
  structuredJsonMode: boolean;
  workbenchTab: WorkbenchTab;
  selectionAnchorId: number | null;
  selectionFocusId: number | null;
  logBufferId: number | null;
  logTimeRange: LogTimeRange;
  logSinceCustom: string | null;
}

export type WatchState =
  | "connecting"
  | "synced"
  | "reconnecting"
  | "degraded"
  | "error";

export interface ResourceWatchEvent {
  state: WatchState;
  message: string | null;
  snapshot: NamespaceResourcesSnapshot | null;
}

export interface DynamicWatchEvent {
  resourceId: string;
  state: WatchState;
  message: string | null;
  result: DynamicResourceListResult | null;
}

export type ResourceCategory =
  | "workloads"
  | "network"
  | "config_storage"
  | "cluster"
  | "custom";

export interface ApiResourceDescriptor {
  id: string;
  group: string;
  version: string;
  kind: string;
  plural: string;
  namespaced: boolean;
  verbs: string[];
  shortNames: string[];
  category: ResourceCategory;
  isCrd: boolean;
  isFeatured: boolean;
}

export interface DiscoverySnapshot {
  resources: ApiResourceDescriptor[];
  crdCount: number;
  discoveredAt: string;
  warnings: string[];
}

export interface DynamicTableColumn {
  key: string;
  label: string;
}

export interface DynamicResourceRow {
  uid: string;
  name: string;
  namespace: string;
  kind: string;
  group: string;
  version: string;
  plural: string;
  age: string;
  status: string;
  statusLevel: string;
  cells: Record<string, string>;
  labels: Record<string, string>;
}

export interface DynamicResourceListResult {
  descriptor: ApiResourceDescriptor;
  columns: DynamicTableColumn[];
  rows: DynamicResourceRow[];
  warnings: string[];
  usedServerTable: boolean;
}

export type MetricsAvailability =
  | "available"
  | "not_installed"
  | "forbidden"
  | "error";

export interface ContainerMetricItem {
  name: string;
  cpuMillicores: number;
  memoryBytes: number;
}

export interface PodMetricItem {
  podName: string;
  namespace: string;
  cpuMillicores: number;
  memoryBytes: number;
  containers: ContainerMetricItem[];
}

export interface NodeMetricItem {
  nodeName: string;
  cpuMillicores: number;
  memoryBytes: number;
}

export interface MetricsResult<T> {
  availability: MetricsAvailability;
  message: string | null;
  items: T[];
  fetchedAt: string;
}

export type SearchScope =
  | "current_namespace"
  | "current_cluster"
  | "connected_clusters";

export interface ClusterSearchItem {
  id: string;
  sourceId: number;
  clusterName: string;
  context: string;
  namespace: string;
  kind: string;
  group: string;
  version: string;
  plural: string;
  namespaced: boolean;
  name: string;
  subtitle: string;
  statusLevel: string;
  ip: string | null;
  labels: Record<string, string>;
}

export interface ConnectedClusterInfo {
  sourceId: number;
  clusterName: string;
  context: string;
  indexedCount: number;
  isActive: boolean;
}

export interface GlobalSearchResult {
  items: ClusterSearchItem[];
  connectedClusters: ConnectedClusterInfo[];
  warnings: string[];
}

export interface DiagnosticBundleRequest {
  context: string;
  namespace: string;
  targetKind: string;
  targetName: string;
  podNames: string[];
  includePreviousLogs: boolean;
  logTailLines: number;
  includeDescribe: boolean;
  includeEvents: boolean;
  includeMetrics: boolean;
}

export interface DiagnosticBundleResult {
  savedPath: string;
  fileCount: number;
  totalBytes: number;
  redactedCount: number;
  warnings: string[];
}

export function formatCpuMillicores(m: number): string {
  if (m >= 1000) return `${(m / 1000).toFixed(2)}c`;
  return `${m}m`;
}

export function formatMemoryBytes(bytes: number): string {
  const kib = 1024;
  const mib = kib * 1024;
  const gib = mib * 1024;
  if (bytes >= gib) return `${(bytes / gib).toFixed(1)} GiB`;
  if (bytes >= mib) return `${Math.round(bytes / mib)} MiB`;
  if (bytes >= kib) return `${Math.round(bytes / kib)} KiB`;
  return `${bytes} B`;
}

export function formatKubectlError(err: KubectlError): { title: string; detail: string } {
  switch (err.kind) {
    case "kubectl_not_found":
      return {
        title: "未找到 kubectl 命令",
        detail: `已搜索路径：${err.searched_paths.slice(0, 6).join("、")}。请安装 kubectl 或在下方手动指定路径。`,
      };
    case "credential_plugin_missing":
      return {
        title: `找不到登录凭据插件：${err.plugin}`,
        detail: `请检查本机命令路径（PATH）或凭据登录状态。原始信息：${err.detail}`,
      };
    case "network_unreachable":
      return {
        title: "无法连接到远程集群",
        detail: `网络不可达、VPN 未连接或请求超时。${err.detail}`,
      };
    case "tls_error":
      return {
        title: "TLS 证书校验失败",
        detail: `请检查集群 CA 证书配置或证书有效期。${err.detail}`,
      };
    case "read_only_blocked":
      return {
        title: "只读模式已拦截操作",
        detail: `当前集群处于只读模式，已禁止「${err.action}」。`,
      };
    case "auth_failed":
      return {
        title: "集群认证失败",
        detail: `凭据可能已过期，请在本机终端重新登录后重试。${err.detail}`,
      };
    case "permission_denied":
      return {
        title: `权限不足（403）：无权 ${err.verb} ${err.resource}`,
        detail: err.detail,
      };
    case "not_found":
      return {
        title: `目标不存在（404）：${err.resource}`,
        detail: err.detail,
      };
    case "previous_log_unavailable":
      return {
        title: "无法获取上一次运行日志",
        detail: err.reason,
      };
    case "command_failed":
      return {
        title: `kubectl 执行失败${err.exit_code !== null ? ` (退出码 ${err.exit_code})` : ""}`,
        detail: err.detail,
      };
  }
}
