//! Export of a view's data at full resolution (M2.6).

use std::fs::File;

use parquet::arrow::arrow_reader::ParquetRecordBatchReaderBuilder;
use parquet::basic::Compression;
use rde_model::{
    Align, AlignMethod, CondExpr, CondMode, CondOp, Condition, ExportFormat, FieldRef,
    QueryRequest, ViewKind,
};
use rde_query::test_support::*;
use rde_query::{QueryError, QueryOptions, SessionQuery, export_file_name};
use serde_json::{Value, json};

const CURRENT: &str = "vesc1_current.data";
const TEMP: &str = "vesc1_temperature.data";
const STATE: &str = "autonomy_manager_state.state";
const ODD: &str = "odd.data";

/// Samples every `step_s` from `from_s` (inclusive) to `to_s` (exclusive).
fn times(from_s: f64, to_s: f64, step_s: f64) -> Vec<i64> {
    let n = ((to_s - from_s) / step_s).round() as usize;
    (0..n).map(|i| at(from_s + i as f64 * step_s)).collect()
}

/// vesc1_current: periodic 0.5 s, samples 0..300 s, value 5.0; stamps 5 s before the receive
/// time.
fn current() -> TopicSpec {
    let mut t = periodic("vesc1_current", 0.5);
    t.t_ns = times(0.0, 300.0, 0.5);
    t.stamp_ns = Some(t.t_ns.iter().map(|t| t - 5_000_000_000).collect());
    t.cols = vec![("data", Col::F64(vec![Some(5.0); t.t_ns.len()]))];
    t
}

/// vesc1_temperature: periodic 10 s (hold 25 s), at 0.3, 10.3, ..., 50.3 s with values
/// 30..35, then silent.
fn temperature() -> TopicSpec {
    let mut t = periodic("vesc1_temperature", 10.0);
    t.t_ns = (0..6).map(|i| at(0.3 + 10.0 * f64::from(i))).collect();
    t.cols = vec![(
        "data",
        Col::F64((0..6).map(|i| Some(30.0 + f64::from(i))).collect()),
    )];
    t
}

/// autonomy_manager_state (on change): 10 s EXECUTE, 180 s HALT, 240 s EXECUTE, 540 s FINISH.
fn state() -> TopicSpec {
    let mut t = on_change("autonomy_manager_state");
    t.t_ns = vec![at(10.0), at(180.0), at(240.0), at(540.0)];
    t.cols = vec![(
        "state",
        Col::Enum(
            vec![Some(1), Some(2), Some(1), Some(4)],
            vec![(0, "IDLE"), (1, "EXECUTE"), (2, "HALT"), (4, "FINISH")],
        ),
    )];
    t
}

/// odd (periodic 1 s, at 400..405 s): non finite and null floats, texts that need quoting.
fn odd() -> TopicSpec {
    let mut t = periodic("odd", 1.0);
    t.t_ns = times(400.0, 405.0, 1.0);
    t.cols = vec![
        (
            "data",
            Col::F64(vec![
                Some(1.5),
                Some(f64::NAN),
                Some(f64::INFINITY),
                Some(f64::NEG_INFINITY),
                None,
            ]),
        ),
        (
            "note",
            Col::Text(vec![
                Some("plain"),
                Some("a,b"),
                Some("say \"hi\""),
                Some("two\nlines"),
                None,
            ]),
        ),
    ];
    t
}

fn session() -> TestCache {
    build_session(
        600.0,
        vec![current(), temperature(), state(), odd()],
        vec![],
    )
}

fn query(tc: &TestCache) -> SessionQuery {
    SessionQuery::open(&tc.cache).unwrap()
}

fn request(kind: ViewKind, fields: &[&str], window: (f64, f64)) -> QueryRequest {
    let mut req = ts_request(fields, window, 10);
    req.view.kind = kind;
    req
}

fn export(q: &SessionQuery, req: &QueryRequest, format: ExportFormat) -> Vec<u8> {
    let mut out = Vec::new();
    q.export(req, format, &mut out).expect("export");
    out
}

fn csv(q: &SessionQuery, req: &QueryRequest) -> String {
    String::from_utf8(export(q, req, ExportFormat::Csv)).expect("utf8")
}

