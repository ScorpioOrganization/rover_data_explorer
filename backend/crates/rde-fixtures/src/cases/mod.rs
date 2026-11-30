//! Generated fixture cases (`rde-fixtures generate`).
//!
//! One file per case in this directory defines `pub fn build(style: NameStyle) -> Case`. A case is
//! registered by one `mod` line and one line in the `registry!` list below, both in alphabetical
//! order (parallel tasks add lines; keep both on a merge conflict).

use std::io;
use std::path::{Path, PathBuf};

use crate::expected::Case;
use crate::names::NameStyle;

mod archives;
mod backups;
mod cut_plain;
mod cut_zst;
mod header_only;
mod mixed_versions;
mod names;
mod strings;
mod timing;
mod v1_basic;
mod v2_basic;
mod v3_basic;
mod values_v1;
mod values_v3;
mod voxels;

/// Defines `case_names()` and `build_case()` from one list of case modules.
macro_rules! registry {
    ($($case:ident),* $(,)?) => {
        /// Names of every generated case, in alphabetical order.
        pub fn case_names() -> &'static [&'static str] {
            &[$(stringify!($case)),*]
        }

        /// The in memory model of one case.
        pub fn build_case(name: &str, style: NameStyle) -> Option<Case> {
            match name {
                $(stringify!($case) => Some($case::build(style)),)*
                _ => None,
            }
        }
    };
}

registry! {
    archives,
    backups,
    cut_plain,
    cut_zst,
    header_only,
    mixed_versions,
    names,
    strings,
    timing,
    v1_basic,
    v2_basic,
    v3_basic,
    values_v1,
    values_v3,
    voxels,
}

/// Writes the case `name` below `root`: the data dir `<root>/<name>/` (sessions with names in
/// `style`) and the truth file `<root>/<name>.expected.json`. An existing data dir of the case is
/// replaced. Returns the data dir.
pub fn write_case(name: &str, root: &Path, style: NameStyle) -> io::Result<PathBuf> {
    let case = build_case(name, style).ok_or_else(|| {
        io::Error::new(
            io::ErrorKind::NotFound,
            format!("no fixture case named {name}"),
        )
    })?;
    std::fs::create_dir_all(root)?;
    case.write(root)
}

/// `rde-fixtures generate --out <dir> [--case <name>] [--names colon|underscore]`: writes every
/// case (or the one named) as `<out>/<case>/` with `<out>/<case>.expected.json`.
pub fn run_generate(out: &Path, case: Option<&str>, style: NameStyle) -> anyhow::Result<()> {
    let names: Vec<&str> = match case {
        Some(name) => {
            anyhow::ensure!(
                case_names().contains(&name),
                "no fixture case named {name} (cases: {})",
                case_names().join(", ")
            );
            vec![name]
        }
        None => case_names().to_vec(),
    };
    for name in names {
        let dir = write_case(name, out, style)?;
        println!("{name}: {}", dir.display());
    }
    Ok(())
}
