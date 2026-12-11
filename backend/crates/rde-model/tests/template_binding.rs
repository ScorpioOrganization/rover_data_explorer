//! Binding of template workspaces to a session schema (M3.7, rules in docs/templates.md).

use rde_model::*;
use rde_schema::Role;
use serde_json::{Value, json};

// ---- schema builders (JSON, so later optional schema fields keep these helpers valid) ----

fn field_json(entry: &str, path: &str, role: Option<&str>) -> Value {
    json!({
        "field": format!("{entry}.{path}"),
        "column": path,
        "ty": "float",
        "unit": null,
        "label": null,
        "enum_labels": null,
        "role": role,
        "derived": false,
        "min": null,
        "max": null,
        "null_count": 0
    })
}

fn topic_json(
    entry: &str,
    full_type: Option<&str>,
    short_type: Option<&str>,
    fields: Vec<Value>,
    children: Vec<Value>,
) -> Value {
    json!({
        "entry": entry,
        "full_type": full_type,
        "short_type": short_type,
        "resolved_by": if full_type.is_some() { "manifest" } else { "unresolved" },
        "format": "rdm-yaml-v3",
        "count": 10,
        "rate_hz": 1.0,
        "first_ns": 0,
        "last_ns": 9,
        "has_stamp": false,
        "timing": {
            "class": {"type": "periodic", "median_interval_s": 1.0},
            "hold_s": 3.0,
            "decided_by": "data"
        },
        "fields": fields,
        "children": children,
        "notes": []
    })
}

fn schema(topics: Vec<Value>) -> SessionSchema {
    serde_json::from_value(json!({
        "session_key": "drive-0123456789ab",
        "start_ns": 0,
        "end_ns": 10,
        "topics": topics
    }))
    .unwrap()
}

/// `(entry, full_type, field paths)`; the short type is the part of the full type after `/`.
fn schema_of(spec: &[(&str, Option<&str>, &[&str])]) -> SessionSchema {
    schema(
        spec.iter()
            .map(|(entry, full_type, fields)| {
                let short = full_type.map(|t| t.rsplit('/').next().unwrap());
                topic_json(
                    entry,
                    *full_type,
                    short,
                    fields.iter().map(|p| field_json(entry, p, None)).collect(),
                    vec![],
                )
            })
            .collect(),
    )
}

const POSE_STAMPED: &str = "geometry_msgs/PoseStamped";
const LINK: &str = "scorpio_interfaces/RouterboardLink";
const POSE_FIELDS: &[&str] = &["pose.position.x", "pose.position.y"];

// ---- template builders ----

fn ph(name: &str, many: bool, rules: Vec<MatchRule>) -> Placeholder {
    Placeholder {
        name: name.into(),
        label_key: format!("templates.placeholder.{name}"),
        many,
        rules,
    }
}

fn pose_ph() -> Placeholder {
    ph(
        "pose",
        false,
        vec![
            MatchRule::Entry("robot_pose".into()),
            MatchRule::Type(POSE_STAMPED.into()),
            MatchRule::Role(Role::PositionX),
        ],
    )
}

fn view(id: &str, kind: &str, title: &str, encodings: Value) -> Value {
    json!({
        "spec_version": 1,
        "id": id,
        "kind": kind,
        "title": title,
        "encodings": encodings,
        "align": null,
        "filters": [],
        "ignore_workspace_conditions": false,
        "time": {"scope": "global"},
        "style": {}
    })
}

fn tpl(
    placeholders: Vec<Placeholder>,
    views: Vec<Value>,
    conditions: Vec<Value>,
    rows: &[&[&str]],
) -> Workspace {
    let mut ws: Workspace = serde_json::from_value(json!({
        "workspace_version": 1,
        "name": "t",
        "session_key": null,
        "layout": null,
        "views": views,
        "conditions": conditions,
    }))
    .unwrap();
    ws.template = Some(TemplateMeta {
        id: "t_test".into(),
        title_key: "templates.t_test.title".into(),
        description_key: "templates.t_test.description".into(),
        placeholders,
        rows: rows
            .iter()
            .map(|r| r.iter().map(|s| s.to_string()).collect())
            .collect(),
    });
    ws
}

fn enc(field: &str) -> Value {
    json!({"field": field})
}

/// Map2d `v_path` of `${pose}` x/y, color `@time`, aligned on `${pose}`.
fn path_view() -> Value {
    let mut v = view(
        "v_path",
        "map2d",
        "Path of ${pose}",
        json!({
            "x": enc("${pose}.pose.position.x"),
            "y": [enc("${pose}.pose.position.y")],
            "color": enc("@time")
        }),
    );
    v["align"] = json!({"base": "${pose}", "method": "nearest", "tolerance_s": null});
    v
}

