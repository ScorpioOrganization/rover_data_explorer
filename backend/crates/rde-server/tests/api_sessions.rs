mod common;

use std::collections::BTreeMap;
use std::path::Path;
use std::time::UNIX_EPOCH;

use axum::extract::FromRequestParts;
use axum::http::{Method, Request, StatusCode};
use common::*;
use rde_server::{AppState, Principal, router};
use serde_json::Value;

/// The warnings of a summary with this code.
fn warnings_of<'a>(summary: &'a Value, code: &str) -> Vec<&'a Value> {
    summary["warnings"]
        .as_array()
        .unwrap()
        .iter()
        .filter(|w| w["code"] == code)
        .collect()
}

fn assert_error(status: StatusCode, body: &Value, want_status: StatusCode, code: &str) {
    assert_eq!(status, want_status, "{body}");
    assert_eq!(body["error"]["code"], code, "{body}");
    assert!(body["error"]["message"].is_string(), "{body}");
}

#[tokio::test]
async fn sessions_lists_archives_case() {
    let (_cache, _state, app) = app(&case("archives"));
    let list = sessions(&app).await;
    let expected = expected("archives");
    let want: Vec<(String, String)> = expected["sessions"]
        .as_object()
        .unwrap()
        .iter()
        .filter(|(_, s)| s["listed"] == true)
        .map(|(name, s)| (name.clone(), s["kind"].as_str().unwrap().to_owned()))
        .collect();
    let got: Vec<(String, String)> = list
        .iter()
        .map(|s| {
            (
                s["relative_path"].as_str().unwrap().to_owned(),
                s["kind"].as_str().unwrap().to_owned(),
            )
        })
        .collect();
    assert_eq!(got, want);

    let s1 = list
        .iter()
        .find(|s| {
            s["relative_path"]
                .as_str()
                .unwrap()
                .starts_with("00000000000000000001_")
        })
        .unwrap();
    let leftover = warnings_of(s1, "leftover_directory");
    assert_eq!(leftover.len(), 1, "{s1}");
    assert_eq!(leftover[0]["count"], 1);

    for s in &list {
        for field in ["name", "relative_path"] {
            let text = s[field].as_str().unwrap();
            assert!(
                !text.ends_with(".partial") && !text.ends_with(".deleting"),
                "{text}"
            );
        }
        assert_eq!(s["status"]["type"], "not_ingested", "{s}");
        if s["kind"] == "tar_xz" {
            assert!(s["contains_zst"].is_null(), "{s}");
        }
    }
}

/// After ingest an archive knows from its report whether it holds `.zst` files.
#[tokio::test]
async fn archive_contains_zst_after_ingest() {
    let (_cache, _state, app) = app(&case("archives"));
    let zst = key_of(&app, "00000000000000000000_2026-11-29_10_00_00.tar.xz").await;
    let plain = key_of(&app, "00000000000000000005_2026-11-29_10_00_00.tar.xz").await;
    assert_eq!(ingest(&app, &zst).await["contains_zst"], true);
    assert_eq!(ingest(&app, &plain).await["contains_zst"], false);
}

#[tokio::test]
async fn ingest_then_schema_and_report() {
    let (_cache, _state, app) = app(&case("v3_basic"));
    let key = only_key(&app).await;
    ingest(&app, &key).await;
    let entries = expected("v3_basic")["sessions"]
        .as_object()
        .unwrap()
        .values()
        .next()
        .unwrap()["entries"]
        .as_object()
        .unwrap()
        .len();

    let (status, schema) = get(&app, &format!("/api/v1/sessions/{key}/schema")).await;
    assert_eq!(status, StatusCode::OK, "{schema}");
    assert_eq!(schema["session_key"], key.as_str());
    assert_eq!(schema["topics"].as_array().unwrap().len(), entries);

    let (status, report) = get(&app, &format!("/api/v1/sessions/{key}/report")).await;
    assert_eq!(status, StatusCode::OK, "{report}");
    assert_eq!(report["session_key"], key.as_str());
    assert_eq!(report["entries"].as_array().unwrap().len(), entries);
}

