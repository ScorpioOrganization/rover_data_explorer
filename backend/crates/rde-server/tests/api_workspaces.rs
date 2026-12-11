//! Saved workspaces and templates (M2.7).

mod common;

use axum::http::{Method, StatusCode};
use common::*;
use rde_query::test_support::{Col, at, periodic};
use rde_server::valid_workspace_name;
use serde_json::{Value, json};

fn served() -> TestApp {
    let mut current = periodic("vesc1_current", 1.0);
    current.t_ns = (0..10).map(|i| at(f64::from(i))).collect();
    current.cols = vec![("data", Col::F64(vec![Some(1.0); 10]))];
    served_session(10.0, vec![current], Vec::new())
}

/// A workspace named `name` with every field set, so the echo is equal to it.
fn workspace(name: &str, key: Option<&str>) -> Value {
    json!({
        "workspace_version": 1,
        "name": name,
        "session_key": key,
        "layout": {"grid": {"root": "x"}},
        "views": [],
        "conditions": [],
        "window": {"t0_ns": at(1.0), "t1_ns": at(5.0)},
        "playhead_ns": at(2.0),
    })
}

/// `ws` with `revision` set.
fn at_revision(ws: &Value, revision: u64) -> Value {
    let mut ws = ws.clone();
    ws["revision"] = json!(revision);
    ws
}

#[tokio::test]
async fn workspace_put_then_get() {
    let t = served();
    let ws = workspace("default", Some(&t.key));
    let path = t.path("workspaces/default");
    // No revision in the body: based on "no saved workspace", saved as revision 1.
    let (status, json) = send_json(&t.app, Method::PUT, &path, &ws).await;
    assert_eq!(status, StatusCode::OK, "{json}");
    assert_eq!(json, at_revision(&ws, 1));
    let (status, json) = get(&t.app, &path).await;
    assert_eq!(status, StatusCode::OK, "{json}");
    assert_eq!(json, at_revision(&ws, 1));
    // Stored as <cache>/sessions/<key>/workspaces/default.json, no temp file left.
    let dir = t
        .cache_dir()
        .join("sessions")
        .join(&t.key)
        .join("workspaces");
    let names: Vec<String> = std::fs::read_dir(&dir)
        .unwrap()
        .map(|e| e.unwrap().file_name().to_string_lossy().into_owned())
        .collect();
    assert_eq!(names, ["default.json"]);
    let on_disk: Value =
        serde_json::from_slice(&std::fs::read(dir.join("default.json")).unwrap()).unwrap();
    assert_eq!(on_disk["revision"], json!(1));
    // A second PUT based on revision 1 replaces it as revision 2.
    let mut changed = at_revision(&ws, 1);
    changed["playhead_ns"] = json!(at(3.0));
    let (status, json) = send_json(&t.app, Method::PUT, &path, &changed).await;
    assert_eq!(status, StatusCode::OK, "{json}");
    assert_eq!(json, at_revision(&changed, 2));
    assert_eq!(get(&t.app, &path).await.1, at_revision(&changed, 2));
}

#[tokio::test]
async fn two_puts_from_the_same_revision_conflict() {
    let t = served();
    let path = t.path("workspaces/default");
    let ws = at_revision(&workspace("default", Some(&t.key)), 0);
    let (status, json) = send_json(&t.app, Method::PUT, &path, &ws).await;
    assert_eq!(status, StatusCode::OK, "{json}");
    // A second tab that also saw no saved workspace (revision 0).
    let mut other = ws.clone();
    other["playhead_ns"] = json!(at(4.0));
    let (status, json) = send_json(&t.app, Method::PUT, &path, &other).await;
    assert_eq!(status, StatusCode::CONFLICT, "{json}");
    assert_eq!(code(&json), "workspace_conflict");
    // The answer names the saved revision, so the client can overwrite it on purpose.
    assert_eq!(json["error"]["details"], json!({"revision": 1}));
    // The first save is kept.
    assert_eq!(get(&t.app, &path).await.1, at_revision(&ws, 1));
    // A revision ahead of the saved one, or one of a workspace that is gone, conflicts too.
    let (status, json) = send_json(&t.app, Method::PUT, &path, &at_revision(&ws, 5)).await;
    assert_eq!(status, StatusCode::CONFLICT, "{json}");
    assert_eq!(code(&json), "workspace_conflict");
    let other_path = t.path("workspaces/other");
    let ws_other = at_revision(&workspace("other", Some(&t.key)), 3);
    let (status, json) = send_json(&t.app, Method::PUT, &other_path, &ws_other).await;
    assert_eq!(status, StatusCode::CONFLICT, "{json}");
    assert_eq!(code(&json), "workspace_conflict");
    assert_eq!(json["error"]["details"], json!({"revision": 0}));
    // Other errors have no details.
    let (_, json) = get(&t.app, &t.path("workspaces/nothing")).await;
    assert!(json["error"].get("details").is_none(), "{json}");
}

