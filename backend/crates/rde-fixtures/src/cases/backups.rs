//! `backups`: which of `x.yaml` and `x.backup.yaml` is read (docs/data-formats.md, "Files of a
//! session"): the main file unless it is missing or shorter than its backup, and the `.zst` form
//! when both forms of a file exist.

use crate::entries::{
    Built, Clock, EntryPlan, Rnd, build_entry, pose_stamped, remove_file, session_zero, set_file,
    stamp_before,
};
use crate::expected::{Case, Session};
use crate::names::NameStyle;
use crate::val::{FormatVersion, Val};

/// Records of every entry.
const RECORDS: u64 = 5;

pub fn build(style: NameStyle) -> Case {
    let mut rnd = Rnd::for_case("backups");
    let clock = Clock::random(&mut rnd);
    let mut session = Session::dir(&session_zero(style));
    for name in [
        "main_missing",
        "main_shorter",
        "main_empty",
        "backup_missing",
        "main_longer",
        "equal",
    ] {
        let mut built = poses(name, &mut rnd, &clock, false);
        let main = format!("{name}.yaml");
        let backup = format!("{name}.backup.yaml");
        let full = file_bytes(&built, &main);
        let cut = full[..full.len() * 6 / 10].to_vec();
        match name {
            "main_missing" => {
                remove_file(&mut built, &main);
                use_backup(&mut built, &backup, "main_missing");
            }
            "main_shorter" => {
                set_file(&mut built, &main, cut);
                use_backup(&mut built, &backup, "main_shorter");
            }
            "main_empty" => {
                set_file(&mut built, &main, Vec::new());
                use_backup(&mut built, &backup, "main_shorter");
            }
            "backup_missing" => remove_file(&mut built, &backup),
            "main_longer" => set_file(&mut built, &backup, cut),
            _ => {}
        }
        session.add_entry(name, built);
    }

    // a user decompressed the file next to its original: both forms exist, the .zst is read
    let mut built = poses("plain_and_zst", &mut rnd, &clock, true);
    let plain = poses_text("plain_and_zst", &built);
    built
        .files
        .push(("plain_and_zst.yaml".to_string(), plain.clone()));
    built
        .files
        .push(("plain_and_zst.backup.yaml".to_string(), plain));
    built.files.sort();
    built.expected.files = built.files.iter().map(|(p, _)| p.clone()).collect();
    built.expected.picked = "plain_and_zst.yaml.zst".to_string();
    built.expected.pick_reason = "plain_and_zst".to_string();
    session.add_entry("plain_and_zst", built);

    let mut out = Case::new("backups");
    out.sessions.push(session);
    out
}

/// A v3 PoseStamped entry; with `zstd` the files are `.yaml.zst` (level 3).
fn poses(name: &str, rnd: &mut Rnd, clock: &Clock, zstd: bool) -> Built {
    let records: Vec<(i64, Val)> = (0..RECORDS)
        .map(|k| {
            let t = clock.at_s(1.0 + k as f64);
            let stamp = stamp_before(rnd, t);
            (t, pose_stamped(rnd, stamp, k))
        })
        .collect();
    let mut plan = EntryPlan::new(
        name,
        FormatVersion::V3,
        "geometry_msgs/PoseStamped",
        clock.start_ns,
    )
    .shuffled_records(rnd, records);
    if zstd {
        plan = plan.zstd(3);
    }
    build_entry(&plan)
}

fn file_bytes(built: &Built, path: &str) -> Vec<u8> {
    built
        .files
        .iter()
        .find(|(p, _)| p == path)
        .map(|(_, b)| b.clone())
        .expect("file")
}

/// The plain text of an entry built with zstd: what `x.yaml` of the same content holds.
fn poses_text(name: &str, built: &Built) -> Vec<u8> {
    let zst = file_bytes(built, &format!("{name}.yaml.zst"));
    zstd::stream::decode_all(&zst[..]).expect("a complete frame")
}

fn use_backup(built: &mut Built, backup: &str, reason: &str) {
    built.expected.picked = backup.to_string();
    built.expected.picked_role = "backup".to_string();
    built.expected.pick_reason = reason.to_string();
}