#[tokio::test]
async fn summary_fields_after_ingest() {
    let (_cache, _state, app) = app(&case("v3_basic"));
    let key = only_key(&app).await;
    let summary = ingest(&app, &key).await;
    let expected = expected("v3_basic");
    let session = expected["sessions"]
        .as_object()
        .unwrap()
        .values()
        .next()
        .unwrap();
    let entries = session["entries"].as_object().unwrap();
    let start = entries
        .values()
        .flat_map(|e| [e["start_ns"].as_i64(), e["first_recv_ns"].as_i64()])
        .flatten()
        .min()
        .unwrap();
    let end = entries
        .values()
        .filter_map(|e| e["last_recv_ns"].as_i64())
        .max()
        .unwrap();
    let span = (end - start) as f64 / 1e9;

    assert_eq!(summary["formats"], serde_json::json!(["rdm-yaml-v3"]));
    assert_eq!(summary["topic_count"], entries.len());
    assert_eq!(summary["has_voxels"], false);
    assert_eq!(summary["contains_zst"], false);
    let duration = summary["duration_s"].as_f64().unwrap();
    assert!((duration - span).abs() <= 1.0, "{duration} vs {span}");
    assert!(warnings_of(&summary, "old_format").is_empty(), "{summary}");
}

#[tokio::test]
async fn has_voxels_true_for_voxel_session() {
    let (_cache, _state, app) = app(&case("voxels"));
    let key = only_key(&app).await;
    let summary = ingest(&app, &key).await;
    assert_eq!(summary["has_voxels"], true, "{summary}");
}

#[tokio::test]
async fn cut_session_warnings_in_summary() {
    let (_cache, _state, app) = app(&case("cut_plain"));
    let key = only_key(&app).await;
    let summary = ingest(&app, &key).await;
    let expected = expected("cut_plain");
    let cut = expected["sessions"]
        .as_object()
        .unwrap()
        .values()
        .next()
        .unwrap()["entries"]
        .as_object()
        .unwrap()
        .values()
        .filter(|e| e["cut_tail"] == true)
        .count();
    let warnings = warnings_of(&summary, "cut_tail");
    assert_eq!(warnings.len(), 1, "{summary}");
    assert_eq!(warnings[0]["count"], cut, "{summary}");
}

#[tokio::test]
async fn ingest_unknown_key_404() {
    let (_cache, _state, app) = app(&case("v3_basic"));
    let (status, body) = post(&app, "/api/v1/sessions/nope-000000000000/ingest").await;
    assert_error(status, &body, StatusCode::NOT_FOUND, "session_not_found");
    for path in ["schema", "report"] {
        let (status, body) = get(&app, &format!("/api/v1/sessions/nope-000000000000/{path}")).await;
        assert_error(status, &body, StatusCode::NOT_FOUND, "session_not_found");
    }
}

#[tokio::test]
async fn schema_before_ingest_409() {
    let (_cache, _state, app) = app(&case("v3_basic"));
    let key = only_key(&app).await;
    for path in ["schema", "report"] {
        let (status, body) = get(&app, &format!("/api/v1/sessions/{key}/{path}")).await;
        assert_error(status, &body, StatusCode::CONFLICT, "not_ingested");
    }
}

#[tokio::test]
async fn schema_on_fresh_router_after_restart() {
    let cache = tempfile::tempdir().unwrap();
    let data = case("v3_basic");
    let key = {
        let state = AppState::new(config(&data, cache.path())).unwrap();
        let app = router(state);
        let key = only_key(&app).await;
        ingest(&app, &key).await;
        key
    };
    let state = AppState::new(config(&data, cache.path())).unwrap();
    let app = router(state);
    let (status, schema) = get(&app, &format!("/api/v1/sessions/{key}/schema")).await;
    assert_eq!(status, StatusCode::OK, "{schema}");
    assert_eq!(schema["session_key"], key.as_str());
}

#[tokio::test]
async fn stale_cache_reported() {
    let (cache, _state, app) = app(&case("v3_basic"));
    let key = only_key(&app).await;
    let dir = cache.path().join("sessions").join(&key);
    std::fs::create_dir_all(&dir).unwrap();
    let meta = serde_json::json!({
        "cache_version": rde_ingest::CACHE_VERSION,
        "ingest_version": 0,
    });
    std::fs::write(dir.join("meta.json"), meta.to_string()).unwrap();

    let list = sessions(&app).await;
    assert_eq!(list[0]["status"]["type"], "stale", "{:?}", list[0]);
    let (status, body) = get(&app, &format!("/api/v1/sessions/{key}/schema")).await;
    assert_error(status, &body, StatusCode::CONFLICT, "stale");
}

/// Two different sessions with one name, `X` and `sub/X`: the ingest of one says nothing about
/// the other.
#[tokio::test]
async fn same_name_in_other_folder_is_not_stale() {
    let data = tempfile::tempdir().unwrap();
    let session = "00000000000000000000_2026-11-29_10_00_00";
    copy_tree(&case("v3_basic"), data.path());
    copy_tree(
        &case("v1_basic").join(session),
        &data.path().join("sub").join(session),
    );
    let (_cache, _state, app) = app(data.path());
    let nested = key_of(&app, &format!("sub/{session}")).await;
    let top = key_of(&app, session).await;
    assert_ne!(nested, top);
    ingest(&app, &nested).await;

    let list = sessions(&app).await;
    let top_summary = list.iter().find(|s| s["key"] == top.as_str()).unwrap();
    assert_eq!(
        top_summary["status"]["type"], "not_ingested",
        "{top_summary}"
    );
    let (status, body) = get(&app, &format!("/api/v1/sessions/{top}/schema")).await;
    assert_error(status, &body, StatusCode::CONFLICT, "not_ingested");
}