fn map_tpl() -> Workspace {
    tpl(vec![pose_ph()], vec![path_view()], vec![], &[&["v_path"]])
}

fn radio_tpl() -> Workspace {
    let mut heat = view(
        "v_heat",
        "map2d",
        "Signal ${radio}",
        json!({
            "x": {"field": "${pose}.pose.position.x", "bin": {"width": 2.0}},
            "y": [{"field": "${pose}.pose.position.y", "bin": {"width": 2.0}}],
            "color": {"field": "${radio}.signal_dbm", "aggregate": "min"}
        }),
    );
    heat["align"] = json!({"base": "${radio}", "method": "nearest", "tolerance_s": null});
    tpl(
        vec![
            pose_ph(),
            ph(
                "radio",
                true,
                vec![
                    MatchRule::Type(LINK.into()),
                    MatchRule::EntryGlob("routerboard_*".into()),
                ],
            ),
        ],
        vec![heat],
        vec![],
        &[&["v_heat"]],
    )
}

fn two_links_schema() -> SessionSchema {
    schema_of(&[
        ("routerboard_base_link_5ghz", Some(LINK), &["signal_dbm"]),
        ("robot_pose", Some(POSE_STAMPED), POSE_FIELDS),
        ("routerboard_base_link_2_4ghz", Some(LINK), &["signal_dbm"]),
    ])
}

fn bound_entries(r: &BindResult, name: &str) -> Vec<String> {
    r.bound
        .iter()
        .find(|b| b.name == name)
        .map(|b| b.entries.clone())
        .unwrap_or_default()
}

fn unbound(name: &str) -> SkipReason {
    SkipReason::Unbound {
        placeholder: name.into(),
        label_key: format!("templates.placeholder.{name}"),
    }
}

fn y_fields(v: &ViewSpec) -> Vec<&str> {
    v.encodings.y.iter().map(|e| e.field.as_str()).collect()
}

// ---- rule matching ----

#[test]
fn entry_rule_wins_over_type_rule() {
    let s = schema_of(&[
        ("other_pose", Some(POSE_STAMPED), POSE_FIELDS),
        ("robot_pose", Some(POSE_STAMPED), POSE_FIELDS),
    ]);
    let r = bind_template(&map_tpl(), &s).unwrap();
    assert_eq!(bound_entries(&r, "pose"), vec!["robot_pose"]);
    assert_eq!(
        r.workspace.views[0].encodings.x.as_ref().unwrap().field,
        "robot_pose.pose.position.x"
    );
}

#[test]
fn falls_back_to_type_rule() {
    let s = schema_of(&[("pose2", Some(POSE_STAMPED), POSE_FIELDS)]);
    let r = bind_template(&map_tpl(), &s).unwrap();
    assert_eq!(bound_entries(&r, "pose"), vec!["pose2"]);
    assert_eq!(r.workspace.views.len(), 1);
}

#[test]
fn type_rule_uses_short_type_without_full_type() {
    let s = schema(vec![topic_json(
        "pose3",
        None,
        Some("PoseStamped"),
        POSE_FIELDS
            .iter()
            .map(|p| field_json("pose3", p, None))
            .collect(),
        vec![],
    )]);
    let r = bind_template(&map_tpl(), &s).unwrap();
    assert_eq!(bound_entries(&r, "pose"), vec!["pose3"]);
}

#[test]
fn role_rule_ignores_child_table_roles() {
    let e = "path_planner_path";
    let s = schema(vec![topic_json(
        e,
        Some("nav_msgs/Path"),
        Some("Path"),
        vec![field_json(e, "header.frame_id", None)],
        vec![json!({
            "table": "path_planner_path__poses",
            "field": "poses",
            "fields": [
                field_json(e, "poses[].pose.position.x", Some("position_x")),
                field_json(e, "poses[].pose.position.y", Some("position_y")),
            ]
        })],
    )]);
    let r = bind_template(&map_tpl(), &s).unwrap();
    assert!(bound_entries(&r, "pose").is_empty());
    assert!(r.workspace.views.is_empty());
    assert_eq!(r.skipped_views[0].reason, unbound("pose"));
}

