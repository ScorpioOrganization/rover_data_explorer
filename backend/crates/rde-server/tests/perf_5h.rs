//! Performance checks on the generated 5 h session (task M2.8), ignored by default. Run them in
//! release mode, one at a time (a lock keeps their timings apart):
//!
//! ```text
//! ./dev cargo test -p rde-server --release --test perf_5h -- --ignored --nocapture
//! ```
//!
//! The session (`rde_fixtures::write_long_session`, 5 h, seed 1) and its cache are written once
//! below the cargo target dir (`CARGO_TARGET_TMPDIR/perf`), never into the repository, and reused
//! by later runs while the generator inputs (marker file `data.complete`) stay the same. Every
//! timing is one request through the router (`oneshot`), from the request to the last byte of the
//! answer, Arrow encoding included. The tables are printed with
//! `--nocapture`; `docs/measurements.md` ("Query benchmark (M2)") has the numbers of a run.

mod common;

use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex, OnceLock, PoisonError};
use std::time::{Duration, Instant};

use arrow::ipc::reader::StreamReader;
use axum::Router;
use axum::http::{Method, StatusCode};
use common::{bytes_of, config, request};
use rde_fixtures::{NameStyle, write_long_session};
use rde_ingest::{
    CacheDir, CacheStatus, IngestEvent, IngestOptions, ProgressSink, SessionKey, TimingConfig,
};
use rde_model::{
    Aggregate, Align, AlignMethod, Bin, CondExpr, CondMode, CondOp, Condition, ConditionResult,
    Encoding, Encodings, FieldRef, Interval, QueryRequest, SessionSchema, TimeScope, ViewKind,
    ViewSpec,
};
use rde_server::{AppState, router};
use serde_json::{Value, json};

/// Interactive queries must answer within this (spec: time series query, any zoom).
const INTERACTIVE: Duration = Duration::from_millis(200);
/// Reopen of an ingested session (spec).
const REOPEN: Duration = Duration::from_secs(2);
/// Timed runs per case and window (after one warm up per case).
const RUNS: usize = 5;
/// Width of the plot in pixels, as a wide view on a laptop screen.
const PIXEL_WIDTH: u32 = 1500;
/// Bins of the availability lane over the whole session: the largest the API allows.
const AVAILABILITY_BINS: u32 = 4000;
/// Hours of the generated session.
const HOURS: f64 = 5.0;
/// Seed of the generated session.
const SEED: u64 = 1;
/// `query_max_table_rows` of the capped Events case: below the markers of its lane.
const CAPPED_TABLE_ROWS: u32 = 10_000;
const NS_PER_S: i64 = 1_000_000_000;

/// Keeps the timed tests of this file from running at the same time.
static LOCK: Mutex<()> = Mutex::new(());
static PREPARED: OnceLock<Prepared> = OnceLock::new();

/// The generated session, ingested.
struct Prepared {
    data: PathBuf,
    cache: PathBuf,
    key: String,
}

/// Ingest events are not needed here.
struct NoProgress;

impl ProgressSink for NoProgress {
    fn event(&self, _key: &SessionKey, _event: IngestEvent) {}
}

