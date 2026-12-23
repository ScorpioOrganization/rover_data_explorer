//! One entry of a session: its records go through type resolution, the Flattener, the
//! statistics, the event extractor and the voxel sink into the table files of the entry.

use std::collections::BTreeSet;
use std::fs::File;
use std::io::{BufWriter, Read, Write};

use arrow::array::{Array, Int64Array};
use arrow::record_batch::RecordBatch;
use rde_formats::{
    EntryInfo, FileHeader, FormatError, FormatRegistry, FormatWarning, RawRecord, RdmYamlV4,
    ReadReport, RecordFormat, RecordSink, Value, read_entry_from,
};
use rde_model::{Flattener, TopicInfo, leaf_paths};
use rde_schema::{Registry, Resolution, ResolvedBy, Semantics};
use rde_voxels::{BuildReport, VoxelConfig, VoxelError};

use crate::cache::SessionCache;
use crate::error::IngestError;
use crate::events::EventExtractor;
use crate::parquet_out::TableWriters;
use crate::pipeline::Progress;
use crate::stats::EntryStats;
use crate::voxel::{VoxelHistory, VoxelSink, build_cache, voxel_field};

/// What every entry of one ingest shares.
pub(crate) struct RunCtx<'a> {
    pub registry: &'a Registry,
    pub semantics: &'a Semantics,
    pub formats: &'a FormatRegistry,
    /// What the voxel caches are built with.
    pub voxels: &'a VoxelConfig,
    /// A Flattener holding more than this many bytes is drained to its table files.
    pub drain_bytes: usize,
    pub progress: &'a Progress<'a>,
}

/// What reading one entry gave; the pipeline finishes it once the session bounds are known.
pub(crate) struct EntryOutcome {
    /// The file that was read.
    pub info: EntryInfo,
    /// Where its table and voxel files are (a work dir inside the staging dir).
    pub work: SessionCache,
    /// The read result; `Err` when the entry could not be read (`unreadable_entry`).
    pub read: Result<ReadReport, FormatError>,
    /// `FormatId` of the file, empty when it could not be read.
    pub format: String,
    pub header_start_ns: Option<i64>,
    /// The Flattener's topic, with the placeholders the pipeline overwrites (M1.9).
    pub topic: TopicInfo,
    pub stats: EntryStats,
    pub extractor: EventExtractor,
    /// `|stamp_ns - t_ns|` of every row that has a stamp.
    pub stamp_offsets: Vec<u64>,
    /// The last record of the file was dropped because it misses a field of its type
    /// (`cut_tail`): any leaf from format v4 on, before it a top level field of a single record.
    pub cut_tail_dropped: bool,
    pub voxel: Option<VoxelHistory>,
    /// The voxel cache of a voxel entry, or why it could not be written.
    pub voxel_cache: Option<Result<BuildReport, VoxelError>>,
    /// Rows of a voxel entry whose payload is no byte list, so it was not stored (its
    /// `data_offset`/`data_len` are null).
    pub unstored_payload_rows: Vec<u64>,
}

/// Reads one entry file from `raw` into the files below `work`. An entry that cannot be read is
/// an `Ok` outcome with an `Err` read result; I/O errors and failures to write the cache are
/// errors of the ingest.
pub(crate) fn read_entry(
    info: &EntryInfo,
    raw: Box<dyn Read + Send>,
    ctx: &RunCtx<'_>,
    work: SessionCache,
) -> Result<EntryOutcome, IngestError> {
    let mut sink = EntrySink::new(&info.entry_name, ctx, work.clone());
    let result = read_entry_from(info, raw, ctx.formats, &mut sink);
    if let Some(error) = sink.error.take() {
        return Err(error);
    }
    let (format, read) = match result {
        Ok((format, report)) => (format.0.to_string(), Ok(report)),
        // The disk or the archive stream failed, not the data of this entry.
        Err(FormatError::Io(e)) => return Err(FormatError::Io(e).into()),
        Err(e) => (String::new(), Err(e)),
    };
    let header_start_ns = sink.header.as_ref().map(|h| h.start_ns);
    let done = sink.finish(&read)?;
    Ok(EntryOutcome {
        info: info.clone(),
        work,
        read,
        format,
        header_start_ns,
        topic: done.topic,
        stats: done.stats,
        extractor: done.extractor,
        stamp_offsets: done.stamp_offsets,
        cut_tail_dropped: done.cut_tail_dropped,
        voxel: done.voxel,
        voxel_cache: done.voxel_cache,
        unstored_payload_rows: done.unstored_payload_rows,
    })
}

