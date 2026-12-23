//! Voxel replay, keyframes, level of detail and crop.

mod config;
mod replay;
mod store;
mod table;
#[cfg(feature = "testing")]
pub mod testing;
mod wire;

pub use config::VoxelConfig;
pub use replay::{InvalidReason, Replay, ReplayObserver, ReplaySummary, Segment, ValidityInterval};
pub use store::{BlockStore, CropBox, CropMode};
pub use table::read_updates;
pub use wire::{
    BlockKey, MAX_PAYLOAD_BYTES, MAX_STORE_BLOCKS, UpdateKind, VoxelError, VoxelUpdate,
    WIRE_BLOCK_BYTES, WIRE_GROUP_BYTES, decode_payload,
};
