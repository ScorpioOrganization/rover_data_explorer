//! The ingest pipeline from a session source to the Parquet cache.

mod archive;
pub mod cache;
mod derive;
mod entry;
pub mod error;
pub mod events;
pub mod fingerprint;
pub mod key;
pub mod meta;
mod parquet_out;
pub mod pipeline;
pub mod report;
pub mod stats;
pub mod status;
pub mod timing;
mod voxel;

pub use cache::*;
pub use error::*;
// The modules below are empty until the timing, events and pipeline tasks (M1.11, M1.12) fill
// them; the globs keep lib.rs untouched then, so the allows stay.
#[allow(unused_imports)]
pub use events::*;
pub use fingerprint::*;
pub use key::*;
pub use meta::*;
#[allow(unused_imports)]
pub use pipeline::*;
/// The voxel settings of [`IngestOptions`] and [`CacheDir::status`].
pub use rde_voxels::VoxelConfig;
#[allow(unused_imports)]
pub use report::*;
#[allow(unused_imports)]
pub use stats::*;
pub use status::*;
#[allow(unused_imports)]
pub use timing::*;
