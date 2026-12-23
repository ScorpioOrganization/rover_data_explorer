//! Writing the voxel cache of one entry: keyframes, the delta file and the index, from one replay
//! of its history.

use std::fs::File;
use std::io::{BufWriter, Write};
use std::path::{Path, PathBuf};

use crate::config::VoxelConfig;
use crate::index::{
    DELTA_HEADER_BYTES, DELTAS_FILE, DeltaRef, KEYFRAMES_DIR, KeyframeRef, Row, cache_error,
    keyframe_path, write_index, write_validity,
};
use crate::replay::{Replay, ReplayObserver, Segment, ValidityInterval};
use crate::store::{BlockStore, FullGroups};
use crate::wire::{BlockKey, UpdateKind, VoxelError, VoxelUpdate, WIRE_BLOCK_BYTES};

/// zstd level of the keyframes.
const KEYFRAME_LEVEL: i32 = 3;

/// `<session>/voxels/<entry>`, the voxel cache of an entry.
pub fn voxel_dir(session_dir: &Path, entry: &str) -> PathBuf {
    session_dir.join("voxels").join(entry)
}

/// What [`build`] wrote.
#[derive(Clone, PartialEq, Debug)]
pub struct BuildReport {
    pub updates: u64,
    pub fulls: u64,
    pub deltas: u64,
    pub keyframes: u64,
    pub validity: Vec<ValidityInterval>,
    pub segments: Vec<Segment>,
    /// Blocks of the map after the last applied update.
    pub final_blocks: u64,
}

/// The update a keyframe is the state after.
#[derive(Clone, Copy)]
struct Stamp {
    t_ns: i64,
    sequence: u64,
    session: u64,
    segment: u32,
}

/// The observer of the replay that writes the files.
struct Writer<'a> {
    dir: &'a Path,
    config: &'a VoxelConfig,
    deltas: BufWriter<File>,
    /// Bytes written to `deltas.bin`.
    offset: u64,
    rows: Vec<Row>,
    /// Where the latest keyframe is in `rows`, and its time.
    last_keyframe: Option<(usize, i64)>,
    /// The latest keyframe is older than the map of its time and is written again.
    pending: Option<Stamp>,
    /// Keyframe files written, rewrites included.
    writes: u64,
    /// Changed blocks since the latest keyframe.
    changed: u64,
    segments: u32,
    /// A segment began and has no keyframe yet.
    segment_start: bool,
    keyframes: u64,
    /// The first failed write; an observer cannot return it.
    error: Option<VoxelError>,
}

