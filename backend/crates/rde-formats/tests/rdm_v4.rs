//! The `rdm-yaml-v4` record format (M4.8): detection next to v1 to v3, the v4 floats, strings and
//! cut tail on the generated cases `rdm_v4_*` and on inline input.

use std::io::Cursor;
use std::path::{Path, PathBuf};

use rde_formats::{
    DirSource, EntryInfo, EntryRole, FileHeader, FormatError, FormatId, FormatRegistry,
    FormatWarning, RawRecord, RdmYamlV1, RdmYamlV2, RdmYamlV3, RdmYamlV4, ReadReport, RecordFormat,
    RecordSink, Source, Value, list_sessions, pick_entries, read_entry_from,
};
use serde_json::Value as Json;

const SESSION: &str = "00000000000000000000_2026-11-29_10_00_00";

fn repo() -> PathBuf {
    Path::new(env!("CARGO_MANIFEST_DIR")).join("../../..")
}

fn generated(case: &str) -> PathBuf {
    repo().join("fixtures/generated").join(case)
}

fn expected_of(path: &str) -> Json {
    let text = std::fs::read_to_string(repo().join(path)).unwrap_or_else(|e| panic!("{path}: {e}"));
    serde_json::from_str(&text).unwrap()
}

#[derive(Default)]
struct Collect {
    header: Option<FileHeader>,
    records: Vec<RawRecord>,
}

impl RecordSink for Collect {
    fn header(&mut self, header: FileHeader) {
        assert!(self.header.is_none(), "header delivered twice");
        self.header = Some(header);
    }

    fn record(&mut self, record: RawRecord) {
        assert!(self.header.is_some(), "record before the header");
        self.records.push(record);
    }
}

struct Read1 {
    format: FormatId,
    report: ReadReport,
    sink: Collect,
}

fn entry_info(path: &str) -> EntryInfo {
    EntryInfo {
        path: path.into(),
        entry_name: path.trim_end_matches(".yaml").into(),
        role: EntryRole::Main,
        size_bytes: 0,
        mtime_ns: 0,
    }
}

/// Reads bytes through the registry, like the ingest does.
fn read_bytes(bytes: &[u8]) -> Result<Read1, FormatError> {
    let mut sink = Collect::default();
    let (format, report) = read_entry_from(
        &entry_info("x.yaml"),
        Box::new(Cursor::new(bytes.to_vec())),
        &FormatRegistry::with_defaults(),
        &mut sink,
    )?;
    Ok(Read1 {
        format,
        report,
        sink,
    })
}

/// The picked entries of the only session of a case, read through the registry.
fn read_session(dir: &Path) -> Vec<(EntryInfo, Result<Read1, FormatError>)> {
    let source = DirSource::open(dir).unwrap();
    let registry = FormatRegistry::with_defaults();
    pick_entries(&source.entries().unwrap())
        .into_iter()
        .map(|entry| {
            let mut sink = Collect::default();
            let result =
                read_entry_from(&entry, source.open(&entry).unwrap(), &registry, &mut sink).map(
                    |(format, report)| Read1 {
                        format,
                        report,
                        sink,
                    },
                );
            (entry, result)
        })
        .collect()
}

/// The session directory of a generated case, found like the server finds sessions.
fn case_session(case: &str) -> PathBuf {
    let sessions = list_sessions(&generated(case)).unwrap();
    assert_eq!(sessions.len(), 1, "{case}: one session");
    assert_eq!(sessions[0].info.name, SESSION);
    sessions[0].info.path.clone()
}

