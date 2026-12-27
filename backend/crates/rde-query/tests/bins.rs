//! Binned results (M3.4): heatmaps, Bar and Histogram.

mod common;

use arrow::record_batch::RecordBatch;
use common::{align, cond_exclude_eq, map2d, req, req_with, scatter};
use rde_model::{
    Aggregate, Bin, Encoding, Encodings, ExportFormat, FieldRef, Interval, ViewKind, ViewSpec,
};
use rde_query::test_support::{
    Col, TestCache, at, build_session, col_f64, col_str, col_u64, enc, meta, null_stamps,
    on_change, open_fixture, open_fixture_with, periodic, start_ns, win,
};
use rde_query::{QueryError, QueryOptions, SessionQuery};
use serde_json::json;

const PX: &str = "robot_pose.pose.position.x";
const PY: &str = "robot_pose.pose.position.y";
const LINK: &str = "routerboard_base_link_2_4ghz.link_up";
const MINUTE: i64 = 60_000_000_000;

fn binned(field: &str, bin: Option<Bin>) -> Encoding {
    Encoding { bin, ..enc(field) }
}

fn agg(field: &str, aggregate: Aggregate) -> Encoding {
    Encoding {
        aggregate: Some(aggregate),
        ..enc(field)
    }
}

fn heat(x: &str, wx: f64, y: &str, wy: f64, color: &str, a: Aggregate) -> ViewSpec {
    let mut spec = map2d(x, y, None, None);
    spec.encodings.x = Some(binned(x, Some(Bin::Width(wx))));
    spec.encodings.y = vec![binned(y, Some(Bin::Width(wy)))];
    spec.encodings.color = Some(agg(color, a));
    spec
}

#[allow(clippy::too_many_arguments)]
fn heat_base(
    x: &str,
    wx: f64,
    y: &str,
    wy: f64,
    color: &str,
    a: Aggregate,
    base: &str,
) -> ViewSpec {
    ViewSpec {
        align: align(base),
        ..heat(x, wx, y, wy, color, a)
    }
}

fn one_d(kind: ViewKind, x: Encoding, y: Vec<Encoding>) -> ViewSpec {
    ViewSpec {
        kind,
        encodings: Encodings {
            x: Some(x),
            y,
            ..Encodings::default()
        },
        ..scatter("a.x", "a.y")
    }
}

fn hist(x: &str, bin: Option<Bin>) -> ViewSpec {
    one_d(ViewKind::Histogram, binned(x, bin), Vec::new())
}

fn bar(x: &str, bin: Option<Bin>, ys: &[(&str, Aggregate)]) -> ViewSpec {
    let ys = ys.iter().map(|(f, a)| agg(f, *a)).collect();
    one_d(ViewKind::Bar, binned(x, bin), ys)
}

fn scatter_binned(x: &str, bx: Bin, y: &str, by: Bin) -> ViewSpec {
    let mut spec = scatter(x, y);
    spec.encodings.x = Some(binned(x, Some(bx)));
    spec.encodings.y = vec![binned(y, Some(by))];
    spec
}

fn row_where(b: &RecordBatch, column: &str, value: f64) -> usize {
    col_f64(b, column)
        .iter()
        .position(|v| *v == Some(value))
        .unwrap_or_else(|| panic!("no row with {column} = {value}"))
}

fn rows_with_split(b: &RecordBatch, split: &str) -> Vec<usize> {
    let splits = col_str(b, "split");
    (0..b.num_rows())
        .filter(|&i| splits[i].as_deref() == Some(split))
        .collect()
}

fn sec(t0: f64, t1: f64) -> Interval {
    Interval {
        t0_ns: at(t0),
        t1_ns: at(t1),
    }
}

fn texts(values: &[&str]) -> Vec<Option<String>> {
    values.iter().map(|v| Some((*v).to_string())).collect()
}

fn invalid(q: &SessionQuery, spec: ViewSpec, w: Interval) -> String {
    match q.run(&req(spec, w)) {
        Err(QueryError::InvalidRequest(m)) => m,
        other => panic!("not InvalidRequest: {other:?}"),
    }
}

// The fixtures.

