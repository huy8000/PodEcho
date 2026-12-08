use std::io::Read;
use std::path::{Path, PathBuf};
use std::sync::Arc;
use std::time::Duration;

use podecho_core::env::KubectlOptions;
use podecho_core::k8s::client::{build_kube_client_from_options, flatten_and_minify_kubeconfig};
use podecho_core::k8s::diagnostics::{DiagnosticBundleRequest, build_diagnostic_bundle_zip};
use podecho_core::k8s::models::{PortForwardRequest, PortForwardStatus, PortForwardTargetKind};
use podecho_core::k8s::port_forward::{PortForwardManager, resolve_port_forward_target};
use podecho_core::k8s::rollout::RolloutTracker;
use podecho_core::k8s::session::ClusterSessionPool;
use podecho_core::kubectl::error::KubectlError;
use podecho_core::logging::coordinator::LogStreamManager;
use podecho_core::provider::{ClusterProvider, KubectlProvider};
use tokio::io::{AsyncReadExt, AsyncWriteExt};
use tokio::net::{TcpListener, TcpStream};
use tokio::sync::mpsc;
use tokio::time::timeout;

const EMPTY_PODS: &str = r#"{"apiVersion":"v1","kind":"PodList","metadata":{},"items":[]}"#;
const RUNNING_POD: &str = r#"{"apiVersion":"v1","kind":"Pod","metadata":{"name":"app","namespace":"default"},"spec":{"containers":[{"name":"app"}]},"status":{"phase":"Running"}}"#;

async fn mock_api(
    respond: impl Fn(&str) -> Option<(&'static str, &'static str)> + Send + Sync + 'static,
) -> (u16, mpsc::UnboundedReceiver<String>) {
    let listener = TcpListener::bind(("127.0.0.1", 0)).await.unwrap();
    let port = listener.local_addr().unwrap().port();
    let (requests, received) = mpsc::unbounded_channel();
    let respond = Arc::new(respond);
    tokio::spawn(async move {
        while let Ok((mut socket, _)) = listener.accept().await {
            let requests = requests.clone();
            let respond = Arc::clone(&respond);
            tokio::spawn(async move {
                let mut request = Vec::new();
                let mut buffer = [0; 4096];
                while !request.windows(4).any(|bytes| bytes == b"\r\n\r\n") {
                    let count = socket.read(&mut buffer).await.unwrap();
                    if count == 0 {
                        return;
                    }
                    request.extend_from_slice(&buffer[..count]);
                }
                let request = String::from_utf8(request).unwrap();
                let _ = requests.send(request.clone());
                let line = request.lines().next().unwrap();
                let Some((status, body)) = respond(line) else {
                    let _ = socket.read(&mut buffer).await;
                    return;
                };
                let response = format!(
                    "HTTP/1.1 {status}\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{body}",
                    body.len()
                );
                let _ = socket.write_all(response.as_bytes()).await;
            });
        }
    });
    (port, received)
}

fn kubeconfig(dir: &Path, contexts: &[(&str, u16)], user: &str) -> PathBuf {
    let clusters: Vec<_> = contexts
        .iter()
        .map(|(name, port)| {
            serde_json::json!({
                "name": name,
                "cluster": { "server": format!("http://127.0.0.1:{port}") }
            })
        })
        .collect();
    let named_contexts: Vec<_> = contexts
        .iter()
        .map(|(name, _)| {
            serde_json::json!({
                "name": name,
                "context": { "cluster": name, "user": "fixture" }
            })
        })
        .collect();
    let config = serde_json::json!({
        "apiVersion": "v1",
        "kind": "Config",
        "current-context": contexts[0].0,
        "clusters": clusters,
        "contexts": named_contexts,
        "users": [{ "name": "fixture", "user": serde_json::from_str::<serde_json::Value>(user).unwrap() }]
    });
    let path = dir.join("config");
    std::fs::write(&path, config.to_string()).unwrap();
    path
}

fn options(path: &Path) -> KubectlOptions {
    KubectlOptions {
        binary_path: None,
        kubeconfig_path: Some(path.to_owned()),
    }
}

