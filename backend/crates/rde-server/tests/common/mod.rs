//! Helpers shared by the API tests: configs over temp dirs, requests through `oneshot`, polling.

#![allow(dead_code)] // each test binary uses a part of the helpers

use std::path::{Path, PathBuf};
use std::time::Duration;

use axum::Router;
use axum::body::Body;
use axum::http::{Method, Request, Response, StatusCode, header};
use http_body_util::BodyExt;
use rde_fixtures::{Compression, EntrySpec, FormatVersion, write_entry};
use rde_ingest::SessionKey;
use rde_query::test_support::{EventRow, S0, TopicSpec, build_session_in};
use rde_server::config::{Config, Profile};
use rde_server::{AppState, router};
use serde_json::Value;
use tower::ServiceExt;

/// The repository root.
pub fn repo() -> PathBuf {
    Path::new(env!("CARGO_MANIFEST_DIR")).join("../../..")
}

/// `fixtures/generated/<case>`.
pub fn case(name: &str) -> PathBuf {
    repo().join("fixtures/generated").join(name)
}

/// `fixtures/generated`, a data dir with every case.
pub fn generated() -> PathBuf {
    repo().join("fixtures/generated")
}

/// `fixtures/generated/<case>.expected.json`.
pub fn expected(name: &str) -> Value {
    let path = repo()
        .join("fixtures/generated")
        .join(format!("{name}.expected.json"));
    serde_json::from_slice(&std::fs::read(path).unwrap()).unwrap()
}

/// A config over `data_dir` and `cache_dir`, API only, the repository schemas, 2 ingest threads.
pub fn config(data_dir: &Path, cache_dir: &Path) -> Config {
    Config {
        data_dir: data_dir.to_path_buf(),
        cache_dir: cache_dir.to_path_buf(),
        static_dir: None,
        schemas_dir: repo().join("schemas"),
        sample_dir: None,
        ingest_threads: 2,
        ..Config::defaults(Profile::Default)
    }
}

/// `config` with a templates dir and a sample dir. The cache dir is a placeholder, `app_with`
/// replaces it.
pub fn test_config(data_dir: &Path, templates_dir: &Path, sample_dir: Option<&Path>) -> Config {
    Config {
        templates_dir: templates_dir.to_path_buf(),
        sample_dir: sample_dir.map(Path::to_path_buf),
        ..config(data_dir, Path::new(""))
    }
}

/// State and router over `data_dir` with a fresh cache dir (kept alive by the returned guard).
pub fn app(data_dir: &Path) -> (tempfile::TempDir, AppState, Router) {
    app_with(config(data_dir, Path::new("")))
}

/// `app` with a given config; its cache dir is replaced by a fresh one.
pub fn app_with(mut config: Config) -> (tempfile::TempDir, AppState, Router) {
    let cache = tempfile::tempdir().unwrap();
    config.cache_dir = cache.path().to_path_buf();
    let state = AppState::new(config).unwrap();
    let app = router(state.clone());
    (cache, state, app)
}

/// Sends a request and returns the status and the body as JSON (`Null` for an empty body).
pub async fn send(app: &Router, method: Method, path: &str) -> (StatusCode, Value) {
    send_with(app, method, path, &[]).await
}

/// `send` with extra request headers.
pub async fn send_with(
    app: &Router,
    method: Method,
    path: &str,
    headers: &[(&str, &str)],
) -> (StatusCode, Value) {
    let mut builder = Request::builder().method(method).uri(path);
    for (name, value) in headers {
        builder = builder.header(*name, *value);
    }
    let request = builder.body(Body::empty()).unwrap();
    let response = app.clone().oneshot(request).await.unwrap();
    let status = response.status();
    let bytes = response.into_body().collect().await.unwrap().to_bytes();
    let json = if bytes.is_empty() {
        Value::Null
    } else {
        serde_json::from_slice(&bytes)
            .unwrap_or_else(|e| panic!("body of {path} is no JSON ({e}): {bytes:?}"))
    };
    (status, json)
}

pub async fn get(app: &Router, path: &str) -> (StatusCode, Value) {
    send(app, Method::GET, path).await
}

