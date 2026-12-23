//! `ingest`: one session source to a complete session cache (M1.12).
//!
//! The entries are read in parallel on a rayon pool of `threads` workers. A directory gives one
//! job per picked entry; an archive is streamed once and its main files reach the workers as
//! 1 MiB chunks (`archive.rs`). Each job writes its tables into a work dir of the staging dir;
//! once every entry is read, the session bounds and the session manifest (format v4) decide the
//! timing of every topic, the events and the report, the files move into place and `meta.json` is
//! written last before the staging dir is committed. The manifest is read when it is met, which in
//! an archive is after some entries: it never changes how the records of an entry are read.

use std::collections::HashSet;
use std::io::{self, Read};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::{Arc, Mutex, PoisonError};
use std::time::Instant;

use rde_formats::{
    FormatError, FormatRegistry, MANIFEST_FILE, Manifest, ManifestEntry, PickNote, Source,
    SourceInfo, SourceKind, parse_manifest, pick_entries, pick_notes, read_manifest_bytes,
};
use rde_model::{SessionSchema, SessionWarning, TopicInfo, TopicNote};
use rde_schema::{Registry, ResolvedBy, Semantics, normalize_type_name};
use rde_voxels::VoxelConfig;

use crate::cache::{CACHE_VERSION, CacheDir, INGEST_VERSION, SessionCache, Staging};
use crate::derive::append_derived;
use crate::entry::{EntryOutcome, RunCtx, read_entry};
use crate::error::IngestError;
use crate::events::{EventRow, gap_rows, write_events};
use crate::fingerprint::fingerprint;
use crate::key::{EntryReport, IngestEvent, IngestReport, SessionKey};
use crate::meta::{Meta, RecorderMeta, VoxelSettings, source_path_text};
use crate::report::{add_warning, entry_warnings, unreadable_reason};
use crate::stats::TimingConfig;
use crate::timing::timing_note;
use crate::voxel::{cache_events, coverage_entry, write_coverage};

/// Work dirs of the entry jobs inside the staging dir; removed before the commit.
const WORK_DIR: &str = ".work";

/// A topic whose stamps are this far from the receive times (median) runs on another clock.
const STAMP_OTHER_CLOCK_NS: f64 = 10e9;

/// Reason of the `bad_record` warning of a voxel record whose payload is no byte list.
const UNSTORED_PAYLOAD: &str = "voxel payload is not a byte list";

/// Progress events are sent when the fraction grew by this much.
const PROGRESS_STEP: f64 = 0.01;

/// How an ingest runs.
#[derive(Debug, Clone)]
pub struct IngestOptions {
    /// Memory the ingest may use, in MiB: half of it for the Flattener buffers (drained to row
    /// groups above `memory_budget_mib * 2^20 / (2 * threads)` each), the other half for the
    /// 1 MiB chunks of archive entries in flight.
    pub memory_budget_mib: u64,
    /// Worker threads; 0 = all cores.
    pub threads: usize,
    pub timing: TimingConfig,
    /// What the voxel cache of a voxel entry is built with (the `voxels.*` keys).
    pub voxels: VoxelConfig,
    pub registry: Arc<Registry>,
    pub semantics: Arc<Semantics>,
}

/// Receives the progress of an ingest (the server forwards it to the events WebSocket).
pub trait ProgressSink: Send + Sync {
    fn event(&self, key: &SessionKey, event: IngestEvent);
}

/// `threads`, or the number of cores when it is 0.
pub(crate) fn effective_threads(threads: usize) -> usize {
    if threads > 0 {
        threads
    } else {
        std::thread::available_parallelism().map_or(1, usize::from)
    }
}

/// Progress of one ingest: `Started`, `Progress { fraction }` (non decreasing, bytes read over
/// total bytes) and the events the pipeline sends itself.
pub(crate) struct Progress<'a> {
    sink: &'a dyn ProgressSink,
    key: &'a SessionKey,
    /// Bytes read so far: raw file bytes of a dir, compressed bytes of an archive.
    bytes: Arc<AtomicU64>,
    total: AtomicU64,
    /// No more fractions from `poll` (the second pass over an archive reads bytes again).
    frozen: AtomicBool,
    /// Bytes at which the next fraction is due (fast path of `poll`).
    next_due: AtomicU64,
    last: Mutex<f32>,
}