#[test]
fn role_rule_binds_a_pose_goal_and_the_field_is_missing() {
    let e = "path_planner_set_goal";
    let s = schema(vec![topic_json(
        e,
        Some("geometry_msgs/Pose"),
        Some("Pose"),
        vec![
            field_json(e, "position.x", Some("position_x")),
            field_json(e, "position.y", Some("position_y")),
        ],
        vec![],
    )]);
    let r = bind_template(&map_tpl(), &s).unwrap();
    assert_eq!(bound_entries(&r, "pose"), vec![e]);
    assert!(r.workspace.views.is_empty());
    assert_eq!(
        r.skipped_views[0].reason,
        SkipReason::MissingField {
            field: "path_planner_set_goal.pose.position.x".into()
        }
    );
}

#[test]
fn v1_unresolved_type_uses_entry_glob() {
    let s = schema_of(&[("routerboard_base_link_2_4ghz", None, &["signal_dbm"])]);
    let r = bind_template(&radio_tpl(), &s).unwrap();
    assert_eq!(
        bound_entries(&r, "radio"),
        vec!["routerboard_base_link_2_4ghz"]
    );
}

// ---- many ----

#[test]
fn many_duplicates_view_and_rows() {
    let r = bind_template(&radio_tpl(), &two_links_schema()).unwrap();
    let ids: Vec<_> = r.workspace.views.iter().map(|v| v.id.as_str()).collect();
    assert_eq!(
        ids,
        vec![
            "v_heat__routerboard_base_link_2_4ghz",
            "v_heat__routerboard_base_link_5ghz"
        ]
    );
    assert_eq!(
        r.workspace.views[0].title,
        "Signal routerboard_base_link_2_4ghz"
    );
    assert_eq!(
        r.rows,
        vec![vec![
            "v_heat__routerboard_base_link_2_4ghz".to_string(),
            "v_heat__routerboard_base_link_5ghz".to_string()
        ]]
    );
    let v = &r.workspace.views[1];
    assert_eq!(
        v.encodings.color.as_ref().unwrap().field,
        "routerboard_base_link_5ghz.signal_dbm"
    );
    assert_eq!(
        v.encodings.color.as_ref().unwrap().aggregate,
        Some(Aggregate::Min)
    );
    assert_eq!(v.align.as_ref().unwrap().base, "routerboard_base_link_5ghz");
    assert_eq!(v.encodings.x.as_ref().unwrap().bin, Some(Bin::Width(2.0)));
    assert!(r.skipped_views.is_empty() && r.partial_views.is_empty());
}

fn temp_tpl() -> Workspace {
    tpl(
        vec![ph(
            "vesc_temp",
            true,
            vec![MatchRule::EntryGlob("vesc?_temperature".into())],
        )],
        vec![view(
            "v_temp",
            "timeseries",
            "Temperatures",
            json!({"y": [enc("${vesc_temp}.data")], "tooltip": [enc("${vesc_temp}.data")]}),
        )],
        vec![],
        &[&["v_temp"]],
    )
}

#[test]
fn many_in_y_expands_items() {
    let s = schema_of(&[
        ("vesc3_temperature", None, &["data"]),
        ("vesc1_temperature", None, &["data"]),
        ("vesc10_temperature", None, &["data"]),
        ("vesc4_temperature", None, &["data"]),
        ("vesc2_temperature", None, &["data"]),
    ]);
    let r = bind_template(&temp_tpl(), &s).unwrap();
    assert_eq!(r.workspace.views.len(), 1);
    let v = &r.workspace.views[0];
    assert_eq!(v.id, "v_temp");
    let want = vec![
        "vesc1_temperature.data",
        "vesc2_temperature.data",
        "vesc3_temperature.data",
        "vesc4_temperature.data",
    ];
    assert_eq!(y_fields(v), want);
    let tooltip: Vec<_> = v
        .encodings
        .tooltip
        .iter()
        .map(|e| e.field.as_str())
        .collect();
    assert_eq!(tooltip, want);
    assert_eq!(r.rows, vec![vec!["v_temp".to_string()]]);
}

#[test]
fn many_in_y_drops_entries_without_the_field() {
    let s = schema_of(&[
        ("vesc1_temperature", None, &["data"]),
        ("vesc2_temperature", None, &["value"]),
    ]);
    let r = bind_template(&temp_tpl(), &s).unwrap();
    assert_eq!(
        y_fields(&r.workspace.views[0]),
        vec!["vesc1_temperature.data"]
    );
    assert_eq!(r.partial_views[0].view_id, "v_temp");
    assert_eq!(
        r.partial_views[0].dropped,
        vec![SkipReason::MissingField {
            field: "vesc2_temperature.data".into()
        }]
    );
}

// ---- skipped and partial views ----

