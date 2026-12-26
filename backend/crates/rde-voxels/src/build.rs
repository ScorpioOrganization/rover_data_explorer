//! Writing the voxel cache of one entry: keyframes, the delta file and the index, from one replay
//! of its history.

use std::collections::BTreeMap;
use std::fs::File;
use std::io::{BufWriter, Write};
use std::path::{Path, PathBuf};

use arrow::record_batch::RecordBatch;

use crate::config::VoxelConfig;
use crate::coverage::coverage_table;
use crate::first_seen::{FIRST_SEEN_FILE, FirstSeen};
use crate::index::{
    DELTA_HEADER_BYTES, DELTAS_FILE, DeltaRef, FinalMap, KEYFRAMES_DIR, KeyframeRef, LOD_DIR, Row,
    Validity, cache_error, keyframe_path, level_dir, write_index, write_validity,
};
use crate::lod::{Level, effective_levels, voxels_of};
use crate::replay::{Replay, ReplayObserver, Segment, ValidityInterval};
use crate::store::{BlockStore, FullGroups};
use crate::wire::{
    BlockKey, MAX_PAYLOAD_BYTES, UpdateKind, VoxelError, VoxelUpdate, WIRE_BLOCK_BYTES,
};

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
    /// Levels of `voxels.lod_levels` some segment does not have, being no multiple of its
    /// resolution.
    pub levels_left_out: Vec<f64>,
    /// [`crate::coverage_table`] of the final map.
    pub coverage: RecordBatch,
}

/// The update a keyframe is the state after.
#[derive(Clone, Copy)]
struct Stamp {
    t_ns: i64,
    sequence: u64,
    session: u64,
    segment: u32,
}

/// A `deltas.bin` being written.
struct Deltas {
    path: PathBuf,
    out: BufWriter<File>,
    /// Bytes written.
    offset: u64,
}

impl Deltas {
    fn create(dir: &Path) -> Result<Self, VoxelError> {
        let path = dir.join(DELTAS_FILE);
        let file = File::create(&path).map_err(|e| cache_error(&path, e))?;
        Ok(Self {
            path,
            out: BufWriter::new(file),
            offset: 0,
        })
    }

    /// Writes a record of `payload`, the blocks of `update` in level `lod`.
    fn record(
        &mut self,
        lod: u8,
        update: &VoxelUpdate,
        segment: u32,
        payload: &[u8],
    ) -> Result<Row, VoxelError> {
        let blocks = (payload.len() / WIRE_BLOCK_BYTES) as u32;
        self.out
            .write_all(&update.t_ns.to_le_bytes())
            .and_then(|()| self.out.write_all(&blocks.to_le_bytes()))
            .and_then(|()| self.out.write_all(payload))
            .map_err(|e| cache_error(&self.path, e))?;
        let len = (DELTA_HEADER_BYTES + payload.len()) as u64;
        let row = Row::Delta(DeltaRef {
            lod,
            t_ns: update.t_ns,
            sequence: update.sequence,
            session: update.session,
            offset: self.offset,
            len,
            blocks,
            segment,
        });
        self.offset += len;
        Ok(row)
    }

    fn flush(&mut self) -> Result<(), VoxelError> {
        self.out.flush().map_err(|e| cache_error(&self.path, e))
    }
}

/// First seen of the segment being replayed, and the file it goes to when the segment ends.
struct Seen {
    path: PathBuf,
    out: zstd::stream::write::Encoder<'static, File>,
    current: Option<(u32, FirstSeen)>,
}

impl Seen {
    fn create(dir: &Path) -> Result<Self, VoxelError> {
        let path = dir.join(FIRST_SEEN_FILE);
        let out = File::create(&path)
            .and_then(|file| zstd::stream::write::Encoder::new(file, KEYFRAME_LEVEL))
            .map_err(|e| cache_error(&path, e))?;
        Ok(Self {
            path,
            out,
            current: None,
        })
    }

    fn write(&mut self) -> Result<(), VoxelError> {
        match &self.current {
            Some((segment, seen)) => seen
                .write_to(*segment, &mut self.out)
                .map_err(|e| cache_error(&self.path, e)),
            None => Ok(()),
        }
    }
}

