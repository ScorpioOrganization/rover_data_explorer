//! Answers from the voxel cache of one entry: the map at a time, the deltas of a range, the
//! final map and single voxels.

use std::path::{Path, PathBuf};

use crate::build::voxel_dir;
use crate::first_seen::{FIRST_SEEN_FILE, FirstSeen};
use crate::index::{DeltaRef, KeyframeRef, VoxelIndex, cache_error};
use crate::lod::{block_of, effective_levels, voxels_of};
use crate::replay::{Segment, ValidityInterval};
use crate::store::{BlockStore, CropBox, CropMode, reaches};
use crate::wire::{BlockKey, VoxelError, WIRE_GROUP_BYTES};

/// `n` of a record of [`DeltaChunk::bytes`] that marks a history break.
const BREAK_BLOCKS: u32 = u32::MAX;

/// Which map [`VoxelReader::state_at`] answers with.
#[derive(Clone, PartialEq, Debug)]
pub struct StateQuery {
    pub t_ns: i64,
    /// Index into [`VoxelReader::levels`].
    pub lod: u8,
    pub crop: Option<(CropBox, CropMode)>,
    /// Only voxels first seen in this second of their segment, from..to, half open.
    pub seen: Option<(u16, u16)>,
}

/// A map and the last update it holds.
#[derive(Clone, PartialEq, Debug)]
pub struct StateAt {
    pub t_ns: i64,
    pub session: u64,
    pub sequence: u64,
    /// Voxel edge in meters of this level.
    pub resolution: f64,
    pub lod: u8,
    pub voxels: u64,
    /// FULL groups.
    pub full_bytes: Vec<u8>,
}

#[derive(Debug, Clone, PartialEq, thiserror::Error)]
pub enum StateError {
    /// The history cannot be trusted at that time.
    #[error("no valid voxel map at this time")]
    Invalid(ValidityInterval),
    /// Before the first update or after the last one.
    #[error("no voxel data at this time")]
    NoData,
    #[error(transparent)]
    Voxel(#[from] VoxelError),
}

/// Records of `i64 t_ns, u32 n, n * 16` bytes; `n == 0xFFFF_FFFF` has no blocks and marks that
/// the deltas do not lead over `t_ns`: the map has to be fetched again.
#[derive(Clone, PartialEq, Eq, Debug)]
pub struct DeltaChunk {
    pub bytes: Vec<u8>,
    /// The range holds more; go on from the time of the last record.
    pub truncated: bool,
}

/// One voxel at one time.
#[derive(Clone, PartialEq, Debug)]
pub struct Probe {
    pub present: bool,
    /// Not after the probed time, to the second.
    pub first_seen_ns: Option<i64>,
    /// Native voxel edge of the segment.
    pub resolution: f64,
}

/// What a whole entry holds.
#[derive(Clone, PartialEq, Debug)]
pub struct VoxelInfo {
    /// Levels of the last segment.
    pub levels: Vec<f64>,
    /// Voxels of the final map per level.
    pub voxels_per_level: Vec<u64>,
    /// Box around the final map in meters in the r3v world, all zero for an empty one.
    pub extent: CropBox,
    pub segments: Vec<Segment>,
}

pub struct VoxelReader {
    index: VoxelIndex,
    dir: PathBuf,
}

/// Which level of the cache answers for `lod` in a segment.
struct LevelOf {
    edge: f64,
    size: u32,
    /// 0 for a level that collapses to the native one.
    stored: u8,
}

/// Voxels of a FULL payload.
fn count_voxels(full: &[u8]) -> u64 {
    full.as_chunks::<WIRE_GROUP_BYTES>()
        .0
        .iter()
        .flat_map(|group| group[16..].iter())
        .map(|byte| u64::from(byte.count_ones()))
        .sum()
}

impl VoxelReader {
    pub fn open(session_dir: &Path, entry: &str) -> Result<Self, VoxelError> {
        let dir = voxel_dir(session_dir, entry);
        Ok(Self {
            index: VoxelIndex::open(&dir)?,
            dir,
        })
    }

    pub fn validity(&self) -> &[ValidityInterval] {
        self.index.validity()
    }

    pub fn segments(&self) -> &[Segment] {
        self.index.segments()
    }

    fn levels_of(&self, segment: &Segment) -> Vec<f64> {
        effective_levels(segment.resolution, self.index.lod_levels())
            .0
            .into_iter()
            .map(|(edge, _)| edge)
            .collect()
    }

