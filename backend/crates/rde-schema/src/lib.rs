//! The .msg parser, type registry and semantics (units, enums, roles).

mod enums;
mod error;
mod msg;
mod registry;
mod resolve;
mod semantics;
mod types;

pub use error::*;
pub use msg::*;
pub use registry::*;
// The module is empty until the semantics task fills it; the glob keeps lib.rs untouched then.
#[allow(unused_imports)]
pub use semantics::*;
pub use types::*;
