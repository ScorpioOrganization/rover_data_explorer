use rde_model::*;
use rde_schema::ResolvedBy;
use serde_json::json;

fn js<T: serde::Serialize>(v: &T) -> serde_json::Value {
    serde_json::to_value(v).unwrap()
}

fn enc(field: &str) -> Encoding {
    Encoding {
        field: field.into(),
        aggregate: None,
        bin: None,
        time_format: None,
        use_stamp: false,
    }
}

fn spec(encodings: Encodings, filters: Vec<Condition>) -> ViewSpec {
    ViewSpec {
        spec_version: ViewSpec::VERSION,
        id: "v1".into(),
        kind: ViewKind::TimeSeries,
        title: "t".into(),
        encodings,
        align: None,
        filters,
        ignore_workspace_conditions: false,
        time: TimeScope::Global,
        style: json!({}),
    }
}

fn compare(id: &str, field: &str) -> Condition {
    Condition {
        id: id.into(),
        expr: CondExpr::Compare {
            field: field.into(),
            op: CondOp::Gt,
            value: json!(1),
        },
        min_duration_s: None,
        mode: CondMode::Only,
        enabled: true,
    }
}

fn topic(entry: &str, count: u64) -> TopicInfo {
    TopicInfo {
        entry: entry.into(),
        full_type: None,
        short_type: None,
        resolved_by: ResolvedBy::Unresolved,
        format: "v3".into(),
        count,
        rate_hz: None,
        first_ns: None,
        last_ns: None,
        has_stamp: false,
        timing: TopicTiming {
            class: TimingClass::OnChange,
            hold_s: 0.0,
            decided_by: "data".into(),
        },
        fields: vec![],
        children: vec![],
        notes: vec![],
    }
}

fn schema(topics: Vec<TopicInfo>) -> SessionSchema {
    SessionSchema {
        session_key: "s".into(),
        start_ns: 0,
        end_ns: 1,
        topics,
    }
}

#[test]
fn condition_serializes_to_documented_json() {
    let c = Condition {
        id: "c1".into(),
        expr: CondExpr::Compare {
            field: "routerboard_base_link_5ghz.signal_dbm".into(),
            op: CondOp::Lt,
            value: json!(-80),
        },
        min_duration_s: Some(5.0),
        mode: CondMode::Exclude,
        enabled: true,
    };
    assert_eq!(
        js(&c),
        json!({"id":"c1","expr":{"type":"compare",
            "field":"routerboard_base_link_5ghz.signal_dbm","op":"<","value":-80},
            "min_duration_s":5.0,"mode":"exclude","enabled":true})
    );
}

#[test]
fn cond_op_symbols_and_in_area() {
    let ops = [
        (CondOp::Eq, "=="),
        (CondOp::Ne, "!="),
        (CondOp::Lt, "<"),
        (CondOp::Le, "<="),
        (CondOp::Gt, ">"),
        (CondOp::Ge, ">="),
        (CondOp::In, "in"),
        (CondOp::Changed, "changed"),
    ];
    for (op, text) in ops {
        assert_eq!(js(&op), json!(text));
        let back: CondOp = serde_json::from_value(json!(text)).unwrap();
        assert_eq!(back, op);
    }
    let area = CondExpr::InArea {
        x: "p.x".into(),
        y: "p.y".into(),
        x0: 0.0,
        x1: 1.0,
        y0: 2.0,
        y1: 3.0,
    };
    assert_eq!(
        js(&area),
        json!({"type":"in_area","x":"p.x","y":"p.y","x0":0.0,"x1":1.0,"y0":2.0,"y1":3.0})
    );
    assert_eq!(js(&CondMode::Highlight), json!("highlight"));
    assert_eq!(js(&CondMode::Only), json!("only"));
}

#[test]
fn time_scope_is_tagged() {
    assert_eq!(js(&TimeScope::Global), json!({"scope":"global"}));
    let pinned = TimeScope::Pinned(Interval { t0_ns: 1, t1_ns: 2 });
    assert_eq!(js(&pinned), json!({"scope":"pinned","t0_ns":1,"t1_ns":2}));
    let back: TimeScope =
        serde_json::from_value(json!({"scope":"pinned","t0_ns":1,"t1_ns":2})).unwrap();
    assert_eq!(back, pinned);
}