#[tokio::test]
async fn workspace_saved_without_revision_reads_as_revision_0() {
    let t = served();
    let dir = t
        .cache_dir()
        .join("sessions")
        .join(&t.key)
        .join("workspaces");
    std::fs::create_dir_all(&dir).unwrap();
    // A file of RDE 0.1.0: no revision field.
    let legacy = workspace("default", Some(&t.key));
    std::fs::write(dir.join("default.json"), legacy.to_string()).unwrap();
    let path = t.path("workspaces/default");
    let (status, json) = get(&t.app, &path).await;
    assert_eq!(status, StatusCode::OK, "{json}");
    assert_eq!(json["revision"], json!(0));
    // Saved from what was read: revision 1.
    let (status, json) = send_json(&t.app, Method::PUT, &path, &json).await;
    assert_eq!(status, StatusCode::OK, "{json}");
    assert_eq!(json["revision"], json!(1));
}

#[tokio::test]
async fn missing_workspace_is_404() {
    let t = served();
    let (status, json) = get(&t.app, &t.path("workspaces/nothing")).await;
    assert_eq!(status, StatusCode::NOT_FOUND, "{json}");
    assert_eq!(code(&json), "workspace_not_found");
}

#[tokio::test]
async fn workspace_of_unknown_session_is_404() {
    let t = served();
    let path = "/api/v1/sessions/nope-000000000000/workspaces/default";
    let (status, json) = get(&t.app, path).await;
    assert_eq!(status, StatusCode::NOT_FOUND, "{json}");
    assert_eq!(code(&json), "session_not_found");
}

#[tokio::test]
async fn bad_workspace_name_is_400() {
    assert!(valid_workspace_name("default"));
    assert!(valid_workspace_name("A-z_09"));
    assert!(valid_workspace_name(&"a".repeat(64)));
    for bad in ["", "../x", "a.b", "a b", "x/y", "é"] {
        assert!(!valid_workspace_name(bad), "{bad:?}");
    }
    assert!(!valid_workspace_name(&"a".repeat(65)));

    let t = served();
    let long = "a".repeat(65);
    for name in ["..%2Fx", "", long.as_str(), "a.b"] {
        let path = t.path(&format!("workspaces/{name}"));
        let (status, json) = get(&t.app, &path).await;
        assert_eq!(status, StatusCode::BAD_REQUEST, "GET {name:?}: {json}");
        assert_eq!(code(&json), "bad_workspace_name", "GET {name:?}");
        let (status, json) = send_json(&t.app, Method::PUT, &path, &workspace(name, None)).await;
        assert_eq!(status, StatusCode::BAD_REQUEST, "PUT {name:?}: {json}");
        assert_eq!(code(&json), "bad_workspace_name", "PUT {name:?}");
    }
    // Nothing was written outside the workspaces dir.
    assert!(!t.cache_dir().join("sessions").join("x.json").exists());
}

#[tokio::test]
async fn workspace_with_version_2_is_400() {
    let t = served();
    let mut ws = workspace("default", Some(&t.key));
    ws["workspace_version"] = json!(2);
    let (status, json) = send_json(&t.app, Method::PUT, &t.path("workspaces/default"), &ws).await;
    assert_eq!(status, StatusCode::BAD_REQUEST, "{json}");
    assert_eq!(code(&json), "unsupported_version");
}