fn lines(text: &str) -> Vec<&str> {
    text.strip_suffix('\n')
        .expect("ends with a line end")
        .split('\n')
        .collect()
}

/// The `t_ns` of the data lines of a CSV export whose first column is `t_ns`.
fn t_column(text: &str) -> Vec<i64> {
    lines(text)[1..]
        .iter()
        .map(|l| l.split(',').next().unwrap().parse().unwrap())
        .collect()
}

fn only(field: &str, value: Value) -> Condition {
    Condition {
        id: "c1".to_string(),
        expr: CondExpr::Compare {
            field: field.to_string(),
            op: CondOp::Eq,
            value,
        },
        min_duration_s: None,
        mode: CondMode::Only,
        enabled: true,
    }
}

#[test]
fn csv_export_of_aligned_time_series() {
    let tc = session();
    let q = query(&tc);
    let req = request(ViewKind::TimeSeries, &[CURRENT, TEMP], (0.0, 20.0));
    let text = csv(&q, &req);
    let lines = lines(&text);
    assert_eq!(
        lines[0],
        "t_ns,time_utc,vesc1_current.data,vesc1_temperature.data"
    );
    // Full resolution: every base sample, no buckets even with pixel_width 10.
    assert_eq!(lines.len(), 1 + 40);
    assert!(!text.contains('\r'));
    assert_eq!(
        lines[1],
        format!("{},2023-11-14T22:13:20.000000000Z,5,", at(0.0))
    );
    // 0.5 s: the temperature sample of 0.3 s, previous within the 25 s hold.
    assert_eq!(
        lines[2],
        format!("{},2023-11-14T22:13:20.500000000Z,5,30", at(0.5))
    );
}

#[test]
fn export_keeps_nulls_from_tolerance_as_empty_fields() {
    let tc = session();
    let q = query(&tc);
    let req = request(ViewKind::TimeSeries, &[CURRENT, TEMP], (85.0, 95.0));
    let text = csv(&q, &req);
    // Last temperature at 50.3 s: 39.7 s before 90 s, beyond the 25 s hold.
    let row = format!("{},2023-11-14T22:14:50.000000000Z,5,", at(90.0));
    assert!(lines(&text).contains(&row.as_str()), "{text}");
}

#[test]
fn export_applies_only_conditions() {
    let tc = session();
    let q = query(&tc);
    let mut req = request(ViewKind::TimeSeries, &[CURRENT], (0.0, 300.0));
    req.conditions = vec![only(STATE, json!("HALT"))];
    let t = t_column(&csv(&q, &req));
    assert_eq!(t.len(), 120);
    assert!(t.iter().all(|t| (at(180.0)..at(240.0)).contains(t)));
}

#[test]
fn export_on_stamps_matches_the_keep_set_on_receive_time() {
    let tc = session();
    let q = query(&tc);
    let mut req = request(ViewKind::TimeSeries, &[CURRENT], (0.0, 300.0));
    let mut x = enc(FieldRef::TIME);
    x.use_stamp = true;
    req.view.encodings.x = Some(x);
    req.conditions = vec![only(STATE, json!("HALT"))];
    let text = csv(&q, &req);
    // The receive time is not exported.
    assert_eq!(lines(&text)[0], "t_ns,time_utc,vesc1_current.data");
    // Received in [180, 240) s, stamped 5 s earlier.
    let t = t_column(&text);
    assert_eq!(t.len(), 120);
    assert_eq!(t[0], at(175.0));
    assert!(t.iter().all(|t| (at(175.0)..at(235.0)).contains(t)));
}

#[test]
fn export_on_stamps_leaves_out_rows_with_a_null_stamp() {
    let tc = session();
    // Received at 100 and 100.5 s, stamped 95 and 95.5 s.
    null_stamps(&tc.cache, "vesc1_current", &[200, 201]);
    let q = query(&tc);
    let mut req = request(ViewKind::TimeSeries, &[CURRENT], (90.0, 100.0));
    req.view.encodings.y[0].use_stamp = true;
    let t = t_column(&csv(&q, &req));
    assert_eq!(t.len(), 20 - 2);
    assert!(!t.contains(&at(95.0)) && !t.contains(&at(95.5)));
    assert_eq!(t[0], at(90.0));
}

