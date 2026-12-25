//! The occupancy store: one 32 bit mask per 4x4x2 block.
//!
//! A FULL group is converted at the edges: page `p` of a group is the 4x4x4 block at the Morton
//! decoded position (x in the lowest bit), and its `u64` word has bit `lx | ly << 2 | lz << 4`,
//! so the low 32 bits are the block at `lz` 0 to 1 and the high 32 bits the one at `lz` 2 to 3.

use std::collections::{BTreeMap, HashMap};
use std::io::{self, Write};

use crate::wire::{
    BlockKey, MAX_PAYLOAD_BYTES, MAX_STORE_BLOCKS, VoxelError, WIRE_BLOCK_BYTES, WIRE_GROUP_BYTES,
};

/// Voxels along one edge of a FULL group.
const GROUP_EDGE: i32 = 64;
/// Bytes of the key in front of the page words of a group.
const GROUP_KEY_BYTES: usize = 16;

/// An axis aligned box in meters in the r3v Y-up world, borders included.
#[derive(Clone, PartialEq, Debug)]
pub struct CropBox {
    pub min: [f64; 3],
    pub max: [f64; 3],
}

/// Which voxels of a crop are kept; a voxel is inside when its center is in the box.
#[derive(Clone, Copy, PartialEq, Eq, Debug)]
pub enum CropMode {
    Inside,
    Outside,
}

/// A whole map as FULL groups, written one group at a time, so the bytes are never all in
/// memory.
pub(crate) struct FullGroups {
    /// Every block of the map, the blocks of one group next to each other, groups ascending.
    blocks: Vec<(BlockKey, u32)>,
    groups: usize,
}

impl FullGroups {
    /// Bytes [`FullGroups::write_to`] writes.
    pub(crate) fn len_bytes(&self) -> usize {
        self.groups * WIRE_GROUP_BYTES
    }

    pub(crate) fn len_blocks(&self) -> usize {
        self.blocks.len()
    }

    /// The bytes of [`BlockStore::to_full_bytes`] without a crop.
    pub(crate) fn write_to(&self, out: &mut impl Write) -> io::Result<()> {
        let mut bytes = vec![0; WIRE_GROUP_BYTES];
        for group in self.blocks.chunk_by(|a, b| group_of(a.0) == group_of(b.0)) {
            bytes.fill(0);
            for (axis, value) in group_of(group[0].0).iter().enumerate() {
                bytes[4 * axis..4 * axis + 4].copy_from_slice(&value.to_le_bytes());
            }
            for &(key, mask) in group {
                let at = word_offset(key);
                bytes[at..at + 4].copy_from_slice(&mask.to_le_bytes());
            }
            out.write_all(&bytes)?;
        }
        Ok(())
    }
}

/// Where the mask of the block at `key` is inside its group.
fn word_offset(key: BlockKey) -> usize {
    // Four bytes per half of a page word: the low half is at lz 0, the high one at 2.
    let half = usize::from(key.z.rem_euclid(4) == 2);
    GROUP_KEY_BYTES + 8 * page_of(key) + 4 * half
}

/// The occupied voxels of a map, by block. A mask of 0 is never stored.
#[derive(Clone, Default, PartialEq, Debug)]
pub struct BlockStore {
    blocks: HashMap<BlockKey, u32>,
}

fn i32_at(bytes: &[u8], at: usize) -> i32 {
    i32::from_le_bytes(bytes[at..at + 4].try_into().expect("4 bytes"))
}

fn check_blocks(count: usize) -> Result<(), VoxelError> {
    if count > MAX_STORE_BLOCKS {
        Err(VoxelError::TooBig(count as u64))
    } else {
        Ok(())
    }
}

fn check_length(payload: &[u8], unit: usize) -> Result<(), VoxelError> {
    if payload.len().is_multiple_of(unit) {
        Ok(())
    } else {
        Err(VoxelError::BadLength {
            len: payload.len(),
            unit,
        })
    }
}

/// The x, y and z of page `page` inside its group, in pages (0 to 15).
fn page_position(page: usize) -> [i32; 3] {
    let axis = |a: usize| (0..4).fold(0, |v, i| v | (((page >> (3 * i + a)) & 1) << i) as i32);
    [axis(0), axis(1), axis(2)]
}

/// The page of the block at `key` inside its group.
fn page_of(key: BlockKey) -> usize {
    let at = |v: i32| (v.rem_euclid(GROUP_EDGE) / 4) as usize;
    let (x, y, z) = (at(key.x), at(key.y), at(key.z));
    (0..4).fold(0, |page, i| {
        page | ((x >> i) & 1) << (3 * i)
            | ((y >> i) & 1) << (3 * i + 1)
            | ((z >> i) & 1) << (3 * i + 2)
    })
}

