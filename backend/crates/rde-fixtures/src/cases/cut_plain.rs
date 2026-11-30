//! `cut_plain`: v3 plain entries cut the way a crash cuts them (docs/data-formats.md, quirk 5).
//! Main and backup are cut identically.

use crate::entries::{
    Built, Clock, EntryPlan, Rnd, build_entry, pose_stamped, session_zero, set_file, stamp_before,
};
use crate::expected::{Case, Session};
use crate::names::NameStyle;
use crate::val::{FormatVersion, Val};

/// Records of every entry that has several: one pose per second.
const RECORDS: usize = 5;

pub fn build(style: NameStyle) -> Case {
    let mut rnd = Rnd::for_case("cut_plain");
    let clock = Clock::random(&mut rnd);
    let mut session = Session::dir(&session_zero(style));
    for name in [
        "cut_in_timestamp_line",
        "cut_after_timestamp_line",
        "cut_in_nested_message",
        "cut_after_newline_fewer_fields",
        "cut_after_complete_record",
        "cut_in_header",
    ] {
        let mut built = poses(name, RECORDS, &mut rnd, &clock);
        let text = text_of(&built);
        let last = text.rfind("  - timestamp: ").expect("a record");
        let lines: Vec<&str> = text[last..].split_inclusive('\n').collect();
        let before = |n: usize| last + lines[..n].iter().map(|l| l.len()).sum::<usize>();
        let cut = match name {
            "cut_in_timestamp_line" => last + "  - timestamp: ".len() + 6,
            "cut_after_timestamp_line" => before(1),
            "cut_in_nested_message" => before(6) + lines[6].len() / 2,
            "cut_after_newline_fewer_fields" => before(6),
            "cut_after_complete_record" => text.len(),
            _ => text.find("PoseStamped").expect("type line") + 4,
        };
        match name {
            "cut_after_complete_record" => {}
            "cut_in_header" => {
                // no complete header: nothing is read and nothing was written as a record
                cut_both(&mut built, cut);
                let e = &mut built.expected;
                e.format = None;
                e.type_name = None;
                e.start_ns = None;
                e.records_written = 0;
                e.records_read = 0;
                e.records_kept = 0;
                e.first_recv_ns = None;
                e.last_recv_ns = None;
                e.unreadable = Some("header cut".to_string());
            }
            _ => {
                cut_both(&mut built, cut);
                mark_cut_last(&mut built, RECORDS);
            }
        }
        session.add_entry(name, built);
    }

    // one record: complete, cut without a newline, and ending with a newline but missing a
    // top level field of the type (kept by the format layer, dropped by the ingest)
    let mut built = poses("single_record_complete", 1, &mut rnd, &clock);
    built.expected.records_read = 1;
    session.add_entry("single_record_complete", built);

    let mut built = poses("single_record_cut", 1, &mut rnd, &clock);
    let text = text_of(&built);
    let last = text.rfind("  - timestamp: ").expect("a record");
    cut_both(&mut built, last + (text.len() - last) * 2 / 3);
    mark_cut_last(&mut built, 1);
    session.add_entry("single_record_cut", built);

    let mut plan = EntryPlan::new(
        "single_record_fewer_fields",
        FormatVersion::V3,
        "geometry_msgs/PoseStamped",
        clock.start_ns,
    );
    let t = clock.at_s(1.0);
    let stamp = stamp_before(&mut rnd, t);
    let Val::Msg(mut fields) = pose_stamped(&mut rnd, stamp, 0) else {
        unreachable!("a pose is a message")
    };
    fields.retain(|(name, _)| name != "header");
    plan = plan.shuffled_records(&mut rnd, vec![(t, Val::Msg(fields))]);
    let mut built = build_entry(&plan);
    // The format layer returns the record, the ingest drops it: a top level field is missing.
    built.expected.records_kept = 0;
    built.expected.cut_tail = true;
    built.expected.first_recv_ns = None;
    built.expected.last_recv_ns = None;
    session.add_entry("single_record_fewer_fields", built);

    // a file that was created and never written, and has no backup
    let plan = EntryPlan::new(
        "empty_file",
        FormatVersion::V3,
        "geometry_msgs/PoseStamped",
        clock.start_ns,
    );
    let mut built = build_entry(&plan);
    crate::entries::remove_file(&mut built, "empty_file.backup.yaml");
    set_file(&mut built, "empty_file.yaml", Vec::new());
    let e = &mut built.expected;
    e.format = None;
    e.type_name = None;
    e.start_ns = None;
    e.unreadable = Some("empty file".to_string());
    session.add_entry("empty_file", built);

    let mut out = Case::new("cut_plain");
    out.sessions.push(session);
    out
}

/// A plain v3 PoseStamped entry with `count` records, one per second.
fn poses(name: &str, count: usize, rnd: &mut Rnd, clock: &Clock) -> Built {
    let records: Vec<(i64, Val)> = (0..count)
        .map(|k| {
            let t = clock.at_s(1.0 + k as f64);
            let stamp = stamp_before(rnd, t);
            (t, pose_stamped(rnd, stamp, k as u64))
        })
        .collect();
    let plan = EntryPlan::new(
        name,
        FormatVersion::V3,
        "geometry_msgs/PoseStamped",
        clock.start_ns,
    )
    .shuffled_records(rnd, records);
    build_entry(&plan)
}

/// The text of the main file.
fn text_of(built: &Built) -> String {
    String::from_utf8(built.files[1].1.clone()).expect("plain text")
}

/// Cuts main and backup to `len` bytes.
fn cut_both(built: &mut Built, len: usize) {
    let paths: Vec<String> = built.files.iter().map(|(p, _)| p.clone()).collect();
    for path in paths {
        let bytes = built
            .files
            .iter()
            .find(|(p, _)| *p == path)
            .map(|(_, b)| b[..len].to_vec())
            .expect("file");
        set_file(built, &path, bytes);
    }
}

/// The last of `count` records is cut: the format layer returns the others and reports the cut.
fn mark_cut_last(built: &mut Built, count: usize) {
    let e = &mut built.expected;
    e.records_written = count as u64;
    e.records_read = count as u64 - 1;
    e.records_kept = count as u64 - 1;
    e.cut_tail = true;
    if count == 1 {
        e.first_recv_ns = None;
        e.last_recv_ns = None;
    } else {
        // the last kept record is the one before the cut one: one second earlier
        e.last_recv_ns = e.last_recv_ns.map(|t| t - crate::entries::SECOND_NS);
    }
}
