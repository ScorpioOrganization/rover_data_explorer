//! `archives`: a data dir after the compression update (docs/data-formats.md, "Session root"). S0 to S5 are
//! the session names with indexes 0 to 5 (the same time of day, see `session_name`).
//!
//! | Name | What it is | Listed |
//! |---|---|---|
//! | S0.tar.xz | complete archive, `.yaml.zst` entries, one path above 100 bytes | yes |
//! | S1.tar.xz, S1.tar.xz.partial, S1/ | an archive, a cut archive, a leftover directory | the archive |
//! | S2.tar.xz.partial | an archive that is being written | no |
//! | S3.deleting/ | a directory being removed after archiving | no |
//! | S4/ | a session directory | yes |
//! | S5.tar.xz | archive whose top directory name keeps `:` while its file name uses `_` | yes |

use crate::entries::{Built, data_msg, uint};
use crate::entries::{
    Clock, EntryPlan, Rnd, build_entry, local_start, pose_stamped, stamp_before, utc_start_s,
};
use crate::expected::{Case, Session};
use crate::names::{NameStyle, session_name};
use crate::val::{FormatVersion, Val};

/// An entry name that makes `<top dir>/<file>` longer than the 100 bytes of a ustar name field.
const LONG_ENTRY: &str =
    "a_rather_long_recorder_entry_name_that_pushes_the_tar_path_above_one_hundred_bytes";

/// Entries of one session: (name, zstd level or 0).
type Entries = &'static [(&'static str, i32)];

pub fn build(style: NameStyle) -> Case {
    let mut rnd = Rnd::for_case("archives");
    let clock = Clock::random(&mut rnd);
    let mtime = u64::try_from(utc_start_s()).expect("after 1970");
    let name = |index: u64, style: NameStyle| session_name(index, local_start(), style);
    let mut case = Case::new("archives");

    const S0: Entries = &[("robot_pose", 3), ("errors_counter", 3), (LONG_ENTRY, 3)];
    const S1: Entries = &[("robot_pose", 0), ("errors_counter", 0)];
    let mut fill = |session: &mut Session, entries: Entries, listed_entries: bool| {
        for (entry, level) in entries {
            let built = small_entry(entry, *level, &mut rnd, &clock);
            session.add_entry(entry, built);
        }
        if !listed_entries {
            session.entries.clear();
        }
    };

    let archive_name = |index: u64| format!("{}.tar.xz", name(index, style));

    // S0: complete, compressed entries, one long path
    let mut s0 = Session::archive(&archive_name(0), &name(0, style), mtime);
    fill(&mut s0, S0, true);
    case.sessions.push(s0);

    // S1: the archive, a cut copy of it, and the directory it was made from
    let mut s1 = Session::archive(&archive_name(1), &name(1, style), mtime);
    s1.source_warnings.push("leftover_directory".to_string());
    fill(&mut s1, S1, true);
    let mut partial = Session::partial_archive(
        &format!("{}.partial", archive_name(1)),
        &name(1, style),
        mtime,
        0.5,
    );
    partial.files = s1.files.clone();
    case.sessions.push(s1.clone());
    case.sessions.push(partial);
    let mut leftover = Session::dir(&name(1, style)).unlisted();
    leftover.files = s1.files.clone();
    case.sessions.push(leftover);

    // S2: only a partial archive
    let mut s2 = Session::partial_archive(
        &format!("{}.partial", archive_name(2)),
        &name(2, style),
        mtime,
        0.4,
    );
    fill(&mut s2, S1, false);
    case.sessions.push(s2);

    // S3: a directory that is being deleted after it was archived
    let mut s3 = Session::dir(&format!("{}.deleting", name(3, style))).unlisted();
    fill(&mut s3, &[("robot_pose", 0)], false);
    case.sessions.push(s3);

    // S4: a plain session directory
    let mut s4 = Session::dir(&name(4, style));
    fill(&mut s4, S1, true);
    case.sessions.push(s4);

    // S5: the top directory keeps the `:` of the recorder, the file name does not
    let mut s5 = Session::archive(&archive_name(5), &name(5, NameStyle::Colon), mtime);
    fill(&mut s5, S1, true);
    case.sessions.push(s5);
    case
}

/// A small v3 entry (4 records) of the type its name suggests.
fn small_entry(name: &str, level: i32, rnd: &mut Rnd, clock: &Clock) -> Built {
    let counter = name == "errors_counter";
    let records: Vec<(i64, Val)> = (0..4u64)
        .map(|k| {
            let t = clock.at_s(1.0 + k as f64);
            let value = if counter {
                data_msg(uint(k))
            } else {
                let stamp = stamp_before(rnd, t);
                pose_stamped(rnd, stamp, k)
            };
            (t, value)
        })
        .collect();
    let full_type = if counter {
        "std_msgs/UInt16"
    } else {
        "geometry_msgs/PoseStamped"
    };
    let mut plan = EntryPlan::new(name, FormatVersion::V3, full_type, clock.start_ns);
    if level > 0 {
        plan = plan.zstd(level);
    }
    build_entry(&plan.shuffled_records(rnd, records))
}
