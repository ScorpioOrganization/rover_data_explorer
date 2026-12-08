//! Health with the data dir, cache removal and pool eviction on re-ingest (M2.7).

mod common;

use axum::http::{Method, StatusCode};
use common::*;
use rde_ingest::SessionKey;
use rde_query::test_support::{Col, at, periodic, ts_request};
use serde_json::{Value, json};

fn served() -> TestApp {
    let mut current = periodic("vesc1_current", 1.0);
    current.t_ns = (0..10).map(|i| at(f64::from(i))).collect();
    current.cols = vec![("data", Col::F64(vec![Some(1.0); 10]))];
    served_session(10.0, vec![current], Vec::new())
}

/// A TimeSeries query of vesc1_current.data, which only the hand made cache has (the source has
/// a header only robot_pose).
fn query_body() -> Value {
    serde_json::to_value(ts_request(&["vesc1_current.data"], (0.0, 10.0), 100)).unwrap()
}

async fn query(t: &TestApp) -> (StatusCode, Value) {
    let response = request(&t.app, Method::POST, &t.path("query"), Some(&query_body())).await;
    let status = response.status();
    let bytes = bytes_of(response).await;
    let json = if status == StatusCode::OK {
        Value::Null
    } else {
        serde_json::from_slice(&bytes).unwrap()
    };
    (status, json)
}

#[tokio::test]
async fn health_has_data_dir() {
    let t = served();
    let (status, json) = get(&t.app, "/api/v1/health").await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(
        json,
        json!({
            "status": "ok",
            "version": env!("CARGO_PKG_VERSION"),
            "data_dir": t.data_dir().to_str().unwrap(),
        })
    );
}

#[tokio::test]
async fn delete_cache_removes_session_dir() {
    let t = served();
    // A saved workspace goes with the cache.
    let ws = json!({"workspace_version": 1, "name": "default", "session_key": t.key});
    let (status, json) = send_json(&t.app, Method::PUT, &t.path("workspaces/default"), &ws).await;
    assert_eq!(status, StatusCode::OK, "{json}");
    // An open pool.
    assert_eq!(query(&t).await.0, StatusCode::OK);
    let dir = t.cache_dir().join("sessions").join(&t.key);
    assert!(dir.is_dir());

    let (status, json) = send(&t.app, Method::DELETE, &t.path("cache")).await;
    assert_eq!(status, StatusCode::NO_CONTENT, "{json}");
    assert_eq!(json, Value::Null);
    assert!(!dir.exists());
    let summary = sessions(&t.app).await;
    assert_eq!(summary[0]["status"]["type"], "not_ingested");
    let (status, json) = query(&t).await;
    assert_eq!(status, StatusCode::CONFLICT, "{json}");
    assert_eq!(code(&json), "not_ingested");
    // Removing again is fine.
    assert_eq!(
        send(&t.app, Method::DELETE, &t.path("cache")).await.0,
        StatusCode::NO_CONTENT
    );
}

#[tokio::test]
async fn delete_cache_of_unknown_session_is_404() {
    let t = served();
    let (status, json) = send(
        &t.app,
        Method::DELETE,
        "/api/v1/sessions/nope-000000000000/cache",
    )
    .await;
    assert_eq!(status, StatusCode::NOT_FOUND, "{json}");
    assert_eq!(code(&json), "session_not_found");
}

#[tokio::test]
async fn delete_cache_while_ingesting_is_409() {
    let t = served();
    // The test runtime has one thread: the queued job cannot start before the DELETE is answered.
    t.state
        .queue
        .submit(&t.state, SessionKey(t.key.clone()))
        .unwrap();
    let (status, json) = send(&t.app, Method::DELETE, &t.path("cache")).await;
    assert_eq!(status, StatusCode::CONFLICT, "{json}");
    assert_eq!(code(&json), "ingesting");
    wait_idle(&t.state, &t.key).await;
    assert!(t.cache_dir().join("sessions").join(&t.key).is_dir());
}

#[tokio::test]
async fn reingest_evicts_open_pool() {
    let t = served();
    // The hand made cache has vesc1_current; a pool is open on it.
    assert_eq!(query(&t).await.0, StatusCode::OK);
    let (status, json) = post(&t.app, &t.path("ingest")).await;
    assert_eq!(status, StatusCode::ACCEPTED, "{json}");
    // A query while the ingest runs: the old cache, or (when it ended already) the new one.
    let (status, json) = query(&t).await;
    assert!(
        status == StatusCode::OK || code(&json) == "unknown_entry",
        "{status} {json}"
    );
    wait_idle(&t.state, &t.key).await;
    wait_ingested(&t.app, &t.key).await;
    // The real ingest of the source has robot_pose only: the query sees the new cache.
    let (status, json) = query(&t).await;
    assert_eq!(status, StatusCode::BAD_REQUEST, "{json}");
    assert_eq!(code(&json), "unknown_entry");
}

#[tokio::test]
async fn pool_is_cached_until_evicted() {
    let t = served();
    let key = SessionKey(t.key.clone());
    let pool = t.state.queries.get(&key).await.unwrap();
    let again = t.state.queries.get(&key).await.unwrap();
    assert!(std::sync::Arc::ptr_eq(&pool, &again), "the pool is cached");
    t.state.queries.evict(&key);
    let after = t.state.queries.get(&key).await.unwrap();
    assert!(
        !std::sync::Arc::ptr_eq(&pool, &after),
        "evict drops the pool"
    );
    // The old pool still answers the queries that hold it.
    let rows = pool.with(|q| Ok(q.schema().topics.len())).await.unwrap();
    assert_eq!(rows, 1);
}

