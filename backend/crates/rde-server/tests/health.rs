use std::path::{Path, PathBuf};

use axum::body::Body;
use axum::http::{Method, Request, Response, StatusCode, header};
use http_body_util::BodyExt;
use rde_server::config::{Config, Profile};
use rde_server::{AppState, router};
use tower::ServiceExt;

/// A state with temp data and cache dirs (kept alive by the guard) and the repository schemas.
struct TestState {
    _dirs: (tempfile::TempDir, tempfile::TempDir),
    state: AppState,
}

fn state_with(static_dir: Option<PathBuf>, allowed_hosts: Vec<String>) -> TestState {
    let data = tempfile::tempdir().unwrap();
    let cache = tempfile::tempdir().unwrap();
    let schemas_dir = Path::new(env!("CARGO_MANIFEST_DIR")).join("../../../schemas");
    let state = AppState::new(Config {
        static_dir,
        data_dir: data.path().to_path_buf(),
        cache_dir: cache.path().to_path_buf(),
        schemas_dir,
        allowed_hosts,
        ..Config::defaults(Profile::Default)
    })
    .unwrap();
    TestState {
        _dirs: (data, cache),
        state,
    }
}

fn api_only() -> TestState {
    state_with(None, Vec::new())
}

async fn request(
    state: &TestState,
    method: Method,
    path: &str,
    host: Option<&str>,
) -> Response<Body> {
    let mut builder = Request::builder().method(method).uri(path);
    if let Some(host) = host {
        builder = builder.header(header::HOST, host);
    }
    let request = builder.body(Body::empty()).unwrap();
    router(state.state.clone()).oneshot(request).await.unwrap()
}

async fn get(state: TestState, path: &str) -> Response<Body> {
    request(&state, Method::GET, path, None).await
}

async fn body_bytes(response: Response<Body>) -> Vec<u8> {
    response
        .into_body()
        .collect()
        .await
        .unwrap()
        .to_bytes()
        .to_vec()
}

fn content_type(response: &Response<Body>) -> String {
    response.headers()[header::CONTENT_TYPE]
        .to_str()
        .unwrap()
        .to_owned()
}

fn static_dir() -> tempfile::TempDir {
    let dir = tempfile::tempdir().unwrap();
    std::fs::write(dir.path().join("index.html"), "<html>rde</html>").unwrap();
    std::fs::create_dir(dir.path().join("assets")).unwrap();
    std::fs::write(dir.path().join("assets/app.js"), "console.log(1);").unwrap();
    dir
}

fn with_static(dir: &tempfile::TempDir) -> TestState {
    state_with(Some(dir.path().to_path_buf()), Vec::new())
}

#[tokio::test]
async fn health_returns_ok_and_version() {
    let state = api_only();
    let data_dir = state.state.config.data_dir.to_str().unwrap().to_owned();
    let response = get(state, "/api/v1/health").await;
    assert_eq!(response.status(), StatusCode::OK);
    let json: serde_json::Value = serde_json::from_slice(&body_bytes(response).await).unwrap();
    assert_eq!(
        json,
        serde_json::json!({"status": "ok", "version": env!("CARGO_PKG_VERSION"), "data_dir": data_dir})
    );
}

#[tokio::test]
async fn static_index_served_at_root() {
    let dir = static_dir();
    let response = get(with_static(&dir), "/").await;
    assert_eq!(response.status(), StatusCode::OK);
    assert!(content_type(&response).starts_with("text/html"));
    assert_eq!(body_bytes(response).await, b"<html>rde</html>");
}

#[tokio::test]
async fn asset_served_with_its_type() {
    let dir = static_dir();
    let response = get(with_static(&dir), "/assets/app.js").await;
    assert_eq!(response.status(), StatusCode::OK);
    assert!(content_type(&response).contains("javascript"));
}

