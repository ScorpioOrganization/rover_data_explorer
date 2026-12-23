//! The voxel endpoints (M6.6) on ingested fixture sessions.

mod common;

use arrow::array::{AsArray, RecordBatch};
use arrow::datatypes::Int64Type;
use arrow::ipc::reader::StreamReader;
use axum::Router;
use axum::body::Body;
use axum::http::{HeaderMap, Method, Request, StatusCode};
use common::*;
use rde_server::AppState;
use rde_server::config::Config;
use rde_voxels::testing::HistoryBuilder;
use rde_voxels::{BlockStore, StateQuery, VoxelReader};
use serde_json::{Value, json};
use tower::ServiceExt;

const ENTRY: &str = "r3v_voxels_recording";
const SECOND: i64 = 1_000_000_000;
/// `n` of a history break record.
const BREAK: u32 = u32::MAX;

struct Served {
    _cache: tempfile::TempDir,
    state: AppState,
    app: Router,
    key: String,
    /// Receive time of the first voxel message.
    first_ns: i64,
}

impl Served {
    async fn new(case_name: &str) -> Self {
        Self::with(case_name, |_| {}).await
    }

    async fn with(case_name: &str, change: impl FnOnce(&mut Config)) -> Self {
        let mut config = config(&case(case_name), std::path::Path::new(""));
        change(&mut config);
        let (cache, state, app) = app_with(config);
        let key = only_key(&app).await;
        ingest(&app, &key).await;
        let expected = expected(case_name);
        let session = expected["sessions"].as_object().unwrap().values().next();
        let first_ns = session.unwrap()["entries"]
            .as_object()
            .unwrap()
            .get(ENTRY)
            .map_or(0, |e| e["first_recv_ns"].as_i64().unwrap());
        Self {
            _cache: cache,
            state,
            app,
            key,
            first_ns,
        }
    }

    /// Receive time of the message of second `s` of the case (the first is at second 1).
    fn t(&self, s: i64) -> i64 {
        self.first_ns + (s - 1) * SECOND
    }

    fn path(&self, rest: &str) -> String {
        format!("/api/v1/sessions/{}/voxels/{ENTRY}/{rest}", self.key)
    }

    fn reader(&self) -> VoxelReader {
        let cache = self
            .state
            .cache
            .session(&rde_ingest::SessionKey(self.key.clone()));
        VoxelReader::open(&cache.dir, ENTRY).unwrap()
    }

    async fn fetch(&self, path: &str, headers: &[(&str, &str)]) -> Answer {
        let mut builder = Request::builder().method(Method::GET).uri(path);
        for (name, value) in headers {
            builder = builder.header(*name, *value);
        }
        let request = builder.body(Body::empty()).unwrap();
        let response = self.app.clone().oneshot(request).await.unwrap();
        Answer {
            status: response.status(),
            headers: response.headers().clone(),
            body: bytes_of(response).await,
        }
    }

    /// The body of a `200`.
    async fn ok(&self, rest: &str) -> Answer {
        let answer = self.fetch(&self.path(rest), &[]).await;
        assert_eq!(
            answer.status,
            StatusCode::OK,
            "{rest}: {}",
            String::from_utf8_lossy(&answer.body)
        );
        answer
    }

    /// The status and the error of a refused request.
    async fn refused(&self, rest: &str) -> (StatusCode, Value) {
        get(&self.app, &self.path(rest)).await
    }
}

struct Answer {
    status: StatusCode,
    headers: HeaderMap,
    body: Vec<u8>,
}

impl Answer {
    fn header(&self, name: &str) -> Option<&str> {
        self.headers.get(name).map(|v| v.to_str().unwrap())
    }

    fn json(&self) -> Value {
        serde_json::from_slice(&self.body).unwrap()
    }
}

