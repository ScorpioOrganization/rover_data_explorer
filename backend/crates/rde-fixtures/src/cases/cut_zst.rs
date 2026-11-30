//! `cut_zst`: v3 `.yaml.zst` entries as a crash or a clean stop leaves them (docs/data-formats.md,
//! "Per topic zstd while recording").

use crate::emit::{header, record};
use crate::entries::{
    Built, Clock, EntryPlan, Rnd, build_entry, decode_tolerant, pose_stamped, session_zero,
    set_file, stamp_before, voxel_update,
};
use crate::expected::{Case, Session};
use crate::names::NameStyle;
use crate::val::{FormatVersion, Val};
use crate::zst::zstd_frames;

/// zstd level of every entry (the level the rover config suggests).
const LEVEL: i32 = 3;
/// Records of the ordinary entries.
const RECORDS: usize = 6;

pub fn build(style: NameStyle) -> Case {
    let mut rnd = Rnd::for_case("cut_zst");
    let clock = Clock::random(&mut rnd);
    let mut session = Session::dir(&session_zero(style));

    let poses = |rnd: &mut Rnd, name: &str, count: usize| -> EntryPlan {
        let records: Vec<(i64, Val)> = (0..count)
            .map(|k| {
                let t = clock.at_s(1.0 + k as f64);
                let stamp = stamp_before(rnd, t);
                (t, pose_stamped(rnd, stamp, k as u64))
            })
            .collect();
        EntryPlan::new(
            name,
            FormatVersion::V3,
            "geometry_msgs/PoseStamped",
            clock.start_ns,
        )
        .zstd(LEVEL)
        .shuffled_records(rnd, records)
    };

    // a node that stopped cleanly: the frame is ended
    let plan = poses(&mut rnd, "clean", RECORDS);
    session.add_entry("clean", build_entry(&plan));

    // a crash: the frame has no end, and the file is cut inside the flush of the last record
    let mut plan = poses(&mut rnd, "cut_frame", RECORDS);
    plan.clean_end = false;
    let mut built = build_entry(&plan);
    let (before_last, whole) = frame_lengths(&plan);
    cut_files(&mut built, before_last + (whole - before_last) / 2);
    let kept = text_len(&plan, RECORDS - 1);
    check_decoded(&built, kept);
    finish_cut(&mut built, &plan, RECORDS as u64, false);
    session.add_entry("cut_frame", built);

    // a record above 300 KiB of text: the decoder returns whole blocks, so the text ends inside it
    let mut records: Vec<(i64, Val)> = (0..3)
        .map(|k| {
            let t = clock.at_s(1.0 + k as f64);
            (
                t,
                voxel_update(t - 30_000_000, 77, 10 + k, 0, 0, &rnd.bytes(48)),
            )
        })
        .collect();
    let t = clock.at_s(4.0);
    records.push((
        t,
        voxel_update(t - 30_000_000, 77, 13, 1, 0, &rnd.bytes(90_000)),
    ));
    let mut plan = EntryPlan::new(
        "cut_mid_large_record",
        FormatVersion::V3,
        "r3v_interfaces/VoxelMapUpdate",
        clock.start_ns,
    )
    .zstd(LEVEL)
    .shuffled_records(&mut rnd, records);
    plan.clean_end = false;
    let mut built = build_entry(&plan);
    let (before_last, whole) = frame_lengths(&plan);
    cut_files(&mut built, before_last + (whole - before_last) * 55 / 100);
    let big = record(FormatVersion::V3, plan.records[3].0, &plan.records[3].1);
    assert!(
        big.len() > 300 * 1024,
        "the large record is {} bytes",
        big.len()
    );
    finish_cut(&mut built, &plan, 4, true);
    let decoded = built.expected.decoded_bytes.expect("zstd entry");
    let (low, high) = (text_len(&plan, 3), text_len(&plan, 4));
    assert!(
        (low + 1..high).contains(&(decoded as usize)),
        "the decoded text must end inside the large record: {low} < {decoded} < {high}"
    );
    session.add_entry("cut_mid_large_record", built);

    // two complete frames one after the other (a streaming decoder must read on)
    let plan = poses(&mut rnd, "concatenated", RECORDS);
    let mut built = build_entry(&plan);
    let head = header(
        plan.version,
        plan.start_ns,
        plan.spec().type_name.as_deref(),
    );
    let texts: Vec<String> = plan
        .records
        .iter()
        .map(|(t, v)| record(plan.version, *t, v))
        .collect();
    let mut first: Vec<&[u8]> = vec![head.as_bytes()];
    first.extend(texts[..3].iter().map(|s| s.as_bytes()));
    let second: Vec<&[u8]> = texts[3..].iter().map(|s| s.as_bytes()).collect();
    let mut bytes = zstd_frames(&first, LEVEL, true);
    bytes.extend(zstd_frames(&second, LEVEL, true));
    set_both(&mut built, bytes);
    let (decoded, truncated) = decode_tolerant(&built.files[1].1);
    assert!(!truncated);
    assert_eq!(decoded.len(), text_len(&plan, RECORDS));
    built.expected.decoded_bytes = Some(decoded.len() as u64);
    session.add_entry("concatenated", built);

    // last_message_only: the file is one standalone frame with the header and the last record
    let mut plan = poses(&mut rnd, "last_only", 3);
    plan.last_only = true;
    session.add_entry("last_only", build_entry(&plan));

    // the same, cut: a block of a standalone frame is all or nothing, so nothing is decoded
    let mut plan = poses(&mut rnd, "last_only_cut", 3);
    plan.last_only = true;
    let mut built = build_entry(&plan);
    let whole = built.files[1].1.len();
    cut_files(&mut built, whole / 2);
    let (decoded, truncated) = decode_tolerant(&built.files[1].1);
    assert!(decoded.is_empty() && truncated);
    let e = &mut built.expected;
    e.truncated_stream = true;
    e.decoded_bytes = Some(0);
    e.records_read = 0;
    e.records_kept = 0;
    e.format = None;
    e.type_name = None;
    e.start_ns = None;
    e.first_recv_ns = None;
    e.last_recv_ns = None;
    e.unreadable = Some("empty file".to_string());
    session.add_entry("last_only_cut", built);

    let mut out = Case::new("cut_zst");
    out.sessions.push(session);
    out
}

