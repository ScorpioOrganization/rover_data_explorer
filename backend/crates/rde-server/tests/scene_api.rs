//! The scene endpoints of the 3D view (M6.7) on the ingested `rover_scene` fixture.

mod common;

use arrow::array::AsArray;
use arrow::datatypes::{Float64Type, Int64Type};
use arrow::ipc::reader::StreamReader;
use axum::body::Body;
use axum::http::{Request, StatusCode, header};
use common::*;
use serde_json::{Value, json};
use tower::ServiceExt;

const SECOND: i64 = 1_000_000_000;

#[tokio::test]
async fn scene_endpoints_return_the_documented_shapes() {
    let (_cache, _state, app) = app(&case("rover_scene"));
    let key = only_key(&app).await;
    ingest(&app, &key).await;
    let (_, schema) = get(&app, &format!("/api/v1/sessions/{key}/schema")).await;
    let start = schema["start_ns"].as_i64().unwrap();
    let scene = format!("/api/v1/sessions/{key}/scene");
    let t = start + 3 * SECOND;
    let end = start + 10 * SECOND;

    let pose = format!("{scene}/pose?entry=robot_pose&t0={start}&t1={end}&max_points=100");
    let request = Request::get(format!("{pose}&color=robot_pose.pose.position.x"))
        .body(Body::empty())
        .unwrap();
    let response = app.clone().oneshot(request).await.unwrap();
    assert_eq!(response.status(), StatusCode::OK);
    assert_eq!(
        response.headers()[header::CONTENT_TYPE],
        "application/vnd.apache.arrow.stream"
    );
    let body = bytes_of(response).await;
    let batches: Vec<_> = StreamReader::try_new(body.as_slice(), None)
        .unwrap()
        .map(Result::unwrap)
        .collect();
    let batch = &batches[0];
    let names: Vec<_> = batch
        .schema()
        .fields()
        .iter()
        .map(|f| f.name().clone())
        .collect();
    assert_eq!(
        names,
        [
            "t_ns", "x", "y", "z", "qx", "qy", "qz", "qw", "c", "segment"
        ]
    );
    let floats = |name: &str| -> Vec<f64> {
        let column = batch.column_by_name(name).unwrap();
        column.as_primitive::<Float64Type>().values().to_vec()
    };
    assert_eq!(floats("x"), [1.0, 2.0, 3.0]);
    assert_eq!(floats("c"), [1.0, 2.0, 3.0]);
    assert_eq!(
        batch.column(0).as_primitive::<Int64Type>().value(0),
        start + SECOND
    );

    let (status, joints) = get(&app, &format!("{scene}/joints?entry=joint_states&t={t}")).await;
    assert_eq!(status, StatusCode::OK, "{joints}");
    assert_eq!(
        joints,
        json!({ "t_ns": start + SECOND, "positions": { "shoulder": 0.5, "elbow": -0.25 } })
    );
    let (status, joints) = get(
        &app,
        &format!("{scene}/joints?entry=joint_states&t={start}"),
    )
    .await;
    assert_eq!((status, joints), (StatusCode::OK, Value::Null));

    let (status, overlays) = get(
        &app,
        &format!("{scene}/overlays?t={t}&pose_entry=robot_pose"),
    )
    .await;
    assert_eq!(status, StatusCode::OK, "{overlays}");
    let goal = &overlays["goals"][0];
    assert_eq!(goal["entry"], "path_planner_set_goal");
    assert_eq!(goal["t_ns"], start + 2 * SECOND);
    assert_eq!(
        [&goal["x"], &goal["y"], &goal["z"]],
        [&json!(4.0), &json!(2.0), &json!(0.5)]
    );
    assert!(goal["yaw"].is_f64());
    assert_eq!(
        overlays["paths"],
        json!([{
            "entry": "path_planner_path",
            "t_ns": start + 2 * SECOND,
            "points": [[1.0, 2.0, 0.0], [2.0, 2.5, 0.0], [3.0, 3.0, 0.25]],
        }])
    );

    for (path, status, expected) in [
        (
            format!("{scene}/pose?entry=nope&t0={start}&t1={end}&max_points=100"),
            StatusCode::BAD_REQUEST,
            "unknown_entry",
        ),
        (
            format!("{scene}/pose?entry=robot_pose&t0={start}&t1={end}&max_points=1"),
            StatusCode::BAD_REQUEST,
            "invalid_request",
        ),
        (
            format!("{pose}&color=robot_pose.nope"),
            StatusCode::BAD_REQUEST,
            "unknown_field",
        ),
        (
            format!("{scene}/joints?entry=joint_states"),
            StatusCode::BAD_REQUEST,
            "invalid_request",
        ),
    ] {
        let (got, body) = get(&app, &path).await;
        assert_eq!((got, code(&body)), (status, expected), "{path}");
    }
}

#[tokio::test]
async fn overlays_of_a_session_without_them_are_empty_lists() {
    let (_cache, _state, app) = app(&case("m3_v1_no_pose"));
    let key = only_key(&app).await;
    ingest(&app, &key).await;
    let (_, schema) = get(&app, &format!("/api/v1/sessions/{key}/schema")).await;
    let t = schema["end_ns"].as_i64().unwrap();
    let path = format!("/api/v1/sessions/{key}/scene/overlays?t={t}&pose_entry=robot_pose");
    let (status, overlays) = get(&app, &path).await;
    assert_eq!(status, StatusCode::OK, "{overlays}");
    assert_eq!(overlays, json!({ "goals": [], "paths": [] }));
}