    /// Voxel edge per level at `t_ns`, of the last segment that started by then (else the first).
    pub fn levels(&self, t_ns: i64) -> Vec<f64> {
        let segments = self.segments();
        segments
            .iter()
            .rev()
            .find(|s| s.t0_ns <= t_ns)
            .or_else(|| segments.first())
            .map_or_else(Vec::new, |s| self.levels_of(s))
    }

    fn level(&self, segment: u32, lod: u8) -> Result<(LevelOf, &Segment), VoxelError> {
        let segment = self
            .segments()
            .get(segment as usize)
            .ok_or_else(|| cache_error(&self.dir, format!("segment {segment}")))?;
        let levels = effective_levels(segment.resolution, self.index.lod_levels()).0;
        let &(edge, size) = levels
            .get(usize::from(lod))
            .ok_or(VoxelError::BadLevel(lod))?;
        let stored = if size == 1 { 0 } else { lod };
        Ok((LevelOf { edge, size, stored }, segment))
    }

    /// The keyframe of the valid segment that holds `t_ns`, of level 0.
    fn at(&self, t_ns: i64) -> Result<KeyframeRef, StateError> {
        if let Some(keyframe) = self.index.keyframe_at(0, t_ns) {
            return Ok(keyframe);
        }
        match self
            .validity()
            .iter()
            .find(|v| v.t0_ns <= t_ns && t_ns < v.t1_ns)
        {
            Some(v) if !v.valid => Err(StateError::Invalid(v.clone())),
            _ => Err(StateError::NoData),
        }
    }

    /// The deltas of a level in `segment` with `after < t_ns <= until`.
    fn deltas_of(&self, lod: u8, segment: u32, after: i64, until: i64) -> Vec<DeltaRef> {
        let mut deltas = self.index.deltas_between(lod, after, until);
        deltas.retain(|d| d.segment == segment);
        deltas
    }

    /// The map of `lod` in `segment` after every update up to `t_ns`, and the last of them.
    /// With `within`, a box and the voxel edge of the level, only the blocks that reach the box:
    /// much less work for a small box of a large map.
    fn rebuild(
        &self,
        segment: u32,
        lod: u8,
        t_ns: i64,
        within: Option<(&CropBox, f64)>,
    ) -> Result<(BlockStore, KeyframeRef, Option<DeltaRef>), VoxelError> {
        let keyframe = self
            .index
            .segment_keyframe(lod, segment, t_ns)
            .ok_or_else(|| cache_error(&self.dir, format!("no keyframe of level {lod}")))?;
        let mut store = BlockStore::new();
        let keep = |key| within.is_none_or(|(area, edge)| reaches(key, edge, area));
        match within {
            Some(_) => self
                .index
                .read_keyframe_groups(&keyframe, |group| store.add_group_within(group, keep))?,
            None => store.replace_full(&self.index.read_keyframe(&keyframe)?)?,
        }
        let deltas = self.deltas_of(lod, segment, keyframe.t_ns, t_ns);
        for delta in &deltas {
            let changes = self.index.read_delta(delta)?;
            match within {
                Some(_) => store.apply_delta_within(&changes, keep)?,
                None => drop(store.apply_delta(&changes)?),
            }
        }
        Ok((store, keyframe, deltas.last().cloned()))
    }

    /// With `only`, of that block alone.
    fn first_seen(&self, segment: u32, only: Option<BlockKey>) -> Result<FirstSeen, VoxelError> {
        FirstSeen::read(&self.dir.join(FIRST_SEEN_FILE), segment, only)
    }

    fn answer(
        &self,
        segment: u32,
        t_ns: i64,
        lod: u8,
        crop: Option<(CropBox, CropMode)>,
        seen: Option<(u16, u16)>,
    ) -> Result<StateAt, VoxelError> {
        let (level, _) = self.level(segment, lod)?;
        let at_ns = t_ns;
        // the time filter works on the whole map
        let within = match &crop {
            Some((area, CropMode::Inside)) if seen.is_none() => Some((area, level.edge)),
            _ => None,
        };
        let (mut store, keyframe, last) = self.rebuild(segment, level.stored, t_ns, within)?;
        // Levels get no record for an update that changes nothing in them.
        let native = if level.stored == 0 {
            last
        } else {
            let keyframe = self.index.segment_keyframe(0, segment, t_ns);
            let after = keyframe.as_ref().map_or(i64::MIN, |k| k.t_ns);
            self.deltas_of(0, segment, after, t_ns).pop()
        };
        let (t_ns, session, sequence) = match native {
            Some(d) => (d.t_ns, d.session, d.sequence),
            None => {
                let k = self
                    .index
                    .segment_keyframe(0, segment, t_ns)
                    .unwrap_or(keyframe);
                (k.t_ns, k.session, k.sequence)
            }
        };
        if let Some((from, to)) = seen {
            store = self.seen_in(&store, segment, at_ns, level.size, from, to)?;
        }
        let full_bytes = store.to_full_bytes(level.edge, crop)?;
        Ok(StateAt {
            t_ns,
            session,
            sequence,
            resolution: level.edge,
            lod,
            voxels: count_voxels(&full_bytes),
            full_bytes,
        })
    }

