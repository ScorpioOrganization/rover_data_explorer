use axum::body::Body;
use axum::http::{Request, Response, StatusCode, header};
use http_body_util::BodyExt;
use rde_server::{AppState, router};
use tower::ServiceExt;

async fn get(state: AppState, path: &str) -> Response<Body> {
    let request = Request::builder().uri(path).body(Body::empty()).unwrap();
    router(state).oneshot(request).await.unwrap()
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

fn with_static(dir: &tempfile::TempDir) -> AppState {
    AppState {
        static_dir: Some(dir.path().to_path_buf()),
    }
}

#[tokio::test]
async fn health_returns_ok_and_version() {
    let response = get(AppState { static_dir: None }, "/api/v1/health").await;
    assert_eq!(response.status(), StatusCode::OK);
    let json: serde_json::Value = serde_json::from_slice(&body_bytes(response).await).unwrap();
    assert_eq!(
        json,
        serde_json::json!({"status": "ok", "version": env!("CARGO_PKG_VERSION")})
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
    assert_json_not_found(get(AppState { static_dir: None }, "/").await).await;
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
