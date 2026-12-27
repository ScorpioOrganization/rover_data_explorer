//! Tests of the rdm-yaml parser core (M1.4).

use std::collections::BTreeSet;
use std::io::{BufRead, BufReader, Read};
use std::path::{Path, PathBuf};

use rde_fixtures::entries::{float, msg, text};
use rde_fixtures::val::{FormatVersion, Val};

use super::lines::{Ending, Lines};
use super::{Dialect, TypeLine, parse_flow_list, parse_scalar, read_rdm_yaml, record_leaf_set};
use crate::error::FormatError;
use crate::types::{FileHeader, FormatId, FormatWarning, RawRecord, ReadReport, RecordSink, Value};

const V3: FormatId = FormatId("rdm-yaml-v3");
const SESSION: &str = "00000000000000000000_2026-11-29_10_00_00";
const REAL_S0: &str = "00000000000000000000_2026-03-21_23_20_39";

#[derive(Default)]
struct Collect {
    headers: Vec<FileHeader>,
    records: Vec<RawRecord>,
}

impl RecordSink for Collect {
    fn header(&mut self, header: FileHeader) {
        self.headers.push(header);
    }
    fn record(&mut self, record: RawRecord) {
        self.records.push(record);
    }
}

fn repo() -> PathBuf {
    Path::new(env!("CARGO_MANIFEST_DIR")).join("../../..")
}

fn real_fixture(rel: &str) -> Vec<u8> {
    std::fs::read(Path::new(env!("RDE_REAL_DATA")).join("local-v1").join(rel)).unwrap()
}

fn fixture(rel: &str) -> Vec<u8> {
    let path = repo().join("fixtures").join(rel);
    std::fs::read(&path).unwrap_or_else(|e| panic!("{}: {e}", path.display()))
}

/// `Present` when the third line of the text is a `type:` line.
fn type_line_of(text: &[u8]) -> TypeLine {
    let third = text.split(|&b| b == b'\n').nth(2).unwrap_or(b"");
    if third.starts_with(b"  type:") {
        TypeLine::Present
    } else {
        TypeLine::Absent
    }
}

/// `V4` when the fourth line of the text is the v4 marker, else `Legacy`.
fn dialect_of(text: &[u8]) -> Dialect {
    let fourth = text.split(|&b| b == b'\n').nth(3).unwrap_or(b"");
    if fourth == b"  format_version: 4" {
        Dialect::V4
    } else {
        Dialect::Legacy
    }
}

fn read_with(text: &[u8], type_line: TypeLine) -> (Collect, Result<ReadReport, FormatError>) {
    let mut sink = Collect::default();
    let mut input: &[u8] = text;
    let result = read_rdm_yaml(&mut input, &mut sink, V3, type_line, dialect_of(text));
    (sink, result)
}

/// Reads a text that must parse; the type line is detected from the text.
fn read(text: &[u8]) -> (Vec<RawRecord>, Vec<FormatWarning>) {
    let (sink, result) = read_with(text, type_line_of(text));
    let report = result.unwrap_or_else(|e| panic!("read failed: {e}"));
    assert_eq!(report.records, sink.records.len() as u64, "report count");
    (sink.records, report.warnings)
}

fn corrupt_reason(text: &[u8], type_line: TypeLine) -> String {
    match read_with(text, type_line).1 {
        Err(FormatError::Corrupt { reason, .. }) => reason,
        other => panic!("expected Corrupt, got {other:?}"),
    }
}

fn expected_json(case: &str) -> serde_json::Value {
    let bytes = fixture(&format!("generated/{case}.expected.json"));
    serde_json::from_slice(&bytes).unwrap()
}

fn records_read(case: &str, entry: &str) -> u64 {
    expected_json(case)["sessions"][SESSION]["entries"][entry]["records_read"]
        .as_u64()
        .unwrap()
}

fn generated(case: &str, entry: &str) -> Vec<u8> {
    fixture(&format!("generated/{case}/{SESSION}/{entry}.yaml"))
}

fn header_v3(type_name: &str) -> String {
    rde_fixtures::header(FormatVersion::V3, 1_000, Some(type_name))
}

fn rec(recv_ns: i64, value: &Val) -> String {
    rde_fixtures::record(FormatVersion::V3, recv_ns, value)
}

fn t(s: &str) -> Value {
    Value::Text(s.to_string())
}

fn pose(x: f64, with_z: bool) -> Val {
    let mut position = vec![("x".to_string(), float(x)), ("y".to_string(), float(2.0))];
    if with_z {
        position.push(("z".to_string(), float(3.0)));
    }
    msg([
        (
            "header",
            msg([
                (
                    "stamp",
                    msg([("sec", Val::Int(1)), ("nanosec", Val::UInt(2))]),
                ),
                ("frame_id", text("map")),
            ]),
        ),
        (
            "pose",
            msg([
                ("orientation", msg([("w", float(1.0)), ("x", float(0.0))])),
                ("position", Val::Msg(position)),
            ]),
        ),
    ])
}

fn items(value: Option<&Value>) -> &[Value] {
    match value {
        Some(Value::List(items)) => items,
        other => panic!("expected a List, got {other:?}"),
    }
}

// ---------------------------------------------------------------- scalars and flow lists

#[test]
#[allow(clippy::approx_constant)] // 3.14 is the brief's example value, not pi
fn scalars_from_value_table() {
    assert_eq!(
        parse_scalar(b"3.140000", Dialect::Legacy),
        Ok(Value::Float(3.14))
    );
    assert_eq!(
        parse_scalar(b"0.000000", Dialect::Legacy),
        Ok(Value::Float(0.0))
    );
    match parse_scalar(b"-0.000000", Dialect::Legacy) {
        Ok(Value::Float(f)) => assert!(f == 0.0 && f.is_sign_negative()),
        other => panic!("{other:?}"),
    }
    for nan in [&b"nan"[..], b"-nan"] {
        match parse_scalar(nan, Dialect::Legacy) {
            Ok(Value::Float(f)) => assert!(f.is_nan()),
            other => panic!("{other:?}"),
        }
    }
    assert_eq!(
        parse_scalar(b"inf", Dialect::Legacy),
        Ok(Value::Float(f64::INFINITY))
    );
    assert_eq!(
        parse_scalar(b"-inf", Dialect::Legacy),
        Ok(Value::Float(f64::NEG_INFINITY))
    );
    assert_eq!(
        parse_scalar(b"0x41", Dialect::Legacy),
        Ok(Value::Char(0x41))
    );
    assert_eq!(parse_scalar(b"0", Dialect::Legacy), Ok(Value::Int(0)));
    assert_eq!(
        parse_scalar(b"-9223372036854775808", Dialect::Legacy),
        Ok(Value::Int(i64::MIN))
    );
    assert_eq!(
        parse_scalar(b"18446744073709551615", Dialect::Legacy),
        Ok(Value::UInt(u64::MAX))
    );
    assert_eq!(
        parse_scalar(b"true", Dialect::Legacy),
        Ok(Value::Bool(true))
    );
    assert_eq!(
        parse_scalar(b"false", Dialect::Legacy),
        Ok(Value::Bool(false))
    );
    assert_eq!(
        parse_scalar(b"\"<unsupported type>\"", Dialect::Legacy),
        Ok(t("<unsupported type>"))
    );
}

#[test]
fn scalars_reject_garbage() {
    for bad in [
        &b""[..],
        b"???",
        b"\"",
        b"\"abc",
        b"1.2.3",
        b"0xzz",
        b"184467440737095516150",
    ] {
        assert!(
            parse_scalar(bad, Dialect::Legacy).is_err(),
            "{:?}",
            String::from_utf8_lossy(bad)
        );
    }
}