impl<'a> Progress<'a> {
    fn new(sink: &'a dyn ProgressSink, key: &'a SessionKey) -> Self {
        Self {
            sink,
            key,
            bytes: Arc::new(AtomicU64::new(0)),
            total: AtomicU64::new(0),
            frozen: AtomicBool::new(false),
            next_due: AtomicU64::new(0),
            last: Mutex::new(0.0),
        }
    }

    pub(crate) fn event(&self, event: IngestEvent) {
        self.sink.event(self.key, event);
    }

    /// Sends `Started` and sets the byte count that means 1.0.
    pub(crate) fn started(&self, entries: usize, total_bytes: u64) {
        self.total.store(total_bytes, Ordering::SeqCst);
        self.event(IngestEvent::Started {
            entries: u32::try_from(entries).unwrap_or(u32::MAX),
        });
    }

    /// The counter that readers add their bytes to.
    pub(crate) fn counter(&self) -> Arc<AtomicU64> {
        Arc::clone(&self.bytes)
    }

    pub(crate) fn freeze(&self) {
        self.frozen.store(true, Ordering::SeqCst);
    }

    /// Sends a `Progress` event when the fraction grew by a step since the last one.
    pub(crate) fn poll(&self) {
        let done = self.bytes.load(Ordering::Relaxed);
        if done < self.next_due.load(Ordering::Relaxed) || self.frozen.load(Ordering::Relaxed) {
            return;
        }
        let total = self.total.load(Ordering::Relaxed);
        if total == 0 {
            return;
        }
        let fraction = (done as f64 / total as f64).min(1.0);
        let mut last = self.last.lock().unwrap_or_else(PoisonError::into_inner);
        if fraction >= f64::from(*last) + PROGRESS_STEP && fraction < 1.0 {
            *last = fraction as f32;
            self.event(IngestEvent::Progress { fraction: *last });
        }
        let due = (f64::from(*last) + PROGRESS_STEP) * total as f64;
        self.next_due.store(due as u64, Ordering::Relaxed);
    }

    /// The last fraction, 1.0.
    fn finish(&self) {
        let mut last = self.last.lock().unwrap_or_else(PoisonError::into_inner);
        *last = 1.0;
        self.event(IngestEvent::Progress { fraction: 1.0 });
    }
}

/// Counts the bytes read from a file into the progress counter.
pub(crate) struct CountingReader {
    inner: Box<dyn Read + Send>,
    bytes: Arc<AtomicU64>,
}

impl CountingReader {
    pub(crate) fn new(inner: Box<dyn Read + Send>, bytes: Arc<AtomicU64>) -> Self {
        Self { inner, bytes }
    }
}

impl Read for CountingReader {
    fn read(&mut self, buf: &mut [u8]) -> io::Result<usize> {
        let n = self.inner.read(buf)?;
        self.bytes.fetch_add(n as u64, Ordering::Relaxed);
        Ok(n)
    }
}

/// The entries a source gave, before the session bounds are known.
pub(crate) struct Collected {
    /// One per picked entry, sorted by entry name.
    pub outcomes: Vec<EntryOutcome>,
    pub notes: Vec<PickNote>,
    /// `manifest.yaml`, `None` when the session has none (or it is in the damaged part).
    pub manifest: Option<Result<Manifest, FormatError>>,
    /// Damage that ended the reading of an archive early (None for a folder session).
    pub damage: Option<ArchiveDamage>,
}

/// A cut or damaged `.tar.xz`: the entries before it were read, the rest was not.
pub(crate) struct ArchiveDamage {
    /// Detail of the `archive_damaged` warning: the first file not read.
    pub detail: String,
    /// Entry name and path of the file the damage cut, None when it fell between files.
    pub entry: Option<(String, String)>,
}

/// Hands out unique work dirs below `<staging>/.work/`.
pub(crate) struct WorkDirs {
    root: PathBuf,
    next: AtomicU64,
}

impl WorkDirs {
    pub(crate) fn next(&self) -> SessionCache {
        let n = self.next.fetch_add(1, Ordering::Relaxed);
        SessionCache {
            dir: self.root.join(n.to_string()),
        }
    }
}

