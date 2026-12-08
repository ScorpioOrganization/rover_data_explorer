//! The query connections of the sessions: one [`QueryPool`] per open session, opened on first use
//! and dropped when the session is ingested again or its cache is removed.

use std::collections::HashMap;
use std::path::PathBuf;
use std::sync::{Arc, Mutex, PoisonError};

use rde_ingest::{CacheDir, CacheStatus, SessionCache, SessionKey};
use rde_query::{QueryError, QueryOptions, SessionQuery};
use tokio::sync::Semaphore;

use crate::api::blocking;
use crate::config::Config;
use crate::error::ApiError;
use crate::sessions_index::SessionIndex;

/// The query limits of every pool, from the config.
pub fn query_options(config: &Config) -> QueryOptions {
    // M2 sets every field of QueryOptions. M3.3 adds fields, which take their defaults here until
    // M3.8 wires their config keys; this stays compilable unchanged until then.
    #[allow(clippy::needless_update)]
    QueryOptions {
        max_points_per_series: config.query_max_points_per_series,
        max_table_rows: config.query_max_table_rows,
        duckdb_threads: config.query_duckdb_threads,
        duckdb_memory_limit_mib: config.query_duckdb_memory_limit_mib,
        ..QueryOptions::default()
    }
}

/// Up to `pool_size` [`SessionQuery`] connections of one session (one in memory DuckDB, so the
/// views are shared). A query waits for a free connection.
pub struct QueryPool {
    /// Connections not in use.
    free: Mutex<Vec<SessionQuery>>,
    /// One permit per connection.
    permits: Semaphore,
    /// Kept to clone a replacement for a connection lost in a panicking query.
    origin: Mutex<SessionQuery>,
}

impl std::fmt::Debug for QueryPool {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.debug_struct("QueryPool")
            .field("free", &self.permits.available_permits())
            .finish_non_exhaustive()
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
            free: Mutex::new(free),
            permits: Semaphore::new(size),
            origin: Mutex::new(origin),
        })
    }

    /// Runs `f` on a free connection inside `tokio::task::spawn_blocking`.
    pub async fn with<T: Send + 'static>(
        &self,
        f: impl FnOnce(&SessionQuery) -> Result<T, QueryError> + Send + 'static,
    ) -> Result<T, QueryError> {
        // The semaphore is never closed, so `acquire` cannot fail.
        let permit = self
            .permits
            .acquire()
            .await
            .map_err(|e| QueryError::Io(std::io::Error::other(e.to_string())))?;
        let conn = self
            .free
            .lock()
            .unwrap_or_else(PoisonError::into_inner)
            .pop()
            .ok_or_else(|| QueryError::Io(std::io::Error::other("no free query connection")))?;
        let joined = tokio::task::spawn_blocking(move || {
            let result = f(&conn);
            (conn, result)
        })
        .await;
        match joined {
            Ok((conn, result)) => {
                // Back in the list before the permit is released (at the end of this function).
                self.free
                    .lock()
                    .unwrap_or_else(PoisonError::into_inner)
                    .push(conn);
                result
            }
            Err(e) => {
                // The connection went down with the task; put a fresh one in its place.
                let fresh = self
                    .origin
                    .lock()
                    .unwrap_or_else(PoisonError::into_inner)
                    .try_clone();
                match fresh {
                    Ok(conn) => self
                        .free
                        .lock()
                        .unwrap_or_else(PoisonError::into_inner)
                        .push(conn),
                    Err(clone_error) => {
                        tracing::error!("cannot replace a lost query connection: {clone_error}");
                        // One connection less: the permit goes with it.
                        permit.forget();
                    }
                }
                Err(QueryError::Io(std::io::Error::other(format!(
                    "query task failed: {e}"
                ))))
            }
        }
    }
}

/// Key -> pool of every open session, and a counter of the evictions.
#[derive(Default)]
struct Pools {
    map: HashMap<SessionKey, Arc<QueryPool>>,
    /// Grows with every `evict`; a pool opened while it changed is not kept.
    evictions: u64,
}

struct Inner {
    pools: Mutex<Pools>,
    cache: CacheDir,
    sessions: SessionIndex,
    data_dir: PathBuf,
    opts: QueryOptions,
    pool_size: usize,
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
                opts: query_options(config),
                pool_size: config.query_pool_size,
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
        let candidate = self.inner.sessions.lookup(&self.inner.data_dir, key)?;
        let source_path = rde_ingest::source_path_text(&candidate.info.path);
        Ok(self.inner.cache.status(key, &source_path))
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
        let mut opened = None;
        for _ in 0..GET_ATTEMPTS {
            let evictions = self.lock().evictions;
            let this = self.clone();
            let k = key.clone();
            let status = blocking(move || this.status(&k)).await?;
            if let Err(e) = Self::require_ingested(key, &status) {
                self.evict(key);
                return Err(e);
            }
            if let Some(pool) = self.lock().map.get(key) {
                return Ok(Arc::clone(pool));
            }
            let this = self.clone();
            let k = key.clone();
            let pool = blocking(move || this.open(&k)).await?;
            let mut pools = self.lock();
            if pools.evictions == evictions {
                let kept = pools.map.entry(key.clone()).or_insert(pool);
                return Ok(Arc::clone(kept));
            }
            // Evicted meanwhile: the pool may belong to a cache that is gone now.
            opened = Some(pool);
        }
        // Still evicted on every attempt: answer this one request with the last pool, uncached.
        opened.ok_or_else(|| ApiError::internal("no query pool opened"))
    }

    /// Opens the pool of `key`. A failure while the cache is no longer ingested (it vanished
    /// under the open) is `409`; a missing file is `409 not_ingested`. Blocking.
    fn open(&self, key: &SessionKey) -> Result<Arc<QueryPool>, ApiError> {
        let cache = self.inner.cache.session(key);
        match QueryPool::open(&cache, self.inner.opts.clone(), self.inner.pool_size) {
            Ok(pool) => Ok(Arc::new(pool)),
            Err(e) => {
                let status = self.status(key)?;
                Self::require_ingested(key, &status)?;
                if !cache.meta_path().is_file() || is_not_found(&e) {
                    return Err(ApiError::not_ingested(&key.0));
                }
                Err(e.into())
            }
        }
    }

    /// Drops the pool of `key`, so the next `get` opens the cache as it is then. Queries that
    /// hold the old pool finish on it. Called when an ingest of the key starts and ends, and
    /// before its cache is removed.
    pub fn evict(&self, key: &SessionKey) {
        let mut pools = self.lock();
        pools.evictions += 1;
        pools.map.remove(key);
    }
}

/// Whether `e` is a missing file.
fn is_not_found(e: &QueryError) -> bool {
    matches!(e, QueryError::Io(io) if io.kind() == std::io::ErrorKind::NotFound)
}
