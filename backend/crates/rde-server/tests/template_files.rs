//! The template files of the repository (`templates/*.json`) bound to the fixture sessions.

mod common;

use std::collections::BTreeSet;

use arrow::ipc::reader::StreamReader;
use axum::Router;
use axum::http::{Method, StatusCode};
use common::{
    app_with, bytes_of, generated, get, ingest, key_of, post, repo, request, sessions, test_config,
};
use rde_model::{
    Aggregate, Bin, BindResult, PartialView, SkipReason, ViewKind, ViewSpec, Workspace,
};
use serde_json::{Value, json};

const TEMPLATES: [&str; 6] = [
    "autonomy_run",
    "blind_spots",
    "drive_power",
    "health_check",
    "map_3d",
    "radio_coverage",
];
const POSE_GAP: &str = "m3_pose_gap/00000000000000000030_2026-11-29_10_00_00";
const V1_NO_POSE: &str = "m3_v1_no_pose/00000000000000000032_2026-03-21_23_20_39";
const VOXELS: &str = "voxels_basic/00000000000000000040_2026-11-29_10_00_00";

/// The app over the fixture sessions and the repository templates, and the key of the ingested
/// session at `path`.
async fn served(path: &str) -> (tempfile::TempDir, Router, String) {
    let config = test_config(&generated(), &repo().join("templates"), None);
    let (cache, _state, app) = app_with(config);
    let key = key_of(&app, path).await;
    ingest(&app, &key).await;
    (cache, app, key)
}

async fn bind_in(app: &Router, key: &str, id: &str) -> BindResult {
    let (status, json) = post(app, &format!("/api/v1/sessions/{key}/templates/{id}/bind")).await;
    assert_eq!(status, StatusCode::OK, "{id}: {json}");
    serde_json::from_value(json).unwrap()
}

async fn bind(id: &str, path: &str) -> BindResult {
    let (_cache, app, key) = served(path).await;
    bind_in(&app, &key, id).await
}

fn ids(r: &BindResult) -> Vec<&str> {
    r.workspace.views.iter().map(|v| v.id.as_str()).collect()
}

fn skipped_ids(r: &BindResult) -> Vec<&str> {
    r.skipped_views.iter().map(|v| v.view_id.as_str()).collect()
}

fn partial_ids(r: &BindResult) -> Vec<&str> {
    r.partial_views.iter().map(|v| v.view_id.as_str()).collect()
}

fn view<'a>(r: &'a BindResult, id: &str) -> &'a ViewSpec {
    let found = r.workspace.views.iter().find(|v| v.id == id);
    found.unwrap_or_else(|| panic!("no view {id} in {:?}", ids(r)))
}

/// The placeholder a reason names; a missing field fails the test.
fn placeholder(reason: &SkipReason) -> &str {
    match reason {
        SkipReason::Unbound { placeholder, .. } => placeholder,
        SkipReason::MissingField { field } => panic!("missing field {field}"),
    }
}

/// The placeholders that left a view out.
fn unbound(r: &BindResult) -> Vec<&str> {
    let reasons = r.skipped_views.iter().map(|s| &s.reason);
    reasons.map(placeholder).collect()
}

/// `<view id>: <placeholder>` of every part that was left out of a bound view.
fn dropped(r: &BindResult) -> Vec<String> {
    let of_view = |v: &PartialView| -> Vec<String> {
        let parts = v.dropped.iter().map(placeholder);
        parts.map(|p| format!("{}: {p}", v.view_id)).collect()
    };
    r.partial_views.iter().flat_map(of_view).collect()
}