pub async fn post(app: &Router, path: &str) -> (StatusCode, Value) {
    send(app, Method::POST, path).await
}

/// The session list.
pub async fn sessions(app: &Router) -> Vec<Value> {
    let (status, json) = get(app, "/api/v1/sessions").await;
    assert_eq!(status, StatusCode::OK, "{json}");
    json.as_array().unwrap().clone()
}

/// The key of the only session of the list.
pub async fn only_key(app: &Router) -> String {
    let list = sessions(app).await;
    assert_eq!(list.len(), 1, "{list:?}");
    list[0]["key"].as_str().unwrap().to_owned()
}

/// The key of the session at `relative_path`.
pub async fn key_of(app: &Router, relative_path: &str) -> String {
    sessions(app)
        .await
        .iter()
        .find(|s| s["relative_path"] == relative_path)
        .unwrap_or_else(|| panic!("no session {relative_path}"))["key"]
        .as_str()
        .unwrap()
        .to_owned()
}

/// Polls the session list until the session `key` has status `ingested` (10 s at most) and
/// returns its summary.
pub async fn wait_ingested(app: &Router, key: &str) -> Value {
    let deadline = tokio::time::Instant::now() + Duration::from_secs(10);
    loop {
        let list = sessions(app).await;
        let summary = list.iter().find(|s| s["key"] == key).cloned();
        if let Some(summary) = &summary
            && summary["status"]["type"] == "ingested"
        {
            return summary.clone();
        }
        assert!(
            tokio::time::Instant::now() < deadline,
            "{key} not ingested within 10 s: {summary:?}"
        );
        tokio::time::sleep(Duration::from_millis(50)).await;
    }
}

/// POSTs the ingest of `key` and waits until it is ingested.
pub async fn ingest(app: &Router, key: &str) -> Value {
    let (status, body) = post(app, &format!("/api/v1/sessions/{key}/ingest")).await;
    assert_eq!(status, StatusCode::ACCEPTED, "{body}");
    wait_ingested(app, key).await
}

/// Copies the directory tree `from` to `to`.
pub fn copy_tree(from: &Path, to: &Path) {
    std::fs::create_dir_all(to).unwrap();
    for item in std::fs::read_dir(from).unwrap() {
        let item = item.unwrap();
        let target = to.join(item.file_name());
        if item.file_type().unwrap().is_dir() {
            copy_tree(&item.path(), &target);
        } else {
            std::fs::copy(item.path(), &target).unwrap();
        }
    }
}

/// Name of the session `served_session` writes.
pub const SERVED_NAME: &str = "00000000000000000000_2026-11-29_10_00_00";

/// A served session: its data and cache dirs (removed on drop), the state, the router and the
/// key of the session.
pub struct TestApp {
    /// The data dir and the cache dir.
    pub dirs: (tempfile::TempDir, tempfile::TempDir),
    pub state: AppState,
    pub app: Router,
    pub key: String,
}

impl TestApp {
    pub fn data_dir(&self) -> &Path {
        self.dirs.0.path()
    }

    pub fn cache_dir(&self) -> &Path {
        self.dirs.1.path()
    }

    /// `/api/v1/sessions/<key>/<rest>`.
    pub fn path(&self, rest: &str) -> String {
        format!("/api/v1/sessions/{}/{rest}", self.key)
    }
}

/// A source session `<data>/SERVED_NAME/` with one header only `robot_pose.yaml` (v3, no
/// records), its key from the real fingerprint, and a hand made cache of that key built from
/// `topics` and `events` (`rde_query::test_support::build_session_in`). The session index is
/// built, so `IngestQueue::submit` finds the key.
pub fn served_session(end_s: f64, topics: Vec<TopicSpec>, events: Vec<EventRow>) -> TestApp {
    served_session_with(end_s, topics, events, |_| {})
}