/// The observer of the replay that writes the files.
struct Writer<'a> {
    dir: &'a Path,
    config: &'a VoxelConfig,
    /// Most bytes of a keyframe, uncompressed.
    max_keyframe_bytes: usize,
    deltas: Deltas,
    /// The `deltas.bin` of the coarser levels, by level.
    lod_deltas: BTreeMap<u8, Deltas>,
    /// The coarser maps of the segment being replayed, with their levels.
    levels: Vec<(u8, Level)>,
    seen: Seen,
    replaced_ns: Vec<i64>,
    levels_left_out: Vec<f64>,
    rows: Vec<Row>,
    /// Where the rows of the latest keyframe of every level are in `rows`, and its time.
    last_keyframe: Option<(Vec<usize>, i64)>,
    /// The latest keyframe is older than the map of its time and is written again.
    pending: Option<Stamp>,
    /// A keyframe was due that the map does not fit; the replay has to break there.
    too_large: bool,
    /// Keyframe files written, rewrites included.
    writes: u64,
    /// Changed blocks since the latest keyframe.
    changed: u64,
    segments: u32,
    /// Voxel edge of the latest segment, 0 before the first.
    resolution: f64,
    /// A segment began and has no keyframe yet.
    segment_start: bool,
    keyframes: u64,
    /// The first failed write; an observer cannot return it.
    error: Option<VoxelError>,
}