#[tokio::test]
async fn malformed_workspace_is_400_invalid_request() {
    let t = served();
    let path = t.path("workspaces/default");
    // Not a workspace.
    let (status, json) = send_json(&t.app, Method::PUT, &path, &json!({"x": 1})).await;
    assert_eq!(status, StatusCode::BAD_REQUEST, "{json}");
    assert_eq!(code(&json), "invalid_request");
    // A name other than the one of the path.
    let ws = workspace("other", Some(&t.key));
    let (status, json) = send_json(&t.app, Method::PUT, &path, &ws).await;
    assert_eq!(status, StatusCode::BAD_REQUEST, "{json}");
    assert_eq!(code(&json), "invalid_request");
    // An empty window.
    let mut ws = workspace("default", Some(&t.key));
    ws["window"] = json!({"t0_ns": at(5.0), "t1_ns": at(5.0)});
    let (status, json) = send_json(&t.app, Method::PUT, &path, &ws).await;
    assert_eq!(status, StatusCode::BAD_REQUEST, "{json}");
    assert_eq!(code(&json), "invalid_request");
    // Nothing saved.
    assert_eq!(get(&t.app, &path).await.0, StatusCode::NOT_FOUND);
}

#[tokio::test]
async fn workspace_of_not_ingested_session_is_409() {
    let t = served();
    t.state
        .cache
        .remove(&rde_ingest::SessionKey(t.key.clone()))
        .unwrap();
    let path = t.path("workspaces/default");
    let (status, json) = send_json(
        &t.app,
        Method::PUT,
        &path,
        &workspace("default", Some(&t.key)),
    )
    .await;
    assert_eq!(status, StatusCode::CONFLICT, "{json}");
    assert_eq!(code(&json), "not_ingested");
    // No cache dir was made by the PUT.
    assert!(!t.cache_dir().join("sessions").join(&t.key).exists());
}

#[tokio::test]
async fn templates_lists_valid_files_only() {
    let templates = tempfile::tempdir().unwrap();
    std::fs::write(
        templates.path().join("b.json"),
        b"{\"workspace_version\": 1, \"name\": ",
    )
    .unwrap();
    std::fs::write(
        templates.path().join("a.json"),
        serde_json::to_vec(&workspace("a", None)).unwrap(),
    )
    .unwrap();
    std::fs::write(
        templates.path().join("c.json"),
        serde_json::to_vec(&json!({"workspace_version": 2, "name": "c"})).unwrap(),
    )
    .unwrap();
    std::fs::write(templates.path().join("notes.txt"), b"not a template").unwrap();
    let dir = templates.path().to_path_buf();
    let t = served_session_with(10.0, Vec::new(), Vec::new(), move |c| c.templates_dir = dir);
    let (status, json) = get(&t.app, "/api/v1/templates").await;
    assert_eq!(status, StatusCode::OK, "{json}");
    assert_eq!(json, json!([at_revision(&workspace("a", None), 0)]));

    let missing = templates.path().join("missing");
    let t = served_session_with(10.0, Vec::new(), Vec::new(), move |c| {
        c.templates_dir = missing
    });
    let (status, json) = get(&t.app, "/api/v1/templates").await;
    assert_eq!(status, StatusCode::OK, "{json}");
    assert_eq!(json, json!([]));
}

#[tokio::test]
async fn templates_are_sorted_by_file_name() {
    let templates = tempfile::tempdir().unwrap();
    for name in ["zeta", "alpha", "mid"] {
        std::fs::write(
            templates.path().join(format!("{name}.json")),
            serde_json::to_vec(&workspace(name, None)).unwrap(),
        )
        .unwrap();
    }
    let dir = templates.path().to_path_buf();
    let t = served_session_with(10.0, Vec::new(), Vec::new(), move |c| c.templates_dir = dir);
    let (_, json) = get(&t.app, "/api/v1/templates").await;
    let names: Vec<&str> = json
        .as_array()
        .unwrap()
        .iter()
        .map(|w| w["name"].as_str().unwrap())
        .collect();
    assert_eq!(names, ["alpha", "mid", "zeta"]);
}

