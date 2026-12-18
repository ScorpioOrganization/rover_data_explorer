//! The sessions of the data dir and the sample session by key.
//!
//! The key of a session holds its fingerprint, so it can only be known by looking at the source.
//! The index is rebuilt from `list_sessions` on every `GET /sessions` and once on a lookup miss,
//! so a key from a bookmark works right after a restart.

use std::collections::{BTreeSet, HashMap};
use std::path::Path;
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{Arc, Mutex, PoisonError};
use std::time::SystemTime;

use rde_formats::{
    EntryInfo, FormatError, SessionCandidate, SourceKind, list_sessions, open_source,
};
use rde_ingest::{CacheDir, IngestReport, SessionKey, fingerprint};
use rde_model::{SessionSchema, SessionWarning};
use rde_schema::{ResolvedBy, Role};

use crate::error::ApiError;

/// One session found by a rebuild.
#[derive(Debug, Clone, PartialEq)]
pub struct IndexedSession {
    pub key: SessionKey,
    pub candidate: SessionCandidate,
    /// The files of a `Dir` source (listed for the fingerprint anyway); `None` for an archive,
    /// whose listing would decompress the whole file.
    pub entries: Option<Vec<EntryInfo>>,
    /// Found in the sample dir, not in the data dir.
    pub is_sample: bool,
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
        is_sample: false,
    }))
}

/// The sessions below `dir`, sorted by `relative_path`. One that cannot be read is left out with
/// a log line.
fn index_dir(dir: &Path) -> Result<Vec<IndexedSession>, FormatError> {
    let candidates = list_sessions(dir)?;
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
    Ok(sessions)
}

/// The sessions of the sample dir. It is an extra of the image, so a dir that is missing or
/// cannot be listed never fails the session list.
fn index_samples(dir: &Path) -> Vec<IndexedSession> {
    if !dir.is_dir() {
        return Vec::new();
    }
    let mut sessions = index_dir(dir).unwrap_or_else(|e| {
        tracing::warn!("cannot list the sample sessions in {}: {e}", dir.display());
        Vec::new()
    });
    for session in &mut sessions {
        session.is_sample = true;
    }
    sessions
}