/// Collects the results of the jobs of one source and remembers the first failure, so the
/// jobs that have not started yet can be skipped.
#[derive(Default)]
pub(crate) struct Results {
    items: Mutex<Vec<Result<EntryOutcome, IngestError>>>,
    failed: AtomicBool,
}

impl Results {
    pub(crate) fn failed(&self) -> bool {
        self.failed.load(Ordering::SeqCst)
    }

    pub(crate) fn push(&self, result: Result<EntryOutcome, IngestError>) {
        if result.is_err() {
            self.failed.store(true, Ordering::SeqCst);
        }
        self.items
            .lock()
            .unwrap_or_else(PoisonError::into_inner)
            .push(result);
    }

    /// The outcomes, or the first error.
    pub(crate) fn into_outcomes(self) -> Result<Vec<EntryOutcome>, IngestError> {
        self.items
            .into_inner()
            .unwrap_or_else(PoisonError::into_inner)
            .into_iter()
            .collect()
    }
}

/// Ingests `source` into `cache`: on success the cache of the session is complete and replaces
/// any earlier one of the same key, and the caches of earlier versions of the same source are
/// removed (`CacheDir::remove_superseded`); on failure nothing of the run is left but
/// `<key>.failed.json`.
pub fn ingest(
    source: &dyn Source,
    cache: &CacheDir,
    opts: &IngestOptions,
    progress: &dyn ProgressSink,
) -> Result<IngestReport, IngestError> {
    let started = Started {
        instant: Instant::now(),
        at: now_rfc3339(),
    };
    let fingerprint = fingerprint(source)?;
    let key = SessionKey::new(&source.info().name, &fingerprint);
    let result = cache
        .begin(&key)
        .and_then(|staging| run(source, staging, &key, &fingerprint, opts, progress, started));
    match result {
        Ok(report) => {
            // Caches of earlier versions of this session are replaced by this one; failing to
            // remove them does not undo the ingest.
            let source_path = source_path_text(&source.info().path);
            if let Err(e) = cache.remove_superseded(&key, &source_path) {
                tracing::warn!("cannot remove the older caches of {}: {e}", key.0);
            }
            progress.event(&key, IngestEvent::Finished { ok: true });
            Ok(report)
        }
        Err(error) => {
            if let Err(e) = cache.write_failed(&key, error.code(), &error.to_string()) {
                tracing::warn!("cannot record the failed ingest of {}: {e}", key.0);
            }
            progress.event(&key, IngestEvent::Finished { ok: false });
            Err(error)
        }
    }
}

/// When an ingest started: for its duration and for `Meta::fingerprinted_at`.
struct Started {
    instant: Instant,
    at: String,
}

/// The current time, RFC 3339 UTC with nanoseconds, as `meta.json` stores it.
fn now_rfc3339() -> String {
    chrono::Utc::now().to_rfc3339_opts(chrono::SecondsFormat::Nanos, true)
}

fn run(
    source: &dyn Source,
    staging: Staging,
    key: &SessionKey,
    fingerprint: &str,
    opts: &IngestOptions,
    sink: &dyn ProgressSink,
    started: Started,
) -> Result<IngestReport, IngestError> {
    let threads = effective_threads(opts.threads);
    let pool = rayon::ThreadPoolBuilder::new()
        .num_threads(threads)
        .thread_name(|i| format!("rde-ingest-{i}"))
        .build()
        .map_err(|e| IngestError::Internal(format!("thread pool: {e}")))?;
    let budget_bytes = opts.memory_budget_mib.saturating_mul(1 << 20);
    let threads_u64 = threads as u64;
    let drain_bytes = usize::try_from(budget_bytes / (2 * threads_u64)).unwrap_or(usize::MAX);
    let progress = Progress::new(sink, key);
    let formats = FormatRegistry::with_defaults();
    let ctx = RunCtx {
        registry: &opts.registry,
        semantics: &opts.semantics,
        formats: &formats,
        voxels: &opts.voxels,
        drain_bytes,
        progress: &progress,
    };
    let work = WorkDirs {
        root: staging.cache.dir.join(WORK_DIR),
        next: AtomicU64::new(0),
    };
    let collected = match source.info().kind {
        SourceKind::Dir => read_dir_source(source, &ctx, &pool, &work)?,
        SourceKind::TarXz => {
            // Chunks of archive entries in flight: the other half of the budget. Besides the
            // channel being filled, each busy worker's channel can be full, so the half is split
            // over threads + 1 channels, at least one 1 MiB chunk each.
            let capacity = usize::try_from(opts.memory_budget_mib / (2 * (threads_u64 + 1)))
                .unwrap_or(usize::MAX);
            crate::archive::read_archive(source, &ctx, &pool, &work, capacity.max(1))?
        }
    };
    finalize(
        source.info(),
        staging,
        key,
        fingerprint,
        opts,
        &progress,
        collected,
        &work.root,
        started,
    )
}