    /// The voxels of `store` first seen in `from..to`.
    fn seen_in(
        &self,
        store: &BlockStore,
        segment: u32,
        t_ns: i64,
        size: u32,
        from: u16,
        to: u16,
    ) -> Result<BlockStore, VoxelError> {
        let seen = self.first_seen(segment, None)?;
        // A coarse voxel is seen when its first fine voxel is, also one that is gone by now.
        let coarse = if size > 1 {
            let mut coarse = seen.coarsen(size);
            let (fine, ..) = self.rebuild(segment, 0, t_ns, None)?;
            let size = i32::try_from(size).unwrap_or(i32::MAX);
            for (key, mask) in fine.blocks() {
                for (voxel, _) in voxels_of(key, mask & !seen.mask(key)) {
                    coarse.insert(voxel.map(|c| c.div_euclid(size)), 0);
                }
            }
            Some(coarse)
        } else {
            None
        };
        // Not recorded: there from the start of the segment.
        let second = |voxel: [i32; 3]| match &coarse {
            Some(coarse) => coarse.get(&voxel).copied().unwrap_or(0),
            None => seen.second(voxel).unwrap_or(0),
        };
        let mut out = BlockStore::new();
        for (key, mask) in store.blocks() {
            let mut kept = 0;
            for (voxel, bit) in voxels_of(key, mask) {
                if (from..to).contains(&second(voxel)) {
                    kept |= 1 << bit;
                }
            }
            out.set(key, kept);
        }
        Ok(out)
    }

    pub fn state_at(&self, q: &StateQuery) -> Result<StateAt, StateError> {
        let keyframe = self.at(q.t_ns)?;
        Ok(self.answer(keyframe.segment, q.t_ns, q.lod, q.crop.clone(), q.seen)?)
    }

    /// The map at the end of the last segment.
    pub fn final_state(
        &self,
        lod: u8,
        crop: Option<(CropBox, CropMode)>,
    ) -> Result<StateAt, StateError> {
        let last = self
            .segments()
            .len()
            .checked_sub(1)
            .ok_or(StateError::NoData)? as u32;
        // Its first map was too large to be kept.
        if self.index.segment_keyframe(0, last, i64::MAX).is_none() {
            return Err(StateError::NoData);
        }
        Ok(self.answer(last, i64::MAX, lod, crop, None)?)
    }

    /// The changes of `lod` with `t0_ns < t_ns <= t1_ns`, at most `max_bytes` unless the records
    /// of the first time alone are more.
    pub fn deltas(
        &self,
        t0_ns: i64,
        t1_ns: i64,
        lod: u8,
        max_bytes: usize,
    ) -> Result<DeltaChunk, VoxelError> {
        let segments = self.segments().len() as u32;
        let mut known = segments == 0;
        // `(t_ns, delta)`, `None` a break. Sorted by time, breaks after the deltas of theirs.
        let mut records: Vec<(i64, Option<DeltaRef>)> = Vec::new();
        for segment in 0..segments {
            match self.level(segment, lod) {
                Ok((level, _)) => {
                    known = true;
                    let deltas = self.deltas_of(level.stored, segment, t0_ns, t1_ns);
                    records.extend(deltas.into_iter().map(|d| (d.t_ns, Some(d))));
                }
                Err(VoxelError::BadLevel(_)) => {}
                Err(e) => return Err(e),
            }
        }
        if !known {
            return Err(VoxelError::BadLevel(lod));
        }
        let mut breaks: Vec<i64> = self
            .validity()
            .iter()
            .filter(|v| !v.valid)
            .map(|v| v.t0_ns)
            .chain(self.segments().iter().map(|s| s.t0_ns))
            .chain(self.index.replaced_ns().iter().copied())
            .filter(|&t| t0_ns < t && t <= t1_ns)
            .collect();
        breaks.sort_unstable();
        breaks.dedup();
        records.extend(breaks.into_iter().map(|t| (t, None)));
        records.sort_by_key(|(t, delta)| (*t, delta.is_none()));

        let mut bytes = Vec::new();
        for time in records.chunk_by(|a, b| a.0 == b.0) {
            let start = bytes.len();
            for (t_ns, delta) in time {
                bytes.extend_from_slice(&t_ns.to_le_bytes());
                match delta {
                    Some(delta) => {
                        bytes.extend_from_slice(&delta.blocks.to_le_bytes());
                        bytes.extend(self.index.read_delta(delta)?);
                    }
                    None => bytes.extend_from_slice(&BREAK_BLOCKS.to_le_bytes()),
                }
            }
            if start > 0 && bytes.len() > max_bytes {
                bytes.truncate(start);
                return Ok(DeltaChunk {
                    bytes,
                    truncated: true,
                });
            }
        }
        Ok(DeltaChunk {
            bytes,
            truncated: false,
        })
    }

