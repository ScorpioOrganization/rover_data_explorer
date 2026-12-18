use rde_model::*;
use serde_json::json;

fn view(id: &str, kind: ViewKind, field: &str) -> ViewSpec {
    ViewSpec {
        spec_version: ViewSpec::VERSION,
        id: id.into(),
        kind,
        title: id.into(),
        encodings: Encodings {
            y: vec![Encoding {
                field: field.into(),
                aggregate: None,
                bin: None,
                time_format: None,
                use_stamp: false,
            }],
            ..Encodings::default()
        },
        align: None,
        filters: vec![],
        ignore_workspace_conditions: false,
        time: TimeScope::Global,
        style: json!({}),
    }
}

fn workspace() -> Workspace {
    Workspace {
        workspace_version: Workspace::VERSION,
        name: "default".into(),
        session_key: Some("drive-0123456789ab".into()),
        layout: json!({"grid":{}}),
        views: vec![
            view("v1", ViewKind::TimeSeries, "vesc1_current.data"),
            view("v2", ViewKind::Table, "battery.voltage"),
        ],
        conditions: vec![
            Condition {
                id: "c1".into(),
                expr: CondExpr::Compare {
                    field: "routerboard_base_link_5ghz.signal_dbm".into(),
                    op: CondOp::Lt,
                    value: json!(-80),
                },
                min_duration_s: Some(5.0),
                mode: CondMode::Exclude,
                enabled: true,
            },
            Condition {
                id: "c2".into(),
                expr: CondExpr::Compare {
                    field: "mode.state".into(),
                    op: CondOp::In,
                    value: json!(["HALT", 3]),
                },
                min_duration_s: None,
                mode: CondMode::Highlight,
                enabled: false,
            },
        ],
        window: Some(Interval::new(100, 200).unwrap()),
        playhead_ns: Some(150),
        revision: 7,
        template: None,
    }
}

#[test]
fn workspace_round_trips() {
    let w = workspace();
    let text = serde_json::to_string(&w).unwrap();
    assert_eq!(parse_workspace(&text).unwrap(), w);
}

#[test]
fn workspace_template_reads_defaults() {
    let text = r#"{"workspace_version":1,"name":"t","layout":null,"unknown":true}"#;
    let w = parse_workspace(text).unwrap();
    assert_eq!(w.session_key, None);
    assert!(w.views.is_empty());
    assert!(w.conditions.is_empty());
    assert_eq!(w.window, None);
    assert_eq!(w.playhead_ns, None);
    // a file saved before workspaces had a revision reads as revision 0
    assert_eq!(w.revision, 0);
}

#[test]
fn workspace_rejects_unknown_version() {
    let mut value = serde_json::to_value(workspace()).unwrap();
    value["workspace_version"] = json!(2);
    assert_eq!(
        parse_workspace(&value.to_string()),
        Err(ModelError::UnsupportedVersion {
            what: "workspace",
            found: 2
        })
    );
}

#[test]
fn workspace_rejects_view_with_unknown_spec_version() {
    let mut value = serde_json::to_value(workspace()).unwrap();
    value["views"][1]["spec_version"] = json!(3);
    assert_eq!(
        parse_workspace(&value.to_string()),
        Err(ModelError::UnsupportedVersion {
            what: "view",
            found: 3
        })
    );
}

#[test]
fn workspace_rejects_bad_json() {
    assert!(matches!(
        parse_workspace("[]"),
        Err(ModelError::InvalidRequest(_))
    ));
    assert!(matches!(
        parse_workspace(r#"{"workspace_version":1}"#),
        Err(ModelError::InvalidRequest(_))
    ));
}

#[test]
fn interval_new_rejects_empty() {
    assert!(Interval::new(5, 5).is_err());
    assert!(Interval::new(5, 4).is_err());
    let i = Interval::new(4, 5).unwrap();
    assert_eq!(i.len_ns(), 1);
    assert!(i.contains(4));
    assert!(!i.contains(5));
    assert!(!i.contains(3));
}

#[test]
fn version_above_u32_is_reported_as_read() {
    let mut value = serde_json::to_value(workspace()).unwrap();
    value["workspace_version"] = json!(5_000_000_000_u64);
    let e = parse_workspace(&value.to_string()).unwrap_err();
    assert_eq!(e.to_string(), "unsupported workspace version 5000000000");
}