/// `(t_ns, n, blocks)` of every record of a deltas body.
fn records(mut body: &[u8]) -> Vec<(i64, u32, Vec<u8>)> {
    let mut out = Vec::new();
    while !body.is_empty() {
        let t_ns = i64::from_le_bytes(body[0..8].try_into().unwrap());
        let n = u32::from_le_bytes(body[8..12].try_into().unwrap());
        let len = if n == BREAK { 0 } else { 16 * n as usize };
        out.push((t_ns, n, body[12..12 + len].to_vec()));
        body = &body[12 + len..];
    }
    out
}

fn store(full: &[u8]) -> BlockStore {
    let mut store = BlockStore::new();
    store.replace_full(full).unwrap();
    store
}

/// A voxel of `a` that `b` does not have, as the meters of its center at `resolution`.
fn voxel_only_in(a: &BlockStore, b: &BlockStore, resolution: f64) -> [f64; 3] {
    let (key, mask) = a
        .blocks()
        .map(|(key, mask)| (key, mask & !b.get(key)))
        .filter(|&(_, mask)| mask != 0)
        .min()
        .expect("a voxel only in a");
    let bit = mask.trailing_zeros() as i32;
    [
        key.x + (bit & 3),
        key.y + (bit >> 2 & 3),
        key.z + (bit >> 4),
    ]
    .map(|v| (f64::from(v) + 0.5) * resolution)
}

#[tokio::test]
async fn state_returns_full_bytes_with_headers() {
    let s = Served::new("voxels_basic").await;
    let t = s.t(5) + SECOND / 2;
    let answer = s.ok(&format!("state?t={t}&lod=0")).await;
    let want = s
        .reader()
        .state_at(&StateQuery {
            t_ns: t,
            lod: 0,
            crop: None,
            seen: None,
        })
        .unwrap();
    assert_eq!(answer.body, want.full_bytes);
    assert!(!answer.body.is_empty() && answer.body.len() % 32_784 == 0);
    let t5 = s.t(5).to_string();
    let voxels = want.voxels.to_string();
    for (name, value) in [
        ("content-type", "application/octet-stream"),
        ("x-rde-t-ns", t5.as_str()),
        ("x-rde-session", "2345678901234567"),
        ("x-rde-sequence", "5"),
        ("x-rde-resolution", "0.02"),
        ("x-rde-lod", "0"),
        ("x-rde-voxels", voxels.as_str()),
        ("vary", "Accept-Encoding"),
        ("cache-control", "private, no-cache"),
    ] {
        assert_eq!(answer.header(name), Some(value), "{name}");
    }

    let etag = answer.header("etag").expect("an ETag").to_owned();
    let path = s.path(&format!("state?t={t}&lod=0"));
    let again = s.fetch(&path, &[("if-none-match", &etag)]).await;
    assert_eq!(again.status, StatusCode::NOT_MODIFIED);
    assert!(again.body.is_empty());
    assert_eq!(again.header("vary"), Some("Accept-Encoding"));
    assert_eq!(again.header("cache-control"), Some("private, no-cache"));
    let other = s.ok(&format!("state?t={t}&lod=1")).await;
    assert_ne!(other.header("etag"), Some(etag.as_str()));
    assert_eq!(other.header("x-rde-resolution"), Some("0.08"));

    let last = s.ok("state?t=final&lod=0").await;
    let want = s.reader().final_state(0, None).unwrap();
    assert_eq!(last.body, want.full_bytes);
    assert_eq!(last.header("x-rde-sequence"), Some("22"));
}