/// The rows a query of `view` over the whole session answers.
async fn query_rows(app: &Router, key: &str, r: &BindResult, view: &ViewSpec) -> usize {
    let (status, schema) = get(app, &format!("/api/v1/sessions/{key}/schema")).await;
    assert_eq!(status, StatusCode::OK, "{schema}");
    let body = json!({
        "view": view,
        "window": {
            "t0_ns": schema["start_ns"],
            "t1_ns": schema["end_ns"].as_i64().unwrap() + 1,
        },
        "pixel_width": 800,
        "conditions": r.workspace.conditions,
    });
    let path = format!("/api/v1/sessions/{key}/query");
    let response = request(app, Method::POST, &path, Some(&body)).await;
    let status = response.status();
    let bytes = bytes_of(response).await;
    let text = String::from_utf8_lossy(&bytes[..bytes.len().min(400)]).into_owned();
    assert_eq!(status, StatusCode::OK, "{}: {text}", view.id);
    StreamReader::try_new(std::io::Cursor::new(bytes), None)
        .unwrap()
        .map(|batch| batch.unwrap().num_rows())
        .sum()
}

#[tokio::test]
async fn six_templates_load() {
    let config = test_config(&generated(), &repo().join("templates"), None);
    let (_cache, _state, app) = app_with(config);
    let (status, json) = get(&app, "/api/v1/templates").await;
    assert_eq!(status, StatusCode::OK, "{json}");
    let mut found: Vec<&str> = json
        .as_array()
        .unwrap()
        .iter()
        .map(|t| t["template"]["id"].as_str().unwrap())
        .collect();
    found.sort_unstable();
    assert_eq!(found, TEMPLATES);
}

#[tokio::test]
async fn radio_coverage_binds_fully_on_pose_gap() {
    let r = bind("radio_coverage", POSE_GAP).await;
    assert!(r.skipped_views.is_empty(), "{:?}", r.skipped_views);
    assert_eq!(
        ids(&r),
        [
            "v_heat__routerboard_base_link_2_4ghz",
            "v_ping_path__ping_2_4_ghz",
            "v_signal_ts",
            "v_signal_hist__routerboard_base_link_2_4ghz",
        ]
    );
    let heat = view(&r, "v_heat__routerboard_base_link_2_4ghz");
    assert_eq!(
        heat.title,
        "Signal routerboard_base_link_2_4ghz (worst per 2 m cell)"
    );
    assert_eq!(
        heat.align.as_ref().unwrap().base,
        "routerboard_base_link_2_4ghz"
    );
    // the worst signal is the lowest one
    let color = heat.encodings.color.as_ref().unwrap();
    assert_eq!(color.aggregate, Some(Aggregate::Min));
    let x = heat.encodings.x.as_ref().unwrap();
    assert_eq!(x.bin, Some(Bin::Width(2.0)));
}

#[tokio::test]
async fn health_check_on_pose_gap() {
    let r = bind("health_check", POSE_GAP).await;
    assert_eq!(skipped_ids(&r), ["v_temps"]);
    assert_eq!(partial_ids(&r), ["v_kpis", "v_states"]);
}

#[tokio::test]
async fn autonomy_run_on_pose_gap_keeps_its_overlays_and_condition() {
    let r = bind("autonomy_run", POSE_GAP).await;
    assert!(r.skipped_views.is_empty(), "{:?}", r.skipped_views);
    assert!(r.skipped_conditions.is_empty());
    assert_eq!(r.workspace.conditions.len(), 1);
    let overlays = &view(&r, "v_map").style["overlays"];
    assert_eq!(overlays[0]["x"], "path_planner_set_goal.position.x");
    assert_eq!(
        overlays[1]["y"],
        "path_planner_path.poses[].pose.position.y"
    );
}

#[tokio::test]
async fn templates_bind_on_v1_session_without_pose() {
    let (_cache, app, key) = served(V1_NO_POSE).await;
    let r = bind_in(&app, &key, "radio_coverage").await;
    assert_eq!(skipped_ids(&r), ["v_heat", "v_ping_path"]);
    assert_eq!(unbound(&r), ["pose", "pose"]);
    let b = bind_in(&app, &key, "blind_spots").await;
    assert!(b.workspace.views.is_empty());
    assert_eq!(unbound(&b), ["pose", "pose", "pose", "voxel_coverage"]);
}