fn flow(text: &[u8]) -> Result<Value, String> {
    let mut input: &[u8] = text;
    parse_flow_list(&mut input, Dialect::Legacy)
}

#[test]
fn flow_lists() {
    assert_eq!(
        flow(b"0, 0, 128, 63]\n"),
        Ok(Value::Bytes(vec![0, 0, 128, 63]))
    );
    assert_eq!(
        flow(b"1.500000, -2.000000]\n"),
        Ok(Value::NumList(vec![1.5, -2.0]))
    );
    assert_eq!(flow(b"300, 2]\n"), Ok(Value::NumList(vec![300.0, 2.0])));
    assert_eq!(flow(b"-1, 5]\n"), Ok(Value::NumList(vec![-1.0, 5.0])));
    assert_eq!(
        flow(b"true, false]\n"),
        Ok(Value::BoolList(vec![true, false]))
    );
    assert_eq!(flow(b"0x41, 0x0]\n"), Ok(Value::NumList(vec![65.0, 0.0])));
    assert_eq!(flow(b"]\n"), Ok(Value::NumList(vec![])));
}

#[test]
fn flow_list_consumes_through_its_newline_only() {
    let mut input: &[u8] = b"1, 2]\nnext line\n";
    assert_eq!(
        parse_flow_list(&mut input, Dialect::Legacy),
        Ok(Value::Bytes(vec![1, 2]))
    );
    assert_eq!(input, b"next line\n");
    let mut crlf: &[u8] = b"1, 2]\r\nnext\n";
    assert_eq!(
        parse_flow_list(&mut crlf, Dialect::Legacy),
        Ok(Value::Bytes(vec![1, 2]))
    );
    assert_eq!(crlf, b"next\n");
}

#[test]
fn flow_list_errors_stop_at_the_end_of_their_line() {
    for bad in [
        &b"1, x, 3]\nnext\n"[..],
        b"1, 2\nnext\n",
        b"1, , 2]\nnext\n",
        b"1, true]\nnext\n",
        b"1, 2] junk\nnext\n",
    ] {
        let mut input: &[u8] = bad;
        assert!(
            parse_flow_list(&mut input, Dialect::Legacy).is_err(),
            "{:?}",
            String::from_utf8_lossy(bad)
        );
        assert_eq!(input, b"next\n", "{:?}", String::from_utf8_lossy(bad));
    }
    // cut: no closing bracket, or no newline after it
    assert!(flow(b"1, 2").is_err());
    assert!(flow(b"1, 2]").is_err());
}

/// `0, 1, ..., 255, 0, 1, ...` (`n` elements) then `]\n`, generated on the fly in small reads.
struct ByteListGen {
    next: usize,
    n: usize,
    pending: Vec<u8>,
    done: bool,
}

impl Read for ByteListGen {
    fn read(&mut self, buf: &mut [u8]) -> std::io::Result<usize> {
        while self.pending.len() < buf.len() && !self.done {
            if self.next == self.n {
                self.pending.extend_from_slice(b"]\n");
                self.done = true;
            } else {
                if self.next > 0 {
                    self.pending.extend_from_slice(b", ");
                }
                self.pending
                    .extend_from_slice((self.next % 256).to_string().as_bytes());
                self.next += 1;
            }
        }
        let k = buf.len().min(self.pending.len());
        buf[..k].copy_from_slice(&self.pending[..k]);
        self.pending.drain(..k);
        Ok(k)
    }
}

fn byte_list_gen(n: usize) -> ByteListGen {
    ByteListGen {
        next: 0,
        n,
        pending: Vec::new(),
        done: false,
    }
}

#[test]
fn large_flow_list_streams() {
    let n = 5_000_000;
    let mut input = BufReader::new(byte_list_gen(n));
    let value = parse_flow_list(&mut input, Dialect::Legacy).unwrap();
    let Value::Bytes(bytes) = value else {
        panic!("expected Bytes");
    };
    assert_eq!(bytes.len(), n);
    let sum: u64 = bytes.iter().map(|&b| u64::from(b)).sum();
    let expected: u64 = (0..n).map(|i| (i % 256) as u64).sum();
    assert_eq!(sum, expected);
}

#[test]
fn flow_line_is_not_copied_into_the_line_buffer() {
    let mut text = b"      data: [".to_vec();
    let list: Vec<String> = (0..200_000).map(|i| (i % 256).to_string()).collect();
    text.extend_from_slice(list.join(", ").as_bytes());
    text.extend_from_slice(b"]\n      x: 1\n");
    let mut input = BufReader::new(&text[..]);
    let mut lines = Lines::new(&mut input, Dialect::Legacy);
    assert!(lines.fill().unwrap());
    assert_eq!(lines.ending(), Ending::Flow);
    assert_eq!(lines.text(), b"      data: [");
    match lines.take_flow() {
        Ok(Value::Bytes(b)) => assert_eq!(b.len(), 200_000),
        other => panic!("{other:?}"),
    }
    assert!(lines.fill().unwrap());
    assert_eq!(lines.text(), b"      x: 1");
    assert_eq!(lines.number(), 2);
}

#[test]
fn large_flow_list_inside_a_record() {
    let n = 1_000_000;
    let head = b"data:\n  start_timestamp: 1\n  type: \"VoxelMapUpdate\"\n  messages:\n  - timestamp: 5\n    message:\n      kind: 1\n      data: [";
    let tail = b"      sequence: 7\n";
    let input = head.chain(byte_list_gen(n)).chain(&tail[..]);
    let mut input = BufReader::new(input);
    let mut sink = Collect::default();
    let report = read_rdm_yaml(
        &mut input,
        &mut sink,
        V3,
        TypeLine::Present,
        Dialect::Legacy,
    )
    .unwrap();
    assert_eq!(report.warnings, vec![]);
    assert_eq!(sink.records.len(), 1);
    match sink.records[0].value.get("data") {
        Some(Value::Bytes(b)) => assert_eq!(b.len(), n),
        other => panic!("{other:?}"),
    }
    assert_eq!(sink.records[0].value.get("sequence"), Some(&Value::Int(7)));
}

// ---------------------------------------------------------------- block forms

#[test]
#[cfg_attr(
    not(has_real_data),
    ignore = "needs RDE_REAL_DATA, see docs/fixtures.md"
)]
fn block_lists_v1() {
    let text = real_fixture(&format!("{REAL_S0}/joint_states.yaml"));
    let (records, warnings) = read(&text);
    assert_eq!(warnings, vec![]);
    let first = &records[0].value;
    match first.get("position") {
        Some(Value::NumList(v)) => assert_eq!(v.len(), 19),
        other => panic!("{other:?}"),
    }
    let names = items(first.get("name"));
    assert_eq!(names.len(), 19);
    assert!(names.iter().all(|n| matches!(n, Value::Text(_))));
    assert_eq!(names[0], t("wahacz_L_joint"));
}

#[test]
fn block_list_kinds() {
    let text = b"data:\n  start_timestamp: 1\n  messages:\n  - timestamp: 5\n    message:\n      bytes:\n        - 3\n        - 255\n      ints:\n        - 3\n        - 256\n      chars:\n        - 0x41\n        - 0\n      bools:\n        - true\n        - false\n";
    let (records, warnings) = read(text);
    assert_eq!(warnings, vec![]);
    let v = &records[0].value;
    assert_eq!(v.get("bytes"), Some(&Value::Bytes(vec![3, 255])));
    assert_eq!(v.get("ints"), Some(&Value::NumList(vec![3.0, 256.0])));
    assert_eq!(v.get("chars"), Some(&Value::NumList(vec![65.0, 0.0])));
    assert_eq!(v.get("bools"), Some(&Value::BoolList(vec![true, false])));
}

