mod common;

use std::net::SocketAddr;
use std::time::Duration;

use axum::Router;
use axum::http::StatusCode;
use common::*;
use futures_util::StreamExt;
use rde_server::config::Config;
use rde_server::{AppState, router};
use serde_json::Value;
use tokio::net::TcpListener;
use tokio_tungstenite::tungstenite::Message;

type Client =
    tokio_tungstenite::WebSocketStream<tokio_tungstenite::MaybeTlsStream<tokio::net::TcpStream>>;

/// A server on a free port of 127.0.0.1 (no graceful shutdown; it ends with the test runtime).
async fn serve(state: AppState) -> SocketAddr {
    let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
    let addr = listener.local_addr().unwrap();
    tokio::spawn(async move {
        axum::serve(listener, router(state)).await.unwrap();
    });
    addr
}

async fn connect(addr: SocketAddr) -> Client {
    let (client, _) = tokio_tungstenite::connect_async(format!("ws://{addr}/api/v1/events"))
        .await
        .unwrap();
    client
}

/// The next event message as JSON (10 s at most per message).
async fn next_event(client: &mut Client) -> Value {
    loop {
        let message = tokio::time::timeout(Duration::from_secs(10), client.next())
            .await
            .expect("no event within 10 s")
            .expect("socket closed")
            .unwrap();
        match message {
            Message::Text(text) => return serde_json::from_str(&text).unwrap(),
            Message::Ping(_) | Message::Pong(_) => {}
            other => panic!("unexpected message {other:?}"),
        }
    }
}

/// Every event until each key of `keys` has sent `finished`.
async fn events_until_finished(client: &mut Client, keys: &[&str]) -> Vec<Value> {
    let mut events = Vec::new();
    let mut open: Vec<&str> = keys.to_vec();
    while !open.is_empty() {
        let event = next_event(client).await;
        if event["event"]["type"] == "finished" {
            open.retain(|k| event["session_key"] != *k);
        }
        events.push(event);
    }
    events
}

async fn submit(app: &Router, key: &str) {
    let (status, body) = post(app, &format!("/api/v1/sessions/{key}/ingest")).await;
    assert_eq!(status, StatusCode::ACCEPTED, "{body}");
    assert!(body.is_null(), "202 has an empty body: {body}");
}

fn event_type(event: &Value) -> &str {
    event["event"]["type"].as_str().unwrap()
}

#[tokio::test]
async fn events_websocket_sequence() {
    let (_cache, state, app) = app(&case("v3_basic"));
    let key = only_key(&app).await;
    let addr = serve(state).await;
    let mut client = connect(addr).await;
    submit(&app, &key).await;
    let events = events_until_finished(&mut client, &[key.as_str()]).await;
    for event in &events {
        assert_eq!(event["session_key"], key.as_str(), "{event}");
    }
    let entries = only_entries("v3_basic");
    let main: Vec<&Value> = events
        .iter()
        .filter(|e| matches!(event_type(e), "started" | "entry_done" | "finished"))
        .collect();
    assert_eq!(event_type(main[0]), "started");
    assert!(main[0]["event"]["entries"].is_number(), "{}", main[0]);
    let done: Vec<&&Value> = main
        .iter()
        .filter(|e| event_type(e) == "entry_done")
        .collect();
    assert_eq!(done.len(), entries);
    assert_eq!(main.len(), entries + 2);
    let last = main.last().unwrap();
    assert_eq!(event_type(last), "finished");
    assert_eq!(last["event"]["ok"], true);
}

/// Number of entries of the only session of a case.
fn only_entries(case_name: &str) -> usize {
    expected(case_name)["sessions"]
        .as_object()
        .unwrap()
        .values()
        .next()
        .unwrap()["entries"]
        .as_object()
        .unwrap()
        .len()
}

const SMALL: &str = "00000000000000000000_2026-11-29_10_00_00";
const LARGE: &str = "00000000000000000001_2026-11-29_10_00_00";

