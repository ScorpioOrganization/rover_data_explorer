//! Reads the picked entries of the fixture sessions through `read_entry_from` and compares them
//! with the `expected.json` files next to the fixtures.

use std::io::Cursor;
use std::path::{Path, PathBuf};

use rde_formats::{
    DecodeWarning, DirSource, EntryInfo, FileHeader, FormatError, FormatId, FormatRegistry,
    FormatWarning, RawRecord, ReadReport, RecordSink, Source, TarXzSource, Value, pick_entries,
    read_entry_from,
};
use serde_json::Value as Json;

fn repo() -> PathBuf {
    PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("../../..")
}

fn generated(case: &str) -> PathBuf {
    repo().join("fixtures/generated").join(case)
}

fn load_json(path: &Path) -> Json {
    serde_json::from_str(&std::fs::read_to_string(path).unwrap()).unwrap()
}

fn expected_of(case: &str) -> Json {
    load_json(&repo().join(format!("fixtures/generated/{case}.expected.json")))
}

#[derive(Default)]
struct Collect {
    header: Option<FileHeader>,
    records: Vec<RawRecord>,
}

impl RecordSink for Collect {
    fn header(&mut self, header: FileHeader) {
        assert!(self.header.is_none(), "header delivered twice");
        assert!(self.records.is_empty(), "header after a record");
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

fn read_bytes(entry: &EntryInfo, bytes: Vec<u8>) -> Result<Read1, FormatError> {
    let mut sink = Collect::default();
    let (format, report) = read_entry_from(
        entry,
        Box::new(Cursor::new(bytes)),
        &FormatRegistry::with_defaults(),
        &mut sink,
    )?;
    Ok(Read1 {
        format,
        report,
        sink,
    })
}

/// Picked entries of a session directory, read through the registry.
fn read_dir_session(dir: &Path) -> Vec<(EntryInfo, Result<Read1, FormatError>)> {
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

fn session_names(expected: &Json) -> Vec<String> {
    expected["sessions"]
        .as_object()
        .unwrap()
        .iter()
        .filter(|(_, session)| session["listed"] == true && session["kind"] == "dir")
        .map(|(name, _)| name.clone())
        .collect()
}

fn count(report: &ReadReport, f: impl Fn(&FormatWarning) -> bool) -> usize {
    report.warnings.iter().filter(|w| f(w)).count()
}

fn stream_warnings(report: &ReadReport) -> Vec<u64> {
    report
        .warnings
        .iter()
        .filter_map(|w| match w {
            FormatWarning::Stream(DecodeWarning::TruncatedStream { decoded_bytes }) => {
                Some(*decoded_bytes)
            }
            _ => None,
        })
        .collect()
}

fn has_primitive_list(value: &Value) -> bool {
    match value {
        Value::NumList(_) | Value::BoolList(_) | Value::Bytes(_) => true,
        Value::List(items) => items.iter().any(has_primitive_list),
        Value::Map(fields) => fields.iter().any(|(_, v)| has_primitive_list(v)),
        _ => false,
    }
}

/// Everything `expected.json` says about an entry that the format layer decides.
/// `cut_tail_in_format` is false for entries whose cut tail only the ingest reports.
fn assert_entry(
    label: &str,
    want: &Json,
    got: &Result<Read1, FormatError>,
    cut_tail_in_format: bool,
) {
    if let Some(reason) = want["unreadable"].as_str() {
        match got {
            Err(FormatError::Corrupt { reason: got, .. }) => assert_eq!(got, reason, "{label}"),
            other => panic!(
                "{label}: expected Corrupt({reason}), got {:?}",
                other.as_ref().err()
            ),
        }
        return;
    }
    let got = got.as_ref().unwrap_or_else(|e| panic!("{label}: {e}"));
    let want_format = want["format"].as_str().unwrap();
    if got.format.0 != want_format {
        // A v2 file without a list of primitives looks like v3 (the tie goes to v3); both read
        // it the same way, so that is the only difference accepted.
        let lists = got
            .sink
            .records
            .iter()
            .any(|r| has_primitive_list(&r.value));
        assert!(
            want_format == "rdm-yaml-v2" && got.format.0 == "rdm-yaml-v3" && !lists,
            "{label}: format {} instead of {want_format}",
            got.format.0
        );
    }
    let header = got.sink.header.as_ref().unwrap();
    assert_eq!(header.format, got.format, "{label} header format");
    assert_eq!(
        header.start_ns,
        want["start_ns"].as_i64().unwrap(),
        "{label} start_ns"
    );
    assert_eq!(
        header.type_name.as_deref(),
        want["type_name"].as_str(),
        "{label} type_name"
    );
    let records = want["records_read"].as_u64().unwrap();
    assert_eq!(got.sink.records.len() as u64, records, "{label} records");
    assert_eq!(got.report.records, records, "{label} report.records");
    if cut_tail_in_format {
        // Otherwise the times belong to the records the ingest keeps.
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
    }
    assert_eq!(
        count(&got.report, |w| matches!(
            w,
            FormatWarning::BadRecord { .. }
        )),
        0,
        "{label} bad records"
    );
    let cut_tails = count(&got.report, |w| matches!(w, FormatWarning::CutTail { .. }));
    let want_cut_tails = usize::from(cut_tail_in_format && want["cut_tail"] == true);
    assert_eq!(cut_tails, want_cut_tails, "{label} cut tail warnings");
    let streams = stream_warnings(&got.report);
    if want["truncated_stream"] == true {
        assert_eq!(
            streams,
            [want["decoded_bytes"].as_u64().unwrap()],
            "{label} stream"
        );
    } else {
        assert!(
            streams.is_empty(),
            "{label}: unexpected stream warning {streams:?}"
        );
    }
}

/// Every picked entry of every directory session of a generated case.
fn assert_case(case: &str) {
    let expected = expected_of(case);
    for name in session_names(&expected) {
        let entries = &expected["sessions"][&name]["entries"];
        let read = read_dir_session(&generated(case).join(&name));
        assert_eq!(
            read.len(),
            entries.as_object().unwrap().len(),
            "{case}: entry count"
        );
        for (entry, result) in &read {
            let want = &entries[&entry.entry_name];
            assert_eq!(entry.path, want["picked"].as_str().unwrap(), "{case}");
            assert_entry(&format!("{case}/{}", entry.entry_name), want, result, true);
        }
    }
}

#[test]
fn basic_cases_read_expected() {
    for case in ["v1_basic", "v2_basic", "v3_basic"] {
        assert_case(case);
    }
}

#[test]
fn mixed_versions_detected_per_file() {
    assert_case("mixed_versions");
    let session = "00000000000000000000_2026-11-29_10_00_00";
    let read = read_dir_session(&generated("mixed_versions").join(session));
    let format_of = |name: &str| {
        read.iter()
            .find(|(entry, _)| entry.entry_name == name)
            .and_then(|(_, result)| result.as_ref().ok())
            .map(|r| r.format.0)
    };
    assert_eq!(format_of("robot_pose"), Some("rdm-yaml-v1"));
    assert_eq!(format_of("joint_states"), Some("rdm-yaml-v2"));
    assert_eq!(format_of("machine_resources"), Some("rdm-yaml-v3"));
    assert_eq!(format_of("errors_counter"), Some("rdm-yaml-v3"));
}

#[test]
fn values_cases_read_without_warnings() {
    for case in ["values_v3", "values_v1"] {
        assert_case(case);
        let expected = expected_of(case);
        for name in session_names(&expected) {
            for (entry, result) in read_dir_session(&generated(case).join(&name)) {
                let read = result.unwrap();
                assert!(
                    read.report.warnings.is_empty(),
                    "{case}/{}: {:?}",
                    entry.entry_name,
                    read.report.warnings
                );
            }
        }
    }
}

#[test]
fn strings_case_counts() {
    assert_case("strings");
}

#[test]
fn cut_plain_cases_read_expected() {
    // `single_record_fewer_fields`: the ingest (M1.12) reports its cut tail, not the format layer.
    let expected = expected_of("cut_plain");
    for name in session_names(&expected) {
        let entries = &expected["sessions"][&name]["entries"];
        for (entry, result) in read_dir_session(&generated("cut_plain").join(&name)) {
            let want = &entries[&entry.entry_name];
            let in_format = entry.entry_name != "single_record_fewer_fields";
            assert_entry(
                &format!("cut_plain/{}", entry.entry_name),
                want,
                &result,
                in_format,
            );
        }
    }
}

#[test]
fn cut_zst_reports_truncated_streams() {
    let expected = expected_of("cut_zst");
    let session = "00000000000000000000_2026-11-29_10_00_00";
    let read = read_dir_session(&generated("cut_zst").join(session));
    let entries = &expected["sessions"][session]["entries"];
    let result_of = |name: &str| {
        &read
            .iter()
            .find(|(entry, _)| entry.entry_name == name)
            .unwrap()
            .1
    };

    let cut_frame = result_of("cut_frame").as_ref().unwrap();
    let want = &entries["cut_frame"];
    assert_eq!(
        cut_frame.report.warnings,
        [FormatWarning::Stream(DecodeWarning::TruncatedStream {
            decoded_bytes: want["decoded_bytes"].as_u64().unwrap()
        })]
    );
    assert_eq!(
        cut_frame.sink.records.len() as u64,
        want["records_read"].as_u64().unwrap()
    );

    let large = result_of("cut_mid_large_record").as_ref().unwrap();
    let want = &entries["cut_mid_large_record"];
    assert!(large.report.warnings.contains(&FormatWarning::CutTail {
        records_kept: want["records_read"].as_u64().unwrap()
    }));
    assert_eq!(
        stream_warnings(&large.report),
        [want["decoded_bytes"].as_u64().unwrap()]
    );
    assert_eq!(
        large.sink.records.len() as u64,
        want["records_read"].as_u64().unwrap()
    );

    // A standalone frame cut so that it decodes to nothing.
    match result_of("last_only_cut") {
        Err(FormatError::Corrupt { reason, .. }) => assert_eq!(reason, "empty file"),
        other => panic!("last_only_cut: {:?}", other.as_ref().err()),
    }

    for (name, result) in read.iter().map(|(e, r)| (&e.entry_name, r)) {
        if name != "last_only_cut" {
            assert_entry(&format!("cut_zst/{name}"), &entries[name], result, true);
        }
    }
}

#[test]
fn header_only_case() {
    assert_case("header_only");
    let expected = expected_of("header_only");
    for name in session_names(&expected) {
        for (entry, result) in read_dir_session(&generated("header_only").join(&name)) {
            let read = result.unwrap();
            assert!(read.sink.records.is_empty(), "{}", entry.entry_name);
            assert!(read.report.warnings.is_empty(), "{}", entry.entry_name);
            let header = read.sink.header.unwrap();
            // A header only v2 or v3 file reads as v3; v1 headers have no type line.
            assert_eq!(header.type_name.is_some(), read.format.0 == "rdm-yaml-v3");
        }
    }
}

#[test]
fn archive_entries_read_like_dir() {
    let expected = expected_of("archives");
    let registry = FormatRegistry::with_defaults();
    let mut archives = 0;
    for (key, session) in expected["sessions"].as_object().unwrap() {
        if !(key.ends_with(".tar.xz") && session["listed"] == true) {
            continue;
        }
        archives += 1;
        let source = TarXzSource::open(&generated("archives").join(key)).unwrap();
        let mut read = 0;
        source
            .for_each_entry(&mut |entry, reader| {
                let want = &session["entries"][&entry.entry_name];
                if want["picked"] != entry.path.as_str() {
                    return Ok(());
                }
                let mut bytes = Vec::new();
                reader.read_to_end(&mut bytes)?;
                let mut sink = Collect::default();
                let result =
                    read_entry_from(entry, Box::new(Cursor::new(bytes)), &registry, &mut sink).map(
                        |(format, report)| Read1 {
                            format,
                            report,
                            sink,
                        },
                    );
                assert_entry(&format!("{key}/{}", entry.entry_name), want, &result, true);
                read += 1;
                Ok(())
            })
            .unwrap();
        assert_eq!(read, session["entries"].as_object().unwrap().len(), "{key}");
    }
    assert_eq!(archives, 3);
}

fn real_expected() -> Json {
    load_json(&repo().join("fixtures/real/local-v1.expected.json"))
}

fn real_session(name: &str) -> PathBuf {
    repo().join("fixtures/real/local-v1").join(name)
}

#[test]
fn real_sessions_read_expected() {
    let expected = real_expected();
    let sessions = expected["sessions"].as_object().unwrap();
    assert_eq!(sessions.len(), 3);
    let mut sizes = Vec::new();
    for (name, session) in sessions {
        let read = read_dir_session(&real_session(name));
        sizes.push(read.len());
        for (entry, result) in &read {
            let want = &session["entries"][&entry.entry_name];
            assert_entry(&format!("{name}/{}", entry.entry_name), want, result, true);
            let read = result.as_ref().unwrap();
            assert!(
                read.report.warnings.is_empty(),
                "{name}/{}",
                entry.entry_name
            );
        }
    }
    sizes.sort_unstable();
    assert_eq!(sizes, [53, 53, 57]);
}

#[test]
fn real_v1_robot_pose_first_record() {
    let session = "00000000000000000000_2026-03-21_23_20_39";
    let want = &real_expected()["first_values"]["robot_pose"];
    let bytes = std::fs::read(real_session(session).join("robot_pose.yaml")).unwrap();
    let entry = EntryInfo {
        path: "robot_pose.yaml".into(),
        entry_name: "robot_pose".into(),
        role: rde_formats::EntryRole::Main,
        size_bytes: bytes.len() as u64,
        mtime_ns: 0,
    };
    let read = read_bytes(&entry, bytes).unwrap();
    assert_eq!(read.format.0, "rdm-yaml-v1");
    assert_eq!(
        read.sink.header.as_ref().unwrap().start_ns,
        1774131639824250210
    );
    assert_eq!(want["start_ns"], 1774131639824250210_i64);
    let first = &read.sink.records[0];
    assert_eq!(first.recv_ns, 1774131639924356571);
    assert_eq!(
        first.value.get("pose.position.x"),
        Some(&Value::Float(-0.006288))
    );
    assert_eq!(
        first.value.get("header.frame_id"),
        Some(&Value::Text("map".into()))
    );
    assert_eq!(
        first.value.get("header.stamp.sec"),
        Some(&Value::Int(1774131639))
    );
    assert_eq!(
        first.value.get("header.stamp.nanosec"),
        Some(&Value::Int(801467370))
    );
}

#[test]
fn real_session3_headers_have_types() {
    let session = "00000000000000000003_2026-08-08_12_58_01";
    let bytes = std::fs::read(real_session(session).join("errors_counter.yaml")).unwrap();
    let entry = EntryInfo {
        path: "errors_counter.yaml".into(),
        entry_name: "errors_counter".into(),
        role: rde_formats::EntryRole::Main,
        size_bytes: bytes.len() as u64,
        mtime_ns: 0,
    };
    let read = read_bytes(&entry, bytes).unwrap();
    assert_eq!(read.format.0, "rdm-yaml-v3");
    assert_eq!(
        read.sink.header.unwrap().type_name.as_deref(),
        Some("UInt16")
    );
    assert!(read.sink.records.is_empty());
}

fn plain_entry(path: &str) -> EntryInfo {
    EntryInfo {
        path: path.into(),
        entry_name: path.trim_end_matches(".yaml").into(),
        role: rde_formats::EntryRole::Main,
        size_bytes: 0,
        mtime_ns: 0,
    }
}

#[test]
fn undetected_inputs_are_reported_by_kind() {
    let corrupt = |bytes: &[u8]| match read_bytes(&plain_entry("x.yaml"), bytes.to_vec()) {
        Err(FormatError::Corrupt { entry, reason }) => {
            assert_eq!(entry, "x.yaml");
            Some(reason)
        }
        Err(FormatError::UnknownFormat { entry }) => {
            assert_eq!(entry, "x.yaml");
            None
        }
        other => panic!("{:?}", other.err()),
    };
    assert_eq!(corrupt(b""), Some("empty file".to_string()));
    for cut in [
        &b"d"[..],
        b"data:",
        b"data:\n",
        b"data:\n  start_t",
        b"data:\n  start_timestamp: ",
        b"data:\n  start_timestamp: 17",
    ] {
        assert_eq!(corrupt(cut), Some("header cut".to_string()), "{cut:?}");
    }
    assert_eq!(corrupt(b"hello"), None);
    assert_eq!(corrupt(b"data:\n  start_timestamp: x\n"), None);
    assert_eq!(corrupt(b"data:\n  start_timestamp: 1\n  other:\n"), None);
}

#[test]
fn decoder_warnings_are_appended_after_format_warnings() {
    // The cut zstd entry of `cut_zst` has a CutTail and a Stream warning.
    let session = "00000000000000000000_2026-11-29_10_00_00";
    let read = read_dir_session(&generated("cut_zst").join(session));
    let large = read
        .iter()
        .find(|(entry, _)| entry.entry_name == "cut_mid_large_record")
        .unwrap()
        .1
        .as_ref()
        .unwrap();
    assert!(matches!(
        large.report.warnings[0],
        FormatWarning::CutTail { .. }
    ));
    assert!(matches!(large.report.warnings[1], FormatWarning::Stream(_)));
}

#[test]
#[ignore = "needs fixtures/golden (M0.9)"]
fn golden_entries_read() {
    let dir = repo().join("fixtures/golden/0000000");
    let summary = load_json(&repo().join("fixtures/golden/0000000.summary.json"));
    let sessions = summary
        .get("sessions")
        .unwrap_or(&summary)
        .as_object()
        .unwrap();
    let registry = FormatRegistry::with_defaults();
    let mut seen_sessions = 0;
    for (name, session) in sessions {
        let stem = name.replace(':', "_");
        let files = session.get("files").unwrap_or(session);
        // Per file: `records` (lines starting with `  - timestamp: `) and `zstd_ok` (`zstd -t`
        // passed); the summary of M0.9 lists them per file path.
        let file = |path: &str| &files[path];
        let archive = dir.join(format!("{stem}.tar.xz"));
        let mut results: Vec<(EntryInfo, Result<Read1, FormatError>)> = Vec::new();
        if archive.is_file() {
            let source = TarXzSource::open(&archive).unwrap();
            let all = source.entries().unwrap();
            let picked = pick_entries(&all);
            source
                .for_each_entry(&mut |entry, reader| {
                    if picked.iter().any(|p| p.path == entry.path) {
                        let mut bytes = Vec::new();
                        reader.read_to_end(&mut bytes)?;
                        let mut sink = Collect::default();
                        let result = read_entry_from(
                            entry,
                            Box::new(Cursor::new(bytes)),
                            &registry,
                            &mut sink,
                        )
                        .map(|(format, report)| Read1 {
                            format,
                            report,
                            sink,
                        });
                        results.push((entry.clone(), result));
                    }
                    Ok(())
                })
                .unwrap();
        } else {
            results = read_dir_session(&dir.join(&stem));
        }
        assert!(!results.is_empty(), "{name}");
        seen_sessions += 1;
        for (entry, result) in results {
            let read = result.unwrap_or_else(|e| panic!("{name}/{}: {e}", entry.path));
            let label = format!("{name}/{}", entry.path);
            assert_eq!(
                count(&read.report, |w| matches!(
                    w,
                    FormatWarning::BadRecord { .. }
                )),
                0,
                "{label}"
            );
            let summary_file = file(&entry.path);
            let records = summary_file["records"].as_u64().unwrap();
            let got = read.sink.records.len() as u64;
            let cut = count(&read.report, |w| matches!(w, FormatWarning::CutTail { .. }));
            if cut == 1 {
                assert_eq!(got, records - 1, "{label}");
            } else {
                assert_eq!(got, records, "{label}");
            }
            if entry.path.ends_with(".zst") && !archive.is_file() {
                let broken = summary_file["zstd_ok"] == false;
                assert_eq!(
                    stream_warnings(&read.report).len(),
                    usize::from(broken),
                    "{label}"
                );
            } else {
                assert!(stream_warnings(&read.report).is_empty(), "{label}");
            }
        }
    }
    assert_eq!(seen_sessions, 2);
}
