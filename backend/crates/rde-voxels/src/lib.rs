//! Voxel replay, keyframes, level of detail and crop.

mod build;
mod config;
mod coverage;
mod first_seen;
mod index;
mod lod;
mod reader;
mod replay;
mod store;
mod table;
#[cfg(feature = "testing")]
pub mod testing;
mod wire;

pub use build::{BuildReport, build, voxel_dir};
pub use config::VoxelConfig;
pub use coverage::coverage_table;
pub use first_seen::FirstSeen;
pub use index::{DeltaRef, KeyframeRef, VoxelIndex};
pub use lod::Downsampler;
pub use reader::{DeltaChunk, Probe, StateAt, StateError, StateQuery, VoxelInfo, VoxelReader};
pub use replay::{InvalidReason, Replay, ReplayObserver, ReplaySummary, Segment, ValidityInterval};
pub use store::{BlockStore, CropBox, CropMode};
pub use table::read_updates;
pub use wire::{
    BlockKey, MAX_PAYLOAD_BYTES, MAX_STORE_BLOCKS, UpdateKind, VoxelError, VoxelUpdate,
    WIRE_BLOCK_BYTES, WIRE_GROUP_BYTES, decode_payload,
};