/// A periodic 1 s topic over 0..300 s, stamped at its receive time.
fn stamped_at_receive(entry: &'static str) -> TopicSpec {
    let mut t = periodic(entry, 1.0);
    t.t_ns = times(0.0, 300.0, 1.0);
    t.stamp_ns = Some(t.t_ns.clone());
    t.cols = vec![("data", Col::F64(vec![Some(1.0); t.t_ns.len()]))];
    t
}

#[test]
fn export_on_stamps_keeps_base_rows_near_the_window_edges() {
    // Y of two topics stamped at their receive time, the color topic vesc1_current (stamped 5 s
    // before its receive time) as the base: the keep set must cover the base rows received up to
    // 5 s after the window end.
    let tc = build_session(
        600.0,
        vec![
            current(),
            temperature(),
            state(),
            stamped_at_receive("a"),
            stamped_at_receive("b"),
        ],
        vec![],
    );
    let q = query(&tc);
    let mut req = request(ViewKind::TimeSeries, &["a.data", "b.data"], (100.0, 200.0));
    let mut x = enc(FieldRef::TIME);
    x.use_stamp = true;
    req.view.encodings.x = Some(x);
    req.view.encodings.color = Some(enc(CURRENT));
    let mut c = only(STATE, json!("FINISH"));
    c.mode = CondMode::Exclude;
    req.conditions = vec![c];
    let t = t_column(&csv(&q, &req));
    // Base rows stamped 100..199.5 s, received 105..204.5 s.
    assert_eq!(t.len(), 200);
    assert_eq!(t[0], at(100.0));
    assert_eq!(t[199], at(199.5));
}

#[test]
fn export_on_stamps_with_a_condition_takes_a_second_topic_without_stamps() {
    let tc = session();
    let q = query(&tc);
    let mut req = request(ViewKind::TimeSeries, &[CURRENT, TEMP], (0.0, 300.0));
    let mut x = enc(FieldRef::TIME);
    x.use_stamp = true;
    req.view.encodings.x = Some(x);
    req.conditions = vec![only(STATE, json!("HALT"))];
    // Only the base topic runs on stamps in the aligned frame of the export.
    assert_eq!(t_column(&csv(&q, &req)).len(), 120);
}

#[test]
fn time_series_export_ignores_a_spec_base() {
    let tc = session();
    let q = query(&tc);
    let mut req = request(ViewKind::TimeSeries, &[CURRENT, TEMP], (0.0, 20.0));
    req.view.align = Some(Align {
        base: "vesc1_temperature".to_string(),
        method: AlignMethod::Previous,
        tolerance_s: None,
    });
    let text = csv(&q, &req);
    let lines = lines(&text);
    assert_eq!(
        lines[0],
        "t_ns,time_utc,vesc1_current.data,vesc1_temperature.data"
    );
    // The default base vesc1_current (0.5 s), not the 10 s temperature.
    assert_eq!(lines.len(), 1 + 40);
}

#[test]
fn enum_columns_get_label_columns() {
    let tc = session();
    let q = query(&tc);
    let req = request(ViewKind::TimeSeries, &[CURRENT, STATE], (175.0, 185.0));
    let text = csv(&q, &req);
    let lines = lines(&text);
    assert_eq!(
        lines[0],
        "t_ns,time_utc,vesc1_current.data,autonomy_manager_state.state,autonomy_manager_state.state.label"
    );
    let row = format!("{},2023-11-14T22:16:21.000000000Z,5,2,HALT", at(181.0));
    assert!(lines.contains(&row.as_str()), "{text}");
    let row = format!("{},2023-11-14T22:16:15.000000000Z,5,1,EXECUTE", at(175.0));
    assert!(lines.contains(&row.as_str()), "{text}");
}