/// `served_session` with a change of the config before the state is built.
pub fn served_session_with(
    end_s: f64,
    topics: Vec<TopicSpec>,
    events: Vec<EventRow>,
    change: impl FnOnce(&mut Config),
) -> TestApp {
    let data = tempfile::tempdir().unwrap();
    let cache = tempfile::tempdir().unwrap();
    let dir = data.path().join(SERVED_NAME);
    let spec = EntrySpec {
        name: "robot_pose".to_owned(),
        version: FormatVersion::V3,
        type_name: Some("geometry_msgs/PoseStamped".to_owned()),
        start_ns: S0,
        compression: Compression::Plain,
        last_only: false,
    };
    write_entry(&dir, &spec, &[], true).unwrap();
    let source = rde_formats::open_source(&dir).unwrap();
    let key = SessionKey::new(
        SERVED_NAME,
        &rde_ingest::fingerprint(source.as_ref()).unwrap(),
    );
    build_session_in(cache.path(), &key, SERVED_NAME, end_s, topics, events);
    let mut config = config(data.path(), cache.path());
    change(&mut config);
    let state = AppState::new(config).unwrap();
    state.sessions.rebuild(data.path(), None).unwrap();
    let app = router(state.clone());
    TestApp {
        dirs: (data, cache),
        state,
        app,
        key: key.0,
    }
}

/// One more session like `served_session` in the dirs of `t`, named `name` (a session folder
/// name of the data dir); the index is rebuilt. Returns its key.
pub fn add_served_session(
    t: &TestApp,
    name: &str,
    end_s: f64,
    topics: Vec<TopicSpec>,
    events: Vec<EventRow>,
) -> String {
    let dir = t.data_dir().join(name);
    let spec = EntrySpec {
        name: "robot_pose".to_owned(),
        version: FormatVersion::V3,
        type_name: Some("geometry_msgs/PoseStamped".to_owned()),
        start_ns: S0,
        compression: Compression::Plain,
        last_only: false,
    };
    write_entry(&dir, &spec, &[], true).unwrap();
    let source = rde_formats::open_source(&dir).unwrap();
    let key = SessionKey::new(name, &rde_ingest::fingerprint(source.as_ref()).unwrap());
    build_session_in(t.cache_dir(), &key, name, end_s, topics, events);
    t.state.sessions.rebuild(t.data_dir(), None).unwrap();
    key.0
}

/// Sends a request with an optional JSON body and returns the whole response.
pub async fn request(
    app: &Router,
    method: Method,
    path: &str,
    body: Option<&Value>,
) -> Response<Body> {
    let builder = Request::builder().method(method).uri(path);
    let request = match body {
        Some(json) => builder
            .header(header::CONTENT_TYPE, "application/json")
            .body(Body::from(serde_json::to_vec(json).unwrap()))
            .unwrap(),
        None => builder.body(Body::empty()).unwrap(),
    };
    app.clone().oneshot(request).await.unwrap()
}

/// The body of a response.
pub async fn bytes_of(response: Response<Body>) -> Vec<u8> {
    response
        .into_body()
        .collect()
        .await
        .unwrap()
        .to_bytes()
        .to_vec()
}

/// Sends a JSON body and returns the status and the answer as JSON (`Null` for an empty body).
pub async fn send_json(
    app: &Router,
    method: Method,
    path: &str,
    body: &Value,
) -> (StatusCode, Value) {
    let response = request(app, method, path, Some(body)).await;
    let status = response.status();
    let bytes = bytes_of(response).await;
    let json = if bytes.is_empty() {
        Value::Null
    } else {
        serde_json::from_slice(&bytes)
            .unwrap_or_else(|e| panic!("body of {path} is no JSON ({e}): {bytes:?}"))
    };
    (status, json)
}

/// The `error.code` of an error body.
pub fn code(json: &Value) -> &str {
    json["error"]["code"]
        .as_str()
        .unwrap_or_else(|| panic!("no error code in {json}"))
}

/// Polls the queue until no ingest of `key` is queued or running (10 s at most).
pub async fn wait_idle(state: &AppState, key: &str) {
    let key = SessionKey(key.to_owned());
    let deadline = tokio::time::Instant::now() + Duration::from_secs(10);
    while state.queue.progress(&key).is_some() {
        assert!(
            tokio::time::Instant::now() < deadline,
            "ingest of {} still running after 10 s",
            key.0
        );
        tokio::time::sleep(Duration::from_millis(20)).await;
    }
}
