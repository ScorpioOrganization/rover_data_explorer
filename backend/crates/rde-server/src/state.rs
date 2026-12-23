//! The shared state of every handler.

use std::path::Path;
use std::sync::Arc;

use rde_ingest::CacheDir;
use rde_model::EventMessage;
use rde_schema::{Registry, Semantics};
use tokio::sync::{Semaphore, broadcast, watch};

use crate::config::Config;
use crate::error::ApiError;
use crate::ingest_queue::IngestQueue;
use crate::queries::SessionQueries;
use crate::sessions_index::{FactsCache, SessionIndex};

/// Messages a slow events WebSocket may fall behind before it misses some.
const EVENTS_CAPACITY: usize = 1024;

/// Name of the file `AppState::new` writes and removes to prove the cache dir is writable.
const WRITE_PROBE: &str = ".rde-write-probe";

/// Shared state of every handler; cloning it is cheap and every clone shares the same index,
/// queue, event channel and shutdown signal.
#[derive(Clone)]
pub struct AppState {
    pub config: Arc<Config>,
    pub cache: CacheDir,
    pub registry: Arc<Registry>,
    pub semantics: Arc<Semantics>,
    pub sessions: SessionIndex,
    pub queue: IngestQueue,
    /// The query connections of the open sessions.
    pub queries: SessionQueries,
    /// One permit per voxel cache read that may run at a time (`query.pool_size`).
    pub voxel_permits: Arc<Semaphore>,
    /// What `GET /sessions` read from the ingested caches, by key and `meta.json` time.
    pub facts: FactsCache,
    /// Every ingest event, for the events WebSockets.
    pub events: broadcast::Sender<EventMessage>,
    /// `true` once the server shuts down; every events WebSocket closes then.
    shutdown: Arc<watch::Sender<bool>>,
}

impl std::fmt::Debug for AppState {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.debug_struct("AppState")
            .field("config", &self.config)
            .field("cache", &self.cache)
            .finish_non_exhaustive()
    }
}

/// Creates `<cache_dir>/sessions` when missing and checks that a file can be written there.
fn prepare_cache_dir(cache_dir: &Path) -> Result<(), String> {
    let sessions = cache_dir.join("sessions");
    std::fs::create_dir_all(&sessions).map_err(|e| e.to_string())?;
    let probe = sessions.join(WRITE_PROBE);
    std::fs::write(&probe, b"").map_err(|e| e.to_string())?;
    std::fs::remove_file(&probe).map_err(|e| e.to_string())
}

impl AppState {
    /// Creates the cache dir (and `sessions/` in it) when missing, loads the message types from
    /// `<schemas_dir>/msgs` and the semantics from `<schemas_dir>/semantics`, and removes staging
    /// dirs that no ingest uses any more. A cache dir that cannot be created or written is an
    /// error naming the path and `RDE_CACHE_DIR`.
    pub fn new(config: Config) -> Result<Self, ApiError> {
        prepare_cache_dir(&config.cache_dir).map_err(|reason| {
            ApiError::internal(format!(
                "cache directory {} is not usable ({reason}); set RDE_CACHE_DIR to a writable \
                 directory",
                config.cache_dir.display()
            ))
        })?;
        let msgs = config.schemas_dir.join("msgs");
        let registry = Registry::load(&msgs).map_err(|e| {
            ApiError::internal(format!(
                "cannot load the message types from {} ({e}); check RDE_SCHEMAS_DIR",
                msgs.display()
            ))
        })?;
        let semantics_dir = config.schemas_dir.join("semantics");
        let semantics = Semantics::load(&semantics_dir).map_err(|e| {
            ApiError::internal(format!(
                "cannot load the semantics from {} ({e}); check RDE_SCHEMAS_DIR",
                semantics_dir.display()
            ))
        })?;
        let cache = CacheDir::new(config.cache_dir.clone());
        match cache.cleanup_staging() {
            Ok(0) => {}
            Ok(n) => tracing::info!("removed {n} leftover staging dirs"),
            Err(e) => tracing::warn!("cannot clean the staging dirs of the cache: {e}"),
        }
        // A kept dir holds workspaces a failed commit could not move; docs/cache.md says how to
        // get them back. Nothing removes it, so it is reported at every start until it is gone.
        match cache.kept_dirs() {
            Ok(dirs) => {
                for dir in dirs {
                    tracing::warn!(
                        dir = %dir.display(),
                        "kept cache dir with saved workspaces; see docs/cache.md to recover them"
                    );
                }
            }
            Err(e) => tracing::warn!("cannot list the kept dirs of the cache: {e}"),
        }
        let (events, _) = broadcast::channel(EVENTS_CAPACITY);
        let (shutdown, _) = watch::channel(false);
        let sessions = SessionIndex::default();
        Ok(Self {
            queue: IngestQueue::new(config.max_parallel_ingests),
            queries: SessionQueries::new(&config, cache.clone(), sessions.clone()),
            voxel_permits: Arc::new(Semaphore::new(config.query_pool_size.max(1))),
            facts: FactsCache::default(),
            config: Arc::new(config),
            cache,
            registry: Arc::new(registry),
            semantics: Arc::new(semantics),
            sessions,
            events,
            shutdown: Arc::new(shutdown),
        })
    }

    /// Closes every events WebSocket (now and any opened later); `main` calls it when SIGINT or
    /// SIGTERM arrives, so the graceful shutdown does not wait for them forever.
    pub fn shutdown(&self) {
        self.shutdown.send_replace(true);
    }

    /// A receiver of the shutdown signal (`true` once `shutdown` was called).
    pub(crate) fn shutdown_signal(&self) -> watch::Receiver<bool> {
        self.shutdown.subscribe()
    }
}