/// The key of the group that holds the block at `key`.
fn group_of(key: BlockKey) -> [i32; 3] {
    [key.x, key.y, key.z].map(|v| v.div_euclid(GROUP_EDGE))
}

/// The bits of `mask` whose voxel center is inside `crop`.
fn inside_bits(key: BlockKey, mask: u32, resolution: f64, crop: &CropBox) -> u32 {
    let origin = [key.x, key.y, key.z];
    let mut inside = 0;
    let mut rest = mask;
    while rest != 0 {
        let bit = rest.trailing_zeros();
        rest &= rest - 1;
        let local = [bit & 3, (bit >> 2) & 3, bit >> 4];
        let is_in = (0..3).all(|a| {
            let voxel = f64::from(origin[a]) + f64::from(local[a]);
            let center = (voxel + 0.5) * resolution;
            center >= crop.min[a] && center <= crop.max[a]
        });
        if is_in {
            inside |= 1 << bit;
        }
    }
    inside
}

/// The first voxel of a FULL group, from its key.
fn group_origin(group: &[u8; WIRE_GROUP_BYTES]) -> Result<[i32; 3], VoxelError> {
    let key = [i32_at(group, 0), i32_at(group, 4), i32_at(group, 8)];
    // The last voxel of the group must still be an i32.
    let range = i32::MIN / GROUP_EDGE..=i32::MAX / GROUP_EDGE;
    if !key.iter().all(|v| range.contains(v)) {
        return Err(VoxelError::Unaligned {
            x: key[0],
            y: key[1],
            z: key[2],
        });
    }
    Ok(key.map(|v| v * GROUP_EDGE))
}

/// The non empty blocks of a FULL group with first voxel `[x, y, z]`.
fn group_blocks(
    group: &[u8; WIRE_GROUP_BYTES],
    [x, y, z]: [i32; 3],
    mut each: impl FnMut(BlockKey, u32),
) {
    for (page, word) in group[GROUP_KEY_BYTES..]
        .as_chunks::<8>()
        .0
        .iter()
        .enumerate()
    {
        let word = u64::from_le_bytes(*word);
        if word == 0 {
            continue;
        }
        let [px, py, pz] = page_position(page);
        for (half, mask) in [word as u32, (word >> 32) as u32].into_iter().enumerate() {
            if mask != 0 {
                let key = BlockKey {
                    x: x + 4 * px,
                    y: y + 4 * py,
                    z: z + 4 * pz + 2 * half as i32,
                };
                each(key, mask);
            }
        }
    }
}

/// Whether a voxel centre of the block at `key` can lie in `crop`.
pub(crate) fn reaches(key: BlockKey, resolution: f64, crop: &CropBox) -> bool {
    let origin = [key.x, key.y, key.z];
    let edge = [4.0, 4.0, 2.0];
    (0..3).all(|a| {
        let first = (f64::from(origin[a]) + 0.5) * resolution;
        let last = (f64::from(origin[a]) + edge[a] - 0.5) * resolution;
        first <= crop.max[a] && last >= crop.min[a]
    })
}

impl BlockStore {
    pub fn new() -> Self {
        Self::default()
    }

    /// Applies a DELTA payload: each block replaces the stored mask, mask 0 clears it. The whole
    /// payload is checked first, so a bad one changes nothing. Returns the keys whose mask is
    /// different afterwards, each once, in payload order. The stored blocks plus the payload
    /// blocks may be at most [`MAX_STORE_BLOCKS`].
    pub fn apply_delta(&mut self, payload: &[u8]) -> Result<Vec<BlockKey>, VoxelError> {
        let changed = self.apply_delta_replacing(payload)?;
        Ok(changed.into_iter().map(|(key, _)| key).collect())
    }

    /// [`BlockStore::apply_delta`], also giving the mask each changed block had before.
    pub(crate) fn apply_delta_replacing(
        &mut self,
        payload: &[u8],
    ) -> Result<Vec<(BlockKey, u32)>, VoxelError> {
        self.apply_delta_keeping(payload, |_| true)
    }

    /// [`BlockStore::apply_delta`] for the blocks `keep` says yes to; the others stay out.
    pub(crate) fn apply_delta_within(
        &mut self,
        payload: &[u8],
        keep: impl Fn(BlockKey) -> bool,
    ) -> Result<(), VoxelError> {
        self.apply_delta_keeping(payload, keep).map(drop)
    }

