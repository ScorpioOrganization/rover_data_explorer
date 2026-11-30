//! Trimmed excerpts of real sessions (`rde-fixtures trim`). It arrives with task M0.8.

use std::path::Path;

/// `rde-fixtures trim --seconds <s> <in_session_dir> <out_session_dir>`: copies every file of
/// `input` up to the last record at most `seconds` after its start into `output`.
pub fn run_trim(input: &Path, output: &Path, seconds: f64) -> anyhow::Result<()> {
    let _ = (input, output, seconds);
    Err(anyhow::anyhow!("not implemented"))
}