#[test]
fn unbound_required_skips_view() {
    let r = bind_template(
        &map_tpl(),
        &schema_of(&[("vesc1_current", None, &["data"])]),
    )
    .unwrap();
    assert!(r.workspace.views.is_empty());
    assert_eq!(r.skipped_views[0].view_id, "v_path");
    assert!(
        matches!(&r.skipped_views[0].reason, SkipReason::Unbound { placeholder, .. } if placeholder == "pose")
    );
    assert!(r.rows.is_empty());
}

fn summary_tpl(y: &[&str]) -> Workspace {
    let entry_ph = |name: &str, entry: &str| ph(name, false, vec![MatchRule::Entry(entry.into())]);
    let y: Vec<Value> = y
        .iter()
        .map(|f| json!({"field": f, "aggregate": "max"}))
        .collect();
    tpl(
        vec![
            entry_ph("errors", "errors_counter"),
            entry_ph("warnings", "warnings_counter"),
        ],
        vec![view("v_kpis", "summary", "Health", json!({"y": y}))],
        vec![],
        &[&["v_kpis"]],
    )
}

#[test]
fn unbound_y_item_makes_view_partial() {
    let s = schema_of(&[("errors_counter", None, &["data"])]);
    let r = bind_template(&summary_tpl(&["${errors}.data", "${warnings}.data"]), &s).unwrap();
    let v = &r.workspace.views[0];
    assert_eq!(y_fields(v), vec!["errors_counter.data"]);
    assert_eq!(v.encodings.y[0].aggregate, Some(Aggregate::Max));
    assert_eq!(r.partial_views.len(), 1);
    assert_eq!(r.partial_views[0].view_id, "v_kpis");
    assert_eq!(r.partial_views[0].title, "Health");
    assert_eq!(r.partial_views[0].dropped, vec![unbound("warnings")]);
    assert!(r.skipped_views.is_empty());
}

#[test]
fn all_y_unbound_skips_view() {
    let s = schema_of(&[("errors_counter", None, &["data"])]);
    let r = bind_template(&summary_tpl(&["${warnings}.data"]), &s).unwrap();
    assert!(r.workspace.views.is_empty());
    assert_eq!(r.skipped_views.len(), 1);
    assert_eq!(r.skipped_views[0].view_id, "v_kpis");
    assert_eq!(r.skipped_views[0].reason, unbound("warnings"));
    assert!(r.partial_views.is_empty());
}

#[test]
fn missing_field_skips_view() {
    let s = schema_of(&[("robot_pose", Some(POSE_STAMPED), &["pose.position.y"])]);
    let r = bind_template(&map_tpl(), &s).unwrap();
    assert!(r.workspace.views.is_empty());
    assert_eq!(
        r.skipped_views[0].reason,
        SkipReason::MissingField {
            field: "robot_pose.pose.position.x".into()
        }
    );
}

#[test]
fn literal_field_refs_are_checked() {
    let t = tpl(
        vec![],
        vec![view(
            "v_ts",
            "timeseries",
            "Battery",
            json!({"x": enc("@time"), "y": [enc("battery.voltage"), enc("battery.current")]}),
        )],
        vec![],
        &[&["v_ts"]],
    );
    let r = bind_template(&t, &schema_of(&[("battery", None, &["voltage"])])).unwrap();
    assert_eq!(y_fields(&r.workspace.views[0]), vec!["battery.voltage"]);
    assert_eq!(
        r.partial_views[0].dropped,
        vec![SkipReason::MissingField {
            field: "battery.current".into()
        }]
    );
}