impl Writer<'_> {
    fn delta(&mut self, update: &VoxelUpdate, payload: &[u8]) -> Result<(), VoxelError> {
        let blocks = (payload.len() / WIRE_BLOCK_BYTES) as u32;
        let path = self.dir.join(DELTAS_FILE);
        self.deltas
            .write_all(&update.t_ns.to_le_bytes())
            .and_then(|()| self.deltas.write_all(&blocks.to_le_bytes()))
            .and_then(|()| self.deltas.write_all(payload))
            .map_err(|e| cache_error(&path, e))?;
        let len = (DELTA_HEADER_BYTES + payload.len()) as u64;
        self.rows.push(Row::Delta(DeltaRef {
            lod: 0,
            t_ns: update.t_ns,
            sequence: update.sequence,
            session: update.session,
            offset: self.offset,
            len,
            blocks,
            segment: self.segments.saturating_sub(1),
        }));
        self.offset += len;
        Ok(())
    }

    /// A keyframe is due for the map after `update`. One of the time of the latest keyframe is
    /// only noted, because more updates of that time may follow ([`Writer::flush`]).
    fn keyframe(&mut self, update: &VoxelUpdate, store: &BlockStore) -> Result<(), VoxelError> {
        let stamp = Stamp {
            t_ns: update.t_ns,
            sequence: update.sequence,
            session: update.session,
            segment: self.segments.saturating_sub(1),
        };
        self.changed = 0;
        self.segment_start = false;
        if self.last_keyframe.is_some_and(|(_, t)| t == stamp.t_ns) {
            self.pending = Some(stamp);
            return Ok(());
        }
        self.write_keyframe(stamp, store)
    }

    /// Writes the noted keyframe; `store` is the map of its time.
    fn flush(&mut self, store: &BlockStore) -> Result<(), VoxelError> {
        match self.pending.take() {
            Some(stamp) => self.write_keyframe(stamp, store),
            None => Ok(()),
        }
    }

    fn write_keyframe(&mut self, stamp: Stamp, store: &BlockStore) -> Result<(), VoxelError> {
        let groups = store.full_groups()?;
        let path = keyframe_path(self.dir, 0, stamp.t_ns);
        let len = write_compressed(&path, &groups).map_err(|e| cache_error(&path, e))?;
        self.writes += 1;
        // A keyframe of the same time is replaced, file and row.
        match self.last_keyframe {
            Some((row, t_ns)) if t_ns == stamp.t_ns => {
                self.rows.remove(row);
            }
            _ => self.keyframes += 1,
        }
        self.last_keyframe = Some((self.rows.len(), stamp.t_ns));
        self.rows.push(Row::Keyframe(KeyframeRef {
            lod: 0,
            t_ns: stamp.t_ns,
            sequence: stamp.sequence,
            session: stamp.session,
            len,
            blocks: store.len_blocks() as u32,
            segment: stamp.segment,
        }));
        Ok(())
    }

    fn keyframe_is_due(&self, t_ns: i64) -> bool {
        let period_ns = (self.config.keyframe_period_s * 1e9) as i64;
        self.segment_start
            || self.changed >= self.config.keyframe_changed_blocks
            || self.last_keyframe.is_none_or(|(_, last)| {
                // A second update of the keyframe's time is part of the state at that time.
                t_ns == last || t_ns.saturating_sub(last) >= period_ns
            })
    }

    fn write(
        &mut self,
        update: &VoxelUpdate,
        payload: &[u8],
        store: &BlockStore,
        changed: &[BlockKey],
    ) -> Result<(), VoxelError> {
        match update.kind {
            // A FULL replaces the map, so no run of deltas leads over it.
            UpdateKind::Full => self.keyframe(update, store),
            UpdateKind::Delta => {
                self.delta(update, payload)?;
                self.changed += changed.len() as u64;
                if self.keyframe_is_due(update.t_ns) {
                    self.keyframe(update, store)?;
                }
                Ok(())
            }
        }
    }
}

impl ReplayObserver for Writer<'_> {
    fn applied(
        &mut self,
        update: &VoxelUpdate,
        payload: &[u8],
        store: &BlockStore,
        changed: &[BlockKey],
    ) {
        if self.error.is_none()
            && let Err(e) = self.write(update, payload, store, changed)
        {
            self.error = Some(e);
        }
    }

    fn breaking(&mut self, store: &BlockStore) {
        if self.error.is_none()
            && let Err(e) = self.flush(store)
        {
            self.error = Some(e);
        }
    }

    fn segment_started(&mut self, _segment: &Segment) {
        self.segments += 1;
        self.segment_start = true;
    }
}

/// Writes the FULL payload of `groups` zstd compressed, with its size in the frame; returns the
/// file length.
fn write_compressed(path: &Path, groups: &FullGroups) -> std::io::Result<u64> {
    let mut encoder = zstd::stream::write::Encoder::new(File::create(path)?, KEYFRAME_LEVEL)?;
    encoder.set_pledged_src_size(Some(groups.len_bytes() as u64))?;
    encoder.include_contentsize(true)?;
    groups.write_to(&mut encoder)?;
    Ok(encoder.finish()?.metadata()?.len())
}

/// Replays `updates` (of [`crate::read_updates`], in record order) and writes the voxel cache of
/// `entry` below `session_dir`. An `Err` update breaks the history, it does not fail the build.
/// An update that cannot be read is logged once; when there are updates and none can be read,
/// the first error is returned. Times that step back are taken as the latest time before them, so the cache is ordered. The
/// history ends 1 ns after the last update, so that update is inside its stretch.
pub fn build(
    updates: impl Iterator<Item = Result<VoxelUpdate, VoxelError>>,
    session_dir: &Path,
    entry: &str,
    config: &VoxelConfig,
) -> Result<BuildReport, VoxelError> {
    build_counting(updates, session_dir, entry, config).map(|(report, _)| report)
}

