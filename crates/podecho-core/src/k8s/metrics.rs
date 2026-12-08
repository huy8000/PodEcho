use std::collections::HashMap;

use chrono::Utc;
use kube::Client;
use serde::{Deserialize, Serialize};

use crate::k8s::client::{is_http_status, map_kube_error, request_with_timeout};

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum MetricsAvailability {
    Available,
    NotInstalled,
    Forbidden,
    Error,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ContainerMetricItem {
    pub name: String,
    pub cpu_millicores: u64,
    pub memory_bytes: u64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PodMetricItem {
    pub pod_name: String,
    pub namespace: String,
    pub cpu_millicores: u64,
    pub memory_bytes: u64,
    pub containers: Vec<ContainerMetricItem>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct NodeMetricItem {
    pub node_name: String,
    pub cpu_millicores: u64,
    pub memory_bytes: u64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct MetricsResult<T> {
    pub availability: MetricsAvailability,
    pub message: Option<String>,
    pub items: Vec<T>,
    pub fetched_at: String,
}

#[derive(Debug, Default, Deserialize)]
struct RawMetricsList<T> {
    #[serde(default)]
    items: Vec<T>,
}

#[derive(Debug, Default, Deserialize)]
struct RawMetricsMeta {
    name: String,
    #[serde(default)]
    namespace: Option<String>,
}

#[derive(Debug, Default, Deserialize)]
struct RawUsage {
    #[serde(default)]
    cpu: String,
    #[serde(default)]
    memory: String,
}

#[derive(Debug, Default, Deserialize)]
struct RawContainerMetrics {
    name: String,
    usage: RawUsage,
}

#[derive(Debug, Default, Deserialize)]
struct RawPodMetrics {
    metadata: RawMetricsMeta,
    #[serde(default)]
    containers: Vec<RawContainerMetrics>,
}

#[derive(Debug, Default, Deserialize)]
struct RawNodeMetrics {
    metadata: RawMetricsMeta,
    usage: RawUsage,
}

/// 将 Kubernetes CPU 数量字符串解析为毫核（millicores）。
/// 支持：`250000000n`（纳核）、`500000u`（微核）、`250m`（毫核）、`1` / `1.5`（核）。
pub fn parse_cpu_millicores(raw: &str) -> Option<u64> {
    let s = raw.trim();
    if s.is_empty() {
        return None;
    }
    if let Some(num) = s.strip_suffix('n') {
        let val: f64 = num.trim().parse().ok()?;
        if val < 0.0 {
            return None;
        }
        return Some((val / 1_000_000.0).round() as u64);
    }
    if let Some(num) = s.strip_suffix('u') {
        let val: f64 = num.trim().parse().ok()?;
        if val < 0.0 {
            return None;
        }
        return Some((val / 1_000.0).round() as u64);
    }
    if let Some(num) = s.strip_suffix('m') {
        let val: f64 = num.trim().parse().ok()?;
        if val < 0.0 {
            return None;
        }
        return Some(val.round() as u64);
    }
    let cores: f64 = s.parse().ok()?;
    if cores < 0.0 {
        return None;
    }
    Some((cores * 1000.0).round() as u64)
}

/// 将 Kubernetes 内存数量字符串解析为字节数。
/// 支持：`Ki`/`Mi`/`Gi`/`Ti`（1024 进制）、`k`/`K`/`M`/`G`/`T`（1000 进制）及纯数字字节。
pub fn parse_memory_bytes(raw: &str) -> Option<u64> {
    let s = raw.trim();
    if s.is_empty() {
        return None;
    }
    let suffixes: &[(&str, f64)] = &[
        ("Ki", 1024.0),
        ("Mi", 1024.0 * 1024.0),
        ("Gi", 1024.0 * 1024.0 * 1024.0),
        ("Ti", 1024.0 * 1024.0 * 1024.0 * 1024.0),
        ("Pi", 1024.0 * 1024.0 * 1024.0 * 1024.0 * 1024.0),
        ("k", 1000.0),
        ("K", 1000.0),
        ("M", 1_000_000.0),
        ("G", 1_000_000_000.0),
        ("T", 1_000_000_000_000.0),
    ];
    for (suffix, mult) in suffixes {
        if let Some(num) = s.strip_suffix(suffix) {
            let val: f64 = num.trim().parse().ok()?;
            if val < 0.0 {
                return None;
            }
            return Some((val * mult).round() as u64);
        }
    }
    let bytes: f64 = s.parse().ok()?;
    if bytes < 0.0 {
        return None;
    }
    Some(bytes.round() as u64)
}

pub fn classify_metrics_error<T>(err: &kube::Error, resource: &str) -> MetricsResult<T> {
    let fetched_at = Utc::now().to_rfc3339();
    if is_http_status(err, 404) {
        return MetricsResult {
            availability: MetricsAvailability::NotInstalled,
            message: Some("集群未安装 Metrics Server（metrics.k8s.io/v1beta1 不可用）".to_string()),
            items: Vec::new(),
            fetched_at,
        };
    }
    if is_http_status(err, 403) {
        return MetricsResult {
            availability: MetricsAvailability::Forbidden,
            message: Some(format!(
                "当前凭据缺少 {resource} 读取权限（403 Forbidden），已保留基础资源、日志与事件查看"
            )),
            items: Vec::new(),
            fetched_at,
        };
    }
    let mapped = map_kube_error(err, resource, "list");
    MetricsResult {
        availability: MetricsAvailability::Error,
        message: Some(mapped.to_string()),
        items: Vec::new(),
        fetched_at,
    }
}

pub async fn fetch_pod_metrics(
    client: &Client,
    namespace: Option<&str>,
) -> MetricsResult<PodMetricItem> {
    let url = match namespace.map(str::trim).filter(|s| !s.is_empty()) {
        Some(ns) => format!("/apis/metrics.k8s.io/v1beta1/namespaces/{ns}/pods"),
        None => "/apis/metrics.k8s.io/v1beta1/pods".to_string(),
    };
    let req = match http::Request::get(&url).body(Vec::new()) {
        Ok(r) => r,
        Err(e) => {
            return MetricsResult {
                availability: MetricsAvailability::Error,
                message: Some(format!("构建 Metrics 请求失败：{e}")),
                items: Vec::new(),
                fetched_at: Utc::now().to_rfc3339(),
            };
        }
    };

    match request_with_timeout(client.request::<RawMetricsList<RawPodMetrics>>(req)).await {
        Ok(raw) => {
            let items = raw
                .items
                .into_iter()
                .map(|p| {
                    let mut total_cpu = 0u64;
                    let mut total_mem = 0u64;
                    let containers = p
                        .containers
                        .into_iter()
                        .map(|c| {
                            let cpu = parse_cpu_millicores(&c.usage.cpu).unwrap_or(0);
                            let mem = parse_memory_bytes(&c.usage.memory).unwrap_or(0);
                            total_cpu = total_cpu.saturating_add(cpu);
                            total_mem = total_mem.saturating_add(mem);
                            ContainerMetricItem {
                                name: c.name,
                                cpu_millicores: cpu,
                                memory_bytes: mem,
                            }
                        })
                        .collect();
                    PodMetricItem {
                        pod_name: p.metadata.name,
                        namespace: p.metadata.namespace.unwrap_or_default(),
                        cpu_millicores: total_cpu,
                        memory_bytes: total_mem,
                        containers,
                    }
                })
                .collect();
            MetricsResult {
                availability: MetricsAvailability::Available,
                message: None,
                items,
                fetched_at: Utc::now().to_rfc3339(),
            }
        }
        Err(err) => classify_metrics_error(&err, "pods.metrics.k8s.io"),
    }
}

pub async fn fetch_node_metrics(client: &Client) -> MetricsResult<NodeMetricItem> {
    let req = match http::Request::get("/apis/metrics.k8s.io/v1beta1/nodes").body(Vec::new()) {
        Ok(r) => r,
        Err(e) => {
            return MetricsResult {
                availability: MetricsAvailability::Error,
                message: Some(format!("构建 Node Metrics 请求失败：{e}")),
                items: Vec::new(),
                fetched_at: Utc::now().to_rfc3339(),
            };
        }
    };

    match request_with_timeout(client.request::<RawMetricsList<RawNodeMetrics>>(req)).await {
        Ok(raw) => {
            let items = raw
                .items
                .into_iter()
                .map(|n| NodeMetricItem {
                    node_name: n.metadata.name,
                    cpu_millicores: parse_cpu_millicores(&n.usage.cpu).unwrap_or(0),
                    memory_bytes: parse_memory_bytes(&n.usage.memory).unwrap_or(0),
                })
                .collect();
            MetricsResult {
                availability: MetricsAvailability::Available,
                message: None,
                items,
                fetched_at: Utc::now().to_rfc3339(),
            }
        }
        Err(err) => classify_metrics_error(&err, "nodes.metrics.k8s.io"),
    }
}

pub fn format_cpu_millicores(m: u64) -> String {
    if m >= 1000 {
        format!("{:.2}c", m as f64 / 1000.0)
    } else {
        format!("{m}m")
    }
}

pub fn format_memory_bytes(bytes: u64) -> String {
    const KIB: f64 = 1024.0;
    const MIB: f64 = 1024.0 * 1024.0;
    const GIB: f64 = 1024.0 * 1024.0 * 1024.0;
    let b = bytes as f64;
    if b >= GIB {
        format!("{:.1} GiB", b / GIB)
    } else if b >= MIB {
        format!("{:.0} MiB", b / MIB)
    } else if b >= KIB {
        format!("{:.0} KiB", b / KIB)
    } else {
        format!("{bytes} B")
    }
}

pub fn index_node_metrics(
    result: &MetricsResult<NodeMetricItem>,
) -> HashMap<String, &NodeMetricItem> {
    result
        .items
        .iter()
        .map(|item| (item.node_name.clone(), item))
        .collect()
}

#[cfg(test)]
mod tests {
    use super::*;
    use kube::core::Status;

    #[test]
    fn parses_cpu_and_memory_units_accurately() {
        assert_eq!(parse_cpu_millicores("250000000n"), Some(250));
        assert_eq!(parse_cpu_millicores("500000u"), Some(500));
        assert_eq!(parse_cpu_millicores("125m"), Some(125));
        assert_eq!(parse_cpu_millicores("2"), Some(2000));
        assert_eq!(parse_cpu_millicores("1.5"), Some(1500));
        assert_eq!(parse_cpu_millicores(""), None);

        assert_eq!(parse_memory_bytes("128Ki"), Some(128 * 1024));
        assert_eq!(parse_memory_bytes("256Mi"), Some(256 * 1024 * 1024));
        assert_eq!(parse_memory_bytes("2Gi"), Some(2 * 1024 * 1024 * 1024));
        assert_eq!(parse_memory_bytes("1000"), Some(1000));
        assert_eq!(parse_memory_bytes(""), None);
    }

    #[test]
    fn classifies_404_and_403_metrics_errors_distinctly() {
        let not_found = kube::Error::Api(Box::new(
            Status::failure(
                "NotFound",
                "the server could not find the requested resource",
            )
            .with_code(404),
        ));
        let res_404: MetricsResult<PodMetricItem> =
            classify_metrics_error(&not_found, "pods.metrics.k8s.io");
        assert_eq!(res_404.availability, MetricsAvailability::NotInstalled);
        assert!(res_404.message.unwrap().contains("Metrics Server"));

        let forbidden = kube::Error::Api(Box::new(
            Status::failure("Forbidden", "pods.metrics.k8s.io is forbidden").with_code(403),
        ));
        let res_403: MetricsResult<PodMetricItem> =
            classify_metrics_error(&forbidden, "pods.metrics.k8s.io");
        assert_eq!(res_403.availability, MetricsAvailability::Forbidden);
        assert!(res_403.message.unwrap().contains("403"));
    }
}