#[tokio::test]
async fn bodies_are_zstd_only_when_accepted() {
    let s = Served::new("voxels_basic").await;
    let state = format!("state?t={}&lod=0", s.t(5));
    let deltas = format!("deltas?t0={}&t1={}&lod=0", s.t(1), s.t(10));
    for rest in [state, deltas] {
        let plain = s.ok(&rest).await;
        assert_eq!(plain.header("content-encoding"), None);
        let path = s.path(&rest);
        let coded = s
            .fetch(&path, &[("accept-encoding", "gzip, zstd;q=0.9")])
            .await;
        assert_eq!(coded.header("content-encoding"), Some("zstd"));
        assert_eq!(coded.header("vary"), Some("Accept-Encoding"));
        assert_ne!(coded.header("etag"), plain.header("etag"));
        assert_eq!(
            zstd::stream::decode_all(coded.body.as_slice()).unwrap(),
            plain.body
        );
        for refusing in ["gzip, br", "zstd;q=0"] {
            let other = s.fetch(&path, &[("accept-encoding", refusing)]).await;
            assert_eq!(other.header("content-encoding"), None, "{refusing}");
        }
    }
}

#[tokio::test]
async fn entries_without_voxels_are_refused() {
    let s = Served::new("drive_short_v3").await;
    for (entry, code_of) in [("vesc1_current", "unsupported"), ("nope", "unknown_entry")] {
        for rest in [
            "info",
            "state?t=1&lod=0",
            "deltas?t0=1&t1=2&lod=0",
            "probe?t=1&x=0&y=0&z=0",
        ] {
            let path = format!("/api/v1/sessions/{}/voxels/{entry}/{rest}", s.key);
            let (status, json) = get(&s.app, &path).await;
            assert_eq!(status, StatusCode::BAD_REQUEST, "{path}");
            assert_eq!(code(&json), code_of, "{path}");
        }
    }
}

#[tokio::test]
async fn state_inside_invalid_interval_is_409() {
    let s = Served::new("voxels_gap").await;
    for (at, from, to, reason) in [(4, 3, 6, "sequence_gap"), (8, 7, 9, "new_session")] {
        let t = s.t(at);
        for rest in [
            format!("state?t={t}&lod=0"),
            format!("probe?t={t}&x=0&y=0&z=0"),
        ] {
            let (status, json) = s.refused(&rest).await;
            assert_eq!(status, StatusCode::CONFLICT, "{rest}: {json}");
            assert_eq!(code(&json), "voxels_invalid");
            assert_eq!(
                json["error"]["details"],
                json!({ "t0_ns": s.t(from), "t1_ns": s.t(to), "reason": reason })
            );
        }
    }
    // Nothing is known of the map after the last message.
    let (status, json) = s.refused(&format!("state?t={}&lod=0", s.t(20))).await;
    assert_eq!(status, StatusCode::CONFLICT, "{json}");
    assert_eq!(code(&json), "voxels_invalid");
    assert_eq!(
        json["error"]["details"],
        json!({ "t0_ns": s.t(12) + 1, "t1_ns": s.t(20) + 1, "reason": "no_data" })
    );
}

#[tokio::test]
async fn state_before_first_full_is_409() {
    // Before the first message.
    let s = Served::new("voxels_basic").await;
    let t = s.t(1) - SECOND;
    let (status, json) = s.refused(&format!("state?t={t}&lod=0")).await;
    assert_eq!(status, StatusCode::CONFLICT, "{json}");
    assert_eq!(code(&json), "voxels_invalid");
    assert_eq!(
        json["error"]["details"],
        json!({ "t0_ns": t, "t1_ns": s.t(1), "reason": "no_initial_full" })
    );

    // A history that begins with DELTAs.
    let s = Served::new("voxels_no_initial_full").await;
    let first = s.reader().validity()[0].clone();
    let (status, json) = s.refused(&format!("state?t={}&lod=0", first.t0_ns)).await;
    assert_eq!(status, StatusCode::CONFLICT, "{json}");
    assert_eq!(
        json["error"]["details"],
        json!({ "t0_ns": first.t0_ns, "t1_ns": first.t1_ns, "reason": "no_initial_full" })
    );

    // A history without any FULL has no final map either: a cache rebuilt from two DELTAs.
    let mut history = HistoryBuilder::new();
    history.delta(10, 1, &[(0, 0, 0, 1)]).delta(20, 2, &[]);
    let cache = s
        .state
        .cache
        .session(&rde_ingest::SessionKey(s.key.clone()));
    let updates = history.build().into_iter().map(Ok);
    rde_voxels::build(updates, &cache.dir, ENTRY, &s.state.config.voxel_config()).unwrap();
    let (status, json) = s.refused("state?t=final&lod=0").await;
    assert_eq!(status, StatusCode::CONFLICT, "{json}");
    assert_eq!(
        json["error"]["details"],
        json!({ "t0_ns": 10, "t1_ns": 21, "reason": "no_initial_full" })
    );
}

