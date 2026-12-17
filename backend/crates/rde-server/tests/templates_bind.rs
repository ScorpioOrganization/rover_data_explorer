//! `POST /api/v1/sessions/{key}/templates/{id}/bind` and the template list.

mod common;

use axum::http::{Method, StatusCode};
use common::{app_with, code, generated, get, ingest, key_of, post, send_json, test_config};
use rde_model::{BindResult, SkipReason};
use serde_json::{Value, json};

/// Every topic of this session is v1 and none is a pose.
const NO_POSE: &str = "m3_v1_no_pose/00000000000000000032_2026-03-21_23_20_39";

/// A template with one Map 2D view on `${pose}`; only the entry `robot_pose` binds it.
fn map_template(id: &str) -> Value {
    json!({
        "workspace_version": 1,
        "name": id,
        "session_key": null,
        "layout": null,
        "template": {
            "id": id,
            "title_key": format!("templates.{id}.title"),
            "description_key": format!("templates.{id}.description"),
            "placeholders": [{
                "name": "pose",
                "label_key": "templates.placeholder.pose",
                "many": false,
                "rules": [{"entry": "robot_pose"}],
            }],
            "rows": [["v_path"]],
        },
        "views": [{
            "spec_version": 1,
            "id": "v_path",
            "kind": "map2d",
            "title": "Path",
            "encodings": {
                "x": {"field": "${pose}.pose.position.x"},
                "y": [{"field": "${pose}.pose.position.y"}],
            },
            "time": {"scope": "global"},
            "style": {},
        }],
        "conditions": [],
    })
}

/// A folder with the template `t_map` in `templates/`, and `outside.json` next to that folder.
fn template_dirs() -> tempfile::TempDir {
    let root = tempfile::tempdir().unwrap();
    let dir = root.path().join("templates");
    std::fs::create_dir(&dir).unwrap();
    let write = |path: std::path::PathBuf, json: &Value| {
        std::fs::write(path, serde_json::to_vec(json).unwrap()).unwrap();
    };
    write(dir.join("t_map.json"), &map_template("t_map"));
    // Valid templates that only a path or a bad id would reach.
    write(dir.join("T_MAP.json"), &map_template("t_map"));
    write(root.path().join("outside.json"), &map_template("outside"));
    root
}

fn bind_path(key: &str, id: &str) -> String {
    format!("/api/v1/sessions/{key}/templates/{id}/bind")
}

#[tokio::test]
async fn bind_template_endpoint_reports_skipped_views() {
    let root = template_dirs();
    let config = test_config(&generated(), &root.path().join("templates"), None);
    let (_cache, _state, app) = app_with(config);
    let key = key_of(&app, NO_POSE).await;
    ingest(&app, &key).await;
    let (status, json) = send_json(&app, Method::POST, &bind_path(&key, "t_map"), &json!({})).await;
    assert_eq!(status, StatusCode::OK, "{json}");
    let r: BindResult = serde_json::from_value(json).unwrap();
    assert_eq!(r.skipped_views.len(), 1);
    assert_eq!(r.skipped_views[0].view_id, "v_path");
    assert!(
        matches!(&r.skipped_views[0].reason, SkipReason::Unbound { placeholder, .. } if placeholder == "pose"),
        "{:?}",
        r.skipped_views[0].reason
    );
    assert!(r.workspace.views.is_empty());
    assert_eq!(r.workspace.session_key.as_deref(), Some(key.as_str()));
}

#[tokio::test]
async fn bind_unknown_template_is_404() {
    let root = template_dirs();
    let templates = root.path().join("templates");
    std::fs::write(templates.join("t_cut.json"), b"{\"workspace_version\": 1").unwrap();
    let (_cache, _state, app) = app_with(test_config(&generated(), &templates, None));
    let key = key_of(&app, NO_POSE).await;
    ingest(&app, &key).await;
    // Missing, and a file that does not parse (the list leaves it out as well).
    for id in ["t_missing", "t_cut"] {
        let (status, json) = post(&app, &bind_path(&key, id)).await;
        assert_eq!(status, StatusCode::NOT_FOUND, "{id}: {json}");
        assert_eq!(code(&json), "template_not_found", "{id}");
    }
}

#[tokio::test]
async fn bind_id_with_a_path_is_404() {
    let root = template_dirs();
    let config = test_config(&generated(), &root.path().join("templates"), None);
    let (_cache, _state, app) = app_with(config);
    let key = key_of(&app, NO_POSE).await;
    ingest(&app, &key).await;
    let long = "a".repeat(65);
    for id in [
        "..%2Foutside",
        "..%2Ft_map",
        "T_MAP",
        "t_map.json",
        "1map",
        &long,
    ] {
        let (status, json) = post(&app, &bind_path(&key, id)).await;
        assert_eq!(status, StatusCode::NOT_FOUND, "{id}: {json}");
        assert_eq!(code(&json), "template_not_found", "{id}");
    }
}

#[tokio::test]
async fn bind_not_ingested_is_409() {
    let root = template_dirs();
    let config = test_config(&generated(), &root.path().join("templates"), None);
    let (_cache, _state, app) = app_with(config);
    let key = key_of(&app, NO_POSE).await;
    let (status, json) = post(&app, &bind_path(&key, "t_map")).await;
    assert_eq!(status, StatusCode::CONFLICT, "{json}");
    assert_eq!(code(&json), "not_ingested");

    let (status, json) = post(&app, &bind_path("nope-000000000000", "t_map")).await;
    assert_eq!(status, StatusCode::NOT_FOUND, "{json}");
    assert_eq!(code(&json), "session_not_found");
}

#[tokio::test]
async fn bind_bad_template_is_400() {
    let root = template_dirs();
    let templates = root.path().join("templates");
    let mut plain = map_template("t_plain");
    plain.as_object_mut().unwrap().remove("template");
    std::fs::write(
        templates.join("t_plain.json"),
        serde_json::to_vec(&plain).unwrap(),
    )
    .unwrap();
    let (_cache, _state, app) = app_with(test_config(&generated(), &templates, None));
    let key = key_of(&app, NO_POSE).await;
    ingest(&app, &key).await;
    let (status, json) = post(&app, &bind_path(&key, "t_plain")).await;
    assert_eq!(status, StatusCode::BAD_REQUEST, "{json}");
    assert_eq!(code(&json), "invalid_request");
}

#[tokio::test]
async fn templates_list_includes_template_meta() {
    let root = template_dirs();
    let templates = root.path().join("templates");
    std::fs::remove_file(templates.join("T_MAP.json")).unwrap();
    let (_cache, _state, app) = app_with(test_config(&generated(), &templates, None));
    let (status, json) = get(&app, "/api/v1/templates").await;
    assert_eq!(status, StatusCode::OK, "{json}");
    assert_eq!(json.as_array().unwrap().len(), 1);
    assert_eq!(json[0]["template"]["id"], "t_map");
}