#[tokio::test]
async fn failed_status_has_a_code() {
    let t = served();
    let key = SessionKey(t.key.clone());
    t.state.cache.remove(&key).unwrap();
    t.state
        .cache
        .write_failed(&key, "ingest_corrupt", "corrupt robot_pose: bad header")
        .unwrap();
    let list = sessions(&t.app).await;
    assert_eq!(
        list[0]["status"],
        json!({"type": "failed", "code": "ingest_corrupt", "reason": "corrupt robot_pose: bad header"})
    );
    // A record of an older version without a code reads as internal.
    std::fs::write(
        t.cache_dir()
            .join("sessions")
            .join(format!("{}.failed.json", t.key)),
        br#"{"reason": "old"}"#,
    )
    .unwrap();
    let list = sessions(&t.app).await;
    assert_eq!(
        list[0]["status"],
        json!({"type": "failed", "code": "internal", "reason": "old"})
    );
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn aborted_query_returns_its_connection() {
    let t = served();
    let key = SessionKey(t.key.clone());
    let pool = t.state.queries.get(&key).await.unwrap();
    let (done_tx, done_rx) = std::sync::mpsc::channel();
    let slow = std::sync::Arc::clone(&pool);
    let task = tokio::spawn(async move {
        slow.with(move |_| {
            std::thread::sleep(std::time::Duration::from_millis(300));
            let _ = done_tx.send(());
            Ok(())
        })
        .await
    });
    tokio::time::sleep(std::time::Duration::from_millis(50)).await;
    // The request goes away (a fetch abort) while its query runs.
    task.abort();
    tokio::task::spawn_blocking(move || done_rx.recv().unwrap())
        .await
        .unwrap();
    tokio::time::sleep(std::time::Duration::from_millis(50)).await;
    // Every connection is back: pool_size queries at once all get one.
    let mut handles = Vec::new();
    for _ in 0..t.state.config.query_pool_size {
        let pool = std::sync::Arc::clone(&pool);
        handles.push(tokio::spawn(async move {
            pool.with(|q| {
                std::thread::sleep(std::time::Duration::from_millis(200));
                Ok(q.schema().topics.len())
            })
            .await
        }));
    }
    for handle in handles {
        assert_eq!(handle.await.unwrap().unwrap(), 1);
    }
}

#[tokio::test]
async fn same_key_reingest_keeps_saved_workspaces() {
    let t = served();
    let ws = json!({"workspace_version": 1, "name": "default", "session_key": t.key});
    let path = t.path("workspaces/default");
    let (status, json) = send_json(&t.app, Method::PUT, &path, &ws).await;
    assert_eq!(status, StatusCode::OK, "{json}");
    let saved = json;
    let (status, json) = post(&t.app, &t.path("ingest")).await;
    assert_eq!(status, StatusCode::ACCEPTED, "{json}");
    wait_idle(&t.state, &t.key).await;
    wait_ingested(&t.app, &t.key).await;
    // The new cache is in place (robot_pose only) and the workspace came along.
    assert_eq!(query(&t).await.0, StatusCode::BAD_REQUEST);
    let (status, json) = get(&t.app, &path).await;
    assert_eq!(status, StatusCode::OK, "{json}");
    assert_eq!(json, saved);
}

#[tokio::test]
async fn workspace_put_while_ingesting_is_409() {
    let t = served();
    // The test runtime has one thread: the queued job cannot start before the PUT is answered.
    t.state
        .queue
        .submit(&t.state, SessionKey(t.key.clone()))
        .unwrap();
    let ws = json!({"workspace_version": 1, "name": "default", "session_key": t.key});
    let (status, json) = send_json(&t.app, Method::PUT, &t.path("workspaces/default"), &ws).await;
    assert_eq!(status, StatusCode::CONFLICT, "{json}");
    assert_eq!(code(&json), "ingesting");
    wait_idle(&t.state, &t.key).await;
}

#[tokio::test]
async fn mutating_routes_refuse_an_outside_origin() {
    let t = served();
    let origin = [("origin", "http://evil.example")];
    for (method, rest) in [
        (Method::DELETE, "cache"),
        (Method::PUT, "workspaces/default"),
        (Method::POST, "query"),
        (Method::POST, "export"),
    ] {
        let (status, json) = send_with(&t.app, method.clone(), &t.path(rest), &origin).await;
        assert_eq!(status, StatusCode::FORBIDDEN, "{method} {rest}: {json}");
        assert_eq!(code(&json), "forbidden_host", "{method} {rest}");
    }
    // Nothing was removed.
    assert!(t.cache_dir().join("sessions").join(&t.key).is_dir());
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn panicking_query_keeps_the_pool_size() {
    let t = served();
    let pool = t
        .state
        .queries
        .get(&SessionKey(t.key.clone()))
        .await
        .unwrap();
    let result: Result<(), _> = pool.with(|_| panic!("a query bug")).await;
    assert!(result.is_err());
    let mut handles = Vec::new();
    for _ in 0..t.state.config.query_pool_size {
        let pool = std::sync::Arc::clone(&pool);
        handles.push(tokio::spawn(async move {
            pool.with(|q| {
                std::thread::sleep(std::time::Duration::from_millis(100));
                Ok(q.schema().topics.len())
            })
            .await
        }));
    }
    for handle in handles {
        assert_eq!(handle.await.unwrap().unwrap(), 1);
    }
}
