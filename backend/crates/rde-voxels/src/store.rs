//! The occupancy store: one 32 bit mask per 4x4x2 block.
//!
//! A FULL group is converted at the edges: page `p` of a group is the 4x4x4 block at the Morton
//! decoded position (x in the lowest bit), and its `u64` word has bit `lx | ly << 2 | lz << 4`,
//! so the low 32 bits are the block at `lz` 0 to 1 and the high 32 bits the one at `lz` 2 to 3.

use std::collections::{BTreeMap, HashMap};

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

impl BlockStore {
    pub fn new() -> Self {
        Self::default()
    }

    /// Applies a DELTA payload: each block replaces the stored mask, mask 0 clears it. The whole
    /// payload is checked first, so a bad one changes nothing. Returns the keys whose mask is
    /// different afterwards, each once, in payload order. The stored blocks plus the payload
    /// blocks may be at most [`MAX_STORE_BLOCKS`].
    pub fn apply_delta(&mut self, payload: &[u8]) -> Result<Vec<BlockKey>, VoxelError> {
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
        for (key, mask) in blocks() {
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
            .map(|(key, _)| key)
            .collect())
    }

    /// Replaces the whole map with a FULL payload; an empty one clears it. A bad payload changes
    /// nothing.
    pub fn replace_full(&mut self, payload: &[u8]) -> Result<(), VoxelError> {
        check_length(payload, WIRE_GROUP_BYTES)?;
        let groups = || payload.as_chunks::<WIRE_GROUP_BYTES>().0.iter();
        let mut origins = Vec::with_capacity(payload.len() / WIRE_GROUP_BYTES);
        for group in groups() {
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
            origins.push(key.map(|v| v * GROUP_EDGE));
        }
        let halves = groups()
            .flat_map(|g| g[GROUP_KEY_BYTES..].as_chunks::<4>().0)
            .filter(|half| **half != [0; 4])
            .count();
        check_blocks(halves)?;
        let mut blocks = HashMap::with_capacity(halves);
        for (group, [x, y, z]) in groups().zip(origins) {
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
                        blocks.insert(key, mask);
                    }
                }
            }
        }
        self.blocks = blocks;
        Ok(())
    }

    /// The mask of the block at `key`, 0 when it is empty.
    pub fn get(&self, key: BlockKey) -> u32 {
        self.blocks.get(&key).copied().unwrap_or(0)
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
            // Four bytes per half of a page word: the low half is at lz 0, the high one at 2.
            let half = usize::from(key.z.rem_euclid(4) == 2);
            let at = groups[&group_of(key)] + GROUP_KEY_BYTES + 8 * page_of(key) + 4 * half;
            out[at..at + 4].copy_from_slice(&mask.to_le_bytes());
        }
        Ok(out)
    }
}