#[test]
fn empty_key_is_empty_list() {
    let text = b"data:\n  start_timestamp: 1\n  messages:\n  - timestamp: 5\n    message:\n      name:\n      header:\n        frame_id: \"x\"\n";
    let (records, warnings) = read(text);
    assert_eq!(warnings, vec![]);
    assert_eq!(records[0].value.get("name"), Some(&Value::List(vec![])));
    assert_eq!(records[0].value.get("header.frame_id"), Some(&t("x")));
}

#[test]
#[cfg_attr(
    not(has_real_data),
    ignore = "needs RDE_REAL_DATA, see docs/fixtures.md"
)]
fn message_list() {
    let text = generated("v1_basic", "rover_can_driver_devices_status");
    let (records, warnings) = read(&text);
    assert_eq!(warnings, vec![]);
    let devices = items(records[0].value.get("data"));
    assert_eq!(devices.len(), 7);
    assert!(devices.iter().all(|d| matches!(d, Value::Map(_))));
    assert_eq!(devices[0].get("device_name"), Some(&t("drive_wheel_1")));
    assert_eq!(devices[0].get("can_id"), Some(&Value::Int(1)));

    let real = real_fixture(&format!("{REAL_S0}/rover_can_driver_devices_status.yaml"));
    let (records, warnings) = read(&real);
    assert_eq!(warnings, vec![]);
    assert_eq!(items(records[0].value.get("data")).len(), 8);
}

#[test]
fn fields_in_any_order() {
    let a = pose(1.5, true);
    let Val::Msg(mut fields) = pose(1.5, true) else {
        unreachable!()
    };
    fields.reverse();
    let b = Val::Msg(fields);
    let text = header_v3("PoseStamped") + &rec(10, &a) + &rec(20, &b);
    let (records, warnings) = read(text.as_bytes());
    assert_eq!(warnings, vec![]);
    assert_eq!(records.len(), 2);
    assert_eq!(
        records[0].value.get("pose.position.x"),
        Some(&Value::Float(1.5))
    );
    assert_eq!(
        records[0].value.get("pose.position.x"),
        records[1].value.get("pose.position.x")
    );
}

#[test]
fn strings_keep_sync_and_content() {
    for entry in ["quotes", "blocks", "string_arrays"] {
        let (records, warnings) = read(&generated("strings", entry));
        assert_eq!(warnings, vec![], "{entry}");
        assert_eq!(
            records.len() as u64,
            records_read("strings", entry),
            "{entry}"
        );
    }

    let (records, _) = read(&generated("strings", "quotes"));
    let v = &records[0].value;
    assert_eq!(v.get("inner"), Some(&t("say \"hi\" now")));
    assert_eq!(v.get("nested.text"), Some(&t("say \"hi\" now")));
    assert_eq!(v.get("trailing"), Some(&t("abc\"")));
    assert_eq!(v.get("lone"), Some(&t("\"")));
    assert_eq!(v.get("empty"), Some(&t("")));

    let (records, _) = read(&generated("strings", "blocks"));
    let v = &records[0].value;
    assert_eq!(v.get("two_lines"), Some(&t("a\nb")));
    assert_eq!(v.get("blank_between"), Some(&t("a\n\nb")));
    assert_eq!(v.get("trailing_newline"), Some(&t("end")));
    assert_eq!(v.get("fake_record"), Some(&t("x\n  - timestamp: 1\ny")));
    assert_eq!(
        records[1].value.get("fake_record"),
        Some(&t("  - timestamp: 2\n    message:\nz"))
    );

    let (records, _) = read(&generated("strings", "string_arrays"));
    assert_eq!(
        items(records[0].value.get("lines")),
        &[t("say \"hi\""), t("a\nb"), t("\""), t(""), t("end")]
    );
}

#[test]
fn block_string_line_shaped_like_a_flow_list_stays_text() {
    let value = msg([("s", text("x\ndata: [1, 2]\ny")), ("n", Val::Int(1))]);
    let text = header_v3("S") + &rec(10, &value) + &rec(20, &value);
    let (records, warnings) = read(text.as_bytes());
    assert_eq!(warnings, vec![]);
    assert_eq!(records.len(), 2);
    assert_eq!(records[1].value.get("s"), Some(&t("x\ndata: [1, 2]\ny")));
}

#[test]
fn deserialization_failed_record() {
    let good = pose(1.0, true);
    let text = header_v3("PoseStamped")
        + &rec(10, &good)
        + &rec(20, &text("Deserialization failed!"))
        + &rec(30, &good);
    let (records, warnings) = read(text.as_bytes());
    assert_eq!(warnings, vec![]);
    assert_eq!(records.len(), 3);
    assert_eq!(records[1].value, t("Deserialization failed!"));
}

#[test]
fn deserialization_failed_as_last_record_is_kept() {
    let failed = text("Deserialization failed!");
    let full = header_v3("PoseStamped") + &rec(10, &pose(1.0, true)) + &rec(20, &failed);
    let (records, warnings) = read(full.as_bytes());
    assert_eq!(warnings, vec![]);
    assert_eq!(records.len(), 2);
    assert_eq!(records[1].value, t("Deserialization failed!"));
    // cut before its closing quote or its newline
    for cut in [full.len() - 2, full.len() - 1] {
        let (records, warnings) = read(&full.as_bytes()[..cut]);
        assert_eq!(records.len(), 1, "cut at {cut}");
        assert_eq!(warnings, vec![FormatWarning::CutTail { records_kept: 1 }]);
    }
}

#[test]
fn last_record_after_deserialization_failed_compares_with_the_last_message() {
    let failed = text("Deserialization failed!");
    let cut = header_v3("PoseStamped")
        + &rec(10, &pose(1.0, true))
        + &rec(20, &failed)
        + &rec(30, &pose(3.0, false));
    let (records, warnings) = read(cut.as_bytes());
    assert_eq!(records.len(), 2);
    assert_eq!(warnings, vec![FormatWarning::CutTail { records_kept: 2 }]);
}

#[test]
fn empty_message_member() {
    let empty = msg([("structure_needs_at_least_one_member", Val::Int(0))]);
    let text = header_v3("Empty") + &rec(10, &empty);
    let (records, warnings) = read(text.as_bytes());
    assert_eq!(warnings, vec![]);
    assert_eq!(
        records[0].value,
        Value::Map(vec![(
            "structure_needs_at_least_one_member".to_string(),
            Value::Int(0)
        )])
    );
}

// ---------------------------------------------------------------- header

#[test]
fn header_reaches_the_sink() {
    let text = b"data:\n  start_timestamp: -5\n  type: \"A\\\"B\\\\C\"\n  messages:\n";
    let (sink, result) = read_with(text, TypeLine::Present);
    assert_eq!(result.unwrap().records, 0);
    assert_eq!(
        sink.headers,
        vec![FileHeader {
            start_ns: -5,
            type_name: Some("A\"B\\C".to_string()),
            format: V3,
        }]
    );
    let v1 = b"data:\n  start_timestamp: 7\n  messages:\n";
    let (sink, result) = read_with(v1, TypeLine::Absent);
    assert_eq!(result.unwrap().warnings, vec![]);
    assert_eq!(sink.headers[0].type_name, None);
    assert_eq!(sink.headers[0].start_ns, 7);
}

#[test]
fn cut_in_header_is_corrupt() {
    let text = generated("cut_plain", "cut_in_header");
    assert_eq!(corrupt_reason(&text, TypeLine::Present), "header cut");
    let full = b"data:\n  start_timestamp: 1\n  type: \"X\"\n  messages:\n";
    for cut in 1..full.len() {
        assert_eq!(
            corrupt_reason(&full[..cut], TypeLine::Present),
            "header cut",
            "cut at {cut}"
        );
    }
    assert_eq!(corrupt_reason(b"hello\n", TypeLine::Absent), "header cut");
}