/// [`build`], also counting the keyframe files written.
fn build_counting(
    updates: impl Iterator<Item = Result<VoxelUpdate, VoxelError>>,
    session_dir: &Path,
    entry: &str,
    config: &VoxelConfig,
) -> Result<(BuildReport, u64), VoxelError> {
    let dir = voxel_dir(session_dir, entry);
    let keyframes = dir.join(KEYFRAMES_DIR);
    match std::fs::remove_dir_all(&keyframes) {
        Err(e) if e.kind() != std::io::ErrorKind::NotFound => {
            return Err(cache_error(&keyframes, e));
        }
        _ => {}
    }
    std::fs::create_dir_all(&keyframes).map_err(|e| cache_error(&keyframes, e))?;
    let deltas_path = dir.join(DELTAS_FILE);
    let deltas = File::create(&deltas_path).map_err(|e| cache_error(&deltas_path, e))?;
    let mut writer = Writer {
        dir: &dir,
        config,
        deltas: BufWriter::new(deltas),
        offset: 0,
        rows: Vec::new(),
        last_keyframe: None,
        pending: None,
        writes: 0,
        changed: 0,
        segments: 0,
        segment_start: false,
        keyframes: 0,
        error: None,
    };
    let mut replay = Replay::new();
    let mut last_ns = None;
    let mut unreadable = None;
    for update in updates {
        match update {
            Ok(mut update) => {
                update.t_ns = last_ns.map_or(update.t_ns, |last: i64| last.max(update.t_ns));
                last_ns = Some(update.t_ns);
                if writer.pending.is_some_and(|p| p.t_ns < update.t_ns) {
                    writer.flush(replay.store())?;
                }
                replay.push(&update, &mut writer);
            }
            Err(e) => {
                if unreadable.is_none() {
                    tracing::warn!("unreadable voxel update of {entry}: {e}");
                    unreadable = Some(e);
                }
                replay.skip_bad_update(&mut writer);
            }
        }
        if let Some(e) = writer.error.take() {
            return Err(e);
        }
    }
    // `last_ns` is the time of the readable updates.
    if let (None, Some(e)) = (last_ns, unreadable) {
        return Err(e);
    }
    writer.flush(replay.store())?;
    writer
        .deltas
        .flush()
        .map_err(|e| cache_error(&deltas_path, e))?;
    let final_blocks = replay.store().len_blocks() as u64;
    let summary = replay.finish(last_ns.map_or(0, |t| t.saturating_add(1)));
    write_validity(&dir, &summary.validity, &summary.segments)?;
    write_index(&dir, &writer.rows)?;
    let report = BuildReport {
        updates: summary.updates,
        fulls: summary.fulls,
        deltas: summary.deltas,
        keyframes: writer.keyframes,
        validity: summary.validity,
        segments: summary.segments,
        final_blocks,
    };
    Ok((report, writer.writes))
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::VoxelIndex;
    use crate::testing::HistoryBuilder;

    fn state(index: &VoxelIndex, t_ns: i64) -> BlockStore {
        let keyframe = index.keyframe_at(0, t_ns).expect("valid");
        let mut store = BlockStore::new();
        store
            .replace_full(&index.read_keyframe(&keyframe).unwrap())
            .unwrap();
        for delta in index.deltas_between(0, keyframe.t_ns, t_ns) {
            store
                .apply_delta(&index.read_delta(&delta).unwrap())
                .unwrap();
        }
        store
    }

    fn built(history: &HistoryBuilder) -> (tempfile::TempDir, BuildReport, VoxelIndex) {
        let dir = tempfile::tempdir().unwrap();
        let updates = history.build().into_iter().map(Ok);
        let report = build(updates, dir.path(), "v", &VoxelConfig::default()).unwrap();
        let index = VoxelIndex::open(&voxel_dir(dir.path(), "v")).unwrap();
        (dir, report, index)
    }

    #[test]
    fn updates_of_one_time_are_one_state() {
        let mut h = HistoryBuilder::new();
        h.full(5, 0, &[(0, 0, 0, 1)])
            .delta(5, 1, &[(4, 0, 0, 1)])
            .delta(5, 2, &[(8, 0, 0, 1)])
            .delta(9, 3, &[(12, 0, 0, 1)])
            .full(9, 4, &[(16, 0, 0, 1)]);
        let (_dir, report, index) = built(&h);
        assert_eq!(report.keyframes, 2);
        assert_eq!(state(&index, 5).len_blocks(), 3);
        assert_eq!(state(&index, 9).len_blocks(), 1);
    }

    /// A history whose clock stepped back: 100 DELTAs of one new block each, all taken as time 20.
    fn stepped_back() -> HistoryBuilder {
        let mut h = HistoryBuilder::new();
        h.full(20, 0, &[]);
        for i in 0..100 {
            h.delta(7, 1 + i, &[(4 * i as i32, 0, 0, 1)]);
        }
        h
    }

    fn counted(history: &HistoryBuilder) -> (tempfile::TempDir, u64, VoxelIndex) {
        let dir = tempfile::tempdir().unwrap();
        let updates = history.build().into_iter().map(Ok);
        let (_, writes) =
            build_counting(updates, dir.path(), "v", &VoxelConfig::default()).unwrap();
        let index = VoxelIndex::open(&voxel_dir(dir.path(), "v")).unwrap();
        (dir, writes, index)
    }

    #[test]
    fn many_updates_of_one_time_write_the_keyframe_once_more() {
        let mut h = stepped_back();
        let (_dir, writes, index) = counted(&h);
        // At the FULL, and once at the end.
        assert_eq!(writes, 2);
        assert_eq!(state(&index, 20).len_blocks(), 100);

        h.delta(30, 101, &[(0, 4, 0, 1)]);
        let (_dir, writes, index) = counted(&h);
        // Once before the first later time, without its DELTA.
        assert_eq!(writes, 2);
        let keyframe = index.keyframe_at(0, 30).unwrap();
        assert_eq!(
            (keyframe.t_ns, keyframe.blocks, keyframe.sequence),
            (20, 100, 100)
        );
        assert_eq!(state(&index, 30).len_blocks(), 101);
    }

    #[test]
    fn a_pending_keyframe_is_written_before_the_history_breaks() {
        let mut h = stepped_back();
        // A gap: the map of time 20 is not this one.
        h.delta(20, 500, &[(0, 4, 0, 1)]).full(40, 501, &[]);
        let (_dir, writes, index) = counted(&h);
        assert_eq!(writes, 3);
        assert_eq!(index.keyframe_at(0, 40).unwrap().blocks, 0);
        let first = index.all_keyframes()[0].clone();
        assert_eq!((first.t_ns, first.blocks), (20, 100));
    }

    #[test]
    fn a_history_without_a_readable_update_is_an_error() {
        let dir = tempfile::tempdir().unwrap();
        let bad = || Err(VoxelError::Table("row".to_owned()));
        let updates = [bad(), bad()].into_iter();
        let result = build(updates, dir.path(), "v", &VoxelConfig::default());
        assert_eq!(result, Err(VoxelError::Table("row".to_owned())));
    }

    #[test]
    fn a_time_that_steps_back_keeps_the_order() {
        let mut h = HistoryBuilder::new();
        h.full(10, 0, &[]).delta(7, 1, &[(4, 0, 0, 1)]);
        let (_dir, report, index) = built(&h);
        assert_eq!(
            (report.validity[0].t0_ns, report.validity[0].t1_ns),
            (10, 11)
        );
        assert_eq!(state(&index, 10).len_blocks(), 1);
    }

    #[test]
    fn an_unreadable_update_breaks_the_history() {
        let mut h = HistoryBuilder::new();
        h.full(0, 0, &[]).heartbeat(10, 1);
        let updates = h
            .build()
            .into_iter()
            .map(Ok)
            .chain([Err(VoxelError::Table("row 2".to_owned()))]);
        let dir = tempfile::tempdir().unwrap();
        let report = build(updates, dir.path(), "v", &VoxelConfig::default()).unwrap();
        let got: Vec<(i64, i64, bool)> = report
            .validity
            .iter()
            .map(|v| (v.t0_ns, v.t1_ns, v.valid))
            .collect();
        assert_eq!(got, [(0, 10, true), (10, 11, false)]);
    }

    #[test]
    fn a_cache_that_cannot_be_written_is_an_error() {
        let dir = tempfile::tempdir().unwrap();
        std::fs::create_dir_all(voxel_dir(dir.path(), "v").join(DELTAS_FILE)).unwrap();
        let result = build(std::iter::empty(), dir.path(), "v", &VoxelConfig::default());
        assert!(matches!(result, Err(VoxelError::Cache(_))), "{result:?}");
    }
}