/// A session that changed after its ingest is stale; its new ingest removes the old cache.
#[tokio::test]
async fn changed_session_is_stale_then_old_cache_removed() {
    let data = tempfile::tempdir().unwrap();
    copy_tree(&case("v3_basic"), data.path());
    let (cache, _state, app) = app(data.path());
    let old = only_key(&app).await;
    ingest(&app, &old).await;

    let session = data.path().join("00000000000000000000_2026-11-29_10_00_00");
    std::fs::write(session.join("notes.txt"), b"changed").unwrap();
    let new = only_key(&app).await;
    assert_ne!(new, old);
    assert_eq!(sessions(&app).await[0]["status"]["type"], "stale");

    ingest(&app, &new).await;
    let dirs: Vec<String> = std::fs::read_dir(cache.path().join("sessions"))
        .unwrap()
        .map(|e| e.unwrap().file_name().into_string().unwrap())
        .collect();
    assert_eq!(dirs, [new], "{dirs:?}");
}

#[tokio::test]
async fn principal_is_local() {
    let (_cache, state, _app) = app(&case("v3_basic"));
    let (mut parts, ()) = Request::builder()
        .uri("/api/v1/sessions")
        .body(())
        .unwrap()
        .into_parts();
    let principal = Principal::from_request_parts(&mut parts, &state)
        .await
        .unwrap();
    assert_eq!(
        principal,
        Principal {
            id: "local".to_owned()
        }
    );
}

/// Every path below `dir` with its size and mtime.
fn listing(dir: &Path) -> BTreeMap<String, (u64, u128)> {
    fn walk(root: &Path, dir: &Path, out: &mut BTreeMap<String, (u64, u128)>) {
        for item in std::fs::read_dir(dir).unwrap() {
            let item = item.unwrap();
            let meta = item.metadata().unwrap();
            let mtime = meta
                .modified()
                .unwrap()
                .duration_since(UNIX_EPOCH)
                .unwrap()
                .as_nanos();
            let path = item.path();
            let rel = path.strip_prefix(root).unwrap().display().to_string();
            out.insert(rel, (meta.len(), mtime));
            if meta.is_dir() {
                walk(root, &path, out);
            }
        }
    }
    let mut out = BTreeMap::new();
    walk(dir, dir, &mut out);
    out
}

#[tokio::test]
async fn data_dir_untouched() {
    let data = tempfile::tempdir().unwrap();
    copy_tree(&case("v3_basic"), data.path());
    let before = listing(data.path());
    let (_cache, _state, app) = app(data.path());
    let key = only_key(&app).await;
    ingest(&app, &key).await;
    assert_eq!(listing(data.path()), before);
}

#[tokio::test]
async fn missing_cache_dir_is_created() {
    let tmp = tempfile::tempdir().unwrap();
    let cache = tmp.path().join("new/cache");
    AppState::new(config(&case("v3_basic"), &cache)).unwrap();
    assert!(cache.is_dir());
}

#[tokio::test]
async fn unusable_cache_dir_is_a_clear_error() {
    let tmp = tempfile::tempdir().unwrap();
    std::fs::write(tmp.path().join("a_file"), b"x").unwrap();
    let cache = tmp.path().join("a_file/cache");
    let Err(error) = AppState::new(config(&case("v3_basic"), &cache)) else {
        panic!("a cache dir below a file must fail");
    };
    let message = error.message;
    assert!(message.contains(&cache.display().to_string()), "{message}");
    assert!(message.contains("RDE_CACHE_DIR"), "{message}");
}

/// The `unresolved_type` warnings of the ingested case: their details, each with count 1.
async fn unresolved_details(case_name: &str) -> Vec<String> {
    let (_cache, _state, app) = app(&case(case_name));
    let key = only_key(&app).await;
    let summary = ingest(&app, &key).await;
    let warnings = warnings_of(&summary, "unresolved_type");
    for w in &warnings {
        assert_eq!(w["count"], 1, "{w}");
    }
    let mut details: Vec<String> = warnings
        .iter()
        .map(|w| w["detail"].as_str().unwrap().to_owned())
        .collect();
    details.sort();
    details
}

