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
pub struct ContainerInfo {
    pub name: String,
    pub ready: bool,
    pub restart_count: u32,
    pub state: String,
    pub state_reason: Option<String>,
    pub last_termination_reason: Option<String>,
    pub last_exit_code: Option<i32>,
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
    pub context: String,
    pub namespace: String,
    pub targets: Vec<LogSourceTarget>,
    pub tail_lines: u32,
    pub previous: bool,
    pub since_time: Option<String>,
    pub preserve_existing: bool,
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

#[derive(Debug, Clone, Deserialize)]
pub struct K8sList<T> {
    #[serde(default = "Vec::new")]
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
    #[serde(default)]
    pub annotations: HashMap<String, String>,
    #[serde(default)]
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
    #[serde(default)]
    pub containers: Vec<K8sContainerSpec>,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct K8sContainerSpec {
    pub name: String,
}

#[derive(Debug, Clone, Default, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct K8sPodStatus {
    pub phase: Option<String>,
    #[serde(default)]
    pub container_statuses: Vec<K8sContainerStatus>,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct K8sContainerStatus {
    pub name: String,
    #[serde(default)]
    pub ready: bool,
    #[serde(default)]
    pub restart_count: u32,
    pub state: Option<serde_json::Value>,
    pub last_state: Option<serde_json::Value>,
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