/// Everything `expected.json` says about the entries of a case that the format layer decides,
/// checked for every entry; the cases hold only structural cuts, so `cut_tail` is a format
/// warning here.
fn assert_case(case: &str) -> Vec<(EntryInfo, Result<Read1, FormatError>)> {
    let expected = expected_of(&format!("fixtures/generated/{case}.expected.json"));
    let entries = &expected["sessions"][SESSION]["entries"];
    let read = read_session(&case_session(case));
    assert_eq!(
        read.len(),
        entries.as_object().unwrap().len(),
        "{case}: entry count"
    );
    for (entry, result) in &read {
        let want = &entries[&entry.entry_name];
        let label = format!("{case}/{}", entry.entry_name);
        assert_eq!(entry.path, want["picked"].as_str().unwrap(), "{label}");
        if let Some(reason) = want["unreadable"].as_str() {
            match result {
                Err(FormatError::Corrupt { reason: got, .. }) => assert_eq!(got, reason, "{label}"),
                other => panic!(
                    "{label}: expected Corrupt({reason}), got {:?}",
                    other.as_ref().err()
                ),
            }
            continue;
        }
        let got = result.as_ref().unwrap_or_else(|e| panic!("{label}: {e}"));
        assert_eq!(
            got.format.0,
            want["format"].as_str().unwrap(),
            "{label} format"
        );
        let header = got.sink.header.as_ref().unwrap();
        assert_eq!(header.format, got.format, "{label} header format");
        assert_eq!(
            header.start_ns,
            want["start_ns"].as_i64().unwrap(),
            "{label}"
        );
        assert_eq!(
            header.type_name.as_deref(),
            want["type_name"].as_str(),
            "{label}"
        );
        let records = want["records_read"].as_u64().unwrap();
        assert_eq!(got.sink.records.len() as u64, records, "{label} records");
        assert_eq!(got.report.records, records, "{label} report.records");
        assert_eq!(
            got.sink.records.first().map(|r| r.recv_ns),
            want["first_recv_ns"].as_i64(),
            "{label} first_recv_ns"
        );
        assert_eq!(
            got.sink.records.last().map(|r| r.recv_ns),
            want["last_recv_ns"].as_i64(),
            "{label} last_recv_ns"
        );
        let expected_warnings = if want["cut_tail"] == true {
            vec![FormatWarning::CutTail {
                records_kept: records,
            }]
        } else {
            Vec::new()
        };
        assert_eq!(got.report.warnings, expected_warnings, "{label} warnings");
    }
    read
}

/// The records of one entry of an already read case.
fn records_of<'a>(
    read: &'a [(EntryInfo, Result<Read1, FormatError>)],
    entry: &str,
) -> &'a [RawRecord] {
    let (_, result) = read
        .iter()
        .find(|(e, _)| e.entry_name == entry)
        .unwrap_or_else(|| panic!("no entry {entry}"));
    &result.as_ref().unwrap().sink.records
}

fn field<'a>(record: &'a RawRecord, path: &str) -> &'a Value {
    record
        .value
        .get(path)
        .unwrap_or_else(|| panic!("no field {path} in {:?}", record.value))
}

/// A v4 file with the given record bodies (`message:` and what follows it, lines indented by 6).
fn v4_file(bodies: &[&str]) -> Vec<u8> {
    let mut text = String::from(
        "data:\n  start_timestamp: 1\n  type: \"Probe\"\n  format_version: 4\n  messages:\n",
    );
    for (k, body) in bodies.iter().enumerate() {
        text += &format!("  - timestamp: {}\n    message:\n{body}", 10 + k);
    }
    text.into_bytes()
}

/// The single value of `data: <text>` of a one record file.
fn data_of(text: &str) -> Value {
    let read = read_bytes(&v4_file(&[&format!("      data: {text}\n")])).unwrap();
    assert_eq!(read.format.0, "rdm-yaml-v4");
    assert_eq!(read.report.warnings, [], "data: {text}");
    read.sink.records[0].value.get("data").unwrap().clone()
}

fn first_4k(path: &Path) -> Vec<u8> {
    let mut bytes = std::fs::read(path).unwrap();
    bytes.truncate(4096);
    bytes
}