#[tokio::test]
async fn every_bound_view_queries_without_error() {
    for path in [POSE_GAP, V1_NO_POSE] {
        let (_cache, app, key) = served(path).await;
        for id in TEMPLATES {
            let r = bind_in(&app, &key, id).await;
            // a 3D view has its own endpoints: /query has no scene3d kind
            let queried = |v: &&ViewSpec| v.kind != ViewKind::Scene3d;
            for view in r.workspace.views.iter().filter(queried) {
                let rows = query_rows(&app, &key, &r, view).await;
                assert!(rows > 0, "{path} {id} {}: no rows", view.id);
            }
        }
    }
}

/// The sample session is what a new user applies a template to: every view is there. Of the topics
/// of the templates it lacks the follower state and the goals, so those parts and nothing else are
/// left out (a mistyped field would show up here as a missing field).
#[tokio::test]
async fn every_template_shows_every_view_on_the_sample_session() {
    let config = test_config(
        &repo().join("fixtures/sample"),
        &repo().join("templates"),
        None,
    );
    let (_cache, _state, app) = app_with(config);
    let list = sessions(&app).await;
    assert_eq!(list.len(), 1, "{list:?}");
    let key = list[0]["key"].as_str().unwrap().to_owned();
    ingest(&app, &key).await;
    // the sample session has no voxels
    for id in TEMPLATES.into_iter().filter(|id| *id != "map_3d") {
        let r = bind_in(&app, &key, id).await;
        let without_voxels: &[&str] = match id {
            "blind_spots" => &["v_voxel_coverage"],
            _ => &[],
        };
        assert_eq!(
            skipped_ids(&r),
            without_voxels,
            "{id}: {:?}",
            r.skipped_views
        );
        assert!(r.skipped_conditions.is_empty(), "{id}");
        let left_out: &[&str] = match id {
            "autonomy_run" => &[
                "v_states: follower_state",
                "v_map: goal",
                "v_summary: follower_state",
            ],
            "health_check" => &["v_states: follower_state"],
            _ => &[],
        };
        assert_eq!(dropped(&r), left_out, "{id}");
        for view in &r.workspace.views {
            let rows = query_rows(&app, &key, &r, view).await;
            assert!(rows > 0, "{id} {}: no rows", view.id);
        }
    }
}

#[tokio::test]
async fn map_3d_binds_to_the_voxel_entry() {
    let r = bind("map_3d", VOXELS).await;
    assert!(r.skipped_views.is_empty(), "{:?}", r.skipped_views);
    assert_eq!(ids(&r), ["v_map_3d", "v_final_map_3d"]);
    for (id, map_time) in [("v_map_3d", "playhead"), ("v_final_map_3d", "final")] {
        let v = view(&r, id);
        assert_eq!(v.kind, ViewKind::Scene3d);
        assert_eq!(v.align.as_ref().unwrap().base, "r3v_voxels_recording");
        assert_eq!(v.style["mapTime"], map_time);
    }
    // the final map is a tab of the one of the playhead
    assert_eq!(view(&r, "v_final_map_3d").style["tabOf"], "v_map_3d");
}

#[tokio::test]
async fn map_3d_skips_the_scene_without_a_voxel_entry() {
    let r = bind("map_3d", POSE_GAP).await;
    assert!(r.workspace.views.is_empty());
    assert_eq!(skipped_ids(&r), ["v_map_3d", "v_final_map_3d"]);
    assert_eq!(unbound(&r), ["voxels", "voxels"]);
}