#[test]
fn heatmap_one_sample_cell_and_empty_cell() {
    let q = open_fixture("m3_bins");
    let w = win(&q, 0.0, 6.0);
    let spec = heat("probe.x", 2.0, "probe.y", 2.0, "probe.v", Aggregate::Median);
    let b = q.run(&req(spec, w)).unwrap();
    // The cell x0 = 0, y0 = 2 has no row.
    assert_eq!(b.num_rows(), 3);
    assert_eq!(col_f64(&b, "x0"), [0.0, 2.0, 2.0].map(Some));
    assert_eq!(col_f64(&b, "x1"), [2.0, 4.0, 4.0].map(Some));
    assert_eq!(col_f64(&b, "y0"), [0.0, 0.0, 2.0].map(Some));
    assert_eq!(col_f64(&b, "y1"), [2.0, 2.0, 4.0].map(Some));
    assert_eq!(col_f64(&b, "value"), [-70.0, -80.0, -60.0].map(Some));
    assert_eq!(col_u64(&b, "count"), [1, 3, 2].map(Some));
    assert_eq!(col_str(&b, "split"), [None, None, None]);
    assert_eq!(col_str(&b, "label"), [None, None, None]);
    let spec = heat("probe.x", 2.0, "probe.y", 2.0, "probe.v", Aggregate::Mean);
    let m = q.run(&req(spec, w)).unwrap();
    // One sample: mean and median are that sample.
    assert_eq!(col_f64(&m, "value")[0], Some(-70.0));
    for (key, value) in [
        ("rde.kind", "map2d"),
        ("rde.downsampled", "false"),
        ("rde.base_entry", "probe"),
        ("rde.rows_in_window", "6"),
        ("rde.rows_after_conditions", "6"),
        ("rde.unmatched_series", "[]"),
        ("rde.bucket_ns", "0"),
        ("rde.null_stamp_rows", "{}"),
        ("rde.bin_x", "2"),
        ("rde.bin_y", "2"),
        ("rde.bins_raised", "false"),
    ] {
        assert_eq!(meta(&m, key), value, "{key}");
    }
}

#[test]
fn heatmap_aggregates() {
    let q = open_fixture("m3_bins");
    for (a, v) in [
        (Aggregate::Mean, -76.666_667),
        (Aggregate::Min, -90.0),
        (Aggregate::Max, -60.0),
        (Aggregate::Sum, -230.0),
        (Aggregate::Count, 3.0),
        (Aggregate::First, -60.0),
        (Aggregate::Last, -90.0),
    ] {
        let spec = heat("probe.x", 2.0, "probe.y", 2.0, "probe.v", a);
        let b = q.run(&req(spec, win(&q, 0.0, 6.0))).unwrap();
        // The cell x0 = 2, y0 = 0.
        assert!((col_f64(&b, "value")[1].unwrap() - v).abs() < 1e-6, "{a:?}");
    }
}

#[test]
fn heatmap_median_of_an_even_count_is_between_the_two() {
    let q = open_fixture("m3_bins");
    let spec = heat(
        "probe.x",
        10.0,
        "probe.y",
        10.0,
        "probe.v",
        Aggregate::Median,
    );
    let b = q.run(&req(spec, win(&q, 0.0, 5.0))).unwrap();
    // -90, -80, -70, -60, -50
    assert_eq!(col_f64(&b, "value"), [Some(-70.0)]);
    let spec = heat(
        "probe.x",
        10.0,
        "probe.y",
        10.0,
        "probe.v",
        Aggregate::Median,
    );
    let b = q.run(&req(spec, win(&q, 0.0, 4.0))).unwrap();
    // -90, -80, -70, -60
    assert_eq!(col_f64(&b, "value"), [Some(-75.0)]);
}

#[test]
fn heatmap_without_color_counts_the_samples() {
    let q = open_fixture("m3_bins");
    let mut spec = heat("probe.x", 2.0, "probe.y", 2.0, "probe.v", Aggregate::Mean);
    spec.encodings.color = None;
    let b = q.run(&req(spec, win(&q, 0.0, 6.0))).unwrap();
    assert_eq!(col_f64(&b, "value"), [1.0, 3.0, 2.0].map(Some));
    assert_eq!(col_u64(&b, "count"), [1, 3, 2].map(Some));
}

#[test]
fn heatmap_bool_mean_is_share() {
    let q = open_fixture("m3_pose_gap");
    let base = "routerboard_base_link_2_4ghz";
    let spec = heat_base(PX, 10.0, PY, 10.0, LINK, Aggregate::Mean, base);
    let b = q.run(&req(spec, win(&q, 0.0, 180.0))).unwrap();
    let i = row_where(&b, "x0", 1010.0);
    assert!((col_f64(&b, "value")[i].unwrap() - 3.0 / 7.0).abs() < 1e-6);
    assert_eq!(col_u64(&b, "count")[i], Some(7));
    assert_eq!(meta(&b, "rde.base_entry"), base);
}