    fn apply_delta_keeping(
        &mut self,
        payload: &[u8],
        keep: impl Fn(BlockKey) -> bool,
    ) -> Result<Vec<(BlockKey, u32)>, VoxelError> {
        check_length(payload, WIRE_BLOCK_BYTES)?;
        check_blocks(self.blocks.len() + payload.len() / WIRE_BLOCK_BYTES)?;
        let blocks = || {
            payload.as_chunks::<WIRE_BLOCK_BYTES>().0.iter().map(|b| {
                let key = BlockKey {
                    x: i32_at(b, 0),
                    y: i32_at(b, 4),
                    z: i32_at(b, 8),
                };
                (key, i32_at(b, 12) as u32)
            })
        };
        if let Some((key, _)) = blocks().find(|(k, _)| k.x % 4 != 0 || k.y % 4 != 0 || k.z % 2 != 0)
        {
            return Err(VoxelError::Unaligned {
                x: key.x,
                y: key.y,
                z: key.z,
            });
        }
        // The masks before this payload, in the order the keys first appear.
        let mut before = Vec::new();
        let mut seen = HashMap::new();
        for (key, mask) in blocks().filter(|&(key, _)| keep(key)) {
            seen.entry(key).or_insert_with(|| {
                before.push((key, self.get(key)));
            });
            if mask == 0 {
                self.blocks.remove(&key);
            } else {
                self.blocks.insert(key, mask);
            }
        }
        Ok(before
            .into_iter()
            .filter(|&(key, old)| self.get(key) != old)
            .collect())
    }

    /// Replaces the whole map with a FULL payload; an empty one clears it. A bad payload changes
    /// nothing.
    pub fn replace_full(&mut self, payload: &[u8]) -> Result<(), VoxelError> {
        self.replace_full_returning(payload).map(drop)
    }

    /// [`BlockStore::replace_full`], giving back the map it replaced.
    pub(crate) fn replace_full_returning(&mut self, payload: &[u8]) -> Result<Self, VoxelError> {
        check_length(payload, WIRE_GROUP_BYTES)?;
        let groups = || payload.as_chunks::<WIRE_GROUP_BYTES>().0.iter();
        let mut origins = Vec::with_capacity(payload.len() / WIRE_GROUP_BYTES);
        for group in groups() {
            origins.push(group_origin(group)?);
        }
        let halves = groups()
            .flat_map(|g| g[GROUP_KEY_BYTES..].as_chunks::<4>().0)
            .filter(|half| **half != [0; 4])
            .count();
        check_blocks(halves)?;
        let mut blocks = HashMap::with_capacity(halves);
        for (group, origin) in groups().zip(origins) {
            group_blocks(group, origin, |key, mask| {
                blocks.insert(key, mask);
            });
        }
        let blocks = std::mem::replace(&mut self.blocks, blocks);
        Ok(Self { blocks })
    }

    /// Adds the blocks of one group of a FULL payload that `keep` says yes to: the payload of a
    /// large map group by group, without holding it whole.
    pub(crate) fn add_group_within(
        &mut self,
        group: &[u8; WIRE_GROUP_BYTES],
        keep: impl Fn(BlockKey) -> bool,
    ) -> Result<(), VoxelError> {
        let origin = group_origin(group)?;
        group_blocks(group, origin, |key, mask| {
            if keep(key) {
                self.blocks.insert(key, mask);
            }
        });
        check_blocks(self.blocks.len())
    }

    /// The mask of the block at `key`, 0 when it is empty.
    pub fn get(&self, key: BlockKey) -> u32 {
        self.blocks.get(&key).copied().unwrap_or(0)
    }

    /// Stores `mask` at `key`, which must be a block origin; 0 clears it.
    pub(crate) fn set(&mut self, key: BlockKey, mask: u32) {
        if mask == 0 {
            self.blocks.remove(&key);
        } else {
            self.blocks.insert(key, mask);
        }
    }

    pub fn len_blocks(&self) -> usize {
        self.blocks.len()
    }

    pub fn voxel_count(&self) -> u64 {
        self.blocks
            .values()
            .map(|m| u64::from(m.count_ones()))
            .sum()
    }