#[tokio::test]
async fn state_validates_parameters() {
    let s = Served::new("voxels_basic").await;
    let t = s.t(5);
    let t1 = s.t(9);
    let bad = [
        format!("state?t={t}&lod=9"),
        format!("state?t={t}&lod=x"),
        format!("state?t={t}"),
        "state?lod=0".to_owned(),
        "state?t=soon&lod=0".to_owned(),
        format!("state?t={t}&lod=0&crop=1,0,0,0,1,1"),
        format!("state?t={t}&lod=0&crop=0,0,0,1,1"),
        format!("state?t={t}&lod=0&crop=0,0,0,1,1,nan"),
        format!("state?t={t}&lod=0&crop=0,0,0,1,1,1&crop_mode=around"),
        format!("state?t={t}&lod=0&crop_mode=inside"),
        format!("state?t={t}&lod=0&seen_from=0"),
        format!("state?t={t}&lod=0&seen_to=10"),
        format!("state?t={t}&lod=0&seen_from=10&seen_to=10"),
        "state?t=final&lod=0&seen_from=0&seen_to=10".to_owned(),
        format!("deltas?t0={t1}&t1={t}&lod=0"),
        format!("deltas?t0={t}&t1={t1}&lod=9"),
        format!("deltas?t0={t}&lod=0"),
        format!("probe?t={t}&x=0&y=0"),
        format!("probe?t={t}&x=0&y=0&z=inf"),
    ];
    for rest in bad {
        let (status, json) = s.refused(&rest).await;
        assert_eq!(status, StatusCode::BAD_REQUEST, "{rest}: {json}");
        assert_eq!(code(&json), "invalid_request", "{rest}");
    }
    // The voxels of the first map were first seen at second 0 of the segment.
    let all = s.ok(&format!("state?t={t}&lod=0")).await;
    let early = s
        .ok(&format!("state?t={t}&lod=0&seen_from=0&seen_to=1"))
        .await;
    let voxels = |a: &Answer| a.header("x-rde-voxels").unwrap().parse::<u64>().unwrap();
    assert!(voxels(&early) > 0 && voxels(&early) < voxels(&all));
}

#[tokio::test]
async fn state_crop_modes_partition() {
    let s = Served::new("voxels_basic").await;
    let t = s.t(5);
    // The first map has voxels on both sides of x = 0.
    let area = "-1000,-1000,-1000,0,1000,1000";
    let state = async |extra: String| {
        let answer = s.ok(&format!("state?t={t}&lod=0{extra}")).await;
        let voxels: u64 = answer.header("x-rde-voxels").unwrap().parse().unwrap();
        assert_eq!(store(&answer.body).voxel_count(), voxels);
        (voxels, answer.body)
    };
    let (total, _) = state(String::new()).await;
    let (inside, inside_bytes) = state(format!("&crop={area}&crop_mode=inside")).await;
    let (outside, _) = state(format!("&crop={area}&crop_mode=outside")).await;
    assert!(inside > 0 && outside > 0);
    assert_eq!(inside + outside, total);
    let (_, by_default) = state(format!("&crop={area}")).await;
    assert_eq!(by_default, inside_bytes);
}