#[test]
fn heatmap_cells_raised_to_limit() {
    let opts = QueryOptions {
        max_bins: 2,
        ..QueryOptions::default()
    };
    let q = open_fixture_with("m3_bins", opts);
    let spec = heat("probe.x", 2.0, "probe.y", 2.0, "probe.v", Aggregate::Count);
    let b = q.run(&req(spec, win(&q, 0.0, 6.0))).unwrap();
    assert_eq!(b.num_rows(), 1);
    assert_eq!(col_u64(&b, "count"), [Some(6)]);
    assert_eq!(meta(&b, "rde.bin_x"), "4");
    assert_eq!(meta(&b, "rde.bin_y"), "4");
    assert_eq!(meta(&b, "rde.bins_raised"), "true");
}

#[test]
#[cfg_attr(
    not(has_scorpio),
    ignore = "needs the scorpio_interfaces definitions, see docs/schemas.md"
)]
fn histogram_enum_bins_by_label() {
    let q = open_fixture("m3_bins");
    // The states are 0, 1, 2, 1, 5, 1.
    let spec = hist("autonomy_manager_state.state", None);
    let b = q.run(&req(spec, win(&q, 0.0, 6.0))).unwrap();
    assert_eq!(
        col_str(&b, "label"),
        texts(&["IDLE", "EXECUTE", "HALT", "CANCEL"])
    );
    assert_eq!(col_f64(&b, "x0"), [0.0, 1.0, 2.0, 5.0].map(Some));
    assert_eq!(col_f64(&b, "x0"), col_f64(&b, "x1"));
    assert_eq!(col_u64(&b, "count"), [1, 3, 1, 1].map(Some));
    assert_eq!(meta(&b, "rde.bin_x"), "");
    assert_eq!(meta(&b, "rde.bin_y"), "");
}

#[test]
fn histogram_numeric_width() {
    let q = open_fixture("m3_bins");
    let spec = hist("probe.v", Some(Bin::Width(10.0)));
    let b = q.run(&req(spec, win(&q, 0.0, 6.0))).unwrap();
    assert_eq!(
        col_f64(&b, "x0"),
        [-90.0, -80.0, -70.0, -60.0, -50.0].map(Some)
    );
    assert_eq!(col_u64(&b, "count"), [1, 1, 2, 1, 1].map(Some));
    assert_eq!(col_f64(&b, "value"), [1.0, 1.0, 2.0, 1.0, 1.0].map(Some));
    assert!(col_f64(&b, "y0").iter().all(Option::is_none));
    assert!(col_f64(&b, "y1").iter().all(Option::is_none));
}

#[test]
fn histogram_numeric_auto_width() {
    let q = open_fixture("m3_bins");
    let b = q
        .run(&req(hist("probe.v", None), win(&q, 0.0, 6.0)))
        .unwrap();
    assert_eq!(meta(&b, "rde.bin_x"), "2");
}

#[test]
fn bar_time_bins_one_minute() {
    let q = open_fixture("m3_pose_gap");
    let start = start_ns(&q);
    let ys = [("vesc1_current.data", Aggregate::Mean)];
    let spec = bar("@time", Some(Bin::TimeNs(MINUTE)), &ys);
    let b = q.run(&req(spec, win(&q, 0.0, 180.0))).unwrap();
    assert_eq!(
        col_f64(&b, "x0"),
        [0, 1, 2].map(|k| Some((start + k * MINUTE) as f64))
    );
    assert_eq!(
        col_f64(&b, "x1"),
        [1, 2, 3].map(|k| Some((start + k * MINUTE) as f64))
    );
    assert_eq!(col_f64(&b, "value"), [10.0, 15.0, 20.0].map(Some));
    assert_eq!(col_u64(&b, "count"), [120, 120, 120].map(Some));
    assert_eq!(meta(&b, "rde.bin_x"), "60000000000");
}

#[test]
fn bar_bool_categories_count() {
    let q = open_fixture("m3_pose_gap");
    let b = q
        .run(&req(bar(LINK, None, &[]), win(&q, 0.0, 180.0)))
        .unwrap();
    assert_eq!(col_str(&b, "label"), texts(&["false", "true"]));
    assert_eq!(col_f64(&b, "x0"), [0.0, 1.0].map(Some));
    assert_eq!(col_f64(&b, "value"), [5.0, 55.0].map(Some));
}