#[test]
fn split_and_tooltip_columns_follow_the_y_columns() {
    let tc = session();
    let q = query(&tc);
    let mut req = request(ViewKind::TimeSeries, &[CURRENT], (179.0, 181.0));
    req.view.encodings.tooltip = vec![enc(TEMP)];
    req.view.encodings.split = Some(enc(STATE));
    let text = csv(&q, &req);
    let lines = lines(&text);
    assert_eq!(
        lines[0],
        "t_ns,time_utc,vesc1_current.data,vesc1_temperature.data,split,split.label"
    );
    assert_eq!(lines.len(), 1 + 4);
    assert_eq!(
        lines[4],
        format!("{},2023-11-14T22:16:20.500000000Z,5,,2,HALT", at(180.5))
    );
}

#[test]
fn non_finite_floats_and_texts_in_csv() {
    let tc = session();
    let q = query(&tc);
    let req = request(ViewKind::Table, &[ODD, "odd.note"], (0.0, 600.0));
    let text = csv(&q, &req);
    // RFC 4180: a field with a comma, quote or line end is quoted, quotes doubled; null and an
    // empty field alike are empty.
    let rows: Vec<String> = [
        "1.5,plain",
        "nan,\"a,b\"",
        "inf,\"say \"\"hi\"\"\"",
        "-inf,\"two\nlines\"",
        ",",
    ]
    .iter()
    .enumerate()
    .map(|(i, v)| format!("{},,{i},{v}\n", at(400.0 + i as f64)))
    .collect();
    assert_eq!(
        text,
        format!("t_ns,stamp_ns,row,data,note\n{}", rows.concat())
    );
}

#[test]
fn list_columns_are_json_text_in_csv_and_arrays_in_json() {
    let mut t = periodic("scan", 1.0);
    t.t_ns = vec![at(1.0), at(2.0)];
    t.cols = vec![(
        "ranges",
        Col::F64List(vec![vec![1.5, 2.0, f64::INFINITY], vec![]]),
    )];
    let tc = build_session(10.0, vec![t], vec![]);
    let q = query(&tc);
    let req = request(ViewKind::Table, &["scan.ranges"], (0.0, 10.0));
    let text = csv(&q, &req);
    assert_eq!(
        lines(&text)[1..],
        [
            format!("{},,0,\"[1.5,2.0,\"\"inf\"\"]\"", at(1.0)),
            format!("{},,1,[]", at(2.0)),
        ]
    );
    let parsed: Value = serde_json::from_slice(&export(&q, &req, ExportFormat::Json)).unwrap();
    assert_eq!(parsed[0]["ranges"], json!([1.5, 2.0, "inf"]));
    assert_eq!(parsed[1]["ranges"], json!([]));
}

#[test]
fn json_export_is_array_of_objects() {
    let tc = session();
    let q = query(&tc);
    let req = request(ViewKind::TimeSeries, &[CURRENT, TEMP], (0.0, 20.0));
    let parsed: Value = serde_json::from_slice(&export(&q, &req, ExportFormat::Json)).unwrap();
    let rows = parsed.as_array().expect("array");
    assert_eq!(rows.len(), 40);
    assert_eq!(rows[0]["vesc1_current.data"], json!(5.0));
    assert_eq!(rows[0]["vesc1_temperature.data"], Value::Null);
    assert_eq!(rows[1]["vesc1_temperature.data"], json!(30.0));
    assert_eq!(rows[0]["t_ns"], json!(at(0.0)));
    assert_eq!(rows[0]["time_utc"], json!("2023-11-14T22:13:20.000000000Z"));
    let keys: Vec<&String> = rows[0].as_object().unwrap().keys().collect();
    assert_eq!(keys, ["t_ns", "time_utc", CURRENT, TEMP]);
}

#[test]
fn json_export_writes_non_finite_floats_as_strings() {
    let tc = session();
    let q = query(&tc);
    let req = request(ViewKind::Table, &[ODD], (0.0, 600.0));
    let parsed: Value = serde_json::from_slice(&export(&q, &req, ExportFormat::Json)).unwrap();
    let data: Vec<Value> = parsed
        .as_array()
        .unwrap()
        .iter()
        .map(|r| r["data"].clone())
        .collect();
    assert_eq!(
        data,
        vec![
            json!(1.5),
            json!("nan"),
            json!("inf"),
            json!("-inf"),
            Value::Null
        ]
    );
}