#[tokio::test]
async fn deltas_body_framing_and_break_marker() {
    let s = Served::new("voxels_basic").await;
    let answer = s
        .ok(&format!("deltas?t0={}&t1={}&lod=0", s.t(1), s.t(21)))
        .await;
    assert_eq!(answer.header("x-rde-truncated"), None);
    assert_eq!(
        answer.header("content-type"),
        Some("application/octet-stream")
    );
    let got = records(&answer.body);
    let times: Vec<i64> = got.iter().map(|r| r.0).collect();
    assert_eq!(times, (2..=21).map(|i| s.t(i)).collect::<Vec<_>>());
    // Applied to the map at t0 they give the map at t1.
    let mut map = store(&s.ok(&format!("state?t={}&lod=0", s.t(1))).await.body);
    for (_, n, blocks) in &got {
        assert_eq!(blocks.len(), 16 * *n as usize);
        map.apply_delta(blocks).unwrap();
    }
    let end = store(&s.ok(&format!("state?t={}&lod=0", s.t(21))).await.body);
    assert_eq!(map, end);

    let s = Served::new("voxels_gap").await;
    let answer = s
        .ok(&format!("deltas?t0={}&t1={}&lod=0", s.t(1), s.t(12)))
        .await;
    let breaks: Vec<i64> = records(&answer.body)
        .iter()
        .filter(|r| r.1 == BREAK)
        .map(|r| r.0)
        .collect();
    assert_eq!(breaks, [3, 6, 7, 9, 11].map(|i| s.t(i)));
}

#[tokio::test]
async fn deltas_truncate_at_the_byte_limit() {
    let s = Served::with("voxels_basic", |c| c.voxels_max_delta_bytes = 1024).await;
    let (mut from, end) = (s.t(1), s.t(21));
    let mut got = Vec::new();
    let mut parts = 0;
    loop {
        let answer = s.ok(&format!("deltas?t0={from}&t1={end}&lod=0")).await;
        assert!(!answer.body.is_empty() && answer.body.len() <= 1024);
        got.extend_from_slice(&answer.body);
        parts += 1;
        match answer.header("x-rde-truncated") {
            Some("true") => from = records(&answer.body).last().unwrap().0,
            other => {
                assert_eq!(other, None);
                break;
            }
        }
    }
    assert!(parts > 1);
    let whole = s.reader().deltas(s.t(1), end, 0, usize::MAX).unwrap();
    assert_eq!(got, whole.bytes);
}

#[tokio::test]
async fn probe_reports_first_seen() {
    let s = Served::new("voxels_basic").await;
    let first = store(&s.ok(&format!("state?t={}&lod=0", s.t(1))).await.body);
    let later = store(&s.ok(&format!("state?t={}&lod=0", s.t(5))).await.body);
    let probe = async |t: i64, [x, y, z]: [f64; 3]| {
        s.ok(&format!("probe?t={t}&x={x}&y={y}&z={z}")).await.json()
    };

    let kept = voxel_only_in(&first, &BlockStore::new(), 0.02);
    assert_eq!(
        probe(s.t(1), kept).await,
        json!({ "present": true, "first_seen_ns": s.t(1), "resolution": 0.02 })
    );
    let added = probe(s.t(5), voxel_only_in(&later, &first, 0.02)).await;
    assert_eq!(added["present"], true);
    let seen = added["first_seen_ns"].as_i64().unwrap();
    assert!(seen > s.t(1) && seen <= s.t(5), "{added}");
    assert_eq!(
        probe(s.t(5), [500.0, 500.0, 500.0]).await,
        json!({ "present": false, "first_seen_ns": null, "resolution": 0.02 })
    );
}