/// The observed paths of the records (union of `leaf_paths`); a plain path `f` is left out when
/// some record has elements under `f[].`, so a list that was empty in one record does not hide
/// its type.
fn observed_paths(records: &[RawRecord]) -> Vec<String> {
    let mut paths = BTreeSet::new();
    for record in records {
        paths.extend(leaf_paths(&record.value));
    }
    let arrays: BTreeSet<String> = paths
        .iter()
        .filter_map(|p| p.split_once("[].").map(|(a, _)| a.to_string()))
        .collect();
    paths.into_iter().filter(|p| !arrays.contains(p)).collect()
}

/// The Flattener of an entry whose type is decided.
struct Ready {
    resolution: Resolution,
    flattener: Flattener,
    extractor: EventExtractor,
}

enum Phase {
    /// No header type the registry knows: records wait until `INFER_ROWS` of them, or the end
    /// of the file, decide the type.
    Pending(Vec<RawRecord>),
    Ready(Box<Ready>),
}

struct Finished {
    topic: TopicInfo,
    stats: EntryStats,
    extractor: EventExtractor,
    stamp_offsets: Vec<u64>,
    cut_tail_dropped: bool,
    voxel: Option<VoxelHistory>,
    voxel_cache: Option<Result<BuildReport, VoxelError>>,
    unstored_payload_rows: Vec<u64>,
}

struct EntrySink<'c, 'a> {
    entry: String,
    ctx: &'c RunCtx<'a>,
    work: SessionCache,
    header: Option<FileHeader>,
    phase: Phase,
    /// The latest record; released when the next one arrives, so the last record of the file
    /// can still be dropped by the single record rule.
    held: Option<RawRecord>,
    /// Records with a message (`Map`) released before the held one.
    released_maps: u64,
    /// Leaf paths of the first of them.
    first_paths: Option<Vec<String>>,
    stats: EntryStats,
    /// Set once the type is decided and has a voxel field.
    voxel: Option<VoxelSink<BufWriter<File>>>,
    voxel_field: Option<String>,
    history: Option<VoxelHistory>,
    tables: TableWriters,
    stamp_offsets: Vec<u64>,
    /// Records fed to the Flattener so far: the row of the next one.
    rows: u64,
    unstored_payload_rows: Vec<u64>,
    /// The first failure; `RecordSink` cannot return one, so it is kept and reported after the
    /// read.
    error: Option<IngestError>,
}

impl<'c, 'a> EntrySink<'c, 'a> {
    fn new(entry: &str, ctx: &'c RunCtx<'a>, work: SessionCache) -> Self {
        Self {
            entry: entry.to_string(),
            ctx,
            tables: TableWriters::new(work.clone()),
            work,
            header: None,
            phase: Phase::Pending(Vec::new()),
            held: None,
            released_maps: 0,
            first_paths: None,
            stats: EntryStats::new(),
            voxel: None,
            voxel_field: None,
            history: None,
            stamp_offsets: Vec::new(),
            rows: 0,
            unstored_payload_rows: Vec::new(),
            error: None,
        }
    }