#[test]
fn json_export_of_no_rows_is_an_empty_array() {
    let tc = session();
    let q = query(&tc);
    let req = request(ViewKind::TimeSeries, &[TEMP], (100.0, 200.0));
    let parsed: Value = serde_json::from_slice(&export(&q, &req, ExportFormat::Json)).unwrap();
    assert_eq!(parsed, json!([]));
    assert_eq!(csv(&q, &req), "t_ns,time_utc,vesc1_temperature.data\n");
}

#[test]
fn parquet_export_reads_back() {
    let tc = session();
    let q = query(&tc);
    let req = request(ViewKind::TimeSeries, &[CURRENT, STATE], (0.0, 300.0));
    let text = csv(&q, &req);
    let header: Vec<&str> = lines(&text)[0].split(',').collect();
    let path = tc.dir.path().join("export.parquet");
    std::fs::write(&path, export(&q, &req, ExportFormat::Parquet)).unwrap();
    let builder = ParquetRecordBatchReaderBuilder::try_new(File::open(&path).unwrap()).unwrap();
    let meta = builder.metadata().clone();
    let names: Vec<String> = builder
        .schema()
        .fields()
        .iter()
        .map(|f| f.name().clone())
        .collect();
    assert_eq!(names, header);
    let rows: usize = builder
        .build()
        .unwrap()
        .map(|b| b.unwrap().num_rows())
        .sum();
    assert_eq!(rows, lines(&text).len() - 1);
    assert!(matches!(
        meta.row_group(0).column(0).compression(),
        Compression::ZSTD(_)
    ));
}

#[test]
fn table_export_ignores_the_row_cap() {
    let tc = session();
    let opts = QueryOptions {
        max_table_rows: 3,
        ..QueryOptions::default()
    };
    let q = SessionQuery::open_with(&tc.cache, opts).unwrap();
    let req = request(ViewKind::Table, &[CURRENT], (0.0, 5.0));
    assert_eq!(q.run(&req).unwrap().num_rows(), 3);
    let text = csv(&q, &req);
    assert_eq!(lines(&text)[0], "t_ns,stamp_ns,row,data");
    assert_eq!(lines(&text).len(), 1 + 10);
}

#[test]
fn table_export_labels_enum_columns() {
    let tc = session();
    let q = query(&tc);
    let req = request(ViewKind::Table, &[], (0.0, 600.0));
    let mut req = req;
    req.view.encodings.color = Some(enc(STATE));
    let text = csv(&q, &req);
    let lines = lines(&text);
    assert_eq!(lines[0], "t_ns,stamp_ns,row,state,state.label");
    assert_eq!(lines[2], format!("{},,1,2,HALT", at(180.0)));
}

#[test]
fn events_export_ignores_the_marker_cap() {
    let tc = session();
    let opts = QueryOptions {
        max_table_rows: 3,
        ..QueryOptions::default()
    };
    let q = SessionQuery::open_with(&tc.cache, opts).unwrap();
    // Five changes of the temperature: a change lane of 5 markers, capped to 3 in the view.
    let req = request(ViewKind::Events, &[TEMP], (0.0, 600.0));
    assert_eq!(q.run(&req).unwrap().num_rows(), 3);
    let text = csv(&q, &req);
    let lines = lines(&text);
    assert_eq!(lines[0], "lane,t0_ns,t1_ns,label,value");
    assert_eq!(lines.len(), 1 + 5);
    assert_eq!(
        lines[1],
        format!("vesc1_temperature.data,{0},{0},31,", at(10.3))
    );
}

#[test]
fn events_export_applies_conditions() {
    let tc = session();
    let q = query(&tc);
    let mut req = request(ViewKind::Events, &[STATE], (0.0, 600.0));
    req.conditions = vec![only(STATE, json!("HALT"))];
    let text = csv(&q, &req);
    assert_eq!(
        lines(&text)[1..],
        [format!("{STATE},{},{},HALT,2", at(180.0), at(240.0))]
    );
}

#[test]
fn export_of_a_later_kind_is_unsupported() {
    let tc = session();
    let q = query(&tc);
    let req = request(ViewKind::Scene3d, &[CURRENT], (0.0, 20.0));
    let err = q
        .export(&req, ExportFormat::Csv, &mut Vec::new())
        .unwrap_err();
    assert!(matches!(err, QueryError::Unsupported(_)), "{err:?}");
}

