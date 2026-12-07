export type KubectlError =
  | { kind: "kubectl_not_found"; searched_paths: string[] }
  | { kind: "credential_plugin_missing"; plugin: string; detail: string }
  | { kind: "network_unreachable"; detail: string }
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

export interface ContainerInfo {
  name: string;
  ready: boolean;
  restartCount: number;
  state: string;
  stateReason: string | null;
  lastTerminationReason: string | null;
  lastExitCode: number | null;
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

export type NavSection = "services" | "port_forwards" | "session";
export type ServicesViewMode = "workloads" | "pods";
export type WorkbenchTab = "overview" | "logs" | "events" | "config";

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
