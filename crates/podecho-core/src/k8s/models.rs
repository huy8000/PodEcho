use std::collections::HashMap;

use serde::{Deserialize, Serialize};

use crate::kubectl::error::KubectlError;

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct KubeContext {
    pub name: String,
    pub cluster: String,
    pub user: String,
    pub default_namespace: Option<String>,
    pub is_current: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct NamespaceListResult {
    pub namespaces: Vec<String>,
    pub restricted: bool,
    pub warning: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(tag = "status", content = "data", rename_all = "snake_case")]
pub enum ResourceLoadState<T> {
    Loaded(T),
    Forbidden(String),
    Error(KubectlError),
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ContainerPortInfo {
    pub name: Option<String>,
    pub container_port: u16,
    pub protocol: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct EnvVarSummary {
    pub name: String,
    pub source: String,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ResourceRequirementsSummary {
    pub cpu_request: Option<String>,
    pub cpu_limit: Option<String>,
    pub memory_request: Option<String>,
    pub memory_limit: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PodConditionInfo {
    pub condition_type: String,
    pub status: String,
    pub reason: Option<String>,
    pub message: Option<String>,
    pub last_transition_time: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ContainerInfo {
    pub name: String,
    pub ready: bool,
    pub restart_count: u32,
    pub state: String,
    pub state_reason: Option<String>,
    pub state_message: Option<String>,
    pub started_at: Option<String>,
    pub last_termination_reason: Option<String>,
    pub last_termination_message: Option<String>,
    pub last_exit_code: Option<i32>,
    pub last_finished_at: Option<String>,
    pub image: String,
    pub image_id: Option<String>,
    pub ports: Vec<ContainerPortInfo>,
    pub env_vars: Vec<EnvVarSummary>,
    pub env_from: Vec<String>,
    pub liveness_probe: Option<String>,
    pub readiness_probe: Option<String>,
    pub resources: ResourceRequirementsSummary,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PodItem {
    pub uid: String,
    pub name: String,
    pub namespace: String,
    pub phase: String,
    pub ready_containers: u32,
    pub total_containers: u32,
    pub restart_count: u32,
    pub containers: Vec<ContainerInfo>,
    #[serde(default)]
    pub init_containers: Vec<ContainerInfo>,
    #[serde(default)]
    pub conditions: Vec<PodConditionInfo>,
    pub node_name: Option<String>,
    pub pod_ip: Option<String>,
    pub qos_class: Option<String>,
    pub start_time: Option<String>,
    pub owner_kind: Option<WorkloadKind>,
    pub owner_name: Option<String>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "PascalCase")]
pub enum WorkloadKind {
    Deployment,
    StatefulSet,
    Job,
    Pod,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct WorkloadItem {
    pub uid: String,
    pub kind: WorkloadKind,
    pub name: String,
    pub namespace: String,
    pub desired_replicas: u32,
    pub ready_replicas: u32,
    pub pods: Vec<PodItem>,
    pub related_uids: Vec<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct NamespaceResourcesSnapshot {
    pub context: String,
    pub namespace: String,
    pub deployments: ResourceLoadState<Vec<WorkloadItem>>,
    pub statefulsets: ResourceLoadState<Vec<WorkloadItem>>,
    pub jobs: ResourceLoadState<Vec<WorkloadItem>>,
    pub pods_state: ResourceLoadState<Vec<PodItem>>,
    pub replicasets_forbidden: bool,
    pub standalone_pods: Vec<PodItem>,
    pub all_pods: Vec<PodItem>,
    pub warnings: Vec<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct K8sEventItem {
    pub uid: String,
    pub event_type: String,
    pub reason: String,
    pub message: String,
    pub count: u32,
    pub timestamp: Option<String>,
    pub involved_kind: String,
    pub involved_name: String,
    pub involved_uid: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct LogSourceTarget {
    pub pod_name: String,
    pub container_name: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct LogStreamRequest {
    pub source_id: Option<u64>,
    pub context: String,
    pub namespace: String,
    pub targets: Vec<LogSourceTarget>,
    pub tail_lines: u32,
    pub previous: bool,
    #[serde(default)]
    pub since_seconds: Option<u64>,
    #[serde(default)]
    pub since_time: Option<String>,
    pub resume_buffer_id: Option<u64>,
    pub after_log_id: Option<u64>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CopySelectionResult {
    pub line_count: usize,
    pub char_count: usize,
    pub truncated_from_start: bool,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, Default)]
#[serde(rename_all = "snake_case")]
pub enum LogLevel {
    Error,
    Warn,
    Info,
    Debug,
    #[default]
    Unknown,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, Default)]
#[serde(rename_all = "snake_case")]
pub enum LogLevelFilter {
    #[default]
    All,
    WarnAndAbove,
    ErrorOnly,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct LogFieldFilter {
    pub key: String,
    pub value: String,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct LogFilterCriteria {
    pub query: Option<String>,
    pub case_sensitive: bool,
    pub only_matching: bool,
    pub level_filter: LogLevelFilter,
    #[serde(default)]
    pub exclude_terms: Vec<String>,
    pub field_filter: Option<LogFieldFilter>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ContextWindowResult {
    pub anchor_id: u64,
    pub pod_name: String,
    pub container_name: String,
    pub entries: Vec<LogEntry>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum LogEntryKind {
    Stdout,
    SystemInfo,
    SystemDisconnect,
    RestartBoundary,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct LogEntry {
    pub id: u64,
    pub timestamp: Option<String>,
    pub pod_name: String,
    pub container_name: String,
    pub message: String,
    pub kind: LogEntryKind,
    pub level: LogLevel,
    pub is_json: bool,
    pub json_summary: Option<String>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum StreamStatus {
    Connecting,
    Streaming,
    Completed,
    Disconnected,
    Stopped,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(tag = "type", rename_all = "camelCase")]
pub enum LogStreamEvent {
    Reset {
        #[serde(rename = "sessionId")]
        session_id: u64,
    },
    Batch {
        #[serde(rename = "sessionId")]
        session_id: u64,
        entries: Vec<LogEntry>,
        #[serde(rename = "droppedCount")]
        dropped_count: u64,
        #[serde(rename = "firstRetainedId")]
        first_retained_id: Option<u64>,
    },
    StatusChanged {
        #[serde(rename = "sessionId")]
        session_id: u64,
        status: StreamStatus,
        reason: Option<String>,
        error: Option<KubectlError>,
    },
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ServicePortInfo {
    pub name: Option<String>,
    pub port: u16,
    pub target_port: String,
    pub protocol: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct K8sServiceItem {
    pub uid: String,
    pub name: String,
    pub namespace: String,
    pub ports: Vec<ServicePortInfo>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum PortForwardTargetKind {
    Deployment,
    Service,
    Pod,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum PortForwardStatus {
    Starting,
    Active,
    Reconnecting,
    TargetMissing,
    Error,
    Stopped,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PortForwardRequest {
    pub context: String,
    pub namespace: String,
    pub target_kind: PortForwardTargetKind,
    pub target_name: String,
    pub local_port: u16,
    pub remote_port: u16,
    pub auto_reconnect: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PortForwardEntry {
    pub id: u64,
    #[serde(skip)]
    pub source_id: Option<u64>,
    pub context: String,
    pub namespace: String,
    pub target_kind: PortForwardTargetKind,
    pub target_name: String,
    pub requested_local_port: u16,
    pub bound_local_port: Option<u16>,
    pub remote_port: u16,
    pub status: PortForwardStatus,
    pub message: Option<String>,
    pub auto_reconnect: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PortProbeResult {
    pub requested_port: u16,
    pub available: bool,
    pub suggested_port: u16,
    pub warning: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SavedPortForwardRule {
    pub target_kind: PortForwardTargetKind,
    pub target_name: String,
    pub local_port: u16,
    pub remote_port: u16,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PinnedTarget {
    pub context: String,
    pub namespace: String,
    pub kind: WorkloadKind,
    pub name: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RestartPermissionStatus {
    pub allowed: bool,
    pub reason: Option<String>,
    pub degraded: bool,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum RolloutPhase {
    Initiated,
    WaitingForNewPods,
    Succeeded,
    Superseded,
    TimedOut,
    Failed,
    Disconnected,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RolloutProgressEvent {
    pub rollout_id: u64,
    pub context: String,
    pub namespace: String,
    pub deployment_name: String,
    pub phase: RolloutPhase,
    pub desired_replicas: u32,
    pub updated_replicas: u32,
    pub ready_replicas: u32,
    pub available_replicas: u32,
    pub old_replicas: u32,
    pub new_pod_names: Vec<String>,
    pub message: String,
    pub finished: bool,
}

// --- 内部 kubectl JSON 解码辅助结构 ---

pub(crate) fn deserialize_null_default<'de, D, T>(deserializer: D) -> Result<T, D::Error>
where
    T: Default + Deserialize<'de>,
    D: serde::Deserializer<'de>,
{
    let opt = Option::deserialize(deserializer)?;
    Ok(opt.unwrap_or_default())
}

pub(crate) fn deserialize_null_vec<'de, D, T>(deserializer: D) -> Result<Vec<T>, D::Error>
where
    T: Deserialize<'de>,
    D: serde::Deserializer<'de>,
{
    let opt = Option::<Vec<T>>::deserialize(deserializer)?;
    Ok(opt.unwrap_or_default())
}

#[derive(Debug, Clone, Deserialize)]
#[serde(bound(deserialize = "T: Deserialize<'de>"))]
pub struct K8sList<T> {
    #[serde(default = "Vec::new", deserialize_with = "deserialize_null_vec")]
    pub items: Vec<T>,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct K8sOwnerReference {
    pub kind: String,
    pub name: String,
    pub uid: String,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct K8sObjectMeta {
    pub uid: String,
    pub name: String,
    #[serde(default)]
    pub namespace: String,
    #[serde(default)]
    pub generation: Option<i64>,
    #[serde(default)]
    pub creation_timestamp: Option<String>,
    #[serde(default, deserialize_with = "deserialize_null_default")]
    pub labels: HashMap<String, String>,
    #[serde(default, deserialize_with = "deserialize_null_default")]
    pub annotations: HashMap<String, String>,
    #[serde(default, deserialize_with = "deserialize_null_default")]
    pub owner_references: Vec<K8sOwnerReference>,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct K8sDeployment {
    pub metadata: K8sObjectMeta,
    #[serde(default)]
    pub spec: K8sDeploymentSpec,
    #[serde(default)]
    pub status: K8sDeploymentStatus,
}

#[derive(Debug, Clone, Default, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct K8sDeploymentSpec {
    pub replicas: Option<u32>,
    pub progress_deadline_seconds: Option<u64>,
    pub template: Option<K8sPodTemplateSpec>,
}

#[derive(Debug, Clone, Default, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct K8sPodTemplateSpec {
    #[serde(default)]
    pub metadata: K8sTemplateMeta,
}

#[derive(Debug, Clone, Default, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct K8sTemplateMeta {
    #[serde(default)]
    pub annotations: HashMap<String, String>,
}

#[derive(Debug, Clone, Default, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct K8sDeploymentStatus {
    pub observed_generation: Option<i64>,
    pub replicas: Option<u32>,
    pub updated_replicas: Option<u32>,
    pub ready_replicas: Option<u32>,
    pub available_replicas: Option<u32>,
    pub unavailable_replicas: Option<u32>,
    #[serde(default)]
    pub conditions: Vec<K8sDeploymentCondition>,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct K8sDeploymentCondition {
    #[serde(rename = "type")]
    pub condition_type: String,
    pub status: String,
    pub reason: Option<String>,
    pub message: Option<String>,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct K8sStatefulSet {
    pub metadata: K8sObjectMeta,
    #[serde(default)]
    pub spec: K8sWorkloadSpec,
    #[serde(default)]
    pub status: K8sWorkloadStatus,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct K8sJob {
    pub metadata: K8sObjectMeta,
    #[serde(default)]
    pub spec: K8sJobSpec,
    #[serde(default)]
    pub status: K8sJobStatus,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct K8sReplicaSet {
    pub metadata: K8sObjectMeta,
}

#[derive(Debug, Clone, Default, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct K8sWorkloadSpec {
    pub replicas: Option<u32>,
}

#[derive(Debug, Clone, Default, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct K8sWorkloadStatus {
    pub ready_replicas: Option<u32>,
}

#[derive(Debug, Clone, Default, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct K8sJobSpec {
    pub completions: Option<u32>,
}

#[derive(Debug, Clone, Default, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct K8sJobStatus {
    pub succeeded: Option<u32>,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct K8sPod {
    pub metadata: K8sObjectMeta,
    #[serde(default)]
    pub spec: K8sPodSpec,
    #[serde(default)]
    pub status: K8sPodStatus,
}

#[derive(Debug, Clone, Default, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct K8sPodSpec {
    #[serde(default, deserialize_with = "deserialize_null_default")]
    pub containers: Vec<K8sContainerSpec>,
    #[serde(default, deserialize_with = "deserialize_null_default")]
    pub init_containers: Vec<K8sContainerSpec>,
    pub node_name: Option<String>,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct K8sContainerSpec {
    pub name: String,
    #[serde(default)]
    pub image: String,
    #[serde(default)]
    pub ports: Vec<K8sContainerPort>,
    #[serde(default)]
    pub env: Vec<K8sEnvVar>,
    #[serde(default)]
    pub env_from: Vec<K8sEnvFromSource>,
    pub liveness_probe: Option<serde_json::Value>,
    pub readiness_probe: Option<serde_json::Value>,
    pub resources: Option<K8sResourceRequirements>,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct K8sContainerPort {
    pub name: Option<String>,
    pub container_port: u16,
    pub protocol: Option<String>,
}

/// 仅解析变量名与 valueFrom 来源，不读取或透传任何明文 value。
#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct K8sEnvVar {
    pub name: String,
    pub value_from: Option<K8sEnvVarSource>,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct K8sEnvVarSource {
    pub config_map_key_ref: Option<K8sKeyRef>,
    pub secret_key_ref: Option<K8sKeyRef>,
    pub field_ref: Option<K8sFieldRef>,
    pub resource_field_ref: Option<K8sResourceFieldRef>,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct K8sKeyRef {
    pub name: Option<String>,
    pub key: Option<String>,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct K8sFieldRef {
    pub field_path: Option<String>,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct K8sResourceFieldRef {
    pub resource: Option<String>,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct K8sEnvFromSource {
    pub config_map_ref: Option<K8sLocalObjRef>,
    pub secret_ref: Option<K8sLocalObjRef>,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct K8sLocalObjRef {
    pub name: Option<String>,
}

#[derive(Debug, Clone, Default, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct K8sResourceRequirements {
    #[serde(default)]
    pub requests: HashMap<String, String>,
    #[serde(default)]
    pub limits: HashMap<String, String>,
}

#[derive(Debug, Clone, Default, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct K8sPodStatus {
    pub phase: Option<String>,
    #[serde(rename = "podIP")]
    pub pod_ip: Option<String>,
    pub qos_class: Option<String>,
    pub start_time: Option<String>,
    #[serde(default, deserialize_with = "deserialize_null_default")]
    pub conditions: Vec<K8sPodCondition>,
    #[serde(default, deserialize_with = "deserialize_null_default")]
    pub container_statuses: Vec<K8sContainerStatus>,
    #[serde(default, deserialize_with = "deserialize_null_default")]
    pub init_container_statuses: Vec<K8sContainerStatus>,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct K8sPodCondition {
    #[serde(rename = "type")]
    pub condition_type: String,
    pub status: String,
    pub reason: Option<String>,
    pub message: Option<String>,
    pub last_transition_time: Option<String>,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct K8sContainerStatus {
    pub name: String,
    #[serde(default)]
    pub ready: bool,
    #[serde(default)]
    pub restart_count: u32,
    #[serde(rename = "imageID")]
    pub image_id: Option<String>,
    pub state: Option<serde_json::Value>,
    pub last_state: Option<serde_json::Value>,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct K8sRawService {
    pub metadata: K8sObjectMeta,
    #[serde(default)]
    pub spec: K8sServiceSpec,
}

#[derive(Debug, Clone, Default, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct K8sServiceSpec {
    #[serde(rename = "type")]
    pub service_type: Option<String>,
    #[serde(rename = "clusterIP")]
    pub cluster_ip: Option<String>,
    #[serde(default, deserialize_with = "deserialize_null_default")]
    pub selector: HashMap<String, String>,
    #[serde(default, deserialize_with = "deserialize_null_default")]
    pub ports: Vec<K8sServicePort>,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct K8sServicePort {
    pub name: Option<String>,
    pub port: u16,
    pub target_port: Option<serde_json::Value>,
    pub node_port: Option<u16>,
    pub protocol: Option<String>,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct K8sRawEvent {
    pub metadata: K8sObjectMeta,
    #[serde(rename = "type")]
    pub event_type: Option<String>,
    pub reason: Option<String>,
    pub message: Option<String>,
    pub count: Option<u32>,
    pub last_timestamp: Option<String>,
    pub event_time: Option<String>,
    pub series: Option<K8sEventSeries>,
    pub involved_object: Option<K8sInvolvedObject>,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct K8sEventSeries {
    pub count: Option<u32>,
    pub last_observed_time: Option<String>,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct K8sInvolvedObject {
    pub kind: Option<String>,
    pub name: Option<String>,
    pub uid: Option<String>,
}
