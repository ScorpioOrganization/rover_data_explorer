//! When each voxel of a segment was first set: whole seconds since the start of the segment,
//! saturating at 65535, kept for voxels that are removed later too. Only voxels that changed
//! within the segment are recorded: one that is in the map and not recorded was in it from the
//! start, so the whole first map of a segment costs nothing. `first_seen.bin.zst` holds
//! one section per segment, in order: `u32 segment`, `i64` start of the segment in ns,
//! `u64` blocks, then per block `i32 x, y, z`, `u32` mask of the voxels ever set and `u16[32]`.

use std::collections::HashMap;
use std::fs::File;
use std::io::{self, BufReader, Read, Write};
use std::path::Path;

use crate::index::cache_error;
use crate::lod::{block_of, voxels_of};
use crate::wire::{BlockKey, MAX_STORE_BLOCKS, VoxelError};

pub(crate) const FIRST_SEEN_FILE: &str = "first_seen.bin.zst";
const BLOCK_BYTES: usize = 16 + 64;

#[derive(Clone, Debug)]
struct Entry {
    /// The voxels seen so far.
    mask: u32,
    /// The second of all of them while `each` is `None`.
    second: u16,
    each: Option<Box<[u16; 32]>>,
}

impl Entry {
    fn second_of(&self, bit: u32) -> u16 {
        self.each.as_ref().map_or(self.second, |e| e[bit as usize])
    }

    fn add(&mut self, new: u32, second: u16) {
        if self.each.is_none() && second != self.second {
            self.each = Some(Box::new([self.second; 32]));
        }
        if let Some(each) = &mut self.each {
            for (bit, slot) in each.iter_mut().enumerate() {
                if new >> bit & 1 == 1 {
                    *slot = second;
                }
            }
        }
        self.mask |= new;
    }
}

/// The first seen second of the voxels of one segment that changed in it.
#[derive(Clone, Debug, Default)]
pub struct FirstSeen {
    start_ns: i64,
    blocks: HashMap<BlockKey, Entry>,
}

impl FirstSeen {
    /// For a segment that starts at `start_ns`.
    pub fn new(start_ns: i64) -> Self {
        Self {
            start_ns,
            blocks: HashMap::new(),
        }
    }

    pub(crate) fn second_at(&self, t_ns: i64) -> u16 {
        let seconds = t_ns.saturating_sub(self.start_ns).max(0) / 1_000_000_000;
        u16::try_from(seconds).unwrap_or(u16::MAX)
    }

    /// The voxels of `mask` in the block at `key` are set at `t_ns`. Times must not go back.
    pub fn observe(&mut self, key: BlockKey, mask: u32, t_ns: i64) {
        if mask == 0 {
            return;
        }
        let second = self.second_at(t_ns);
        match self.blocks.get_mut(&key) {
            Some(entry) => {
                let new = mask & !entry.mask;
                if new != 0 {
                    entry.add(new, second);
                }
            }
            None => {
                let entry = Entry {
                    mask,
                    second,
                    each: None,
                };
                self.blocks.insert(key, entry);
            }
        }
    }

    /// The voxels of `mask` were in the map from the start of the segment, unless observed.
    pub(crate) fn observe_initial(&mut self, key: BlockKey, mask: u32) {
        self.observe(key, mask, self.start_ns);
    }

    /// The recorded voxels of the block at `key`.
    pub(crate) fn mask(&self, key: BlockKey) -> u32 {
        self.blocks.get(&key).map_or(0, |e| e.mask)
    }

    /// The recorded second of `voxel`, `None` when it did not change in the segment.
    pub(crate) fn second(&self, voxel: [i32; 3]) -> Option<u16> {
        let (key, bit) = block_of(voxel);
        let entry = self.blocks.get(&key)?;
        (entry.mask >> bit & 1 == 1).then(|| entry.second_of(bit))
    }

    /// The time of `second`.
    pub(crate) fn time_ns(&self, second: u16) -> i64 {
        self.start_ns
            .saturating_add(i64::from(second) * 1_000_000_000)
    }