#[test]
fn bar_several_y_split_by_field() {
    let q = open_fixture("m3_pose_gap");
    let ys = [
        ("vesc1_current.data", Aggregate::Mean),
        ("ping_2_4_ghz.data", Aggregate::Mean),
    ];
    let spec = bar("@time", Some(Bin::TimeNs(MINUTE)), &ys);
    let b = q.run(&req(spec, win(&q, 0.0, 180.0))).unwrap();
    assert_eq!(b.num_rows(), 6);
    let value = col_f64(&b, "value");
    let of = |split: &str| -> Vec<Option<f64>> {
        rows_with_split(&b, split)
            .iter()
            .map(|i| value[*i])
            .collect()
    };
    assert_eq!(of("ping_2_4_ghz.data"), [5.0, 50.0, 50.0].map(Some));
    assert_eq!(of("vesc1_current.data"), [10.0, 15.0, 20.0].map(Some));
    // Two topics, each on its own times: no base.
    assert_eq!(meta(&b, "rde.base_entry"), "");
}

#[test]
fn scatter_heatmap_time_by_value() {
    let q = open_fixture("m3_pose_gap");
    let spec = scatter_binned(
        "@time",
        Bin::TimeNs(MINUTE),
        "vesc1_current.data",
        Bin::Width(5.0),
    );
    let b = q.run(&req(spec, win(&q, 0.0, 180.0))).unwrap();
    assert_eq!(col_u64(&b, "count"), [120, 60, 60, 120].map(Some));
    assert_eq!(col_f64(&b, "y0"), [10.0, 10.0, 20.0, 20.0].map(Some));
}

#[test]
fn time_bin_on_non_time_is_invalid() {
    let q = open_fixture("m3_bins");
    invalid(&q, hist("probe.v", Some(Bin::TimeNs(1))), win(&q, 0.0, 6.0));
}

// Hand made sessions.

/// `s` has a row each second from 0 to 9: `v` = 0..9 with a nan at 9, `n` = 0, 0, 0, 1, 1, 1, 7,
/// 7, 7, 7, `name` from b, a, b, c (c for the rest). `slow` has a row at 0 and 5 s: 100, 200.
fn small() -> TestCache {
    let mut s = periodic("s", 1.0);
    s.t_ns = (0..10).map(|i| at(f64::from(i))).collect();
    let v = (0..10).map(|i| Some(if i == 9 { f64::NAN } else { f64::from(i) }));
    let names = ["b", "a", "b", "c", "c", "c", "c", "c", "c", "c"];
    s.cols = vec![
        ("v", Col::F64(v.collect())),
        (
            "n",
            Col::I64([0, 0, 0, 1, 1, 1, 7, 7, 7, 7].map(Some).to_vec()),
        ),
        ("name", Col::Text(names.map(Some).to_vec())),
    ];
    let mut slow = on_change("slow");
    slow.t_ns = vec![at(0.0), at(5.0)];
    slow.cols = vec![
        ("w", Col::F64(vec![Some(100.0), Some(200.0)])),
        ("ok", Col::Bool(vec![Some(false), Some(true)])),
    ];
    build_session(10.0, vec![s, slow], vec![])
}

#[test]
fn text_and_int_axes_are_categories() {
    let tc = small();
    let q = SessionQuery::open(&tc.cache).unwrap();
    let b = q.run(&req(hist("s.name", None), sec(0.0, 10.0))).unwrap();
    assert_eq!(col_str(&b, "label"), texts(&["a", "b", "c"]));
    assert_eq!(col_f64(&b, "x0"), [0.0, 1.0, 2.0].map(Some));
    assert_eq!(col_f64(&b, "x1"), [0.0, 1.0, 2.0].map(Some));
    assert_eq!(col_u64(&b, "count"), [1, 2, 7].map(Some));

    let b = q.run(&req(hist("s.n", None), sec(0.0, 10.0))).unwrap();
    assert_eq!(col_str(&b, "label"), texts(&["0", "1", "7"]));
    assert_eq!(col_f64(&b, "x0"), [0.0, 1.0, 7.0].map(Some));
    assert_eq!(col_u64(&b, "count"), [3, 3, 4].map(Some));

    // With a width an integer has bins as any number.
    let b = q
        .run(&req(hist("s.n", Some(Bin::Width(5.0))), sec(0.0, 10.0)))
        .unwrap();
    assert_eq!(col_f64(&b, "x0"), [0.0, 5.0].map(Some));
    assert_eq!(col_str(&b, "label"), [None, None]);
}

#[test]
fn label_is_of_the_y_axis_when_only_y_is_a_category() {
    let tc = small();
    let q = SessionQuery::open(&tc.cache).unwrap();
    let mut spec = map2d("s.v", "s.name", None, None);
    spec.encodings.x = Some(binned("s.v", Some(Bin::Width(5.0))));
    let b = q.run(&req(spec, sec(0.0, 10.0))).unwrap();
    assert_eq!(col_str(&b, "label"), texts(&["a", "b", "c", "c"]));
    assert_eq!(col_f64(&b, "y0"), [0.0, 1.0, 2.0, 2.0].map(Some));
    assert_eq!(col_f64(&b, "x0"), [0.0, 0.0, 0.0, 5.0].map(Some));
    assert_eq!(meta(&b, "rde.bin_y"), "");
}