#[test]
fn v4_header_is_detected_yes() {
    let head = b"data:\n  start_timestamp: 1\n  type: \"UInt16\"\n  format_version: 4\n  messages:\n  - timestamp: 2\n    message:\n      data: 4\n";
    assert_eq!(RdmYamlV4.detect(head), rde_formats::Detection::Yes);
    for (name, format) in [
        ("v1", &RdmYamlV1 as &dyn RecordFormat),
        ("v2", &RdmYamlV2),
        ("v3", &RdmYamlV3),
    ] {
        assert_eq!(format.detect(head), rde_formats::Detection::No, "{name}");
    }
    let registry = FormatRegistry::with_defaults();
    assert_eq!(registry.detect(head).unwrap().id(), FormatId("rdm-yaml-v4"));
    // a header only file, and the same with flow lists and block lists in the records
    let header_only =
        b"data:\n  start_timestamp: 1\n  type: \"UInt16\"\n  format_version: 4\n  messages:\n";
    assert_eq!(registry.detect(header_only).unwrap().id().0, "rdm-yaml-v4");
    let flow = b"data:\n  start_timestamp: 1\n  type: \"J\"\n  format_version: 4\n  messages:\n  - timestamp: 2\n    message:\n      position: [0.5, 1.0]\n";
    let block = b"data:\n  start_timestamp: 1\n  type: \"J\"\n  format_version: 4\n  messages:\n  - timestamp: 2\n    message:\n      names:\n        - \"a\"\n        - 1.5\n";
    for head in [&flow[..], &block[..]] {
        assert_eq!(RdmYamlV4.detect(head), rde_formats::Detection::Yes);
        assert_eq!(registry.detect(head).unwrap().id().0, "rdm-yaml-v4");
    }
    // every entry file of the generated cases starts with that header
    for case in [
        "rdm_v4_complete",
        "rdm_v4_values",
        "rdm_v4_strings",
        "rdm_v4_cut",
    ] {
        let read = assert_case(case);
        for (entry, result) in &read {
            let head = first_4k(&case_session(case).join(&entry.path));
            let Ok(result) = result else {
                // the cut headers: the marker line is still there or it is cut
                continue;
            };
            assert_eq!(result.format.0, "rdm-yaml-v4", "{case}/{}", entry.path);
            assert_eq!(
                RdmYamlV4.detect(&head),
                rde_formats::Detection::Yes,
                "{case}/{}",
                entry.path
            );
            for format in [&RdmYamlV1 as &dyn RecordFormat, &RdmYamlV2, &RdmYamlV3] {
                assert_eq!(format.detect(&head), rde_formats::Detection::No);
            }
        }
    }
}

#[test]
fn v3_head_is_not_v4() {
    let heads: [&[u8]; 4] = [
        b"data:\n  start_timestamp: 1\n  type: \"UInt16\"\n  messages:\n",
        b"data:\n  start_timestamp: 1\n  type: \"J\"\n  messages:\n  - timestamp: 2\n    message:\n      position: [0.500000]\n",
        b"data:\n  start_timestamp: 1\n  type: \"J\"\n  messages:\n  - timestamp: 2\n    message:\n      position:\n      - 0.500000\n",
        b"data:\n  start_timestamp: 1\n  messages:\n",
    ];
    for head in heads {
        assert_eq!(RdmYamlV4.detect(head), rde_formats::Detection::No);
        assert_ne!(
            FormatRegistry::with_defaults().detect(head).unwrap().id().0,
            "rdm-yaml-v4"
        );
    }
    // a v3 file of the generated cases, and a cut v4 header that lacks the marker line
    let v3 = first_4k(&generated("v3_basic").join(SESSION).join("robot_pose.yaml"));
    assert_eq!(RdmYamlV4.detect(&v3), rde_formats::Detection::No);
    assert_eq!(
        RdmYamlV4.detect(b"data:\n  start_timestamp: 1\n  type: \"J\"\n"),
        rde_formats::Detection::No
    );
    assert_eq!(
        RdmYamlV4.detect(b"data:\n  start_timestamp: 1\n  type: \"J\"\n  format_vers"),
        rde_formats::Detection::No
    );
    // another version number is not v4
    assert_eq!(
        RdmYamlV4.detect(
            b"data:\n  start_timestamp: 1\n  type: \"J\"\n  format_version: 5\n  messages:\n"
        ),
        rde_formats::Detection::No
    );
    assert_eq!(RdmYamlV4.detect(b""), rde_formats::Detection::No);
}

