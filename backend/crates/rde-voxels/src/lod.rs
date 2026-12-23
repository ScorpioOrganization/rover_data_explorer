//! The coarser levels of a map: a coarse voxel is set while at least `threshold` of the fine
//! voxels of its cube are, the rule of r3v-voxelizer (`MapDownsampler`).

use std::collections::{BTreeMap, HashSet};

use crate::store::BlockStore;
use crate::wire::{BlockKey, VoxelError};

/// The block that holds `voxel` and the bit of the voxel in its mask.
pub(crate) fn block_of(voxel: [i32; 3]) -> (BlockKey, u32) {
    let [x, y, z] = voxel;
    let key = BlockKey {
        x: x.div_euclid(4) * 4,
        y: y.div_euclid(4) * 4,
        z: z.div_euclid(2) * 2,
    };
    let bit = x.rem_euclid(4) | y.rem_euclid(4) << 2 | z.rem_euclid(2) << 4;
    (key, bit as u32)
}

/// The voxels of the set bits of `mask`, with their bit.
pub(crate) fn voxels_of(key: BlockKey, mask: u32) -> impl Iterator<Item = ([i32; 3], u32)> {
    (0..32)
        .filter(move |bit| mask >> bit & 1 == 1)
        .map(move |bit| {
            let b = bit as i32;
            let voxel = [key.x + (b & 3), key.y + (b >> 2 & 3), key.z + (b >> 4)];
            (voxel, bit)
        })
}

/// The levels of a segment recorded at `native`, as `(edge in meters, native voxels per edge)`,
/// and the configured levels that are left out because they are no multiple of `native`.
/// Level 0 is `native`; the first configured level stands for it. A level finer than `native`
/// collapses to it.
pub(crate) fn effective_levels(native: f64, configured: &[f64]) -> (Vec<(f64, u32)>, Vec<f64>) {
    let (mut levels, mut left_out) = (vec![(native, 1)], Vec::new());
    for &edge in configured.iter().skip(1) {
        let ratio = edge / native;
        if ratio <= 1.0 + 1e-6 {
            levels.push((native, 1));
        } else if (ratio - ratio.round()).abs() < 1e-6 && ratio < f64::from(i32::MAX) {
            levels.push((edge, ratio.round() as u32));
        } else {
            left_out.push(edge);
        }
    }
    (levels, left_out)
}

/// One coarse map, kept up to date from the changes of the fine one. It holds no copy of the
/// fine map and no counts: the fine voxels of a touched cube are counted again.
#[derive(Debug)]
pub(crate) struct Level {
    size: i32,
    threshold: u32,
    coarse: BlockStore,
    /// Coarse blocks touched since the changes were last taken, with their mask then.
    changed: BTreeMap<BlockKey, u32>,
}

/// Whether at least `threshold` voxels of `fine` are set in the cube of `size^3` voxels of the
/// coarse voxel `voxel`.
fn is_set(fine: &BlockStore, voxel: [i32; 3], size: i32, threshold: u32) -> bool {
    let low = voxel.map(|v| i64::from(v) * i64::from(size));
    let high = low.map(|v| v + i64::from(size));
    // The origins of the blocks that overlap the cube along one axis.
    let origins = |axis: usize, edge: i64| {
        (low[axis].div_euclid(edge)..=(high[axis] - 1).div_euclid(edge))
            .map(move |i| (i * edge) as i32)
    };
    let mut count = 0;
    for x in origins(0, 4) {
        for y in origins(1, 4) {
            for z in origins(2, 2) {
                let key = BlockKey { x, y, z };
                let mask = fine.get(key);
                if mask == 0 {
                    continue;
                }
                // A block of 4x4x2 voxels lies in one cube whose edge is a multiple of 4.
                count += if size % 4 == 0 {
                    mask.count_ones()
                } else {
                    voxels_of(key, mask)
                        .filter(|(v, _)| {
                            (0..3).all(|a| (low[a]..high[a]).contains(&i64::from(v[a])))
                        })
                        .count() as u32
                };
                if count >= threshold {
                    return true;
                }
            }
        }
    }
    false
}

impl Level {
    pub(crate) fn new(size: u32, threshold: u32) -> Self {
        Self {
            size: i32::try_from(size.max(1)).unwrap_or(i32::MAX),
            threshold: threshold.max(1),
            coarse: BlockStore::new(),
            changed: BTreeMap::new(),
        }
    }

