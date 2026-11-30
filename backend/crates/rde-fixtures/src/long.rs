//! The long synthetic session (`rde-fixtures long-session`). It arrives with task M0.7.

use std::path::Path;

use crate::names::NameStyle;

/// `rde-fixtures long-session --hours <h> --seed <n> --out <dir> [--compress] [--names ...]`:
/// writes one session of `hours` of recording into the data dir `out`.
pub fn run_long_session(
    out: &Path,
    hours: f64,
    seed: u64,
    style: NameStyle,
    compress: bool,
) -> anyhow::Result<()> {
    let _ = (out, hours, seed, style, compress);
    Err(anyhow::anyhow!("not implemented"))
}