#[test]
fn registry_still_detects_v1_to_v3() {
    // the generated sessions of the earlier formats, each entry with the format it was written in
    let read = assert_case("mixed_versions");
    let format_of = |name: &str| {
        read.iter()
            .find(|(entry, _)| entry.entry_name == name)
            .map(|(_, result)| result.as_ref().unwrap().format.0)
    };
    assert_eq!(format_of("robot_pose"), Some("rdm-yaml-v1"));
    assert_eq!(format_of("joint_states"), Some("rdm-yaml-v2"));
    assert_eq!(format_of("machine_resources"), Some("rdm-yaml-v3"));
    assert_eq!(format_of("errors_counter"), Some("rdm-yaml-v3"));
    for case in ["v1_basic", "v3_basic", "values_v1", "values_v3", "strings"] {
        let expected = expected_of(&format!("fixtures/generated/{case}.expected.json"));
        let entries = &expected["sessions"][SESSION]["entries"];
        for (entry, result) in read_session(&case_session(case)) {
            let want = entries[&entry.entry_name]["format"].as_str().unwrap();
            assert_eq!(
                result.unwrap().format.0,
                want,
                "{case}/{}",
                entry.entry_name
            );
        }
    }
    // the real sessions: v1 and v3 files
    if !cfg!(has_real_data) {
        return; // the generated cases above are the part every checkout can run
    }
    let real = expected_of(concat!(env!("RDE_REAL_DATA"), "/local-v1.expected.json"));
    let mut counts = std::collections::BTreeMap::new();
    for (name, session) in real["sessions"].as_object().unwrap() {
        let dir = Path::new(env!("RDE_REAL_DATA")).join("local-v1").join(name);
        for (entry, result) in read_session(&dir) {
            let want = session["entries"][&entry.entry_name]["format"]
                .as_str()
                .unwrap();
            assert_eq!(
                result.unwrap().format.0,
                want,
                "{name}/{}",
                entry.entry_name
            );
            *counts.entry(want.to_string()).or_insert(0) += 1;
        }
    }
    assert_eq!(
        counts.keys().map(String::as_str).collect::<Vec<_>>(),
        ["rdm-yaml-v1", "rdm-yaml-v3"]
    );
    // and a v4 file next to them
    let read = assert_case("rdm_v4_complete");
    assert!(
        read.iter()
            .all(|(_, r)| r.as_ref().unwrap().format.0 == "rdm-yaml-v4")
    );
}

#[test]
fn v4_reads_shortest_floats() {
    let sum = data_of("0.30000000000000004");
    match sum {
        Value::Float(f) => assert_eq!(f.to_bits(), (0.1f64 + 0.2f64).to_bits()),
        other => panic!("{other:?}"),
    }
    assert_eq!(data_of("0.1"), Value::Float(0.1));
    assert_eq!(data_of("-2.5"), Value::Float(-2.5));
    assert_eq!(data_of("5e-324"), Value::Float(5e-324));
    // the generated case: float64 and float32 fields
    let read = assert_case("rdm_v4_values");
    let doubles = records_of(&read, "doubles");
    match field(&doubles[0], "sum") {
        Value::Float(f) => assert_eq!(f.to_bits(), (0.1f64 + 0.2f64).to_bits()),
        other => panic!("{other:?}"),
    }
    assert_eq!(field(&doubles[0], "third"), &Value::Float(1.0 / 3.0));
    assert_eq!(field(&doubles[0], "largest"), &Value::Float(f64::MAX));
    assert_eq!(field(&doubles[0], "smallest"), &Value::Float(5e-324));
    assert_eq!(field(&doubles[1], "mid"), &Value::Float(123_456.789));
    // a float32 is read as the f64 of its shortest text: 0.1f -> 0.1, not 0.10000000149011612
    let singles = records_of(&read, "singles");
    assert_eq!(field(&singles[0], "tenth"), &Value::Float(0.1));
    assert_eq!(
        field(&singles[0], "two_pow_24"),
        &Value::Float(16_777_216.0)
    );
    assert_eq!(field(&singles[1], "tenth"), &Value::Float(0.3));
    assert_eq!(field(&singles[0], "tiny"), &Value::Float(1e-7));
    assert_eq!(field(&singles[0], "negative"), &Value::Float(-61.5));
    assert_case("rdm_v4_complete");
}