    /// The voxel of level `lod` at `world_m`, meters in the r3v world, at `t_ns`. A coarse voxel
    /// is first seen when its first fine voxel is.
    pub fn probe(&self, t_ns: i64, world_m: [f64; 3], lod: u8) -> Result<Probe, StateError> {
        let segment = self.at(t_ns)?.segment;
        let (level, _) = self.level(segment, lod)?;
        let voxel = world_m.map(|m| (m / level.edge).floor() as i32);
        let (key, bit) = block_of(voxel);
        // a box counts voxels by their centre
        let centre = voxel.map(|v| (f64::from(v) + 0.5) * level.edge);
        let area = CropBox {
            min: centre,
            max: centre,
        };
        let (store, ..) = self.rebuild(segment, level.stored, t_ns, Some((&area, level.edge)))?;
        let present = store.get(key) >> bit & 1 == 1;
        let second = if level.size == 1 {
            let seen = self.first_seen(segment, Some(key))?;
            seen.second(voxel)
                .or(present.then_some(0))
                .map(|s| (s, seen))
        } else {
            self.coarse_second(segment, t_ns, voxel, level.size)?
        };
        Ok(Probe {
            present,
            first_seen_ns: second
                .map(|(s, seen)| seen.time_ns(s))
                .filter(|&first| first <= t_ns),
            resolution: level.edge,
        })
    }

    /// When the first fine voxel of the coarse `voxel` was seen, with what tells its time.
    fn coarse_second(
        &self,
        segment: u32,
        t_ns: i64,
        voxel: [i32; 3],
        size: u32,
    ) -> Result<Option<(u16, FirstSeen)>, VoxelError> {
        let (native, _) = self.level(segment, 0)?;
        let edge = native.edge * f64::from(size);
        let area = CropBox {
            min: voxel.map(|v| f64::from(v) * edge),
            max: voxel.map(|v| f64::from(v + 1) * edge),
        };
        let seen = FirstSeen::read_where(
            &self.dir.join(FIRST_SEEN_FILE),
            segment,
            Some(&|key| reaches(key, native.edge, &area)),
        )?;
        let size = i32::try_from(size).unwrap_or(i32::MAX);
        let inside = |fine: [i32; 3]| fine.map(|c| c.div_euclid(size)) == voxel;
        let recorded = seen
            .voxels()
            .filter(|&(fine, _)| inside(fine))
            .map(|(_, second)| second)
            .min();
        // Not recorded: there from the start of the segment.
        let (fine, ..) = self.rebuild(segment, 0, t_ns, Some((&area, native.edge)))?;
        let is_initial = fine.blocks().any(|(key, mask)| {
            voxels_of(key, mask & !seen.mask(key)).any(|(fine, _)| inside(fine))
        });
        Ok(if is_initial { Some(0) } else { recorded }.map(|s| (s, seen)))
    }

    pub fn info(&self) -> VoxelInfo {
        let summary = self.index.final_map();
        VoxelInfo {
            levels: self
                .segments()
                .last()
                .map_or_else(Vec::new, |s| self.levels_of(s)),
            voxels_per_level: summary.voxels_per_level.clone(),
            extent: CropBox {
                min: summary.min,
                max: summary.max,
            },
            segments: self.segments().to_vec(),
        }
    }
}