#[test]
fn export_checks_the_window() {
    let tc = session();
    let q = query(&tc);
    let req = request(ViewKind::TimeSeries, &[CURRENT], (20.0, 10.0));
    let err = q
        .export(&req, ExportFormat::Csv, &mut Vec::new())
        .unwrap_err();
    assert_eq!(err.code(), "invalid_request", "{err:?}");
}

#[test]
fn file_name_is_sanitized() {
    let mut spec = ts_request(&[CURRENT], (0.0, 1.0), 10).view;
    spec.title = "Drive / power".to_string();
    assert_eq!(
        export_file_name(
            "00000000000000000003_2026-08-08_12:58:01",
            &spec,
            ExportFormat::Csv
        ),
        "00000000000000000003_2026-08-08_12-58-01_Drive___power.csv"
    );
    spec.title = String::new();
    assert_eq!(
        export_file_name("s:1", &spec, ExportFormat::Parquet),
        "s-1_timeseries.parquet"
    );
    spec.title = "x".repeat(300);
    let name = export_file_name("s:1", &spec, ExportFormat::Parquet);
    assert_eq!(name.len(), 200);
    assert!(
        name.starts_with("s-1_xxx") && name.ends_with("x.parquet"),
        "{name}"
    );
    spec.kind = ViewKind::Table;
    spec.title = "ünits: a+b".to_string();
    assert_eq!(
        export_file_name("s", &spec, ExportFormat::Json),
        "s__nits__a_b.json"
    );
}

#[test]
fn multi_topic_stamped_export_with_a_condition() {
    // Y of two topics with stamps: vesc1_current (the base, stamped 5 s before its receive time)
    // and "a" (stamped at its receive time), both on stamps; HALT is received in [180, 240) s.
    let mut a = stamped_at_receive("a");
    a.cols = vec![(
        "data",
        Col::F64((0..300).map(|i| Some(f64::from(i))).collect()),
    )];
    let tc = build_session(600.0, vec![current(), state(), a], vec![]);
    let q = query(&tc);
    let mut req = request(ViewKind::TimeSeries, &[CURRENT, "a.data"], (0.0, 300.0));
    for y in &mut req.view.encodings.y {
        y.use_stamp = true;
    }
    req.conditions = vec![only(STATE, json!("HALT"))];
    let text = csv(&q, &req);
    let t = t_column(&text);
    // The condition decides on the receive time of the base rows, the rows show their stamps.
    assert_eq!(t.len(), 120);
    assert_eq!((t[0], t[119]), (at(175.0), at(234.5)));
    // The other topic is matched on its stamps: its value of 175 s, not of 180 s.
    assert!(lines(&text)[1].ends_with(",5,175"), "{}", lines(&text)[1]);
}

#[test]
fn a_list_field_beside_a_denser_topic_says_what_to_do() {
    let mut devices = periodic("devices", 1.0);
    devices.t_ns = vec![at(0.0), at(1.0)];
    devices.children = vec![ChildSpec {
        field: "data",
        parent_row: vec![0, 0, 1],
        cols: vec![("restarts", Col::I64(vec![Some(7), Some(0), Some(8)]))],
    }];
    let tc = build_session(600.0, vec![current(), devices], vec![]);
    let q = query(&tc);
    let restarts = "devices.data[].restarts";
    let both = request(ViewKind::TimeSeries, &[CURRENT, restarts], (0.0, 10.0));
    // The view draws both series, the file cannot hold them in one row per time.
    q.run(&both).expect("the view");
    let e = q
        .export(&both, ExportFormat::Csv, &mut Vec::new())
        .unwrap_err();
    let text = "devices.data[].restarts has several values per message: export it in a time \
                series without fields of vesc1_current";
    assert!(
        matches!(&e, QueryError::InvalidRequest(t) if t == text),
        "{e:?}"
    );
    // Alone it is exported, one row per element.
    let alone = csv(&q, &request(ViewKind::TimeSeries, &[restarts], (0.0, 10.0)));
    assert_eq!(lines(&alone).len(), 4);
}
