use std::collections::HashMap;
use std::fmt::Write as _;

use kube::Client;
use kube::api::{Api, ListParams};
use kube::core::{ApiResource, DynamicObject};
use serde::{Deserialize, Serialize};
use serde_json::Value;

use crate::env::KubectlOptions;
use crate::k8s::client::{build_kube_client_from_options, map_kube_error, request_with_timeout};
use crate::k8s::models::K8sEventItem;
use crate::kubectl::error::KubectlError;
use crate::provider::parse_and_filter_events;

pub(crate) const LAST_APPLIED_ANNOTATION: &str = "kubectl.kubernetes.io/last-applied-configuration";

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "PascalCase")]
pub enum InspectResourceKind {
    Deployment,
    StatefulSet,
    Job,
    ReplicaSet,
    Pod,
    Service,
    EndpointSlice,
    ConfigMap,
    Secret,
}

impl InspectResourceKind {
    pub fn api_resource(self) -> ApiResource {
        match self {
            Self::Deployment => ApiResource::erase::<k8s_openapi::api::apps::v1::Deployment>(&()),
            Self::StatefulSet => ApiResource::erase::<k8s_openapi::api::apps::v1::StatefulSet>(&()),
            Self::Job => ApiResource::erase::<k8s_openapi::api::batch::v1::Job>(&()),
            Self::ReplicaSet => ApiResource::erase::<k8s_openapi::api::apps::v1::ReplicaSet>(&()),
            Self::Pod => ApiResource::erase::<k8s_openapi::api::core::v1::Pod>(&()),
            Self::Service => ApiResource::erase::<k8s_openapi::api::core::v1::Service>(&()),
            Self::EndpointSlice => {
                ApiResource::erase::<k8s_openapi::api::discovery::v1::EndpointSlice>(&())
            }
            Self::ConfigMap => ApiResource::erase::<k8s_openapi::api::core::v1::ConfigMap>(&()),
            Self::Secret => ApiResource::erase::<k8s_openapi::api::core::v1::Secret>(&()),
        }
    }

    pub fn parse(raw: &str) -> Result<Self, KubectlError> {
        match raw.trim().to_ascii_lowercase().as_str() {
            "deployment" | "deployments" | "deploy" => Ok(Self::Deployment),
            "statefulset" | "statefulsets" | "sts" => Ok(Self::StatefulSet),
            "job" | "jobs" => Ok(Self::Job),
            "replicaset" | "replicasets" | "rs" => Ok(Self::ReplicaSet),
            "pod" | "pods" | "po" => Ok(Self::Pod),
            "service" | "services" | "svc" => Ok(Self::Service),
            "endpointslice" | "endpointslices" => Ok(Self::EndpointSlice),
            "configmap" | "configmaps" | "cm" => Ok(Self::ConfigMap),
            "secret" | "secrets" => Ok(Self::Secret),
            other => Err(KubectlError::CommandFailed {
                exit_code: None,
                detail: format!("不支持查看该资源类型：{other}"),
            }),
        }
    }