/// `(t0_ns, t1_ns, label)` of the events of `lane`.
fn lane(batch: &RecordBatch, lane: &str) -> Vec<(i64, i64, String)> {
    let lanes = batch.column(0).as_string::<i32>();
    let t0 = batch.column(1).as_primitive::<Int64Type>();
    let t1 = batch.column(2).as_primitive::<Int64Type>();
    let label = batch.column(3).as_string::<i32>();
    (0..batch.num_rows())
        .filter(|&i| lanes.value(i) == lane)
        .map(|i| (t0.value(i), t1.value(i), label.value(i).to_owned()))
        .collect()
}

#[tokio::test]
async fn validity_is_in_timeline_events() {
    let s = Served::new("voxels_gap").await;
    let path = format!(
        "/api/v1/sessions/{}/timeline-events?t0={}&t1={}",
        s.key,
        s.t(0),
        s.t(60)
    );
    let answer = s.fetch(&path, &[]).await;
    assert_eq!(answer.status, StatusCode::OK);
    let mut reader = StreamReader::try_new(std::io::Cursor::new(answer.body), None).unwrap();
    let batch = reader.next().unwrap().unwrap();
    let span = |t0: i64, t1: i64, label: &str| (t0, t1, label.to_owned());
    assert_eq!(
        lane(&batch, &format!("voxel_validity:{ENTRY}")),
        [
            span(s.t(1), s.t(3), "valid"),
            span(s.t(3), s.t(6), "sequence_gap"),
            span(s.t(6), s.t(7), "valid"),
            span(s.t(7), s.t(9), "new_session"),
            span(s.t(9), s.t(11), "valid"),
            span(s.t(11), s.t(12) + 1, "valid"),
        ]
    );
    assert_eq!(
        lane(&batch, &format!("voxel_resolution:{ENTRY}")),
        [
            span(s.t(1), s.t(1), "0.02 m"),
            span(s.t(6), s.t(6), "0.02 m"),
            span(s.t(9), s.t(9), "0.02 m"),
            span(s.t(11), s.t(11), "0.08 m"),
        ]
    );
}

#[tokio::test]
async fn info_describes_the_whole_entry() {
    let s = Served::new("voxels_gap").await;
    let got = s.ok("info").await;
    assert_eq!(got.header("cache-control"), Some("private, no-cache"));
    assert!(got.header("etag").is_some());
    let got = got.json();
    let want = s.reader().info();
    assert_eq!(got["levels"], json!(want.levels));
    assert_eq!(got["voxels_per_level"], json!(want.voxels_per_level));
    assert_eq!(
        got["extent"],
        json!({ "min": want.extent.min, "max": want.extent.max })
    );
    assert_eq!(
        got["segments"][0],
        json!({ "t0_ns": s.t(1), "t1_ns": s.t(3), "session": 3_456_789_012_345_678_u64,
                "resolution": 0.02 })
    );
    assert_eq!(got["segments"].as_array().unwrap().len(), 4);
    assert_eq!(
        got["validity"][0],
        json!({ "t0_ns": s.t(1), "t1_ns": s.t(3), "valid": true, "reason": null })
    );
    assert_eq!(got["validity"][1]["reason"], "sequence_gap");

    // The session is checked as for every other endpoint.
    let (_cache, _state, app) = app_with(config(&case("voxels_gap"), std::path::Path::new("")));
    let key = only_key(&app).await;
    let (status, json) = get(&app, &format!("/api/v1/sessions/{key}/voxels/{ENTRY}/info")).await;
    assert_eq!(
        (status, code(&json)),
        (StatusCode::CONFLICT, "not_ingested")
    );
    let (status, json) = get(&app, &format!("/api/v1/sessions/nope/voxels/{ENTRY}/info")).await;
    assert_eq!(
        (status, code(&json)),
        (StatusCode::NOT_FOUND, "session_not_found")
    );
}

/// A second server over the cache of `s`, with a changed config.
fn restarted(s: &Served, case_name: &str, change: impl FnOnce(&mut Config)) -> Router {
    let mut config = config(&case(case_name), s._cache.path());
    change(&mut config);
    rde_server::router(AppState::new(config).unwrap())
}

