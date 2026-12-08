use std::collections::HashMap;

use chrono::{DateTime, Utc};
use kube::Client;
use kube::api::{Api, DynamicObject, GroupVersionKind, ListParams};
use kube::core::ApiResource;
use serde::{Deserialize, Serialize};
use serde_json::Value;

use crate::env::KubectlOptions;
use crate::k8s::client::{build_kube_client_from_options, map_kube_error, request_with_timeout};
use crate::k8s::discovery::{ApiResourceDescriptor, discover_api_resources};
use crate::k8s::inspect::{
    ResourceDescribeResult, ResourceYamlResult, decode_secret_yaml_data,
    fetch_namespace_events_for_describe, format_native_describe, redact_secret_yaml,
    strip_managed_fields_yaml, validate_resource_name,
};
use crate::kubectl::error::KubectlError;

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DynamicTableColumn {
    pub key: String,
    pub label: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DynamicResourceRow {
    pub uid: String,
    pub name: String,
    pub namespace: String,
    pub kind: String,
    pub group: String,
    pub version: String,
    pub plural: String,
    pub age: String,
    pub status: String,
    pub status_level: String,
    pub cells: HashMap<String, String>,
    pub labels: HashMap<String, String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DynamicResourceListResult {
    pub descriptor: ApiResourceDescriptor,
    pub columns: Vec<DynamicTableColumn>,
    pub rows: Vec<DynamicResourceRow>,
    pub warnings: Vec<String>,
    pub used_server_table: bool,
}

pub fn to_api_resource(desc: &ApiResourceDescriptor) -> ApiResource {
    let gvk = GroupVersionKind::gvk(&desc.group, &desc.version, &desc.kind);
    let mut ar = ApiResource::from_gvk_with_plural(&gvk, &desc.plural);
    ar.api_version = if desc.group.is_empty() {
        desc.version.clone()
    } else {
        format!("{}/{}", desc.group, desc.version)
    };
    ar
}

pub fn dynamic_api(
    client: &Client,
    desc: &ApiResourceDescriptor,
    namespace: Option<&str>,
) -> Api<DynamicObject> {
    let ar = to_api_resource(desc);
    if desc.namespaced
        && let Some(ns) = namespace.map(str::trim).filter(|s| !s.is_empty())
    {
        return Api::namespaced_with(client.clone(), ns, &ar);
    }
    Api::all_with(client.clone(), &ar)
}

pub async fn list_dynamic_resources(
    client: &Client,
    desc: &ApiResourceDescriptor,
    namespace: Option<&str>,
) -> Result<DynamicResourceListResult, KubectlError> {
    let effective_ns = if desc.namespaced {
        namespace.map(str::trim).filter(|s| !s.is_empty())
    } else {
        None
    };

    // 高频内置资源使用专精字段提取
    if is_specialized_builtin(desc) {
        let api = dynamic_api(client, desc, effective_ns);
        let list = request_with_timeout(api.list(&ListParams::default()))
            .await
            .map_err(|e| map_kube_error(&e, &desc.plural, "list"))?;
        return Ok(build_rows_from_dynamic_objects(desc, &list.items, false));
    }

    // 通用资源 / CRD 优先尝试 Server-Side Table 以获取 additionalPrinterColumns
    if let Ok(table_res) = fetch_server_table(client, desc, effective_ns).await {
        return Ok(table_res);
    }

    let api = dynamic_api(client, desc, effective_ns);
    let list = request_with_timeout(api.list(&ListParams::default()))
        .await
        .map_err(|e| map_kube_error(&e, &desc.plural, "list"))?;
    Ok(build_rows_from_dynamic_objects(desc, &list.items, false))
}

fn is_specialized_builtin(desc: &ApiResourceDescriptor) -> bool {
    matches!(
        (desc.group.as_str(), desc.plural.as_str()),
        ("", "nodes")
            | ("autoscaling", "horizontalpodautoscalers")
            | ("", "persistentvolumeclaims")
            | ("networking.k8s.io", "ingresses")
            | ("", "configmaps")
            | ("", "secrets")
            | ("apps", "daemonsets")
            | ("batch", "cronjobs")
    )
}

#[derive(Debug, Default, Deserialize)]
#[serde(rename_all = "camelCase")]
struct RawTable {
    #[serde(default)]
    column_definitions: Vec<RawTableColumnDef>,
    #[serde(default)]
    rows: Vec<RawTableRow>,
}

#[derive(Debug, Default, Deserialize)]
struct RawTableColumnDef {
    name: String,
    #[serde(default)]
    priority: i32,
}

#[derive(Debug, Default, Deserialize)]
struct RawTableRow {
    #[serde(default)]
    cells: Vec<Value>,
    #[serde(default)]
    object: Option<Value>,
}

async fn fetch_server_table(
    client: &Client,
    desc: &ApiResourceDescriptor,
    namespace: Option<&str>,
) -> Result<DynamicResourceListResult, KubectlError> {
    let path = build_resource_list_path(desc, namespace);
    let req = http::Request::get(&path)
        .header(
            http::header::ACCEPT,
            "application/json;as=Table;v=v1;g=meta.k8s.io",
        )
        .body(Vec::new())
        .map_err(|e| KubectlError::CommandFailed {
            exit_code: None,
            detail: format!("构建 Table 请求失败：{e}"),
        })?;

    let raw: RawTable = request_with_timeout(client.request(req))
        .await
        .map_err(|e| map_kube_error(&e, &desc.plural, "list"))?;

    Ok(parse_server_table(desc, raw))
}

pub fn build_resource_list_path(desc: &ApiResourceDescriptor, namespace: Option<&str>) -> String {
    let ns_part = if desc.namespaced {
        namespace
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .map(|ns| format!("/namespaces/{ns}"))
            .unwrap_or_default()
    } else {
        String::new()
    };
    if desc.group.is_empty() {
        format!("/api/{}{}/{}", desc.version, ns_part, desc.plural)
    } else {
        format!(
            "/apis/{}/{}{}/{}",
            desc.group, desc.version, ns_part, desc.plural
        )
    }
}

fn parse_server_table(desc: &ApiResourceDescriptor, raw: RawTable) -> DynamicResourceListResult {
    // 保留 priority == 0 的标准列（最多 6 列，避免过宽），且跳过重复 Name
    let selected_indices: Vec<usize> = raw
        .column_definitions
        .iter()
        .enumerate()
        .filter(|(_, col)| col.priority == 0)
        .take(7)
        .map(|(idx, _)| idx)
        .collect();

    let mut columns = Vec::new();
    if desc.namespaced {
        columns.push(DynamicTableColumn {
            key: "_namespace".to_string(),
            label: "Namespace".to_string(),
        });
    }
    for &idx in &selected_indices {
        let col_name = &raw.column_definitions[idx].name;
        columns.push(DynamicTableColumn {
            key: format!("col_{idx}"),
            label: col_name.clone(),
        });
    }

    let mut rows = Vec::with_capacity(raw.rows.len());
    for row in raw.rows {
        let meta = row.object.as_ref().and_then(|o| o.get("metadata"));
        let name = meta
            .and_then(|m| m.get("name"))
            .and_then(Value::as_str)
            .map(ToString::to_string)
            .or_else(|| row.cells.first().map(format_cell_value))
            .unwrap_or_default();
        let namespace = meta
            .and_then(|m| m.get("namespace"))
            .and_then(Value::as_str)
            .unwrap_or_default()
            .to_string();
        let uid = meta
            .and_then(|m| m.get("uid"))
            .and_then(Value::as_str)
            .map(ToString::to_string)
            .unwrap_or_else(|| format!("{}/{}/{}", desc.id, namespace, name));
        let age = meta
            .and_then(|m| m.get("creationTimestamp"))
            .and_then(Value::as_str)
            .map(format_age_from_rfc3339)
            .unwrap_or_else(|| "-".to_string());

        let mut labels = HashMap::new();
        if let Some(obj) = meta
            .and_then(|m| m.get("labels"))
            .and_then(Value::as_object)
        {
            for (k, v) in obj {
                if let Some(sv) = v.as_str() {
                    labels.insert(k.clone(), sv.to_string());
                }
            }
        }

        let mut cells = HashMap::new();
        if desc.namespaced {
            cells.insert("_namespace".to_string(), namespace.clone());
        }
        let mut status = String::new();
        for &idx in &selected_indices {
            let val = row
                .cells
                .get(idx)
                .map(format_cell_value)
                .unwrap_or_else(|| "-".to_string());
            let label_lower = raw.column_definitions[idx].name.to_ascii_lowercase();
            if status.is_empty()
                && (label_lower.contains("status")
                    || label_lower.contains("phase")
                    || label_lower.contains("ready")
                    || label_lower.contains("state"))
            {
                status = val.clone();
            }
            cells.insert(format!("col_{idx}"), val);
        }

        let status_level = infer_status_level(&status);
        rows.push(DynamicResourceRow {
            uid,
            name,
            namespace,
            kind: desc.kind.clone(),
            group: desc.group.clone(),
            version: desc.version.clone(),
            plural: desc.plural.clone(),
            age,
            status: if status.is_empty() {
                "-".to_string()
            } else {
                status
            },
            status_level,
            cells,
            labels,
        });
    }

    DynamicResourceListResult {
        descriptor: desc.clone(),
        columns,
        rows,
        warnings: Vec::new(),
        used_server_table: true,
    }
}

fn format_cell_value(v: &Value) -> String {
    match v {
        Value::Null => "-".to_string(),
        Value::String(s) => {
            if s.is_empty() {
                "-".to_string()
            } else {
                s.clone()
            }
        }
        Value::Number(n) => n.to_string(),
        Value::Bool(b) => b.to_string(),
        other => other.to_string(),
    }
}

pub fn build_rows_from_dynamic_objects(
    desc: &ApiResourceDescriptor,
    objects: &[DynamicObject],
    used_server_table: bool,
) -> DynamicResourceListResult {
    let columns = columns_for_descriptor(desc);
    let mut rows = Vec::with_capacity(objects.len());

    for obj in objects {
        let name = obj.metadata.name.clone().unwrap_or_default();
        let namespace = obj.metadata.namespace.clone().unwrap_or_default();
        let uid = obj
            .metadata
            .uid
            .clone()
            .unwrap_or_else(|| format!("{}/{}/{}", desc.id, namespace, name));
        let age = obj
            .metadata
            .creation_timestamp
            .as_ref()
            .map(|ts| format_age_from_rfc3339(&ts.0.to_string()))
            .unwrap_or_else(|| "-".to_string());
        let labels = obj
            .metadata
            .labels
            .clone()
            .unwrap_or_default()
            .into_iter()
            .collect();

        let (status, status_level, cells) = extract_specialized_cells(desc, obj, &namespace, &age);

        rows.push(DynamicResourceRow {
            uid,
            name,
            namespace,
            kind: desc.kind.clone(),
            group: desc.group.clone(),
            version: desc.version.clone(),
            plural: desc.plural.clone(),
            age,
            status,
            status_level,
            cells,
            labels,
        });
    }

    rows.sort_by(|a, b| {
        a.namespace
            .cmp(&b.namespace)
            .then_with(|| a.name.cmp(&b.name))
    });

    DynamicResourceListResult {
        descriptor: desc.clone(),
        columns,
        rows,
        warnings: Vec::new(),
        used_server_table,
    }
}

fn columns_for_descriptor(desc: &ApiResourceDescriptor) -> Vec<DynamicTableColumn> {
    match (desc.group.as_str(), desc.plural.as_str()) {
        ("", "nodes") => vec![
            DynamicTableColumn {
                key: "status".into(),
                label: "状态".into(),
            },
            DynamicTableColumn {
                key: "roles".into(),
                label: "角色".into(),
            },
            DynamicTableColumn {
                key: "version".into(),
                label: "Kubelet".into(),
            },
            DynamicTableColumn {
                key: "internalIp".into(),
                label: "内网 IP".into(),
            },
            DynamicTableColumn {
                key: "cpu".into(),
                label: "CPU".into(),
            },
            DynamicTableColumn {
                key: "memory".into(),
                label: "内存".into(),
            },
            DynamicTableColumn {
                key: "age".into(),
                label: "Age".into(),
            },
        ],
        ("autoscaling", "horizontalpodautoscalers") => vec![
            DynamicTableColumn {
                key: "_namespace".into(),
                label: "Namespace".into(),
            },
            DynamicTableColumn {
                key: "reference".into(),
                label: "目标工作负载".into(),
            },
            DynamicTableColumn {
                key: "replicas".into(),
                label: "当前 / 期望".into(),
            },
            DynamicTableColumn {
                key: "range".into(),
                label: "Min / Max".into(),
            },
            DynamicTableColumn {
                key: "status".into(),
                label: "状态".into(),
            },
            DynamicTableColumn {
                key: "age".into(),
                label: "Age".into(),
            },
        ],
        ("", "persistentvolumeclaims") => vec![
            DynamicTableColumn {
                key: "_namespace".into(),
                label: "Namespace".into(),
            },
            DynamicTableColumn {
                key: "status".into(),
                label: "状态".into(),
            },
            DynamicTableColumn {
                key: "capacity".into(),
                label: "容量".into(),
            },
            DynamicTableColumn {
                key: "accessModes".into(),
                label: "访问模式".into(),
            },
            DynamicTableColumn {
                key: "storageClass".into(),
                label: "StorageClass".into(),
            },
            DynamicTableColumn {
                key: "volume".into(),
                label: "绑定 PV".into(),
            },
            DynamicTableColumn {
                key: "age".into(),
                label: "Age".into(),
            },
        ],
        ("networking.k8s.io", "ingresses") => vec![
            DynamicTableColumn {
                key: "_namespace".into(),
                label: "Namespace".into(),
            },
            DynamicTableColumn {
                key: "class".into(),
                label: "Class".into(),
            },
            DynamicTableColumn {
                key: "hosts".into(),
                label: "Hosts".into(),
            },
            DynamicTableColumn {
                key: "backends".into(),
                label: "后端摘要".into(),
            },
            DynamicTableColumn {
                key: "tls".into(),
                label: "TLS".into(),
            },
            DynamicTableColumn {
                key: "age".into(),
                label: "Age".into(),
            },
        ],
        ("", "configmaps") => vec![
            DynamicTableColumn {
                key: "_namespace".into(),
                label: "Namespace".into(),
            },
            DynamicTableColumn {
                key: "keysCount".into(),
                label: "条目数".into(),
            },
            DynamicTableColumn {
                key: "keysPreview".into(),
                label: "Key 预览".into(),
            },
            DynamicTableColumn {
                key: "age".into(),
                label: "Age".into(),
            },
        ],
        ("", "secrets") => vec![
            DynamicTableColumn {
                key: "_namespace".into(),
                label: "Namespace".into(),
            },
            DynamicTableColumn {
                key: "type".into(),
                label: "类型".into(),
            },
            DynamicTableColumn {
                key: "keysCount".into(),
                label: "条目数".into(),
            },
            DynamicTableColumn {
                key: "age".into(),
                label: "Age".into(),
            },
        ],
        ("apps", "daemonsets") => vec![
            DynamicTableColumn {
                key: "_namespace".into(),
                label: "Namespace".into(),
            },
            DynamicTableColumn {
                key: "ready".into(),
                label: "Ready / Desired".into(),
            },
            DynamicTableColumn {
                key: "upToDate".into(),
                label: "Updated".into(),
            },
            DynamicTableColumn {
                key: "available".into(),
                label: "Available".into(),
            },
            DynamicTableColumn {
                key: "age".into(),
                label: "Age".into(),
            },
        ],
        ("batch", "cronjobs") => vec![
            DynamicTableColumn {
                key: "_namespace".into(),
                label: "Namespace".into(),
            },
            DynamicTableColumn {
                key: "schedule".into(),
                label: "Schedule".into(),
            },
            DynamicTableColumn {
                key: "suspend".into(),
                label: "Suspend".into(),
            },
            DynamicTableColumn {
                key: "active".into(),
                label: "Active".into(),
            },
            DynamicTableColumn {
                key: "lastSchedule".into(),
                label: "最近调度".into(),
            },
            DynamicTableColumn {
                key: "age".into(),
                label: "Age".into(),
            },
        ],
        _ => {
            let mut cols = vec![DynamicTableColumn {
                key: "name".into(),
                label: "Name".into(),
            }];
            if desc.namespaced {
                cols.push(DynamicTableColumn {
                    key: "_namespace".into(),
                    label: "Namespace".into(),
                });
            }
            cols.push(DynamicTableColumn {
                key: "status".into(),
                label: "状态".into(),
            });
            cols.push(DynamicTableColumn {
                key: "age".into(),
                label: "Age".into(),
            });
            cols
        }
    }
}

fn extract_specialized_cells(
    desc: &ApiResourceDescriptor,
    obj: &DynamicObject,
    namespace: &str,
    age: &str,
) -> (String, String, HashMap<String, String>) {
    let mut cells = HashMap::new();
    if desc.namespaced {
        cells.insert("_namespace".into(), namespace.to_string());
    }
    cells.insert("age".into(), age.to_string());
    cells.insert("name".into(), obj.metadata.name.clone().unwrap_or_default());

    let data = &obj.data;
    match (desc.group.as_str(), desc.plural.as_str()) {
        ("", "nodes") => {
            let ready = data
                .pointer("/status/conditions")
                .and_then(Value::as_array)
                .and_then(|arr| {
                    arr.iter()
                        .find(|c| c.get("type").and_then(Value::as_str) == Some("Ready"))
                })
                .and_then(|c| c.get("status").and_then(Value::as_str))
                == Some("True");
            let unschedulable = data
                .pointer("/spec/unschedulable")
                .and_then(Value::as_bool)
                .unwrap_or(false);
            let status = match (ready, unschedulable) {
                (true, true) => "Ready,SchedulingDisabled".to_string(),
                (true, false) => "Ready".to_string(),
                (false, _) => "NotReady".to_string(),
            };
            let level = if !ready {
                "danger"
            } else if unschedulable {
                "warn"
            } else {
                "ok"
            }
            .to_string();

            let mut roles: Vec<String> = obj
                .metadata
                .labels
                .as_ref()
                .map(|labels| {
                    labels
                        .keys()
                        .filter_map(|k| k.strip_prefix("node-role.kubernetes.io/"))
                        .filter(|r| !r.is_empty())
                        .map(ToString::to_string)
                        .collect()
                })
                .unwrap_or_default();
            roles.sort();
            let role_str = if roles.is_empty() {
                "<none>".to_string()
            } else {
                roles.join(",")
            };

            let version = data
                .pointer("/status/nodeInfo/kubeletVersion")
                .and_then(Value::as_str)
                .unwrap_or("-")
                .to_string();
            let internal_ip = data
                .pointer("/status/addresses")
                .and_then(Value::as_array)
                .and_then(|arr| {
                    arr.iter()
                        .find(|a| a.get("type").and_then(Value::as_str) == Some("InternalIP"))
                        .and_then(|a| a.get("address").and_then(Value::as_str))
                })
                .unwrap_or("-")
                .to_string();
            let cpu_cap = data
                .pointer("/status/allocatable/cpu")
                .and_then(Value::as_str)
                .unwrap_or("-");
            let mem_cap = data
                .pointer("/status/allocatable/memory")
                .and_then(Value::as_str)
                .unwrap_or("-");

            cells.insert("status".into(), status.clone());
            cells.insert("roles".into(), role_str);
            cells.insert("version".into(), version);
            cells.insert("internalIp".into(), internal_ip);
            cells.insert("cpu".into(), format!("可分配 {cpu_cap}"));
            cells.insert("memory".into(), format!("可分配 {mem_cap}"));
            (status, level, cells)
        }
        ("autoscaling", "horizontalpodautoscalers") => {
            let ref_kind = data
                .pointer("/spec/scaleTargetRef/kind")
                .and_then(Value::as_str)
                .unwrap_or("");
            let ref_name = data
                .pointer("/spec/scaleTargetRef/name")
                .and_then(Value::as_str)
                .unwrap_or("-");
            let current = data
                .pointer("/status/currentReplicas")
                .and_then(Value::as_i64)
                .unwrap_or(0);
            let desired = data
                .pointer("/status/desiredReplicas")
                .and_then(Value::as_i64)
                .unwrap_or(0);
            let min_rep = data
                .pointer("/spec/minReplicas")
                .and_then(Value::as_i64)
                .unwrap_or(1);
            let max_rep = data
                .pointer("/spec/maxReplicas")
                .and_then(Value::as_i64)
                .unwrap_or(0);

            let able_to_scale = data
                .pointer("/status/conditions")
                .and_then(Value::as_array)
                .and_then(|arr| {
                    arr.iter()
                        .find(|c| c.get("type").and_then(Value::as_str) == Some("ScalingActive"))
                });
            let status = able_to_scale
                .and_then(|c| c.get("reason").and_then(Value::as_str))
                .unwrap_or("Active")
                .to_string();
            let active_true = able_to_scale
                .and_then(|c| c.get("status").and_then(Value::as_str))
                .map(|s| s == "True")
                .unwrap_or(true);
            let level = if !active_true || (current == max_rep && max_rep > 0) {
                "warn"
            } else {
                "ok"
            }
            .to_string();

            cells.insert("reference".into(), format!("{ref_kind}/{ref_name}"));
            cells.insert("replicas".into(), format!("{current} / {desired}"));
            cells.insert("range".into(), format!("{min_rep} / {max_rep}"));
            cells.insert("status".into(), status.clone());
            (status, level, cells)
        }
        ("", "persistentvolumeclaims") => {
            let phase = data
                .pointer("/status/phase")
                .and_then(Value::as_str)
                .unwrap_or("Pending")
                .to_string();
            let capacity = data
                .pointer("/status/capacity/storage")
                .or_else(|| data.pointer("/spec/resources/requests/storage"))
                .and_then(Value::as_str)
                .unwrap_or("-")
                .to_string();
            let modes = data
                .pointer("/spec/accessModes")
                .and_then(Value::as_array)
                .map(|arr| {
                    arr.iter()
                        .filter_map(Value::as_str)
                        .collect::<Vec<_>>()
                        .join(",")
                })
                .filter(|s| !s.is_empty())
                .unwrap_or_else(|| "-".into());
            let sc = data
                .pointer("/spec/storageClassName")
                .and_then(Value::as_str)
                .unwrap_or("-")
                .to_string();
            let volume = data
                .pointer("/spec/volumeName")
                .and_then(Value::as_str)
                .unwrap_or("-")
                .to_string();
            let level = match phase.as_str() {
                "Bound" => "ok",
                "Pending" => "warn",
                _ => "danger",
            }
            .to_string();

            cells.insert("status".into(), phase.clone());
            cells.insert("capacity".into(), capacity);
            cells.insert("accessModes".into(), modes);
            cells.insert("storageClass".into(), sc);
            cells.insert("volume".into(), volume);
            (phase, level, cells)
        }
        ("networking.k8s.io", "ingresses") => {
            let class = data
                .pointer("/spec/ingressClassName")
                .and_then(Value::as_str)
                .unwrap_or("-")
                .to_string();
            let rules = data.pointer("/spec/rules").and_then(Value::as_array);
            let hosts = rules
                .map(|arr| {
                    arr.iter()
                        .filter_map(|r| r.get("host").and_then(Value::as_str))
                        .collect::<Vec<_>>()
                        .join(", ")
                })
                .filter(|s| !s.is_empty())
                .unwrap_or_else(|| "*".into());
            let mut backends = Vec::new();
            if let Some(arr) = rules {
                for r in arr {
                    if let Some(paths) = r.pointer("/http/paths").and_then(Value::as_array) {
                        for p in paths {
                            if let Some(svc) =
                                p.pointer("/backend/service/name").and_then(Value::as_str)
                            {
                                backends.push(svc.to_string());
                            }
                        }
                    }
                }
            }
            backends.sort();
            backends.dedup();
            let tls_count = data
                .pointer("/spec/tls")
                .and_then(Value::as_array)
                .map(|a| a.len())
                .unwrap_or(0);
            let tls_str = if tls_count > 0 {
                format!("{tls_count} TLS")
            } else {
                "-".into()
            };

            cells.insert("class".into(), class);
            cells.insert("hosts".into(), hosts);
            cells.insert(
                "backends".into(),
                if backends.is_empty() {
                    "-".into()
                } else {
                    backends.join(", ")
                },
            );
            cells.insert("tls".into(), tls_str);
            ("Active".into(), "ok".into(), cells)
        }
        ("", "configmaps") => {
            let mut keys: Vec<String> = data
                .get("data")
                .and_then(Value::as_object)
                .map(|m| m.keys().cloned().collect())
                .unwrap_or_default();
            if let Some(bin) = data.get("binaryData").and_then(Value::as_object) {
                keys.extend(bin.keys().cloned());
            }
            keys.sort();
            let preview = if keys.is_empty() {
                "-".into()
            } else if keys.len() <= 3 {
                keys.join(", ")
            } else {
                format!("{} +{}", keys[..3].join(", "), keys.len() - 3)
            };
            cells.insert("keysCount".into(), keys.len().to_string());
            cells.insert("keysPreview".into(), preview);
            (format!("{} keys", keys.len()), "neutral".into(), cells)
        }
        ("", "secrets") => {
            let secret_type = data
                .get("type")
                .and_then(Value::as_str)
                .unwrap_or("Opaque")
                .to_string();
            let keys_count = data
                .get("data")
                .and_then(Value::as_object)
                .map(|m| m.len())
                .unwrap_or(0);
            cells.insert("type".into(), secret_type.clone());
            cells.insert("keysCount".into(), keys_count.to_string());
            (secret_type, "neutral".into(), cells)
        }
        ("apps", "daemonsets") => {
            let desired = data
                .pointer("/status/desiredNumberScheduled")
                .and_then(Value::as_i64)
                .unwrap_or(0);
            let ready = data
                .pointer("/status/numberReady")
                .and_then(Value::as_i64)
                .unwrap_or(0);
            let updated = data
                .pointer("/status/updatedNumberScheduled")
                .and_then(Value::as_i64)
                .unwrap_or(0);
            let available = data
                .pointer("/status/numberAvailable")
                .and_then(Value::as_i64)
                .unwrap_or(0);
            let status = format!("{ready}/{desired}");
            let level = if ready >= desired && desired > 0 {
                "ok"
            } else if desired == 0 {
                "neutral"
            } else {
                "warn"
            }
            .to_string();
            cells.insert("ready".into(), status.clone());
            cells.insert("upToDate".into(), updated.to_string());
            cells.insert("available".into(), available.to_string());
            (status, level, cells)
        }
        ("batch", "cronjobs") => {
            let schedule = data
                .pointer("/spec/schedule")
                .and_then(Value::as_str)
                .unwrap_or("-")
                .to_string();
            let suspend = data
                .pointer("/spec/suspend")
                .and_then(Value::as_bool)
                .unwrap_or(false);
            let active = data
                .pointer("/status/active")
                .and_then(Value::as_array)
                .map(|a| a.len())
                .unwrap_or(0);
            let last = data
                .pointer("/status/lastScheduleTime")
                .and_then(Value::as_str)
                .map(format_age_from_rfc3339)
                .unwrap_or_else(|| "-".into());
            let status = if suspend {
                "Suspended".into()
            } else if active > 0 {
                format!("Active ({active})")
            } else {
                "Scheduled".into()
            };
            let level = if suspend { "warn" } else { "ok" }.to_string();
            cells.insert("schedule".into(), schedule);
            cells.insert("suspend".into(), suspend.to_string());
            cells.insert("active".into(), active.to_string());
            cells.insert("lastSchedule".into(), last);
            (status, level, cells)
        }
        _ => {
            let status = data
                .pointer("/status/phase")
                .or_else(|| data.pointer("/status/state"))
                .and_then(Value::as_str)
                .map(ToString::to_string)
                .or_else(|| {
                    data.pointer("/status/conditions")
                        .and_then(Value::as_array)
                        .and_then(|arr| arr.last())
                        .and_then(|c| c.get("type").and_then(Value::as_str))
                        .map(ToString::to_string)
                })
                .unwrap_or_else(|| "-".to_string());
            let level = infer_status_level(&status);
            cells.insert("status".into(), status.clone());
            (status, level, cells)
        }
    }
}

pub fn infer_status_level(status: &str) -> String {
    let lower = status.to_ascii_lowercase();
    if lower.contains("error")
        || lower.contains("fail")
        || lower.contains("crash")
        || lower.contains("notready")
        || lower.contains("lost")
        || lower.contains("degraded")
    {
        "danger".to_string()
    } else if lower.contains("pending")
        || lower.contains("warn")
        || lower.contains("suspend")
        || lower.contains("progress")
        || lower.contains("unknown")
    {
        "warn".to_string()
    } else if lower.contains("ready")
        || lower.contains("bound")
        || lower.contains("active")
        || lower.contains("running")
        || lower.contains("healthy")
        || lower.contains("synced")
        || lower.contains("true")
    {
        "ok".to_string()
    } else {
        "neutral".to_string()
    }
}

pub fn format_age_from_rfc3339(ts: &str) -> String {
    let Ok(parsed) = DateTime::parse_from_rfc3339(ts.trim()) else {
        return "-".to_string();
    };
    let secs = (Utc::now() - parsed.with_timezone(&Utc))
        .num_seconds()
        .max(0);
    if secs < 60 {
        format!("{secs}s")
    } else if secs < 3600 {
        format!("{}m", secs / 60)
    } else if secs < 86400 {
        format!("{}h", secs / 3600)
    } else {
        format!("{}d", secs / 86400)
    }
}

pub async fn get_dynamic_resource_yaml(
    client: &Client,
    desc: &ApiResourceDescriptor,
    namespace: Option<&str>,
    name: &str,
    reveal_secrets: bool,
    hide_managed_fields: bool,
) -> Result<ResourceYamlResult, KubectlError> {
    let safe_name = validate_resource_name(name)?;
    let api = dynamic_api(client, desc, namespace);
    let obj = request_with_timeout(api.get(&safe_name))
        .await
        .map_err(|e| map_kube_error(&e, &desc.plural, "get"))?;

    let mut yaml = serde_yaml_ng::to_string(&obj).map_err(|e| KubectlError::CommandFailed {
        exit_code: None,
        detail: format!("序列化 YAML 失败：{e}"),
    })?;

    if hide_managed_fields {
        yaml = strip_managed_fields_yaml(&yaml);
    }

    let is_secret = desc.group.is_empty() && desc.plural == "secrets";
    let (final_yaml, redacted, secret_keys, decoded_secrets) = if is_secret {
        let keys = decode_secret_yaml_data(&yaml);
        let secret_keys: Vec<String> = keys.keys().cloned().collect();
        if reveal_secrets {
            (yaml, false, secret_keys, keys)
        } else {
            let (masked, masked_keys) = redact_secret_yaml(&yaml);
            (masked, true, masked_keys, HashMap::new())
        }
    } else {
        (yaml, false, Vec::new(), HashMap::new())
    };

    Ok(ResourceYamlResult {
        kind: desc.kind.clone(),
        name: safe_name,
        namespace: obj.metadata.namespace.unwrap_or_default(),
        yaml: final_yaml,
        redacted,
        secret_keys,
        decoded_secrets,
    })
}

pub fn validate_resource_segment(segment: &str, label: &str) -> Result<String, KubectlError> {
    let trimmed = segment.trim();
    if trimmed.is_empty()
        || trimmed.starts_with('-')
        || !trimmed
            .chars()
            .all(|c| c.is_ascii_alphanumeric() || matches!(c, '.' | '_' | '-'))
    {
        return Err(KubectlError::CommandFailed {
            exit_code: None,
            detail: format!("无效的 {label}：{segment}"),
        });
    }
    Ok(trimmed.to_string())
}

pub async fn describe_dynamic_resource_with_client(
    client: &Client,
    cached_resources: Option<&[ApiResourceDescriptor]>,
    namespace: Option<&str>,
    plural: &str,
    group: &str,
    name: &str,
) -> Result<ResourceDescribeResult, KubectlError> {
    let safe_plural = validate_resource_segment(plural, "资源复数名称")?;
    let safe_name = validate_resource_name(name)?;
    let trimmed_group = group.trim();
    let safe_group = if trimmed_group.is_empty() {
        String::new()
    } else {
        validate_resource_segment(trimmed_group, "API 组名")?
    };
    let resource_type = if safe_group.is_empty() {
        safe_plural.clone()
    } else {
        format!("{safe_plural}.{safe_group}")
    };

    let cached_hit = cached_resources.and_then(|list| {
        list.iter()
            .find(|r| r.plural == safe_plural && r.group == safe_group)
            .cloned()
    });
    let desc = match cached_hit {
        Some(d) => d,
        None => discover_api_resources(client)
            .await?
            .resources
            .into_iter()
            .find(|r| r.plural == safe_plural && r.group == safe_group)
            .ok_or_else(|| KubectlError::NotFound {
                resource: resource_type.clone(),
                detail: format!("未在集群中发现资源类型：{resource_type}"),
            })?,
    };

    let ns_trimmed = namespace.map(str::trim).filter(|s| !s.is_empty());
    let api = dynamic_api(client, &desc, ns_trimmed);
    let hint = format!("{resource_type}/{safe_name}");
    let obj = request_with_timeout(api.get(&safe_name))
        .await
        .map_err(|e| map_kube_error(&e, &hint, "get"))?;

    let obj_val = serde_json::to_value(&obj).map_err(|e| KubectlError::CommandFailed {
        exit_code: None,
        detail: format!("序列化资源对象失败：{e}"),
    })?;
    let events = match ns_trimmed {
        Some(ns) => {
            fetch_namespace_events_for_describe(client, ns, obj.metadata.uid.as_deref(), &safe_name)
                .await
        }
        None => Vec::new(),
    };
    let output = format_native_describe(&obj_val, &events);

    Ok(ResourceDescribeResult {
        kind: desc.kind,
        name: safe_name,
        namespace: ns_trimmed.unwrap_or_default().to_string(),
        output,
    })
}

pub async fn describe_dynamic_resource(
    options: &KubectlOptions,
    context: &str,
    namespace: Option<&str>,
    plural: &str,
    group: &str,
    name: &str,
) -> Result<ResourceDescribeResult, KubectlError> {
    let client = build_kube_client_from_options(options, context).await?;
    describe_dynamic_resource_with_client(&client, None, namespace, plural, group, name).await
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::k8s::discovery::ResourceCategory;

    #[test]
    fn parses_server_table_for_crd_instances() {
        let desc = ApiResourceDescriptor {
            id: "argoproj.io/v1alpha1/applications".into(),
            group: "argoproj.io".into(),
            version: "v1alpha1".into(),
            kind: "Application".into(),
            plural: "applications".into(),
            namespaced: true,
            verbs: vec!["get".into(), "list".into()],
            short_names: vec![],
            category: ResourceCategory::Custom,
            is_crd: true,
            is_featured: false,
        };
        let raw: RawTable = serde_json::from_value(serde_json::json!({
            "columnDefinitions": [
                { "name": "Name", "priority": 0 },
                { "name": "Sync Status", "priority": 0 },
                { "name": "Health Status", "priority": 0 },
                { "name": "Detail", "priority": 1 }
            ],
            "rows": [
                {
                    "cells": ["orders-prod", "Synced", "Healthy", "extra"],
                    "object": {
                        "metadata": {
                            "uid": "u-1",
                            "name": "orders-prod",
                            "namespace": "argocd",
                            "labels": { "env": "prod" }
                        }
                    }
                }
            ]
        }))
        .unwrap();

        let res = parse_server_table(&desc, raw);
        assert!(res.used_server_table);
        assert_eq!(res.columns.len(), 4); // Namespace + 3 priority=0 columns
        assert_eq!(res.rows.len(), 1);
        assert_eq!(res.rows[0].name, "orders-prod");
        assert_eq!(res.rows[0].namespace, "argocd");
        assert_eq!(res.rows[0].status, "Synced");
        assert_eq!(res.rows[0].status_level, "ok");
    }

    #[test]
    fn rejects_unsafe_describe_resource_segments() {
        assert!(validate_resource_segment("-rf", "资源").is_err());
        assert!(validate_resource_segment("pods;whoami", "资源").is_err());
        assert_eq!(
            validate_resource_segment("applications", "资源").unwrap(),
            "applications"
        );
    }
}
