//! Generated fixture cases (`rde-fixtures generate`). The cases arrive with task M0.7.

use std::path::Path;

use crate::names::NameStyle;

/// `rde-fixtures generate --out <dir> [--case <name>] [--names colon|underscore]`: writes every
/// case (or the one named) as `<out>/<case>/`.
pub fn run_generate(out: &Path, case: Option<&str>, style: NameStyle) -> anyhow::Result<()> {
    let _ = (out, case, style);
    Err(anyhow::anyhow!("not implemented"))
}