#[test]
fn bin_is_externally_tagged() {
    assert_eq!(
        js(&Bin::TimeNs(10_000_000_000)),
        json!({"time_ns":10_000_000_000_i64})
    );
    assert_eq!(js(&Bin::Width(0.5)), json!({"width":0.5}));
}

#[test]
fn view_kind_names() {
    let kinds = [
        (ViewKind::TimeSeries, "timeseries"),
        (ViewKind::Table, "table"),
        (ViewKind::Events, "events"),
        (ViewKind::Summary, "summary"),
        (ViewKind::Map2d, "map2d"),
        (ViewKind::Scatter, "scatter"),
        (ViewKind::Bar, "bar"),
        (ViewKind::Histogram, "histogram"),
        (ViewKind::Scene3d, "scene3d"),
    ];
    for (kind, text) in kinds {
        assert_eq!(js(&kind), json!(text));
    }
}

#[test]
fn unit_enum_names() {
    assert_eq!(js(&Aggregate::Mean), json!("mean"));
    assert_eq!(js(&Aggregate::Median), json!("median"));
    assert_eq!(js(&AlignMethod::Previous), json!("previous"));
    assert_eq!(js(&AlignMethod::Linear), json!("linear"));
    assert_eq!(js(&TimeFormat::Clock), json!("clock"));
    assert_eq!(js(&TimeFormat::SinceStart), json!("since_start"));
    assert_eq!(
        js(&TimeFormat::SecondsSinceStart),
        json!("seconds_since_start")
    );
    assert_eq!(js(&ExportFormat::Csv), json!("csv"));
    assert_eq!(js(&ExportFormat::Parquet), json!("parquet"));
}

#[test]
fn view_spec_round_trips() {
    let full = Encoding {
        field: "vesc1_current.data".into(),
        aggregate: Some(Aggregate::Max),
        bin: Some(Bin::TimeNs(1_000_000_000)),
        time_format: Some(TimeFormat::SinceStart),
        use_stamp: true,
    };
    let encodings = Encodings {
        x: Some(enc(FieldRef::TIME)),
        y: vec![full, enc("vesc2_current.data")],
        color: Some(enc("robot_pose.pose.position.z")),
        size: Some(Encoding {
            bin: Some(Bin::Width(0.5)),
            ..enc("vesc1_temperature.data")
        }),
        split: Some(enc("mode.state")),
        tooltip: vec![enc("battery.voltage")],
    };
    let mut s = spec(encodings, vec![compare("f1", "battery.voltage")]);
    s.align = Some(Align {
        base: "vesc1_current".into(),
        method: AlignMethod::Linear,
        tolerance_s: None,
    });
    s.ignore_workspace_conditions = true;
    s.time = TimeScope::Pinned(Interval::new(10, 20).unwrap());
    s.style = json!({"axes":{"a":1}});
    let text = serde_json::to_string(&s).unwrap();
    let back: ViewSpec = serde_json::from_str(&text).unwrap();
    assert_eq!(back, s);
    assert_eq!(parse_view_spec(&text).unwrap(), s);
}

#[test]
fn missing_optional_fields_read_as_defaults() {
    let text = r#"{"spec_version":1,"id":"v","kind":"table","title":"","encodings":{},
        "time":{"scope":"global"}}"#;
    let s = parse_view_spec(text).unwrap();
    assert_eq!(s.align, None);
    assert!(s.filters.is_empty());
    assert!(s.encodings.y.is_empty());
    assert!(s.encodings.tooltip.is_empty());
    assert_eq!(s.encodings.x, None);
    assert!(!s.ignore_workspace_conditions);
    assert_eq!(s.style, json!({}));
    // Options serialize as null; a missing style as an empty object.
    let back = js(&s);
    assert_eq!(back["align"], serde_json::Value::Null);
    assert_eq!(back["encodings"]["color"], serde_json::Value::Null);
    assert_eq!(back["style"], json!({}));
}