/// The chunks the recorder flushes: the header, then one per record.
fn chunks(plan: &EntryPlan) -> Vec<String> {
    let mut out = vec![header(
        plan.version,
        plan.start_ns,
        plan.spec().type_name.as_deref(),
    )];
    out.extend(
        plan.records
            .iter()
            .map(|(t, v)| record(plan.version, *t, v)),
    );
    out
}

/// Length of the text of the header and the first `records` records.
fn text_len(plan: &EntryPlan, records: usize) -> usize {
    chunks(plan)[..=records].iter().map(String::len).sum()
}

/// Compressed length of the open frame up to the second last flush and up to the last one (the
/// output after a flush is a prefix of the output after the next).
fn frame_lengths(plan: &EntryPlan) -> (usize, usize) {
    let texts = chunks(plan);
    let slices: Vec<&[u8]> = texts.iter().map(String::as_bytes).collect();
    let before_last = zstd_frames(&slices[..slices.len() - 1], LEVEL, false).len();
    let whole = zstd_frames(&slices, LEVEL, false).len();
    (before_last, whole)
}

fn set_both(built: &mut Built, bytes: Vec<u8>) {
    let paths: Vec<String> = built.files.iter().map(|(p, _)| p.clone()).collect();
    for path in paths {
        set_file(built, &path, bytes.clone());
    }
}

fn cut_files(built: &mut Built, len: usize) {
    let bytes = built.files[1].1[..len].to_vec();
    set_both(built, bytes);
}

/// The decoder must return exactly the text of the header and the records before the last.
fn check_decoded(built: &Built, expected_len: usize) {
    let (decoded, truncated) = decode_tolerant(&built.files[1].1);
    assert!(truncated);
    assert_eq!(decoded.len(), expected_len, "text up to the last flush");
}

/// Sets the expectation of an entry whose last of `written` records is cut off: the decoder's
/// answer, the complete records before it and the warnings.
fn finish_cut(built: &mut Built, plan: &EntryPlan, written: u64, cut_in_record: bool) {
    let (decoded, truncated) = decode_tolerant(&built.files[1].1);
    assert!(truncated);
    let e = &mut built.expected;
    e.decoded_bytes = Some(decoded.len() as u64);
    e.truncated_stream = true;
    e.cut_tail = cut_in_record;
    e.records_written = written;
    e.records_read = written - 1;
    e.records_kept = written - 1;
    e.last_recv_ns = plan.records.get(written as usize - 2).map(|(t, _)| *t);
}
