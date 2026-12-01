//! The sessions of the data dir by key.
//!
//! The key of a session holds its fingerprint, so it can only be known by looking at the source.
//! The index is rebuilt from `list_sessions` on every `GET /sessions` and once on a lookup miss,
//! so a key from a bookmark works right after a restart.

use std::collections::HashMap;
use std::path::Path;
use std::sync::{Arc, Mutex, PoisonError};

use rde_formats::{
    EntryInfo, FormatError, SessionCandidate, SourceKind, list_sessions, open_source,
};
use rde_ingest::{SessionKey, fingerprint};

use crate::error::ApiError;

/// One session found by a rebuild.
#[derive(Debug, Clone, PartialEq)]
pub struct IndexedSession {
    pub key: SessionKey,
    pub candidate: SessionCandidate,
    /// The files of a `Dir` source (listed for the fingerprint anyway); `None` for an archive,
    /// whose listing would decompress the whole file.
    pub entries: Option<Vec<EntryInfo>>,
}

/// Key -> session candidate of the last rebuild.
#[derive(Debug, Clone, Default)]
pub struct SessionIndex {
    inner: Arc<Mutex<HashMap<SessionKey, SessionCandidate>>>,
}

/// Key and (for a dir) the files of one candidate. `Ok(None)` when it vanished meanwhile.
fn index_one(candidate: &SessionCandidate) -> Result<Option<IndexedSession>, String> {
    let source = match open_source(&candidate.info.path) {
        Ok(source) => source,
        Err(FormatError::NotASession(_)) => return Ok(None),
        Err(e) => return Err(e.to_string()),
    };
    let fingerprint = match fingerprint(source.as_ref()) {
        Ok(fingerprint) => fingerprint,
        Err(rde_ingest::IngestError::Format(FormatError::NotASession(_))) => return Ok(None),
        Err(e) => return Err(e.to_string()),
    };
    let entries = match candidate.info.kind {
        SourceKind::Dir => Some(source.entries().map_err(|e| e.to_string())?),
        SourceKind::TarXz => None,
    };
    Ok(Some(IndexedSession {
        key: SessionKey::new(&source.info().name, &fingerprint),
        candidate: candidate.clone(),
        entries,
    }))
}

impl SessionIndex {
    /// Lists the sessions below `data_dir` (sorted by `relative_path`) and replaces the index
    /// with them. A session that cannot be read is left out with a log line. Blocking: call it
    /// from `spawn_blocking`.
    pub fn rebuild(&self, data_dir: &Path) -> Result<Vec<IndexedSession>, ApiError> {
        let candidates = list_sessions(data_dir).map_err(|e| {
            ApiError::internal(format!(
                "cannot list the sessions of the data directory {}: {e}",
                data_dir.display()
            ))
        })?;
        let mut sessions = Vec::with_capacity(candidates.len());
        for candidate in &candidates {
            match index_one(candidate) {
                Ok(Some(session)) => sessions.push(session),
                Ok(None) => {}
                Err(e) => tracing::warn!(
                    session = %candidate.relative_path,
                    "session left out of the list: {e}"
                ),
            }
        }
        let mut map = HashMap::with_capacity(sessions.len());
        for session in &sessions {
            // Two copies with the same name and files share a key (and a cache); the first one
            // by path is used.
            map.entry(session.key.clone())
                .or_insert_with(|| session.candidate.clone());
        }
        *self.inner.lock().unwrap_or_else(PoisonError::into_inner) = map;
        Ok(sessions)
    }

    /// The candidate of `key` from the last rebuild, without a rebuild.
    pub fn get(&self, key: &SessionKey) -> Option<SessionCandidate> {
        self.inner
            .lock()
            .unwrap_or_else(PoisonError::into_inner)
            .get(key)
            .cloned()
    }

    /// The candidate of `key`; a miss rebuilds the index once, a key still missing then is
    /// `404 session_not_found`. Blocking: call it from `spawn_blocking`.
    pub fn lookup(&self, data_dir: &Path, key: &SessionKey) -> Result<SessionCandidate, ApiError> {
        if let Some(candidate) = self.get(key) {
            return Ok(candidate);
        }
        self.rebuild(data_dir)?;
        self.get(key)
            .ok_or_else(|| ApiError::session_not_found(&key.0))
    }
}