#[test]
fn style_overlay_with_unbound_dropped() {
    let mut v = path_view();
    v["style"] = json!({
        "overlays": [
            {"id": "planned", "kind": "polyline", "label": "Planned path",
             "x": "${planned}.poses[].pose.position.x", "y": "${planned}.poses[].pose.position.y",
             "visible": true},
            {"id": "goals", "kind": "points", "label": "Goals",
             "x": "${goal}.position.x", "y": "${goal}.position.y", "visible": true}
        ],
        "follow": "${goal}",
        "robot": true
    });
    let t = tpl(
        vec![
            pose_ph(),
            ph(
                "goal",
                false,
                vec![MatchRule::Entry("path_planner_set_goal".into())],
            ),
            ph(
                "planned",
                false,
                vec![MatchRule::Entry("path_planner_path".into())],
            ),
        ],
        vec![v],
        vec![],
        &[&["v_path"]],
    );
    let e = "path_planner_path";
    let s = schema(vec![
        topic_json(
            "robot_pose",
            Some(POSE_STAMPED),
            Some("PoseStamped"),
            POSE_FIELDS
                .iter()
                .map(|p| field_json("robot_pose", p, None))
                .collect(),
            vec![],
        ),
        topic_json(
            e,
            Some("nav_msgs/Path"),
            Some("Path"),
            vec![],
            vec![json!({
                "table": "path_planner_path__poses",
                "field": "poses",
                "fields": [
                    field_json(e, "poses[].pose.position.x", Some("position_x")),
                    field_json(e, "poses[].pose.position.y", Some("position_y")),
                ]
            })],
        ),
    ]);
    let r = bind_template(&t, &s).unwrap();
    let style = &r.workspace.views[0].style;
    let overlays = style["overlays"].as_array().unwrap();
    assert_eq!(overlays.len(), 1);
    assert_eq!(overlays[0]["id"], "planned");
    assert_eq!(
        overlays[0]["x"],
        "path_planner_path.poses[].pose.position.x"
    );
    assert_eq!(overlays[0]["label"], "Planned path");
    assert_eq!(style["follow"], Value::Null);
    assert_eq!(style["robot"], true);
    assert_eq!(r.partial_views[0].dropped, vec![unbound("goal")]);
}

// ---- conditions ----

fn compare(id: &str, field: &str) -> Value {
    json!({
        "id": id,
        "expr": {"type": "compare", "field": field, "op": "==", "value": 1},
        "min_duration_s": null,
        "mode": "highlight",
        "enabled": true
    })
}

#[test]
fn condition_with_unbound_placeholder_dropped() {
    let t = tpl(
        vec![
            pose_ph(),
            ph(
                "autonomy_state",
                false,
                vec![MatchRule::Entry("autonomy_manager_state".into())],
            ),
        ],
        vec![path_view()],
        vec![
            compare("c_exec", "${autonomy_state}.state"),
            compare("c_x", "${pose}.pose.position.x"),
        ],
        &[&["v_path"]],
    );
    let s = schema_of(&[("robot_pose", Some(POSE_STAMPED), POSE_FIELDS)]);
    let r = bind_template(&t, &s).unwrap();
    assert_eq!(r.skipped_conditions.len(), 1);
    assert_eq!(r.skipped_conditions[0].condition_id, "c_exec");
    assert_eq!(r.skipped_conditions[0].reason, unbound("autonomy_state"));
    assert_eq!(r.workspace.conditions.len(), 1);
    assert_eq!(r.workspace.conditions[0].id, "c_x");
    assert!(matches!(
        &r.workspace.conditions[0].expr,
        CondExpr::Compare { field, .. } if field == "robot_pose.pose.position.x"
    ));
}

// ---- errors ----

#[test]
fn many_placeholder_in_condition_is_error() {
    let t = tpl(
        vec![ph(
            "radio",
            true,
            vec![MatchRule::EntryGlob("routerboard_*".into())],
        )],
        vec![],
        vec![compare("c_sig", "${radio}.signal_dbm")],
        &[],
    );
    assert!(matches!(
        bind_template(&t, &two_links_schema()),
        Err(ModelError::Template(_))
    ));
}

#[test]
fn unknown_placeholder_is_error() {
    let t = tpl(
        vec![pose_ph()],
        vec![view(
            "v",
            "timeseries",
            "x",
            json!({"y": [enc("${nope}.x")]}),
        )],
        vec![],
        &[&["v"]],
    );
    assert!(matches!(
        bind_template(&t, &two_links_schema()),
        Err(ModelError::Template(_))
    ));
}

#[test]
fn bad_placeholder_name_is_error() {
    let t = tpl(
        vec![ph(
            "Pose",
            false,
            vec![MatchRule::Entry("robot_pose".into())],
        )],
        vec![],
        vec![],
        &[],
    );
    assert!(matches!(
        bind_template(&t, &two_links_schema()),
        Err(ModelError::Template(_))
    ));
}

#[test]
fn two_many_placeholders_outside_y_is_error() {
    let mut t = radio_tpl();
    let meta = t.template.as_mut().unwrap();
    meta.placeholders[0].many = true; // pose, used in x
    assert!(matches!(
        bind_template(&t, &two_links_schema()),
        Err(ModelError::Template(_))
    ));
}

#[test]
fn placeholder_in_the_middle_of_a_field_is_error() {
    let t = tpl(
        vec![pose_ph()],
        vec![view(
            "v",
            "timeseries",
            "x",
            json!({"y": [enc("robot_pose.${pose}")]}),
        )],
        vec![],
        &[&["v"]],
    );
    assert!(matches!(
        bind_template(&t, &two_links_schema()),
        Err(ModelError::Template(_))
    ));
}

