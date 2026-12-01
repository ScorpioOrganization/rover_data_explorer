//! rdm-yaml: the record text rover_data_manager writes (docs/data-formats.md, "Record grammar").
//! One parser core reads format v1 to v3; `formats.rs` (M1.5) wraps it in `RecordFormat`s.
//!
//! Layers: `lines` (line reader that leaves flow lists in the input), `scalar` (one value),
//! `flow` (`[a, b, ...]` straight from the input buffer), `block` (maps, block lists, `|`
//! strings), `record` (header, record splitting, bad records and the cut tail rule).

mod block;
// `parse_flow_list` and `record_leaf_set` are called by the tests only.
#[cfg_attr(not(test), allow(dead_code))]
mod flow;
mod lines;
#[cfg_attr(not(test), allow(dead_code))]
mod record;
mod scalar;

#[cfg(test)]
mod tests;

pub(crate) use record::{TypeLine, read_rdm_yaml};

#[cfg(test)]
pub(crate) use flow::parse_flow_list;
#[cfg(test)]
pub(crate) use record::record_leaf_set;
#[cfg(test)]
pub(crate) use scalar::parse_scalar;

/// Why a part of a record could not be parsed.
#[derive(Debug)]
pub(crate) enum ParseError {
    /// The input failed; reading stops.
    Io(std::io::Error),
    /// The text does not follow the grammar; the record is skipped or treated as cut.
    Bad(String),
}

impl From<std::io::Error> for ParseError {
    fn from(e: std::io::Error) -> Self {
        ParseError::Io(e)
    }
}

impl ParseError {
    fn bad(reason: impl Into<String>) -> Self {
        ParseError::Bad(reason.into())
    }
}

impl std::fmt::Display for ParseError {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        match self {
            ParseError::Io(e) => write!(f, "io error: {e}"),
            ParseError::Bad(reason) => f.write_str(reason),
        }
    }
}
