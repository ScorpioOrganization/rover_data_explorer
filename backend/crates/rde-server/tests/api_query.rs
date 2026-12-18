//! The query endpoints of M2.7 on a hand made cache of a real source session.

mod common;

use arrow::array::{Array, StringArray};
use arrow::ipc::reader::StreamReader;
use arrow::record_batch::RecordBatch;
use axum::http::{Method, StatusCode, header};
use common::*;
use rde_model::{CondExpr, CondMode, CondOp, Condition, ViewKind};
use rde_query::test_support::{Col, EventRow, TopicSpec, at, on_change, periodic, ts_request};
use serde_json::{Value, json};

const ARROW: &str = "application/vnd.apache.arrow.stream";

/// robot_pose (periodic 1 s, x = 1, 2, ..), vesc1_current (periodic 0.1 s, 50.0) and
/// rover_state (on change, IDLE then DRIVING at 30 s) over 60 s, one state event.
fn topics() -> Vec<TopicSpec> {
    let mut pose = periodic("robot_pose", 1.0);
    pose.t_ns = (0..60).map(|i| at(f64::from(i))).collect();
    pose.cols = vec![(
        "pose.position.x",
        Col::F64((1..=60).map(|i| Some(f64::from(i))).collect()),
    )];
    let mut current = periodic("vesc1_current", 0.1);
    current.t_ns = (0..600).map(|i| at(f64::from(i) * 0.1)).collect();
    current.cols = vec![("data", Col::F64(vec![Some(50.0); 600]))];
    let mut state = on_change("rover_state");
    state.t_ns = vec![at(0.0), at(30.0)];
    state.cols = vec![(
        "data",
        Col::Enum(vec![Some(0), Some(1)], vec![(0, "IDLE"), (1, "DRIVING")]),
    )];
    vec![pose, current, state]
}

fn events() -> Vec<EventRow> {
    vec![
        EventRow {
            entry: "rover_state",
            kind: "state",
            field: Some("rover_state.data"),
            element: None,
            t0: at(0.0),
            t1: at(30.0),
            label: "IDLE",
            value: Some(0),
        },
        EventRow {
            entry: "rover_state",
            kind: "state",
            field: Some("rover_state.data"),
            element: None,
            t0: at(30.0),
            t1: at(60.0),
            label: "DRIVING",
            value: Some(1),
        },
    ]
}

fn served() -> TestApp {
    served_session(60.0, topics(), events())
}

/// A TimeSeries request of `fields` over 0 to 60 s as JSON.
fn ts(fields: &[&str]) -> Value {
    serde_json::to_value(ts_request(fields, (0.0, 60.0), 800)).unwrap()
}

fn compare(id: &str, field: &str, op: CondOp, value: Value, mode: CondMode) -> Value {
    serde_json::to_value(Condition {
        id: id.to_owned(),
        expr: CondExpr::Compare {
            field: field.to_owned(),
            op,
            value,
        },
        min_duration_s: None,
        mode,
        enabled: true,
    })
    .unwrap()
}

/// The single batch of an Arrow IPC stream.
fn decode(bytes: &[u8]) -> RecordBatch {
    let reader = StreamReader::try_new(std::io::Cursor::new(bytes), None).unwrap();
    let batches: Vec<RecordBatch> = reader.map(Result::unwrap).collect();
    assert_eq!(batches.len(), 1, "one batch per answer");
    batches.into_iter().next().unwrap()
}

async fn arrow_get(t: &TestApp, rest: &str) -> RecordBatch {
    let response = request(&t.app, Method::GET, &t.path(rest), None).await;
    let status = response.status();
    let content_type = response.headers()[header::CONTENT_TYPE]
        .to_str()
        .unwrap()
        .to_owned();
    let bytes = bytes_of(response).await;
    assert_eq!(
        status,
        StatusCode::OK,
        "{}",
        String::from_utf8_lossy(&bytes)
    );
    assert_eq!(content_type, ARROW);
    decode(&bytes)
}

#[tokio::test]
async fn query_returns_arrow_with_metadata() {
    let t = served();
    let body = ts(&["vesc1_current.data"]);
    let response = request(&t.app, Method::POST, &t.path("query"), Some(&body)).await;
    assert_eq!(response.status(), StatusCode::OK);
    assert_eq!(response.headers()[header::CONTENT_TYPE], ARROW);
    let batch = decode(&bytes_of(response).await);
    assert_eq!(
        batch
            .schema()
            .metadata()
            .get("rde.kind")
            .map(String::as_str),
        Some("timeseries")
    );
    assert!(batch.num_rows() > 0);
}

