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
use crate::store::BlockStore;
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

    fn keyframe(&mut self, update: &VoxelUpdate, store: &BlockStore) -> Result<(), VoxelError> {
        let payload = store.to_full_bytes(update.resolution, None)?;
        let path = keyframe_path(self.dir, 0, update.t_ns);
        let len = write_compressed(&path, &payload).map_err(|e| cache_error(&path, e))?;
        // A keyframe of the same time is replaced, file and row.
        match self.last_keyframe {
            Some((row, t_ns)) if t_ns == update.t_ns => {
                self.rows.remove(row);
            }
            _ => self.keyframes += 1,
        }
        self.last_keyframe = Some((self.rows.len(), update.t_ns));
        self.rows.push(Row::Keyframe(KeyframeRef {
            lod: 0,
            t_ns: update.t_ns,
            sequence: update.sequence,
            session: update.session,
            len,
            blocks: store.len_blocks() as u32,
            segment: self.segments.saturating_sub(1),
        }));
        self.changed = 0;
        self.segment_start = false;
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

    fn segment_started(&mut self, _segment: &Segment) {
        self.segments += 1;
        self.segment_start = true;
    }
}

/// Writes `payload` zstd compressed, with its size in the frame; returns the file length.
fn write_compressed(path: &Path, payload: &[u8]) -> std::io::Result<u64> {
    let mut encoder = zstd::stream::write::Encoder::new(File::create(path)?, KEYFRAME_LEVEL)?;
    encoder.set_pledged_src_size(Some(payload.len() as u64))?;
    encoder.include_contentsize(true)?;
    encoder.write_all(payload)?;
    Ok(encoder.finish()?.metadata()?.len())
}

/// Replays `updates` (of [`crate::read_updates`], in record order) and writes the voxel cache of
/// `entry` below `session_dir`. An `Err` update breaks the history, it does not fail the build.
/// Times that step back are taken as the latest time before them, so the cache is ordered. The
/// history ends 1 ns after the last update, so that update is inside its stretch.
pub fn build(
    updates: impl Iterator<Item = Result<VoxelUpdate, VoxelError>>,
    session_dir: &Path,
    entry: &str,
    config: &VoxelConfig,
) -> Result<BuildReport, VoxelError> {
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
        changed: 0,
        segments: 0,
        segment_start: false,
        keyframes: 0,
        error: None,
    };
    let mut replay = Replay::new();
    let mut last_ns = None;
    for update in updates {
        match update {
            Ok(mut update) => {
                update.t_ns = last_ns.map_or(update.t_ns, |last: i64| last.max(update.t_ns));
                last_ns = Some(update.t_ns);
                replay.push(&update, &mut writer);
            }
            Err(_) => replay.skip_bad_update(&mut writer),
        }
        if let Some(e) = writer.error.take() {
            return Err(e);
        }
    }
    writer
        .deltas
        .flush()
        .map_err(|e| cache_error(&deltas_path, e))?;
    let final_blocks = replay.store().len_blocks() as u64;
    let summary = replay.finish(last_ns.map_or(0, |t| t.saturating_add(1)));
    write_validity(&dir, &summary.validity, &summary.segments)?;
    write_index(&dir, &writer.rows)?;
    Ok(BuildReport {
        updates: summary.updates,
        fulls: summary.fulls,
        deltas: summary.deltas,
        keyframes: writer.keyframes,
        validity: summary.validity,
        segments: summary.segments,
        final_blocks,
    })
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