impl SessionIndex {
    /// Lists the sessions below `data_dir` (sorted by `relative_path`), then those of
    /// `sample_dir`, and replaces the index with them. A sample the data dir holds too (same key)
    /// is listed once, as the one of the data dir. A session that cannot be read is left out with
    /// a log line. Blocking: call it from `spawn_blocking`.
    pub fn rebuild(
        &self,
        data_dir: &Path,
        sample_dir: Option<&Path>,
    ) -> Result<Vec<IndexedSession>, ApiError> {
        let mut sessions = index_dir(data_dir).map_err(|e| {
            ApiError::internal(format!(
                "cannot list the sessions of the data directory {}: {e}",
                data_dir.display()
            ))
        })?;
        if let Some(dir) = sample_dir {
            let mut samples = index_samples(dir);
            samples.retain(|sample| sessions.iter().all(|s| s.key != sample.key));
            sessions.append(&mut samples);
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
    pub fn lookup(
        &self,
        data_dir: &Path,
        sample_dir: Option<&Path>,
        key: &SessionKey,
    ) -> Result<SessionCandidate, ApiError> {
        if let Some(candidate) = self.get(key) {
            return Ok(candidate);
        }
        self.rebuild(data_dir, sample_dir)?;
        self.get(key)
            .ok_or_else(|| ApiError::session_not_found(&key.0))
    }
}

/// Format id of the first recorder version; any entry in it adds `old_format`.
const OLD_FORMAT: &str = "rdm-yaml-v1";

/// What `GET /sessions` shows of an ingested cache, read from its `schema.json` and
/// `report.json`.
#[derive(Debug, Clone, PartialEq)]
pub struct IngestedFacts {
    /// The warnings of the report, `old_format` and `unresolved_type`, merged by code and detail.
    pub warnings: Vec<SessionWarning>,
    pub duration_s: f64,
    /// The formats of the topics, sorted, without "" (an entry that could not be read).
    pub formats: Vec<String>,
    pub topic_count: u32,
    /// Whether the report names a `.zst` file (how an archive tells it).
    pub report_has_zst: bool,
    pub has_voxels: bool,
}

/// Adds `count` occurrences of `(code, detail)`: a warning with the same code and detail grows,
/// else a new one is appended.
pub fn merge_warning(warnings: &mut Vec<SessionWarning>, code: &str, detail: &str, count: u32) {
    if count == 0 {
        return;
    }
    match warnings
        .iter_mut()
        .find(|w| w.code == code && w.detail == detail)
    {
        Some(w) => w.count = w.count.saturating_add(count),
        None => warnings.push(SessionWarning {
            code: code.to_owned(),
            count,
            detail: detail.to_owned(),
        }),
    }
}

pub(crate) fn read_json<T: serde::de::DeserializeOwned>(path: &Path) -> Result<T, String> {
    let bytes = std::fs::read(path).map_err(|e| format!("{}: {e}", path.display()))?;
    serde_json::from_slice(&bytes).map_err(|e| format!("{}: {e}", path.display()))
}

fn facts_of(schema: &SessionSchema, report: &IngestReport) -> IngestedFacts {
    let mut warnings = Vec::new();
    for entry in &report.entries {
        for w in &entry.warnings {
            merge_warning(&mut warnings, &w.code, &w.detail, w.count);
        }
    }
    let old = schema
        .topics
        .iter()
        .filter(|t| t.format == OLD_FORMAT)
        .count();
    merge_warning(
        &mut warnings,
        "old_format",
        "",
        u32::try_from(old).unwrap_or(u32::MAX),
    );
    for topic in &schema.topics {
        if topic.resolved_by == ResolvedBy::Unresolved {
            merge_warning(&mut warnings, "unresolved_type", &topic.entry, 1);
        }
    }
    IngestedFacts {
        warnings,
        duration_s: (schema.end_ns - schema.start_ns) as f64 / 1e9,
        formats: schema
            .topics
            .iter()
            .filter(|t| !t.format.is_empty())
            .map(|t| t.format.clone())
            .collect::<BTreeSet<_>>()
            .into_iter()
            .collect(),
        topic_count: u32::try_from(schema.topics.len()).unwrap_or(u32::MAX),
        report_has_zst: report.entries.iter().any(|e| e.file.ends_with(".zst")),
        has_voxels: schema.topics.iter().any(|t| {
            t.fields
                .iter()
                .chain(t.children.iter().flat_map(|c| c.fields.iter()))
                .any(|f| f.role == Some(Role::VoxelStream))
        }),
    }
}

/// The facts of one key with the `meta.json` modification time they were read at.
type CachedFacts = (SystemTime, Arc<IngestedFacts>);

/// `IngestedFacts` per key, kept while the `meta.json` of the key keeps its modification time
/// (a new cache of the key writes a new one), so a `GET /sessions` does not parse every
/// `schema.json` again. Clones share the entries.
#[derive(Debug, Clone, Default)]
pub struct FactsCache {
    map: Arc<Mutex<HashMap<SessionKey, CachedFacts>>>,
    /// How many times the files were parsed (tests).
    parses: Arc<AtomicU64>,
}

impl FactsCache {
    /// The facts of the ingested cache of `key`; `None` (with a log line) when its files cannot
    /// be read. Blocking.
    pub fn get(&self, cache: &CacheDir, key: &SessionKey) -> Option<Arc<IngestedFacts>> {
        let session = cache.session(key);
        let stamp = std::fs::metadata(session.meta_path())
            .and_then(|m| m.modified())
            .ok();
        if let Some(stamp) = stamp
            && let Some((seen, facts)) = self.lock().get(key)
            && *seen == stamp
        {
            return Some(Arc::clone(facts));
        }
        self.parses.fetch_add(1, Ordering::Relaxed);
        let files = read_json::<SessionSchema>(&session.schema_path())
            .and_then(|schema| Ok((schema, read_json::<IngestReport>(&session.report_path())?)));
        let (schema, report) = match files {
            Ok(files) => files,
            Err(e) => {
                tracing::warn!(session = %key.0, "cannot read the cache files: {e}");
                return None;
            }
        };
        let facts = Arc::new(facts_of(&schema, &report));
        if let Some(stamp) = stamp {
            self.lock().insert(key.clone(), (stamp, Arc::clone(&facts)));
        }
        Some(facts)
    }

    /// Forgets the keys that are not in `keys` (sessions gone from the data dir).
    pub fn retain(&self, keys: &BTreeSet<&SessionKey>) {
        self.lock().retain(|k, _| keys.contains(k));
    }

    /// How many times files were parsed.
    pub fn parses(&self) -> u64 {
        self.parses.load(Ordering::Relaxed)
    }

    fn lock(
        &self,
    ) -> std::sync::MutexGuard<'_, HashMap<SessionKey, (SystemTime, Arc<IngestedFacts>)>> {
        self.map.lock().unwrap_or_else(PoisonError::into_inner)
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use rde_ingest::{CacheDir, IngestReport};
    use rde_model::SessionSchema;

    fn write_cache(cache: &CacheDir, key: &SessionKey, end_ns: i64) {
        let session = cache.session(key);
        std::fs::create_dir_all(&session.dir).unwrap();
        let schema = SessionSchema {
            session_key: key.0.clone(),
            start_ns: 0,
            end_ns,
            topics: Vec::new(),
        };
        std::fs::write(session.schema_path(), serde_json::to_vec(&schema).unwrap()).unwrap();
        let report = IngestReport {
            session_key: key.clone(),
            entries: Vec::new(),
            seconds: 0.0,
        };
        std::fs::write(session.report_path(), serde_json::to_vec(&report).unwrap()).unwrap();
        std::fs::write(session.meta_path(), b"{}").unwrap();
    }

    #[test]
    fn second_listing_reuses_cached_summaries() {
        let tmp = tempfile::tempdir().unwrap();
        let cache = CacheDir::new(tmp.path().to_path_buf());
        let key = SessionKey("name-0123456789ab".to_owned());
        write_cache(&cache, &key, 2_000_000_000);
        let facts = FactsCache::default();
        let first = facts.get(&cache, &key).unwrap();
        let second = facts.get(&cache, &key).unwrap();
        assert_eq!(
            facts.parses(),
            1,
            "schema.json parsed once for two listings"
        );
        assert_eq!(first.duration_s, 2.0);
        assert!(Arc::ptr_eq(&first, &second));
        // a new cache of the key (a new meta.json) is read again
        std::thread::sleep(std::time::Duration::from_millis(20));
        write_cache(&cache, &key, 4_000_000_000);
        let meta = std::fs::File::options()
            .write(true)
            .open(cache.session(&key).meta_path())
            .unwrap();
        meta.set_modified(std::time::SystemTime::now() + std::time::Duration::from_secs(5))
            .unwrap();
        assert_eq!(facts.get(&cache, &key).unwrap().duration_s, 4.0);
        assert_eq!(facts.parses(), 2);
    }
}