#[test]
fn v4_reads_yaml_special_floats() {
    match data_of(".nan") {
        Value::Float(f) => assert!(f.is_nan()),
        other => panic!("{other:?}"),
    }
    assert_eq!(data_of(".inf"), Value::Float(f64::INFINITY));
    assert_eq!(data_of("-.inf"), Value::Float(f64::NEG_INFINITY));
    // the spellings of v1 to v3 are not v4 values: the record is bad
    for old in ["nan", "-nan", "inf", "-inf"] {
        let read = read_bytes(&v4_file(&[
            "      data: 1.5\n",
            &format!("      data: {old}\n"),
            "      data: 2.5\n",
        ]))
        .unwrap();
        assert_eq!(read.sink.records.len(), 2, "{old}");
        assert!(
            matches!(
                read.report.warnings.as_slice(),
                [FormatWarning::BadRecord { index: 1, .. }]
            ),
            "{old}: {:?}",
            read.report.warnings
        );
    }
    let read = assert_case("rdm_v4_values");
    for record in records_of(&read, "special_floats") {
        for name in ["not_a_number", "negative_nan", "single_nan"] {
            assert!(
                matches!(field(record, name), Value::Float(f) if f.is_nan()),
                "{name}"
            );
        }
        for name in ["infinity", "single_infinity"] {
            assert_eq!(field(record, name), &Value::Float(f64::INFINITY), "{name}");
        }
        for name in ["negative_infinity", "single_negative_infinity"] {
            assert_eq!(
                field(record, name),
                &Value::Float(f64::NEG_INFINITY),
                "{name}"
            );
        }
    }
}

#[test]
fn v4_integral_floats_stay_floats() {
    assert_eq!(data_of("3.0"), Value::Float(3.0));
    assert_eq!(data_of("3"), Value::Int(3));
    assert_eq!(data_of("100.0"), Value::Float(100.0));
    assert_eq!(data_of("-0.0").clone(), Value::Float(-0.0));
    assert_eq!(data_of("-1"), Value::Int(-1));
    assert_eq!(data_of("18446744073709551615"), Value::UInt(u64::MAX));
    let read = assert_case("rdm_v4_values");
    let doubles = records_of(&read, "doubles");
    assert_eq!(field(&doubles[0], "whole"), &Value::Float(100.0));
    assert_eq!(field(&doubles[1], "whole"), &Value::Float(3.0));
    assert_eq!(field(&doubles[2], "whole"), &Value::Float(1.0));
    assert_eq!(field(&doubles[0], "zero"), &Value::Float(0.0));
    assert_eq!(
        field(&doubles[0], "fixed_wins_tie"),
        &Value::Float(10_000.0)
    );
    let integers = records_of(&read, "integers");
    assert_eq!(field(&integers[0], "three"), &Value::Int(3));
    assert_eq!(field(&integers[0], "count"), &Value::Int(100));
    assert_eq!(field(&integers[0], "signed_min"), &Value::Int(i64::MIN));
    assert_eq!(field(&integers[0], "unsigned_max"), &Value::UInt(u64::MAX));
}

#[test]
fn v4_reads_exponent_floats() {
    assert_eq!(data_of("1e-07"), Value::Float(1e-7));
    assert_eq!(data_of("1e+21"), Value::Float(1e21));
    assert_eq!(data_of("1.5e-10"), Value::Float(1.5e-10));
    assert_eq!(data_of("3.4e+38"), Value::Float(3.4e38));
    assert_eq!(data_of("-1e+21"), Value::Float(-1e21));
    let read = assert_case("rdm_v4_values");
    let doubles = records_of(&read, "doubles");
    assert_eq!(field(&doubles[0], "small"), &Value::Float(1e-7));
    assert_eq!(field(&doubles[0], "big"), &Value::Float(1e21));
    assert_eq!(field(&doubles[1], "small"), &Value::Float(-1e-7));
    assert_eq!(field(&doubles[1], "big"), &Value::Float(1e22));
    assert_eq!(field(&doubles[2], "small"), &Value::Float(1.5e-10));
    assert_eq!(field(&doubles[0], "exponent_wins"), &Value::Float(1e5));
}