#[test]
fn nan_is_no_value_and_cells_without_values_are_absent() {
    let tc = small();
    let q = SessionQuery::open(&tc.cache).unwrap();
    let second = Some(Bin::TimeNs(1_000_000_000));
    let b = q
        .run(&req(
            bar("@time", second, &[("s.v", Aggregate::Sum)]),
            sec(0.0, 10.0),
        ))
        .unwrap();
    assert_eq!(b.num_rows(), 9);
    assert_eq!(meta(&b, "rde.rows_in_window"), "10");
    assert_eq!(meta(&b, "rde.rows_after_conditions"), "10");
    // On the axis a nan has no bin either.
    let b = q
        .run(&req(hist("s.v", Some(Bin::Width(5.0))), sec(0.0, 10.0)))
        .unwrap();
    assert_eq!(col_u64(&b, "count"), [5, 4].map(Some));
}

#[test]
fn default_aggregate_is_mean_for_numbers_and_count_for_the_rest() {
    let tc = small();
    let q = SessionQuery::open(&tc.cache).unwrap();
    let run = |field: &str| {
        let x = binned("@time", Some(Bin::TimeNs(5_000_000_000)));
        let spec = one_d(ViewKind::Bar, x, vec![enc(field)]);
        col_f64(&q.run(&req(spec, sec(0.0, 10.0))).unwrap(), "value")
    };
    assert_eq!(run("s.v"), [2.0, 6.5].map(Some));
    assert_eq!(run("s.name"), [5.0, 5.0].map(Some));
    assert_eq!(run("slow.ok"), [1.0, 1.0].map(Some));
}

#[test]
fn bar_over_time_without_a_bin_takes_a_round_one() {
    let tc = small();
    let q = SessionQuery::open(&tc.cache).unwrap();
    let width = |t1: f64| {
        let spec = bar("@time", None, &[("s.v", Aggregate::Mean)]);
        meta(&q.run(&req(spec, sec(0.0, t1))).unwrap(), "rde.bin_x")
    };
    // A 20th of the window, rounded up to a round time.
    assert_eq!(width(10.0), "500000000");
    assert_eq!(width(180.0), (10 * 1_000_000_000_i64).to_string());
    assert_eq!(width(5.0 * 3600.0), (15 * MINUTE).to_string());
    assert_eq!(width(30.0 * 24.0 * 3600.0), (48 * 60 * MINUTE).to_string());
}

#[test]
fn auto_width_of_equal_values_is_one() {
    let tc = small();
    let q = SessionQuery::open(&tc.cache).unwrap();
    let b = q.run(&req(hist("s.v", None), sec(3.0, 4.0))).unwrap();
    assert_eq!(meta(&b, "rde.bin_x"), "1");
    assert_eq!(col_f64(&b, "x0"), [Some(3.0)]);
    assert_eq!(col_f64(&b, "x1"), [Some(4.0)]);
}

#[test]
fn bar_of_a_value_matches_several_y_onto_one_base() {
    let tc = small();
    let q = SessionQuery::open(&tc.cache).unwrap();
    let ys = [("slow.w", Aggregate::Last), ("s.v", Aggregate::Max)];
    let mut spec = bar("s.n", None, &ys);
    spec.align = align("s");
    let b = q.run(&req(spec, sec(0.0, 10.0))).unwrap();
    assert_eq!(meta(&b, "rde.base_entry"), "s");
    assert_eq!(meta(&b, "rde.rows_in_window"), "10");
    assert_eq!(
        col_str(&b, "split"),
        texts(&["s.v", "s.v", "s.v", "slow.w", "slow.w", "slow.w"])
    );
    assert_eq!(
        col_f64(&b, "value"),
        [2.0, 5.0, 8.0, 100.0, 200.0, 200.0].map(Some)
    );
    assert_eq!(col_u64(&b, "count"), [3, 3, 3, 3, 3, 4].map(Some));
}

#[test]
fn bar_over_time_ignores_the_base_for_its_values_and_the_size() {
    let tc = small();
    let q = SessionQuery::open(&tc.cache).unwrap();
    let ys = [("slow.w", Aggregate::Mean)];
    let mut spec = bar("@time", Some(Bin::TimeNs(5_000_000_000)), &ys);
    spec.align = align("s");
    spec.encodings.size = Some(enc("s.name"));
    let b = q.run(&req(spec, sec(0.0, 10.0))).unwrap();
    assert_eq!(col_f64(&b, "value"), [100.0, 200.0].map(Some));
    assert_eq!(col_u64(&b, "count"), [1, 1].map(Some));
    assert_eq!(meta(&b, "rde.base_entry"), "slow");
}