#[tokio::test]
async fn query_on_not_ingested_session_is_409() {
    let t = served();
    t.state
        .cache
        .remove(&rde_ingest::SessionKey(t.key.clone()))
        .unwrap();
    let (status, json) = send_json(
        &t.app,
        Method::POST,
        &t.path("query"),
        &ts(&["vesc1_current.data"]),
    )
    .await;
    assert_eq!(status, StatusCode::CONFLICT, "{json}");
    assert_eq!(code(&json), "not_ingested");
}

#[tokio::test]
async fn query_on_unknown_session_is_404() {
    let t = served();
    let path = "/api/v1/sessions/nope-000000000000/query";
    let (status, json) = send_json(&t.app, Method::POST, path, &ts(&["vesc1_current.data"])).await;
    assert_eq!(status, StatusCode::NOT_FOUND, "{json}");
    assert_eq!(code(&json), "session_not_found");
}

#[tokio::test]
async fn unknown_field_is_400_with_code() {
    let t = served();
    let (status, json) = send_json(
        &t.app,
        Method::POST,
        &t.path("query"),
        &ts(&["vesc1_current.nope"]),
    )
    .await;
    assert_eq!(status, StatusCode::BAD_REQUEST, "{json}");
    assert_eq!(code(&json), "unknown_field");
    assert!(json["error"]["message"].is_string());
}

#[tokio::test]
async fn malformed_body_is_400_invalid_request() {
    let t = served();
    for body in [json!({"view": 1}), json!("text")] {
        let (status, json) = send_json(&t.app, Method::POST, &t.path("query"), &body).await;
        assert_eq!(status, StatusCode::BAD_REQUEST, "{json}");
        assert_eq!(code(&json), "invalid_request");
    }
    // An empty window.
    let mut body = ts(&["vesc1_current.data"]);
    body["window"]["t1_ns"] = body["window"]["t0_ns"].clone();
    let (status, json) = send_json(&t.app, Method::POST, &t.path("query"), &body).await;
    assert_eq!(status, StatusCode::BAD_REQUEST, "{json}");
    assert_eq!(code(&json), "invalid_request");
}

#[tokio::test]
async fn conditions_include_keep_and_highlight() {
    let t = served();
    let body = json!({
        "conditions": [
            compare("c1", "rover_state.data", CondOp::Eq, json!("DRIVING"), CondMode::Only),
            compare("c2", "robot_pose.pose.position.x", CondOp::Gt, json!(10.0), CondMode::Highlight),
        ],
        "window": {"t0_ns": at(0.0), "t1_ns": at(60.0)},
    });
    let (status, json) = send_json(&t.app, Method::POST, &t.path("conditions"), &body).await;
    assert_eq!(status, StatusCode::OK, "{json}");
    let ids: Vec<&str> = json
        .as_array()
        .unwrap()
        .iter()
        .map(|r| r["id"].as_str().unwrap())
        .collect();
    assert_eq!(ids, ["c1", "c2", "@keep", "@highlight"]);
    // DRIVING from 30 s on.
    assert_eq!(json[0]["intervals"][0]["t0_ns"], json!(at(30.0)));
}

#[tokio::test]
async fn conditions_endpoint_answers_200_with_a_per_condition_error() {
    let t = served();
    let body = json!({
        "conditions": [
            compare("bad", "rover_state.nope", CondOp::Eq, json!(1), CondMode::Only),
            compare("good", "rover_state.data", CondOp::Eq, json!("DRIVING"), CondMode::Only),
            compare("label", "rover_state.data", CondOp::Eq, json!("STOPPED"), CondMode::Highlight),
        ],
        "window": {"t0_ns": at(0.0), "t1_ns": at(60.0)},
    });
    let (status, json) = send_json(&t.app, Method::POST, &t.path("conditions"), &body).await;
    assert_eq!(status, StatusCode::OK, "{json}");
    assert_eq!(
        json[0],
        json!({
            "id": "bad",
            "intervals": [],
            "error": {"code": "unknown_field", "message": "unknown field rover_state.nope"},
        })
    );
    assert_eq!(json[1]["id"], "good");
    assert!(json[1].get("error").is_none(), "{json}");
    assert_eq!(json[2]["error"]["code"], "unknown_enum_label");
    assert_eq!(json[3]["id"], "@keep");
    assert_eq!(json[3]["intervals"], json[1]["intervals"]);
    assert_eq!(json.as_array().unwrap().len(), 4);
}

#[tokio::test]
async fn conditions_with_empty_window_are_400() {
    let t = served();
    let body = json!({"conditions": [], "window": {"t0_ns": at(5.0), "t1_ns": at(5.0)}});
    let (status, json) = send_json(&t.app, Method::POST, &t.path("conditions"), &body).await;
    assert_eq!(status, StatusCode::BAD_REQUEST, "{json}");
    assert_eq!(code(&json), "invalid_request");
}

