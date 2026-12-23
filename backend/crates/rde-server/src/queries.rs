//! The query connections of the sessions: one [`QueryPool`] per open session, opened on first use
//! and dropped when the session is ingested again or its cache is removed. At most
//! `query.max_open_sessions` pools are kept: opening one more drops the least recently used
//! (its connections close when the last query on them ends).

use std::collections::HashMap;
use std::path::PathBuf;
use std::sync::{Arc, Mutex, PoisonError};

use rde_ingest::{CacheDir, CacheStatus, SessionCache, SessionKey};
use rde_query::{QueryError, QueryOptions, SessionQuery};
use tokio::sync::{OwnedSemaphorePermit, Semaphore};

use crate::api::blocking;
use crate::config::Config;
use crate::error::ApiError;
use crate::sessions_index::SessionIndex;

/// The query limits of every pool, from the config.
pub fn query_options(config: &Config) -> QueryOptions {
    QueryOptions {
        max_points_per_series: config.query_max_points_per_series,
        max_table_rows: config.query_max_table_rows,
        max_points_2d: config.query_max_points_2d,
        max_bins: config.query_max_bins,
        duckdb_threads: config.query_duckdb_threads,
        duckdb_memory_limit_mib: config.query_duckdb_memory_limit_mib,
    }
}

/// Up to `pool_size` [`SessionQuery`] connections of one session (one in memory DuckDB, so the
/// views are shared). A query waits for a free connection.
pub struct QueryPool {
    /// Connections not in use.
    free: Arc<Mutex<Vec<SessionQuery>>>,
    /// One permit per connection.
    permits: Arc<Semaphore>,
    /// Kept to clone a replacement for a connection lost in a panicking query.
    origin: Arc<Mutex<SessionQuery>>,
}

impl std::fmt::Debug for QueryPool {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.debug_struct("QueryPool")
            .field("free", &self.permits.available_permits())
            .finish_non_exhaustive()
    }
}

/// A connection taken from the pool. Dropping it puts the connection back (a fresh clone of the
/// origin after a panic) and then releases the permit, wherever the drop happens: at the end of
/// the blocking task, so a request that goes away meanwhile (a fetch abort drops its future)
/// loses nothing.
struct Lease {
    conn: Option<SessionQuery>,
    free: Arc<Mutex<Vec<SessionQuery>>>,
    origin: Arc<Mutex<SessionQuery>>,
    /// Released after `drop` put the connection back (fields drop after `Drop::drop`).
    permit: Option<OwnedSemaphorePermit>,
}

impl Drop for Lease {
    fn drop(&mut self) {
        let mut conn = self.conn.take();
        if std::thread::panicking() {
            // The query panicked; its connection may be in any state.
            conn = match self
                .origin
                .lock()
                .unwrap_or_else(PoisonError::into_inner)
                .try_clone()
            {
                Ok(fresh) => Some(fresh),
                Err(e) => {
                    tracing::error!("cannot replace a lost query connection: {e}");
                    None
                }
            };
        }
        match conn {
            Some(conn) => self
                .free
                .lock()
                .unwrap_or_else(PoisonError::into_inner)
                .push(conn),
            // One connection less: its permit goes too, so no query waits for it.
            None => {
                if let Some(permit) = self.permit.take() {
                    permit.forget();
                }
            }
        }
    }
}

impl QueryPool {
    /// Opens the session (`SessionQuery::open_with`) and clones its connection up to
    /// `pool_size` (at least 1) connections. Blocking.
    pub fn open(
        cache: &SessionCache,
        opts: QueryOptions,
        pool_size: usize,
    ) -> Result<Self, QueryError> {
        let size = pool_size.max(1);
        let origin = SessionQuery::open_with(cache, opts)?;
        let mut free = Vec::with_capacity(size);
        for _ in 0..size {
            free.push(origin.try_clone()?);
        }
        Ok(Self {
            free: Arc::new(Mutex::new(free)),
            permits: Arc::new(Semaphore::new(size)),
            origin: Arc::new(Mutex::new(origin)),
        })
    }