impl Writer<'_> {
    fn segment(&self) -> u32 {
        self.segments.saturating_sub(1)
    }

    fn delta(&mut self, update: &VoxelUpdate, payload: &[u8]) -> Result<(), VoxelError> {
        let segment = self.segment();
        let row = self.deltas.record(0, update, segment, payload)?;
        self.rows.push(row);
        for (lod, level) in &mut self.levels {
            let changes = level.take_changes();
            if let (false, Some(deltas)) = (changes.is_empty(), self.lod_deltas.get_mut(lod)) {
                self.rows
                    .push(deltas.record(*lod, update, segment, &changes)?);
            }
        }
        Ok(())
    }

    /// Writes first seen of the segment that ends and sets up the levels of the one that begins.
    fn start_segment(&mut self, segment: &Segment) -> Result<(), VoxelError> {
        self.seen.write()?;
        self.seen.current = Some((self.segment(), FirstSeen::new(segment.t0_ns)));
        let (levels, left_out) = effective_levels(segment.resolution, &self.config.lod_levels);
        for edge in left_out {
            if !self.levels_left_out.contains(&edge) {
                self.levels_left_out.push(edge);
            }
        }
        self.levels.clear();
        for (lod, &(_, size)) in levels.iter().enumerate() {
            if size == 1 {
                continue;
            }
            let lod = u8::try_from(lod)
                .map_err(|_| VoxelError::Cache("more than 256 levels".to_owned()))?;
            if let std::collections::btree_map::Entry::Vacant(entry) = self.lod_deltas.entry(lod) {
                let dir = level_dir(self.dir, lod);
                let keyframes = dir.join(KEYFRAMES_DIR);
                std::fs::create_dir_all(&keyframes).map_err(|e| cache_error(&keyframes, e))?;
                entry.insert(Deltas::create(&dir)?);
            }
            self.levels.push((lod, Level::new(size, 1)));
        }
        Ok(())
    }

    /// A keyframe is due for the map after `update`. One of the time of the latest keyframe is
    /// only noted, because more updates of that time may follow ([`Writer::flush`]).
    fn keyframe(&mut self, update: &VoxelUpdate, store: &BlockStore) -> Result<(), VoxelError> {
        let stamp = Stamp {
            t_ns: update.t_ns,
            sequence: update.sequence,
            session: update.session,
            segment: self.segment(),
        };
        self.changed = 0;
        self.segment_start = false;
        if self
            .last_keyframe
            .as_ref()
            .is_some_and(|k| k.1 == stamp.t_ns)
        {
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

    /// Writes the keyframe of every level, or none and sets `too_large`.
    fn write_keyframe(&mut self, stamp: Stamp, store: &BlockStore) -> Result<(), VoxelError> {
        let coarse = self
            .levels
            .iter()
            .map(|(lod, level)| (*lod, level.coarse()));
        let maps: Result<Vec<_>, VoxelError> = std::iter::once((0, store))
            .chain(coarse)
            .map(|(lod, map)| Ok((lod, map.full_groups(self.max_keyframe_bytes)?)))
            .collect();
        let maps = match maps {
            Err(VoxelError::TooBig(bytes)) => {
                tracing::warn!("the voxel map is too large for a keyframe: {bytes} bytes");
                self.too_large = true;
                return Ok(());
            }
            maps => maps?,
        };
        // A keyframe of the same time is replaced, files and rows.
        match self.last_keyframe.take() {
            Some((rows, t_ns)) if t_ns == stamp.t_ns => {
                for row in rows.into_iter().rev() {
                    self.rows.remove(row);
                }
            }
            _ => self.keyframes += 1,
        }
        self.writes += 1;
        let mut rows = Vec::new();
        for (lod, groups) in maps {
            let path = keyframe_path(self.dir, lod, stamp.t_ns);
            let len = write_compressed(&path, &groups).map_err(|e| cache_error(&path, e))?;
            rows.push(self.rows.len());
            self.rows.push(Row::Keyframe(KeyframeRef {
                lod,
                t_ns: stamp.t_ns,
                sequence: stamp.sequence,
                session: stamp.session,
                len,
                blocks: groups.len_blocks() as u32,
                segment: stamp.segment,
            }));
        }
        self.last_keyframe = Some((rows, stamp.t_ns));
        Ok(())
    }

    fn keyframe_is_due(&self, t_ns: i64) -> bool {
        let period_ns = (self.config.keyframe_period_s * 1e9) as i64;
        self.segment_start
            || self.changed >= self.config.keyframe_changed_blocks
            || self.last_keyframe.as_ref().is_none_or(|&(_, last)| {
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
            UpdateKind::Full => {
                for (_, level) in &mut self.levels {
                    level.rebuild(store);
                    // The keyframe holds them.
                    level.take_changes();
                }
                self.keyframe(update, store)
            }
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
    // Voxels of the first map of a segment are not observed: first seen counts them as seen at
    // its start unless they change.
    fn delta_replaced(
        &mut self,
        update: &VoxelUpdate,
        store: &BlockStore,
        old: &[(BlockKey, u32)],
    ) {
        if let Some((_, seen)) = &mut self.seen.current {
            for &(key, old) in old {
                let new = store.get(key);
                // Set before and never observed: it was there from the start.
                seen.observe_initial(key, old & !new);
                seen.observe(key, new & !old, update.t_ns);
            }
        }
        for (_, level) in &mut self.levels {
            level.update(store, old);
        }
    }

    fn map_replaced(&mut self, update: &VoxelUpdate, store: &BlockStore, old: &BlockStore) {
        self.replaced_ns.push(update.t_ns);
        if let Some((_, seen)) = &mut self.seen.current {
            for (key, mask) in old.blocks() {
                seen.observe_initial(key, mask & !store.get(key));
            }
            for (key, mask) in store.blocks() {
                seen.observe(key, mask & !old.get(key), update.t_ns);
            }
        }
    }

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
        // the history breaks here in any case
        self.too_large = false;
    }

    fn segment_started(&mut self, segment: &Segment) {
        self.segments += 1;
        self.segment_start = true;
        self.resolution = segment.resolution;
        if self.error.is_none()
            && let Err(e) = self.start_segment(segment)
        {
            self.error = Some(e);
        }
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
    build_counting(updates, session_dir, entry, config, MAX_PAYLOAD_BYTES).map(|(report, _)| report)
}

/// [`build`] with another limit of the keyframes, also counting the keyframe files written.
fn build_counting(
    updates: impl Iterator<Item = Result<VoxelUpdate, VoxelError>>,
    session_dir: &Path,
    entry: &str,
    config: &VoxelConfig,
    max_keyframe_bytes: usize,
) -> Result<(BuildReport, u64), VoxelError> {
    let dir = voxel_dir(session_dir, entry);
    let keyframes = dir.join(KEYFRAMES_DIR);
    for old in [&keyframes, &dir.join(LOD_DIR)] {
        match std::fs::remove_dir_all(old) {
            Err(e) if e.kind() != std::io::ErrorKind::NotFound => {
                return Err(cache_error(old, e));
            }
            _ => {}
        }
    }
    std::fs::create_dir_all(&keyframes).map_err(|e| cache_error(&keyframes, e))?;
    let mut writer = Writer {
        dir: &dir,
        config,
        max_keyframe_bytes,
        deltas: Deltas::create(&dir)?,
        lod_deltas: BTreeMap::new(),
        levels: Vec::new(),
        seen: Seen::create(&dir)?,
        replaced_ns: Vec::new(),
        levels_left_out: Vec::new(),
        rows: Vec::new(),
        last_keyframe: None,
        pending: None,
        too_large: false,
        writes: 0,
        changed: 0,
        segments: 0,
        resolution: 0.0,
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
                    break_if_too_large(&mut replay, &mut writer);
                }
                replay.push(&update, &mut writer);
                break_if_too_large(&mut replay, &mut writer);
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
    break_if_too_large(&mut replay, &mut writer);
    writer.deltas.flush()?;
    for deltas in writer.lod_deltas.values_mut() {
        deltas.flush()?;
    }
    writer.seen.write()?;
    writer
        .seen
        .out
        .do_finish()
        .map_err(|e| cache_error(&writer.seen.path, e))?;
    let store = replay.store();
    let final_blocks = store.len_blocks() as u64;
    // The store is the map of the end of the last segment, also when the history broke later.
    let resolution = writer.resolution;
    let coverage = coverage_table(
        store,
        &writer.seen.current.take().map(|c| c.1).unwrap_or_default(),
        resolution,
        config.coverage_cell_m,
    );
    // The levels are those of the last segment, of the same map as `store`.
    let final_map = final_map(store, resolution, &config.lod_levels, &writer.levels);
    let summary = replay.finish(last_ns.map_or(0, |t| t.saturating_add(1)));
    write_validity(
        &dir,
        &Validity {
            validity: summary.validity.clone(),
            segments: summary.segments.clone(),
            lod_levels: config.lod_levels.clone(),
            replaced_ns: writer.replaced_ns,
            final_map,
        },
    )?;
    write_index(&dir, &writer.rows)?;
    let report = BuildReport {
        updates: summary.updates,
        fulls: summary.fulls,
        deltas: summary.deltas,
        keyframes: writer.keyframes,
        validity: summary.validity,
        segments: summary.segments,
        final_blocks,
        levels_left_out: writer.levels_left_out,
        coverage,
    };
    Ok((report, writer.writes))
}

/// Ends the valid stretch at the last update when the map does not fit its keyframe.
fn break_if_too_large(replay: &mut Replay, writer: &mut Writer) {
    if std::mem::take(&mut writer.too_large) {
        replay.map_too_large(writer);
    }
}

/// Voxel counts per level and extent of the final map `store` with the coarser maps `coarse`.
fn final_map(
    store: &BlockStore,
    resolution: f64,
    configured: &[f64],
    coarse: &[(u8, Level)],
) -> FinalMap {
    if resolution == 0.0 {
        return FinalMap::default();
    }
    let levels = effective_levels(resolution, configured).0;
    let voxels_per_level = (0..levels.len())
        .map(|lod| {
            // A level without a map of its own collapses to the recorded one.
            coarse
                .iter()
                .find(|(l, _)| usize::from(*l) == lod)
                .map_or_else(
                    || store.voxel_count(),
                    |(_, level)| level.coarse().voxel_count(),
                )
        })
        .collect();
    let (mut min, mut max) = ([i32::MAX; 3], [i32::MIN; 3]);
    for (voxel, _) in store.blocks().flat_map(|(key, mask)| voxels_of(key, mask)) {
        for a in 0..3 {
            min[a] = min[a].min(voxel[a]);
            max[a] = max[a].max(voxel[a]);
        }
    }
    let empty = store.len_blocks() == 0;
    let meters = |v: f64| if empty { 0.0 } else { v * resolution };
    FinalMap {
        voxels_per_level,
        min: min.map(|v| meters(f64::from(v))),
        max: max.map(|v| meters(f64::from(v) + 1.0)),
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::VoxelIndex;
    use crate::reader::{StateError, VoxelReader};
    use crate::replay::InvalidReason;
    use crate::testing::HistoryBuilder;
    use crate::wire::WIRE_GROUP_BYTES;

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
        let config = VoxelConfig::default();
        let (_, writes) =
            build_counting(updates, dir.path(), "v", &config, MAX_PAYLOAD_BYTES).unwrap();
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

    /// Builds `history` with a keyframe after every DELTA, none of them over two FULL groups, and
    /// gives the stretches of the validity as `(t0_ns, t1_ns, reason)`.
    #[allow(clippy::type_complexity)]
    fn limited(
        history: &HistoryBuilder,
    ) -> (
        tempfile::TempDir,
        Vec<(i64, i64, Option<InvalidReason>)>,
        VoxelIndex,
    ) {
        let dir = tempfile::tempdir().unwrap();
        let config = VoxelConfig {
            keyframe_changed_blocks: 1,
            ..VoxelConfig::default()
        };
        let updates = history.build().into_iter().map(Ok);
        let (report, _) =
            build_counting(updates, dir.path(), "v", &config, 2 * WIRE_GROUP_BYTES).unwrap();
        let index = VoxelIndex::open(&voxel_dir(dir.path(), "v")).unwrap();
        assert_eq!(index.validity(), report.validity);
        let stretches = report
            .validity
            .iter()
            .map(|v| (v.t0_ns, v.t1_ns, v.reason))
            .collect();
        (dir, stretches, index)
    }

    #[test]
    fn a_map_over_the_limit_ends_the_valid_stretch_and_keeps_what_is_there() {
        let mut h = HistoryBuilder::new();
        // every one of the first four blocks is in a group of its own
        h.full(10, 0, &[(0, 0, 0, 1)])
            .delta(20, 1, &[(64, 0, 0, 1)])
            .delta(30, 2, &[(128, 0, 0, 1)])
            .delta(40, 3, &[(192, 0, 0, 1)])
            .full(50, 4, &[(0, 0, 0, 1)])
            .delta(60, 5, &[(4, 0, 0, 1)]);
        let (_dir, stretches, index) = limited(&h);
        assert_eq!(
            stretches,
            [
                (10, 30, None),
                (30, 50, Some(InvalidReason::MapTooLarge)),
                (50, 61, None),
            ]
        );
        assert_eq!(state(&index, 10).len_blocks(), 1);
        assert_eq!(state(&index, 29).len_blocks(), 2);
        assert!(index.keyframe_at(0, 30).is_none());
        assert_eq!(state(&index, 60).len_blocks(), 2);
    }

    #[test]
    fn a_noted_keyframe_over_the_limit_ends_the_valid_stretch_too() {
        let mut h = HistoryBuilder::new();
        // the keyframe of time 20 is written again once the last update of that time is known
        h.full(10, 0, &[(0, 0, 0, 1)])
            .delta(20, 1, &[(64, 0, 0, 1)])
            .delta(20, 2, &[(128, 0, 0, 1)]);
        let too_large = Some(InvalidReason::MapTooLarge);
        // at the end of the history
        let (_dir, stretches, index) = limited(&h);
        assert_eq!(stretches, [(10, 20, None), (20, 21, too_large)]);
        assert_eq!(state(&index, 19).len_blocks(), 1);
        // before the next update
        h.delta(30, 3, &[(0, 4, 0, 1)]);
        let (_dir, stretches, _) = limited(&h);
        assert_eq!(stretches, [(10, 20, None), (20, 31, too_large)]);
        // when the history breaks: the break is told, and the map after it is good
        let mut h = HistoryBuilder::new();
        h.full(10, 0, &[(0, 0, 0, 1)])
            .delta(20, 1, &[(64, 0, 0, 1)])
            .delta(20, 2, &[(128, 0, 0, 1)])
            .session(2)
            .full(20, 0, &[(0, 0, 0, 1)])
            .delta(40, 1, &[(4, 0, 0, 1)]);
        let (_dir, stretches, index) = limited(&h);
        assert_eq!(stretches, [(10, 20, None), (20, 41, None)]);
        assert_eq!(state(&index, 40).len_blocks(), 2);
    }

    #[test]
    fn a_first_map_over_the_limit_has_no_state() {
        let mut h = HistoryBuilder::new();
        h.full(10, 0, &[(0, 0, 0, 1), (64, 0, 0, 1), (128, 0, 0, 1)])
            .delta(20, 1, &[(0, 4, 0, 1)]);
        let (dir, stretches, _) = limited(&h);
        assert_eq!(stretches, [(10, 21, Some(InvalidReason::MapTooLarge))]);
        let reader = VoxelReader::open(dir.path(), "v").unwrap();
        assert_eq!(reader.final_state(0, None), Err(StateError::NoData));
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