#[tokio::test]
async fn blind_spots_includes_the_voxel_coverage_view() {
    let (_cache, app, key) = served(VOXELS).await;
    let r = bind_in(&app, &key, "blind_spots").await;
    let coverage = view(&r, "v_voxel_coverage");
    assert_eq!(
        coverage.align.as_ref().unwrap().base,
        "r3v_voxels_recording_coverage"
    );
    let color = coverage.encodings.color.as_ref().unwrap();
    assert_eq!(color.aggregate, Some(Aggregate::Sum));
    let x = coverage.encodings.x.as_ref().unwrap();
    assert_eq!(x.bin, Some(Bin::Width(0.5)));
    assert!(query_rows(&app, &key, &r, coverage).await > 0);
}

#[tokio::test]
async fn blind_spots_skips_only_the_coverage_view_without_voxels() {
    let r = bind("blind_spots", POSE_GAP).await;
    assert_eq!(skipped_ids(&r), ["v_voxel_coverage"]);
    assert_eq!(unbound(&r), ["voxel_coverage"]);
    assert!(ids(&r).contains(&"v_coverage"), "{:?}", ids(&r));
    assert!(ids(&r).iter().any(|v| v.starts_with("v_link_up")));
}

fn template_files() -> Vec<(String, Workspace)> {
    TEMPLATES
        .iter()
        .map(|id| {
            let path = repo().join("templates").join(format!("{id}.json"));
            let bytes = std::fs::read(&path).unwrap_or_else(|e| panic!("{}: {e}", path.display()));
            let workspace = serde_json::from_slice(&bytes)
                .unwrap_or_else(|e| panic!("{}: {e}", path.display()));
            ((*id).to_owned(), workspace)
        })
        .collect()
}

#[test]
fn every_template_key_has_english_text() {
    let path = repo().join("frontend/src/i18n/en/templates.json");
    let catalog: Value = serde_json::from_slice(&std::fs::read(path).unwrap()).unwrap();
    let has_text = |key: &str| {
        let pointer = format!("/{}", key.replace('.', "/"));
        let text = catalog.pointer(&pointer).and_then(Value::as_str);
        assert!(text.is_some_and(|t| !t.is_empty()), "no text for {key}");
    };
    for (id, workspace) in template_files() {
        let meta = workspace.template.unwrap();
        assert_eq!(meta.title_key, format!("templates.{id}.title"));
        assert_eq!(meta.description_key, format!("templates.{id}.description"));
        has_text(&meta.title_key);
        has_text(&meta.description_key);
        for p in &meta.placeholders {
            assert_eq!(p.label_key, format!("templates.placeholder.{}", p.name));
            has_text(&p.label_key);
        }
    }
}

#[test]
fn shared_placeholders_are_the_same_in_every_file() {
    let mut seen: std::collections::HashMap<String, Value> = std::collections::HashMap::new();
    for (id, workspace) in template_files() {
        for p in workspace.template.unwrap().placeholders {
            let json = serde_json::to_value(&p).unwrap();
            let first = seen.entry(p.name.clone()).or_insert_with(|| json.clone());
            assert_eq!(*first, json, "{id} {}", p.name);
        }
    }
}

#[test]
fn every_placeholder_is_used_and_every_view_has_a_row() {
    for (id, workspace) in template_files() {
        let text = serde_json::to_string(&(&workspace.views, &workspace.conditions)).unwrap();
        let meta = workspace.template.unwrap();
        for p in &meta.placeholders {
            assert!(
                text.contains(&format!("${{{}}}", p.name)),
                "{id} {}",
                p.name
            );
        }
        let in_rows: BTreeSet<&str> = meta.rows.iter().flatten().map(String::as_str).collect();
        let views: BTreeSet<&str> = workspace.views.iter().map(|v| v.id.as_str()).collect();
        assert_eq!(in_rows, views, "{id}");
        // The frontend keeps views in a record, which orders integer like keys by number.
        assert!(views.iter().all(|v| v.parse::<u64>().is_err()), "{id}");
        // A map of two topics says which times it uses.
        for view in &workspace.views {
            if view.kind == ViewKind::Map2d {
                assert!(view.align.is_some(), "{id} {}", view.id);
            }
        }
    }
}