#[test]
fn input_must_be_a_template() {
    let mut with_key = map_tpl();
    with_key.session_key = Some("drive-0123456789ab".into());
    assert!(matches!(
        bind_template(&with_key, &two_links_schema()),
        Err(ModelError::Template(_))
    ));
    let mut no_meta = map_tpl();
    no_meta.template = None;
    assert!(matches!(
        bind_template(&no_meta, &two_links_schema()),
        Err(ModelError::Template(_))
    ));
}

// ---- result ----

#[test]
fn bound_workspace_fields() {
    let mut t = map_tpl();
    t.window = Some(Interval::new(1, 2).unwrap());
    t.playhead_ns = Some(1);
    t.layout = json!({"grid": {}});
    let s = two_links_schema();
    let r = bind_template(&t, &s).unwrap();
    let ws = &r.workspace;
    assert_eq!(ws.name, "t_test");
    assert_eq!(ws.session_key.as_deref(), Some(s.session_key.as_str()));
    assert!(ws.template.is_none());
    assert_eq!(ws.layout, Value::Null);
    assert_eq!(ws.window, None);
    assert_eq!(ws.playhead_ns, None);
    assert_eq!(ws.revision, 0);
    assert_eq!(ws.workspace_version, Workspace::VERSION);
    assert_eq!(ws.views[0].title, "Path of robot_pose");
    assert_eq!(r.rows, vec![vec!["v_path".to_string()]]);
}

#[test]
fn rows_drop_skipped_views_and_empty_rows() {
    let t = tpl(
        vec![pose_ph()],
        vec![
            path_view(),
            view(
                "v_ts",
                "timeseries",
                "Battery",
                json!({"y": [enc("battery.voltage")]}),
            ),
        ],
        vec![],
        &[&["v_path"], &["v_ts"]],
    );
    let r = bind_template(&t, &schema_of(&[("battery", None, &["voltage"])])).unwrap();
    assert_eq!(r.rows, vec![vec!["v_ts".to_string()]]);
}

const V01_SAVED_WORKSPACE_JSON: &str = r#"{
  "workspace_version": 1,
  "name": "default",
  "session_key": "drive-0123456789ab",
  "layout": {"grid": {}},
  "views": [{
    "spec_version": 1, "id": "v1", "kind": "timeseries", "title": "Current",
    "encodings": {"x": null, "y": [{"field": "vesc1_current.data", "aggregate": null, "bin": null,
                  "time_format": null, "use_stamp": false}],
                  "color": null, "size": null, "split": null, "tooltip": []},
    "align": null, "filters": [], "ignore_workspace_conditions": false,
    "time": {"scope": "global"}, "style": {}
  }],
  "conditions": [],
  "window": {"t0_ns": 100, "t1_ns": 200},
  "playhead_ns": 150
}"#;

#[test]
fn workspace_without_template_field_parses() {
    let ws: Workspace = serde_json::from_str(V01_SAVED_WORKSPACE_JSON).unwrap();
    assert!(ws.template.is_none());
    let text = serde_json::to_string(&ws).unwrap();
    assert!(!text.contains("\"template\""));
}

#[test]
fn template_meta_json_shape() {
    let t = radio_tpl();
    let value = serde_json::to_value(&t).unwrap();
    let rules = &value["template"]["placeholders"][1]["rules"];
    assert_eq!(rules[0], json!({"type": LINK}));
    assert_eq!(rules[1], json!({"entry_glob": "routerboard_*"}));
    assert_eq!(
        value["template"]["placeholders"][0]["rules"][2],
        json!({"role": "position_x"})
    );
    assert_eq!(
        value["template"]["placeholders"][0]["rules"][0],
        json!({"entry": "robot_pose"})
    );
    let back = parse_workspace(&value.to_string()).unwrap();
    assert_eq!(back, t);
}

// ---- fix round 1 (review of M3.7, ruling R-M3-17) ----

fn ping_view() -> Value {
    let mut v = view(
        "v_ping_path",
        "map2d",
        "Ping ${ping} along the path",
        json!({
            "x": enc("${pose}.pose.position.x"),
            "y": [enc("${pose}.pose.position.y")],
            "color": enc("${ping}.data")
        }),
    );
    v["align"] = json!({"base": "${pose}", "method": "nearest", "tolerance_s": null});
    v
}