/// Writes the 5 h session once (a marker file says it is complete) and ingests it once.
fn prepared() -> &'static Prepared {
    PREPARED.get_or_init(|| {
        let perf = Path::new(env!("CARGO_TARGET_TMPDIR")).join("perf");
        let data = perf.join("data");
        let cache = perf.join("cache");
        let marker = perf.join("data.complete");
        // The inputs of the generator: another value makes another session.
        let inputs = format!(
            "generator {}, hours {HOURS}, seed {SEED}, underscore names, plain files\n",
            rde_fixtures::expected::GENERATOR_VERSION
        );
        if std::fs::read_to_string(&marker).ok().as_deref() != Some(inputs.as_str()) {
            let started = Instant::now();
            for dir in [&data, &cache] {
                if dir.exists() {
                    std::fs::remove_dir_all(dir).unwrap();
                }
            }
            std::fs::create_dir_all(&data).unwrap();
            write_long_session(&data, HOURS, SEED, NameStyle::Underscore, false).unwrap();
            std::fs::write(&marker, inputs).unwrap();
            println!("generated the 5 h session in {:?}", started.elapsed());
        }
        std::fs::create_dir_all(&cache).unwrap();
        let session = std::fs::read_dir(&data)
            .unwrap()
            .map(|e| e.unwrap().path())
            .find(|p| p.is_dir())
            .expect("the generated session dir");
        let source = rde_formats::open_source(&session).unwrap();
        let key = SessionKey::new(
            &source.info().name,
            &rde_ingest::fingerprint(source.as_ref()).unwrap(),
        );
        let cache_dir = CacheDir::new(cache.clone());
        let source_path = rde_ingest::source_path_text(&source.info().path);
        if cache_dir.status(
            &key,
            &source_path,
            &rde_ingest::TimingConfig::default(),
            &rde_ingest::VoxelConfig::default(),
        ) != CacheStatus::Ingested
        {
            // The state loads the message types and semantics exactly as the server does.
            let state = AppState::new(config(&data, &cache)).unwrap();
            let c = &state.config;
            let opts = IngestOptions {
                memory_budget_mib: c.ingest_memory_budget_mib,
                threads: 0,
                timing: TimingConfig {
                    periodic_hold_factor: c.timing_periodic_hold_factor,
                    on_change_cv: c.timing_on_change_cv,
                    outlier_factor: c.timing_outlier_factor,
                },
                voxels: c.voxel_config(),
                registry: Arc::clone(&state.registry),
                semantics: Arc::clone(&state.semantics),
            };
            let started = Instant::now();
            let report =
                rde_ingest::ingest(source.as_ref(), &cache_dir, &opts, &NoProgress).unwrap();
            let records: u64 = report.entries.iter().map(|e| e.records).sum();
            println!(
                "ingested {} entries, {records} records in {:?}",
                report.entries.len(),
                started.elapsed()
            );
        }
        Prepared {
            data,
            cache,
            key: key.0,
        }
    })
}

/// A fresh state and router over the prepared session, as a server start makes them.
fn fresh_app(p: &Prepared) -> Router {
    let state = AppState::new(config(&p.data, &p.cache)).unwrap();
    router(state)
}

fn runtime() -> tokio::runtime::Runtime {
    tokio::runtime::Builder::new_multi_thread()
        .enable_all()
        .build()
        .unwrap()
}

/// `/api/v1/sessions/<key>/<rest>`.
fn path(p: &Prepared, rest: &str) -> String {
    format!("/api/v1/sessions/{}/{rest}", p.key)
}

/// Sends a request and returns the elapsed time to the last byte and the body; panics on a
/// status other than 200.
async fn timed(
    app: &Router,
    method: Method,
    path: &str,
    body: Option<&Value>,
) -> (Duration, Vec<u8>) {
    let started = Instant::now();
    let response = request(app, method, path, body).await;
    let status = response.status();
    let bytes = bytes_of(response).await;
    let elapsed = started.elapsed();
    assert_eq!(
        status,
        StatusCode::OK,
        "{path}: {}",
        String::from_utf8_lossy(&bytes[..bytes.len().min(400)])
    );
    (elapsed, bytes)
}

/// Rows of an Arrow IPC stream answer.
fn arrow_rows(bytes: &[u8]) -> usize {
    StreamReader::try_new(std::io::Cursor::new(bytes), None)
        .unwrap()
        .map(|b| b.unwrap().num_rows())
        .sum()
}

/// A metadata value of an Arrow IPC stream answer ("" when missing).
fn arrow_meta(bytes: &[u8], key: &str) -> String {
    let reader = StreamReader::try_new(std::io::Cursor::new(bytes), None).unwrap();
    reader
        .schema()
        .metadata()
        .get(key)
        .cloned()
        .unwrap_or_default()
}

async fn schema(app: &Router, p: &Prepared) -> SessionSchema {
    let (_, bytes) = timed(app, Method::GET, &path(p, "schema"), None).await;
    serde_json::from_slice(&bytes).unwrap()
}

fn enc(field: &str) -> Encoding {
    Encoding {
        field: field.to_owned(),
        aggregate: None,
        bin: None,
        time_format: None,
        use_stamp: false,
    }
}

fn view(kind: ViewKind, y: Vec<Encoding>) -> ViewSpec {
    ViewSpec {
        spec_version: ViewSpec::VERSION,
        id: "perf".to_owned(),
        kind,
        title: String::new(),
        encodings: Encodings {
            y,
            ..Encodings::default()
        },
        align: None,
        filters: Vec::new(),
        ignore_workspace_conditions: false,
        time: TimeScope::Global,
        style: json!({}),
    }
}