/// Entry names of the case whose type is of the package `rde_test_msgs`.
fn test_msgs_entries(case_name: &str) -> Vec<String> {
    let expected = expected(case_name);
    let mut names: Vec<String> = expected["sessions"]
        .as_object()
        .unwrap()
        .values()
        .next()
        .unwrap()["entries"]
        .as_object()
        .unwrap()
        .iter()
        .filter(|(_, e)| {
            e["full_type"]
                .as_str()
                .is_some_and(|t| t.starts_with("rde_test_msgs/"))
        })
        .map(|(name, _)| name.clone())
        .collect();
    names.sort();
    names
}

#[tokio::test]
async fn unresolved_types_in_summary() {
    let strings = unresolved_details("strings").await;
    assert_eq!(strings.len(), 3);
    assert_eq!(strings, test_msgs_entries("strings"));

    let values = unresolved_details("values_v3").await;
    assert_eq!(values.len(), 8);
    assert_eq!(values, test_msgs_entries("values_v3"));
    assert!(
        !values
            .iter()
            .any(|d| d == "field_order" || d == "empty_message")
    );

    // v1 has no type line: `empty_message` is found by its placeholder field (std_msgs/Empty).
    let values_v1 = unresolved_details("values_v1").await;
    assert_eq!(values_v1, test_msgs_entries("values_v1"));
    assert!(!values_v1.iter().any(|d| d == "empty_message"));
}

#[tokio::test]
async fn other_methods_and_plain_get_of_events_are_json_errors() {
    let (_cache, _state, app) = app(&case("v3_basic"));
    let key = only_key(&app).await;
    let (status, body) = get(&app, &format!("/api/v1/sessions/{key}/ingest")).await;
    assert_error(
        status,
        &body,
        StatusCode::METHOD_NOT_ALLOWED,
        "method_not_allowed",
    );
    let (status, body) = post(&app, "/api/v1/sessions").await;
    assert_error(
        status,
        &body,
        StatusCode::METHOD_NOT_ALLOWED,
        "method_not_allowed",
    );
    // A GET without the WebSocket upgrade headers.
    let (status, body) = get(&app, "/api/v1/events").await;
    assert_error(status, &body, StatusCode::BAD_REQUEST, "bad_request");
}

#[tokio::test]
async fn formats_skip_unreadable_entries() {
    let (_cache, _state, app) = app(&case("cut_zst"));
    let key = only_key(&app).await;
    let summary = ingest(&app, &key).await;
    // `last_only_cut` cannot be read, so its topic has no format; it must not show up as "".
    assert_eq!(
        summary["formats"],
        serde_json::json!(["rdm-yaml-v3"]),
        "{summary}"
    );
}

/// The `count` of the `old_format` warning of the ingested case (0 when there is none).
async fn old_format_count(case_name: &str) -> u64 {
    let (_cache, _state, app) = app(&case(case_name));
    let key = only_key(&app).await;
    let summary = ingest(&app, &key).await;
    let warnings = warnings_of(&summary, "old_format");
    assert!(warnings.len() <= 1, "{summary}");
    warnings.first().map_or(0, |w| w["count"].as_u64().unwrap())
}

#[tokio::test]
async fn old_format_counts_v1_topics() {
    assert_eq!(old_format_count("v1_basic").await, 6);
    assert_eq!(old_format_count("mixed_versions").await, 1);
    assert_eq!(old_format_count("v3_basic").await, 0);
}

#[tokio::test]
async fn cross_origin_post_refused() {
    let (_cache, _state, app) = app(&case("v3_basic"));
    let key = only_key(&app).await;
    let path = format!("/api/v1/sessions/{key}/ingest");
    for origin in [
        "http://evil.example",
        "http://evil.example:8080",
        "null",
        "localhost",
    ] {
        let (status, body) = send_with(
            &app,
            Method::POST,
            &path,
            &[("host", "localhost:8080"), ("origin", origin)],
        )
        .await;
        assert_error(status, &body, StatusCode::FORBIDDEN, "forbidden_host");
    }
    // A GET is not checked: the same origin policy keeps its answer from another site.
    let (status, body) = send_with(
        &app,
        Method::GET,
        "/api/v1/sessions",
        &[("origin", "http://evil.example")],
    )
    .await;
    assert_eq!(status, StatusCode::OK, "{body}");
    // Same origin (also the Vite dev server) and no Origin at all pass.
    for headers in [
        &[("origin", "http://localhost:8080")][..],
        &[("origin", "http://LOCALHOST:5173")][..],
        &[("origin", "http://[::1]:8080")][..],
        &[][..],
    ] {
        let (status, body) = send_with(&app, Method::POST, &path, headers).await;
        assert_eq!(status, StatusCode::ACCEPTED, "{headers:?}: {body}");
    }
    wait_ingested(&app, &key).await;
}