#[test]
fn size_is_ignored_by_a_heatmap() {
    let tc = small();
    let q = SessionQuery::open(&tc.cache).unwrap();
    let mut spec = heat("s.v", 5.0, "s.n", 5.0, "s.v", Aggregate::Count);
    spec.encodings.size = Some(enc("s.name"));
    let b = q.run(&req(spec, sec(0.0, 10.0))).unwrap();
    assert_eq!(b.num_rows(), 3);
}

#[test]
fn split_gives_one_group_per_value_in_order() {
    let tc = small();
    let q = SessionQuery::open(&tc.cache).unwrap();
    let mut spec = hist("s.n", None);
    spec.encodings.split = Some(enc("s.name"));
    let b = q.run(&req(spec, sec(0.0, 10.0))).unwrap();
    assert_eq!(col_str(&b, "split"), texts(&["a", "b", "c", "c"]));
    assert_eq!(col_f64(&b, "x0"), [0.0, 0.0, 1.0, 7.0].map(Some));
    assert_eq!(col_u64(&b, "count"), [1, 2, 3, 4].map(Some));
}

#[test]
fn split_matched_from_another_topic_keeps_the_times_of_the_y() {
    let tc = small();
    let q = SessionQuery::open(&tc.cache).unwrap();
    let ys = [("s.v", Aggregate::Count)];
    let mut spec = bar("@time", Some(Bin::TimeNs(10_000_000_000)), &ys);
    spec.encodings.split = Some(enc("slow.ok"));
    let b = q.run(&req(spec, sec(0.0, 10.0))).unwrap();
    assert_eq!(col_str(&b, "split"), texts(&["false", "true"]));
    assert_eq!(col_u64(&b, "count"), [5, 4].map(Some));
    assert_eq!(meta(&b, "rde.base_entry"), "s");
}

#[test]
fn split_beyond_15_values_is_other() {
    // Value k (0..17) has k + 1 rows: the two smallest do not make it.
    let mut t = periodic("t", 0.1);
    let values: Vec<i64> = (0..17).flat_map(|k| vec![k; k as usize + 1]).collect();
    t.t_ns = (0..values.len()).map(|i| at(i as f64 * 0.1)).collect();
    t.cols = vec![
        ("k", Col::I64(values.iter().copied().map(Some).collect())),
        ("one", Col::F64(vec![Some(1.0); values.len()])),
    ];
    let tc = build_session(60.0, vec![t], vec![]);
    let q = SessionQuery::open(&tc.cache).unwrap();
    let mut spec = hist("t.one", Some(Bin::Width(1.0)));
    spec.encodings.split = Some(enc("t.k"));
    let b = q.run(&req(spec, sec(0.0, 60.0))).unwrap();
    assert_eq!(b.num_rows(), 16);
    assert!(rows_with_split(&b, "0").is_empty() && rows_with_split(&b, "1").is_empty());
    let other = rows_with_split(&b, "__other__");
    assert_eq!(col_u64(&b, "count")[other[0]], Some(3));
    assert_eq!(col_u64(&b, "count")[rows_with_split(&b, "2")[0]], Some(3));
}

#[test]
fn conditions_drop_rows_by_receive_time() {
    // Stamped 5 s before they are received; `slow.ok` is false until 5 s.
    let mut pose = periodic("pose", 1.0);
    pose.t_ns = (0..10).map(|s| at(f64::from(s))).collect();
    pose.stamp_ns = Some((0..10).map(|s| at(f64::from(s) - 5.0)).collect());
    pose.cols = vec![("x", Col::F64((0..10).map(|s| Some(f64::from(s))).collect()))];
    let mut slow = on_change("slow");
    slow.t_ns = vec![at(0.0), at(7.0)];
    slow.cols = vec![("ok", Col::Bool(vec![Some(false), Some(true)]))];
    let tc = build_session(10.0, vec![pose, slow], vec![]);
    null_stamps(&tc.cache, "pose", &[9]);
    let q = SessionQuery::open(&tc.cache).unwrap();
    let mut spec = bar(
        FieldRef::TIME,
        Some(Bin::TimeNs(1_000_000_000)),
        &[("pose.x", Aggregate::Mean)],
    );
    spec.encodings.x.as_mut().unwrap().use_stamp = true;
    let cond = cond_exclude_eq("slow.ok", json!(false));
    let b = q.run(&req_with(spec, sec(0.0, 10.0), vec![cond])).unwrap();
    // Stamps 0..3 s (received 5..8 s), of which the condition leaves those received from 7 s on.
    assert_eq!(col_f64(&b, "value"), [7.0, 8.0].map(Some));
    assert_eq!(col_f64(&b, "x0"), [2.0, 3.0].map(|s| Some(at(s) as f64)));
    assert_eq!(meta(&b, "rde.rows_in_window"), "4");
    assert_eq!(meta(&b, "rde.rows_after_conditions"), "2");
    assert_eq!(
        meta(&b, "rde.null_stamp_rows"),
        json!({ "pose.x": 1 }).to_string()
    );
}