    /// Runs `f` on a free connection inside `tokio::task::spawn_blocking`. The connection and
    /// its permit live in the blocking task, so they return to the pool when `f` ends, also when
    /// the caller stops waiting.
    pub async fn with<T: Send + 'static>(
        &self,
        f: impl FnOnce(&SessionQuery) -> Result<T, QueryError> + Send + 'static,
    ) -> Result<T, QueryError> {
        // The semaphore is never closed, so `acquire_owned` cannot fail.
        let permit = Arc::clone(&self.permits)
            .acquire_owned()
            .await
            .map_err(|e| QueryError::Io(std::io::Error::other(e.to_string())))?;
        let conn = self
            .free
            .lock()
            .unwrap_or_else(PoisonError::into_inner)
            .pop()
            .ok_or_else(|| QueryError::Io(std::io::Error::other("no free query connection")))?;
        let lease = Lease {
            conn: Some(conn),
            free: Arc::clone(&self.free),
            origin: Arc::clone(&self.origin),
            permit: Some(permit),
        };
        tokio::task::spawn_blocking(move || {
            let conn = lease.conn.as_ref().expect("a lease holds its connection");
            f(conn)
        })
        .await
        .map_err(|e| QueryError::Io(std::io::Error::other(format!("query task failed: {e}"))))?
    }
}

/// Key -> pool of every open session, and the eviction generation of each key.
#[derive(Default)]
struct Pools {
    map: HashMap<SessionKey, Arc<QueryPool>>,
    /// The keys of `map`, least recently used first.
    order: Vec<SessionKey>,
    /// Grows with every `evict` of the key; a pool opened while it changed is not kept. A key
    /// never evicted is at 0.
    generations: HashMap<SessionKey, u64>,
}

impl Pools {
    fn generation(&self, key: &SessionKey) -> u64 {
        self.generations.get(key).copied().unwrap_or(0)
    }

    /// The pool of `key`, marked as the most recently used.
    fn touch(&mut self, key: &SessionKey) -> Option<Arc<QueryPool>> {
        let pool = Arc::clone(self.map.get(key)?);
        self.order.retain(|k| k != key);
        self.order.push(key.clone());
        Some(pool)
    }

    /// Keeps `pool` for `key` (or the one kept meanwhile) and drops the least recently used
    /// pools beyond `max`.
    fn insert(&mut self, key: &SessionKey, pool: Arc<QueryPool>, max: usize) -> Arc<QueryPool> {
        let kept = Arc::clone(self.map.entry(key.clone()).or_insert(pool));
        self.order.retain(|k| k != key);
        self.order.push(key.clone());
        while self.order.len() > max.max(1) {
            let oldest = self.order.remove(0);
            self.map.remove(&oldest);
            tracing::debug!(
                "closed the query pool of {} (query.max_open_sessions)",
                oldest.0
            );
        }
        kept
    }

    fn remove(&mut self, key: &SessionKey) {
        self.map.remove(key);
        self.order.retain(|k| k != key);
    }
}

struct Inner {
    pools: Mutex<Pools>,
    cache: CacheDir,
    sessions: SessionIndex,
    data_dir: PathBuf,
    sample_dir: Option<PathBuf>,
    opts: QueryOptions,
    pool_size: usize,
    /// `query.max_open_sessions`: most pools kept.
    max_open: usize,
    /// The `timing.*` keys, for `CacheDir::status`.
    timing: rde_ingest::TimingConfig,
    /// The `voxels.*` keys, for `CacheDir::status`.
    voxels: rde_ingest::VoxelConfig,
}

/// The pools of the open sessions; clones share them.
#[derive(Clone)]
pub struct SessionQueries {
    inner: Arc<Inner>,
}

impl std::fmt::Debug for SessionQueries {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        let open = self.lock().map.len();
        f.debug_struct("SessionQueries")
            .field("open", &open)
            .finish_non_exhaustive()
    }
}

/// How many times `get` opens a pool again when an eviction came in between.
const GET_ATTEMPTS: usize = 3;

impl SessionQueries {
    /// No pool is open yet; `sessions` is the index of the server, `cache` its cache dir.
    pub fn new(config: &Config, cache: CacheDir, sessions: SessionIndex) -> Self {
        Self {
            inner: Arc::new(Inner {
                pools: Mutex::default(),
                cache,
                sessions,
                data_dir: config.data_dir.clone(),
                sample_dir: config.sample_dir.clone(),
                opts: query_options(config),
                pool_size: config.query_pool_size,
                max_open: config.query_max_open_sessions,
                timing: config.timing(),
                voxels: config.voxel_config(),
            }),
        }
    }