#[test]
fn empty_file_is_corrupt() {
    assert_eq!(corrupt_reason(b"", TypeLine::Present), "empty file");
    assert_eq!(
        corrupt_reason(&generated("cut_plain", "empty_file"), TypeLine::Absent),
        "empty file"
    );
}

// ---------------------------------------------------------------- cut tail rule

fn assert_cut_entry(entry: &str) {
    let n = records_read("cut_plain", entry);
    let (records, warnings) = read(&generated("cut_plain", entry));
    assert_eq!(records.len() as u64, n, "{entry}");
    assert_eq!(
        warnings,
        vec![FormatWarning::CutTail { records_kept: n }],
        "{entry}"
    );
}

#[test]
fn cut_tail_in_timestamp_line() {
    assert_cut_entry("cut_in_timestamp_line");
}

#[test]
fn cut_tail_after_timestamp_line() {
    assert_cut_entry("cut_after_timestamp_line");
}

#[test]
fn cut_tail_in_nested_message() {
    assert_cut_entry("cut_in_nested_message");
}

#[test]
fn cut_tail_after_newline_fewer_fields() {
    assert_cut_entry("cut_after_newline_fewer_fields");
}

#[test]
fn cut_tail_inside_nested_message_all_top_level_present() {
    let text = header_v3("PoseStamped")
        + &rec(10, &pose(1.0, true))
        + &rec(20, &pose(2.0, true))
        + &rec(30, &pose(3.0, true))
        + &rec(40, &pose(4.0, false));
    assert!(text.ends_with('\n'));
    let (records, warnings) = read(text.as_bytes());
    assert_eq!(records.len(), 3);
    assert_eq!(warnings, vec![FormatWarning::CutTail { records_kept: 3 }]);
    assert_eq!(records[2].recv_ns, 30);
}

#[test]
fn cut_tail_list_values_not_compared() {
    let joints = |n: usize| {
        msg([
            (
                "name",
                Val::Array((0..n).map(|i| text(&format!("j{i}"))).collect()),
            ),
            (
                "position",
                Val::PrimArray((0..n).map(|i| float(i as f64 + 0.5)).collect()),
            ),
        ])
    };
    let text = header_v3("JointState") + &rec(10, &joints(2)) + &rec(20, &joints(3));
    let (records, warnings) = read(text.as_bytes());
    assert_eq!(warnings, vec![]);
    assert_eq!(records.len(), 2);
    assert_eq!(
        records[1].value.get("position"),
        Some(&Value::NumList(vec![0.5, 1.5, 2.5]))
    );
}

#[test]
fn cut_tail_after_complete_record() {
    let n = records_read("cut_plain", "cut_after_complete_record");
    let (records, warnings) = read(&generated("cut_plain", "cut_after_complete_record"));
    assert_eq!(warnings, vec![]);
    assert_eq!(records.len() as u64, n);
}

#[test]
fn single_record_complete() {
    let (records, warnings) = read(&generated("cut_plain", "single_record_complete"));
    assert_eq!(records.len(), 1);
    assert_eq!(warnings, vec![]);
}

#[test]
fn single_record_cut() {
    let (records, warnings) = read(&generated("cut_plain", "single_record_cut"));
    assert_eq!(records.len(), 0);
    assert_eq!(warnings, vec![FormatWarning::CutTail { records_kept: 0 }]);
}

#[test]
fn single_record_fewer_fields() {
    let (records, warnings) = read(&generated("cut_plain", "single_record_fewer_fields"));
    assert_eq!(records.len(), 1);
    assert_eq!(warnings, vec![]);
}

#[test]
fn cut_tail_at_every_byte_of_the_last_record() {
    let full = header_v3("PoseStamped")
        + &rec(10, &pose(1.0, true))
        + &rec(20, &pose(2.0, true))
        + &rec(30, &pose(3.0, true));
    // A cut right at the start of the last record leaves two complete records; one or two
    // spaces after it could also continue the second record, which is then dropped.
    let last_start = full.rfind("  - timestamp: ").unwrap();
    for cut in last_start + 1..full.len() {
        let kept = if cut < last_start + 3 { 1 } else { 2 };
        let (records, warnings) = read(&full.as_bytes()[..cut]);
        assert_eq!(records.len(), kept, "cut at {cut}");
        assert_eq!(
            warnings,
            vec![FormatWarning::CutTail {
                records_kept: kept as u64
            }],
            "cut at {cut}"
        );
    }
    let (records, warnings) = read(full.as_bytes());
    assert_eq!((records.len(), warnings), (3, vec![]));
}

#[test]
fn cut_inside_the_next_timestamp_prefix_keeps_the_record_before() {
    let full = header_v3("PoseStamped") + &rec(10, &pose(1.0, true)) + &rec(20, &pose(2.0, true));
    for fragment in ["  -", "  - ti", "  - timestamp:"] {
        let text = full.clone() + fragment;
        let (records, warnings) = read(text.as_bytes());
        assert_eq!(records.len(), 2, "{fragment:?}");
        assert_eq!(
            warnings,
            vec![FormatWarning::CutTail { records_kept: 2 }],
            "{fragment:?}"
        );
    }
    // One or two spaces may also start a further field of the last record: it is dropped.
    for fragment in [" ", "  "] {
        let text = full.clone() + fragment;
        let (records, warnings) = read(text.as_bytes());
        assert_eq!(records.len(), 1, "{fragment:?}");
        assert_eq!(
            warnings,
            vec![FormatWarning::CutTail { records_kept: 1 }],
            "{fragment:?}"
        );
    }
}

// ---------------------------------------------------------------- cut tail: list lengths

fn header_v2(type_name: &str) -> String {
    rde_fixtures::header(FormatVersion::V2, 1_000, Some(type_name))
}

/// v2 writes primitive arrays as block lists, one `- x` line per element.
fn rec_v2(recv_ns: i64, value: &Val) -> String {
    rde_fixtures::record(FormatVersion::V2, recv_ns, value)
}

/// JointState like: `name` and then `position` (the last field), `n` elements each.
fn joint_state(n: usize) -> Val {
    msg([
        (
            "name",
            Val::Array((0..n).map(|i| text(&format!("j{i}"))).collect()),
        ),
        (
            "position",
            Val::PrimArray((0..n).map(|i| float(i as f64 + 0.5)).collect()),
        ),
    ])
}

/// A list of `n` messages in `data`, each with a name and a `readings` block list of `r`
/// numbers; one element takes `3 + r` lines.
fn devices(n: usize, r: usize) -> Val {
    msg([(
        "data",
        Val::Array(
            (0..n)
                .map(|i| {
                    msg([
                        ("device_name", text(&format!("d{i}"))),
                        (
                            "readings",
                            Val::PrimArray((0..r).map(|k| float(k as f64 + 0.25)).collect()),
                        ),
                    ])
                })
                .collect(),
        ),
    )])
}

/// The byte offset just after the `count`-th `\n` at or after `from`.
fn after_newlines(text: &str, from: usize, count: usize) -> usize {
    let mut at = from;
    for _ in 0..count {
        at += text[at..].find('\n').unwrap() + 1;
    }
    at
}

#[test]
fn cut_tail_block_list_cut_at_newline_dropped() {
    let full =
        header_v2("JointState") + &rec_v2(10, &joint_state(19)) + &rec_v2(20, &joint_state(19));
    let last_start = full.rfind("  - timestamp: ").unwrap();
    let position = last_start + full[last_start..].find("position:").unwrap();
    // The key line, then the lines of elements 1 to 10.
    let cut = after_newlines(&full, position, 1 + 10);
    let (records, warnings) = read(&full.as_bytes()[..cut]);
    assert_eq!(records.len(), 1);
    assert_eq!(warnings, vec![FormatWarning::CutTail { records_kept: 1 }]);
    assert_eq!(records[0].recv_ns, 10);
    // Cut right after the key line: an empty list.
    let cut = after_newlines(&full, position, 1);
    let (records, warnings) = read(&full.as_bytes()[..cut]);
    assert_eq!(records.len(), 1);
    assert_eq!(warnings, vec![FormatWarning::CutTail { records_kept: 1 }]);
}