#[test]
fn v4_float_flow_list() {
    let text = data_of("[0.1, 3.0, .nan]");
    match text {
        Value::NumList(v) => {
            assert_eq!(v.len(), 3);
            assert_eq!(&v[..2], &[0.1, 3.0]);
            assert!(v[2].is_nan());
        }
        other => panic!("{other:?}"),
    }
    assert_eq!(data_of("[1.0, 2.0]"), Value::NumList(vec![1.0, 2.0]));
    assert_eq!(data_of("[1, 2]"), Value::Bytes(vec![1, 2]));
    assert_eq!(
        data_of("[1e-07, -.inf, .inf]"),
        Value::NumList(vec![1e-7, f64::NEG_INFINITY, f64::INFINITY])
    );
    assert_eq!(data_of("[]"), Value::NumList(Vec::new()));
    let read = assert_case("rdm_v4_values");
    let lists = records_of(&read, "float_lists");
    match field(&lists[0], "doubles") {
        Value::NumList(v) => assert_eq!((v[0], v[1], v[2].is_nan()), (0.1, 3.0, true)),
        other => panic!("{other:?}"),
    }
    assert_eq!(
        field(&lists[0], "whole_floats"),
        &Value::NumList(vec![1.0, 2.0, 3.0])
    );
    assert_eq!(
        field(&lists[0], "singles"),
        &Value::NumList(vec![0.1, 1.0, 16_777_216.0, 1e-7])
    );
    assert_eq!(
        field(&lists[0], "ints"),
        &Value::NumList(vec![-3.0, 0.0, 40_000.0])
    );
    assert_eq!(field(&lists[0], "bytes"), &Value::Bytes(vec![0, 1, 255]));
    assert_eq!(
        field(&lists[0], "flags"),
        &Value::BoolList(vec![true, false])
    );
    assert_eq!(field(&lists[0], "empty"), &Value::NumList(Vec::new()));
    match field(&lists[0], "mixed_specials") {
        Value::NumList(v) => assert_eq!(
            &v[1..],
            &[f64::INFINITY, f64::NEG_INFINITY, -0.0, 1e-7, 1e21]
        ),
        other => panic!("{other:?}"),
    }
    assert_eq!(
        field(&lists[1], "mixed_specials"),
        &Value::NumList(vec![
            -0.25,
            f64::INFINITY,
            f64::NEG_INFINITY,
            -0.0,
            1e-7,
            1e21
        ])
    );
}