/// Dir sources: `pick_entries`, then one job per picked entry.
fn read_dir_source(
    source: &dyn Source,
    ctx: &RunCtx<'_>,
    pool: &rayon::ThreadPool,
    work: &WorkDirs,
) -> Result<Collected, IngestError> {
    let all = source.entries()?;
    let picked = pick_entries(&all);
    let notes = pick_notes(&all);
    let manifest = match all.iter().find(|e| e.path == MANIFEST_FILE) {
        Some(entry) => {
            let bytes = source
                .open(entry)
                .and_then(|mut raw| Ok(read_manifest_bytes(&mut raw)?))?;
            Some(parse_manifest(&bytes))
        }
        None => None,
    };
    ctx.progress
        .started(picked.len(), picked.iter().map(|e| e.size_bytes).sum());
    let results = Results::default();
    pool.in_place_scope(|scope| {
        for entry in &picked {
            let results = &results;
            scope.spawn(move |_| {
                if results.failed() {
                    return;
                }
                let result = source
                    .open(entry)
                    .map_err(IngestError::from)
                    .and_then(|raw| {
                        let raw = CountingReader::new(raw, ctx.progress.counter());
                        read_entry(entry, Box::new(raw), ctx, work.next())
                    });
                results.push(result);
            });
        }
    });
    let mut outcomes = results.into_outcomes()?;
    outcomes.sort_by(|a, b| a.info.entry_name.cmp(&b.info.entry_name));
    Ok(Collected {
        outcomes,
        notes,
        manifest,
        damage: None,
    })
}

/// Applies the manifest record of an entry to its finished topic. The data decided the type: the
/// manifest confirms it, names it when no type fitted, or gets the note `manifest_type_differs`.
fn apply_manifest(topic: &mut TopicInfo, entry: &ManifestEntry) {
    if let Some(filter_period_s) = entry.filter_period_s {
        topic.notes.push(TopicNote {
            code: "recorder_filter_period".to_string(),
            params: serde_json::json!({ "filter_period_s": filter_period_s }),
        });
    }
    let manifest_type = normalize_type_name(&entry.full_type);
    match &topic.full_type {
        Some(resolved) if *resolved != manifest_type => topic.notes.push(TopicNote {
            code: "manifest_type_differs".to_string(),
            params: serde_json::json!({
                "manifest_type": manifest_type,
                "resolved_type": resolved,
            }),
        }),
        Some(_) => {
            // the type is no longer a guess from the fields
            topic.notes.retain(|note| note.code != "type_by_field_set");
            topic.resolved_by = ResolvedBy::Manifest;
        }
        None => {
            topic.short_type = manifest_type.rsplit('/').next().map(str::to_string);
            topic.full_type = Some(manifest_type);
            topic.resolved_by = ResolvedBy::Manifest;
        }
    }
}

/// Median of the offsets in nanoseconds.
fn median(values: &mut [u64]) -> Option<f64> {
    if values.is_empty() {
        return None;
    }
    values.sort_unstable();
    let n = values.len();
    Some(if n % 2 == 1 {
        values[n / 2] as f64
    } else {
        (values[n / 2 - 1] as f64 + values[n / 2] as f64) / 2.0
    })
}