#[test]
fn cut_tail_message_list_cut_at_newline_dropped() {
    let full =
        header_v2("DevicesStatus") + &rec_v2(10, &devices(7, 3)) + &rec_v2(20, &devices(7, 3));
    let last_start = full.rfind("  - timestamp: ").unwrap();
    let data = last_start + full[last_start..].find("data:").unwrap();
    // The key line, then 4 complete elements.
    let cut = after_newlines(&full, data, 1 + 4 * (3 + 3));
    let (records, warnings) = read(&full.as_bytes()[..cut]);
    assert_eq!(records.len(), 1);
    assert_eq!(warnings, vec![FormatWarning::CutTail { records_kept: 1 }]);
    assert_eq!(items(records[0].value.get("data")).len(), 7);
}

#[test]
fn cut_tail_nested_list_in_last_message_dropped() {
    let full =
        header_v2("DevicesStatus") + &rec_v2(10, &devices(7, 3)) + &rec_v2(20, &devices(7, 3));
    let last_start = full.rfind("  - timestamp: ").unwrap();
    let data = last_start + full[last_start..].find("data:").unwrap();
    // 6 complete elements, then `-`, the name, `readings:` and 2 of its 3 numbers: the list of
    // messages keeps its length, only `readings` of the last element is shorter.
    let cut = after_newlines(&full, data, 1 + 6 * (3 + 3) + 3 + 2);
    let (records, warnings) = read(&full.as_bytes()[..cut]);
    assert_eq!(records.len(), 1);
    assert_eq!(warnings, vec![FormatWarning::CutTail { records_kept: 1 }]);
}

#[test]
fn cut_tail_list_lengths_compared_with_the_message_before_a_root_string() {
    let full = header_v2("JointState")
        + &rec_v2(10, &joint_state(19))
        + &rec_v2(20, &text("Deserialization failed!"))
        + &rec_v2(30, &joint_state(19));
    let last_start = full.rfind("  - timestamp: ").unwrap();
    let position = last_start + full[last_start..].find("position:").unwrap();
    let cut = after_newlines(&full, position, 1 + 10);
    let (records, warnings) = read(&full.as_bytes()[..cut]);
    assert_eq!(records.len(), 2);
    assert_eq!(warnings, vec![FormatWarning::CutTail { records_kept: 2 }]);
    let (records, warnings) = read(full.as_bytes());
    assert_eq!((records.len(), warnings), (3, vec![]));
}

#[test]
fn last_record_longer_list_kept() {
    let text =
        header_v2("JointState") + &rec_v2(10, &joint_state(10)) + &rec_v2(20, &joint_state(19));
    let (records, warnings) = read(text.as_bytes());
    assert_eq!(warnings, vec![]);
    assert_eq!(records.len(), 2);
    match records[1].value.get("position") {
        Some(Value::NumList(v)) => assert_eq!(v.len(), 19),
        other => panic!("{other:?}"),
    }
    // A longer list of messages; `data[2].readings` is absent in the record before.
    let text =
        header_v2("DevicesStatus") + &rec_v2(10, &devices(2, 3)) + &rec_v2(20, &devices(3, 3));
    let (records, warnings) = read(text.as_bytes());
    assert_eq!(warnings, vec![]);
    assert_eq!(items(records[1].value.get("data")).len(), 3);
}

#[test]
fn last_record_equal_lists_kept() {
    let block =
        header_v2("JointState") + &rec_v2(10, &joint_state(19)) + &rec_v2(20, &joint_state(19));
    let flow = header_v3("JointState") + &rec(10, &joint_state(19)) + &rec(20, &joint_state(19));
    let messages =
        header_v2("DevicesStatus") + &rec_v2(10, &devices(7, 3)) + &rec_v2(20, &devices(7, 3));
    let empty =
        header_v2("DevicesStatus") + &rec_v2(10, &devices(0, 0)) + &rec_v2(20, &devices(0, 0));
    for text in [block, flow, messages, empty] {
        let (records, warnings) = read(text.as_bytes());
        assert_eq!(warnings, vec![], "{text}");
        assert_eq!(records.len(), 2, "{text}");
    }
}

#[test]
fn cut_between_fields_of_the_last_list_message_dropped() {
    // The element count is unchanged, but the last element lacks a field of the element before
    // it.
    let full =
        header_v2("DevicesStatus") + &rec_v2(10, &devices(7, 3)) + &rec_v2(20, &devices(7, 3));
    let last_start = full.rfind("  - timestamp: ").unwrap();
    let data = last_start + full[last_start..].find("data:").unwrap();
    // 6 complete elements, then `-` and the name of the 7th.
    let cut = after_newlines(&full, data, 1 + 6 * (3 + 3) + 2);
    let (records, warnings) = read(&full.as_bytes()[..cut]);
    assert_eq!(records.len(), 1);
    assert_eq!(warnings, vec![FormatWarning::CutTail { records_kept: 1 }]);
    // Only the `-` of the 7th: an element without fields.
    let cut = after_newlines(&full, data, 1 + 6 * (3 + 3) + 1);
    let (records, warnings) = read(&full.as_bytes()[..cut]);
    assert_eq!(records.len(), 1);
    assert_eq!(warnings, vec![FormatWarning::CutTail { records_kept: 1 }]);
}

#[test]
fn single_record_partial_last_list_message_dropped() {
    let full = header_v2("DevicesStatus") + &rec_v2(10, &devices(3, 2));
    let data = full.find("      data:").unwrap();
    let cut = after_newlines(&full, data, 1 + 2 * (3 + 2) + 2);
    let (records, warnings) = read(&full.as_bytes()[..cut]);
    assert_eq!(records.len(), 0);
    assert_eq!(warnings, vec![FormatWarning::CutTail { records_kept: 0 }]);
    let (records, warnings) = read(full.as_bytes());
    assert_eq!((records.len(), warnings), (1, vec![]));
}

#[test]
fn last_record_shorter_flow_list_kept() {
    // A flow list ends only with `]` and a newline, so a cut inside it is already caught; a
    // shorter one is a complete record.
    let payload = |n: usize| {
        msg([
            (
                "values",
                Val::PrimArray((0..n).map(|i| float(i as f64)).collect()),
            ),
            (
                "data",
                Val::PrimArray((0..n).map(|i| Val::UInt(i as u64 % 256)).collect()),
            ),
        ])
    };
    let text = header_v3("Payload") + &rec(10, &payload(19)) + &rec(20, &payload(10));
    let (records, warnings) = read(text.as_bytes());
    assert_eq!(warnings, vec![]);
    assert_eq!(records.len(), 2);
    assert!(matches!(records[1].value.get("data"), Some(Value::Bytes(b)) if b.len() == 10));
}

#[test]
fn known_gap_block_string_cut_at_newline_kept() {
    // A cut right after a newline inside a trailing `|` string keeps the shortened string: there
    // is no length to compare (decision 0015, amendment).
    let note = |s: &str| msg([("n", Val::Int(1)), ("note", text(s))]);
    let full = header_v2("Note") + &rec_v2(10, &note("a\nb\nc")) + &rec_v2(20, &note("a\nb\nc"));
    let cut = full.len() - "          c\n".len();
    let (records, warnings) = read(&full.as_bytes()[..cut]);
    assert_eq!((records.len(), warnings), (2, vec![]));
    assert_eq!(records[1].value.get("note"), Some(&t("a\nb")));
}