    fn hint(&self) -> Option<&'a str> {
        self.ctx.semantics.entry_type_hint(&self.entry)
    }

    fn header_type(&self) -> Option<&str> {
        self.header.as_ref().and_then(|h| h.type_name.as_deref())
    }

    /// The type from the records: field set match (header short name first). No message record
    /// at all leaves the entry unresolved instead of matching a type without fields.
    fn resolve_from(&self, records: &[RawRecord]) -> Resolution {
        let paths = observed_paths(records);
        if paths.is_empty() {
            return Resolution {
                full_type: None,
                how: ResolvedBy::Unresolved,
            };
        }
        self.ctx
            .registry
            .resolve_hinted(None, self.header_type(), &paths, self.hint())
    }

    /// The type is decided: set up the voxel sink, the Flattener and the event extractor, then
    /// feed the records that waited for it.
    fn become_ready(
        &mut self,
        resolution: Resolution,
        waiting: Vec<RawRecord>,
    ) -> Result<(), IngestError> {
        let known = resolution
            .full_type
            .as_deref()
            .filter(|t| self.ctx.registry.get(t).is_some());
        if let Some(full_type) = known
            && let Some(field) = voxel_field(
                self.ctx.registry,
                self.ctx.semantics,
                &self.entry,
                full_type,
            )
        {
            let path = self.work.voxel_updates_path(&self.entry);
            if let Some(parent) = path.parent() {
                std::fs::create_dir_all(parent)?;
            }
            self.voxel = Some(VoxelSink::new(BufWriter::new(File::create(&path)?), &field));
            self.voxel_field = Some(field);
            self.history = Some(VoxelHistory::default());
        }
        // The extractor needs the fields of every table before the first batch is drained: a
        // probe Flattener plans them (from the same first records when the type is unknown).
        let mut probe = Flattener::new(
            &self.entry,
            resolution.clone(),
            self.ctx.registry,
            self.ctx.semantics,
        );
        if known.is_none() {
            for record in waiting.iter().take(Flattener::INFER_ROWS) {
                probe.push(record);
            }
        }
        let planned = probe.finish().topic;
        let flattener = Flattener::new(
            &self.entry,
            resolution.clone(),
            self.ctx.registry,
            self.ctx.semantics,
        );
        self.phase = Phase::Ready(Box::new(Ready {
            resolution,
            flattener,
            extractor: EventExtractor::new(&self.entry, &planned.fields)
                .with_children(&planned.children),
        }));
        for mut record in waiting {
            if let Some(voxel) = &mut self.voxel {
                voxel.take_payload(&mut record)?;
            }
            self.feed(record)?;
        }
        Ok(())
    }

    fn resolve_pending(&mut self) -> Result<(), IngestError> {
        let Phase::Pending(records) = &mut self.phase else {
            return Ok(());
        };
        let records = std::mem::take(records);
        let resolution = self.resolve_from(&records);
        self.become_ready(resolution, records)
    }

    /// A record leaves the hold: it is kept.
    fn release(&mut self, record: RawRecord) -> Result<(), IngestError> {
        if matches!(record.value, Value::Map(_)) {
            self.released_maps += 1;
            if self.first_paths.is_none() {
                self.first_paths = Some(self.written_paths(&record.value));
            }
        }
        match &mut self.phase {
            Phase::Pending(records) => {
                records.push(record);
                if records.len() >= Flattener::INFER_ROWS {
                    self.resolve_pending()?;
                }
                Ok(())
            }
            Phase::Ready(_) => self.feed(record),
        }
    }

    /// A kept record with its type decided goes to the statistics, the voxel history and the
    /// Flattener; a full Flattener is drained.
    fn feed(&mut self, record: RawRecord) -> Result<(), IngestError> {
        let Phase::Ready(ready) = &mut self.phase else {
            return Err(IngestError::Internal("record fed before its type".into()));
        };
        self.stats.push(record.recv_ns, &record.value);
        if let Some(history) = &mut self.history {
            history.observe(&self.entry, &record);
        }
        // `take_payload` left the payload in place: it is no byte list and cannot be stored
        // as recorded.
        if let Some(field) = &self.voxel_field
            && record.value.get(field).is_some()
        {
            self.unstored_payload_rows.push(self.rows);
        }
        self.rows += 1;
        ready.flattener.push(&record);
        drop(record);
        if ready.flattener.buffered_bytes() > self.ctx.drain_bytes {
            for (table, batch) in ready.flattener.drain() {
                write_batch(
                    &self.entry,
                    &mut ready.extractor,
                    &mut self.stamp_offsets,
                    &mut self.tables,
                    &table,
                    &batch,
                )?;
            }
        }
        Ok(())
    }

    fn on_record(&mut self, mut record: RawRecord) -> Result<(), IngestError> {
        if let Some(previous) = self.held.take() {
            self.release(previous)?;
        }
        if let Some(voxel) = &mut self.voxel {
            voxel.take_payload(&mut record)?;
        }
        self.held = Some(record);
        self.ctx.progress.poll();
        Ok(())
    }

    /// The type of the entry, decided from the waiting records and `last` when it is still open.
    fn type_with(&self, last: &RawRecord) -> Option<String> {
        match &self.phase {
            Phase::Ready(ready) => ready.resolution.full_type.clone(),
            Phase::Pending(records) => {
                let mut all = records.clone();
                all.push(last.clone());
                self.resolve_from(&all).full_type
            }
        }
    }

    /// Leaf paths of a record as it was written: the payload field of a voxel entry is there again
    /// instead of the offset that replaced it.
    fn written_paths(&self, value: &Value) -> Vec<String> {
        let mut paths = leaf_paths(value);
        if let Some(field) = &self.voxel_field
            && value.get("data_offset").is_some()
        {
            paths.retain(|p| p != "data_offset" && p != "data_len");
            paths.push(field.clone());
        }
        paths
    }

    /// `last` lacks a leaf of the resolved type because it was cut. Not when it has a path the
    /// type does not know (then the type is another one of the same short name), and not for a
    /// leaf the first record of the file lacks too: only the last record can be cut, so the
    /// recorder's definition of the type does not have that leaf.
    fn misses_leaf(&self, last: &RawRecord) -> bool {
        let registry = self.ctx.registry;
        let Some(ty) = self.type_with(last) else {
            return false;
        };
        let Some(leaves) = registry.leaf_paths(&ty) else {
            return false;
        };
        let present = self.written_paths(&last.value);
        let known = |path: &String| {
            let element = format!("{path}[].");
            leaves.iter().any(|l| l == path || l.starts_with(&element))
        };
        if !present.iter().all(known) {
            return false;
        }
        let mut missing = registry.missing_leaf_paths(&ty, &present);
        if let Some(first) = &self.first_paths {
            let never_written = registry.missing_leaf_paths(&ty, first);
            missing.retain(|leaf| !never_written.contains(leaf));
        }
        !missing.is_empty()
    }

    /// The resolved type of the entry has a top level field `last` lacks (the payload field of
    /// a voxel entry counts as present when its offset replaced it).
    fn misses_top_level_field(&self, last: &RawRecord) -> bool {
        let ty = self.type_with(last);
        let Some(ty) = ty.as_deref().and_then(|t| self.ctx.registry.get(t)) else {
            return false;
        };
        let Value::Map(fields) = &last.value else {
            return false;
        };
        let has = |name: &str| fields.iter().any(|(n, _)| n == name);
        ty.fields.iter().any(|f| {
            let voxel_payload = self.voxel_field.as_deref() == Some(f.name.as_str());
            !has(&f.name) && !(voxel_payload && has("data_offset"))
        })
    }

    fn finish(mut self, read: &Result<ReadReport, FormatError>) -> Result<Finished, IngestError> {
        let mut cut_tail_dropped = false;
        let mut truncate_voxels_at = None;
        if let Some(last) = self.held.take() {
            // The format layer kept a last record that had no message record before it (a
            // single record file, decision 0015): it is cut when its type has a top level
            // field it lacks. From format v4 on every last record is compared with its type,
            // leaf by leaf (decision 0015).
            let kept = matches!(last.value, Value::Map(_))
                && read.as_ref().is_ok_and(|report| {
                    !report
                        .warnings
                        .iter()
                        .any(|w| matches!(w, FormatWarning::CutTail { .. }))
                });
            let v4 = self
                .header
                .as_ref()
                .is_some_and(|h| h.format == RdmYamlV4.id());
            let cut = if v4 {
                kept && self.misses_leaf(&last)
            } else {
                kept && self.released_maps == 0 && self.misses_top_level_field(&last)
            };
            if cut {
                cut_tail_dropped = true;
                if let Some(Value::UInt(offset)) = last.value.get("data_offset") {
                    truncate_voxels_at = Some(*offset);
                }
            } else {
                self.release(last)?;
            }
        }
        self.resolve_pending()?;
        let Phase::Ready(ready) = std::mem::replace(&mut self.phase, Phase::Pending(Vec::new()))
        else {
            return Err(IngestError::Internal(
                "entry without a type decision".into(),
            ));
        };
        let Ready {
            flattener,
            mut extractor,
            ..
        } = *ready;
        let output = flattener.finish();
        for (table, batch) in &output.tables {
            write_batch(
                &self.entry,
                &mut extractor,
                &mut self.stamp_offsets,
                &mut self.tables,
                table,
                batch,
            )?;
        }
        self.tables.close()?;
        let mut voxel_cache = None;
        if let Some(voxel) = self.voxel.take() {
            let mut out = voxel.into_inner();
            out.flush()?;
            let file = out.into_inner().map_err(|e| e.into_error())?;
            if let Some(offset) = truncate_voxels_at {
                // The dropped record's payload was the last one written.
                file.set_len(offset)?;
            }
            // The table is closed and `updates.bin` has its final length.
            voxel_cache = Some(build_cache(&self.work, &self.entry, self.ctx.voxels));
        }
        self.ctx.progress.poll();
        Ok(Finished {
            topic: output.topic,
            stats: self.stats,
            extractor,
            stamp_offsets: self.stamp_offsets,
            cut_tail_dropped,
            voxel: self.history,
            voxel_cache,
            unstored_payload_rows: self.unstored_payload_rows,
        })
    }
}