#[test]
fn v4_unescapes_strings() {
    let input = format!(r#"name: "He said \"hi\"\n\tpath\\x{} \x01""#, '\u{e9}');
    assert_eq!(
        data_of(&input["name: ".len()..]),
        Value::Text("He said \"hi\"\n\tpath\\x\u{e9} \u{1}".to_string())
    );
    // every escape of the writer
    assert_eq!(
        data_of(r#""\"\\\n\r\t\0\x1F\x7f\N\L\P""#),
        Value::Text("\"\\\n\r\t\0\u{1f}\u{7f}\u{85}\u{2028}\u{2029}".to_string())
    );
    // raw UTF-8 as is
    assert_eq!(
        data_of("\"za\u{17c}\u{f3}\u{142}\u{107}\""),
        Value::Text("za\u{17c}\u{f3}\u{142}\u{107}".to_string())
    );
    let read = assert_case("rdm_v4_strings");
    let escapes = records_of(&read, "escapes");
    let text = |value: &Value| match value {
        Value::Text(text) => text.clone(),
        other => panic!("{other:?}"),
    };
    assert_eq!(text(field(&escapes[0], "quotes")), "say \"hi\" now");
    assert_eq!(
        text(field(&escapes[1], "quotes")),
        "he said \"no\" and \"yes\""
    );
    assert_eq!(text(field(&escapes[0], "backslash")), "C:\\path\\x");
    assert_eq!(text(field(&escapes[0], "literal_n")), "not a newline: \\n");
    assert_eq!(text(field(&escapes[0], "newline")), "a\nb");
    assert_eq!(text(field(&escapes[1], "newline")), "x\n\ny");
    assert_eq!(text(field(&escapes[0], "trailing_newline")), "end\n");
    assert_eq!(text(field(&escapes[0], "tab_and_return")), "a\tb\r\nc");
    assert_eq!(text(field(&escapes[0], "nul")), "a\0b");
    assert_eq!(text(field(&escapes[0], "controls")), "\u{1}\u{1f}\u{7f}");
    assert_eq!(text(field(&escapes[0], "next_line")), "a\u{85}b");
    assert_eq!(text(field(&escapes[0], "line_separator")), "a\u{2028}b");
    assert_eq!(
        text(field(&escapes[0], "paragraph_separator")),
        "a\u{2029}b"
    );
    assert_eq!(
        text(field(&escapes[0], "utf8")),
        "za\u{17c}\u{f3}\u{142}\u{107} g\u{119}\u{15b}l\u{105} \u{1f600}"
    );
    assert_eq!(text(field(&escapes[0], "only_a_quote")), "\"");
    assert_eq!(text(field(&escapes[0], "only_a_backslash")), "\\");
    assert_eq!(text(field(&escapes[0], "empty")), "");
}

#[test]
fn v4_string_with_hash_and_colon() {
    assert_eq!(data_of("\"a: b # c\""), Value::Text("a: b # c".to_string()));
    assert_eq!(
        data_of("\"key: [1, 2]\""),
        Value::Text("key: [1, 2]".to_string())
    );
    let read = assert_case("rdm_v4_strings");
    let lookalikes = records_of(&read, "lookalikes");
    assert_eq!(
        field(&lookalikes[0], "hash_and_colon"),
        &Value::Text("a: b # c".to_string())
    );
    assert_eq!(
        field(&lookalikes[0], "fake_key"),
        &Value::Text("key: [1, 2]".to_string())
    );
    assert_eq!(field(&lookalikes[0], "pipe"), &Value::Text("|".to_string()));
    assert_eq!(
        field(&lookalikes[0], "fake_record"),
        &Value::Text("x\n  - timestamp: 1\n    message:\ny".to_string())
    );
    assert_eq!(
        field(&lookalikes[0], "flow_list"),
        &Value::Text("[1, 2, 3]".to_string())
    );
    assert_eq!(
        field(&lookalikes[1], "flow_list"),
        &Value::Text("- item".to_string())
    );
    assert_eq!(
        field(&lookalikes[0], "nested.text"),
        &Value::Text("[1, 2, 3]".to_string())
    );
}

#[test]
fn v4_empty_string_and_empty_list() {
    assert_eq!(data_of("\"\""), Value::Text(String::new()));
    let read = read_bytes(&v4_file(&[
        "      name: \"\"\n      items:\n      other: 1\n",
    ]))
    .unwrap();
    assert_eq!(read.report.warnings, []);
    let value = &read.sink.records[0].value;
    assert_eq!(value.get("name"), Some(&Value::Text(String::new())));
    assert_eq!(value.get("items"), Some(&Value::List(Vec::new())));
    assert_eq!(value.get("other"), Some(&Value::Int(1)));
    let read = assert_case("rdm_v4_strings");
    for record in records_of(&read, "string_arrays") {
        assert_eq!(field(record, "empty_list"), &Value::List(Vec::new()));
    }
}

#[test]
fn v4_string_arrays_are_escaped() {
    let read = read_bytes(&v4_file(&["      lines:\n        - \"a\\\"b\"\n"])).unwrap();
    assert_eq!(read.report.warnings, []);
    assert_eq!(
        read.sink.records[0].value.get("lines"),
        Some(&Value::List(vec![Value::Text("a\"b".to_string())]))
    );
    let read = assert_case("rdm_v4_strings");
    let arrays = records_of(&read, "string_arrays");
    let items = |names: &[&str]| {
        Value::List(
            names
                .iter()
                .map(|s| Value::Text((*s).to_string()))
                .collect(),
        )
    };
    assert_eq!(
        field(&arrays[0], "lines"),
        &items(&["say \"hi\"", "a\nb", "\"", "", "end\n", "back\\slash"])
    );
    assert_eq!(field(&arrays[1], "lines"), &items(&["one", "two\n\nthree"]));
    assert_eq!(field(&arrays[0], "plain"), &items(&["x", "y"]));
}

#[test]
fn v4_cut_tail_follows_the_structural_rule() {
    // the cases: cuts inside the last record are reported, a complete last record is kept
    let read = assert_case("rdm_v4_cut");
    let cut = |name: &str| {
        read.iter()
            .find(|(e, _)| e.entry_name == name)
            .unwrap()
            .1
            .as_ref()
    };
    for name in [
        "cut_in_timestamp_line",
        "cut_after_timestamp_line",
        "cut_in_nested_message",
        "cut_after_newline_fewer_fields",
        "single_record_cut",
    ] {
        let read = cut(name).unwrap();
        let kept = read.sink.records.len() as u64;
        assert_eq!(
            read.report.warnings,
            [FormatWarning::CutTail { records_kept: kept }],
            "{name}"
        );
        assert_eq!(
            kept,
            if name == "single_record_cut" { 0 } else { 4 },
            "{name}"
        );
    }
    for name in ["cut_after_complete_record", "single_record_complete"] {
        let read = cut(name).unwrap();
        assert_eq!(read.report.warnings, [], "{name}");
    }
    for name in ["cut_in_header", "cut_in_format_version"] {
        assert!(
            matches!(cut(name), Err(FormatError::Corrupt { reason, .. }) if reason == "header cut"),
            "{name}"
        );
    }

    // a last record without its final newline is dropped, whatever its text says
    let full = v4_file(&[
        "      data: 1.5\n",
        "      data: 2.5\n",
        "      data: 3.5\n",
    ]);
    let kept = read_bytes(&full).unwrap();
    assert_eq!(kept.report.warnings, []);
    assert_eq!(kept.sink.records.len(), 3);
    let without_newline = &full[..full.len() - 1];
    let read = read_bytes(without_newline).unwrap();
    assert_eq!(read.sink.records.len(), 2);
    assert_eq!(
        read.report.warnings,
        [FormatWarning::CutTail { records_kept: 2 }]
    );
    // a cut inside a string: the closing quote is missing, and an escaped quote is no closing one
    for cut_text in [
        "      data: \"abc",
        "      data: \"abc\\",
        "      data: \"abc\\\"",
    ] {
        let bodies = ["      data: \"x\"\n", "      data: \"y\"\n", cut_text];
        let read = read_bytes(&v4_file(&bodies)).unwrap();
        assert_eq!(read.sink.records.len(), 2, "{cut_text}");
        assert_eq!(
            read.report.warnings,
            [FormatWarning::CutTail { records_kept: 2 }],
            "{cut_text}"
        );
    }
    // a single record that ends with a newline is kept
    let single = read_bytes(&v4_file(&["      data: 1.5\n"])).unwrap();
    assert_eq!(single.report.warnings, []);
    assert_eq!(single.sink.records.len(), 1);
    // a partial record start after the last record shows that it is complete
    let mut partial = v4_file(&["      data: 1.5\n", "      data: 2.5\n"]);
    partial.extend_from_slice(b"  - ti");
    let read = read_bytes(&partial).unwrap();
    assert_eq!(read.sink.records.len(), 2);
}

#[test]
fn v4_bad_escape_is_a_bad_record() {
    let bytes = v4_file(&[
        "      data: \"fine\"\n",
        "      data: \"\\q\"\n",
        "      data: \"also fine\"\n",
    ]);
    let read = read_bytes(&bytes).unwrap();
    assert_eq!(read.format.0, "rdm-yaml-v4");
    assert_eq!(read.sink.records.len(), 2);
    assert_eq!(
        read.sink.records[0].value.get("data"),
        Some(&Value::Text("fine".to_string()))
    );
    assert_eq!(
        read.sink.records[1].value.get("data"),
        Some(&Value::Text("also fine".to_string()))
    );
    // the header has 5 lines, every record 3: the second record starts on line 9
    match read.report.warnings.as_slice() {
        [
            FormatWarning::BadRecord {
                index: 1,
                line: 9,
                reason,
            },
        ] => {
            assert!(reason.contains("escape"), "{reason}");
        }
        other => panic!("{other:?}"),
    }
    // the other escapes the writer never writes are bad too
    for bad in [
        r#""\x80""#,
        r#""\xZZ""#,
        r#""\x1""#,
        r#""\u0041""#,
        r#""\a""#,
        r#""\/""#,
        r#""a"b""#,
        r#""a\"#,
    ] {
        let bytes = v4_file(&[
            "      data: 1.5\n",
            &format!("      data: {bad}\n"),
            "      data: 2.5\n",
        ]);
        let read = read_bytes(&bytes).unwrap();
        assert_eq!(read.sink.records.len(), 2, "{bad}");
        assert!(
            matches!(
                read.report.warnings.as_slice(),
                [FormatWarning::BadRecord { index: 1, .. }]
            ),
            "{bad}: {:?}",
            read.report.warnings
        );
    }
}
