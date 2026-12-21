//! The cache directory: where a session's cache lives, staging dirs and their cleanup.
//!
//! Layout below `root`:
//!
//! ```text
//! sessions/<key>/                  a complete cache (meta.json is written last)
//! sessions/<key>.tmp-<pid>-<n>/    an ingest in progress (staging), or a dir being removed
//! sessions/<key>.failed.json       {"code", "reason"} of the last ingest, when it failed
//! sessions/<key>.kept-<pid>-<n>/   an older cache kept for its saved workspaces (never removed)
//! locks/<key>.commit.lock          lock file that orders the commits of one key (stays)
//! ```
//!
//! A staging dir holds a file `.lock` with an exclusive advisory lock (`flock`, taken with the
//! std `File::try_lock`) for as long as its `Staging` lives. The lock, not the process id in the
//! dir name, tells `cleanup_staging` that the dir is in use: it also works between processes of
//! different pid namespaces (the server and a CLI container on one cache mount). `commit`
//! removes the lock file from the finished cache.

use std::fs::{self, File, OpenOptions, TryLockError};
use std::io::Write;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicU64, Ordering};

use crate::error::IngestError;
use crate::key::SessionKey;

/// Layout of the cache directory. Raised when the files of a session cache change shape, so
/// readers of older caches know they cannot read them.
pub const CACHE_VERSION: u32 = 2;

/// Raised by one by every task that changes what the cache content means (see the "Ingest
/// versions" table of `docs/cache.md`). A session ingested with another version is stale.
pub const INGEST_VERSION: u32 = 4;