#[test]
fn time_bins_are_raised_too_and_start_at_the_session_start() {
    let tc = small();
    let opts = QueryOptions {
        max_bins: 3,
        ..QueryOptions::default()
    };
    let q = SessionQuery::open_with(&tc.cache, opts).unwrap();
    let ys = [("s.n", Aggregate::Count)];
    let spec = bar("@time", Some(Bin::TimeNs(1_000_000_000)), &ys);
    let b = q.run(&req(spec, sec(1.0, 10.0))).unwrap();
    assert_eq!(meta(&b, "rde.bin_x"), "4000000000");
    assert_eq!(
        col_f64(&b, "x0"),
        [0.0, 4.0, 8.0].map(|s| Some(at(s) as f64))
    );
    assert_eq!(col_u64(&b, "count"), [3, 4, 2].map(Some));
}

fn limited(tc: &TestCache, max_bins: u32) -> SessionQuery {
    let opts = QueryOptions {
        max_bins,
        ..QueryOptions::default()
    };
    SessionQuery::open_with(&tc.cache, opts).unwrap()
}

#[test]
fn named_categories_are_never_raised() {
    let tc = small();
    let q = limited(&tc, 1);
    for (field, n) in [("s.name", 3), ("slow.ok", 2)] {
        let b = q.run(&req(hist(field, None), sec(0.0, 10.0))).unwrap();
        assert_eq!(b.num_rows(), n);
        assert_eq!(meta(&b, "rde.bins_raised"), "false");
        assert_eq!(meta(&b, "rde.bin_x"), "");
    }
}

#[test]
fn too_many_whole_numbers_become_bins() {
    let tc = small();
    // 0, 1 and 7 are three categories; two bins of 2 or 4 hold them.
    let b = limited(&tc, 2)
        .run(&req(hist("s.n", None), sec(0.0, 10.0)))
        .unwrap();
    assert_eq!(meta(&b, "rde.bins_raised"), "true");
    assert_eq!(meta(&b, "rde.bin_x"), "2");
    assert_eq!(col_f64(&b, "x0"), [0.0, 6.0].map(Some));
    assert_eq!(col_f64(&b, "x1"), [2.0, 8.0].map(Some));
    assert_eq!(col_u64(&b, "count"), [6, 4].map(Some));
    assert_eq!(col_str(&b, "label"), [None, None]);
}

#[test]
fn bins_grow_until_the_result_fits() {
    let tc = small();
    for width in [1e-3, 1e-12, 1e-300] {
        let spec = hist("s.v", Some(Bin::Width(width)));
        let b = limited(&tc, 4).run(&req(spec, sec(0.0, 10.0))).unwrap();
        assert!(b.num_rows() <= 4, "{width}: {} rows", b.num_rows());
        assert_eq!(meta(&b, "rde.bins_raised"), "true");
        let edges = [col_f64(&b, "x0"), col_f64(&b, "x1")].concat();
        assert!(edges.iter().all(|v| v.is_some_and(f64::is_finite)));
        assert_eq!(col_u64(&b, "count").iter().flatten().sum::<u64>(), 9);
    }
}

#[test]
fn a_width_below_the_resolution_of_the_values_is_raised_without_a_limit_too() {
    let tc = small();
    let q = SessionQuery::open(&tc.cache).unwrap();
    let spec = hist("s.v", Some(Bin::Width(1e-310)));
    let mut out = Vec::new();
    q.export(&req(spec, sec(0.0, 10.0)), ExportFormat::Csv, &mut out)
        .unwrap();
    let text = String::from_utf8(out).unwrap();
    assert_eq!(text.lines().count(), 10, "{text}");
    assert!(!text.to_lowercase().contains("inf") && !text.to_lowercase().contains("nan"));
}

#[test]
fn the_export_has_every_bin() {
    let tc = small();
    let q = limited(&tc, 1);
    let spec = hist("s.v", Some(Bin::Width(1.0)));
    let mut out = Vec::new();
    q.export(&req(spec, sec(0.0, 10.0)), ExportFormat::Csv, &mut out)
        .unwrap();
    let text = String::from_utf8(out).unwrap();
    // The header and the values 0 to 8.
    assert_eq!(text.lines().count(), 10, "{text}");
}