fn query(view: ViewSpec, window: Interval, conditions: Vec<Condition>) -> Value {
    serde_json::to_value(QueryRequest {
        view,
        window,
        pixel_width: PIXEL_WIDTH,
        conditions,
    })
    .unwrap()
}

fn compare(
    id: &str,
    field: &str,
    op: CondOp,
    value: Value,
    min_duration_s: Option<f64>,
    mode: CondMode,
) -> Condition {
    Condition {
        id: id.to_owned(),
        expr: CondExpr::Compare {
            field: field.to_owned(),
            op,
            value,
        },
        min_duration_s,
        mode,
        enabled: true,
    }
}

/// The windows of the zoom levels: the whole session, 1 h starting 1 h into the session, then
/// 10 min, 1 min and 10 s starting at `short_t0` (1 h into the session for most cases).
fn windows(s: &SessionSchema, short_t0: i64) -> Vec<(&'static str, Interval)> {
    let from = |t0_ns: i64, len_s: i64| Interval {
        t0_ns,
        t1_ns: t0_ns + len_s * NS_PER_S,
    };
    let hour_in = s.start_ns + 3600 * NS_PER_S;
    vec![
        ("5 h", whole(s)),
        ("1 h", from(hour_in, 3600)),
        ("10 min", from(short_t0, 600)),
        ("1 min", from(short_t0, 60)),
        ("10 s", from(short_t0, 10)),
    ]
}

fn whole(s: &SessionSchema) -> Interval {
    Interval {
        t0_ns: s.start_ns,
        t1_ns: s.end_ns,
    }
}

/// What `measure` saw: the warm up request, the answer rows and the timed runs.
struct Measured {
    warmup: Option<Duration>,
    rows: usize,
    runs: Vec<Duration>,
}

/// One measured line of the printed table.
struct Line {
    case: String,
    window: String,
    m: Measured,
    /// The answer must hold at least this many rows, so a query that answers 200 with nothing
    /// does not pass as fast. The floors sit a little below the rows of the seed 1 session.
    min_rows: usize,
    /// None: report only.
    target: Option<Duration>,
}

impl Line {
    fn new(
        case: &str,
        window: &str,
        m: Measured,
        min_rows: usize,
        target: Option<Duration>,
    ) -> Self {
        Line {
            case: case.to_string(),
            window: window.to_string(),
            m,
            min_rows,
            target,
        }
    }

    fn max(&self) -> Duration {
        self.m.runs.iter().copied().max().unwrap_or_default()
    }

    fn fast_enough(&self) -> bool {
        self.target.is_none_or(|t| self.max() < t)
    }

    fn has_rows(&self) -> bool {
        self.m.rows >= self.min_rows
    }
}

fn ms(d: Duration) -> String {
    format!("{:.1}", d.as_secs_f64() * 1000.0)
}

/// Prints the lines as a Markdown table and fails when a line misses its target or answers fewer
/// rows than its floor. The warm up time is printed, not asserted (the first request of a test
/// opens the session).
fn report(title: &str, lines: &[Line]) {
    println!("\n### {title}\n");
    let header = [
        "Case",
        "Window",
        "Answer rows (min)",
        "Warm up (ms)",
        "Runs (ms)",
        "Max (ms)",
        "Target",
        "Result",
    ];
    println!("| {} |", header.join(" | "));
    println!("|---|---|---|---|---|---|---|---|");
    for l in lines {
        let runs: Vec<String> = l.m.runs.iter().map(|d| ms(*d)).collect();
        let target = l
            .target
            .map_or_else(|| "none".to_string(), |t| format!("< {} ms", t.as_millis()));
        let result = match (l.has_rows(), l.target.is_some(), l.fast_enough()) {
            (false, _, _) => "FAIL (rows)",
            (true, false, _) => "report only",
            (true, true, true) => "pass",
            (true, true, false) => "FAIL",
        };
        println!(
            "| {} | {} | {} ({}) | {} | {} | {} | {target} | {result} |",
            l.case,
            l.window,
            l.m.rows,
            l.min_rows,
            l.m.warmup.map_or_else(|| "-".to_string(), ms),
            runs.join(", "),
            ms(l.max())
        );
    }
    let failed: Vec<String> = lines
        .iter()
        .filter(|l| !l.fast_enough() || !l.has_rows())
        .map(|l| {
            format!(
                "{} ({}): {} ms, {} rows (min {})",
                l.case,
                l.window,
                ms(l.max()),
                l.m.rows,
                l.min_rows
            )
        })
        .collect();
    assert!(
        failed.is_empty(),
        "missed targets or row floors: {failed:?}"
    );
}