#[test]
fn null_style_reads_as_empty_object() {
    let text = r#"{"spec_version":1,"id":"v","kind":"table","title":"","encodings":{},
        "time":{"scope":"global"},"style":null}"#;
    let s = parse_view_spec(text).unwrap();
    assert_eq!(s.style, json!({}));
    assert_eq!(js(&s)["style"], json!({}));
}

#[test]
fn record_tree_is_eq() {
    fn assert_eq_impl<T: Eq>() {}
    assert_eq_impl::<RecordTree>();
}

#[test]
fn encoding_reads_defaults_and_ignores_unknown_fields() {
    let e: Encoding = serde_json::from_value(json!({"field":"a.x","future":"x"})).unwrap();
    assert_eq!(e, enc("a.x"));
}

#[test]
fn parse_view_spec_rejects_unknown_version_and_bad_json() {
    let text = r#"{"spec_version":2,"anything":"else"}"#;
    assert_eq!(
        parse_view_spec(text),
        Err(ModelError::UnsupportedVersion {
            what: "view",
            found: 2
        })
    );
    assert!(matches!(
        parse_view_spec("{"),
        Err(ModelError::InvalidRequest(_))
    ));
    assert!(matches!(
        parse_view_spec(r#"{"spec_version":1}"#),
        Err(ModelError::InvalidRequest(_))
    ));
}

#[test]
fn field_refs_follow_shelf_order() {
    let encodings = Encodings {
        x: Some(enc(FieldRef::TIME)),
        y: vec![enc("a.x"), enc("b.y")],
        color: Some(enc("c.z")),
        ..Encodings::default()
    };
    let s = spec(encodings, vec![compare("f", "d.w")]);
    assert_eq!(s.field_refs(), vec!["@time", "a.x", "b.y", "c.z", "d.w"]);
    assert_eq!(s.entries(), vec!["a", "b", "c", "d"]);
    assert_eq!(s.encoding_entries(), vec!["a", "b", "c"]);
}

#[test]
fn field_refs_cover_every_shelf_and_in_area() {
    let encodings = Encodings {
        x: Some(enc("a.x")),
        y: vec![enc("b.y")],
        color: Some(enc("c.z")),
        size: Some(enc("d.s")),
        split: Some(enc("e.s")),
        tooltip: vec![enc("f.t"), enc("a.q")],
    };
    let area = Condition {
        expr: CondExpr::InArea {
            x: "g.x".into(),
            y: "h.y".into(),
            x0: 0.0,
            x1: 1.0,
            y0: 0.0,
            y1: 1.0,
        },
        ..compare("area", "unused.x")
    };
    let s = spec(encodings, vec![area]);
    assert_eq!(
        s.field_refs(),
        vec![
            "a.x", "b.y", "c.z", "d.s", "e.s", "f.t", "a.q", "g.x", "h.y"
        ]
    );
    assert_eq!(s.entries(), vec!["a", "b", "c", "d", "e", "f", "g", "h"]);
    assert_eq!(s.encoding_entries(), vec!["a", "b", "c", "d", "e", "f"]);
}

#[test]
fn default_base_entry_prefers_color() {
    let encodings = Encodings {
        y: vec![enc("vesc1_current.data")],
        color: Some(enc("robot_pose.pose.position.x")),
        ..Encodings::default()
    };
    let sch = schema(vec![topic("vesc1_current", 1200), topic("robot_pose", 10)]);
    assert_eq!(
        spec(encodings, vec![]).default_base_entry(&sch),
        Some("robot_pose".to_string())
    );
}

#[test]
fn default_base_entry_takes_densest_y() {
    let encodings = Encodings {
        y: vec![enc("vesc1_temperature.data"), enc("vesc1_current.data")],
        ..Encodings::default()
    };
    let sch = schema(vec![
        topic("vesc1_temperature", 60),
        topic("vesc1_current", 1200),
    ]);
    let s = spec(encodings, vec![]);
    assert_eq!(
        s.default_base_entry(&sch),
        Some("vesc1_current".to_string())
    );
    let equal = schema(vec![
        topic("vesc1_temperature", 60),
        topic("vesc1_current", 60),
    ]);
    assert_eq!(
        s.default_base_entry(&equal),
        Some("vesc1_temperature".to_string())
    );
    // Entries missing from the schema count 0.
    let missing = schema(vec![topic("vesc1_current", 5)]);
    assert_eq!(
        s.default_base_entry(&missing),
        Some("vesc1_current".to_string())
    );
    assert_eq!(
        s.default_base_entry(&schema(vec![])),
        Some("vesc1_temperature".to_string())
    );
}

#[test]
fn default_base_entry_falls_back_to_other_shelves() {
    let encodings = Encodings {
        x: Some(enc(FieldRef::TIME)),
        size: Some(enc("s.v")),
        tooltip: vec![enc("t.v")],
        ..Encodings::default()
    };
    assert_eq!(
        spec(encodings, vec![]).default_base_entry(&schema(vec![])),
        Some("s".to_string())
    );
}

#[test]
fn default_base_entry_ignores_time() {
    let encodings = Encodings {
        x: Some(enc(FieldRef::TIME)),
        ..Encodings::default()
    };
    assert_eq!(
        spec(encodings, vec![]).default_base_entry(&schema(vec![])),
        None
    );
}

#[test]
fn query_request_validation() {
    let ok = QueryRequest {
        view: spec(Encodings::default(), vec![]),
        window: Interval {
            t0_ns: 0,
            t1_ns: 10,
        },
        pixel_width: 800,
        conditions: vec![],
    };
    assert_eq!(ok.validate(), Ok(()));
    let edge = QueryRequest {
        pixel_width: 10_000,
        ..ok.clone()
    };
    assert_eq!(edge.validate(), Ok(()));
    let empty_window = QueryRequest {
        window: Interval { t0_ns: 5, t1_ns: 5 },
        ..ok.clone()
    };
    assert!(matches!(
        empty_window.validate(),
        Err(ModelError::InvalidRequest(_))
    ));
    for width in [0, 10_001] {
        let bad = QueryRequest {
            pixel_width: width,
            ..ok.clone()
        };
        assert!(matches!(bad.validate(), Err(ModelError::InvalidRequest(_))));
    }
    let mut future = ok.clone();
    future.view.spec_version = 2;
    assert_eq!(
        future.validate(),
        Err(ModelError::UnsupportedVersion {
            what: "view",
            found: 2
        })
    );
}

#[test]
fn query_types_json() {
    assert_eq!(KEEP_ID, "@keep");
    assert_eq!(HIGHLIGHT_ID, "@highlight");
    let r = ConditionResult {
        id: KEEP_ID.into(),
        intervals: vec![Interval { t0_ns: 1, t1_ns: 2 }],
        error: None,
    };
    assert_eq!(
        js(&r),
        json!({"id":"@keep","intervals":[{"t0_ns":1,"t1_ns":2}]})
    );
    let req = ConditionsRequest {
        conditions: vec![],
        window: Interval { t0_ns: 1, t1_ns: 2 },
    };
    assert_eq!(
        js(&req),
        json!({"conditions":[],"window":{"t0_ns":1,"t1_ns":2}})
    );
    let rec = RecordTree {
        entry: "e".into(),
        row: 3,
        t_ns: 4,
        stamp_ns: None,
        format: "v3".into(),
        value: json!({"a":1}),
    };
    assert_eq!(
        js(&rec),
        json!({"entry":"e","row":3,"t_ns":4,"stamp_ns":null,"format":"v3","value":{"a":1}})
    );
    let export = ExportRequest {
        request: QueryRequest {
            view: spec(Encodings::default(), vec![]),
            window: Interval { t0_ns: 0, t1_ns: 1 },
            pixel_width: 1,
            conditions: vec![],
        },
        format: ExportFormat::Json,
    };
    let back: ExportRequest = serde_json::from_value(js(&export)).unwrap();
    assert_eq!(back, export);
    assert_eq!(js(&export)["format"], json!("json"));
}