    /// Every voxel ever set, with its second.
    pub(crate) fn voxels(&self) -> impl Iterator<Item = ([i32; 3], u16)> + '_ {
        self.blocks.iter().flat_map(|(&key, entry)| {
            voxels_of(key, entry.mask).map(move |(voxel, bit)| (voxel, entry.second_of(bit)))
        })
    }

    /// Every block with a voxel ever set: its key, those voxels and the second of each bit.
    pub(crate) fn blocks(&self) -> impl Iterator<Item = (BlockKey, u32, impl Fn(u32) -> u16)> {
        self.blocks
            .iter()
            .map(|(&key, entry)| (key, entry.mask, |bit| entry.second_of(bit)))
    }

    /// The same for the voxels of the level with `size` native voxels per edge: a coarse voxel
    /// is seen when its first fine voxel is.
    pub(crate) fn coarsen(&self, size: u32) -> HashMap<[i32; 3], u16> {
        let size = i32::try_from(size).unwrap_or(i32::MAX);
        let mut out: HashMap<[i32; 3], u16> = HashMap::new();
        for (voxel, second) in self.voxels() {
            let slot = out
                .entry(voxel.map(|c| c.div_euclid(size)))
                .or_insert(second);
            *slot = (*slot).min(second);
        }
        out
    }

    /// Writes the section of `segment`.
    pub(crate) fn write_to(&self, segment: u32, out: &mut impl Write) -> io::Result<()> {
        out.write_all(&segment.to_le_bytes())?;
        out.write_all(&self.start_ns.to_le_bytes())?;
        out.write_all(&(self.blocks.len() as u64).to_le_bytes())?;
        for (key, entry) in &self.blocks {
            let mut bytes = [0; BLOCK_BYTES];
            for (i, v) in [key.x, key.y, key.z].into_iter().enumerate() {
                bytes[4 * i..4 * i + 4].copy_from_slice(&v.to_le_bytes());
            }
            bytes[12..16].copy_from_slice(&entry.mask.to_le_bytes());
            for bit in 0..32 {
                if entry.mask >> bit & 1 == 1 {
                    let at = 16 + 2 * bit as usize;
                    bytes[at..at + 2].copy_from_slice(&entry.second_of(bit).to_le_bytes());
                }
            }
            out.write_all(&bytes)?;
        }
        Ok(())
    }

    /// Reads the section of `segment` from the file at `path`; with `only`, no other block than
    /// that one: the hash map of a large map takes much longer than the reading.
    pub(crate) fn read(
        path: &Path,
        segment: u32,
        only: Option<BlockKey>,
    ) -> Result<Self, VoxelError> {
        match only {
            Some(only) => Self::read_where(path, segment, Some(&|key| key == only)),
            None => Self::read_where(path, segment, None),
        }
    }

    /// The same with the blocks `keep` takes, all of them without it.
    pub(crate) fn read_where(
        path: &Path,
        segment: u32,
        keep: Option<&dyn Fn(BlockKey) -> bool>,
    ) -> Result<Self, VoxelError> {
        let error = |e: io::Error| cache_error(path, e);
        let file = File::open(path).map_err(error)?;
        let mut input = BufReader::new(zstd::stream::read::Decoder::new(file).map_err(error)?);
        loop {
            let mut header = [0; 20];
            input.read_exact(&mut header).map_err(error)?;
            let found = u32::from_le_bytes(header[0..4].try_into().expect("4 bytes"));
            let start_ns = i64::from_le_bytes(header[4..12].try_into().expect("8 bytes"));
            let blocks = u64::from_le_bytes(header[12..20].try_into().expect("8 bytes"));
            if found != segment {
                let len = blocks.saturating_mul(BLOCK_BYTES as u64);
                io::copy(&mut input.by_ref().take(len), &mut io::sink()).map_err(error)?;
                continue;
            }
            let mut seen = Self::new(start_ns);
            // A segment can see more blocks than a map holds at one time.
            if keep.is_none() {
                seen.blocks
                    .reserve(usize::try_from(blocks).map_or(0, |n| n.min(MAX_STORE_BLOCKS)));
            }
            for _ in 0..blocks {
                let mut bytes = [0; BLOCK_BYTES];
                input.read_exact(&mut bytes).map_err(error)?;
                let int =
                    |at: usize| i32::from_le_bytes(bytes[at..at + 4].try_into().expect("4 bytes"));
                let key = BlockKey {
                    x: int(0),
                    y: int(4),
                    z: int(8),
                };
                if keep.is_some_and(|keep| !keep(key)) {
                    continue;
                }
                let mask = int(12) as u32;
                let each: [u16; 32] = std::array::from_fn(|bit| {
                    u16::from_le_bytes([bytes[16 + 2 * bit], bytes[17 + 2 * bit]])
                });
                let second = each[mask.trailing_zeros() as usize % 32];
                let same = (0..32).all(|bit| mask >> bit & 1 == 0 || each[bit] == second);
                let entry = Entry {
                    mask,
                    second,
                    each: (!same).then(|| Box::new(each)),
                };
                seen.blocks.insert(key, entry);
            }
            return Ok(seen);
        }
    }
}