/// The text the server logs while `f` runs (fmt layer, no colors), on this thread only.
async fn logged<F: std::future::Future>(f: F) -> (F::Output, String) {
    use std::sync::{Arc, Mutex};
    #[derive(Clone)]
    struct Capture(Arc<Mutex<Vec<u8>>>);
    impl std::io::Write for Capture {
        fn write(&mut self, buf: &[u8]) -> std::io::Result<usize> {
            self.0.lock().unwrap().extend_from_slice(buf);
            Ok(buf.len())
        }
        fn flush(&mut self) -> std::io::Result<()> {
            Ok(())
        }
    }
    let capture = Capture(Arc::new(Mutex::new(Vec::new())));
    let writer = capture.clone();
    let subscriber = tracing_subscriber::fmt()
        .with_ansi(false)
        .with_writer(move || writer.clone())
        .finish();
    let guard = tracing::subscriber::set_default(subscriber);
    let out = f.await;
    drop(guard);
    let text = String::from_utf8(capture.0.lock().unwrap().clone()).unwrap();
    (out, text)
}

#[tokio::test]
async fn failed_workspace_read_is_logged_without_a_path_in_the_answer() {
    let t = served();
    let dir = t
        .cache_dir()
        .join("sessions")
        .join(&t.key)
        .join("workspaces");
    // A directory where the file should be: reading it fails with an error other than NotFound.
    std::fs::create_dir_all(dir.join("default.json")).unwrap();
    let path = t.path("workspaces/default");
    let ((status, json), log) = logged(get(&t.app, &path)).await;
    assert_eq!(status, StatusCode::INTERNAL_SERVER_ERROR, "{json}");
    assert_eq!(code(&json), "internal");
    let cache = t.cache_dir().display().to_string();
    assert!(
        !json.to_string().contains(&cache),
        "path sent to the client: {json}"
    );
    assert!(!json.to_string().contains("default.json"), "{json}");
    // The log has the request, the code and the detail with the path.
    assert!(log.contains("ERROR"), "{log}");
    assert!(log.contains("GET"), "{log}");
    assert!(log.contains(&path), "{log}");
    assert!(log.contains("internal"), "{log}");
    assert!(log.contains(&cache), "{log}");
}

#[tokio::test]
async fn failed_workspace_save_is_logged() {
    let t = served();
    let session = t.cache_dir().join("sessions").join(&t.key);
    // A file where the workspaces dir should be: the save cannot create it.
    std::fs::write(session.join("workspaces"), b"").unwrap();
    let path = t.path("workspaces/default");
    let ws = workspace("default", Some(&t.key));
    let ((status, json), log) = logged(send_json(&t.app, Method::PUT, &path, &ws)).await;
    assert_eq!(status, StatusCode::INTERNAL_SERVER_ERROR, "{json}");
    assert_eq!(code(&json), "internal");
    assert!(log.contains("PUT"), "{log}");
    assert!(log.contains(&path), "{log}");
    assert!(log.contains("internal"), "{log}");
    assert!(log.contains(&t.cache_dir().display().to_string()), "{log}");
}

/// A PUT of the workspace "default" whose JSON body is padded with spaces to `len` bytes.
async fn put_padded(t: &TestApp, len: usize) -> StatusCode {
    use axum::body::Body;
    use axum::http::{Request, header};
    use tower::ServiceExt;
    let mut body = workspace("default", Some(&t.key)).to_string().into_bytes();
    assert!(body.len() <= len);
    body.resize(len, b' ');
    let request = Request::builder()
        .method(Method::PUT)
        .uri(t.path("workspaces/default"))
        .header(header::CONTENT_TYPE, "application/json")
        .body(Body::from(body))
        .unwrap();
    t.app.clone().oneshot(request).await.unwrap().status()
}

#[tokio::test]
async fn request_bodies_are_limited_to_max_body_bytes() {
    // The web UI's import takes files up to this size (MAX_IMPORT_BYTES, final review m2).
    assert_eq!(rde_server::MAX_BODY_BYTES, 2 * 1024 * 1024);
    let t = served();
    assert_eq!(
        put_padded(&t, rde_server::MAX_BODY_BYTES).await,
        StatusCode::OK
    );
    assert_eq!(
        put_padded(&t, rde_server::MAX_BODY_BYTES + 1).await,
        StatusCode::PAYLOAD_TOO_LARGE
    );
}