const SESSIONS: &str = "sessions";
/// Lock files of the commits, one per key, next to `sessions/`.
const LOCKS: &str = "locks";
const TMP_MARK: &str = ".tmp-";
/// `<key>.kept-<pid>-<n>`: a replaced cache kept because its saved workspaces could not move.
const KEPT_MARK: &str = ".kept-";
const FAILED_SUFFIX: &str = ".failed.json";
/// `<key>.commit.lock`: held (exclusive `flock`) for the whole of a commit of the key. It is
/// never deleted: a waiter holds its handle, and a new file would not be the same lock.
const COMMIT_LOCK_SUFFIX: &str = ".commit.lock";
const LOCK_FILE: &str = ".lock";
const WORKSPACES_DIR: &str = "workspaces";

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
        self.dir.join(WORKSPACES_DIR)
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
    /// answers `NotIngested` (or `Stale`) for a key that is being ingested again. The saved
    /// workspaces of the older cache move file by file into the new `<key>/workspaces/` (a taken
    /// name gets the hex part of the key, nothing is overwritten); when one cannot move, the
    /// older cache is kept as `<key>.kept-<pid>-<n>/` (no staging name, so nothing removes it)
    /// and a warning names it. A `<key>.failed.json` of an earlier run is removed. A failure to
    /// remove it is only logged, the commit has taken effect by then.
    ///
    /// Commits of one key wait for each other (`locks/<key>.commit.lock`, any process), so two
    /// ingests of one key that end together both succeed: the later one replaces the earlier.
    pub fn commit(mut self) -> Result<SessionCache, IngestError> {
        let staging = self.cache.dir.clone();
        let target = self.target.clone();
        let sessions = target.parent().map(Path::to_path_buf).unwrap_or_default();
        let key = file_name(&target);
        let locks = sessions
            .parent()
            .map_or_else(|| PathBuf::from(LOCKS), |root| root.join(LOCKS));
        let _commit_lock = commit_lock(&locks, &key)?;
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
        if let Some(trash) = old {
            // Saved workspaces are user data: they move into the new cache.
            let hex = key.rsplit('-').next().unwrap_or(&key);
            let moved = move_workspaces(
                &trash.join(WORKSPACES_DIR),
                &target.join(WORKSPACES_DIR),
                hex,
            );
            match moved {
                Ok(true) => {
                    if let Err(e) = fs::remove_dir_all(&trash) {
                        // The new cache is in place; `cleanup_staging` removes the leftover at
                        // startup.
                        tracing::warn!("cannot remove replaced cache {}: {e}", trash.display());
                    }
                }
                Ok(false) | Err(_) => {
                    if let Err(e) = &moved {
                        tracing::warn!("cannot move the workspaces of {}: {e}", trash.display());
                    }
                    let kept = unique_name(&sessions, &key, KEPT_MARK);
                    match fs::rename(&trash, &kept) {
                        Ok(()) => tracing::warn!(
                            "kept the replaced cache {} with saved workspaces that could not move",
                            kept.display()
                        ),
                        Err(e) => tracing::warn!(
                            "kept the replaced cache {} with saved workspaces that could not move \
                             (it has a staging name, rename failed: {e})",
                            trash.display()
                        ),
                    }
                }
            }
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

/// Takes the commit lock of `key` in `locks`, waiting for another commit of it to end.
fn commit_lock(locks: &Path, key: &str) -> std::io::Result<File> {
    fs::create_dir_all(locks)?;
    let file = OpenOptions::new()
        .create(true)
        .write(true)
        .truncate(false)
        .open(locks.join(format!("{key}{COMMIT_LOCK_SUFFIX}")))?;
    file.lock()?;
    Ok(file)
}

fn failed_path(sessions: &Path, key: &str) -> PathBuf {
    sessions.join(format!("{key}{FAILED_SUFFIX}"))
}

/// A path `<sessions>/<key>.tmp-<pid>-<n>` that does not exist yet.
fn unique_tmp(sessions: &Path, key: &str) -> PathBuf {
    unique_name(sessions, key, TMP_MARK)
}

/// A path `<sessions>/<key><mark><pid>-<n>` that does not exist yet.
fn unique_name(sessions: &Path, key: &str, mark: &str) -> PathBuf {
    loop {
        let n = NEXT.fetch_add(1, Ordering::Relaxed);
        let path = sessions.join(format!("{key}{mark}{}-{n}", std::process::id()));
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
    // `File::try_lock` is stable since Rust 1.89, the workspace `rust-version`.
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
    /// shared by processes of different pid namespaces is safe. A leftover that holds saved
    /// workspaces (`workspaces/` not empty: a crash between the rename of an old cache and the
    /// move of its workspaces) is renamed to `<key>.kept-<pid>-<n>` instead (`kept_dirs`). The
    /// server calls it at startup. Returns how many dirs were removed.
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
            if has_workspaces(&path) {
                let key = name.split(TMP_MARK).next().unwrap_or(&name);
                let kept = unique_name(&self.sessions_dir(), key, KEPT_MARK);
                drop(lock);
                fs::rename(&path, &kept)?;
                tracing::warn!(
                    "kept {} with saved workspaces of an interrupted commit",
                    kept.display()
                );
                continue;
            }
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

    /// The `<key>.kept-*` dirs: older caches a commit kept because their saved workspaces could
    /// not move (docs/cache.md says how to recover them). Nothing removes them; the server logs
    /// one warning per dir at startup. Sorted by name.
    pub fn kept_dirs(&self) -> Result<Vec<PathBuf>, IngestError> {
        let entries = match fs::read_dir(self.sessions_dir()) {
            Ok(entries) => entries,
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => return Ok(Vec::new()),
            Err(e) => return Err(e.into()),
        };
        let mut kept = Vec::new();
        for entry in entries {
            let entry = entry?;
            let is_kept = entry
                .file_name()
                .to_str()
                .is_some_and(|name| name.contains(KEPT_MARK));
            if is_kept && entry.file_type()?.is_dir() {
                kept.push(entry.path());
            }
        }
        kept.sort();
        Ok(kept)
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

    /// Removes the caches that the committed cache of `key` replaces: the other keys of the
    /// same session name whose `meta.json` has this `source_path` (`source_path_text`; the
    /// session changed since they were ingested). Call it after a successful commit of `key`.
    ///
    /// - A sibling whose files are newer than those of `key` (later `fingerprinted_at`, or a
    ///   later `meta.json` mtime when that field is missing) is kept: an ingest of older files
    ///   that ends last must not remove the current cache.
    /// - A sibling whose own ingest runs (a locked staging dir of its key) is kept.
    /// - Saved workspaces move file by file into `<key>/workspaces/`. A name that is taken there
    ///   gets the hex part of the sibling's key (`w.json` -> `w-<12 hex>.json`); nothing is
    ///   overwritten. A sibling that still holds a workspace file after the move is kept.
    /// - A sibling is renamed to a `.tmp-` name before it is deleted, so readers never see half
    ///   of it, and a delete that is cut is finished by `cleanup_staging`. Workspaces saved into
    ///   it just before that rename move too; if one cannot, the sibling is renamed back.
    ///
    /// Returns how many caches were removed.
    pub fn remove_superseded(
        &self,
        key: &SessionKey,
        source_path: &str,
    ) -> Result<u32, IngestError> {
        let sessions = self.sessions_dir();
        let target = self.session(key).workspaces_dir();
        let current = files_seen_at(&self.session(key).meta_path());
        let mut removed = 0;
        for sibling in self.siblings(key, source_path) {
            let dir = self.session(&sibling).dir;
            let seen = files_seen_at(&dir.join("meta.json"));
            if let (Some(current), Some(seen)) = (current, seen)
                && seen > current
            {
                continue;
            }
            if self.ingest_running(&sibling)? {
                continue;
            }
            let hex = sibling.0.rsplit('-').next().unwrap_or(&sibling.0);
            if !move_workspaces(&dir.join(WORKSPACES_DIR), &target, hex)? {
                tracing::warn!(
                    "keeping {}: a saved workspace could not move",
                    dir.display()
                );
                continue;
            }
            let trash = unique_tmp(&sessions, &sibling.0);
            match fs::rename(&dir, &trash) {
                Ok(()) => {}
                // Removed by another process meanwhile.
                Err(e) if e.kind() == std::io::ErrorKind::NotFound => continue,
                Err(e) => return Err(e.into()),
            }
            if !move_workspaces(&trash.join(WORKSPACES_DIR), &target, hex)? {
                tracing::warn!(
                    "keeping {}: a saved workspace could not move",
                    dir.display()
                );
                fs::rename(&trash, &dir)?;
                continue;
            }
            if let Err(e) = fs::remove_dir_all(&trash) {
                tracing::warn!("cannot remove replaced cache {}: {e}", trash.display());
            }
            removed += 1;
        }
        Ok(removed)
    }

    /// Whether a staging dir of `key` holds its lock: an ingest of that key runs, in any
    /// process. The lock file is opened, never created, so a leftover is not touched.
    fn ingest_running(&self, key: &SessionKey) -> Result<bool, IngestError> {
        let entries = match fs::read_dir(self.sessions_dir()) {
            Ok(entries) => entries,
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => return Ok(false),
            Err(e) => return Err(e.into()),
        };
        for entry in entries.flatten() {
            let Some(name) = entry.file_name().to_str().map(str::to_owned) else {
                continue;
            };
            let Some(rest) = name.strip_prefix(key.0.as_str()) else {
                continue;
            };
            if !rest.starts_with(TMP_MARK) || !is_staging_name(&name) {
                continue;
            }
            let lock = match OpenOptions::new()
                .write(true)
                .open(entry.path().join(LOCK_FILE))
            {
                Ok(lock) => lock,
                Err(e) if e.kind() == std::io::ErrorKind::NotFound => continue,
                Err(e) => return Err(e.into()),
            };
            match lock.try_lock() {
                Ok(()) => {}
                Err(TryLockError::WouldBlock) => return Ok(true),
                Err(TryLockError::Error(e)) => return Err(e.into()),
            }
        }
        Ok(false)
    }

    /// Records that the ingest of `key` failed: `<root>/sessions/<key>.failed.json` with the
    /// error code (`IngestError::code`) and the error text.
    pub fn write_failed(
        &self,
        key: &SessionKey,
        code: &str,
        reason: &str,
    ) -> Result<(), IngestError> {
        fs::create_dir_all(self.sessions_dir())?;
        let json = serde_json::json!({ "code": code, "reason": reason });
        fs::write(
            self.failed_path(key),
            serde_json::to_vec_pretty(&json).unwrap_or_default(),
        )?;
        Ok(())
    }
}

/// When the files of the cache with this `meta.json` were looked at: its `fingerprinted_at`, or
/// the file's mtime when the field is missing or unreadable. `None` when neither can be read.
fn files_seen_at(meta: &Path) -> Option<chrono::DateTime<chrono::Utc>> {
    let from_field = fs::read_to_string(meta).ok().and_then(|text| {
        let json: serde_json::Value = serde_json::from_str(&text).ok()?;
        let at = json.get("fingerprinted_at")?.as_str()?;
        Some(chrono::DateTime::parse_from_rfc3339(at).ok()?.to_utc())
    });
    from_field.or_else(|| Some(fs::metadata(meta).ok()?.modified().ok()?.into()))
}

/// Whether `dir/workspaces/` holds anything.
fn has_workspaces(dir: &Path) -> bool {
    fs::read_dir(dir.join(WORKSPACES_DIR)).is_ok_and(|mut entries| entries.next().is_some())
}

/// The two file operations of a workspace move that a disk may refuse; the tests replace them.
struct MoveOps {
    link: fn(&Path, &Path) -> std::io::Result<()>,
    write: fn(&mut File, &[u8]) -> std::io::Result<()>,
}

const MOVE_OPS: MoveOps = MoveOps {
    link: |src, to| fs::hard_link(src, to),
    write: |file, bytes| file.write_all(bytes),
};

/// Moves the files of the workspaces dir `from` into `to` (created when needed) without ever
/// overwriting: a name that is taken in `to` becomes `<stem>-<suffix>.<ext>`, then
/// `<stem>-<suffix>-2.<ext>` and so on. Returns whether `from` is empty (or missing) afterwards;
/// a file that cannot move is logged and stays.
fn move_workspaces(from: &Path, to: &Path, suffix: &str) -> Result<bool, IngestError> {
    move_workspaces_with(&MOVE_OPS, from, to, suffix)
}

fn move_workspaces_with(
    ops: &MoveOps,
    from: &Path,
    to: &Path,
    suffix: &str,
) -> Result<bool, IngestError> {
    let entries = match fs::read_dir(from) {
        Ok(entries) => entries,
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => return Ok(true),
        Err(e) => return Err(e.into()),
    };
    let mut all_moved = true;
    for entry in entries {
        let entry = entry?;
        let name = entry.file_name();
        let Some(name) = name.to_str() else {
            all_moved = false;
            continue;
        };
        if let Err(e) = move_one(ops, &entry.path(), to, name, suffix) {
            tracing::warn!("cannot move workspace {}: {e}", entry.path().display());
            all_moved = false;
        }
    }
    Ok(all_moved)
}

/// Moves the file `src` into `dir` under `name` or the first free suffixed name. A hard link (or
/// `copy_new` on a disk without them) fails when the name exists, so a file saved there meanwhile
/// is never replaced.
fn move_one(
    ops: &MoveOps,
    src: &Path,
    dir: &Path,
    name: &str,
    suffix: &str,
) -> std::io::Result<()> {
    fs::create_dir_all(dir)?;
    let (stem, ext) = match name.rsplit_once('.') {
        Some((stem, ext)) if !stem.is_empty() => (stem, format!(".{ext}")),
        _ => (name, String::new()),
    };
    for n in 0u32.. {
        let candidate = match n {
            0 => name.to_string(),
            1 => format!("{stem}-{suffix}{ext}"),
            _ => format!("{stem}-{suffix}-{n}{ext}"),
        };
        let to = dir.join(&candidate);
        // A disk without hard links (exFAT, FAT) refuses the link: copy instead.
        let placed = (ops.link)(src, &to).or_else(|e| match e.kind() {
            std::io::ErrorKind::AlreadyExists => Err(e),
            _ => copy_new(ops, src, &to),
        });
        match placed {
            Ok(()) => return fs::remove_file(src),
            Err(e) if e.kind() == std::io::ErrorKind::AlreadyExists => continue,
            Err(e) => return Err(e),
        }
    }
    unreachable!("u32 names run out")
}

/// Copies the file `src` to `to`, which must not exist (`AlreadyExists` otherwise). The bytes go to
/// a temp file next to `to` first: a copy that is cut short leaves no half file under the name `to`.
/// `src` stays.
fn copy_new(ops: &MoveOps, src: &Path, to: &Path) -> std::io::Result<()> {
    let bytes = fs::read(src)?;
    let n = NEXT.fetch_add(1, Ordering::Relaxed);
    let part = to.with_extension(format!("part-{}-{n}", std::process::id()));
    let written = File::create(&part).and_then(|mut file| {
        (ops.write)(&mut file, &bytes)?;
        file.sync_all()
    });
    // Creating the file takes the name; the rename then replaces only this empty file.
    let placed = written
        .and_then(|()| File::create_new(to))
        .and_then(|_| fs::rename(&part, to).inspect_err(|_| drop(fs::remove_file(to))));
    if placed.is_err() {
        let _ = fs::remove_file(&part);
    }
    placed
}

#[cfg(test)]
mod tests {
    use std::io::{Error, ErrorKind, Result};

    use super::*;

    /// What `link` answers on exFAT and FAT: the name check comes first, then EPERM.
    fn no_links(_src: &Path, to: &Path) -> Result<()> {
        if to.exists() {
            return Err(ErrorKind::AlreadyExists.into());
        }
        Err(ErrorKind::PermissionDenied.into())
    }

    /// A disk that is full after the first bytes.
    fn cut_write(file: &mut File, bytes: &[u8]) -> Result<()> {
        file.write_all(&bytes[..bytes.len() / 2])?;
        Err(Error::from(ErrorKind::StorageFull))
    }

    const NO_LINKS: MoveOps = MoveOps {
        link: no_links,
        ..MOVE_OPS
    };

    /// `old/` with `default.json` ("mine") and a `new/` that does not exist yet.
    fn dirs() -> (tempfile::TempDir, PathBuf, PathBuf) {
        let tmp = tempfile::tempdir().unwrap();
        let (old, new) = (tmp.path().join("old"), tmp.path().join("new"));
        fs::create_dir(&old).unwrap();
        fs::write(old.join("default.json"), "mine").unwrap();
        (tmp, old, new)
    }

    /// Name and text of every file of `dir`, sorted.
    fn files(dir: &Path) -> Vec<(String, String)> {
        let mut files: Vec<_> = fs::read_dir(dir)
            .unwrap()
            .map(|e| e.unwrap().path())
            .map(|p| (file_name(&p), fs::read_to_string(&p).unwrap()))
            .collect();
        files.sort();
        files
    }

    fn file(name: &str, text: &str) -> (String, String) {
        (name.to_string(), text.to_string())
    }

    #[test]
    fn workspaces_move_on_a_disk_without_hard_links() {
        let (_tmp, old, new) = dirs();
        assert!(move_workspaces_with(&NO_LINKS, &old, &new, "0123456789ab").unwrap());
        assert_eq!(files(&new), [file("default.json", "mine")]);
        assert_eq!(files(&old), []);
    }

    #[test]
    fn a_copied_workspace_never_overwrites() {
        let (_tmp, old, new) = dirs();
        fs::create_dir(&new).unwrap();
        fs::write(new.join("default.json"), "theirs").unwrap();
        assert!(move_workspaces_with(&NO_LINKS, &old, &new, "0123456789ab").unwrap());
        assert_eq!(
            files(&new),
            [
                file("default-0123456789ab.json", "mine"),
                file("default.json", "theirs"),
            ]
        );
        assert_eq!(files(&old), []);
    }

    #[test]
    fn a_name_taken_while_a_workspace_is_copied_is_kept() {
        // another process saves the name between the refused link and the copy
        fn taken_meanwhile(_src: &Path, to: &Path) -> Result<()> {
            if to.ends_with("default.json") && !to.exists() {
                fs::write(to, "theirs")?;
            }
            Err(ErrorKind::PermissionDenied.into())
        }
        let ops = MoveOps {
            link: taken_meanwhile,
            ..MOVE_OPS
        };
        let (_tmp, old, new) = dirs();
        assert!(move_workspaces_with(&ops, &old, &new, "0123456789ab").unwrap());
        assert_eq!(
            files(&new),
            [
                file("default-0123456789ab.json", "mine"),
                file("default.json", "theirs"),
            ]
        );
    }

    #[test]
    fn a_copy_cut_short_leaves_the_source() {
        let ops = MoveOps {
            write: cut_write,
            ..NO_LINKS
        };
        let (_tmp, old, new) = dirs();
        assert!(!move_workspaces_with(&ops, &old, &new, "0123456789ab").unwrap());
        assert_eq!(files(&old), [file("default.json", "mine")]);
        assert_eq!(files(&new), [], "no half file is left");
    }
}