fn pod_forward() -> PortForwardRequest {
    PortForwardRequest {
        context: "a".into(),
        namespace: "default".into(),
        target_kind: PortForwardTargetKind::Pod,
        target_name: "app".into(),
        local_port: 0,
        remote_port: 8080,
        auto_reconnect: false,
    }
}

#[tokio::test]
async fn diagnostics_use_the_requested_context_and_mask_secret_annotations() {
    let (old_port, mut old_requests) = mock_api(|_| Some(("200 OK", "{}"))).await;
    let (port, mut requests) = mock_api(|line| {
        let body = if line.contains("/secrets/app") {
            r#"{"apiVersion":"v1","kind":"Secret","metadata":{"name":"app","namespace":"default","uid":"secret-uid","annotations":{"kubectl.kubernetes.io/last-applied-configuration":"{\"data\":{\"opaque\":\"Zml4dHVyZS12YWx1ZQ==\"}}","example.com/note":"keep-me"}},"data":{"opaque":"Zml4dHVyZS12YWx1ZQ=="}}"#
        } else if line.contains("/events") {
            r#"{"apiVersion":"v1","kind":"EventList","metadata":{},"items":[]}"#
        } else if line.contains("metrics.k8s.io") {
            r#"{"items":[]}"#
        } else if line.contains("/log") {
            "fixture log"
        } else {
            RUNNING_POD
        };
        Some(("200 OK", body))
    }).await;
    let dir = tempfile::tempdir().unwrap();
    let path = kubeconfig(dir.path(), &[("a", old_port), ("b", port)], "{}");
    let pool = ClusterSessionPool::new();
    let cached = pool.get_or_connect(1, "profile", &path, "a").await.unwrap();
    let output = dir.path().join("diagnostic.zip");

    build_diagnostic_bundle_zip(
        &output,
        &options(&path),
        Some(&cached),
        &DiagnosticBundleRequest {
            context: "b".into(),
            namespace: "default".into(),
            target_kind: "Secret".into(),
            target_name: "app".into(),
            pod_names: vec!["app".into()],
            include_previous_logs: false,
            log_tail_lines: 50,
            include_describe: true,
            include_events: true,
            include_metrics: true,
        },
    )
    .await
    .unwrap();

    assert!(old_requests.try_recv().is_err());
    let mut paths = Vec::new();
    while let Ok(request) = requests.try_recv() {
        paths.push(request.lines().next().unwrap().to_owned());
    }
    for path in ["/secrets/app", "/pods/app/log", "/events", "metrics.k8s.io"] {
        assert!(
            paths.iter().any(|line| line.contains(path)),
            "missing request for {path}"
        );
    }

    let mut zip = zip::ZipArchive::new(std::fs::File::open(output).unwrap()).unwrap();
    for path in ["yaml/secret-app.yaml", "describe/secret-app.txt"] {
        let mut content = String::new();
        zip.by_name(path)
            .unwrap()
            .read_to_string(&mut content)
            .unwrap();
        assert!(!content.contains("Zml4dHVyZS12YWx1ZQ=="));
        assert!(content.contains("keep-me"));
    }
}

#[tokio::test]
async fn namespace_listing_times_out_after_the_server_accepts_the_connection() {
    let (port, mut requests) = mock_api(|_| None).await;
    let dir = tempfile::tempdir().unwrap();
    let path = kubeconfig(dir.path(), &[("a", port)], "{}");
    let provider = KubectlProvider::new(options(&path));
    let listing = tokio::spawn(async move { provider.list_namespaces("a", None, &[]).await });
    let request = timeout(Duration::from_secs(2), requests.recv())
        .await
        .unwrap()
        .unwrap();
    assert!(request.starts_with("GET /api/v1/namespaces"));
    tokio::time::pause();
    tokio::time::advance(Duration::from_secs(12)).await;
    tokio::time::resume();
    let result = timeout(Duration::from_secs(2), listing)
        .await
        .unwrap()
        .unwrap();
    assert!(matches!(
        result,
        Err(KubectlError::NetworkUnreachable { .. })
    ));
}