#[tokio::test]
async fn record_returns_tree() {
    let t = served();
    let (status, json) = get(&t.app, &t.path("record?entry=robot_pose&row=0")).await;
    assert_eq!(status, StatusCode::OK, "{json}");
    assert_eq!(json["entry"], "robot_pose");
    assert_eq!(json["row"], 0);
    assert_eq!(json["value"]["pose"]["position"]["x"], json!(1.0));
}

#[tokio::test]
async fn record_with_bad_parameters_is_400() {
    let t = served();
    for rest in [
        "record?entry=robot_pose",
        "record?entry=robot_pose&row=-1",
        "record?entry=robot_pose&row=x",
    ] {
        let (status, json) = get(&t.app, &t.path(rest)).await;
        assert_eq!(status, StatusCode::BAD_REQUEST, "{rest}: {json}");
        assert_eq!(code(&json), "invalid_request", "{rest}");
    }
    let (status, json) = get(&t.app, &t.path("record?entry=nope&row=0")).await;
    assert_eq!(status, StatusCode::BAD_REQUEST, "{json}");
    assert_eq!(code(&json), "unknown_entry");
}

#[tokio::test]
async fn records_returns_a_page() {
    let t = served();
    let rest = format!(
        "records?entry=robot_pose&t0={}&t1={}&limit=5&offset=2",
        at(0.0),
        at(60.0)
    );
    let batch = arrow_get(&t, &rest).await;
    assert_eq!(batch.num_rows(), 5);
    assert_eq!(
        batch
            .schema()
            .metadata()
            .get("rde.rows_in_window")
            .map(String::as_str),
        Some("60")
    );
}

#[tokio::test]
async fn records_with_reversed_window_is_400() {
    let t = served();
    let rest = format!(
        "records?entry=robot_pose&t0={}&t1={}&limit=5&offset=0",
        at(10.0),
        at(5.0)
    );
    let (status, json) = get(&t.app, &t.path(&rest)).await;
    assert_eq!(status, StatusCode::BAD_REQUEST, "{json}");
    assert_eq!(code(&json), "invalid_request");
}

#[tokio::test]
async fn availability_parses_entries_list() {
    let t = served();
    let rest = format!(
        "availability?entries=vesc1_current,robot_pose&t0={}&t1={}&bins=10",
        at(0.0),
        at(60.0)
    );
    let batch = arrow_get(&t, &rest).await;
    assert_eq!(batch.num_rows(), 20);
    let entries = batch
        .column_by_name("entry")
        .unwrap()
        .as_any()
        .downcast_ref::<StringArray>()
        .unwrap();
    assert_eq!(entries.value(0), "vesc1_current");
    assert_eq!(entries.value(10), "robot_pose");
}

#[tokio::test]
async fn timeline_events_is_arrow_events_layout() {
    let t = served();
    let rest = format!("timeline-events?t0={}&t1={}", at(0.0), at(60.0));
    let batch = arrow_get(&t, &rest).await;
    let names: Vec<String> = batch
        .schema()
        .fields()
        .iter()
        .map(|f| f.name().clone())
        .collect();
    assert_eq!(names, ["lane", "t0_ns", "t1_ns", "label", "value"]);
    assert_eq!(batch.num_rows(), 2);
    let lanes = batch
        .column_by_name("lane")
        .unwrap()
        .as_any()
        .downcast_ref::<StringArray>()
        .unwrap();
    assert!(!lanes.is_null(0));
    assert_eq!(lanes.value(0), "state:rover_state.data");
}

#[tokio::test]
async fn export_sets_file_name() {
    let t = served();
    let mut req = ts(&["vesc1_current.data"]);
    // Export ignores the width; a client may send 0.
    req["pixel_width"] = json!(0);
    let body = json!({"request": req, "format": "csv"});
    let response = request(&t.app, Method::POST, &t.path("export"), Some(&body)).await;
    let status = response.status();
    let disposition = response
        .headers()
        .get(header::CONTENT_DISPOSITION)
        .map(|v| v.to_str().unwrap().to_owned());
    let bytes = bytes_of(response).await;
    assert_eq!(
        status,
        StatusCode::OK,
        "{}",
        String::from_utf8_lossy(&bytes)
    );
    let disposition = disposition.expect("Content-Disposition");
    assert!(
        disposition.starts_with("attachment; filename=\""),
        "{disposition}"
    );
    assert!(disposition.contains(".csv\""), "{disposition}");
    assert!(disposition.contains(SERVED_NAME), "{disposition}");
    let text = String::from_utf8(bytes).unwrap();
    // Full resolution: a header line and one line per sample.
    assert_eq!(
        text.lines().count(),
        601,
        "{}",
        &text[..200.min(text.len())]
    );
}