#[test]
fn cut_tail_at_every_byte_of_a_last_message_list() {
    let full = header_v2("DevicesStatus")
        + &rec_v2(10, &devices(4, 2))
        + &rec_v2(20, &devices(4, 2))
        + &rec_v2(30, &devices(4, 2));
    assert!(full.ends_with("- 1.250000\n"), "data is the last field");
    let last_start = full.rfind("  - timestamp: ").unwrap();
    for cut in last_start + 1..full.len() {
        let kept = if cut < last_start + 3 { 1 } else { 2 };
        let (records, warnings) = read(&full.as_bytes()[..cut]);
        assert_eq!(records.len(), kept, "cut at {cut}");
        assert_eq!(
            warnings,
            vec![FormatWarning::CutTail {
                records_kept: kept as u64
            }],
            "cut at {cut}"
        );
    }
    let (records, warnings) = read(full.as_bytes());
    assert_eq!((records.len(), warnings), (3, vec![]));
}

/// Every cut inside the last record of `full` (records before it complete) keeps the records
/// before it and reports `CutTail`; the full text keeps every record without a warning.
fn assert_every_cut_of_the_last_record_reported(full: &str, records_before: usize) {
    let last_start = full.rfind("  - timestamp: ").unwrap();
    for cut in last_start + 1..full.len() {
        // One or two spaces after the record before could also continue it.
        let kept = if cut < last_start + 3 {
            records_before - 1
        } else {
            records_before
        };
        let (records, warnings) = read(&full.as_bytes()[..cut]);
        assert_eq!(records.len(), kept, "cut at {cut}");
        assert_eq!(
            warnings,
            vec![FormatWarning::CutTail {
                records_kept: kept as u64
            }],
            "cut at {cut}"
        );
    }
    let (records, warnings) = read(full.as_bytes());
    assert_eq!((records.len(), warnings), (records_before + 1, vec![]));
}

#[test]
fn one_element_list_message_cut_between_fields_dropped() {
    // Review probe 1: no element before the last one in its list; its reference is an element
    // of the same list in the previous record (fix round 1).
    let full =
        header_v2("DevicesStatus") + &rec_v2(10, &devices(1, 3)) + &rec_v2(20, &devices(1, 3));
    let last_start = full.rfind("  - timestamp: ").unwrap();
    let data = last_start + full[last_start..].find("data:").unwrap();
    for lines in [1 + 1, 1 + 2] {
        let cut = after_newlines(&full, data, lines);
        let (records, warnings) = read(&full.as_bytes()[..cut]);
        assert_eq!(records.len(), 1, "{lines} lines");
        assert_eq!(
            warnings,
            vec![FormatWarning::CutTail { records_kept: 1 }],
            "{lines} lines"
        );
    }
}

#[test]
fn single_record_one_element_list_message_known_gap_kept() {
    // Review probe 4: a single record file has no element to compare the only one with; the
    // format layer keeps it (known gap, the type is needed: M4.9).
    let full = header_v2("DevicesStatus") + &rec_v2(10, &devices(1, 3));
    let data = full.find("      data:").unwrap();
    let cut = after_newlines(&full, data, 1 + 2);
    let (records, warnings) = read(&full.as_bytes()[..cut]);
    assert_eq!((records.len(), warnings), (1, vec![]));
}

#[test]
fn grown_list_message_cut_in_trailing_block_list_dropped() {
    // Review probe 3: `data[2]` is absent in the previous record; its trailing `readings` is
    // compared with the element before it.
    let full =
        header_v2("DevicesStatus") + &rec_v2(10, &devices(2, 3)) + &rec_v2(20, &devices(3, 3));
    let last_start = full.rfind("  - timestamp: ").unwrap();
    let data = last_start + full[last_start..].find("data:").unwrap();
    // 2 complete elements, then `-`, the name, `readings:` and 1 of its 3 numbers.
    let cut = after_newlines(&full, data, 1 + 2 * (3 + 3) + 3 + 1);
    let (records, warnings) = read(&full.as_bytes()[..cut]);
    assert_eq!(records.len(), 1);
    assert_eq!(warnings, vec![FormatWarning::CutTail { records_kept: 1 }]);
    // Grown and complete: kept.
    let (records, warnings) = read(full.as_bytes());
    assert_eq!((records.len(), warnings), (2, vec![]));
}

#[test]
fn single_record_last_list_message_shorter_trailing_list_dropped() {
    let full = header_v2("DevicesStatus") + &rec_v2(10, &devices(3, 3));
    let data = full.find("      data:").unwrap();
    let cut = after_newlines(&full, data, 1 + 2 * (3 + 3) + 3 + 1);
    let (records, warnings) = read(&full.as_bytes()[..cut]);
    assert_eq!(records.len(), 0);
    assert_eq!(warnings, vec![FormatWarning::CutTail { records_kept: 0 }]);
}

#[test]
fn cut_tail_at_every_byte_of_a_one_element_message_list() {
    let full = header_v2("DevicesStatus")
        + &rec_v2(10, &devices(1, 2))
        + &rec_v2(20, &devices(1, 2))
        + &rec_v2(30, &devices(1, 2));
    assert!(full.ends_with("- 1.250000\n"), "data is the last field");
    assert_every_cut_of_the_last_record_reported(&full, 2);
}

#[test]
fn cut_tail_at_every_byte_of_nested_one_element_message_lists() {
    // `data` holds one message whose last field `sensors` holds one message.
    let nested = msg([(
        "data",
        Val::Array(vec![msg([
            ("id", Val::Int(7)),
            (
                "sensors",
                Val::Array(vec![msg([
                    ("name", text("s0")),
                    ("level", Val::Int(3)),
                    ("tags", Val::Array(vec![text("a"), text("b")])),
                ])]),
            ),
        ])]),
    )]);
    let full =
        header_v2("Nested") + &rec_v2(10, &nested) + &rec_v2(20, &nested) + &rec_v2(30, &nested);
    assert!(full.ends_with("- \"b\"\n"), "tags is the last field");
    assert_every_cut_of_the_last_record_reported(&full, 2);
}

#[test]
fn cut_tail_at_every_byte_of_a_grown_message_list() {
    let full = header_v2("DevicesStatus")
        + &rec_v2(10, &devices(2, 3))
        + &rec_v2(20, &devices(2, 3))
        + &rec_v2(30, &devices(3, 3));
    let (complete, _) = read(full.as_bytes());
    let whole = items(complete[2].value.get("data"));
    let last_start = full.rfind("  - timestamp: ").unwrap();
    let mut kept_cuts = Vec::new();
    for cut in last_start + 3..full.len() {
        let (records, warnings) = read(&full.as_bytes()[..cut]);
        if records.len() == 3 {
            // A cut right after an element the previous record also had looks like a complete
            // record with the old length (known gap); never a partial element.
            assert_eq!(warnings, vec![], "cut at {cut}");
            let data = items(records[2].value.get("data"));
            assert_eq!(data, &whole[..data.len()], "cut at {cut}");
            kept_cuts.push(cut);
        } else {
            assert_eq!(records.len(), 2, "cut at {cut}");
            assert_eq!(
                warnings,
                vec![FormatWarning::CutTail { records_kept: 2 }],
                "cut at {cut}"
            );
        }
    }
    // Only the cut right after the second element.
    let third = full.rfind("        -\n").unwrap();
    assert_eq!(kept_cuts, vec![third]);
}

