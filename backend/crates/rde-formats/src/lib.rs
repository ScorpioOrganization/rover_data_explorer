//! Sources, stream decoders and record formats: the adapters for the recorder's file layout.

pub mod decode;
pub mod dir;
pub mod error;
pub mod formats;
pub mod formats_v4;
pub mod names;
pub mod pick;
pub mod read;
pub mod root;
pub mod source;
pub mod tarxz;
pub mod types;
mod yaml;

#[allow(unused_imports)]
// empty until M1.3 / M1.5; the allow stays so those tasks never edit lib.rs
pub use decode::*;
pub use dir::*;
pub use error::*;
#[allow(unused_imports)]
// empty until M1.3 / M1.5; the allow stays so those tasks never edit lib.rs
pub use formats::*;
pub use formats_v4::*;
pub use names::*;
pub use pick::*;
#[allow(unused_imports)]
// empty until M1.3 / M1.5; the allow stays so those tasks never edit lib.rs
pub use read::*;
pub use root::*;
pub use source::*;
pub use tarxz::*;
pub use types::*;
