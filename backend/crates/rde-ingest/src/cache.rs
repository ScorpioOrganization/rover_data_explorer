//! The cache directory: where a session's cache lives, staging dirs and their cleanup.
//!
//! Layout below `root`:
//!
//! ```text
//! sessions/<key>/                  a complete cache (meta.json is written last)
//! sessions/<key>.tmp-<pid>-<n>/    an ingest in progress (staging), or a dir being removed
//! sessions/<key>.failed.json       {"reason": "..."} of an ingest that failed
//! ```

use std::collections::HashSet;
use std::fs;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{Mutex, MutexGuard};

use crate::error::IngestError;
use crate::key::SessionKey;

/// Layout of the cache directory. Raised when the files of a session cache change shape, so
/// readers of older caches know they cannot read them.
pub const CACHE_VERSION: u32 = 1;

/// Raised by one by every task that changes what the cache content means (see the "Ingest
/// versions" table of `docs/cache.md`). A session ingested with another version is stale.
pub const INGEST_VERSION: u32 = 1;

const SESSIONS: &str = "sessions";
const TMP_MARK: &str = ".tmp-";
const FAILED_SUFFIX: &str = ".failed.json";

/// Counter that makes the names of staging dirs of this process unique.
static NEXT: AtomicU64 = AtomicU64::new(0);

/// Staging dirs this process owns, so `cleanup_staging` never removes one that is in use
/// (a restarted container often gets the same process id again).
static LIVE: Mutex<Option<HashSet<PathBuf>>> = Mutex::new(None);

fn live() -> MutexGuard<'static, Option<HashSet<PathBuf>>> {
    LIVE.lock().unwrap_or_else(|poisoned| poisoned.into_inner())
}

fn register(dir: &Path) {
    live()
        .get_or_insert_with(HashSet::new)
        .insert(dir.to_path_buf());
}

fn unregister(dir: &Path) {
    if let Some(set) = live().as_mut() {
        set.remove(dir);
    }
}

fn is_registered(dir: &Path) -> bool {
    live().as_ref().is_some_and(|set| set.contains(dir))
}

/// The cache directory of the application.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct CacheDir {
    pub root: PathBuf,
}

/// The files of one session cache, `<root>/sessions/<key>/` (or a staging dir of it).
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct SessionCache {
    pub dir: PathBuf,
}

impl SessionCache {
    /// `meta.json`
    pub fn meta_path(&self) -> PathBuf {
        self.dir.join("meta.json")
    }

    /// `report.json`
    pub fn report_path(&self) -> PathBuf {
        self.dir.join("report.json")
    }

    /// `schema.json`
    pub fn schema_path(&self) -> PathBuf {
        self.dir.join("schema.json")
    }

    /// `tables/<table>.parquet`
    pub fn table_path(&self, table: &str) -> PathBuf {
        self.dir.join("tables").join(format!("{table}.parquet"))
    }

    /// `events.parquet`
    pub fn events_path(&self) -> PathBuf {
        self.dir.join("events.parquet")
    }

    /// `workspaces/`
    pub fn workspaces_dir(&self) -> PathBuf {
        self.dir.join("workspaces")
    }

    /// `voxels/<entry>/updates.bin`
    pub fn voxel_updates_path(&self, entry: &str) -> PathBuf {
        self.dir.join("voxels").join(entry).join("updates.bin")
    }
}

/// A session cache being written. It becomes `<root>/sessions/<key>/` with `commit`; dropped
/// without a commit it is removed.
#[derive(Debug, PartialEq, Eq)]
pub struct Staging {
    /// The staging dir, `<root>/sessions/<key>.tmp-<pid>-<n>/`.
    pub cache: SessionCache,
    /// `<root>/sessions/<key>/`, where `commit` moves the staging dir.
    target: PathBuf,
    done: bool,
}

impl Staging {
    /// Moves the staging dir to its place. An older cache of the same key is renamed away first
    /// and removed afterwards, so a reader never sees a half written dir. A `<key>.failed.json`
    /// of an earlier run is removed.
    pub fn commit(mut self) -> Result<SessionCache, IngestError> {
        let staging = self.cache.dir.clone();
        let target = self.target.clone();
        let sessions = target.parent().map(Path::to_path_buf).unwrap_or_default();
        let key = file_name(&target);
        let old = if target.exists() {
            let trash = unique_tmp(&sessions, &key);
            fs::rename(&target, &trash)?;
            Some(trash)
        } else {
            None
        };
        if let Err(e) = fs::rename(&staging, &target) {
            if let Some(trash) = &old {
                // Put the old cache back; the error of the failed commit is the one to report.
                let _ = fs::rename(trash, &target);
            }
            return Err(e.into());
        }
        self.done = true;
        unregister(&staging);
        if let Some(trash) = old
            && let Err(e) = fs::remove_dir_all(&trash)
        {
            // The new cache is in place; `cleanup_staging` removes the leftover at startup.
            tracing::warn!("cannot remove replaced cache {}: {e}", trash.display());
        }
        match fs::remove_file(failed_path(&sessions, &key)) {
            Ok(()) => {}
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => {}
            Err(e) => return Err(e.into()),
        }
        Ok(SessionCache { dir: target })
    }
}