#[test]
fn cut_tail_at_every_byte_of_a_last_block_list() {
    let full = header_v2("JointState")
        + &rec_v2(10, &joint_state(19))
        + &rec_v2(20, &joint_state(19))
        + &rec_v2(30, &joint_state(19));
    assert!(
        full.ends_with("- 18.500000\n"),
        "position is the last field"
    );
    // Every cut either keeps the complete record or reports it cut, never a shortened list:
    // the only complete last record is the full input.
    let last_start = full.rfind("  - timestamp: ").unwrap();
    for cut in last_start + 1..full.len() {
        let kept = if cut < last_start + 3 { 1 } else { 2 };
        let (records, warnings) = read(&full.as_bytes()[..cut]);
        assert_eq!(records.len(), kept, "cut at {cut}");
        assert_eq!(
            warnings,
            vec![FormatWarning::CutTail {
                records_kept: kept as u64
            }],
            "cut at {cut}"
        );
    }
    let (records, warnings) = read(full.as_bytes());
    assert_eq!((records.len(), warnings), (3, vec![]));
}

#[test]
fn record_leaf_sets() {
    let value = Value::Map(vec![
        (
            "a".to_string(),
            Value::Map(vec![("b".to_string(), Value::Int(1))]),
        ),
        ("c".to_string(), Value::List(vec![Value::Map(vec![])])),
        ("d".to_string(), Value::NumList(vec![1.0])),
    ]);
    let expected: BTreeSet<String> = ["a.b", "c", "d"].iter().map(|s| s.to_string()).collect();
    assert_eq!(record_leaf_set(&value), expected);
    assert_eq!(
        record_leaf_set(&t("Deserialization failed!")),
        BTreeSet::from([String::new()])
    );
}

// ---------------------------------------------------------------- bad records and robustness

#[test]
fn bad_record_in_middle_is_skipped_and_reported() {
    let good = pose(1.0, true);
    let before = header_v3("PoseStamped") + &rec(10, &good);
    let bad = "  - timestamp: 20\n    message:\n      ???\n";
    let text = before.clone() + bad + &rec(30, &good) + &rec(40, &good);
    let bad_line = before.lines().count() as u64 + 1;
    let (records, warnings) = read(text.as_bytes());
    let times: Vec<i64> = records.iter().map(|r| r.recv_ns).collect();
    assert_eq!(times, vec![10, 30, 40]);
    assert_eq!(warnings.len(), 1);
    match &warnings[0] {
        FormatWarning::BadRecord { index, line, .. } => {
            assert_eq!((*index, *line), (1, bad_line));
        }
        other => panic!("{other:?}"),
    }
}

#[test]
fn bad_flow_list_keeps_sync() {
    let text = "data:\n  start_timestamp: 1\n  type: \"X\"\n  messages:\n  - timestamp: 1\n    message:\n      data: [1, oops, 3]\n      n: 1\n  - timestamp: 2\n    message:\n      data: [1, 2]\n      n: 2\n  - timestamp: 3\n    message:\n      data: [4]\n      n: 3\n";
    let (records, warnings) = read(text.as_bytes());
    let times: Vec<i64> = records.iter().map(|r| r.recv_ns).collect();
    assert_eq!(times, vec![2, 3]);
    assert!(matches!(
        warnings.as_slice(),
        [FormatWarning::BadRecord {
            index: 0,
            line: 5,
            ..
        }]
    ));
}

#[test]
fn crlf_line_endings_parse_like_lf() {
    let value = msg([
        ("s", text("a\nb")),
        ("q", text("say \"hi\"")),
        ("data", Val::PrimArray(vec![Val::UInt(1), Val::UInt(2)])),
        ("list", Val::Array(vec![msg([("k", Val::Int(1))])])),
    ]);
    let lf = header_v3("X") + &rec(10, &value) + &rec(20, &value);
    let crlf = lf.replace('\n', "\r\n");
    let (lf_records, lf_warnings) = read(lf.as_bytes());
    let (crlf_records, crlf_warnings) = read(crlf.as_bytes());
    assert_eq!(lf_warnings, vec![]);
    assert_eq!(crlf_warnings, vec![]);
    assert_eq!(lf_records.len(), 2);
    assert_eq!(crlf_records, lf_records);
}

#[test]
fn non_utf8_string_is_lossy() {
    let mut text =
        b"data:\n  start_timestamp: 1\n  messages:\n  - timestamp: 5\n    message:\n      s: \""
            .to_vec();
    text.extend_from_slice(b"\xff\xfe\"\n");
    let (records, warnings) = read(&text);
    assert_eq!(warnings, vec![]);
    match records[0].value.get("s") {
        Some(Value::Text(s)) => assert!(s.contains('\u{FFFD}')),
        other => panic!("{other:?}"),
    }
}

#[test]
fn timestamps_kept_in_file_order() {
    let value = msg([("data", Val::Int(1))]);
    let text = header_v3("X")
        + &rec(3_000_000_000, &value)
        + &rec(2_000_000_000, &value)
        + &rec(4_000_000_000, &value);
    let (records, _) = read(text.as_bytes());
    let times: Vec<i64> = records.iter().map(|r| r.recv_ns).collect();
    assert_eq!(times, vec![3_000_000_000, 2_000_000_000, 4_000_000_000]);
}

/// Every plain `.yaml` file of the generated cases and the real excerpts reads with the
/// `records_read` count of its expected.json and without a `BadRecord` warning.
#[test]
fn all_plain_fixture_files_read_expected_counts() {
    let mut checked = 0;
    let mut cases: Vec<(PathBuf, PathBuf)> = Vec::new();
    for dir in std::fs::read_dir(repo().join("fixtures/generated")).unwrap() {
        let path = dir.unwrap().path();
        if path.is_dir() {
            let json = path.with_extension("expected.json");
            cases.push((path, json));
        }
    }
    if cfg!(has_real_data) {
        let real = Path::new(env!("RDE_REAL_DATA"));
        cases.push((real.join("local-v1"), real.join("local-v1.expected.json")));
    }
    for (data_dir, json) in cases {
        let expected: serde_json::Value =
            serde_json::from_slice(&std::fs::read(&json).unwrap()).unwrap();
        for (session, s) in expected["sessions"].as_object().unwrap() {
            let session_dir = data_dir.join(session);
            if !session_dir.is_dir() {
                continue;
            }
            for (entry, e) in s["entries"].as_object().unwrap() {
                let picked = e["picked"].as_str().unwrap_or("");
                if !picked.ends_with(".yaml") || e["format"].is_null() {
                    continue;
                }
                let text = std::fs::read(session_dir.join(picked)).unwrap();
                let (records, warnings) = read(&text);
                let what = format!("{}/{session}/{entry}", data_dir.display());
                assert_eq!(
                    records.len() as u64,
                    e["records_read"].as_u64().unwrap(),
                    "{what}"
                );
                assert!(
                    !warnings
                        .iter()
                        .any(|w| matches!(w, FormatWarning::BadRecord { .. })),
                    "{what}: {warnings:?}"
                );
                assert_eq!(
                    warnings.contains(&FormatWarning::CutTail {
                        records_kept: records.len() as u64
                    }),
                    e["cut_tail"].as_bool().unwrap() && entry != "single_record_fewer_fields",
                    "{what}"
                );
                checked += 1;
            }
        }
    }
    assert!(checked > 100, "only {checked} files checked");
}

#[test]
fn lines_track_numbers_and_endings() {
    let mut input: &[u8] = b"a\r\nb\nc";
    let mut lines = Lines::new(&mut input as &mut dyn BufRead, Dialect::Legacy);
    assert!(lines.fill().unwrap());
    assert_eq!((lines.text(), lines.number()), (&b"a"[..], 1));
    lines.advance().unwrap();
    assert!(lines.fill().unwrap());
    assert_eq!((lines.text(), lines.ending()), (&b"b"[..], Ending::Newline));
    lines.advance().unwrap();
    assert!(lines.fill().unwrap());
    assert_eq!((lines.text(), lines.ending()), (&b"c"[..], Ending::Eof));
    assert!(!lines.ended_with_newline());
    lines.advance().unwrap();
    assert!(!lines.fill().unwrap());
}