#[tokio::test]
async fn export_error_is_json_not_200() {
    let t = served();
    let body = json!({"request": ts(&["vesc1_current.nope"]), "format": "json"});
    let response = request(&t.app, Method::POST, &t.path("export"), Some(&body)).await;
    assert_eq!(response.status(), StatusCode::BAD_REQUEST);
    assert!(
        response
            .headers()
            .get(header::CONTENT_DISPOSITION)
            .is_none()
    );
    let json: Value = serde_json::from_slice(&bytes_of(response).await).unwrap();
    assert_eq!(code(&json), "unknown_field");
}

#[tokio::test]
async fn kinds_of_later_milestones_are_400_unsupported() {
    let t = served();
    let mut body = ts(&["vesc1_current.data"]);
    body["view"]["kind"] = serde_json::to_value(ViewKind::Scene3d).unwrap();
    let (status, json) = send_json(&t.app, Method::POST, &t.path("query"), &body).await;
    assert_eq!(status, StatusCode::BAD_REQUEST, "{json}");
    assert_eq!(code(&json), "unsupported");
}

#[tokio::test]
async fn queries_run_in_parallel_on_one_session() {
    let t = served();
    let body = ts(&["vesc1_current.data", "robot_pose.pose.position.x"]);
    let mut handles = Vec::new();
    for _ in 0..8 {
        let app = t.app.clone();
        let path = t.path("query");
        let body = body.clone();
        handles.push(tokio::spawn(async move {
            request(&app, Method::POST, &path, Some(&body))
                .await
                .status()
        }));
    }
    for handle in handles {
        assert_eq!(handle.await.unwrap(), StatusCode::OK);
    }
}

#[tokio::test]
async fn opening_more_sessions_than_the_limit_closes_the_oldest_pool() {
    let t = served_session_with(60.0, topics(), events(), |c| c.query_max_open_sessions = 2);
    let second = add_served_session(
        &t,
        "00000000000000000001_2026-11-29_10_00_00",
        60.0,
        topics(),
        events(),
    );
    let third = add_served_session(
        &t,
        "00000000000000000002_2026-11-29_10_00_00",
        60.0,
        topics(),
        events(),
    );
    let body = ts(&["vesc1_current.data"]);
    let query = |key: &str| format!("/api/v1/sessions/{key}/query");
    for key in [t.key.clone(), second.clone(), third.clone(), t.key.clone()] {
        let response = request(&t.app, Method::POST, &query(&key), Some(&body)).await;
        assert_eq!(response.status(), StatusCode::OK, "{key}");
        assert!(t.state.queries.open_count() <= 2);
    }
    // the first one was closed by the third and opened again: second is the oldest now, gone
    let open = t.state.queries.open_keys();
    assert_eq!(open.len(), 2, "{open:?}");
    let keys: Vec<&str> = open.iter().map(|k| k.0.as_str()).collect();
    assert_eq!(keys, vec![third.as_str(), t.key.as_str()]);
}

#[tokio::test]
async fn view_of_another_spec_version_is_unsupported_version() {
    let t = served();
    let mut req = ts(&["vesc1_current.data"]);
    req["view"]["spec_version"] = json!(99);
    let body = json!({"request": req, "format": "csv"});
    let (status, json) = send_json(&t.app, Method::POST, &t.path("export"), &body).await;
    assert_eq!(status, StatusCode::BAD_REQUEST, "{json}");
    assert_eq!(code(&json), "unsupported_version");
    let tmp = t.cache_dir().join("tmp");
    let left = std::fs::read_dir(&tmp).map(|d| d.count()).unwrap_or(0);
    assert_eq!(left, 0, "no temp file is left");
}

#[tokio::test]
async fn export_write_failure_answers_an_error() {
    let t = served();
    // <cache>/tmp is a file, so the temp file of the export cannot be made
    std::fs::write(t.cache_dir().join("tmp"), b"not a dir").unwrap();
    let body = json!({"request": ts(&["vesc1_current.data"]), "format": "csv"});
    let response = request(&t.app, Method::POST, &t.path("export"), Some(&body)).await;
    assert!(response.status().is_server_error(), "{}", response.status());
    assert!(
        response
            .headers()
            .get(header::CONTENT_DISPOSITION)
            .is_none()
    );
    let json: Value = serde_json::from_slice(&bytes_of(response).await).unwrap();
    assert!(!code(&json).is_empty(), "{json}");
}