async fn answer_of(app: &Router, path: &str, if_none_match: &str) -> Answer {
    let request = Request::builder()
        .uri(path)
        .header("if-none-match", if_none_match)
        .body(Body::empty())
        .unwrap();
    let response = app.clone().oneshot(request).await.unwrap();
    Answer {
        status: response.status(),
        headers: response.headers().clone(),
        body: bytes_of(response).await,
    }
}

#[tokio::test]
async fn etag_follows_the_ingest_and_the_delta_limit() {
    let s = Served::new("voxels_basic").await;
    let state = s.path(&format!("state?t={}&lod=1", s.t(5)));
    let deltas = s.path(&format!("deltas?t0={}&t1={}&lod=0", s.t(1), s.t(5)));
    let old = s.fetch(&state, &[]).await;
    let old_tag = old.header("etag").unwrap().to_owned();
    let delta_tag = s.fetch(&deltas, &[]).await;
    let delta_tag = delta_tag.header("etag").unwrap().to_owned();

    // The delta limit changes what `/deltas` answers, not the cache.
    let app = restarted(&s, "voxels_basic", |c| c.voxels_max_delta_bytes = 1 << 20);
    let answer = answer_of(&app, &deltas, &delta_tag).await;
    assert_eq!(answer.status, StatusCode::OK);
    assert_ne!(answer.header("etag"), Some(delta_tag.as_str()));
    let answer = answer_of(&app, &state, &old_tag).await;
    assert_eq!(answer.status, StatusCode::NOT_MODIFIED);

    // Ingested again with other levels: the old answer is not confirmed.
    let app = restarted(&s, "voxels_basic", |c| {
        c.voxels_lod_levels = vec![0.02, 0.04]
    });
    ingest(&app, &s.key).await;
    let answer = answer_of(&app, &state, &old_tag).await;
    assert_eq!(answer.status, StatusCode::OK);
    assert_ne!(answer.header("etag"), Some(old_tag.as_str()));
    assert_eq!(answer.header("x-rde-resolution"), Some("0.04"));
}

#[tokio::test]
async fn voxel_reads_wait_for_a_permit() {
    let s = Served::with("voxels_basic", |c| c.query_pool_size = 2).await;
    assert_eq!(s.state.voxel_permits.available_permits(), 2);
    let held = s
        .state
        .voxel_permits
        .clone()
        .acquire_many_owned(2)
        .await
        .unwrap();
    let path = s.path(&format!("state?t={}&lod=0", s.t(5)));
    let request = s.fetch(&path, &[]);
    tokio::pin!(request);
    let early = tokio::time::timeout(std::time::Duration::from_millis(300), &mut request).await;
    assert!(early.is_err(), "answered without a permit");
    drop(held);
    assert_eq!(request.await.status, StatusCode::OK);
    assert_eq!(s.state.voxel_permits.available_permits(), 2);
}

#[tokio::test]
async fn a_valid_stretch_without_a_keyframe_is_a_server_error() {
    let s = Served::new("voxels_basic").await;
    // A damaged cache: the stretch begins after the only keyframe before t.
    let cache = s
        .state
        .cache
        .session(&rde_ingest::SessionKey(s.key.clone()));
    let file = rde_voxels::voxel_dir(&cache.dir, ENTRY).join("validity.json");
    let mut validity: Value = serde_json::from_slice(&std::fs::read(&file).unwrap()).unwrap();
    validity["validity"][0]["t0_ns"] = json!(s.t(2));
    std::fs::write(&file, serde_json::to_vec(&validity).unwrap()).unwrap();
    for rest in [
        format!("state?t={}&lod=0", s.t(5)),
        format!("probe?t={}&x=0&y=0&z=0", s.t(5)),
    ] {
        let (status, json) = s.refused(&rest).await;
        assert_eq!(status, StatusCode::INTERNAL_SERVER_ERROR, "{rest}: {json}");
    }
}