/// One warm up request, then `RUNS` timed ones.
async fn measure(
    app: &Router,
    method: Method,
    path: &str,
    body: Option<&Value>,
    count_rows: fn(&[u8]) -> usize,
) -> Measured {
    let (warmup, bytes) = timed(app, method.clone(), path, body).await;
    let rows = count_rows(&bytes);
    let mut runs = Vec::with_capacity(RUNS);
    for _ in 0..RUNS {
        runs.push(timed(app, method.clone(), path, body).await.0);
    }
    Measured {
        warmup: Some(warmup),
        rows,
        runs,
    }
}

/// Intervals of all results of a `POST .../conditions` answer.
fn json_len(bytes: &[u8]) -> usize {
    let v: Value = serde_json::from_slice(bytes).unwrap();
    v.as_array().map_or(0, |a| {
        a.iter()
            .map(|r| r["intervals"].as_array().map_or(0, Vec::len))
            .sum()
    })
}

fn state_is(value: &str, mode: CondMode) -> Condition {
    compare(
        "state",
        "autonomy_manager_state.state",
        CondOp::Eq,
        json!(value),
        None,
        mode,
    )
}

/// A time series case: name, view, conditions, start of the short windows (ns) and the row
/// floors per window (5 h, 1 h, 10 min, 1 min, 10 s).
type TsCase = (&'static str, ViewSpec, Vec<Condition>, i64, [usize; 5]);

/// The longest HALT interval of the session (from `POST .../conditions`).
async fn longest_halt(app: &Router, p: &Prepared, s: &SessionSchema) -> Interval {
    let body = json!({
        "conditions": [state_is("HALT", CondMode::Highlight)],
        "window": whole(s),
    });
    let (_, bytes) = timed(app, Method::POST, &path(p, "conditions"), Some(&body)).await;
    let answer: Vec<ConditionResult> = serde_json::from_slice(&bytes).unwrap();
    answer[0]
        .intervals
        .iter()
        .copied()
        .max_by_key(Interval::len_ns)
        .expect("a HALT interval")
}

#[test]
#[ignore = "performance check on a generated 5 h session; run in release with --ignored"]
fn reopen_under_two_seconds() {
    let _lock = LOCK.lock().unwrap_or_else(PoisonError::into_inner);
    let p = prepared();
    let rt = runtime();
    let mut lines = Vec::new();
    for run in 1..=3 {
        let (elapsed, rows) = rt.block_on(async {
            let started = Instant::now();
            let app = fresh_app(p);
            let s = schema(&app, p).await;
            let body = query(
                view(ViewKind::TimeSeries, vec![enc("vesc1_current.data")]),
                whole(&s),
                vec![],
            );
            let (_, bytes) = timed(&app, Method::POST, &path(p, "query"), Some(&body)).await;
            (started.elapsed(), arrow_rows(&bytes))
        });
        let m = Measured {
            warmup: None,
            rows,
            runs: vec![elapsed],
        };
        let case = format!(
            "reopen {run}: new state + router, GET schema, first POST query (vesc1_current.data)"
        );
        // 1500 px: 2 points per pixel.
        lines.push(Line::new(&case, "5 h", m, 3000, Some(REOPEN)));
    }
    report("Reopen", &lines);
}

#[test]
#[ignore = "performance check on a generated 5 h session; run in release with --ignored"]
fn time_series_queries_under_200_ms_at_every_zoom() {
    let _lock = LOCK.lock().unwrap_or_else(PoisonError::into_inner);
    let p = prepared();
    let rt = runtime();
    rt.block_on(async {
        let app = fresh_app(p);
        let s = schema(&app, p).await;
        let hour_in = s.start_ns + 3600 * NS_PER_S;
        let halt = longest_halt(&app, p, &s).await;
        println!(
            "longest HALT interval: {:.0} s to {:.0} s into the session",
            (halt.t0_ns - s.start_ns) as f64 / 1e9,
            (halt.t1_ns - s.start_ns) as f64 / 1e9
        );
        let can = "rover_can_driver_devices_status";
        let mut split = view(
            ViewKind::TimeSeries,
            vec![enc(&format!("{can}.data[].restart_counter"))],
        );
        split.encodings.split = Some(enc(&format!("{can}.data[].device_name")));
        // Two topics aligned on one: the state of another topic split onto the current's times
        // (the frame of align::aligned_frame inside run_group, M2.3).
        let mut aligned = view(ViewKind::TimeSeries, vec![enc("vesc1_current.data")]);
        aligned.encodings.split = Some(enc("autonomy_manager_state.state"));
        aligned.align = Some(Align {
            base: "vesc1_current".into(),
            method: AlignMethod::Previous,
            tolerance_s: None,
        });
        // A series on header stamps with an Only condition: keep_window widens the keep set by
        // the stamp latency (M2.2-F1). Its short windows start in the longest HALT interval, so
        // they keep rows.
        let stamped = view(
            ViewKind::TimeSeries,
            vec![Encoding {
                use_stamp: true,
                ..enc("robot_pose.pose.position.x")
            }],
        );
        let cases: Vec<TsCase> = vec![
            (
                "vesc1_current.data",
                view(ViewKind::TimeSeries, vec![enc("vesc1_current.data")]),
                vec![],
                hour_in,
                [3000, 3000, 1100, 110, 18],
            ),
            (
                "vesc1_current.data + vesc1_temperature.data (two topics, own times)",
                view(
                    ViewKind::TimeSeries,
                    vec![enc("vesc1_current.data"), enc("vesc1_temperature.data")],
                ),
                vec![],
                hour_in,
                [4700, 3300, 1150, 115, 19],
            ),
            (
                "can data[].restart_counter split by data[].device_name",
                split,
                vec![],
                hour_in,
                [21000, 6300, 1000, 100, 20],
            ),
            (
                "aligned: vesc1_current.data split by autonomy_manager_state.state, \
                 align on vesc1_current",
                aligned,
                vec![],
                hour_in,
                [3000, 6900, 1100, 110, 18],
            ),
            (
                "use_stamp: robot_pose.pose.position.x on stamps, Only state == HALT \
                 (keep_window); short windows in the longest HALT interval",
                stamped,
                vec![state_is("HALT", CondMode::Only)],
                halt.t0_ns,
                [2400, 60, 570, 55, 9],
            ),
            (
                "joint_states.position[0] (largest topic, 19 joints per record)",
                view(ViewKind::TimeSeries, vec![enc("joint_states.position[0]")]),
                vec![],
                hour_in,
                [3000, 3000, 1150, 115, 19],
            ),
        ];
        let mut lines = Vec::new();
        for (case, spec, conds, short_t0, floors) in cases {
            for ((name, window), min_rows) in windows(&s, short_t0).into_iter().zip(floors) {
                let body = query(spec.clone(), window, conds.clone());
                let url = path(p, "query");
                let m = measure(&app, Method::POST, &url, Some(&body), arrow_rows).await;
                lines.push(Line::new(case, name, m, min_rows, Some(INTERACTIVE)));
            }
        }
        report("Time series", &lines);
    });
}

#[test]
#[ignore = "performance check on a generated 5 h session; run in release with --ignored"]
fn two_d_kinds_on_whole_session_under_200_ms() {
    let _lock = LOCK.lock().unwrap_or_else(PoisonError::into_inner);
    let p = prepared();
    let rt = runtime();
    rt.block_on(async {
        let app = fresh_app(p);
        let s = schema(&app, p).await;
        let (px, py) = ("robot_pose.pose.position.x", "robot_pose.pose.position.y");
        let radio = "routerboard_base_link_2_4ghz";
        let signal = format!("{radio}.signal_dbm");
        let binned = |field: &str, bin: Bin| Encoding {
            bin: Some(bin),
            ..enc(field)
        };
        let of = |field: &str, aggregate: Aggregate| Encoding {
            aggregate: Some(aggregate),
            ..enc(field)
        };
        let on = |base: &str| {
            Some(Align {
                base: base.to_owned(),
                method: AlignMethod::Nearest,
                tolerance_s: None,
            })
        };
        let minute = Bin::TimeNs(60 * NS_PER_S);

        let mut path_by_signal = view(ViewKind::Map2d, vec![enc(py)]);
        path_by_signal.encodings.x = Some(enc(px));
        path_by_signal.encodings.color = Some(enc(&signal));
        path_by_signal.align = on("robot_pose");
        let mut heatmap = view(ViewKind::Map2d, vec![binned(py, Bin::Width(2.0))]);
        heatmap.encodings.x = Some(binned(px, Bin::Width(2.0)));
        heatmap.encodings.color = Some(of(&signal, Aggregate::Median));
        heatmap.align = on(radio);
        let mut bar = view(
            ViewKind::Bar,
            vec![
                of("vesc1_current.data", Aggregate::Mean),
                of("vesc1_temperature.data", Aggregate::Max),
            ],
        );
        bar.encodings.x = Some(binned(FieldRef::TIME, minute));
        let mut histogram = view(ViewKind::Histogram, vec![]);
        histogram.encodings.x = Some(enc("vesc1_current.data"));
        // The largest topic, with bins so narrow that the server makes them wider.
        let mut raised = view(ViewKind::Scatter, vec![]);
        raised.encodings.x = Some(binned(FieldRef::TIME, Bin::TimeNs(NS_PER_S)));
        raised.encodings.y = vec![binned("joint_states.position[0]", Bin::Width(0.001))];

        // The topic with most samples, in almost as many bins as a result can have.
        let mut fast = view(
            ViewKind::Bar,
            vec![of("obrotowa_enabled.data", Aggregate::Mean)],
        );
        fast.encodings.x = Some(binned(FieldRef::TIME, Bin::TimeNs(NS_PER_S)));

        let summary = view(
            ViewKind::Summary,
            vec![
                of("vesc1_current.data", Aggregate::Median),
                enc("autonomy_manager_state.state"),
                enc("obrotowa_enabled.data"),
                enc("rover_can_driver_devices_status.data[].restart_counter"),
            ],
        );

        let mut lines = Vec::new();
        for (case, spec, min_rows) in [
            (
                "points: map2d of robot_pose colored by signal_dbm, align nearest on robot_pose",
                path_by_signal,
                17_000,
            ),
            (
                "heatmap: map2d in 2 m cells, median signal_dbm, align nearest on its topic",
                heatmap,
                18,
            ),
            (
                "bar: @time in 1 min bins, mean vesc1_current.data and max vesc1_temperature.data",
                bar,
                600,
            ),
            (
                "histogram: vesc1_current.data, automatic width",
                histogram,
                12,
            ),
            (
                "scatter heatmap: @time in 1 s bins by joint_states.position[0] in 0.001 bins \
                 (made wider for max_bins)",
                raised,
                16_000,
            ),
            (
                "bar: @time in 1 s bins, mean obrotowa_enabled.data (9 Hz, the topic with most samples)",
                fast,
                17_500,
            ),
            (
                "summary: median current, time in state of an enum and of a 9 Hz bool, \
                 default statistics of a child table field",
                summary,
                10,
            ),
        ] {
            let body = query(spec, whole(&s), vec![]);
            let url = path(p, "query");
            let m = measure(&app, Method::POST, &url, Some(&body), arrow_rows).await;
            lines.push(Line::new(case, "5 h", m, min_rows, Some(INTERACTIVE)));
        }
        report("M3 kinds", &lines);
    });
}

#[test]
#[ignore = "performance check on a generated 5 h session; run in release with --ignored"]
fn conditions_on_whole_session_under_200_ms() {
    let _lock = LOCK.lock().unwrap_or_else(PoisonError::into_inner);
    let p = prepared();
    let rt = runtime();
    rt.block_on(async {
        let app = fresh_app(p);
        let s = schema(&app, p).await;
        let mut lines = Vec::new();
        // (case, threshold, row floor). `> 40` matches nothing in the generated session (the
        // model draws 25 +- 5 A), so its answer holds only the HALT intervals (6); `> 28` matches.
        for (case, threshold, min_rows) in [
            ("state == HALT and vesc1_current.data > 40 for 2 s", 40.0, 5),
            (
                "state == HALT and vesc1_current.data > 28 for 2 s (non empty)",
                28.0,
                120,
            ),
        ] {
            let current = compare(
                "current",
                "vesc1_current.data",
                CondOp::Gt,
                json!(threshold),
                Some(2.0),
                CondMode::Highlight,
            );
            let body = json!({
                "conditions": [state_is("HALT", CondMode::Highlight), current],
                "window": whole(&s),
            });
            let url = path(p, "conditions");
            // The first two calls on a fresh connection pool: the second shows what a repeated
            // evaluation costs (condition_intervals reads the whole topics on every call, M2.4).
            let fresh = fresh_app(p);
            let (first, bytes) = timed(&fresh, Method::POST, &url, Some(&body)).await;
            let (second, _) = timed(&fresh, Method::POST, &url, Some(&body)).await;
            let m = Measured {
                warmup: None,
                rows: json_len(&bytes),
                runs: vec![first, second],
            };
            let first_second = format!("{case}: first and second call on a fresh server");
            lines.push(Line::new(
                &first_second,
                "5 h",
                m,
                min_rows,
                Some(INTERACTIVE),
            ));
            let m = measure(&app, Method::POST, &url, Some(&body), json_len).await;
            lines.push(Line::new(case, "5 h", m, min_rows, Some(INTERACTIVE)));
        }
        // The same conditions as Only on a time series of the whole session.
        let only = vec![
            state_is("HALT", CondMode::Only),
            compare(
                "current",
                "vesc1_current.data",
                CondOp::Gt,
                json!(28.0),
                Some(2.0),
                CondMode::Only,
            ),
        ];
        let body = query(
            view(ViewKind::TimeSeries, vec![enc("vesc1_current.data")]),
            whole(&s),
            only,
        );
        let m = measure(
            &app,
            Method::POST,
            &path(p, "query"),
            Some(&body),
            arrow_rows,
        )
        .await;
        let case = "time series vesc1_current.data with both as Only (> 28)";
        lines.push(Line::new(case, "5 h", m, 1400, Some(INTERACTIVE)));
        report("Conditions", &lines);
    });
}

/// A condition in the noise of a signal: `joint_states.velocity[8]` is noise around 0 at 2 Hz, so
/// `> 0` changes at every other sample and the keep set has about 9000 intervals.
#[test]
#[ignore = "performance check on a generated 5 h session; run in release with --ignored"]
fn thousands_of_keep_intervals_under_200_ms() {
    let _lock = LOCK.lock().unwrap_or_else(PoisonError::into_inner);
    let p = prepared();
    let rt = runtime();
    rt.block_on(async {
        let app = fresh_app(p);
        let s = schema(&app, p).await;
        let current = "vesc1_current.data";
        let velocity = "joint_states.velocity[8]";
        let noisy = |mode| compare("noisy", velocity, CondOp::Gt, json!(0.0), None, mode);
        let mut lines = Vec::new();
        let body = json!({ "conditions": [noisy(CondMode::Highlight)], "window": whole(&s) });
        let url = path(p, "conditions");
        let m = measure(&app, Method::POST, &url, Some(&body), json_len).await;
        lines.push(Line::new(
            "conditions: joint_states.velocity[8] > 0",
            "5 h",
            m,
            // the condition and @highlight, at least 5000 each
            10_000,
            Some(INTERACTIVE),
        ));
        let two = vec![enc(current), enc("vesc1_temperature.data")];
        for (case, kind, y, min_rows) in [
            (
                "time series, 1 Y",
                ViewKind::TimeSeries,
                vec![enc(current)],
                3000,
            ),
            ("time series, 2 Y", ViewKind::TimeSeries, two, 3000),
            ("table", ViewKind::Table, vec![enc(current)], 10_000),
            (
                "events, change lane",
                ViewKind::Events,
                vec![enc(current)],
                10_000,
            ),
            (
                "summary, time in state of a 9 Hz bool",
                ViewKind::Summary,
                vec![enc(current), enc("obrotowa_enabled.data")],
                5,
            ),
        ] {
            let body = query(view(kind, y), whole(&s), vec![noisy(CondMode::Only)]);
            let url = path(p, "query");
            let m = measure(&app, Method::POST, &url, Some(&body), arrow_rows).await;
            let case = format!("{case}, Only joint_states.velocity[8] > 0");
            lines.push(Line::new(&case, "5 h", m, min_rows, Some(INTERACTIVE)));
        }
        report("Thousands of keep intervals", &lines);
    });
}

#[test]
#[ignore = "performance check on a generated 5 h session; run in release with --ignored"]
fn timeline_and_events_on_whole_session() {
    let _lock = LOCK.lock().unwrap_or_else(PoisonError::into_inner);
    let p = prepared();
    let rt = runtime();
    rt.block_on(async {
        let app = fresh_app(p);
        let s = schema(&app, p).await;
        let w = whole(&s);
        let mut lines = Vec::new();
        let view_entries = [
            "vesc1_current",
            "vesc1_temperature",
            "rover_can_driver_devices_status",
            "autonomy_manager_state",
            "robot_pose",
            "joint_states",
            "obrotowa_enabled",
        ];
        let all: Vec<&str> = s.topics.iter().map(|t| t.entry.as_str()).collect();
        let bins = AVAILABILITY_BINS as usize;
        // One row per entry and bin.
        for (case, entries, target) in [
            (
                format!("availability, {} entries of open views", view_entries.len()),
                view_entries.to_vec(),
                Some(INTERACTIVE),
            ),
            (
                format!("availability, all {} entries", all.len()),
                all.clone(),
                None,
            ),
        ] {
            let url = path(
                p,
                &format!(
                    "availability?entries={}&t0={}&t1={}&bins={AVAILABILITY_BINS}",
                    entries.join(","),
                    w.t0_ns,
                    w.t1_ns
                ),
            );
            let m = measure(&app, Method::GET, &url, None, arrow_rows).await;
            let case = format!("{case}, {AVAILABILITY_BINS} bins");
            lines.push(Line::new(&case, "5 h", m, entries.len() * bins, target));
        }
        let url = path(p, &format!("timeline-events?t0={}&t1={}", w.t0_ns, w.t1_ns));
        let m = measure(&app, Method::GET, &url, None, arrow_rows).await;
        lines.push(Line::new(
            "timeline-events",
            "5 h",
            m,
            2000,
            Some(INTERACTIVE),
        ));
        // Events views: the fastest state lane of the model (a Bool at 9 Hz that never changes,
        // so one band; the model has no fast enum), its most changing enum (20 changes per hour)
        // and fast floats (a change marker per sample, below query_max_table_rows). Events of
        // child table fields are unsupported in M2.
        for (case, field, min_rows) in [
            (
                "events, fast state lane: obrotowa_enabled.data (Bool, 9 Hz)",
                "obrotowa_enabled.data",
                1,
            ),
            (
                "events, enum state lane: path_planner_state.state",
                "path_planner_state.state",
                90,
            ),
            (
                "events, fast float change lane: vesc1_current.data (2 Hz)",
                "vesc1_current.data",
                34_000,
            ),
            (
                "events, fast float change lane: joint_states.position[0] (2 Hz)",
                "joint_states.position[0]",
                35_000,
            ),
        ] {
            let body = query(view(ViewKind::Events, vec![enc(field)]), w, vec![]);
            let m = measure(
                &app,
                Method::POST,
                &path(p, "query"),
                Some(&body),
                arrow_rows,
            )
            .await;
            lines.push(Line::new(case, "5 h", m, min_rows, Some(INTERACTIVE)));
        }
        // The cap path: a lane with more markers than query_max_table_rows (lowered here).
        let mut c = config(&p.data, &p.cache);
        c.query_max_table_rows = CAPPED_TABLE_ROWS;
        let capped = router(AppState::new(c).unwrap());
        let body = query(
            view(ViewKind::Events, vec![enc("vesc1_current.data")]),
            w,
            vec![],
        );
        let url = path(p, "query");
        let m = measure(&capped, Method::POST, &url, Some(&body), arrow_rows).await;
        let (_, bytes) = timed(&capped, Method::POST, &url, Some(&body)).await;
        assert_eq!(arrow_meta(&bytes, "rde.truncated"), "true");
        lines.push(Line::new(
            &format!("events, capped at {CAPPED_TABLE_ROWS} markers: vesc1_current.data"),
            "5 h",
            m,
            CAPPED_TABLE_ROWS as usize,
            Some(INTERACTIVE),
        ));
        report("Timeline and Events", &lines);
    });
}
