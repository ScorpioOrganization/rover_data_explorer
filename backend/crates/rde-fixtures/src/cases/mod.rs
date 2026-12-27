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
mod drive_short_v3;
mod header_only;
mod m3_bins;
mod m3_pose_gap;
mod m3_v1_no_pose;
mod mixed_versions;
mod names;
mod rdm_v4_complete;
mod rdm_v4_cut;
mod rdm_v4_manifest;
mod rdm_v4_manifest_corrupt;
mod rdm_v4_strings;
mod rdm_v4_values;
mod rover_scene;
mod sample;
mod strings;
mod timing;
mod v1_basic;
mod v2_basic;
mod v3_basic;
mod values_v1;
mod values_v3;
mod voxels;
mod voxels_basic;
mod voxels_gap;
mod voxels_no_initial_full;
mod voxels_rover;

/// Defines `case_names()`, `extra_case_names()` and `build_case()` from two lists of case
/// modules. The first list is the generated fixtures of `fixtures/generated/` (what `generate`
/// writes without `--case`, what `committed_fixtures_are_current` compares). The second list is
/// written only by name (`generate --case <name>`) to a place of its own: the sample session.
macro_rules! registry {
    (
        cases: [$($case:ident),* $(,)?],
        extra: [$($extra:ident),* $(,)?] $(,)?
    ) => {
        /// Names of every generated case, in alphabetical order.
        pub fn case_names() -> &'static [&'static str] {
            &[$(stringify!($case)),*]
        }

        /// Names of the cases that are not part of `fixtures/generated/` (written on request).
        pub fn extra_case_names() -> &'static [&'static str] {
            &[$(stringify!($extra)),*]
        }

        /// The in memory model of one case (of either list).
        pub fn build_case(name: &str, style: NameStyle) -> Option<Case> {
            match name {
                $(stringify!($case) => Some($case::build(style)),)*
                $(stringify!($extra) => Some($extra::build(style)),)*
                _ => None,
            }
        }
    };
}

registry! {
    cases: [
        archives,
        backups,
        cut_plain,
        cut_zst,
        drive_short_v3,
        header_only,
        m3_bins,
        m3_pose_gap,
        m3_v1_no_pose,
        mixed_versions,
        names,
        rdm_v4_complete,
        rdm_v4_cut,
        rdm_v4_manifest,
        rdm_v4_manifest_corrupt,
        rdm_v4_strings,
        rdm_v4_values,
        rover_scene,
        strings,
        timing,
        v1_basic,
        v2_basic,
        v3_basic,
        values_v1,
        values_v3,
        voxels,
        voxels_basic,
        voxels_gap,
        voxels_no_initial_full,
        voxels_rover,
    ],
    extra: [sample],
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
/// case (or the one named) as `<out>/<case>/` with `<out>/<case>.expected.json`. Without `--case`
/// the cases of `extra_case_names()` are not written.
pub fn run_generate(out: &Path, case: Option<&str>, style: NameStyle) -> anyhow::Result<()> {
    let names: Vec<&str> = match case {
        Some(name) => {
            anyhow::ensure!(
                case_names().contains(&name) || extra_case_names().contains(&name),
                "no fixture case named {name} (cases: {}; on request only: {})",
                case_names().join(", "),
                extra_case_names().join(", ")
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
