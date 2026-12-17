//! The sample session of the image (`sample_dir`) in the session list and endpoints.

mod common;

use std::path::{Path, PathBuf};

use axum::http::StatusCode;
use common::{app_with, case, get, ingest, key_of, repo, sessions, test_config};
use rde_server::config::{Config, Profile};
use serde_json::Value;

const SAMPLE: &str = "00000000000000000000_2026-11-29_10_00_00";

fn sample_dir() -> PathBuf {
    repo().join("fixtures/sample")
}

fn config_of(data_dir: &Path, sample: Option<&Path>) -> Config {
    test_config(data_dir, Path::new("/nonexistent"), sample)
}

fn samples(list: &[Value]) -> Vec<&Value> {
    list.iter().filter(|s| s["is_sample"] == true).collect()
}

#[tokio::test]
async fn sessions_list_marks_sample() {
    let (_cache, _state, app) = app_with(config_of(&case("m3_bins"), Some(&sample_dir())));
    let list = sessions(&app).await;
    let marked = samples(&list);
    assert_eq!(marked.len(), 1, "{list:?}");
    assert_eq!(marked[0]["name"], SAMPLE);
    assert!(list.len() > 1, "{list:?}");
    // The sessions of the data dir come first and are not marked.
    let (last, data) = list.split_last().unwrap();
    assert_eq!(last["is_sample"], true);
    assert!(data.iter().all(|s| s["is_sample"] == false), "{data:?}");
}

#[tokio::test]
async fn sample_session_ingests_and_serves_schema() {
    let (_cache, state, app) = app_with(config_of(&case("m3_bins"), Some(&sample_dir())));
    let key = key_of(&app, &format!("{SAMPLE}.tar.xz")).await;
    let summary = ingest(&app, &key).await;
    assert_eq!(summary["is_sample"], true);
    let (status, json) = get(&app, &format!("/api/v1/sessions/{key}/schema")).await;
    assert_eq!(status, StatusCode::OK, "{json}");
    assert_eq!(json["session_key"], key.as_str());
    assert!(!json["topics"].as_array().unwrap().is_empty());

    // A server that starts later knows the key without a list first (a bookmark), in the
    // session endpoints and in the queries.
    let restarted = rde_server::AppState::new((*state.config).clone()).unwrap();
    let app = rde_server::router(restarted);
    let (status, json) = get(
        &app,
        &format!("/api/v1/sessions/{key}/records?entry=nope&t0=0&t1=1&limit=1&offset=0"),
    )
    .await;
    assert_eq!(status, StatusCode::BAD_REQUEST, "{json}");
    assert_eq!(common::code(&json), "unknown_entry");
}

#[tokio::test]
async fn empty_sample_dir_hides_sample() {
    let data = case("m3_bins");
    let empty = tempfile::tempdir().unwrap();
    let missing = empty.path().join("missing");
    // Unset, an empty folder, and a folder that is not there (an image without the sample).
    for sample in [None, Some(empty.path()), Some(missing.as_path())] {
        let (_cache, _state, app) = app_with(config_of(&data, sample));
        let list = sessions(&app).await;
        assert!(!list.is_empty(), "{sample:?}");
        assert!(samples(&list).is_empty(), "{sample:?}: {list:?}");
    }
}

#[tokio::test]
async fn sample_copied_into_the_data_dir_is_listed_once() {
    let data = tempfile::tempdir().unwrap();
    // A copy that keeps the modification time (`cp -p`) has the same key; the fingerprint of an
    // archive holds that time.
    let file = format!("{SAMPLE}.tar.xz");
    let modified = std::fs::metadata(sample_dir().join(&file))
        .unwrap()
        .modified()
        .unwrap();
    std::fs::copy(sample_dir().join(&file), data.path().join(&file)).unwrap();
    std::fs::File::options()
        .write(true)
        .open(data.path().join(&file))
        .unwrap()
        .set_modified(modified)
        .unwrap();
    let (_cache, _state, app) = app_with(config_of(data.path(), Some(&sample_dir())));
    let list = sessions(&app).await;
    assert_eq!(list.len(), 1, "{list:?}");
    assert_eq!(list[0]["is_sample"], false);
}

#[test]
fn small_profile_limits() {
    let c = Config::defaults(Profile::Small);
    assert_eq!((c.query_max_points_2d, c.query_max_bins), (5000, 5000));
    let d = Config::defaults(Profile::Default);
    assert_eq!((d.query_max_points_2d, d.query_max_bins), (20_000, 20_000));
}