    /// The non empty blocks, in no particular order.
    pub fn blocks(&self) -> impl Iterator<Item = (BlockKey, u32)> + '_ {
        self.blocks.iter().map(|(&k, &m)| (k, m))
    }

    /// The whole map, ready to be written group by group; 16 bytes per block. Output above
    /// `max_bytes` is [`VoxelError::TooBig`].
    pub(crate) fn full_groups(&self, max_bytes: usize) -> Result<FullGroups, VoxelError> {
        let mut blocks: Vec<(BlockKey, u32)> = self.blocks().collect();
        blocks.sort_unstable_by_key(|&(key, _)| group_of(key));
        let groups = blocks
            .chunk_by(|a, b| group_of(a.0) == group_of(b.0))
            .count();
        let bytes = groups * WIRE_GROUP_BYTES;
        if bytes > max_bytes {
            return Err(VoxelError::TooBig(bytes as u64));
        }
        Ok(FullGroups { blocks, groups })
    }

    /// The map as uncompressed FULL groups in ascending key order, cut to `crop` when given.
    /// `resolution` places the voxels for the crop. Output above [`MAX_PAYLOAD_BYTES`] is
    /// [`VoxelError::TooBig`].
    pub fn to_full_bytes(
        &self,
        resolution: f64,
        crop: Option<(CropBox, CropMode)>,
    ) -> Result<Vec<u8>, VoxelError> {
        let kept = |key: BlockKey, mask: u32| match &crop {
            None => mask,
            Some((area, mode)) => {
                let inside = inside_bits(key, mask, resolution, area);
                match mode {
                    CropMode::Inside => inside,
                    CropMode::Outside => mask & !inside,
                }
            }
        };
        // Group key -> offset of its group in the output.
        let mut groups = BTreeMap::new();
        for (key, mask) in self.blocks() {
            if kept(key, mask) != 0 {
                groups.insert(group_of(key), 0);
            }
        }
        let bytes = groups.len() * WIRE_GROUP_BYTES;
        if bytes > MAX_PAYLOAD_BYTES {
            return Err(VoxelError::TooBig(bytes as u64));
        }
        let mut out = vec![0; bytes];
        for (index, (group, offset)) in groups.iter_mut().enumerate() {
            *offset = index * WIRE_GROUP_BYTES;
            for (axis, value) in group.iter().enumerate() {
                let at = *offset + 4 * axis;
                out[at..at + 4].copy_from_slice(&value.to_le_bytes());
            }
        }
        for (key, mask) in self.blocks() {
            let mask = kept(key, mask);
            if mask == 0 {
                continue;
            }
            let at = groups[&group_of(key)] + word_offset(key);
            out[at..at + 4].copy_from_slice(&mask.to_le_bytes());
        }
        Ok(out)
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::testing::{Block, delta_payload, full_payload};

    #[test]
    fn a_map_built_within_a_box_cuts_to_the_same_bytes() {
        // every block of a grid once, on both sides of every face of the box; by `i % 5` the
        // delta replaces (0), clears (1) or adds (4) a block and leaves the others (2, 3) alone
        let (mut first, mut later, mut full_only) = (Vec::new(), Vec::new(), Vec::new());
        let mut i = 0_u32;
        for x in -20..20 {
            for y in -6..6 {
                for z in -30..30 {
                    let (x, y, z) = (4 * x, 4 * y, 2 * z);
                    let mask = i.wrapping_mul(0x9e37_79b9) | 1;
                    match i % 5 {
                        0 => {
                            first.push((x, y, z, mask));
                            later.push((x, y, z, !mask | 2));
                        }
                        1 => {
                            first.push((x, y, z, mask));
                            later.push((x, y, z, 0));
                        }
                        4 => later.push((x, y, z, mask)),
                        _ => {
                            first.push((x, y, z, mask));
                            full_only.push((BlockKey { x, y, z }, mask));
                        }
                    }
                    i += 1;
                }
            }
        }
        let area = CropBox {
            min: [-1.05, -0.33, -0.99],
            max: [0.51, 0.31, 0.77],
        };

        let mut whole = BlockStore::new();
        whole.replace_full(&full_payload(&first)).unwrap();
        whole.apply_delta(&delta_payload(&later)).unwrap();
        let mut within = BlockStore::new();
        let keep = |key| reaches(key, 0.02, &area);
        for group in full_payload(&first).as_chunks::<WIRE_GROUP_BYTES>().0 {
            within.add_group_within(group, keep).unwrap();
        }
        within
            .apply_delta_within(&delta_payload(&later), keep)
            .unwrap();

        let untouched: Vec<_> = full_only.iter().filter(|&&(key, _)| keep(key)).collect();
        assert!(!untouched.is_empty());
        for &&(key, mask) in &untouched {
            assert_eq!(within.get(key), mask, "{key:?}");
        }
        assert!(within.len_blocks() < whole.len_blocks() / 2);
        let crop = Some((area.clone(), CropMode::Inside));
        assert_eq!(
            within.to_full_bytes(0.02, crop.clone()).unwrap(),
            whole.to_full_bytes(0.02, crop).unwrap()
        );
    }

    #[test]
    fn full_groups_stream_the_bytes_of_to_full_bytes() {
        let blocks: Vec<Block> = (0..2000_i32)
            .map(|i| {
                let at = |m: i32, n: i32| (i * m % n) - n / 2;
                (4 * at(7, 90), 4 * at(11, 50), 2 * at(13, 70), i as u32 | 1)
            })
            .collect();
        let mut store = BlockStore::new();
        store.apply_delta(&delta_payload(&blocks)).unwrap();
        for store in [store, BlockStore::new()] {
            let want = store.to_full_bytes(0.02, None).unwrap();
            let groups = store.full_groups(MAX_PAYLOAD_BYTES).unwrap();
            assert_eq!(groups.len_bytes(), want.len());
            let mut got = Vec::new();
            groups.write_to(&mut got).unwrap();
            assert_eq!(got, want);
        }
    }
}
