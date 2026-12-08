use std::collections::BTreeMap;
use std::sync::Arc;
use std::sync::atomic::{AtomicBool, Ordering};
use std::time::Duration;

use futures::StreamExt;
use k8s_openapi::api::apps::v1::{Deployment, ReplicaSet, StatefulSet};
use k8s_openapi::api::batch::v1::Job;
use k8s_openapi::api::core::v1::Pod;
use kube::ResourceExt;
use kube::api::{Api, DynamicObject};
use kube::runtime::watcher;
use serde::{Deserialize, Serialize};
use tokio::sync::{Mutex, Notify};
use tokio::task::JoinHandle;

use crate::k8s::client::is_http_status;
use crate::k8s::discovery::ApiResourceDescriptor;
use crate::k8s::dynamic::{
    DynamicResourceListResult, build_rows_from_dynamic_objects, dynamic_api,
};
use crate::k8s::models::{
    K8sDeployment, K8sJob, K8sPod, K8sReplicaSet, K8sStatefulSet, NamespaceResourcesSnapshot,
    ResourceLoadState,
};
use crate::k8s::ownership::resolve_ownership;
use crate::k8s::session::ClusterSession;
use crate::kubectl::error::KubectlError;

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum WatchState {
    Connecting,
    Synced,
    Reconnecting,
    Degraded,
    Error,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ResourceWatchEvent {
    pub state: WatchState,
    pub message: Option<String>,
    pub snapshot: Option<NamespaceResourcesSnapshot>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DynamicWatchEvent {
    pub resource_id: String,
    pub state: WatchState,
    pub message: Option<String>,
    pub result: Option<DynamicResourceListResult>,
}

/// 幂等按 `uid` 维护的内存 Watch 存储，支持 Init -> InitApply -> InitDone 原子切换，
/// 确保 `410 Gone` 重列与断线重连后无重复或幽灵条目。
#[derive(Debug, Clone)]
pub struct WatchStore<T> {
    items: BTreeMap<String, T>,
    staging: Option<BTreeMap<String, T>>,
    pub initialized: bool,
    pub forbidden: Option<String>,
    pub error: Option<KubectlError>,
}

impl<T> Default for WatchStore<T> {
    fn default() -> Self {
        Self {
            items: BTreeMap::new(),
            staging: None,
            initialized: false,
            forbidden: None,
            error: None,
        }
    }
}

impl<T: Clone> WatchStore<T> {
    pub fn begin_init(&mut self) {
        self.staging = Some(BTreeMap::new());
        self.forbidden = None;
        self.error = None;
    }

    pub fn init_apply(&mut self, uid: String, item: T) {
        if let Some(staging) = &mut self.staging {
            staging.insert(uid, item);
        } else {
            self.items.insert(uid, item);
        }
    }

    pub fn finish_init(&mut self) {
        if let Some(staging) = self.staging.take() {
            self.items = staging;
        }
        self.initialized = true;
        self.forbidden = None;
        self.error = None;
    }

    pub fn apply(&mut self, uid: String, item: T) {
        self.items.insert(uid, item);
        self.initialized = true;
        self.error = None;
    }

    pub fn delete(&mut self, uid: &str) {
        self.items.remove(uid);
    }

    pub fn values(&self) -> Vec<T> {
        self.items.values().cloned().collect()
    }

    pub fn len(&self) -> usize {
        self.items.len()
    }

    pub fn is_empty(&self) -> bool {
        self.items.is_empty()
    }

    pub fn is_settled(&self) -> bool {
        self.initialized || self.forbidden.is_some() || self.error.is_some()
    }
}

#[derive(Default)]
struct NamespaceWatchStores {
    pods: WatchStore<K8sPod>,
    deployments: WatchStore<K8sDeployment>,
    statefulsets: WatchStore<K8sStatefulSet>,
    jobs: WatchStore<K8sJob>,
    replicasets: WatchStore<K8sReplicaSet>,
    reconnecting: bool,
    last_message: Option<String>,
}

struct ActiveWatchHandles {
    source_id: u64,
    tasks: Vec<JoinHandle<()>>,
}

impl ActiveWatchHandles {
    fn abort_all(self) {
        for h in self.tasks {
            h.abort();
        }
    }
}

pub struct ResourceWatchManager {
    ns_watch: Mutex<Option<ActiveWatchHandles>>,
    dyn_watch: Mutex<Option<ActiveWatchHandles>>,
}

impl Default for ResourceWatchManager {
    fn default() -> Self {
        Self::new()
    }
}

impl ResourceWatchManager {
    pub fn new() -> Self {
        Self {
            ns_watch: Mutex::new(None),
            dyn_watch: Mutex::new(None),
        }
    }

    pub async fn start_namespace_watch<F>(
        &self,
        session: Arc<ClusterSession>,
        namespace: String,
        emit: F,
    ) where
        F: Fn(ResourceWatchEvent) + Send + Sync + 'static,
    {
        self.stop_namespace_watch().await;

        let emit = Arc::new(emit);
        emit(ResourceWatchEvent {
            state: WatchState::Connecting,
            message: None,
            snapshot: None,
        });

        let stores = Arc::new(Mutex::new(NamespaceWatchStores::default()));
        let dirty = Arc::new(Notify::new());
        let probe_notify = Arc::new(Notify::new());
        let client = session.client.clone();
        let context = session.context.clone();
        let ns = namespace.clone();

        let mut tasks = vec![
            // 1. Pods watcher
            spawn_typed_watcher::<Pod, K8sPod, _>(
                Api::namespaced(client.clone(), &ns),
                Arc::clone(&stores),
                Arc::clone(&dirty),
                Arc::clone(&probe_notify),
                |s| &mut s.pods,
            ),
            // 2. Deployments watcher
            spawn_typed_watcher::<Deployment, K8sDeployment, _>(
                Api::namespaced(client.clone(), &ns),
                Arc::clone(&stores),
                Arc::clone(&dirty),
                Arc::clone(&probe_notify),
                |s| &mut s.deployments,
            ),
            // 3. StatefulSets watcher
            spawn_typed_watcher::<StatefulSet, K8sStatefulSet, _>(
                Api::namespaced(client.clone(), &ns),
                Arc::clone(&stores),
                Arc::clone(&dirty),
                Arc::clone(&probe_notify),
                |s| &mut s.statefulsets,
            ),
            // 4. Jobs watcher
            spawn_typed_watcher::<Job, K8sJob, _>(
                Api::namespaced(client.clone(), &ns),
                Arc::clone(&stores),
                Arc::clone(&dirty),
                Arc::clone(&probe_notify),
                |s| &mut s.jobs,
            ),
            // 5. ReplicaSets watcher
            spawn_typed_watcher::<ReplicaSet, K8sReplicaSet, _>(
                Api::namespaced(client.clone(), &ns),
                Arc::clone(&stores),
                Arc::clone(&dirty),
                Arc::clone(&probe_notify),
                |s| &mut s.replicasets,
            ),
        ];

        // 6. 重连恢复探针：防止静默续传后因命名空间无新事件而卡在“重连中”
        let probe_client = client.clone();
        let probe_stores = Arc::clone(&stores);
        let probe_dirty = Arc::clone(&dirty);
        let probe_wakeup = Arc::clone(&probe_notify);
        tasks.push(tokio::spawn(async move {
            loop {
                probe_wakeup.notified().await;
                loop {
                    tokio::time::sleep(Duration::from_secs(3)).await;
                    if !probe_stores.lock().await.reconnecting {
                        break;
                    }
                    if probe_client.apiserver_version().await.is_ok() {
                        let mut guard = probe_stores.lock().await;
                        if guard.reconnecting {
                            guard.reconnecting = false;
                            guard.last_message = None;
                            probe_dirty.notify_one();
                        }
                        break;
                    }
                }
            }
        }));

        // 6. 防抖聚合发射任务（150ms）
        let emitter_stores = Arc::clone(&stores);
        let emitter_dirty = Arc::clone(&dirty);
        let emitter_session = Arc::clone(&session);
        let emitter_emit = Arc::clone(&emit);
        let emitter_ns = namespace.clone();
        tasks.push(tokio::spawn(async move {
            loop {
                emitter_dirty.notified().await;
                tokio::time::sleep(Duration::from_millis(150)).await;
                // 吸收防抖窗口内的连续通知
                while futures::FutureExt::now_or_never(emitter_dirty.notified()).is_some() {}

                let (state, message, snapshot) = {
                    let guard = emitter_stores.lock().await;
                    let pods_state = to_load_state(&guard.pods);
                    let deploys_state = to_load_state(&guard.deployments);
                    let sts_state = to_load_state(&guard.statefulsets);
                    let jobs_state = to_load_state(&guard.jobs);
                    let rs_state = to_load_state(&guard.replicasets);

                    let all_ready = guard.pods.is_settled()
                        && guard.deployments.is_settled()
                        && guard.statefulsets.is_settled()
                        && guard.jobs.is_settled()
                        && guard.replicasets.is_settled();

                    let snap = if all_ready {
                        Some(resolve_ownership(
                            &context,
                            &emitter_ns,
                            deploys_state,
                            sts_state,
                            jobs_state,
                            rs_state,
                            pods_state,
                        ))
                    } else {
                        None
                    };

                    let has_forbidden = guard.pods.forbidden.is_some()
                        || guard.deployments.forbidden.is_some()
                        || guard.statefulsets.forbidden.is_some()
                        || guard.jobs.forbidden.is_some()
                        || guard.replicasets.forbidden.is_some();

                    let watch_state = if guard.reconnecting {
                        WatchState::Reconnecting
                    } else if has_forbidden {
                        WatchState::Degraded
                    } else if snap.is_some() {
                        WatchState::Synced
                    } else {
                        WatchState::Connecting
                    };

                    (watch_state, guard.last_message.clone(), snap)
                };

                if let Some(ref snap) = snapshot {
                    let mut idx = emitter_session.search_index.write().await;
                    idx.replace_namespace_snapshot(
                        emitter_session.source_id,
                        &emitter_session.cluster_name,
                        snap,
                    );
                }

                emitter_emit(ResourceWatchEvent {
                    state,
                    message,
                    snapshot,
                });
            }
        }));

        *self.ns_watch.lock().await = Some(ActiveWatchHandles {
            source_id: session.source_id,
            tasks,
        });
    }

    pub async fn start_dynamic_watch<F>(
        &self,
        session: Arc<ClusterSession>,
        descriptor: ApiResourceDescriptor,
        namespace: Option<String>,
        emit: F,
    ) where
        F: Fn(DynamicWatchEvent) + Send + Sync + 'static,
    {
        self.stop_dynamic_watch().await;

        let resource_id = descriptor.id.clone();
        let emit = Arc::new(emit);
        emit(DynamicWatchEvent {
            resource_id: resource_id.clone(),
            state: WatchState::Connecting,
            message: None,
            result: None,
        });

        let api = dynamic_api(&session.client, &descriptor, namespace.as_deref());
        let store = Arc::new(Mutex::new(WatchStore::<DynamicObject>::default()));
        let dirty = Arc::new(Notify::new());
        let reconnecting = Arc::new(AtomicBool::new(false));
        let probe_notify = Arc::new(Notify::new());

        let mut tasks = Vec::new();

        let watch_store = Arc::clone(&store);
        let watch_dirty = Arc::clone(&dirty);
        let watch_emit = Arc::clone(&emit);
        let watch_res_id = resource_id.clone();
        let watch_reconnecting = Arc::clone(&reconnecting);
        let watch_probe = Arc::clone(&probe_notify);
        tasks.push(tokio::spawn(async move {
            let mut stream = watcher(api, watcher::Config::default().timeout(180)).boxed();
            while let Some(ev) = stream.next().await {
                match ev {
                    Ok(watcher::Event::Init) => {
                        watch_store.lock().await.begin_init();
                    }
                    Ok(watcher::Event::InitApply(obj)) => {
                        let uid = obj.uid().unwrap_or_else(|| obj.name_any());
                        watch_store.lock().await.init_apply(uid, obj);
                    }
                    Ok(watcher::Event::InitDone) => {
                        watch_reconnecting.store(false, Ordering::Relaxed);
                        watch_store.lock().await.finish_init();
                        watch_dirty.notify_one();
                    }
                    Ok(watcher::Event::Apply(obj)) => {
                        watch_reconnecting.store(false, Ordering::Relaxed);
                        let uid = obj.uid().unwrap_or_else(|| obj.name_any());
                        watch_store.lock().await.apply(uid, obj);
                        watch_dirty.notify_one();
                    }
                    Ok(watcher::Event::Delete(obj)) => {
                        let uid = obj.uid().unwrap_or_else(|| obj.name_any());
                        watch_store.lock().await.delete(&uid);
                        watch_dirty.notify_one();
                    }
                    Err(err) => {
                        let forbidden = matches!(
                            &err,
                            watcher::Error::WatchStartFailed(kerr)
                                | watcher::Error::WatchFailed(kerr)
                                | watcher::Error::InitialListFailed(kerr)
                                if is_http_status(kerr, 403)
                        );
                        if forbidden {
                            watch_reconnecting.store(false, Ordering::Relaxed);
                            watch_emit(DynamicWatchEvent {
                                resource_id: watch_res_id.clone(),
                                state: WatchState::Error,
                                message: Some(
                                    "缺少该资源的 Watch/List 权限（403 Forbidden）".into(),
                                ),
                                result: None,
                            });
                            break;
                        }
                        watch_reconnecting.store(true, Ordering::Relaxed);
                        watch_probe.notify_one();
                        watch_emit(DynamicWatchEvent {
                            resource_id: watch_res_id.clone(),
                            state: WatchState::Reconnecting,
                            message: Some(format!("连接中断，正在重连：{err}")),
                            result: None,
                        });
                    }
                }
            }
        }));

        let probe_client = session.client.clone();
        let probe_reconnecting = Arc::clone(&reconnecting);
        let probe_emit = Arc::clone(&emit);
        let probe_res_id = resource_id.clone();
        tasks.push(tokio::spawn(async move {
            loop {
                probe_notify.notified().await;
                loop {
                    tokio::time::sleep(Duration::from_secs(3)).await;
                    if !probe_reconnecting.load(Ordering::Relaxed) {
                        break;
                    }
                    if probe_client.apiserver_version().await.is_ok() {
                        if probe_reconnecting.swap(false, Ordering::Relaxed) {
                            probe_emit(DynamicWatchEvent {
                                resource_id: probe_res_id.clone(),
                                state: WatchState::Synced,
                                message: None,
                                result: None,
                            });
                        }
                        break;
                    }
                }
            }
        }));

        let emit_store = Arc::clone(&store);
        let emit_dirty = Arc::clone(&dirty);
        let emit_session = Arc::clone(&session);
        let emit_fn = Arc::clone(&emit);
        let emit_desc = descriptor.clone();
        tasks.push(tokio::spawn(async move {
            loop {
                emit_dirty.notified().await;
                tokio::time::sleep(Duration::from_millis(150)).await;
                while futures::FutureExt::now_or_never(emit_dirty.notified()).is_some() {}

                let objs = emit_store.lock().await.values();
                let res = build_rows_from_dynamic_objects(&emit_desc, &objs, false);
                {
                    let mut idx = emit_session.search_index.write().await;
                    idx.replace_dynamic_rows(
                        emit_session.source_id,
                        &emit_session.cluster_name,
                        &emit_session.context,
                        &emit_desc,
                        namespace.as_deref(),
                        &res.rows,
                    );
                }
                emit_fn(DynamicWatchEvent {
                    resource_id: emit_desc.id.clone(),
                    state: WatchState::Synced,
                    message: None,
                    result: Some(res),
                });
            }
        }));

        *self.dyn_watch.lock().await = Some(ActiveWatchHandles {
            source_id: session.source_id,
            tasks,
        });
    }

    pub async fn stop_namespace_watch(&self) {
        if let Some(handles) = self.ns_watch.lock().await.take() {
            handles.abort_all();
        }
    }

    pub async fn stop_dynamic_watch(&self) {
        if let Some(handles) = self.dyn_watch.lock().await.take() {
            handles.abort_all();
        }
    }

    pub async fn stop_source(&self, source_id: u64) {
        {
            let mut ns = self.ns_watch.lock().await;
            if ns.as_ref().is_some_and(|h| h.source_id == source_id)
                && let Some(h) = ns.take()
            {
                h.abort_all();
            }
        }
        {
            let mut dyn_w = self.dyn_watch.lock().await;
            if dyn_w.as_ref().is_some_and(|h| h.source_id == source_id)
                && let Some(h) = dyn_w.take()
            {
                h.abort_all();
            }
        }
    }

    pub async fn stop_all(&self) {
        self.stop_namespace_watch().await;
        self.stop_dynamic_watch().await;
    }
}

fn to_load_state<T: Clone>(store: &WatchStore<T>) -> ResourceLoadState<Vec<T>> {
    if let Some(msg) = &store.forbidden {
        ResourceLoadState::Forbidden(msg.clone())
    } else if let Some(err) = &store.error {
        ResourceLoadState::Error(err.clone())
    } else {
        ResourceLoadState::Loaded(store.values())
    }
}

fn spawn_typed_watcher<K, M, S>(
    api: Api<K>,
    stores: Arc<Mutex<NamespaceWatchStores>>,
    dirty: Arc<Notify>,
    probe_notify: Arc<Notify>,
    selector: S,
) -> JoinHandle<()>
where
    K: kube::Resource<DynamicType = ()>
        + Clone
        + std::fmt::Debug
        + serde::Serialize
        + for<'de> serde::Deserialize<'de>
        + Send
        + Sync
        + 'static,
    M: Clone + for<'de> serde::Deserialize<'de> + Send + Sync + 'static,
    S: Fn(&mut NamespaceWatchStores) -> &mut WatchStore<M> + Send + Sync + 'static,
{
    tokio::spawn(async move {
        let mut stream = watcher(api, watcher::Config::default().timeout(180)).boxed();
        while let Some(ev) = stream.next().await {
            match ev {
                Ok(watcher::Event::Init) => {
                    let mut guard = stores.lock().await;
                    selector(&mut guard).begin_init();
                }
                Ok(watcher::Event::InitApply(obj)) => {
                    let uid = obj.uid().unwrap_or_else(|| obj.name_any());
                    if let Some(converted) = convert_k8s_obj::<K, M>(&obj) {
                        let mut guard = stores.lock().await;
                        selector(&mut guard).init_apply(uid, converted);
                    }
                }
                Ok(watcher::Event::InitDone) => {
                    let mut guard = stores.lock().await;
                    selector(&mut guard).finish_init();
                    guard.reconnecting = false;
                    guard.last_message = None;
                    dirty.notify_one();
                }
                Ok(watcher::Event::Apply(obj)) => {
                    let uid = obj.uid().unwrap_or_else(|| obj.name_any());
                    if let Some(converted) = convert_k8s_obj::<K, M>(&obj) {
                        let mut guard = stores.lock().await;
                        selector(&mut guard).apply(uid, converted);
                        guard.reconnecting = false;
                        guard.last_message = None;
                        dirty.notify_one();
                    }
                }
                Ok(watcher::Event::Delete(obj)) => {
                    let uid = obj.uid().unwrap_or_else(|| obj.name_any());
                    let mut guard = stores.lock().await;
                    selector(&mut guard).delete(&uid);
                    dirty.notify_one();
                }
                Err(err) => {
                    let is_403 = matches!(
                        &err,
                        watcher::Error::WatchStartFailed(kerr)
                            | watcher::Error::WatchFailed(kerr)
                            | watcher::Error::InitialListFailed(kerr)
                            if is_http_status(kerr, 403)
                    );
                    let mut guard = stores.lock().await;
                    if is_403 {
                        selector(&mut guard).forbidden =
                            Some("缺少该资源类型的 List/Watch 权限（403）".into());
                        dirty.notify_one();
                        break;
                    }
                    guard.reconnecting = true;
                    guard.last_message = Some(format!("实时连接中断，正在自动重连：{err}"));
                    probe_notify.notify_one();
                    dirty.notify_one();
                }
            }
        }
    })
}

fn convert_k8s_obj<K: serde::Serialize, M: for<'de> serde::Deserialize<'de>>(obj: &K) -> Option<M> {
    let val = serde_json::to_value(obj).ok()?;
    serde_json::from_value(val).ok()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn watch_store_handles_relist_without_duplicates_or_ghosts() {
        let mut store = WatchStore::<String>::default();
        store.begin_init();
        store.init_apply("uid-1".into(), "pod-a".into());
        store.init_apply("uid-2".into(), "pod-b".into());
        store.finish_init();
        assert_eq!(store.len(), 2);

        // Apply + Delete
        store.apply("uid-3".into(), "pod-c".into());
        store.delete("uid-1");
        assert_eq!(store.len(), 2);

        // 模拟 410 Gone 后重新 Init：uid-2 已不存在，只保留 uid-3 与新增 uid-4
        store.begin_init();
        store.init_apply("uid-3".into(), "pod-c-updated".into());
        store.init_apply("uid-4".into(), "pod-d".into());
        store.finish_init();

        let vals = store.values();
        assert_eq!(vals, vec!["pod-c-updated".to_string(), "pod-d".to_string()]);
    }
}