impl Drop for Staging {
    fn drop(&mut self) {
        if !self.done {
            unregister(&self.cache.dir);
            if let Err(e) = fs::remove_dir_all(&self.cache.dir)
                && e.kind() != std::io::ErrorKind::NotFound
            {
                tracing::warn!(
                    "cannot remove staging dir {}: {e}",
                    self.cache.dir.display()
                );
            }
        }
    }
}

fn file_name(path: &Path) -> String {
    path.file_name()
        .map(|n| n.to_string_lossy().into_owned())
        .unwrap_or_default()
}

fn failed_path(sessions: &Path, key: &str) -> PathBuf {
    sessions.join(format!("{key}{FAILED_SUFFIX}"))
}

/// A path `<sessions>/<key>.tmp-<pid>-<n>` that does not exist yet.
fn unique_tmp(sessions: &Path, key: &str) -> PathBuf {
    loop {
        let n = NEXT.fetch_add(1, Ordering::Relaxed);
        let path = sessions.join(format!("{key}{TMP_MARK}{}-{n}", std::process::id()));
        if !path.exists() {
            return path;
        }
    }
}

/// The process id in the name of a staging dir (`<key>.tmp-<pid>-<n>`), if it has one.
fn staging_pid(name: &str) -> Option<u32> {
    let (_, rest) = name.split_once(TMP_MARK)?;
    let (pid, n) = rest.split_once('-')?;
    n.parse::<u64>().ok()?;
    pid.parse().ok()
}

/// Whether a process with this id runs (Linux `/proc`; other systems have no such dir, so the
/// leftovers of every other pid count as dead there).
fn process_alive(pid: u32) -> bool {
    Path::new("/proc").join(pid.to_string()).exists()
}

impl CacheDir {
    pub fn new(root: PathBuf) -> Self {
        Self { root }
    }

    pub(crate) fn sessions_dir(&self) -> PathBuf {
        self.root.join(SESSIONS)
    }

    pub(crate) fn failed_path(&self, key: &SessionKey) -> PathBuf {
        failed_path(&self.sessions_dir(), &key.0)
    }

    /// `<root>/sessions/<key>`
    pub fn session(&self, key: &SessionKey) -> SessionCache {
        SessionCache {
            dir: self.sessions_dir().join(&key.0),
        }
    }

    /// Creates the staging dir `<root>/sessions/<key>.tmp-<pid>-<n>`.
    pub fn begin(&self, key: &SessionKey) -> Result<Staging, IngestError> {
        let sessions = self.sessions_dir();
        fs::create_dir_all(&sessions)?;
        loop {
            let dir = unique_tmp(&sessions, &key.0);
            match fs::create_dir(&dir) {
                Ok(()) => {
                    register(&dir);
                    return Ok(Staging {
                        cache: SessionCache { dir },
                        target: sessions.join(&key.0),
                        done: false,
                    });
                }
                // Created by another process between the check and here: take the next name.
                Err(e) if e.kind() == std::io::ErrorKind::AlreadyExists => {}
                Err(e) => return Err(e.into()),
            }
        }
    }

    /// Removes the `.tmp-` dirs of runs that are gone: every staging dir of another process id
    /// that no longer runs, and every one of this process that no `Staging` owns (a previous run
    /// with the same pid). Call it at startup. Returns how many dirs were removed.
    pub fn cleanup_staging(&self) -> Result<u32, IngestError> {
        let entries = match fs::read_dir(self.sessions_dir()) {
            Ok(entries) => entries,
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => return Ok(0),
            Err(e) => return Err(e.into()),
        };
        let own = std::process::id();
        let mut removed = 0;
        for entry in entries {
            let entry = entry?;
            let Some(name) = entry.file_name().to_str().map(str::to_owned) else {
                continue;
            };
            let Some(pid) = staging_pid(&name) else {
                continue;
            };
            if !entry.file_type()?.is_dir() {
                continue;
            }
            let path = entry.path();
            let leftover = if pid == own {
                !is_registered(&path)
            } else {
                !process_alive(pid)
            };
            if !leftover {
                continue;
            }
            match fs::remove_dir_all(&path) {
                Ok(()) => removed += 1,
                // Another process removed it first.
                Err(e) if e.kind() == std::io::ErrorKind::NotFound => {}
                Err(e) => return Err(e.into()),
            }
        }
        Ok(removed)
    }

    /// Removes the cache of `key` and its failure record. A missing cache is not an error.
    pub fn remove(&self, key: &SessionKey) -> Result<(), IngestError> {
        let dir = self.session(key).dir;
        if dir.exists() {
            // Rename first: the cache is gone for readers at once, even when the delete is cut.
            let trash = unique_tmp(&self.sessions_dir(), &key.0);
            fs::rename(&dir, &trash)?;
            fs::remove_dir_all(&trash)?;
        }
        match fs::remove_file(self.failed_path(key)) {
            Ok(()) => Ok(()),
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(()),
            Err(e) => Err(e.into()),
        }
    }

    /// Records that the ingest of `key` failed: `<root>/sessions/<key>.failed.json`.
    pub fn write_failed(&self, key: &SessionKey, reason: &str) -> Result<(), IngestError> {
        fs::create_dir_all(self.sessions_dir())?;
        let json = serde_json::json!({ "reason": reason });
        fs::write(
            self.failed_path(key),
            serde_json::to_vec_pretty(&json).unwrap_or_default(),
        )?;
        Ok(())
    }
}
