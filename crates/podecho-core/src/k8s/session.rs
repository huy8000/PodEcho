use std::collections::HashMap;
use std::path::{Path, PathBuf};
use std::sync::Arc;
use std::time::Instant;

use kube::Client;
use tokio::sync::{Mutex, RwLock};

use crate::k8s::client::build_kube_client;
use crate::k8s::discovery::DiscoverySnapshot;
use crate::k8s::search::ClusterSearchIndex;
use crate::kubectl::error::KubectlError;

const MAX_CLUSTER_SESSIONS: usize = 6;

pub struct ClusterSession {
    pub source_id: u64,
    pub cluster_name: String,
    pub kubeconfig_path: PathBuf,
    pub context: String,
    pub client: Client,
    pub discovery: RwLock<Option<DiscoverySnapshot>>,
    pub search_index: RwLock<ClusterSearchIndex>,
    last_used: Mutex<Instant>,
}

impl ClusterSession {
    pub async fn touch(&self) {
        *self.last_used.lock().await = Instant::now();
    }

    pub async fn last_used_at(&self) -> Instant {
        *self.last_used.lock().await
    }
}

/// 多集群会话池：按 `source_id` 缓存已主动连接集群的 `kube::Client`、Discovery 与检索索引。
/// 绝不静默连接未打开过的集群。
pub struct ClusterSessionPool {
    sessions: Mutex<HashMap<u64, Arc<ClusterSession>>>,
}

impl Default for ClusterSessionPool {
    fn default() -> Self {
        Self::new()
    }
}

impl ClusterSessionPool {
    pub fn new() -> Self {
        Self {
            sessions: Mutex::new(HashMap::new()),
        }
    }

    pub async fn get_or_connect(
        &self,
        source_id: u64,
        cluster_name: &str,
        kubeconfig_path: &Path,
        context: &str,
    ) -> Result<Arc<ClusterSession>, KubectlError> {
        {
            let guard = self.sessions.lock().await;
            if let Some(existing) = guard.get(&source_id)
                && existing.kubeconfig_path == kubeconfig_path
                && existing.context == context
            {
                existing.touch().await;
                return Ok(Arc::clone(existing));
            }
        }

        let client = build_kube_client(kubeconfig_path, context).await?;
        let session = Arc::new(ClusterSession {
            source_id,
            cluster_name: cluster_name.to_string(),
            kubeconfig_path: kubeconfig_path.to_path_buf(),
            context: context.to_string(),
            client,
            discovery: RwLock::new(None),
            search_index: RwLock::new(ClusterSearchIndex::default()),
            last_used: Mutex::new(Instant::now()),
        });

        let mut guard = self.sessions.lock().await;
        if guard.len() >= MAX_CLUSTER_SESSIONS && !guard.contains_key(&source_id) {
            let mut oldest: Option<(u64, Instant)> = None;
            for (&id, s) in guard.iter() {
                let ts = s.last_used_at().await;
                if oldest.map(|(_, min_ts)| ts < min_ts).unwrap_or(true) {
                    oldest = Some((id, ts));
                }
            }
            if let Some((evict_id, _)) = oldest {
                guard.remove(&evict_id);
            }
        }
        guard.insert(source_id, Arc::clone(&session));
        Ok(session)
    }

    pub async fn get_existing(&self, source_id: u64) -> Option<Arc<ClusterSession>> {
        let guard = self.sessions.lock().await;
        guard.get(&source_id).map(Arc::clone)
    }

    pub async fn connected_sessions(&self) -> Vec<Arc<ClusterSession>> {
        let guard = self.sessions.lock().await;
        guard.values().cloned().collect()
    }

    pub async fn evict_source(&self, source_id: u64) {
        self.sessions.lock().await.remove(&source_id);
    }

    pub async fn clear(&self) {
        self.sessions.lock().await.clear();
    }
}