    fn lock(&self) -> std::sync::MutexGuard<'_, Pools> {
        self.inner
            .pools
            .lock()
            .unwrap_or_else(PoisonError::into_inner)
    }

    /// The cache status of `key` (`CacheDir::status` with the source path from
    /// `SessionIndex::lookup`). `404 session_not_found` for an unknown key. Blocking.
    fn status(&self, key: &SessionKey) -> Result<CacheStatus, ApiError> {
        let candidate = self.inner.sessions.lookup(
            &self.inner.data_dir,
            self.inner.sample_dir.as_deref(),
            key,
        )?;
        let source_path = rde_ingest::source_path_text(&candidate.info.path);
        Ok(self.status_at(key, &source_path))
    }

    /// `CacheDir::status` of `key` whose source is at `source_path`. Blocking.
    fn status_at(&self, key: &SessionKey, source_path: &str) -> CacheStatus {
        self.inner
            .cache
            .status(key, source_path, &self.inner.timing, &self.inner.voxels)
    }

    /// `Ok` for an ingested session, `409 stale` or `409 not_ingested` otherwise.
    fn require_ingested(key: &SessionKey, status: &CacheStatus) -> Result<(), ApiError> {
        match status {
            CacheStatus::Ingested => Ok(()),
            CacheStatus::Stale => Err(ApiError::stale(&key.0)),
            _ => Err(ApiError::not_ingested(&key.0)),
        }
    }

    /// The pool of an ingested session, opened on first use. `404 session_not_found`,
    /// `409 stale`, and `409 not_ingested` unless the cache status is `Ingested`; a cache that
    /// vanishes while the pool opens (a commit or a removal at that moment) is `not_ingested` too.
    pub async fn get(&self, key: &SessionKey) -> Result<Arc<QueryPool>, ApiError> {
        self.get_at(key, None).await
    }

    /// `get` for a caller that looked the session up already: `source_path` is its
    /// `source_path_text`, so the index is not asked again.
    pub async fn get_for(
        &self,
        key: &SessionKey,
        source_path: String,
    ) -> Result<Arc<QueryPool>, ApiError> {
        self.get_at(key, Some(source_path)).await
    }

    async fn get_at(
        &self,
        key: &SessionKey,
        source_path: Option<String>,
    ) -> Result<Arc<QueryPool>, ApiError> {
        let mut opened = None;
        for _ in 0..GET_ATTEMPTS {
            let generation = self.lock().generation(key);
            let this = self.clone();
            let k = key.clone();
            let path = source_path.clone();
            let status = blocking(move || match path {
                Some(path) => Ok(this.status_at(&k, &path)),
                None => this.status(&k),
            })
            .await?;
            if let Err(e) = Self::require_ingested(key, &status) {
                // A pool of a cache that is gone is of no use; a key without one stays as it is.
                if self.lock().map.contains_key(key) {
                    self.evict(key);
                }
                return Err(e);
            }
            if let Some(pool) = self.lock().touch(key) {
                return Ok(pool);
            }
            let this = self.clone();
            let k = key.clone();
            let pool = blocking(move || this.open(&k)).await?;
            let mut pools = self.lock();
            if pools.generation(key) == generation {
                return Ok(pools.insert(key, pool, self.inner.max_open));
            }
            // Evicted meanwhile: the pool may belong to a cache that is gone now.
            opened = Some(pool);
        }
        // Still evicted on every attempt: answer this one request with the last pool, uncached.
        opened.ok_or_else(|| ApiError::internal("no query pool opened"))
    }

    /// Opens the pool of `key`. A failure while the cache is no longer ingested (it vanished
    /// under the open) is `409`. When the cache is ingested again by then (a commit swapped the
    /// dir during the open), the open is tried once more; a missing file is still `409
    /// not_ingested`. Blocking.
    fn open(&self, key: &SessionKey) -> Result<Arc<QueryPool>, ApiError> {
        let cache = self.inner.cache.session(key);
        let mut retried = false;
        loop {
            let error = match QueryPool::open(&cache, self.inner.opts.clone(), self.inner.pool_size)
            {
                Ok(pool) => return Ok(Arc::new(pool)),
                Err(e) => e,
            };
            let status = self.status(key)?;
            Self::require_ingested(key, &status)?;
            if !retried {
                retried = true;
                continue;
            }
            if !cache.meta_path().is_file() || is_not_found(&error) {
                return Err(ApiError::not_ingested(&key.0));
            }
            return Err(error.into());
        }
    }

    /// Drops the pool of `key`, so the next `get` opens the cache as it is then. Queries that
    /// hold the old pool finish on it. Called when an ingest of the key starts and ends, and
    /// before its cache is removed.
    pub fn evict(&self, key: &SessionKey) {
        let mut pools = self.lock();
        *pools.generations.entry(key.clone()).or_insert(0) += 1;
        pools.remove(key);
    }

    /// How many sessions have an open pool (tests and logs).
    pub fn open_count(&self) -> usize {
        self.lock().map.len()
    }

    /// The keys with an open pool, least recently used first (tests and logs).
    pub fn open_keys(&self) -> Vec<SessionKey> {
        self.lock().order.clone()
    }
}

/// Whether `e` is a missing file.
fn is_not_found(e: &QueryError) -> bool {
    matches!(e, QueryError::Io(io) if io.kind() == std::io::ErrorKind::NotFound)
}
