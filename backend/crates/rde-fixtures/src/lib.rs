//! Generator of synthetic recorder sessions for tests and the sample.
//!
//! The library reproduces what rover_data_manager (package `monitoring`) writes to disk, byte for byte where the recorder is deterministic: the record text
//! (`emit`), the zstd framing of compressed entries (`zst`), the file pairs of a session
//! (`session`), the names of sessions (`names`) and the `.tar.xz` archives of earlier sessions
//! (`tarxz`). docs/data-formats.md describes the format; the C++ sources are the reference.

pub mod cases;
pub mod emit;
pub mod entries;
pub mod expected;
pub mod long;
pub mod names;
pub mod session;
pub mod tarxz;
pub mod trim;
pub mod val;
mod voxel_payload;
pub mod voxels_5h;
pub mod zst;

pub use cases::{case_names, write_case};
pub use emit::{header, record};
pub use long::write_long_session;
pub use names::{NameStyle, case_rng, session_name};
pub use session::{
    Compression, EntrySpec, ManifestEntrySpec, ManifestSpec, entry_bytes, manifest_text,
    write_entry,
};
pub use tarxz::write_tar_xz;
pub use val::{FormatVersion, Val, fmt_float, fmt_float_v4, fmt_float32_v4};
pub use zst::{zstd_frames, zstd_standalone_frame};