/// A data dir with `v3_basic` (as `SMALL`) and the larger `timing` session (as `LARGE`), and a
/// state with a single ingest permit.
fn two_sessions() -> (tempfile::TempDir, tempfile::TempDir, AppState, Router) {
    let data = tempfile::tempdir().unwrap();
    copy_tree(&case("v3_basic").join(SMALL), &data.path().join(SMALL));
    copy_tree(&case("timing").join(SMALL), &data.path().join(LARGE));
    let cache = tempfile::tempdir().unwrap();
    let state = AppState::new(Config {
        max_parallel_ingests: 1,
        ..config(data.path(), cache.path())
    })
    .unwrap();
    let app = router(state.clone());
    (data, cache, state, app)
}

#[tokio::test]
async fn ingest_twice_is_idempotent() {
    let (_data, _cache, state, app) = two_sessions();
    let small = key_of(&app, SMALL).await;
    let large = key_of(&app, LARGE).await;
    let addr = serve(state).await;
    let mut client = connect(addr).await;
    submit(&app, &large).await;
    submit(&app, &small).await;
    submit(&app, &small).await;
    let events = events_until_finished(&mut client, &[small.as_str(), large.as_str()]).await;
    let started = events
        .iter()
        .filter(|e| e["session_key"] == small.as_str() && event_type(e) == "started")
        .count();
    assert_eq!(started, 1, "{events:?}");
}

#[tokio::test]
async fn max_parallel_ingests_respected() {
    let (_data, _cache, state, app) = two_sessions();
    let small = key_of(&app, SMALL).await;
    let large = key_of(&app, LARGE).await;
    let addr = serve(state).await;
    let mut client = connect(addr).await;
    submit(&app, &large).await;
    submit(&app, &small).await;
    let events = events_until_finished(&mut client, &[small.as_str(), large.as_str()]).await;
    let position = |key: &str, ty: &str| {
        events
            .iter()
            .position(|e| e["session_key"] == key && event_type(e) == ty)
            .unwrap_or_else(|| panic!("no {ty} of {key}: {events:?}"))
    };
    assert!(position(&large, "finished") < position(&small, "started"));
}

#[tokio::test]
async fn events_websocket_closes_on_shutdown() {
    let (_cache, state, _app) = app(&case("v3_basic"));
    let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
    let addr = listener.local_addr().unwrap();
    let (stop_tx, stop_rx) = tokio::sync::oneshot::channel::<()>();
    let server = tokio::spawn(
        axum::serve(listener, router(state.clone()))
            .with_graceful_shutdown(async move {
                let _ = stop_rx.await;
            })
            .into_future(),
    );
    let mut client = connect(addr).await;

    state.shutdown();
    stop_tx.send(()).unwrap();

    let message = tokio::time::timeout(Duration::from_secs(5), client.next())
        .await
        .expect("no close frame within 5 s");
    assert!(
        matches!(message, Some(Ok(Message::Close(_)))),
        "expected a close frame, got {message:?}"
    );
    // Let the client answer the close handshake, as a browser does.
    while let Ok(Some(Ok(_))) =
        tokio::time::timeout(Duration::from_millis(100), client.next()).await
    {}
    tokio::time::timeout(Duration::from_secs(5), server)
        .await
        .expect("server did not stop within 5 s")
        .unwrap()
        .unwrap();
}

#[tokio::test]
async fn cross_origin_websocket_refused() {
    use tokio_tungstenite::tungstenite::client::IntoClientRequest;

    let (_cache, state, _app) = app(&case("v3_basic"));
    let addr = serve(state).await;
    let request_with = |origin: &str| {
        let mut request = format!("ws://{addr}/api/v1/events")
            .into_client_request()
            .unwrap();
        request
            .headers_mut()
            .insert("origin", origin.parse().unwrap());
        request
    };
    for origin in ["http://evil.example", "null"] {
        let error = tokio_tungstenite::connect_async(request_with(origin))
            .await
            .expect_err(origin);
        match error {
            tokio_tungstenite::tungstenite::Error::Http(response) => {
                assert_eq!(response.status(), StatusCode::FORBIDDEN, "{origin}");
            }
            other => panic!("{origin}: expected HTTP 403, got {other:?}"),
        }
    }
    // Same origin, and the Vite dev server's origin, connect.
    for origin in [format!("http://{addr}"), "http://localhost:5173".to_owned()] {
        tokio_tungstenite::connect_async(request_with(&origin))
            .await
            .unwrap_or_else(|e| panic!("{origin}: {e}"));
    }
}