    pub(crate) fn coarse(&self) -> &BlockStore {
        &self.coarse
    }

    /// Calls `f` with every coarse voxel that has a voxel of `mask` of the fine block at `key`.
    fn coarse_of(&self, key: BlockKey, mask: u32, mut f: impl FnMut([i32; 3])) {
        let size = self.size;
        let coarse = |v: [i32; 3]| v.map(|c| c.div_euclid(size));
        if size % 4 == 0 {
            if mask != 0 {
                f(coarse([key.x, key.y, key.z]));
            }
        } else {
            for (voxel, _) in voxels_of(key, mask) {
                f(coarse(voxel));
            }
        }
    }

    fn set(&mut self, voxel: [i32; 3], present: bool) {
        let (key, bit) = block_of(voxel);
        let mask = self.coarse.get(key);
        let new = if present {
            mask | 1 << bit
        } else {
            mask & !(1 << bit)
        };
        if new != mask {
            self.changed.entry(key).or_insert(mask);
            self.coarse.set(key, new);
        }
    }

    /// Makes the coarse map of the whole of `fine` anew.
    pub(crate) fn rebuild(&mut self, fine: &BlockStore) {
        self.coarse = BlockStore::new();
        self.changed.clear();
        for (key, mask) in fine.blocks() {
            let mut cubes = Vec::new();
            self.coarse_of(key, mask, |v| cubes.push(v));
            cubes.dedup();
            for voxel in cubes {
                let (at, bit) = block_of(voxel);
                if self.coarse.get(at) >> bit & 1 == 0
                    && (self.threshold == 1 || is_set(fine, voxel, self.size, self.threshold))
                {
                    self.set(voxel, true);
                }
            }
        }
    }

    /// Follows a DELTA: `fine` is the map after it, `changed` its changed blocks with the masks
    /// they had before.
    pub(crate) fn update(&mut self, fine: &BlockStore, changed: &[(BlockKey, u32)]) {
        let mut cubes = HashSet::new();
        for &(key, old) in changed {
            self.coarse_of(key, old ^ fine.get(key), |v| {
                cubes.insert(v);
            });
        }
        for voxel in cubes {
            self.set(voxel, is_set(fine, voxel, self.size, self.threshold));
        }
    }

    /// The DELTA payload of the coarse blocks that differ since the previous call.
    pub(crate) fn take_changes(&mut self) -> Vec<u8> {
        let mut out = Vec::new();
        for (key, old) in std::mem::take(&mut self.changed) {
            let mask = self.coarse.get(key);
            if mask != old {
                for v in [key.x, key.y, key.z] {
                    out.extend_from_slice(&v.to_le_bytes());
                }
                out.extend_from_slice(&mask.to_le_bytes());
            }
        }
        out
    }
}

/// A coarser copy of a map given as FULL and DELTA payloads; a DELTA costs the cubes it touches
/// only.
#[derive(Debug)]
pub struct Downsampler {
    fine: BlockStore,
    level: Level,
}

impl Downsampler {
    /// `size` fine voxels per coarse voxel edge; a `size` or `threshold` of 0 counts as 1.
    pub fn new(size: u32, threshold: u32) -> Self {
        Self {
            fine: BlockStore::new(),
            level: Level::new(size, threshold),
        }
    }

    /// Replaces the fine map with a FULL payload. The next [`Downsampler::take_changes`] returns
    /// every present coarse block.
    pub fn replace_full(&mut self, full_payload: &[u8]) -> Result<(), VoxelError> {
        self.fine.replace_full(full_payload)?;
        self.level.rebuild(&self.fine);
        Ok(())
    }

    /// Applies the blocks of a DELTA payload to the fine map.
    pub fn apply_blocks(&mut self, delta_payload: &[u8]) -> Result<(), VoxelError> {
        let changed = self.fine.apply_delta_replacing(delta_payload)?;
        self.level.update(&self.fine, &changed);
        Ok(())
    }

    /// DELTA payload in coarse coordinates of what changed since the previous call.
    pub fn take_changes(&mut self) -> Vec<u8> {
        self.level.take_changes()
    }

    /// FULL payload of the coarse map.
    pub fn all(&self) -> Result<Vec<u8>, VoxelError> {
        // The resolution only places voxels for a crop.
        self.level.coarse().to_full_bytes(1.0, None)
    }
}
