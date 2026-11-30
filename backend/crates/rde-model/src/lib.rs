//! The normalized session model, flattening of value trees to tables and the ViewSpec types.

pub mod api;
pub mod error;
pub mod field_ref;
pub mod flatten;
pub mod ingest_types;
pub mod paths;
pub mod schema;

pub use api::*;
pub use error::*;
pub use field_ref::*;
// The module is empty until the Flattener task fills it; the glob keeps lib.rs untouched then
//, so the allow stays.
#[allow(unused_imports)]
pub use flatten::*;
pub use ingest_types::*;
pub use paths::*;
pub use schema::*;