#[test]
fn block_string_followed_by_flow_list() {
    let value = msg([
        ("s", text("a\nb")),
        ("data", Val::PrimArray(vec![Val::UInt(1), Val::UInt(300)])),
    ]);
    let text = header_v3("X") + &rec(10, &value) + &rec(20, &value);
    let (records, warnings) = read(text.as_bytes());
    assert_eq!(warnings, vec![]);
    assert_eq!(records.len(), 2);
    assert_eq!(records[1].value.get("s"), Some(&t("a\nb")));
    assert_eq!(
        records[1].value.get("data"),
        Some(&Value::NumList(vec![1.0, 300.0]))
    );
}

// ---------------------------------------------------------------- dialect V4 (M4.8)

#[test]
fn v4_scalars_floats_and_special_values() {
    let v4 = |text: &str| parse_scalar(text.as_bytes(), Dialect::V4);
    assert_eq!(v4("0.1"), Ok(Value::Float(0.1)));
    assert_eq!(v4("3.0"), Ok(Value::Float(3.0)));
    assert_eq!(v4("3"), Ok(Value::Int(3)));
    assert_eq!(v4("-3"), Ok(Value::Int(-3)));
    assert_eq!(v4("1e-07"), Ok(Value::Float(1e-7)));
    assert_eq!(v4("1e+21"), Ok(Value::Float(1e21)));
    assert_eq!(v4("1.5E+3"), Ok(Value::Float(1500.0)));
    assert_eq!(v4(".inf"), Ok(Value::Float(f64::INFINITY)));
    assert_eq!(v4("-.inf"), Ok(Value::Float(f64::NEG_INFINITY)));
    assert!(matches!(v4(".nan"), Ok(Value::Float(f)) if f.is_nan()));
    assert_eq!(v4("18446744073709551615"), Ok(Value::UInt(u64::MAX)));
    assert_eq!(v4("0x41"), Ok(Value::Char(0x41)));
    assert_eq!(v4("true"), Ok(Value::Bool(true)));
    // the spellings of v1 to v3 are no v4 values
    for old in [
        "nan", "-nan", "inf", "-inf", "+.inf", "1e", "1.2.3", "e5", "",
    ] {
        assert!(v4(old).is_err(), "{old:?}");
    }
}

#[test]
fn legacy_scalars_do_not_know_v4_forms() {
    let legacy = |text: &str| parse_scalar(text.as_bytes(), Dialect::Legacy);
    for v4_only in [".nan", ".inf", "-.inf", "1e-07", "1e+21", "3e5"] {
        assert!(legacy(v4_only).is_err(), "{v4_only:?}");
    }
    // strings are not unescaped: the text between the first and the last quote is the value
    assert_eq!(legacy(r#""a\nb""#), Ok(t(r"a\nb")));
    assert_eq!(legacy(r#""a"b""#), Ok(t("a\"b")));
    assert_eq!(legacy(r#""a\q""#), Ok(t(r"a\q")));
}

#[test]
fn v4_strings_are_unescaped() {
    let v4 = |text: &str| parse_scalar(text.as_bytes(), Dialect::V4);
    assert_eq!(v4(r#""""#), Ok(t("")));
    assert_eq!(v4(r#""a: b # c""#), Ok(t("a: b # c")));
    assert_eq!(v4(r#""\"\\\n\r\t\0""#), Ok(t("\"\\\n\r\t\0")));
    assert_eq!(
        v4(r#""\x01\x1f\x1F\x7f""#),
        Ok(t("\u{1}\u{1f}\u{1f}\u{7f}"))
    );
    assert_eq!(v4(r#""\N\L\P""#), Ok(t("\u{85}\u{2028}\u{2029}")));
    assert_eq!(v4("\"z\u{105}\u{1f600}\""), Ok(t("z\u{105}\u{1f600}")));
    // an invalid UTF-8 byte becomes U+FFFD
    assert_eq!(
        parse_scalar(b"\"a\xffb\"", Dialect::V4),
        Ok(t("a\u{fffd}b"))
    );
    // a backslash before the last quote escapes it: no closing quote
    assert!(v4(r#""a\""#).is_err());
    for bad in [
        r#""\q""#,
        r#""\a""#,
        r#""\/""#,
        r#""\u0041""#,
        r#""\x""#,
        r#""\x1""#,
        r#""\xZZ""#,
        r#""\x80""#,
        r#""\xff""#,
        r#""a"b""#,
        r#""a"#,
        r#""a\"#,
        r#"""#,
        r#""a" "#,
    ] {
        assert!(v4(bad).is_err(), "{bad}");
    }
    // the reason names the escape
    assert!(v4(r#""\q""#).unwrap_err().contains("escape"));
}

#[test]
fn v4_flow_lists_hold_floats() {
    let list = |text: &str| {
        let mut input = text.as_bytes();
        parse_flow_list(&mut input, Dialect::V4)
    };
    match list("0.1, 3.0, .nan]\n").unwrap() {
        Value::NumList(v) => assert_eq!((v[0], v[1], v[2].is_nan(), v.len()), (0.1, 3.0, true, 3)),
        other => panic!("{other:?}"),
    }
    assert_eq!(list("1.0, 2.0]\n"), Ok(Value::NumList(vec![1.0, 2.0])));
    assert_eq!(list("1, 2]\n"), Ok(Value::Bytes(vec![1, 2])));
    assert_eq!(
        list("1e-07, -.inf]\n"),
        Ok(Value::NumList(vec![1e-7, f64::NEG_INFINITY]))
    );
    assert_eq!(list("]\n"), Ok(Value::NumList(Vec::new())));
    assert!(list("nan]\n").is_err());
    assert!(list("0.1, .nan\n").is_err());
}

#[test]
fn v4_header_needs_the_marker_line() {
    let v4 = b"data:\n  start_timestamp: 1\n  type: \"T\"\n  format_version: 4\n  messages:\n  - timestamp: 2\n    message:\n      data: 1.5\n";
    let read_v4 = |text: &[u8]| {
        let mut sink = Collect::default();
        let mut input: &[u8] = text;
        let result = read_rdm_yaml(&mut input, &mut sink, V3, TypeLine::Present, Dialect::V4);
        (sink, result)
    };
    let (sink, result) = read_v4(v4);
    assert_eq!(result.unwrap().records, 1);
    assert_eq!(sink.headers[0].type_name.as_deref(), Some("T"));
    assert_eq!(sink.records[0].value.get("data"), Some(&Value::Float(1.5)));
    // a v3 header, a marker with another number and a cut marker are not a v4 header
    for text in [
        &b"data:\n  start_timestamp: 1\n  type: \"T\"\n  messages:\n"[..],
        b"data:\n  start_timestamp: 1\n  type: \"T\"\n  format_version: 5\n  messages:\n",
        b"data:\n  start_timestamp: 1\n  type: \"T\"\n  format_version: 4",
        b"data:\n  start_timestamp: 1\n  type: \"T\"\n  format_version: 4\n",
    ] {
        let (_, result) = read_v4(text);
        assert_eq!(corrupt_text(result), "header cut");
    }
    // the older dialect does not skip the marker line
    let mut sink = Collect::default();
    let mut input: &[u8] = v4;
    let result = read_rdm_yaml(
        &mut input,
        &mut sink,
        V3,
        TypeLine::Present,
        Dialect::Legacy,
    );
    assert_eq!(corrupt_text(result), "header cut");
}

fn corrupt_text(result: Result<ReadReport, FormatError>) -> String {
    match result {
        Err(FormatError::Corrupt { reason, .. }) => reason,
        other => panic!("expected Corrupt, got {other:?}"),
    }
}