impl RecordSink for EntrySink<'_, '_> {
    fn header(&mut self, header: FileHeader) {
        let type_name = header.type_name.clone();
        self.header = Some(header);
        if self.error.is_some() {
            return;
        }
        // A header type the registry knows decides at once; nothing is buffered.
        if let Some(type_name) = type_name {
            let resolution =
                self.ctx
                    .registry
                    .resolve_hinted(None, Some(&type_name), &[], self.hint());
            if resolution.how == ResolvedBy::HeaderName
                && let Err(e) = self.become_ready(resolution, Vec::new())
            {
                self.error = Some(e);
            }
        }
    }

    fn record(&mut self, record: RawRecord) {
        if self.error.is_some() {
            return;
        }
        if let Err(e) = self.on_record(record) {
            self.error = Some(e);
        }
    }
}

/// One batch of a table of the entry: it also feeds the event extractor, the main table the
/// stamp offsets too.
fn write_batch(
    entry: &str,
    extractor: &mut EventExtractor,
    stamp_offsets: &mut Vec<u64>,
    tables: &mut TableWriters,
    table: &str,
    batch: &RecordBatch,
) -> Result<(), IngestError> {
    if table == entry {
        extractor.consume(batch);
        let column = |name: &str| {
            batch
                .column_by_name(name)
                .and_then(|c| c.as_any().downcast_ref::<Int64Array>())
        };
        if let (Some(t), Some(stamp)) = (column("t_ns"), column("stamp_ns")) {
            for i in 0..batch.num_rows() {
                if !stamp.is_null(i) && !t.is_null(i) {
                    stamp_offsets.push(stamp.value(i).abs_diff(t.value(i)));
                }
            }
        }
    } else {
        extractor.consume_child(table, batch);
    }
    tables.write(table, batch)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn rec(value: Value) -> RawRecord {
        RawRecord { recv_ns: 0, value }
    }

    #[test]
    fn observed_paths_union_without_empty_list_names() {
        let empty = rec(Value::Map(vec![
            ("data".into(), Value::List(vec![])),
            ("n".into(), Value::Int(1)),
        ]));
        let full = rec(Value::Map(vec![
            (
                "data".into(),
                Value::List(vec![Value::Map(vec![("a".into(), Value::Int(1))])]),
            ),
            ("m".into(), Value::Int(1)),
        ]));
        assert_eq!(
            observed_paths(&[empty, full]),
            vec!["data[].a".to_string(), "m".to_string(), "n".to_string()]
        );
    }
}