#[test]
fn stamps_before_the_session_start_have_bins_before_it() {
    let mut pose = periodic("pose", 1.0);
    pose.t_ns = (0..4).map(|s| at(f64::from(s))).collect();
    pose.stamp_ns = Some((0..4).map(|s| at(f64::from(s) - 2.5)).collect());
    pose.cols = vec![("x", Col::F64((0..4).map(|s| Some(f64::from(s))).collect()))];
    let tc = build_session(10.0, vec![pose], vec![]);
    let q = SessionQuery::open(&tc.cache).unwrap();
    let ys = [("pose.x", Aggregate::Count)];
    let mut spec = bar("@time", Some(Bin::TimeNs(2_000_000_000)), &ys);
    spec.encodings.x.as_mut().unwrap().use_stamp = true;
    let b = q.run(&req(spec, sec(-5.0, 10.0))).unwrap();
    // Stamps -2.5, -1.5, -0.5 and 0.5 s.
    assert_eq!(
        col_f64(&b, "x0"),
        [-4.0, -2.0, 0.0].map(|s| Some(at(s) as f64))
    );
    assert_eq!(col_u64(&b, "count"), [1, 2, 1].map(Some));
}

#[test]
fn an_empty_window_gives_no_rows() {
    let tc = small();
    let q = SessionQuery::open(&tc.cache).unwrap();
    for spec in [hist("s.v", None), hist("s.name", None)] {
        let b = q.run(&req(spec, sec(9.5, 9.9))).unwrap();
        assert_eq!(b.num_rows(), 0);
        assert_eq!(b.num_columns(), 8);
        assert_eq!(meta(&b, "rde.unmatched_series"), "[]");
    }
}

#[test]
fn a_value_that_matches_nothing_is_unmatched() {
    let mut s = periodic("s", 1.0);
    s.t_ns = vec![at(0.0), at(1.0)];
    s.cols = vec![("x", Col::F64(vec![Some(0.0); 2]))];
    let mut late = on_change("late");
    late.t_ns = vec![at(5.0)];
    late.cols = vec![("v", Col::F64(vec![Some(1.0)]))];
    let tc = build_session(10.0, vec![s, late], vec![]);
    let q = SessionQuery::open(&tc.cache).unwrap();
    let mut spec = heat("s.x", 1.0, "s.x", 1.0, "late.v", Aggregate::Mean);
    spec.align = align("s");
    let b = q.run(&req(spec, sec(0.0, 3.0))).unwrap();
    assert_eq!(b.num_rows(), 0);
    assert_eq!(meta(&b, "rde.unmatched_series"), r#"["late.v"]"#);
}

#[test]
fn bad_requests_say_what_is_wrong() {
    let tc = small();
    let q = SessionQuery::open(&tc.cache).unwrap();
    let w = sec(0.0, 10.0);
    for width in [0.0, -1.0, f64::NAN, f64::INFINITY] {
        invalid(&q, hist("s.v", Some(Bin::Width(width))), w);
    }
    for ns in [0, -5] {
        let ys = [("s.v", Aggregate::Mean)];
        invalid(&q, bar("@time", Some(Bin::TimeNs(ns)), &ys), w);
    }
    let ys = [("s.v", Aggregate::Mean)];
    invalid(&q, bar("@time", Some(Bin::Width(5.0)), &ys), w);
    invalid(&q, hist("s.name", Some(Bin::Width(5.0))), w);

    let mut spec = bar(
        "s.n",
        None,
        &[("s.v", Aggregate::Mean), ("s.n", Aggregate::Mean)],
    );
    spec.encodings.split = Some(enc("s.name"));
    assert_eq!(invalid(&q, spec, w), "split_with_several_y");

    let mut spec = hist("s.v", None);
    spec.encodings.y = vec![enc("s.n")];
    assert_eq!(invalid(&q, spec, w), "histogram_takes_no_y");

    let mut spec = hist("s.v", None);
    spec.encodings.x = None;
    assert_eq!(invalid(&q, spec, w), "x_required");
    let mut spec = heat("s.v", 1.0, "s.n", 1.0, "s.v", Aggregate::Mean);
    spec.encodings.y.clear();
    assert_eq!(invalid(&q, spec, w), "x_and_y_required");

    // Time alone has no topic to count, and a text has no mean.
    assert_eq!(invalid(&q, hist("@time", None), w), "time_needs_a_field");
    invalid(&q, bar("s.n", None, &[("s.name", Aggregate::Mean)]), w);
}