    pub fn kubectl_resource(self) -> &'static str {
        match self {
            Self::Deployment => "deployment",
            Self::StatefulSet => "statefulset",
            Self::Job => "job",
            Self::ReplicaSet => "replicaset",
            Self::Pod => "pod",
            Self::Service => "service",
            Self::EndpointSlice => "endpointslice",
            Self::ConfigMap => "configmap",
            Self::Secret => "secret",
        }
    }

    pub fn display_name(self) -> &'static str {
        match self {
            Self::Deployment => "Deployment",
            Self::StatefulSet => "StatefulSet",
            Self::Job => "Job",
            Self::ReplicaSet => "ReplicaSet",
            Self::Pod => "Pod",
            Self::Service => "Service",
            Self::EndpointSlice => "EndpointSlice",
            Self::ConfigMap => "ConfigMap",
            Self::Secret => "Secret",
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ResourceYamlResult {
    pub kind: String,
    pub name: String,
    pub namespace: String,
    pub yaml: String,
    pub redacted: bool,
    pub secret_keys: Vec<String>,
    pub decoded_secrets: HashMap<String, String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ResourceDescribeResult {
    pub kind: String,
    pub name: String,
    pub namespace: String,
    pub output: String,
}

pub fn validate_resource_name(name: &str) -> Result<String, KubectlError> {
    let trimmed = name.trim();
    if trimmed.is_empty() || trimmed.starts_with('-') || trimmed.chars().any(char::is_whitespace) {
        return Err(KubectlError::CommandFailed {
            exit_code: None,
            detail: format!("无效的资源名称：{name}"),
        });
    }
    Ok(trimmed.to_string())
}

pub async fn get_resource_yaml(
    options: &KubectlOptions,
    context: &str,
    namespace: &str,
    kind: InspectResourceKind,
    name: &str,
    reveal_secrets: bool,
    hide_managed_fields: bool,
) -> Result<ResourceYamlResult, KubectlError> {
    let name = validate_resource_name(name)?;
    let client = build_kube_client_from_options(options, context).await?;
    get_resource_yaml_with_client(
        &client,
        namespace,
        kind,
        &name,
        reveal_secrets,
        hide_managed_fields,
    )
    .await
}

pub(crate) async fn get_resource_yaml_with_client(
    client: &Client,
    namespace: &str,
    kind: InspectResourceKind,
    safe_name: &str,
    reveal_secrets: bool,
    hide_managed_fields: bool,
) -> Result<ResourceYamlResult, KubectlError> {
    let ar = kind.api_resource();
    let api: Api<DynamicObject> = Api::namespaced_with(client.clone(), namespace, &ar);
    let hint = format!("{}/{}", kind.kubectl_resource(), safe_name);
    let obj = request_with_timeout(api.get(safe_name))
        .await
        .map_err(|e| map_kube_error(&e, &hint, "get"))?;

    let raw = serde_yaml_ng::to_string(&obj).map_err(|e| KubectlError::CommandFailed {
        exit_code: None,
        detail: format!("序列化 YAML 失败：{e}"),
    })?;

    let cleaned = if hide_managed_fields {
        strip_managed_fields_yaml(&raw)
    } else {
        raw
    };

    let (yaml, redacted, secret_keys, decoded_secrets) = if kind == InspectResourceKind::Secret {
        if reveal_secrets {
            let decoded = decode_secret_yaml_data(&cleaned);
            let keys: Vec<String> = decoded.keys().cloned().collect();
            (cleaned, false, keys, decoded)
        } else {
            let (masked, keys) = redact_secret_yaml(&cleaned);
            (masked, true, keys, HashMap::new())
        }
    } else {
        (cleaned, false, Vec::new(), HashMap::new())
    };

    Ok(ResourceYamlResult {
        kind: kind.display_name().to_string(),
        name: safe_name.to_owned(),
        namespace: namespace.to_string(),
        yaml,
        redacted,
        secret_keys,
        decoded_secrets,
    })
}

pub async fn describe_resource(
    options: &KubectlOptions,
    context: &str,
    namespace: &str,
    kind: InspectResourceKind,
    name: &str,
) -> Result<ResourceDescribeResult, KubectlError> {
    let name = validate_resource_name(name)?;
    let client = build_kube_client_from_options(options, context).await?;
    describe_resource_with_client(&client, namespace, kind, &name, |_| {}).await
}

pub(crate) async fn describe_resource_with_client(
    client: &Client,
    namespace: &str,
    kind: InspectResourceKind,
    safe_name: &str,
    prepare: impl FnOnce(&mut Value),
) -> Result<ResourceDescribeResult, KubectlError> {
    let ar = kind.api_resource();
    let api: Api<DynamicObject> = Api::namespaced_with(client.clone(), namespace, &ar);
    let hint = format!("{}/{}", kind.kubectl_resource(), safe_name);
    let obj = request_with_timeout(api.get(safe_name))
        .await
        .map_err(|e| map_kube_error(&e, &hint, "get"))?;

    let mut obj_val = serde_json::to_value(&obj).map_err(|e| KubectlError::CommandFailed {
        exit_code: None,
        detail: format!("序列化资源对象失败：{e}"),
    })?;
    prepare(&mut obj_val);
    let uid = obj.metadata.uid.clone();
    let events =
        fetch_namespace_events_for_describe(client, namespace, uid.as_deref(), safe_name).await;
    let output = format_native_describe(&obj_val, &events);

    Ok(ResourceDescribeResult {
        kind: kind.display_name().to_string(),
        name: safe_name.to_owned(),
        namespace: namespace.to_string(),
        output,
    })
}

pub async fn fetch_namespace_events_for_describe(
    client: &Client,
    namespace: &str,
    uid: Option<&str>,
    name: &str,
) -> Vec<K8sEventItem> {
    let ev_ar = ApiResource::erase::<k8s_openapi::api::core::v1::Event>(&());
    let api: Api<DynamicObject> = Api::namespaced_with(client.clone(), namespace, &ev_ar);
    let Ok(list) = request_with_timeout(api.list(&ListParams::default())).await else {
        return Vec::new();
    };
    let Ok(raw) = serde_json::to_string(&list) else {
        return Vec::new();
    };
    let uids: Vec<String> = uid.map(|u| vec![u.to_string()]).unwrap_or_default();
    let Ok(all_events) = parse_and_filter_events(&raw, &uids) else {
        return Vec::new();
    };
    if !uids.is_empty() {
        return all_events;
    }
    all_events
        .into_iter()
        .filter(|e| e.involved_name == name)
        .collect()
}

/// 纯 Rust 原生生成类似 `kubectl describe` 的可读详情文本。
/// 注意：对 Secret 仅输出 key 与字节长度，绝不输出明文。
pub fn format_native_describe(obj: &Value, events: &[K8sEventItem]) -> String {
    let mut out = String::new();
    let meta = obj.get("metadata").unwrap_or(&Value::Null);
    let kind = obj.get("kind").and_then(Value::as_str).unwrap_or("Unknown");
    let api_version = obj
        .get("apiVersion")
        .and_then(Value::as_str)
        .unwrap_or("v1");
    let name = meta.get("name").and_then(Value::as_str).unwrap_or("<none>");
    let namespace = meta.get("namespace").and_then(Value::as_str);
    let created = meta
        .get("creationTimestamp")
        .and_then(Value::as_str)
        .unwrap_or("<unset>");

    let _ = writeln!(out, "Name:               {name}");
    if let Some(ns) = namespace {
        let _ = writeln!(out, "Namespace:          {ns}");
    }
    let _ = writeln!(out, "Kind:               {kind} ({api_version})");
    let _ = writeln!(out, "CreationTimestamp:  {created}");

    write_kv_map(&mut out, "Labels", meta.get("labels"));
    let mut annotations = meta
        .get("annotations")
        .and_then(Value::as_object)
        .cloned()
        .unwrap_or_default();
    annotations.remove(LAST_APPLIED_ANNOTATION);
    write_kv_map(&mut out, "Annotations", Some(&Value::Object(annotations)));

    if let Some(owners) = meta.get("ownerReferences").and_then(Value::as_array)
        && !owners.is_empty()
    {
        let summary: Vec<String> = owners
            .iter()
            .filter_map(|o| {
                let okind = o.get("kind").and_then(Value::as_str)?;
                let oname = o.get("name").and_then(Value::as_str)?;
                Some(format!("{okind}/{oname}"))
            })
            .collect();
        if !summary.is_empty() {
            let _ = writeln!(out, "Controlled By:      {}", summary.join(", "));
        }
    }

    match kind {
        "Pod" => describe_pod_sections(&mut out, obj),
        "Deployment" | "StatefulSet" | "DaemonSet" | "ReplicaSet" => {
            describe_workload_sections(&mut out, kind, obj);
        }
        "Service" => describe_service_sections(&mut out, obj),
        "Secret" => describe_secret_sections(&mut out, obj),
        "ConfigMap" => describe_configmap_sections(&mut out, obj),
        _ => describe_generic_sections(&mut out, obj),
    }

    if events.is_empty() {
        let _ = writeln!(out, "Events:             <none>");
    } else {
        let _ = writeln!(out, "Events:");
        let _ = writeln!(
            out,
            "  Type     Reason              Count  LastSeen              Message"
        );
        let _ = writeln!(
            out,
            "  ----     ------              -----  --------              -------"
        );
        for ev in events.iter().take(25) {
            let ts = ev.timestamp.as_deref().unwrap_or("-");
            let _ = writeln!(
                out,
                "  {:<8} {:<19} {:<6} {:<21} {}",
                ev.event_type, ev.reason, ev.count, ts, ev.message
            );
        }
    }

    out
}

fn truncate_chars(s: &str, max_chars: usize) -> Option<&str> {
    s.char_indices().nth(max_chars).map(|(idx, _)| &s[..idx])
}

fn write_kv_map(out: &mut String, title: &str, val: Option<&Value>) {
    let Some(map) = val.and_then(Value::as_object) else {
        let _ = writeln!(out, "{title:<19} <none>");
        return;
    };
    if map.is_empty() {
        let _ = writeln!(out, "{title:<19} <none>");
        return;
    }
    let mut keys: Vec<&String> = map.keys().collect();
    keys.sort();
    for (idx, k) in keys.into_iter().enumerate() {
        let v = map.get(k).and_then(Value::as_str).unwrap_or("");
        let display_v = if let Some(prefix) = truncate_chars(v, 160) {
            format!("{prefix}... ({} chars)", v.chars().count())
        } else {
            v.to_string()
        };
        if idx == 0 {
            let _ = writeln!(out, "{title:<19} {k}={display_v}");
        } else {
            let _ = writeln!(out, "{:<19} {k}={display_v}", "");
        }
    }
}

fn describe_pod_sections(out: &mut String, obj: &Value) {
    let spec = obj.get("spec").unwrap_or(&Value::Null);
    let status = obj.get("status").unwrap_or(&Value::Null);

    let node = spec
        .get("nodeName")
        .and_then(Value::as_str)
        .unwrap_or("<none>");
    let sa = spec
        .get("serviceAccountName")
        .and_then(Value::as_str)
        .unwrap_or("default");
    let phase = status
        .get("phase")
        .and_then(Value::as_str)
        .unwrap_or("Unknown");
    let pod_ip = status
        .get("podIP")
        .and_then(Value::as_str)
        .unwrap_or("<none>");
    let start_time = status
        .get("startTime")
        .and_then(Value::as_str)
        .unwrap_or("<unset>");

    let _ = writeln!(out, "Node:               {node}");
    let _ = writeln!(out, "Start Time:         {start_time}");
    let _ = writeln!(out, "Status:             {phase}");
    let _ = writeln!(out, "IP:                 {pod_ip}");
    let _ = writeln!(out, "Service Account:    {sa}");

    let status_map = container_status_map(status.get("containerStatuses"));
    let init_status_map = container_status_map(status.get("initContainerStatuses"));

    if let Some(inits) = spec.get("initContainers").and_then(Value::as_array)
        && !inits.is_empty()
    {
        let _ = writeln!(out, "Init Containers:");
        for c in inits {
            write_container_block(out, c, &init_status_map);
        }
    }
    if let Some(containers) = spec.get("containers").and_then(Value::as_array) {
        let _ = writeln!(out, "Containers:");
        for c in containers {
            write_container_block(out, c, &status_map);
        }
    }

    if let Some(conds) = status.get("conditions").and_then(Value::as_array)
        && !conds.is_empty()
    {
        let _ = writeln!(out, "Conditions:");
        let _ = writeln!(out, "  Type                        Status  Reason");
        for cond in conds {
            let ctype = cond.get("type").and_then(Value::as_str).unwrap_or("-");
            let cstatus = cond.get("status").and_then(Value::as_str).unwrap_or("-");
            let creason = cond.get("reason").and_then(Value::as_str).unwrap_or("");
            let _ = writeln!(out, "  {:<27} {:<7} {}", ctype, cstatus, creason);
        }
    }
}

fn container_status_map(arr: Option<&Value>) -> HashMap<String, &Value> {
    let mut map = HashMap::new();
    if let Some(items) = arr.and_then(Value::as_array) {
        for item in items {
            if let Some(name) = item.get("name").and_then(Value::as_str) {
                map.insert(name.to_string(), item);
            }
        }
    }
    map
}

fn write_container_block(out: &mut String, c: &Value, status_map: &HashMap<String, &Value>) {
    let cname = c.get("name").and_then(Value::as_str).unwrap_or("unknown");
    let image = c.get("image").and_then(Value::as_str).unwrap_or("<none>");
    let _ = writeln!(out, "  {cname}:");
    let _ = writeln!(out, "    Image:          {image}");

    if let Some(ports) = c.get("ports").and_then(Value::as_array)
        && !ports.is_empty()
    {
        let port_list: Vec<String> = ports
            .iter()
            .filter_map(|p| {
                let cp = p.get("containerPort").and_then(Value::as_i64)?;
                let proto = p.get("protocol").and_then(Value::as_str).unwrap_or("TCP");
                Some(format!("{cp}/{proto}"))
            })
            .collect();
        let _ = writeln!(out, "    Ports:          {}", port_list.join(", "));
    }

    if let Some(st) = status_map.get(cname) {
        let ready = st.get("ready").and_then(Value::as_bool).unwrap_or(false);
        let restarts = st.get("restartCount").and_then(Value::as_i64).unwrap_or(0);
        let state_str = format_container_state(st.get("state"));
        let _ = writeln!(out, "    State:          {state_str}");
        if let Some(last) = st.get("lastState").and_then(Value::as_object)
            && !last.is_empty()
        {
            let _ = writeln!(
                out,
                "    Last State:     {}",
                format_container_state(st.get("lastState"))
            );
        }
        let _ = writeln!(out, "    Ready:          {ready}");
        let _ = writeln!(out, "    Restart Count:  {restarts}");
    }

    if let Some(res) = c.get("resources").and_then(Value::as_object) {
        for (label, key) in [("Limits", "limits"), ("Requests", "requests")] {
            if let Some(map) = res.get(key).and_then(Value::as_object)
                && !map.is_empty()
            {
                let pairs: Vec<String> = map
                    .iter()
                    .map(|(k, v)| format!("{k}={}", v.as_str().unwrap_or(&v.to_string())))
                    .collect();
                let _ = writeln!(out, "    {label:<15} {}", pairs.join(", "));
            }
        }
    }
}

fn format_container_state(state: Option<&Value>) -> String {
    let Some(obj) = state.and_then(Value::as_object) else {
        return "Unknown".to_string();
    };
    if let Some(r) = obj.get("running") {
        let at = r.get("startedAt").and_then(Value::as_str).unwrap_or("-");
        return format!("Running (startedAt: {at})");
    }
    if let Some(w) = obj.get("waiting") {
        let reason = w.get("reason").and_then(Value::as_str).unwrap_or("Waiting");
        let msg = w.get("message").and_then(Value::as_str).unwrap_or("");
        return if msg.is_empty() {
            format!("Waiting ({reason})")
        } else {
            format!("Waiting ({reason}: {msg})")
        };
    }
    if let Some(t) = obj.get("terminated") {
        let reason = t
            .get("reason")
            .and_then(Value::as_str)
            .unwrap_or("Terminated");
        let code = t.get("exitCode").and_then(Value::as_i64).unwrap_or(0);
        return format!("Terminated ({reason}, exitCode={code})");
    }
    "Unknown".to_string()
}

fn describe_workload_sections(out: &mut String, kind: &str, obj: &Value) {
    let spec = obj.get("spec").unwrap_or(&Value::Null);
    let status = obj.get("status").unwrap_or(&Value::Null);
    if let Some(sel) = spec.get("selector").and_then(|s| s.get("matchLabels")) {
        write_kv_map(out, "Selector", Some(sel));
    }
    if kind == "Deployment" || kind == "StatefulSet" || kind == "ReplicaSet" {
        let desired = spec.get("replicas").and_then(Value::as_i64).unwrap_or(1);
        let ready = status
            .get("readyReplicas")
            .and_then(Value::as_i64)
            .unwrap_or(0);
        let updated = status
            .get("updatedReplicas")
            .and_then(Value::as_i64)
            .unwrap_or(0);
        let available = status
            .get("availableReplicas")
            .and_then(Value::as_i64)
            .unwrap_or(0);
        let _ = writeln!(
            out,
            "Replicas:           {desired} desired | {updated} updated | {ready} ready | {available} available"
        );
    }
    if let Some(containers) = spec
        .get("template")
        .and_then(|t| t.get("spec"))
        .and_then(|s| s.get("containers"))
        .and_then(Value::as_array)
    {
        let empty = HashMap::new();
        let _ = writeln!(out, "Pod Template Containers:");
        for c in containers {
            write_container_block(out, c, &empty);
        }
    }
    if let Some(conds) = status.get("conditions").and_then(Value::as_array)
        && !conds.is_empty()
    {
        let _ = writeln!(out, "Conditions:");
        for cond in conds {
            let ctype = cond.get("type").and_then(Value::as_str).unwrap_or("-");
            let cstatus = cond.get("status").and_then(Value::as_str).unwrap_or("-");
            let reason = cond.get("reason").and_then(Value::as_str).unwrap_or("");
            let msg = cond.get("message").and_then(Value::as_str).unwrap_or("");
            let _ = writeln!(out, "  {ctype}: {cstatus} ({reason}) {msg}");
        }
    }
}

fn describe_service_sections(out: &mut String, obj: &Value) {
    let spec = obj.get("spec").unwrap_or(&Value::Null);
    write_kv_map(out, "Selector", spec.get("selector"));
    let stype = spec
        .get("type")
        .and_then(Value::as_str)
        .unwrap_or("ClusterIP");
    let cip = spec
        .get("clusterIP")
        .and_then(Value::as_str)
        .unwrap_or("<none>");
    let _ = writeln!(out, "Type:               {stype}");
    let _ = writeln!(out, "IP:                 {cip}");
    if let Some(ports) = spec.get("ports").and_then(Value::as_array) {
        for p in ports {
            let pname = p.get("name").and_then(Value::as_str).unwrap_or("<unnamed>");
            let port = p.get("port").and_then(Value::as_i64).unwrap_or(0);
            let target = p
                .get("targetPort")
                .map(|v| v.to_string().trim_matches('"').to_string())
                .unwrap_or_else(|| port.to_string());
            let proto = p.get("protocol").and_then(Value::as_str).unwrap_or("TCP");
            let _ = writeln!(
                out,
                "Port:               {pname} {port}/{proto} -> {target}"
            );
        }
    }
}

fn describe_secret_sections(out: &mut String, obj: &Value) {
    let stype = obj.get("type").and_then(Value::as_str).unwrap_or("Opaque");
    let _ = writeln!(out, "Type:               {stype}");
    let _ = writeln!(out, "Data:");
    if let Some(data) = obj.get("data").and_then(Value::as_object)
        && !data.is_empty()
    {
        let mut keys: Vec<&String> = data.keys().collect();
        keys.sort();
        for k in keys {
            let encoded_len = data.get(k).and_then(Value::as_str).map_or(0, str::len);
            let approx_bytes = (encoded_len * 3) / 4;
            let _ = writeln!(out, "  {k}:  ~{approx_bytes} bytes [REDACTED]");
        }
    } else {
        let _ = writeln!(out, "  <none>");
    }
}

fn describe_configmap_sections(out: &mut String, obj: &Value) {
    let _ = writeln!(out, "Data:");
    if let Some(data) = obj.get("data").and_then(Value::as_object)
        && !data.is_empty()
    {
        let mut keys: Vec<&String> = data.keys().collect();
        keys.sort();
        for k in keys {
            let val = data.get(k).and_then(Value::as_str).unwrap_or("");
            let preview = if let Some(prefix) = truncate_chars(val, 240) {
                format!("{prefix}... ({} bytes)", val.len())
            } else {
                val.to_string()
            };
            let _ = writeln!(out, "  {k}: {preview}");
        }
    } else {
        let _ = writeln!(out, "  <none>");
    }
}

fn describe_generic_sections(out: &mut String, obj: &Value) {
    for (label, key) in [("Spec", "spec"), ("Status", "status")] {
        if let Some(section) = obj.get(key)
            && !section.is_null()
            && let Ok(yaml) = serde_yaml_ng::to_string(section)
        {
            let _ = writeln!(out, "{label}:");
            for line in yaml.lines().take(60) {
                let _ = writeln!(out, "  {line}");
            }
        }
    }
}

/// 移除 `metadata.managedFields:` 块，保留其余 YAML 结构。
pub fn strip_managed_fields_yaml(yaml: &str) -> String {
    let mut out = String::with_capacity(yaml.len());
    let mut in_metadata = false;
    let mut metadata_indent = 0usize;
    let mut skipping_indent: Option<usize> = None;

    for line in yaml.lines() {
        let trimmed = line.trim();
        let indent = line.len() - line.trim_start().len();

        if let Some(skip_indent) = skipping_indent {
            if trimmed.is_empty()
                || indent > skip_indent
                || (indent == skip_indent && trimmed.starts_with('-'))
            {
                continue;
            }
            skipping_indent = None;
        }

        if !trimmed.is_empty() && !trimmed.starts_with('#') {
            if indent == 0 {
                in_metadata = trimmed == "metadata:";
                metadata_indent = 0;
            } else if in_metadata && indent <= metadata_indent {
                in_metadata = false;
            }
        }

        if in_metadata && trimmed.starts_with("managedFields:") {
            skipping_indent = Some(indent);
            continue;
        }

        out.push_str(line);
        out.push('\n');
    }

    if !yaml.ends_with('\n') && out.ends_with('\n') {
        out.pop();
    }
    out
}

/// 对 Secret YAML 中的 `data:`、`stringData:` 与 `last-applied-configuration` 注解进行脱敏。
pub fn redact_secret_yaml(yaml: &str) -> (String, Vec<String>) {
    let mut out = String::with_capacity(yaml.len());
    let mut secret_keys = Vec::new();
    let mut active_section: Option<usize> = None;
    let mut skip_block_indent: Option<usize> = None;

    for line in yaml.lines() {
        let trimmed = line.trim();
        let indent = line.len() - line.trim_start().len();

        if let Some(block_indent) = skip_block_indent {
            if trimmed.is_empty() || indent > block_indent {
                continue;
            }
            skip_block_indent = None;
        }

        if !trimmed.is_empty() && !trimmed.starts_with('#') && indent == 0 {
            if trimmed == "data:" || trimmed == "stringData:" {
                active_section = Some(0);
                out.push_str(line);
                out.push('\n');
                continue;
            } else {
                active_section = None;
            }
        }

        // 脱敏 kubectl.kubernetes.io/last-applied-configuration 注解，防止泄漏 Secret 原文
        if let Some(colon_idx) = trimmed.find(':')
            && trimmed[..colon_idx].trim() == LAST_APPLIED_ANNOTATION
        {
            let key_part = &line[..line.len() - line.trim_start().len() + colon_idx + 1];
            let val_part = trimmed[colon_idx + 1..].trim();
            out.push_str(key_part);
            out.push_str(" \"<REDACTED>\"\n");
            if val_part.starts_with('|') || val_part.starts_with('>') {
                skip_block_indent = Some(indent);
            }
            continue;
        }

        if let Some(sec_indent) = active_section
            && indent > sec_indent
            && !trimmed.is_empty()
            && !trimmed.starts_with('#')
            && !trimmed.starts_with('-')
            && let Some(colon_idx) = trimmed.find(':')
        {
            let key = trimmed[..colon_idx].trim().to_string();
            if !secret_keys.contains(&key) {
                secret_keys.push(key);
            }
            let val_part = trimmed[colon_idx + 1..].trim();
            let prefix_len = line.len() - line.trim_start().len() + colon_idx + 1;
            out.push_str(&line[..prefix_len]);
            out.push_str(" \"<REDACTED>\"\n");
            if val_part.starts_with('|') || val_part.starts_with('>') {
                skip_block_indent = Some(indent);
            }
            continue;
        }

        out.push_str(line);
        out.push('\n');
    }

    if !yaml.ends_with('\n') && out.ends_with('\n') {
        out.pop();
    }
    (out, secret_keys)
}

/// 当显式查看 Secret 明文时，提取并解码顶层 `data:` 键的 Base64 值。
pub fn decode_secret_yaml_data(yaml: &str) -> HashMap<String, String> {
    let mut result = HashMap::new();
    let mut in_data = false;

    for line in yaml.lines() {
        let trimmed = line.trim();
        let indent = line.len() - line.trim_start().len();
        if trimmed.is_empty() || trimmed.starts_with('#') {
            continue;
        }
        if indent == 0 {
            in_data = trimmed == "data:";
            continue;
        }
        if in_data
            && indent > 0
            && !trimmed.starts_with('-')
            && let Some(colon_idx) = trimmed.find(':')
        {
            let key = trimmed[..colon_idx].trim().to_string();
            let raw_val = trimmed[colon_idx + 1..]
                .trim()
                .trim_matches('"')
                .trim_matches('\'');
            if let Ok(bytes) = decode_base64(raw_val) {
                let decoded = match String::from_utf8(bytes) {
                    Ok(text) => text,
                    Err(e) => format!("<binary {} bytes>", e.into_bytes().len()),
                };
                result.insert(key, decoded);
            }
        }
    }
    result
}

fn decode_base64(input: &str) -> Result<Vec<u8>, ()> {
    let clean: Vec<u8> = input.bytes().filter(|b| !b.is_ascii_whitespace()).collect();
    if !clean.len().is_multiple_of(4) {
        return Err(());
    }
    let mut out = Vec::with_capacity(clean.len() / 4 * 3);
    for chunk in clean.chunks_exact(4) {
        let v0 = b64_val(chunk[0])?;
        let v1 = b64_val(chunk[1])?;
        let pad2 = chunk[2] == b'=';
        let pad3 = chunk[3] == b'=';
        let v2 = if pad2 { 0 } else { b64_val(chunk[2])? };
        let v3 = if pad3 { 0 } else { b64_val(chunk[3])? };
        let triple = ((v0 as u32) << 18) | ((v1 as u32) << 12) | ((v2 as u32) << 6) | (v3 as u32);
        out.push(((triple >> 16) & 0xFF) as u8);
        if !pad2 {
            out.push(((triple >> 8) & 0xFF) as u8);
        }
        if !pad3 {
            out.push((triple & 0xFF) as u8);
        }
    }
    Ok(out)
}

fn b64_val(b: u8) -> Result<u8, ()> {
    match b {
        b'A'..=b'Z' => Ok(b - b'A'),
        b'a'..=b'z' => Ok(b - b'a' + 26),
        b'0'..=b'9' => Ok(b - b'0' + 52),
        b'+' => Ok(62),
        b'/' => Ok(63),
        _ => Err(()),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn validates_resource_kind_and_rejects_unsafe_names() {
        assert_eq!(
            InspectResourceKind::parse("endpointslice").unwrap(),
            InspectResourceKind::EndpointSlice
        );
        assert_eq!(
            InspectResourceKind::parse("Secret").unwrap(),
            InspectResourceKind::Secret
        );
        assert!(InspectResourceKind::parse("CustomUnknown").is_err());
        assert!(validate_resource_name("my-pod-1").is_ok());
        assert!(validate_resource_name("").is_err());
        assert!(validate_resource_name("--all").is_err());
        assert!(validate_resource_name("pod a").is_err());
    }

    #[test]
    fn strips_managed_fields_without_touching_sibling_fields() {
        let yaml = "\
apiVersion: v1
kind: Pod
metadata:
  name: web-0
  namespace: default
  managedFields:
  - manager: kubelet
    operation: Update
    fieldsV1:
      f:status: {}
  labels:
    app: web
spec:
  containers: []
";
        let stripped = strip_managed_fields_yaml(yaml);
        assert!(!stripped.contains("managedFields"));
        assert!(!stripped.contains("kubelet"));
        assert!(stripped.contains("name: web-0"));
        assert!(stripped.contains("app: web"));
        assert!(stripped.contains("containers: []"));
    }

    #[test]
    fn redacts_secret_data_multiline_string_data_and_last_applied_annotation() {
        let yaml = "\
apiVersion: v1
kind: Secret
metadata:
  name: db-creds
  annotations:
    kubectl.kubernetes.io/last-applied-configuration: |
      {\"data\":{\"password\":\"c3VwZXJzZWNyZXQ=\"}}
    other: keep-me
data:
  password: c3VwZXJzZWNyZXQ=
  token: dG9rZW4xMjM=
stringData:
  tls.key: |
    -----BEGIN KEY-----
    SECRET_BODY
    -----END KEY-----
type: Opaque
";
        let (redacted, keys) = redact_secret_yaml(yaml);
        assert!(!redacted.contains("c3VwZXJzZWNyZXQ="));
        assert!(!redacted.contains("dG9rZW4xMjM="));
        assert!(!redacted.contains("SECRET_BODY"));
        assert!(redacted.contains("other: keep-me"));
        assert!(redacted.contains("type: Opaque"));
        assert!(redacted.contains("\"<REDACTED>\""));
        assert_eq!(keys, vec!["password", "token", "tls.key"]);

        let decoded = decode_secret_yaml_data(yaml);
        assert_eq!(
            decoded.get("password").map(String::as_str),
            Some("supersecret")
        );
        assert_eq!(decoded.get("token").map(String::as_str), Some("token123"));
    }

    #[test]
    fn formats_native_describe_without_leaking_secrets() {
        let pod_val = serde_json::json!({
            "apiVersion": "v1",
            "kind": "Pod",
            "metadata": {
                "name": "web-0",
                "namespace": "default",
                "labels": { "app": "web" }
            },
            "spec": {
                "nodeName": "node-1",
                "containers": [{
                    "name": "app",
                    "image": "nginx:1.25",
                    "ports": [{ "containerPort": 80, "protocol": "TCP" }]
                }]
            },
            "status": {
                "phase": "Running",
                "podIP": "10.0.0.2",
                "containerStatuses": [{
                    "name": "app",
                    "ready": true,
                    "restartCount": 1,
                    "state": { "running": { "startedAt": "2026-12-08T00:00:00Z" } }
                }],
                "conditions": [{ "type": "Ready", "status": "True" }]
            }
        });
        let events = vec![K8sEventItem {
            uid: "ev-1".into(),
            event_type: "Normal".into(),
            reason: "Started".into(),
            message: "Started container app".into(),
            count: 1,
            timestamp: Some("2026-12-08T00:00:01Z".into()),
            involved_kind: "Pod".into(),
            involved_name: "web-0".into(),
            involved_uid: "pod-1".into(),
        }];
        let out = format_native_describe(&pod_val, &events);
        assert!(out.contains("Name:               web-0"));
        assert!(out.contains("nginx:1.25"));
        assert!(out.contains("Started container app"));

        let secret_val = serde_json::json!({
            "apiVersion": "v1",
            "kind": "Secret",
            "metadata": { "name": "db-secret", "namespace": "default" },
            "type": "Opaque",
            "data": { "password": "c3VwZXJzZWNyZXQ=" }
        });
        let secret_out = format_native_describe(&secret_val, &[]);
        assert!(secret_out.contains("password:"));
        assert!(secret_out.contains("[REDACTED]"));
        assert!(!secret_out.contains("c3VwZXJzZWNyZXQ="));
        assert!(!secret_out.contains("supersecret"));

        let long_cn = "中文注释测试".repeat(60);
        let cm_val = serde_json::json!({
            "apiVersion": "v1",
            "kind": "ConfigMap",
            "metadata": {
                "name": "cn-cm",
                "namespace": "default",
                "annotations": { "desc": long_cn }
            },
            "data": { "app.yaml": long_cn }
        });
        let cm_out = format_native_describe(&cm_val, &[]);
        assert!(cm_out.contains("Name:               cn-cm"));
        assert!(cm_out.contains("..."));
    }
}