#[tokio::test]
async fn stopping_a_forward_cancels_a_stalled_pod_lookup() {
    let (port, mut requests) = mock_api(|_| None).await;
    let dir = tempfile::tempdir().unwrap();
    let path = kubeconfig(dir.path(), &[("a", port)], "{}");
    let manager = PortForwardManager::new();
    let forward = manager
        .start_forward(Some(1), options(&path), pod_forward(), |_| {})
        .await;

    let request = timeout(Duration::from_secs(2), requests.recv())
        .await
        .unwrap()
        .unwrap();
    assert!(request.contains("/pods/app"));
    timeout(
        Duration::from_secs(2),
        manager.stop_forward(Some(1), forward.id),
    )
    .await
    .unwrap();
    assert!(manager.list_forwards(Some(1)).await.is_empty());
}

#[tokio::test]
async fn forwarding_reports_a_forbidden_websocket_handshake() {
    let (port, _requests) = mock_api(|line| {
        if line.contains("/portforward") {
            Some(("403 Forbidden", r#"{"apiVersion":"v1","kind":"Status","status":"Failure","code":403,"reason":"Forbidden","message":"fixture denied port forward"}"#))
        } else {
            Some(("200 OK", RUNNING_POD))
        }
    }).await;
    let dir = tempfile::tempdir().unwrap();
    let path = kubeconfig(dir.path(), &[("a", port)], "{}");
    let manager = PortForwardManager::new();
    let (send, mut events) = mpsc::unbounded_channel();
    manager
        .start_forward(Some(1), options(&path), pod_forward(), move |entry| {
            let _ = send.send(entry);
        })
        .await;
    let (local, error) = timeout(Duration::from_secs(3), async {
        assert_eq!(
            events.recv().await.unwrap().status,
            PortForwardStatus::Starting
        );
        let active = events.recv().await.unwrap();
        assert_eq!(active.status, PortForwardStatus::Active);
        let local = TcpStream::connect(("127.0.0.1", active.bound_local_port.unwrap()))
            .await
            .unwrap();
        (local, events.recv().await.unwrap())
    })
    .await
    .unwrap();

    assert_eq!(error.status, PortForwardStatus::Error);
    assert!(error.bound_local_port.is_none());
    assert!(error.message.unwrap().contains("403"));
    drop(local);
    manager.stop_all().await;
}

#[tokio::test]
async fn deployment_forward_uses_expression_selectors() {
    let (port, mut requests) = mock_api(|line| {
        let body = if line.contains("/deployments/app") {
            r#"{"apiVersion":"apps/v1","kind":"Deployment","metadata":{"name":"app","namespace":"default"},"spec":{"selector":{"matchExpressions":[{"key":"app","operator":"In","values":["fixture"]}]},"template":{"spec":{"containers":[{"name":"app"}]}}}}"#
        } else {
            r#"{"apiVersion":"v1","kind":"PodList","metadata":{},"items":[{"metadata":{"name":"matching-pod","labels":{"app":"fixture"}},"status":{"phase":"Running"}}]}"#
        };
        Some(("200 OK", body))
    }).await;
    let dir = tempfile::tempdir().unwrap();
    let path = kubeconfig(dir.path(), &[("a", port)], "{}");
    let client = build_kube_client_from_options(&options(&path), "a")
        .await
        .unwrap();
    let resolved = resolve_port_forward_target(
        &client,
        "default",
        PortForwardTargetKind::Deployment,
        "app",
        8080,
    )
    .await
    .unwrap();
    assert_eq!(resolved, ("matching-pod".into(), 8080));
    assert!(requests.try_recv().unwrap().contains("/deployments/app"));
    assert!(
        requests
            .try_recv()
            .unwrap()
            .contains("labelSelector=app+in+%28fixture%29")
    );
}

#[tokio::test]
async fn paused_deployment_is_not_patched() {
    let (port, mut requests) = mock_api(|line| {
        let body = if line.contains("/deployments/app") {
            r#"{"apiVersion":"apps/v1","kind":"Deployment","metadata":{"name":"app","uid":"deployment-uid","resourceVersion":"17","generation":2},"spec":{"paused":true,"replicas":1}}"#
        } else {
            EMPTY_PODS
        };
        Some(("200 OK", body))
    }).await;
    let dir = tempfile::tempdir().unwrap();
    let path = kubeconfig(dir.path(), &[("a", port)], "{}");
    let tracker = RolloutTracker::new();

    let err = tracker
        .trigger_and_track(
            options(&path),
            "a".into(),
            "default".into(),
            "app".into(),
            None,
            Arc::new(LogStreamManager::new()),
            |_| {},
        )
        .await
        .unwrap_err();
    assert!(err.to_string().contains("已暂停"));
    assert!(requests.try_recv().unwrap().starts_with("GET "));
    assert!(requests.try_recv().unwrap().starts_with("GET "));
    assert!(requests.try_recv().is_err());
}

#[tokio::test]
async fn imported_token_file_stays_live_and_takes_precedence_over_inline_token() {
    let (port, mut requests) = mock_api(|_| Some(("200 OK", EMPTY_PODS))).await;
    let dir = tempfile::tempdir().unwrap();
    let token_path = dir.path().join("bearer");
    std::fs::write(&token_path, "first-fixture-token\n").unwrap();
    let path = kubeconfig(
        dir.path(),
        &[("a", port)],
        r#"{"tokenFile":"bearer","token":"inline-fallback"}"#,
    );
    let yaml = flatten_and_minify_kubeconfig(Some(&path), "a").unwrap();
    assert!(!yaml.contains("first-fixture-token"));

    let managed = dir.path().join("managed");
    std::fs::create_dir(&managed).unwrap();
    let managed_path = managed.join("config");
    std::fs::write(&managed_path, yaml).unwrap();
    let client = build_kube_client_from_options(&options(&managed_path), "a")
        .await
        .unwrap();
    let pods = kube::Api::<k8s_openapi::api::core::v1::Pod>::namespaced(client, "default");
    pods.list(&kube::api::ListParams::default()).await.unwrap();
    assert!(
        requests
            .try_recv()
            .unwrap()
            .contains("authorization: Bearer first-fixture-token\r\n")
    );

    std::fs::write(&token_path, "rotated-fixture-token\r\n").unwrap();
    tokio::time::pause();
    tokio::time::advance(Duration::from_secs(60)).await;
    tokio::time::resume();
    pods.list(&kube::api::ListParams::default()).await.unwrap();
    assert!(
        requests
            .try_recv()
            .unwrap()
            .contains("authorization: Bearer rotated-fixture-token\r\n")
    );
}

#[tokio::test]
async fn rollout_skips_unverified_pods_after_replicaset_403() {
    use std::sync::atomic::{AtomicBool, Ordering};
    let patched = AtomicBool::new(false);
    let (port, _) = mock_api(move |line| {
        if line.starts_with("PATCH ") {
            patched.store(true, Ordering::SeqCst);
            return Some(("200 OK", r#"{"apiVersion":"apps/v1","kind":"Deployment","metadata":{"name":"app","uid":"app-uid","generation":2,"resourceVersion":"2"},"spec":{"replicas":1},"status":{"replicas":1,"observedGeneration":1}}"#));
        }
        if line.contains("/deployments/") {
            return Some(("200 OK", r#"{"apiVersion":"apps/v1","kind":"Deployment","metadata":{"name":"app","uid":"app-uid","generation":2,"resourceVersion":"2","annotations":{"deployment.kubernetes.io/revision":"2"}},"spec":{"replicas":1},"status":{"replicas":1,"updatedReplicas":1,"availableReplicas":1,"observedGeneration":2}}"#));
        }
        if line.contains("/replicasets") {
            return Some(("403 Forbidden", r#"{"apiVersion":"v1","kind":"Status","status":"Failure","code":403,"reason":"Forbidden","message":"fixture has no access to list ReplicaSets"}"#));
        }
        if patched.load(Ordering::SeqCst) {
            return Some(("200 OK", r#"{"apiVersion":"v1","kind":"PodList","metadata":{},"items":[{"apiVersion":"v1","kind":"Pod","metadata":{"name":"other-pod","uid":"other-pod-uid","ownerReferences":[{"apiVersion":"apps/v1","kind":"ReplicaSet","name":"other-rs","uid":"other-rs-uid"}]},"spec":{"containers":[{"name":"app"}]}}]}"#));
        }
        Some(("200 OK", EMPTY_PODS))
    }).await;
    let dir = tempfile::tempdir().unwrap();
    let path = kubeconfig(dir.path(), &[("a", port)], "{}");
    let tracker = RolloutTracker::new();
    let (send, mut events) = mpsc::unbounded_channel();
    tracker
        .trigger_and_track(
            options(&path),
            "a".into(),
            "default".into(),
            "app".into(),
            None,
            Arc::new(LogStreamManager::new()),
            move |event| {
                let _ = send.send(event);
            },
        )
        .await
        .unwrap();
    let names = timeout(Duration::from_secs(4), async {
        loop {
            let ev = events.recv().await.unwrap();
            if ev.finished {
                break ev.new_pod_names;
            }
        }
    })
    .await
    .unwrap();
    assert!(names.is_empty());
    tracker.stop().await;
}

#[tokio::test]
async fn resuming_logs_skips_replayed_lines_but_preserves_new_lines_at_the_same_timestamp() {
    use podecho_core::k8s::models::{
        LogEntryKind, LogSourceTarget, LogStreamEvent, LogStreamRequest, StreamStatus,
    };
    let (port, mut requests) = mock_api(|line| {
        let body = if line.contains("sinceTime=") {
            concat!(
                "2026-12-08T12:00:00Z boundary-line\n",
                "2026-12-08T12:00:00Z boundary-line\n",
                "2026-12-08T12:00:00Z boundary-line\n",
                "2026-12-08T12:00:01Z new-line\n"
            )
        } else {
            "2026-12-08T12:00:00Z boundary-line\n2026-12-08T12:00:00Z boundary-line\n"
        };
        Some(("200 OK", body))
    })
    .await;
    let dir = tempfile::tempdir().unwrap();
    let path = kubeconfig(dir.path(), &[("a", port)], "{}");
    let manager = LogStreamManager::new();
    let (send, mut events) = mpsc::unbounded_channel();
    let mut request = LogStreamRequest {
        source_id: Some(1),
        context: "a".into(),
        namespace: "default".into(),
        targets: vec![LogSourceTarget {
            pod_name: "app".into(),
            container_name: "app".into(),
        }],
        tail_lines: 500,
        previous: false,
        since_seconds: None,
        since_time: None,
        resume_buffer_id: None,
        after_log_id: None,
    };
    let first_events = send.clone();
    let session = manager
        .start_log_session(options(&path), request.clone(), move |e| {
            let _ = first_events.send(e);
        })
        .await;
    let read_stream = |mut events: mpsc::UnboundedReceiver<LogStreamEvent>| async move {
        let mut found = Vec::new();
        loop {
            match events.recv().await.unwrap() {
                LogStreamEvent::Batch { entries, .. } => found.extend(
                    entries
                        .into_iter()
                        .filter(|e| e.kind == LogEntryKind::Stdout),
                ),
                LogStreamEvent::StatusChanged {
                    status: StreamStatus::Disconnected,
                    ..
                } => return (found, events),
                _ => {}
            }
        }
    };
    let (first, receiver) = timeout(Duration::from_secs(2), read_stream(events))
        .await
        .unwrap();
    events = receiver;
    request.resume_buffer_id = Some(session);
    request.after_log_id = Some(first.last().unwrap().id);
    manager
        .start_log_session(options(&path), request, move |e| {
            let _ = send.send(e);
        })
        .await;
    let (second, _) = timeout(Duration::from_secs(2), read_stream(events))
        .await
        .unwrap();
    assert_eq!(
        second
            .iter()
            .map(|entry| entry.message.as_str())
            .collect::<Vec<_>>(),
        ["boundary-line", "new-line"]
    );
    let _first_request = requests.try_recv().unwrap();
    let resumed = requests.try_recv().unwrap();
    assert!(resumed.contains("sinceTime="));
    assert!(!resumed.contains("tailLines="));
}

#[tokio::test]
async fn diagnostic_zip_redacts_multiline_workload_env_and_its_last_applied_copy() {
    let (port, _) = mock_api(|line| {
        let body = if line.contains("/events") {
            r#"{"apiVersion":"v1","kind":"EventList","metadata":{},"items":[]}"#
        } else {
            r#"{"apiVersion":"batch/v1","kind":"Job","metadata":{"namespace":"default","name":"app","annotations":{"kubectl.kubernetes.io/last-applied-configuration":"stored-history-secret"}},"spec":{"template":{"spec":{"containers":[{"name":"worker","env":[{"name":"DB_PASSWORD","value":"test-value-first\ntest-value-second"},{"name":"PUBLIC_SETTING","value":"preserved-setting"}]}]}}}}"#
        };
        Some(("200 OK", body))
    }).await;
    let dir = tempfile::tempdir().unwrap();
    let path = kubeconfig(dir.path(), &[("a", port)], "{}");
    let output = dir.path().join("bundle.zip");
    let result = build_diagnostic_bundle_zip(
        &output,
        &options(&path),
        None,
        &DiagnosticBundleRequest {
            context: "a".into(),
            namespace: "default".into(),
            target_kind: "Job".into(),
            target_name: "app".into(),
            pod_names: vec![],
            include_previous_logs: false,
            log_tail_lines: 50,
            include_describe: true,
            include_events: false,
            include_metrics: false,
        },
    )
    .await
    .unwrap();
    assert!(result.redacted_count > 0);
    let mut zip = zip::ZipArchive::new(std::fs::File::open(output).unwrap()).unwrap();
    for path in ["yaml/job-app.yaml", "describe/job-app.txt"] {
        let mut content = String::new();
        zip.by_name(path)
            .unwrap()
            .read_to_string(&mut content)
            .unwrap();
        assert!(!content.contains("test-value-first"));
        assert!(!content.contains("test-value-second"));
        assert!(!content.contains("stored-history-secret"));
        assert!(content.contains("preserved-setting"));
    }
}

#[tokio::test]
async fn pod_delete_binds_the_confirmed_uid_and_reports_a_conflict() {
    use podecho_core::k8s::rollout::delete_pod_for_restart;
    let api = TcpListener::bind(("127.0.0.1", 0)).await.unwrap();
    let port = api.local_addr().unwrap().port();
    let served = tokio::spawn(async move {
        let (mut sock, _) = api.accept().await.unwrap();
        let mut data = Vec::new();
        let mut buf = [0; 2048];
        loop {
            let n = sock.read(&mut buf).await.unwrap();
            assert!(n > 0);
            data.extend_from_slice(&buf[..n]);
            if let Some((headers, body)) = String::from_utf8_lossy(&data).split_once("\r\n\r\n") {
                let len = headers
                    .lines()
                    .find_map(|s| s.strip_prefix("content-length: "))
                    .unwrap()
                    .parse::<usize>()
                    .unwrap();
                if body.len() >= len {
                    assert!(headers.starts_with("DELETE /api/v1/namespaces/default/pods/app-0"));
                    let options: serde_json::Value = serde_json::from_str(body).unwrap();
                    assert_eq!(
                        options
                            .pointer("/preconditions/uid")
                            .and_then(serde_json::Value::as_str),
                        Some("original-uid")
                    );
                    let response = r#"{"apiVersion":"v1","kind":"Status","status":"Failure","code":409,"reason":"Conflict","message":"Pod UID changed"}"#;
                    sock.write_all(format!("HTTP/1.1 409 Conflict\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{response}",response.len()).as_bytes()).await.unwrap();
                    break;
                }
            }
        }
    });
    let dir = tempfile::tempdir().unwrap();
    let path = kubeconfig(dir.path(), &[("a", port)], "{}");
    let result =
        delete_pod_for_restart(&options(&path), "a", "default", "app-0", "original-uid").await;
    assert!(matches!(
        result,
        Err(KubectlError::CommandFailed {
            exit_code: Some(409),
            ..
        })
    ));
    served.await.unwrap();
}
