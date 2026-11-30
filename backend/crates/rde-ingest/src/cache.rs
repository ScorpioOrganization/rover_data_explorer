//! The cache directory: where a session's cache lives, staging dirs and their cleanup.
//!
//! Layout below `root`:
//!
//! ```text
//! sessions/<key>/                  a complete cache (meta.json is written last)
//! sessions/<key>.tmp-<pid>-<n>/    an ingest in progress (staging), or a dir being removed
//! sessions/<key>.failed.json       {"reason": "..."} of an ingest that failed
//! ```
//!
//! A staging dir holds a file `.lock` with an exclusive advisory lock (`flock`, taken with the
//! std `File::try_lock`) for as long as its `Staging` lives. The lock, not the process id in the
//! dir name, tells `cleanup_staging` that the dir is in use: it also works between processes of
//! different pid namespaces (the server and a CLI container on one cache mount). `commit`
//! removes the lock file from the finished cache.

use std::fs::{self, File, OpenOptions, TryLockError};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicU64, Ordering};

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
const LOCK_FILE: &str = ".lock";

/// Counter that makes the names of staging dirs of this process unique.
static NEXT: AtomicU64 = AtomicU64::new(0);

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
#[derive(Debug)]
pub struct Staging {
    /// The staging dir, `<root>/sessions/<key>.tmp-<pid>-<n>/`.
    pub cache: SessionCache,
    /// `<root>/sessions/<key>/`, where `commit` moves the staging dir.
    target: PathBuf,
    /// Open handle of `<staging>/.lock`; holds the exclusive lock until the `Staging` is gone.
    _lock: File,
    done: bool,
}

impl Staging {
    /// Moves the staging dir to its place. An older cache of the same key is renamed away first
    /// and removed afterwards, so a reader never sees a half written dir. This is not one atomic
    /// step: between the two renames, a moment long, there is no `<key>` dir, and `status` then
    /// answers `NotIngested` (or `Stale`) for a key that is being ingested again. A
    /// `<key>.failed.json` of an earlier run is removed. A failure to remove it is only logged,
    /// the commit has taken effect by then.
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
        if let Some(trash) = old
            && let Err(e) = fs::remove_dir_all(&trash)
        {
            // The new cache is in place; `cleanup_staging` removes the leftover at startup.
            tracing::warn!("cannot remove replaced cache {}: {e}", trash.display());
        }
        // The dir is no `.tmp-` dir any more, so `cleanup_staging` ignores it; the lock goes
        // away with the handle when `self` is dropped below.
        let lock_file = target.join(LOCK_FILE);
        if let Err(e) = fs::remove_file(&lock_file) {
            tracing::warn!("cannot remove {}: {e}", lock_file.display());
        }
        match fs::remove_file(failed_path(&sessions, &key)) {
            Ok(()) => {}
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => {}
            Err(e) => tracing::warn!("cannot remove the failure record of {key}: {e}"),
        }
        Ok(SessionCache { dir: target })
    }
}

impl Drop for Staging {
    fn drop(&mut self) {
        if !self.done
            && let Err(e) = fs::remove_dir_all(&self.cache.dir)
            && e.kind() != std::io::ErrorKind::NotFound
        {
            tracing::warn!(
                "cannot remove staging dir {}: {e}",
                self.cache.dir.display()
            );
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

/// Whether `name` is `<key>.tmp-<pid>-<n>`.
fn is_staging_name(name: &str) -> bool {
    let Some((_, rest)) = name.split_once(TMP_MARK) else {
        return false;
    };
    let Some((pid, n)) = rest.split_once('-') else {
        return false;
    };
    pid.parse::<u32>().is_ok() && n.parse::<u64>().is_ok()
}

/// Opens (creating it) `<dir>/.lock` and takes the exclusive lock without waiting. `None` when
/// another handle holds it.
fn lock_dir(dir: &Path) -> std::io::Result<Option<File>> {
    let file = OpenOptions::new()
        .create(true)
        .write(true)
        .truncate(false)
        .open(dir.join(LOCK_FILE))?;
    // `File::try_lock` is stable since Rust 1.89; the workspace declares rust-version 1.88 but
    // builds with the pinned toolchain 1.100 (rust-toolchain.toml). Raising the declared version
    // is a change of the workspace manifest, left to the coordinator.
    #[allow(clippy::incompatible_msrv)]
    let locked = file.try_lock();
    match locked {
        Ok(()) => Ok(Some(file)),
        Err(TryLockError::WouldBlock) => Ok(None),
        Err(TryLockError::Error(e)) => Err(e),
    }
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
                Ok(()) => {}
                // Created by another process between the check and here: take the next name.
                Err(e) if e.kind() == std::io::ErrorKind::AlreadyExists => continue,
                Err(e) => return Err(e.into()),
            }
            match lock_dir(&dir) {
                Ok(Some(lock)) => {
                    return Ok(Staging {
                        cache: SessionCache { dir },
                        target: sessions.join(&key.0),
                        _lock: lock,
                        done: false,
                    });
                }
                // A cleanup of another process took the lock first and removes the dir: take
                // the next name.
                Ok(None) => {}
                Err(e) => {
                    let _ = fs::remove_dir_all(&dir);
                    return Err(e.into());
                }
            }
        }
    }

    /// Removes the `.tmp-` dirs that no ingest uses any more: leftovers of runs that were killed,
    /// and old caches that a `commit` or `remove` could not delete. A dir is in use while its
    /// `.lock` is locked, by any process; the pid in the name is not looked at, so a cache dir
    /// shared by processes of different pid namespaces is safe. Call it at startup. Returns how
    /// many dirs were removed.
    pub fn cleanup_staging(&self) -> Result<u32, IngestError> {
        let entries = match fs::read_dir(self.sessions_dir()) {
            Ok(entries) => entries,
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => return Ok(0),
            Err(e) => return Err(e.into()),
        };
        let mut removed = 0;
        for entry in entries {
            let entry = entry?;
            let Some(name) = entry.file_name().to_str().map(str::to_owned) else {
                continue;
            };
            if !is_staging_name(&name) || !entry.file_type()?.is_dir() {
                continue;
            }
            let path = entry.path();
            // The lock file is created when it is missing (an old cache has none): a `begin`
            // that has made its dir but not its lock yet then loses the race and takes the
            // next name.
            let lock = match lock_dir(&path) {
                Ok(Some(lock)) => lock,
                Ok(None) => continue,
                // Removed by another process meanwhile.
                Err(e) if e.kind() == std::io::ErrorKind::NotFound => continue,
                Err(e) => return Err(e.into()),
            };
            let result = fs::remove_dir_all(&path);
            drop(lock);
            match result {
                Ok(()) => removed += 1,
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