/// Moves every file below `from` to the same relative path below `to`. A file that exists
/// already is an error: two entries would share a table name.
fn move_tree(from: &Path, to: &Path) -> Result<(), IngestError> {
    let items = match std::fs::read_dir(from) {
        Ok(items) => items,
        Err(e) if e.kind() == io::ErrorKind::NotFound => return Ok(()),
        Err(e) => return Err(e.into()),
    };
    for item in items {
        let item = item?;
        let target = to.join(item.file_name());
        if item.file_type()?.is_dir() {
            std::fs::create_dir_all(&target)?;
            move_tree(&item.path(), &target)?;
        } else {
            if target.exists() {
                return Err(IngestError::Internal(format!(
                    "two entries write {}",
                    target.display()
                )));
            }
            std::fs::rename(item.path(), &target)?;
        }
    }
    Ok(())
}

fn write_json(path: &Path, value: &impl serde::Serialize) -> Result<(), IngestError> {
    let bytes = serde_json::to_vec_pretty(value)
        .map_err(|e| IngestError::Internal(format!("json of {}: {e}", path.display())))?;
    std::fs::write(path, bytes)?;
    Ok(())
}

#[allow(clippy::too_many_arguments)]
fn finalize(
    info: &SourceInfo,
    staging: Staging,
    key: &SessionKey,
    fingerprint: &str,
    opts: &IngestOptions,
    progress: &Progress<'_>,
    collected: Collected,
    work_root: &Path,
    started: Started,
) -> Result<IngestReport, IngestError> {
    let Collected {
        outcomes,
        notes,
        manifest,
        damage,
    } = collected;
    let (manifest, manifest_error) = match manifest {
        Some(Ok(manifest)) => (Some(manifest), None),
        Some(Err(error)) => (None, Some(error)),
        None => (None, None),
    };

    // Session bounds: the earliest header start or first receive time, the latest last receive
    // time.
    let starts = outcomes
        .iter()
        .flat_map(|o| [o.header_start_ns, o.topic.first_ns])
        .flatten();
    let start_ns = starts.min().unwrap_or(0);
    let end_ns = outcomes
        .iter()
        .filter_map(|o| o.topic.last_ns)
        .max()
        .unwrap_or(start_ns);

    let mut topics = Vec::new();
    let mut reports = Vec::new();
    let mut events: Vec<EventRow> = Vec::new();
    let mut has_voxels = false;
    let entries: HashSet<String> = outcomes.iter().map(|o| o.info.entry_name.clone()).collect();
    for outcome in outcomes {
        let entry = outcome.info.entry_name.clone();
        let recorded = manifest
            .as_ref()
            .and_then(|m| m.entries.iter().find(|e| e.name == entry));
        let stats = outcome.stats.finish_with_hints(
            opts.semantics.timing_rule(&entry),
            recorded.is_some_and(|e| e.transient_local || e.last_message_only),
            &opts.timing,
            end_ns,
        );
        let mut topic = outcome.topic;
        topic.format = outcome.format.clone();
        topic.count = stats.count;
        topic.rate_hz = stats.rate_hz;
        topic.first_ns = stats.first_ns;
        topic.last_ns = stats.last_ns;
        topic.timing = stats.timing.clone();
        topic.notes.push(timing_note(&stats.timing));
        let mut offsets = outcome.stamp_offsets;
        if let Some(offset) = median(&mut offsets)
            && offset > STAMP_OTHER_CLOCK_NS
        {
            topic.notes.push(TopicNote {
                code: "stamp_other_clock".to_string(),
                params: serde_json::json!({ "median_offset_s": offset / 1e9 }),
            });
        }

        topic.notes.extend(outcome.extractor.notes());
        events.extend(outcome.extractor.finish(end_ns));
        events.extend(gap_rows(&entry, &stats.gaps));

        let mut warnings: Vec<SessionWarning> = entry_warnings(&outcome.read, &notes, &entry);
        if outcome.cut_tail_dropped {
            add_warning(&mut warnings, "cut_tail", "", 1);
        }
        // The row is kept, its voxel payload is not: `bad_record` with the row in place of the
        // record index and no line (the format layer read the record fine).
        for row in &outcome.unstored_payload_rows {
            add_warning(
                &mut warnings,
                "bad_record",
                &format!("{row}::{UNSTORED_PAYLOAD}"),
                1,
            );
        }
        add_warning(
            &mut warnings,
            "clock_backwards",
            "",
            u32::try_from(stats.backwards_steps).unwrap_or(u32::MAX),
        );
        if let Some(history) = outcome.voxel {
            for detail in &history.breaks {
                add_warning(&mut warnings, "voxel_history_break", detail, 1);
            }
            events.extend(history.events);
            has_voxels = true;
        }
        let mut derived = None;
        match outcome.voxel_cache {
            Some(Ok(built)) => {
                events.extend(cache_events(&entry, &built));
                for edge in &built.levels_left_out {
                    add_warning(&mut warnings, "voxel_level_left_out", &edge.to_string(), 1);
                }
                // A recorded entry of that name keeps its table.
                if !entries.contains(&coverage_entry(&entry)) {
                    derived = Some(write_coverage(
                        &outcome.work,
                        &entry,
                        &built.coverage,
                        end_ns,
                    )?);
                }
            }
            Some(Err(e)) => {
                add_warning(&mut warnings, "voxel_cache_failed", &e.to_string(), 1);
            }
            None => {}
        }

        append_derived(
            &outcome.work.table_path(&entry),
            &mut topic,
            &opts.semantics,
        )?;
        if let Some(recorded) = recorded {
            apply_manifest(&mut topic, recorded);
        }
        move_tree(&outcome.work.dir, &staging.cache.dir)?;
        topics.push(topic);
        topics.extend(derived);
        reports.push(EntryReport {
            entry,
            file: outcome.info.path.clone(),
            format: outcome.format,
            records: stats.count,
            warnings,
        });
    }
    // Sorted by entry name, the coverage tables too.
    topics.sort_by(|a, b| a.entry.cmp(&b.entry));
    // A manifest that cannot be used is a warning of the session, in a report row of its own: the
    // name is reserved, so no topic has it.
    if let Some(error) = manifest_error {
        let mut warnings = Vec::new();
        add_warning(
            &mut warnings,
            "manifest_unreadable",
            &unreadable_reason(&error),
            1,
        );
        reports.push(EntryReport {
            entry: "manifest".to_string(),
            file: MANIFEST_FILE.to_string(),
            format: String::new(),
            records: 0,
            warnings,
        });
    }
    // The damage of an archive is a warning of the session, in a report row of its own (the file
    // it cut, or the archive when it fell between files) with no records.
    if let Some(damage) = damage {
        let (entry, file) = damage
            .entry
            .unwrap_or_else(|| (info.name.clone(), String::new()));
        let mut warnings = Vec::new();
        add_warning(&mut warnings, "archive_damaged", &damage.detail, 1);
        reports.push(EntryReport {
            entry,
            file,
            format: String::new(),
            records: 0,
            warnings,
        });
    }
    match std::fs::remove_dir_all(work_root) {
        Ok(()) => {}
        Err(e) if e.kind() == io::ErrorKind::NotFound => {}
        Err(e) => return Err(e.into()),
    }

    for report in &reports {
        progress.event(IngestEvent::EntryDone {
            entry: report.entry.clone(),
            records: report.records,
        });
        for warning in &report.warnings {
            progress.event(IngestEvent::Warning {
                entry: report.entry.clone(),
                warning: warning.clone(),
            });
        }
    }

    let cache = &staging.cache;
    write_events(&cache.events_path(), &events)?;
    write_json(
        &cache.schema_path(),
        &SessionSchema {
            session_key: key.0.clone(),
            start_ns,
            end_ns,
            topics,
        },
    )?;
    let report = IngestReport {
        session_key: key.clone(),
        entries: reports,
        seconds: started.instant.elapsed().as_secs_f64(),
    };
    write_json(&cache.report_path(), &report)?;
    write_json(
        &cache.meta_path(),
        &Meta {
            cache_version: CACHE_VERSION,
            ingest_version: INGEST_VERSION,
            session_name: info.name.clone(),
            source_path: source_path_text(&info.path),
            source_kind: info.kind,
            fingerprint: fingerprint.to_string(),
            fingerprinted_at: started.at,
            ingested_at: now_rfc3339(),
            start_ns,
            end_ns,
            timing: Some(opts.timing),
            voxels: has_voxels.then(|| VoxelSettings::from(&opts.voxels)),
            recorder: manifest.as_ref().map(RecorderMeta::from),
        },
    )?;
    staging.commit()?;
    progress.finish();
    Ok(report)
}