#[tokio::test]
async fn unknown_client_route_falls_back_to_index() {
    let dir = static_dir();
    let response = get(with_static(&dir), "/sessions/abc").await;
    assert_eq!(response.status(), StatusCode::OK);
    assert_eq!(body_bytes(response).await, b"<html>rde</html>");
}

async fn assert_json_not_found(response: Response<Body>) {
    assert_eq!(response.status(), StatusCode::NOT_FOUND);
    let json: serde_json::Value = serde_json::from_slice(&body_bytes(response).await).unwrap();
    assert_eq!(json["error"]["code"], "not_found");
}

#[tokio::test]
async fn unknown_api_route_is_json_404() {
    let dir = static_dir();
    assert_json_not_found(get(with_static(&dir), "/api/v1/nope").await).await;
}

#[tokio::test]
async fn no_static_dir_means_api_only() {
    assert_json_not_found(get(api_only(), "/").await).await;
}

#[tokio::test]
async fn bare_api_slash_is_json_404() {
    let dir = static_dir();
    assert_json_not_found(get(with_static(&dir), "/api/").await).await;
    assert_json_not_found(get(with_static(&dir), "/api").await).await;
}

#[tokio::test]
async fn missing_asset_is_404_not_index() {
    let dir = static_dir();
    let response = get(with_static(&dir), "/assets/old-hash.js").await;
    assert_eq!(response.status(), StatusCode::NOT_FOUND);
    assert!(
        !String::from_utf8_lossy(&body_bytes(response).await).contains("<html>"),
        "a stale asset must not get index.html"
    );
}

#[tokio::test]
async fn method_not_allowed_is_json() {
    let state = api_only();
    let response = request(&state, Method::POST, "/api/v1/health", None).await;
    assert_eq!(response.status(), StatusCode::METHOD_NOT_ALLOWED);
    assert!(content_type(&response).starts_with("application/json"));
    let json: serde_json::Value = serde_json::from_slice(&body_bytes(response).await).unwrap();
    assert_eq!(json["error"]["code"], "method_not_allowed");
    assert!(json["error"]["message"].is_string());
}

async fn health_status(state: &TestState, host: Option<&str>) -> (StatusCode, serde_json::Value) {
    let response = request(state, Method::GET, "/api/v1/health", host).await;
    let status = response.status();
    let json = serde_json::from_slice(&body_bytes(response).await).unwrap();
    (status, json)
}

#[tokio::test]
async fn host_allowlist() {
    let state = api_only();
    for host in [
        Some("localhost:8080"),
        Some("127.0.0.1"),
        Some("[::1]:5173"),
        None,
    ] {
        let (status, json) = health_status(&state, host).await;
        assert_eq!(status, StatusCode::OK, "{host:?}: {json}");
    }
    for host in ["evil.example:8080", "192.0.2.5:8080", "app:8080"] {
        let (status, json) = health_status(&state, Some(host)).await;
        assert_eq!(status, StatusCode::FORBIDDEN, "{host}: {json}");
        assert_eq!(json["error"]["code"], "forbidden_host", "{host}");
    }
    let with_app = state_with(None, vec!["app".to_owned()]);
    let (status, json) = health_status(&with_app, Some("app:8080")).await;
    assert_eq!(status, StatusCode::OK, "{json}");
}

#[test]
fn version_prints_duckdb() {
    let output = std::process::Command::new(env!("CARGO_BIN_EXE_rde-server"))
        .arg("--version")
        .output()
        .unwrap();
    assert!(output.status.success(), "{output:?}");
    let text = String::from_utf8(output.stdout).unwrap();
    let line = text.lines().next().unwrap_or_default();
    let mut words = line.split(' ');
    assert_eq!(words.next(), Some("rde-server"), "{line}");
    assert!(words.next().is_some_and(|v| !v.is_empty()), "{line}");
    assert_eq!(words.next(), Some("duckdb"), "{line}");
    assert!(words.next().is_some_and(|v| v.starts_with('v')), "{line}");
}