fn radio_ping_tpl() -> Workspace {
    let mut t = radio_tpl();
    t.views.push(serde_json::from_value(ping_view()).unwrap());
    let meta = t.template.as_mut().unwrap();
    meta.placeholders.push(ph(
        "ping",
        true,
        vec![MatchRule::EntryGlob("ping_*".into())],
    ));
    meta.rows = vec![vec!["v_heat".into()], vec!["v_ping_path".into()]];
    t
}

fn skipped_ids(r: &BindResult) -> Vec<&str> {
    r.skipped_views.iter().map(|s| s.view_id.as_str()).collect()
}

#[test]
fn all_duplicates_skipped_report_the_template_view_id() {
    // as m3_v1_no_pose: one link, no pose, no ping
    let s = schema_of(&[("routerboard_base_link_2_4ghz", None, &["signal_dbm"])]);
    let r = bind_template(&radio_ping_tpl(), &s).unwrap();
    assert_eq!(skipped_ids(&r), vec!["v_heat", "v_ping_path"]);
    assert!(r.skipped_views.iter().all(|v| v.reason == unbound("pose")));
    assert_eq!(
        r.skipped_views[0].title,
        "Signal routerboard_base_link_2_4ghz"
    );
    assert!(r.workspace.views.is_empty() && r.rows.is_empty());
}

#[test]
fn some_duplicates_skipped_keep_their_ids() {
    let s = schema_of(&[
        ("robot_pose", Some(POSE_STAMPED), POSE_FIELDS),
        ("routerboard_base_link_2_4ghz", Some(LINK), &["signal_dbm"]),
        ("routerboard_base_link_5ghz", Some(LINK), &["noise_dbm"]),
    ]);
    let r = bind_template(&radio_tpl(), &s).unwrap();
    let ids: Vec<_> = r.workspace.views.iter().map(|v| v.id.as_str()).collect();
    assert_eq!(ids, vec!["v_heat__routerboard_base_link_2_4ghz"]);
    assert_eq!(skipped_ids(&r), vec!["v_heat__routerboard_base_link_5ghz"]);
    assert_eq!(
        r.skipped_views[0].reason,
        SkipReason::MissingField {
            field: "routerboard_base_link_5ghz.signal_dbm".into()
        }
    );
    assert_eq!(
        r.rows,
        vec![vec!["v_heat__routerboard_base_link_2_4ghz".to_string()]]
    );
}

#[test]
fn title_joins_many_entries_and_keeps_unbound_names() {
    let mut t = temp_tpl();
    t.views[0].title = "Temps ${vesc_temp} and ${goal}".into();
    t.template.as_mut().unwrap().placeholders.push(ph(
        "goal",
        false,
        vec![MatchRule::Entry("path_planner_set_goal".into())],
    ));
    let s = schema_of(&[
        ("vesc2_temperature", None, &["data"]),
        ("vesc1_temperature", None, &["data"]),
    ]);
    let r = bind_template(&t, &s).unwrap();
    assert_eq!(r.workspace.views.len(), 1);
    assert_eq!(
        r.workspace.views[0].title,
        "Temps vesc1_temperature, vesc2_temperature and goal"
    );
}

fn with_filter(field: &str) -> Workspace {
    let mut v = path_view();
    v["filters"] = json!([compare("f_exec", field)]);
    tpl(
        vec![
            pose_ph(),
            ph(
                "autonomy_state",
                false,
                vec![MatchRule::Entry("autonomy_manager_state".into())],
            ),
            ph(
                "radio",
                true,
                vec![MatchRule::EntryGlob("routerboard_*".into())],
            ),
        ],
        vec![v],
        vec![],
        &[&["v_path"]],
    )
}

#[test]
fn failing_view_filter_skips_the_view() {
    let s = schema_of(&[("robot_pose", Some(POSE_STAMPED), POSE_FIELDS)]);
    let r = bind_template(&with_filter("${autonomy_state}.state"), &s).unwrap();
    assert!(r.workspace.views.is_empty());
    assert_eq!(skipped_ids(&r), vec!["v_path"]);
    assert_eq!(r.skipped_views[0].reason, unbound("autonomy_state"));
    assert!(r.partial_views.is_empty());
    assert!(r.rows.is_empty());
}

#[test]
fn bound_view_filter_is_kept() {
    let s = schema_of(&[
        ("robot_pose", Some(POSE_STAMPED), POSE_FIELDS),
        ("autonomy_manager_state", None, &["state"]),
    ]);
    let r = bind_template(&with_filter("${autonomy_state}.state"), &s).unwrap();
    let filters = &r.workspace.views[0].filters;
    assert_eq!(filters.len(), 1);
    assert!(matches!(
        &filters[0].expr,
        CondExpr::Compare { field, .. } if field == "autonomy_manager_state.state"
    ));
}