/// A temp data dir with a copy of the `v3_basic` session.
fn copied_v3_basic() -> tempfile::TempDir {
    let data = tempfile::tempdir().unwrap();
    copy_tree(&case("v3_basic").join(SMALL), &data.path().join(SMALL));
    data
}

/// The events that arrive within `wait` (none is fine).
async fn events_within(client: &mut Client, wait: Duration) -> Vec<Value> {
    let mut events = Vec::new();
    while let Ok(Some(Ok(message))) = tokio::time::timeout(wait, client.next()).await {
        if let Message::Text(text) = message {
            events.push(serde_json::from_str(&text).unwrap());
        }
    }
    events
}

#[tokio::test]
async fn events_carry_the_posted_key_when_files_changed() {
    let data = copied_v3_basic();
    let (_cache, state, app) = app(data.path());
    let key = only_key(&app).await;
    // The session changes after the list was read (still being copied, say): the ingest computes
    // another key, but the client follows the one it posted.
    std::fs::write(data.path().join(SMALL).join("late_file.txt"), b"late").unwrap();
    let addr = serve(state).await;
    let mut client = connect(addr).await;
    submit(&app, &key).await;
    let mut events = events_until_finished(&mut client, &[key.as_str()]).await;
    events.extend(events_within(&mut client, Duration::from_millis(500)).await);
    for event in &events {
        assert_eq!(event["session_key"], key.as_str(), "{event}");
    }
    let count = |ty: &str| events.iter().filter(|e| event_type(e) == ty).count();
    assert_eq!(count("started"), 1, "{events:?}");
    assert_eq!(count("finished"), 1, "{events:?}");
    assert_eq!(events.last().unwrap()["event"]["ok"], true, "{events:?}");
}

#[tokio::test]
async fn vanished_session_ends_with_one_finished() {
    let data = copied_v3_basic();
    let (_cache, state, app) = app(data.path());
    let key = only_key(&app).await;
    // Gone after the list was read: the key is still in the index, the ingest cannot run.
    std::fs::remove_dir_all(data.path().join(SMALL)).unwrap();
    let addr = serve(state).await;
    let mut client = connect(addr).await;
    submit(&app, &key).await;
    let mut events = events_until_finished(&mut client, &[key.as_str()]).await;
    events.extend(events_within(&mut client, Duration::from_millis(500)).await);
    assert_eq!(events.len(), 1, "{events:?}");
    assert_eq!(events[0]["session_key"], key.as_str());
    assert_eq!(event_type(&events[0]), "finished");
    assert_eq!(events[0]["event"]["ok"], false);
}

#[tokio::test]
async fn lagged_client_is_closed() {
    let (_cache, state, _app) = app(&case("v3_basic"));
    let addr = serve(state.clone()).await;
    let mut client = connect(addr).await;
    // Let the server task subscribe and wait, then overrun its queue without yielding to it.
    tokio::time::sleep(Duration::from_millis(100)).await;
    for i in 0..5000 {
        let _ = state.events.send(rde_model::api::EventMessage {
            session_key: rde_model::ingest_types::SessionKey(format!("k-{i}")),
            event: rde_model::ingest_types::IngestEvent::Progress { fraction: 0.5 },
        });
    }
    let close = loop {
        let message = tokio::time::timeout(Duration::from_secs(5), client.next())
            .await
            .expect("no close frame within 5 s");
        match message {
            Some(Ok(Message::Close(frame))) => break frame,
            Some(Ok(_)) => {}
            other => panic!("expected a close frame, got {other:?}"),
        }
    };
    let frame = close.expect("a close frame with a code");
    assert_eq!(u16::from(frame.code), 1013);
    assert_eq!(frame.reason.as_str(), "lagged");
}