#[test]
fn many_placeholder_in_view_filter_is_error() {
    assert!(matches!(
        bind_template(&with_filter("${radio}.signal_dbm"), &two_links_schema()),
        Err(ModelError::Template(_))
    ));
}

#[test]
fn list_element_refs_exist_on_list_fields_only() {
    let mut ranges = field_json("scan", "ranges", None);
    ranges["ty"] = json!("float_list");
    let s = schema(vec![topic_json(
        "scan",
        None,
        None,
        vec![ranges, field_json("scan", "angle", None)],
        vec![],
    )]);
    let t = tpl(
        vec![],
        vec![view(
            "v_scan",
            "timeseries",
            "Scan",
            json!({"y": [enc("scan.ranges[2]"), enc("scan.angle[0]")]}),
        )],
        vec![],
        &[&["v_scan"]],
    );
    let r = bind_template(&t, &s).unwrap();
    assert_eq!(y_fields(&r.workspace.views[0]), vec!["scan.ranges[2]"]);
    assert_eq!(
        r.partial_views[0].dropped,
        vec![SkipReason::MissingField {
            field: "scan.angle[0]".into()
        }]
    );
}

#[test]
fn literal_align_base_must_be_a_topic() {
    let mut v = view(
        "v_ts",
        "scatter",
        "Battery",
        json!({"x": enc("battery.voltage"), "y": [enc("battery.voltage")]}),
    );
    v["align"] = json!({"base": "robot_pose", "method": "nearest", "tolerance_s": null});
    let t = tpl(vec![], vec![v], vec![], &[&["v_ts"]]);
    let r = bind_template(&t, &schema_of(&[("battery", None, &["voltage"])])).unwrap();
    assert_eq!(
        r.skipped_views[0].reason,
        SkipReason::MissingField {
            field: "robot_pose".into()
        }
    );
}

fn is_template_error(t: &Workspace) -> bool {
    matches!(
        bind_template(t, &two_links_schema()),
        Err(ModelError::Template(_))
    )
}

#[test]
fn placeholder_defined_twice_is_error() {
    let t = tpl(vec![pose_ph(), pose_ph()], vec![], vec![], &[]);
    assert!(is_template_error(&t));
}

#[test]
fn bound_workspace_has_the_current_version() {
    let mut t = map_tpl();
    t.workspace_version = 7;
    let r = bind_template(&t, &two_links_schema()).unwrap();
    assert_eq!(r.workspace.workspace_version, Workspace::VERSION);
}

#[test]
fn view_ids_and_rows_must_be_consistent() {
    let battery = || {
        view(
            "v_ts",
            "timeseries",
            "B",
            json!({"y": [enc("battery.voltage")]}),
        )
    };
    // a view id twice
    assert!(is_template_error(&tpl(
        vec![],
        vec![battery(), battery()],
        vec![],
        &[&["v_ts"]]
    )));
    // an id listed twice in rows
    assert!(is_template_error(&tpl(
        vec![],
        vec![battery()],
        vec![],
        &[&["v_ts"], &["v_ts"]]
    )));
    // a row id that names no view
    assert!(is_template_error(&tpl(
        vec![],
        vec![battery()],
        vec![],
        &[&["v_ts", "v_x"]]
    )));
    // an id that a duplicate of another view could take
    let mut heat_twin = battery();
    heat_twin["id"] = json!("v_heat__routerboard_base_link_5ghz");
    let mut t = radio_tpl();
    t.views.push(serde_json::from_value(heat_twin).unwrap());
    t.template.as_mut().unwrap().rows[0].push("v_heat__routerboard_base_link_5ghz".into());
    assert!(is_template_error(&t));
}

#[test]
fn view_in_no_row_gets_a_row_of_its_own() {
    let battery = |id: &str| {
        view(
            id,
            "timeseries",
            "B",
            json!({"y": [enc("battery.voltage")]}),
        )
    };
    let t = tpl(
        vec![],
        vec![battery("v_a"), battery("v_b"), battery("v_c")],
        vec![],
        &[&["v_b"]],
    );
    let r = bind_template(&t, &schema_of(&[("battery", None, &["voltage"])])).unwrap();
    assert_eq!(
        r.rows,
        vec![
            vec!["v_b".to_string()],
            vec!["v_a".to_string()],
            vec!["v_c".to_string()]
        ]
    );
}
