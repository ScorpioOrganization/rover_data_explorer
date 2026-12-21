//! Time series: each series at its own times, min/max downsampling, gap breaks (M2.2).

use std::fs::File;
use std::sync::Arc;

use arrow::array::{Array, ArrayRef, Int64Array};
use arrow::record_batch::RecordBatch;
use parquet::arrow::ArrowWriter;
use parquet::arrow::arrow_reader::ParquetRecordBatchReaderBuilder;
use rde_model::{Bin, CondExpr, CondMode, CondOp, Condition, Interval};
use rde_query::test_support::*;
use rde_query::{QueryError, QueryOptions, SessionQuery, meta};

/// Samples every `step_s` from `from_s` (inclusive) to `to_s` (exclusive).
fn times(from_s: f64, to_s: f64, step_s: f64) -> Vec<i64> {
    let n = ((to_s - from_s) / step_s).round() as usize;
    (0..n).map(|i| at(from_s + i as f64 * step_s)).collect()
}

fn topic(
    entry: &'static str,
    interval_s: f64,
    t_ns: Vec<i64>,
    values: Vec<Option<f64>>,
) -> TopicSpec {
    let mut t = periodic(entry, interval_s);
    t.t_ns = t_ns;
    t.cols = vec![("data", Col::F64(values))];
    t
}

/// vesc1_current every 0.5 s from 0 to 600 s at 5.0, one sample 42.0 at 300.0 s.
fn spike_session() -> TestCache {
    let t = times(0.0, 600.0, 0.5);
    let v = t
        .iter()
        .map(|&t| Some(if t == at(300.0) { 42.0 } else { 5.0 }))
        .collect();
    build_session(600.0, vec![topic("vesc1_current", 0.5, t, v)], vec![])
}

fn query(tc: &TestCache) -> SessionQuery {
    SessionQuery::open(&tc.cache).unwrap()
}

fn max_v_max(rows: &[SeriesRow]) -> f64 {
    rows.iter().filter_map(|r| r.3).fold(f64::MIN, f64::max)
}

#[test]
fn few_rows_come_back_raw() {
    let t = times(0.0, 50.0, 1.0);
    let v = (0..50).map(|i| Some(i as f64 * 0.5)).collect();
    let tc = build_session(
        600.0,
        vec![topic("vesc1_current", 1.0, t.clone(), v)],
        vec![],
    );
    let b = query(&tc)
        .run(&ts_request(&["vesc1_current.data"], (0.0, 600.0), 100))
        .unwrap();
    let rows = series(&b, "vesc1_current.data");
    assert_eq!(rows.len(), 50);
    for (i, r) in rows.iter().enumerate() {
        assert_eq!(r.0, t[i]);
        assert_eq!(r.1, Some(i as f64 * 0.5));
        assert_eq!(r.1, r.2);
        assert_eq!(r.1, r.3);
    }
    assert_eq!(meta(&b, meta::DOWNSAMPLED), "false");
    assert_eq!(meta(&b, meta::BUCKET_NS), "0");
}

#[test]
fn single_sample_spike_is_in_v_max_of_its_bucket() {
    let tc = spike_session();
    let b = query(&tc)
        .run(&ts_request(&["vesc1_current.data"], (0.0, 600.0), 100))
        .unwrap();
    let rows = series(&b, "vesc1_current.data");
    assert_eq!(meta(&b, meta::DOWNSAMPLED), "true");
    assert!(rows.len() <= 200);
    let w: i64 = meta(&b, meta::BUCKET_NS).parse().unwrap();
    assert_eq!(w, 6_000_000_000);
    let bucket = |t: i64| (t - at(0.0)) / w;
    assert!(
        rows.iter()
            .any(|r| bucket(r.0) == bucket(at(300.0)) && r.3 == Some(42.0))
    );
    assert_eq!(max_v_max(&rows), 42.0);
}

#[test]
fn spike_survives_every_zoom() {
    let tc = spike_session();
    let q = query(&tc);
    for window in [(0.0, 600.0), (250.0, 350.0), (299.0, 301.0)] {
        let b = q
            .run(&ts_request(&["vesc1_current.data"], window, 100))
            .unwrap();
        let rows = series(&b, "vesc1_current.data");
        assert!(rows.iter().any(|r| r.3 == Some(42.0)), "window {window:?}");
        // Inside the window but for the samples next to it in a zoom (R-M2-45).
        let zoomed = window != (0.0, 600.0);
        let edge = usize::from(zoomed);
        let inner = &rows[edge..rows.len() - edge];
        assert!(
            inner
                .iter()
                .all(|r| r.0 >= at(window.0) && r.0 < at(window.1))
        );
        if zoomed {
            assert_eq!(rows[0].0, at(window.0 - 0.5));
            assert_eq!(rows[rows.len() - 1].0, at(window.1));
        }
    }
}

#[test]
fn downsampled_buckets_keep_first_and_last() {
    // 1 s samples valued 0..999; width 10 -> budget 20, 10 buckets of 100 s.
    let t = times(0.0, 1000.0, 1.0);
    let v = (0..1000).map(|i| Some(f64::from(i))).collect();
    let tc = build_session(1000.0, vec![topic("vesc1_current", 1.0, t, v)], vec![]);
    let b = query(&tc)
        .run(&ts_request(&["vesc1_current.data"], (0.0, 1000.0), 10))
        .unwrap();
    assert_eq!(meta(&b, meta::BUCKET_NS), "100000000000");
    let rows = series(&b, "vesc1_current.data");
    assert_eq!(rows.len(), 20);
    for k in 0..10 {
        let lo = 100.0 * k as f64;
        assert_eq!(rows[2 * k], (at(lo), Some(lo), Some(lo), Some(lo + 99.0)));
        assert_eq!(
            rows[2 * k + 1],
            (at(lo + 99.0), Some(lo + 99.0), Some(lo), Some(lo + 99.0))
        );
    }
}

#[test]
fn nan_values_do_not_poison_bucket_min_max() {
    let t = times(0.0, 600.0, 0.5);
    let v = t
        .iter()
        .enumerate()
        .map(|(i, &t)| {
            Some(if i % 10 == 5 {
                f64::NAN
            } else if t == at(300.0) {
                42.0
            } else {
                5.0
            })
        })
        .collect();
    let tc = build_session(600.0, vec![topic("vesc1_current", 0.5, t, v)], vec![]);
    let q = query(&tc);
    for (window, width) in [((0.0, 600.0), 100), ((290.0, 310.0), 1000)] {
        let b = q
            .run(&ts_request(&["vesc1_current.data"], window, width))
            .unwrap();
        let rows = series(&b, "vesc1_current.data");
        for r in &rows {
            assert!(r.1.is_none_or(f64::is_finite), "{r:?}");
            assert!(r.2.is_none_or(f64::is_finite), "{r:?}");
            assert!(r.3.is_none_or(f64::is_finite), "{r:?}");
        }
        assert_eq!(max_v_max(&rows), 42.0);
    }
}

#[test]
fn window_without_samples_returns_zero_rows() {
    let t = times(0.0, 50.0, 1.0);
    let v = vec![Some(30.0); 50];
    let tc = build_session(600.0, vec![topic("vesc1_temperature", 1.0, t, v)], vec![]);
    let b = query(&tc)
        .run(&ts_request(
            &["vesc1_temperature.data"],
            (200.0, 300.0),
            100,
        ))
        .unwrap();
    assert_eq!(b.num_rows(), 0);
    assert_eq!(meta(&b, meta::ROWS_IN_WINDOW), "0");
    assert_eq!(meta(&b, meta::ROWS_AFTER_CONDITIONS), "0");
}

#[test]
fn gap_longer_than_hold_inserts_null_break() {
    let mut t = times(0.0, 11.0, 1.0);
    t.extend(times(100.0, 111.0, 1.0));
    let v = vec![Some(1.0); t.len()];
    let tc = build_session(600.0, vec![topic("vesc1_current", 1.0, t, v)], vec![]);
    let b = query(&tc)
        .run(&ts_request(&["vesc1_current.data"], (0.0, 120.0), 1000))
        .unwrap();
    let rows = series(&b, "vesc1_current.data");
    assert_eq!(rows.len(), 23);
    let nulls: Vec<_> = rows.iter().filter(|r| r.1.is_none()).collect();
    assert_eq!(nulls.len(), 1);
    assert_eq!(nulls[0], &(at(12.5), None, None, None));
    assert_eq!(rows[11].0, at(12.5));
}

#[test]
fn on_change_topic_gets_no_gap_break() {
    let mut t = on_change("autonomy_manager_state");
    t.t_ns = vec![at(10.0), at(180.0)];
    t.cols = vec![(
        "state",
        Col::Enum(
            vec![Some(1), Some(2)],
            vec![(1, "EXECUTE"), (2, "HALT"), (4, "FINISH")],
        ),
    )];
    let tc = build_session(600.0, vec![t], vec![]);
    let b = query(&tc)
        .run(&ts_request(
            &["autonomy_manager_state.state"],
            (0.0, 600.0),
            1000,
        ))
        .unwrap();
    let rows = series(&b, "autonomy_manager_state.state");
    // The last sample of the session holds to the window end (R-M2-45).
    assert_eq!(
        rows,
        vec![
            (at(10.0), Some(1.0), Some(1.0), Some(1.0)),
            (at(180.0), Some(2.0), Some(2.0), Some(2.0)),
            (at(600.0), Some(2.0), Some(2.0), Some(2.0)),
        ]
    );
}

#[test]
fn keep_set_removes_rows_and_breaks_line() {
    let t = times(0.0, 11.0, 1.0);
    let v = (0..11).map(|i| Some(f64::from(i))).collect();
    let tc = build_session(600.0, vec![topic("vesc1_current", 1.0, t, v)], vec![]);
    let q = query(&tc);
    let req = ts_request(&["vesc1_current.data"], (0.0, 20.0), 1000);
    let keep = [
        Interval {
            t0_ns: at(0.0),
            t1_ns: at(5.0),
        },
        Interval {
            t0_ns: at(8.0),
            t1_ns: at(10.0),
        },
    ];
    let b = timeseries_with_keep(&q, &req, &keep).unwrap();
    let rows = series(&b, "vesc1_current.data");
    assert!(
        !rows
            .iter()
            .any(|r| r.0 >= at(5.0) && r.0 < at(8.0) && r.1.is_some())
    );
    let nulls: Vec<i64> = rows.iter().filter(|r| r.1.is_none()).map(|r| r.0).collect();
    assert_eq!(nulls, vec![at(5.0)]);
    let kept: Vec<i64> = rows.iter().filter(|r| r.1.is_some()).map(|r| r.0).collect();
    assert_eq!(kept, [0.0, 1.0, 2.0, 3.0, 4.0, 8.0, 9.0].map(at).to_vec());
    assert_eq!(meta(&b, meta::ROWS_AFTER_CONDITIONS), "7");
    assert_eq!(meta(&b, meta::ROWS_IN_WINDOW), "11");
}

fn devices_status() -> TopicSpec {
    let mut t = periodic("rover_can_driver_devices_status", 1.0);
    t.t_ns = vec![at(0.0), at(1.0), at(2.0)];
    t.cols = vec![("count", Col::I64(vec![Some(2), Some(2), Some(1)]))];
    t.children = vec![ChildSpec {
        field: "data",
        parent_row: vec![0, 0, 1, 1, 2],
        cols: vec![
            (
                "device_name",
                Col::Text(vec![
                    Some("right"),
                    Some("left"),
                    Some("right"),
                    Some("left"),
                    Some("left"),
                ]),
            ),
            (
                "restart_counter",
                Col::I64(vec![Some(7), Some(0), Some(8), Some(1), Some(2)]),
            ),
        ],
    }];
    t
}

#[test]
fn split_by_child_field_gives_one_series_per_value() {
    let tc = build_session(600.0, vec![devices_status()], vec![]);
    let mut req = ts_request(
        &["rover_can_driver_devices_status.data[].restart_counter"],
        (0.0, 600.0),
        1000,
    );
    req.view.encodings.split = Some(enc("rover_can_driver_devices_status.data[].device_name"));
    let b = query(&tc).run(&req).unwrap();
    let name = "rover_can_driver_devices_status.data[].restart_counter";
    let left: Vec<(i64, Option<f64>)> = series(&b, &format!("{name}|left"))
        .into_iter()
        .map(|r| (r.0, r.1))
        .collect();
    let right: Vec<(i64, Option<f64>)> = series(&b, &format!("{name}|right"))
        .into_iter()
        .map(|r| (r.0, r.1))
        .collect();
    assert_eq!(
        left,
        vec![
            (at(0.0), Some(0.0)),
            (at(1.0), Some(1.0)),
            (at(2.0), Some(2.0))
        ]
    );
    assert_eq!(right, vec![(at(0.0), Some(7.0)), (at(1.0), Some(8.0))]);
    // Series order: split values sorted, so every "left" row comes before the "right" ones.
    let names = col_str(&b, "series");
    assert_eq!(names.len(), 5);
    assert!(
        names[..3]
            .iter()
            .all(|n| n.as_deref() == Some(&*format!("{name}|left")))
    );
    assert_eq!(meta(&b, meta::ROWS_IN_WINDOW), "5");
}

#[test]
fn child_series_split_by_a_main_field_joins_the_main_table() {
    let tc = build_session(600.0, vec![devices_status()], vec![]);
    let name = "rover_can_driver_devices_status.data[].restart_counter";
    let mut req = ts_request(&[name], (0.0, 600.0), 1000);
    req.view.encodings.split = Some(enc("rover_can_driver_devices_status.count"));
    let b = query(&tc).run(&req).unwrap();
    assert_eq!(series(&b, &format!("{name}|2")).len(), 4);
    assert_eq!(
        series(&b, &format!("{name}|1")),
        vec![(at(2.0), Some(2.0), Some(2.0), Some(2.0))]
    );
}

#[test]
fn split_by_main_field_of_the_same_topic_reads_one_query() {
    let mut t = periodic("vesc1_current", 1.0);
    t.t_ns = times(0.0, 4.0, 1.0);
    t.cols = vec![
        (
            "data",
            Col::F64(vec![Some(1.0), Some(2.0), Some(3.0), Some(4.0)]),
        ),
        (
            "mode",
            Col::Enum(
                vec![Some(2), Some(2), Some(10), Some(2)],
                vec![(2, "A"), (10, "B")],
            ),
        ),
    ];
    let tc = build_session(600.0, vec![t], vec![]);
    let mut req = ts_request(&["vesc1_current.data"], (0.0, 600.0), 1000);
    req.view.encodings.split = Some(enc("vesc1_current.mode"));
    let b = query(&tc).run(&req).unwrap();
    // Enums by their integer, sorted by value (2 before 10).
    assert_eq!(series(&b, "vesc1_current.data|2").len(), 3);
    assert_eq!(series(&b, "vesc1_current.data|10").len(), 1);
    assert_eq!(
        col_str(&b, "series")[0].as_deref(),
        Some("vesc1_current.data|2")
    );
}

#[test]
fn list_element_uses_one_based_index() {
    let mut t = periodic("machine_resources", 1.0);
    t.t_ns = times(0.0, 3.0, 1.0);
    t.cols = vec![(
        "cpu_percent",
        Col::F64List(vec![vec![10.0, 20.0], vec![11.0, 21.0], vec![12.0]]),
    )];
    let tc = build_session(600.0, vec![t], vec![]);
    let q = query(&tc);
    let b = q
        .run(&ts_request(
            &["machine_resources.cpu_percent[0]"],
            (0.0, 600.0),
            1000,
        ))
        .unwrap();
    let v: Vec<Option<f64>> = series(&b, "machine_resources.cpu_percent[0]")
        .into_iter()
        .map(|r| r.1)
        .collect();
    assert_eq!(v, vec![Some(10.0), Some(11.0), Some(12.0)]);
    let b = q
        .run(&ts_request(
            &["machine_resources.cpu_percent[1]"],
            (0.0, 600.0),
            1000,
        ))
        .unwrap();
    let v: Vec<Option<f64>> = series(&b, "machine_resources.cpu_percent[1]")
        .into_iter()
        .map(|r| r.1)
        .collect();
    // The third list has no second element: no value, no row (R-M2-8).
    assert_eq!(v, vec![Some(20.0), Some(21.0)]);
    // A list without an index is no series.
    let e = q
        .run(&ts_request(
            &["machine_resources.cpu_percent"],
            (0.0, 600.0),
            1000,
        ))
        .unwrap_err();
    assert_eq!(e.code(), "invalid_request");
}

#[test]
fn time_bins_aggregate_with_mean() {
    let t = times(0.0, 60.0, 1.0);
    let v = (0..60).map(|i| Some(f64::from(i))).collect();
    let tc = build_session(600.0, vec![topic("vesc1_current", 1.0, t, v)], vec![]);
    let mut req = ts_request(&["vesc1_current.data"], (0.0, 60.0), 1000);
    let mut x = enc("@time");
    x.bin = Some(Bin::TimeNs(10_000_000_000));
    req.view.encodings.x = Some(x);
    let q = query(&tc);
    let b = q.run(&req).unwrap();
    let rows = series(&b, "vesc1_current.data");
    assert_eq!(rows.len(), 6);
    assert_eq!(rows[0], (at(0.0), Some(4.5), Some(0.0), Some(9.0)));
    assert_eq!(rows[5], (at(50.0), Some(54.5), Some(50.0), Some(59.0)));
    assert_eq!(meta(&b, meta::DOWNSAMPLED), "false");
    // Another aggregate of the Y encoding.
    req.view.encodings.y[0].aggregate = Some(rde_model::Aggregate::Last);
    let rows = series(&q.run(&req).unwrap(), "vesc1_current.data");
    assert_eq!(rows[0].1, Some(9.0));
}

#[test]
fn x_other_than_time_is_invalid() {
    let tc = spike_session();
    let mut req = ts_request(&["vesc1_current.data"], (0.0, 60.0), 1000);
    req.view.encodings.x = Some(enc("vesc1_current.data"));
    assert_eq!(query(&tc).run(&req).unwrap_err().code(), "invalid_request");
}

#[test]
fn use_stamp_on_topic_without_stamp_is_an_error() {
    let tc = spike_session();
    let mut req = ts_request(&["vesc1_current.data"], (0.0, 60.0), 1000);
    req.view.encodings.y[0].use_stamp = true;
    let e = query(&tc).run(&req).unwrap_err();
    assert!(
        matches!(&e, QueryError::NoStamp(n) if n == "vesc1_current"),
        "{e:?}"
    );
    assert_eq!(e.code(), "no_stamp");
}

/// Stamps 0.1 s before the receive times (the first one before the session start: windows
/// start at -1 s).
fn stamped_session() -> TestCache {
    let mut t = topic(
        "vesc1_current",
        1.0,
        times(0.0, 10.0, 1.0),
        (0..10).map(|i| Some(f64::from(i))).collect(),
    );
    t.stamp_ns = Some(t.t_ns.iter().map(|t| t - 100_000_000).collect());
    build_session(600.0, vec![t], vec![])
}

/// Sets `stamp_ns` of the given rows of a main table to null (as a message without a usable
/// header stamp would leave it).
fn null_stamps(cache: &rde_ingest::SessionCache, entry: &str, rows: &[usize]) {
    let path = cache.table_path(entry);
    let reader = ParquetRecordBatchReaderBuilder::try_new(File::open(&path).unwrap())
        .unwrap()
        .build()
        .unwrap();
    let batches: Vec<RecordBatch> = reader.map(Result::unwrap).collect();
    let batch = arrow::compute::concat_batches(&batches[0].schema(), &batches).unwrap();
    let i = batch.schema().index_of("stamp_ns").unwrap();
    let old = batch
        .column(i)
        .as_any()
        .downcast_ref::<Int64Array>()
        .unwrap();
    let new: Int64Array = (0..old.len())
        .map(|r| (!rows.contains(&r) && old.is_valid(r)).then(|| old.value(r)))
        .collect();
    let mut columns: Vec<ArrayRef> = batch.columns().to_vec();
    columns[i] = Arc::new(new);
    let batch = RecordBatch::try_new(batch.schema(), columns).unwrap();
    let mut writer =
        ArrowWriter::try_new(File::create(&path).unwrap(), batch.schema(), None).unwrap();
    writer.write(&batch).unwrap();
    writer.close().unwrap();
}

#[test]
fn use_stamp_reads_header_stamps() {
    let tc = stamped_session();
    let mut req = ts_request(&["vesc1_current.data"], (-1.0, 600.0), 1000);
    req.view.encodings.y[0].use_stamp = true;
    let q = query(&tc);
    let rows = series(&q.run(&req).unwrap(), "vesc1_current.data");
    assert_eq!(rows.len(), 10);
    assert_eq!(rows[1].0, at(1.0) - 100_000_000);
    // The @time X encoding switches every series to stamps.
    let mut req = ts_request(&["vesc1_current.data"], (-1.0, 600.0), 1000);
    let mut x = enc("@time");
    x.use_stamp = true;
    req.view.encodings.x = Some(x);
    let rows = series(&q.run(&req).unwrap(), "vesc1_current.data");
    assert_eq!(rows[1].0, at(1.0) - 100_000_000);
}

#[test]
fn rows_with_null_stamp_are_left_out_and_counted() {
    let tc = stamped_session();
    null_stamps(&tc.cache, "vesc1_current", &[2, 5]);
    let mut req = ts_request(&["vesc1_current.data"], (-1.0, 600.0), 1000);
    req.view.encodings.y[0].use_stamp = true;
    let b = query(&tc).run(&req).unwrap();
    let rows = series(&b, "vesc1_current.data");
    let values: Vec<Option<f64>> = rows.iter().map(|r| r.1).collect();
    assert_eq!(
        values,
        [0.0, 1.0, 3.0, 4.0, 6.0, 7.0, 8.0, 9.0].map(Some).to_vec()
    );
    assert_eq!(
        meta(&b, meta::NULL_STAMP_ROWS),
        r#"{"vesc1_current.data":2}"#
    );
    assert_eq!(meta(&b, meta::ROWS_IN_WINDOW), "8");
    // Receive times ignore stamps: nothing left out, nothing counted.
    let b = query(&tc)
        .run(&ts_request(&["vesc1_current.data"], (-1.0, 600.0), 1000))
        .unwrap();
    assert_eq!(b.num_rows(), 10);
    assert_eq!(meta(&b, meta::NULL_STAMP_ROWS), "{}");
}

#[test]
fn timeseries_metadata_is_set() {
    let tc = spike_session();
    let b = query(&tc)
        .run(&ts_request(&["vesc1_current.data"], (0.0, 10.0), 1000))
        .unwrap();
    assert_eq!(meta(&b, meta::BASE_ENTRY), "");
    assert_eq!(meta(&b, meta::KIND), "timeseries");
    assert_eq!(meta(&b, meta::UNMATCHED_SERIES), "[]");
    assert_eq!(meta(&b, meta::ROWS_IN_WINDOW), "20");
    assert_eq!(meta(&b, meta::ROWS_AFTER_CONDITIONS), "20");
    assert_eq!(meta(&b, meta::NULL_STAMP_ROWS), "{}");
    let schema = b.schema();
    let names: Vec<&str> = schema.fields().iter().map(|f| f.name().as_str()).collect();
    assert_eq!(names, ["series", "t_ns", "v", "v_min", "v_max"]);
}

#[test]
fn two_topics_keep_their_own_times() {
    let current_t = times(0.0, 60.0, 0.5);
    let voltage_t = times(0.0, 60.0, 2.0);
    let tc = build_session(
        600.0,
        vec![
            topic(
                "vesc1_current",
                0.5,
                current_t.clone(),
                vec![Some(1.0); 120],
            ),
            topic(
                "battery_voltage",
                2.0,
                voltage_t.clone(),
                vec![Some(24.0); 30],
            ),
        ],
        vec![],
    );
    let b = query(&tc)
        .run(&ts_request(
            &["vesc1_current.data", "battery_voltage.data"],
            (0.0, 60.0),
            1000,
        ))
        .unwrap();
    let current = series(&b, "vesc1_current.data");
    let voltage = series(&b, "battery_voltage.data");
    assert_eq!(current.iter().map(|r| r.0).collect::<Vec<_>>(), current_t);
    assert_eq!(voltage.iter().map(|r| r.0).collect::<Vec<_>>(), voltage_t);
    assert!(current.iter().chain(&voltage).all(|r| r.1.is_some()));
    assert_eq!(meta(&b, meta::BASE_ENTRY), "");
    assert_eq!(meta(&b, meta::ROWS_IN_WINDOW), "150");
    // Y order: every current row comes first.
    let names = col_str(&b, "series");
    assert!(
        names[..120]
            .iter()
            .all(|n| n.as_deref() == Some("vesc1_current.data"))
    );
}

#[test]
fn tooltip_fields_come_back_at_their_own_times() {
    let mut state = on_change("autonomy_manager_state");
    state.t_ns = vec![at(10.0), at(180.0)];
    state.cols = vec![(
        "state",
        Col::Enum(vec![Some(1), Some(2)], vec![(1, "EXECUTE"), (2, "HALT")]),
    )];
    let t = times(0.0, 300.0, 0.5);
    let n = t.len();
    let tc = build_session(
        600.0,
        vec![topic("vesc1_current", 0.5, t, vec![Some(1.0); n]), state],
        vec![],
    );
    let mut req = ts_request(&["vesc1_current.data"], (0.0, 600.0), 1000);
    req.view.encodings.tooltip = vec![enc("autonomy_manager_state.state")];
    let b = query(&tc).run(&req).unwrap();
    let tip = series(&b, "tooltip:autonomy_manager_state.state");
    assert_eq!(
        tip.iter().map(|r| (r.0, r.1)).collect::<Vec<_>>(),
        vec![
            (at(10.0), Some(1.0)),
            (at(180.0), Some(2.0)),
            (at(600.0), Some(2.0))
        ]
    );
    assert_eq!(series(&b, "vesc1_current.data").len(), n);
    // Tooltip rows come after the Y rows and are not counted as Y rows.
    let names = col_str(&b, "series");
    assert_eq!(
        names.last().unwrap().as_deref(),
        Some("tooltip:autonomy_manager_state.state")
    );
    assert_eq!(meta(&b, meta::ROWS_IN_WINDOW), n.to_string());
}

#[test]
fn fixture_session_opens_and_queries() {
    let q = open_fixture("v3_basic");
    let entry = q
        .schema()
        .topics
        .iter()
        .find(|t| {
            t.count > 0
                && t.fields
                    .iter()
                    .any(|f| f.ty == rde_model::ColumnType::Float)
        })
        .expect("a topic with a float field")
        .clone();
    let field = entry
        .fields
        .iter()
        .find(|f| f.ty == rde_model::ColumnType::Float)
        .unwrap()
        .field
        .clone();
    let end_s = (q.schema().end_ns - start_ns(&q)) as f64 / 1e9 + 1.0;
    let mut req = ts_request(&[&field], (0.0, 1.0), 1000);
    req.window = win(&q, 0.0, end_s);
    let b = q.run(&req).unwrap();
    assert_eq!(meta(&b, meta::ROWS_IN_WINDOW), entry.count.to_string());
}

#[test]
fn long_null_run_returns_no_null_rows_beyond_the_break() {
    // 1 s samples for 10 000 s, a value only in the first and last 50 s: 100 values, so the
    // series is raw (budget 200), and the 9 900 null samples between must not come back.
    let t = times(0.0, 10_000.0, 1.0);
    let v = (0..10_000)
        .map(|i| (!(50..9_950).contains(&i)).then_some(1.0))
        .collect();
    let tc = build_session(10_000.0, vec![topic("vesc1_current", 1.0, t, v)], vec![]);
    let b = query(&tc)
        .run(&ts_request(&["vesc1_current.data"], (0.0, 10_000.0), 100))
        .unwrap();
    assert_eq!(meta(&b, meta::DOWNSAMPLED), "false");
    let rows = series(&b, "vesc1_current.data");
    assert!(rows.len() <= 200, "{} rows", rows.len());
    let nulls: Vec<i64> = rows.iter().filter(|r| r.1.is_none()).map(|r| r.0).collect();
    // The hold rule breaks the line once, 2.5 s after the last value before the null run.
    assert_eq!(nulls, vec![at(49.0) + 2_500_000_000]);
    assert_eq!(rows.len(), 101);
}

/// vesc1_current every 0.5 s from 0 to 100 s, value = receive time in s, stamps 0.25 s before;
/// autonomy_manager_state on change: 1 at 10 s, 2 at 60 s (receive time, no stamps).
fn stamped_split_session() -> TestCache {
    let t = times(0.0, 100.0, 0.5);
    let v = t.iter().map(|&t| Some((t - S0) as f64 / 1e9)).collect();
    let mut current = topic("vesc1_current", 0.5, t, v);
    current.stamp_ns = Some(current.t_ns.iter().map(|t| t - 250_000_000).collect());
    let mut state = on_change("autonomy_manager_state");
    state.t_ns = vec![at(10.0), at(60.0)];
    state.cols = vec![(
        "state",
        Col::Enum(vec![Some(1), Some(2)], vec![(1, "EXECUTE"), (2, "HALT")]),
    )];
    build_session(600.0, vec![current, state], vec![])
}

#[test]
fn use_stamp_with_split_by_another_topic_matches_on_stamps() {
    let tc = stamped_split_session();
    // Row 30 (receive 15.0 s, stamp 14.75 s) has no stamp: left out and counted.
    null_stamps(&tc.cache, "vesc1_current", &[30]);
    let q = query(&tc);
    let mut req = ts_request(&["vesc1_current.data"], (0.0, 100.0), 1000);
    req.view.encodings.split = Some(enc("autonomy_manager_state.state"));
    req.view.encodings.y[0].use_stamp = true;
    let mut x = enc("@time");
    x.use_stamp = true;
    let mut via_x = req.clone();
    via_x.view.encodings.y[0].use_stamp = false;
    via_x.view.encodings.x = Some(x);
    for req in [req, via_x] {
        let b = q.run(&req).unwrap();
        // Series rows at stamp times; the state (receive time) is matched by those times.
        let one = series(&b, "vesc1_current.data|1");
        assert_eq!(one.len(), 99);
        assert_eq!((one[0].0, one[0].1), (at(10.25), Some(10.5)));
        assert_eq!(one.last().unwrap().0, at(59.75));
        assert!(!one.iter().any(|r| r.0 == at(14.75)));
        let two = series(&b, "vesc1_current.data|2");
        assert_eq!(two.len(), 79);
        assert_eq!((two[0].0, two[0].1), (at(60.25), Some(60.5)));
        assert_eq!(
            meta(&b, meta::NULL_STAMP_ROWS),
            r#"{"vesc1_current.data":1}"#
        );
    }
}

#[test]
fn split_topic_rows_with_null_stamp_are_counted() {
    // The state gets stamps 0.5 s before receive (9.5 s, 59.5 s); the HALT row has none.
    let t = times(0.0, 100.0, 0.5);
    let v = t.iter().map(|&t| Some((t - S0) as f64 / 1e9)).collect();
    let current = topic("vesc1_current", 0.5, t, v);
    let mut state = on_change("autonomy_manager_state");
    state.t_ns = vec![at(10.0), at(60.0)];
    state.stamp_ns = Some(vec![at(9.5), at(59.5)]);
    state.cols = vec![(
        "state",
        Col::Enum(vec![Some(1), Some(2)], vec![(1, "EXECUTE"), (2, "HALT")]),
    )];
    let tc = build_session(600.0, vec![current, state], vec![]);
    null_stamps(&tc.cache, "autonomy_manager_state", &[1]);
    let mut req = ts_request(&["vesc1_current.data"], (0.0, 100.0), 1000);
    let mut split = enc("autonomy_manager_state.state");
    split.use_stamp = true;
    req.view.encodings.split = Some(split);
    let b = query(&tc).run(&req).unwrap();
    // The state runs on its stamps: EXECUTE from 9.5 s; the HALT row is left out.
    let one = series(&b, "vesc1_current.data|1");
    assert_eq!(one.first().unwrap().0, at(9.5));
    assert_eq!(one.last().unwrap().0, at(99.5));
    assert!(series(&b, "vesc1_current.data|2").is_empty());
    assert_eq!(
        meta(&b, meta::NULL_STAMP_ROWS),
        r#"{"autonomy_manager_state.state":1}"#
    );
}

/// Keep intervals [0, 3) s and [5, 8) s in receive time.
fn two_keep_intervals() -> [Interval; 2] {
    [
        Interval {
            t0_ns: at(0.0),
            t1_ns: at(3.0),
        },
        Interval {
            t0_ns: at(5.0),
            t1_ns: at(8.0),
        },
    ]
}

#[test]
fn use_stamp_keep_set_matches_on_receive_time() {
    // Stamps 0.1 s before receive. Row 3 (receive 3.0 s, stamp 2.9 s) is outside [0, 3) by its
    // receive time though its stamp is inside; row 5 (receive 5.0 s, stamp 4.9 s) is inside
    // [5, 8) by its receive time though its stamp is not (ruling R-M2-15).
    let tc = stamped_session();
    let q = query(&tc);
    let mut req = ts_request(&["vesc1_current.data"], (-1.0, 20.0), 1000);
    req.view.encodings.y[0].use_stamp = true;
    let b = timeseries_with_keep(&q, &req, &two_keep_intervals()).unwrap();
    let rows = series(&b, "vesc1_current.data");
    let kept: Vec<(i64, f64)> = rows.iter().filter_map(|r| r.1.map(|v| (r.0, v))).collect();
    let d = 100_000_000;
    assert_eq!(
        kept,
        [
            (0.0, 0.0),
            (1.0, 1.0),
            (2.0, 2.0),
            (5.0, 5.0),
            (6.0, 6.0),
            (7.0, 7.0)
        ]
        .map(|(t, v)| (at(t) - d, v))
        .to_vec()
    );
    // The break is the keep end (receive 3.0 s) moved to the stamp clock by the latency of the
    // row before it (0.1 s).
    let nulls: Vec<i64> = rows.iter().filter(|r| r.1.is_none()).map(|r| r.0).collect();
    assert_eq!(nulls, vec![at(3.0) - d]);
    assert_eq!(meta(&b, meta::ROWS_AFTER_CONDITIONS), "6");
}

#[test]
fn use_stamp_binned_keep_set_matches_on_receive_time() {
    let tc = stamped_session();
    let q = query(&tc);
    let mut req = ts_request(&["vesc1_current.data"], (-5.0, 20.0), 1000);
    req.view.encodings.y[0].use_stamp = true;
    let mut x = enc("@time");
    x.bin = Some(Bin::TimeNs(4_000_000_000));
    req.view.encodings.x = Some(x);
    let b = timeseries_with_keep(&q, &req, &two_keep_intervals()).unwrap();
    let rows = series(&b, "vesc1_current.data");
    let got: Vec<(i64, Option<f64>)> = rows.iter().map(|r| (r.0, r.1)).collect();
    // Stamps 4.9..6.9 s of rows 5..7 are all in the bin [4, 8) s; rows 1 and 2 in [0, 4) s.
    assert_eq!(
        got,
        vec![
            (at(-4.0), Some(0.0)),
            (at(0.0), Some(1.5)),
            (at(3.0) - 100_000_000, None),
            (at(4.0), Some(6.0)),
        ]
    );
}

#[test]
fn use_stamp_keep_set_with_split_of_another_topic_matches_on_receive_time() {
    // Stamps 0.25 s before receive; keep [20, 30) s in receive time.
    let tc = stamped_split_session();
    let q = query(&tc);
    let mut req = ts_request(&["vesc1_current.data"], (0.0, 100.0), 1000);
    req.view.encodings.split = Some(enc("autonomy_manager_state.state"));
    req.view.encodings.y[0].use_stamp = true;
    let keep = [Interval {
        t0_ns: at(20.0),
        t1_ns: at(30.0),
    }];
    let b = timeseries_with_keep(&q, &req, &keep).unwrap();
    let one = series(&b, "vesc1_current.data|1");
    // Receive 20.0 .. 29.5 s: 20 rows, at stamps 19.75 .. 29.25 s.
    assert_eq!(one.len(), 20);
    assert_eq!((one[0].0, one[0].1), (at(19.75), Some(20.0)));
    assert_eq!((one[19].0, one[19].1), (at(29.25), Some(29.5)));
    // Stamp 29.75 s is inside [20, 30) but its receive time (30.0 s) is not: left out.
    assert!(!one.iter().any(|r| r.0 == at(29.75)));
    assert_eq!(meta(&b, meta::ROWS_AFTER_CONDITIONS), "20");
}

#[test]
fn use_stamp_downsampled_keep_set_matches_on_receive_time() {
    let tc = stamped_session();
    let q = query(&tc);
    // Budget 4: two buckets of 5 s over [-1, 9) s, by stamp.
    let mut req = ts_request(&["vesc1_current.data"], (-1.0, 9.0), 2);
    req.view.encodings.y[0].use_stamp = true;
    let b = timeseries_with_keep(&q, &req, &two_keep_intervals()).unwrap();
    assert_eq!(meta(&b, meta::DOWNSAMPLED), "true");
    let got: Vec<(i64, Option<f64>)> = series(&b, "vesc1_current.data")
        .iter()
        .map(|r| (r.0, r.1))
        .collect();
    let d = 100_000_000;
    assert_eq!(
        got,
        vec![
            (at(0.0) - d, Some(0.0)),
            (at(2.0) - d, Some(2.0)),
            (at(3.0) - d, None),
            (at(5.0) - d, Some(5.0)),
            (at(7.0) - d, Some(7.0)),
        ]
    );
}

/// Only `vesc1_current.data >= 0`: true from the first sample on (held after the last one).
fn always_true() -> Condition {
    Condition {
        id: "c1".to_string(),
        expr: CondExpr::Compare {
            field: "vesc1_current.data".to_string(),
            op: CondOp::Ge,
            value: serde_json::json!(0),
        },
        min_duration_s: None,
        mode: CondMode::Only,
        enabled: true,
    }
}

#[test]
fn use_stamp_condition_true_everywhere_keeps_every_row_of_the_window() {
    // Stamps 0.1 s before receive. The window ends at 4.95 s: row 5 (stamp 4.9 s, receive
    // 5.0 s) is in the window, though its receive time is after the window end.
    let tc = stamped_session();
    let q = query(&tc);
    let mut req = ts_request(&["vesc1_current.data"], (-1.0, 4.95), 1000);
    req.view.encodings.y[0].use_stamp = true;
    req.conditions = vec![always_true()];
    let b = q.run(&req).unwrap();
    // Rows 0 to 5, then row 6 (stamp 5.9 s), the sample after the window (R-M2-45).
    let rows = series(&b, "vesc1_current.data");
    assert_eq!(rows.len(), 7);
    assert_eq!(rows[6].0, at(6.0) - 100_000_000);
    assert_eq!(meta(&b, meta::ROWS_IN_WINDOW), "6");
    assert_eq!(meta(&b, meta::ROWS_AFTER_CONDITIONS), "6");
    // The window start: row 0 (stamp -0.1 s, receive 0.0 s) with a window starting at 0.0 s is
    // out by its stamp; row 1 (stamp 0.9 s) is the first in the window, row 0 is carried as the
    // sample before it (counted, R-M2-45). Same rule, conditions or not.
    let mut req = ts_request(&["vesc1_current.data"], (0.0, 4.95), 1000);
    req.view.encodings.y[0].use_stamp = true;
    req.conditions = vec![always_true()];
    let b = q.run(&req).unwrap();
    assert_eq!(series(&b, "vesc1_current.data")[0].0, at(0.0) - 100_000_000);
    assert_eq!(meta(&b, meta::ROWS_IN_WINDOW), "6");
    assert_eq!(meta(&b, meta::ROWS_AFTER_CONDITIONS), "6");
}

#[test]
fn binned_keep_gap_inside_one_bin_breaks_the_line_without_stamps() {
    // 1 Hz samples, 4 s bins, keep [0, 1.5) s and [2.5, 8) s: the gap is inside the bin [0, 4)
    // s, whose samples 0, 1 and 3 are kept; the line breaks at the keep end, 1.5 s.
    let t = times(0.0, 10.0, 1.0);
    let v = (0..10).map(|i| Some(f64::from(i))).collect();
    let tc = build_session(600.0, vec![topic("vesc1_current", 1.0, t, v)], vec![]);
    let q = query(&tc);
    let mut req = ts_request(&["vesc1_current.data"], (0.0, 20.0), 1000);
    let mut x = enc("@time");
    x.bin = Some(Bin::TimeNs(4_000_000_000));
    req.view.encodings.x = Some(x);
    let keep = [
        Interval {
            t0_ns: at(0.0),
            t1_ns: at(1.5),
        },
        Interval {
            t0_ns: at(2.5),
            t1_ns: at(8.0),
        },
    ];
    let b = timeseries_with_keep(&q, &req, &keep).unwrap();
    let got: Vec<(i64, Option<f64>)> = series(&b, "vesc1_current.data")
        .iter()
        .map(|r| (r.0, r.1))
        .collect();
    assert_eq!(
        got,
        vec![
            (at(0.0), Some((0.0 + 1.0 + 3.0) / 3.0)),
            (at(1.5), None),
            (at(4.0), Some(5.5)),
        ]
    );
}

// The sample before the window and the one after it (final review I4, ruling R-M2-45).

/// autonomy_manager_state (on change): `state` 1 at 10 s and 2 at 180 s.
fn state_session(samples: &[(f64, i64)]) -> TestCache {
    let mut t = on_change("autonomy_manager_state");
    t.t_ns = samples.iter().map(|&(s, _)| at(s)).collect();
    t.cols = vec![(
        "state",
        Col::Enum(
            samples.iter().map(|&(_, v)| Some(v)).collect(),
            vec![(1, "EXECUTE"), (2, "HALT")],
        ),
    )];
    build_session(600.0, vec![t], vec![])
}

#[test]
fn on_change_window_between_two_samples_carries_the_previous_value() {
    let tc = state_session(&[(10.0, 1), (180.0, 2)]);
    let b = query(&tc)
        .run(&ts_request(
            &["autonomy_manager_state.state"],
            (50.0, 100.0),
            1000,
        ))
        .unwrap();
    // The previous sample at its own time and the next one: the step line crosses the window at 1.
    assert_eq!(
        series(&b, "autonomy_manager_state.state"),
        vec![
            (at(10.0), Some(1.0), Some(1.0), Some(1.0)),
            (at(180.0), Some(2.0), Some(2.0), Some(2.0)),
        ]
    );
    // The carried sample counts, so the view does not say "No data".
    assert_eq!(meta(&b, meta::ROWS_IN_WINDOW), "1");
    assert_eq!(meta(&b, meta::ROWS_AFTER_CONDITIONS), "1");
}

#[test]
fn on_change_last_sample_of_the_session_holds_to_the_window_end() {
    let tc = state_session(&[(10.0, 1)]);
    let b = query(&tc)
        .run(&ts_request(
            &["autonomy_manager_state.state"],
            (50.0, 100.0),
            1000,
        ))
        .unwrap();
    assert_eq!(
        series(&b, "autonomy_manager_state.state"),
        vec![
            (at(10.0), Some(1.0), Some(1.0), Some(1.0)),
            (at(100.0), Some(1.0), Some(1.0), Some(1.0)),
        ]
    );
    assert_eq!(meta(&b, meta::ROWS_IN_WINDOW), "1");
}

#[test]
fn slow_periodic_field_between_two_samples_is_drawn_through_the_window() {
    // Every 10 s (hold 25 s), value = the sample's index.
    let t = times(0.0, 600.0, 10.0);
    let v = (0..60).map(|i| Some(f64::from(i))).collect();
    let tc = build_session(600.0, vec![topic("vesc1_temperature", 10.0, t, v)], vec![]);
    let b = query(&tc)
        .run(&ts_request(&["vesc1_temperature.data"], (12.0, 17.0), 1000))
        .unwrap();
    assert_eq!(
        series(&b, "vesc1_temperature.data"),
        vec![
            (at(10.0), Some(1.0), Some(1.0), Some(1.0)),
            (at(20.0), Some(2.0), Some(2.0), Some(2.0)),
        ]
    );
    assert_eq!(meta(&b, meta::ROWS_IN_WINDOW), "1");
}

#[test]
fn previous_sample_older_than_its_hold_is_not_carried() {
    // 1 s samples (hold 2.5 s) from 0 to 10 s and from 100 to 110 s.
    let mut t = times(0.0, 11.0, 1.0);
    t.extend(times(100.0, 111.0, 1.0));
    let v = vec![Some(1.0); t.len()];
    let tc = build_session(600.0, vec![topic("vesc1_current", 1.0, t, v)], vec![]);
    let b = query(&tc)
        .run(&ts_request(&["vesc1_current.data"], (50.0, 105.0), 1000))
        .unwrap();
    let rows = series(&b, "vesc1_current.data");
    // No row of 10 s (its hold ended at 12.5 s); the next sample (105 s) closes the line.
    assert_eq!(rows.first().unwrap().0, at(100.0));
    assert_eq!(rows.last().unwrap().0, at(105.0));
    assert_eq!(rows.len(), 6);
    assert_eq!(meta(&b, meta::ROWS_IN_WINDOW), "5");
}

#[test]
fn downsampled_answer_carries_the_previous_and_next_samples() {
    // 0.5 s samples valued by their index; width 10 -> budget 20, downsampled.
    let t = times(0.0, 600.0, 0.5);
    let v = (0..1200).map(|i| Some(f64::from(i))).collect();
    let tc = build_session(600.0, vec![topic("vesc1_current", 0.5, t, v)], vec![]);
    let b = query(&tc)
        .run(&ts_request(&["vesc1_current.data"], (100.25, 400.25), 10))
        .unwrap();
    assert_eq!(meta(&b, meta::DOWNSAMPLED), "true");
    let rows = series(&b, "vesc1_current.data");
    assert_eq!(rows[0], (at(100.0), Some(200.0), Some(200.0), Some(200.0)));
    assert_eq!(rows[1].0, at(100.5));
    assert_eq!(
        *rows.last().unwrap(),
        (at(400.5), Some(801.0), Some(801.0), Some(801.0))
    );
    assert!(rows.iter().all(|r| r.1.is_some()), "no break: {rows:?}");
    assert_eq!(meta(&b, meta::ROWS_IN_WINDOW), "601");
}

#[test]
fn carried_sample_follows_the_keep_set_at_the_window_start() {
    let tc = state_session(&[(10.0, 1), (180.0, 2)]);
    let q = query(&tc);
    let req = ts_request(&["autonomy_manager_state.state"], (50.0, 100.0), 1000);
    let keep = |a: f64, b: f64| Interval {
        t0_ns: at(a),
        t1_ns: at(b),
    };
    // The window start is kept, its end is not: the previous sample only, which draws nothing
    // (no row follows it), so it is not counted.
    let b = timeseries_with_keep(&q, &req, &[keep(40.0, 70.0)]).unwrap();
    assert_eq!(
        series(&b, "autonomy_manager_state.state"),
        vec![(at(10.0), Some(1.0), Some(1.0), Some(1.0))]
    );
    assert_eq!(meta(&b, meta::ROWS_IN_WINDOW), "0");
    assert_eq!(meta(&b, meta::ROWS_AFTER_CONDITIONS), "0");
    // The window start is not kept: nothing is carried.
    let b = timeseries_with_keep(&q, &req, &[keep(60.0, 90.0)]).unwrap();
    assert_eq!(b.num_rows(), 0);
    assert_eq!(meta(&b, meta::ROWS_IN_WINDOW), "1");
    assert_eq!(meta(&b, meta::ROWS_AFTER_CONDITIONS), "0");
    // Both ends kept, in two intervals: the line breaks at the end of the first one.
    let b = timeseries_with_keep(&q, &req, &[keep(40.0, 70.0), keep(80.0, 120.0)]).unwrap();
    assert_eq!(
        series(&b, "autonomy_manager_state.state"),
        vec![
            (at(10.0), Some(1.0), Some(1.0), Some(1.0)),
            (at(70.0), None, None, None),
            (at(180.0), Some(2.0), Some(2.0), Some(2.0)),
        ]
    );
}

#[test]
fn split_by_another_topic_carries_the_previous_sample_into_its_matched_series() {
    // vesc1_temperature every 10 s, split by the state (1 from 5 s, 2 from 300 s).
    let t = times(0.0, 600.0, 10.0);
    let v = (0..60).map(|i| Some(f64::from(i))).collect();
    let temperature = topic("vesc1_temperature", 10.0, t, v);
    let mut state = on_change("autonomy_manager_state");
    state.t_ns = vec![at(5.0), at(300.0)];
    state.cols = vec![(
        "state",
        Col::Enum(vec![Some(1), Some(2)], vec![(1, "EXECUTE"), (2, "HALT")]),
    )];
    let tc = build_session(600.0, vec![temperature, state], vec![]);
    let mut req = ts_request(&["vesc1_temperature.data"], (12.0, 17.0), 1000);
    req.view.encodings.split = Some(enc("autonomy_manager_state.state"));
    let b = query(&tc).run(&req).unwrap();
    assert_eq!(
        series(&b, "vesc1_temperature.data|1"),
        vec![
            (at(10.0), Some(1.0), Some(1.0), Some(1.0)),
            (at(20.0), Some(2.0), Some(2.0), Some(2.0)),
        ]
    );
    assert_eq!(meta(&b, meta::ROWS_IN_WINDOW), "1");
}

#[test]
fn time_bins_carry_no_sample_from_outside_the_window() {
    let tc = state_session(&[(10.0, 1), (180.0, 2)]);
    let mut req = ts_request(&["autonomy_manager_state.state"], (50.0, 100.0), 1000);
    let mut x = enc("@time");
    x.bin = Some(Bin::TimeNs(10_000_000_000));
    req.view.encodings.x = Some(x);
    let b = query(&tc).run(&req).unwrap();
    assert_eq!(b.num_rows(), 0);
    assert_eq!(meta(&b, meta::ROWS_IN_WINDOW), "0");
}

#[test]
fn time_bins_of_an_on_change_field_get_no_row_at_the_window_end() {
    let tc = state_session(&[(10.0, 1), (60.0, 2)]);
    let mut req = ts_request(&["autonomy_manager_state.state"], (0.0, 100.0), 1000);
    let mut x = enc("@time");
    x.bin = Some(Bin::TimeNs(10_000_000_000));
    req.view.encodings.x = Some(x);
    let b = query(&tc).run(&req).unwrap();
    let t: Vec<i64> = series(&b, "autonomy_manager_state.state")
        .iter()
        .map(|r| r.0)
        .collect();
    assert_eq!(t, vec![at(10.0), at(60.0)]);
}

#[test]
fn split_of_the_same_topic_carries_the_edge_samples_of_every_split_value() {
    // Records every 1 s, each with a "right" and a "left" device; the window lies between two.
    let tc = build_session(600.0, vec![devices_status()], vec![]);
    let name = "rover_can_driver_devices_status.data[].restart_counter";
    let mut req = ts_request(&[name], (0.2, 0.8), 1000);
    req.view.encodings.split = Some(enc("rover_can_driver_devices_status.data[].device_name"));
    let b = query(&tc).run(&req).unwrap();
    let rows = |split: &str| -> Vec<(i64, Option<f64>)> {
        series(&b, &format!("{name}|{split}"))
            .into_iter()
            .map(|r| (r.0, r.1))
            .collect()
    };
    assert_eq!(
        rows("left"),
        vec![(at(0.0), Some(0.0)), (at(1.0), Some(1.0))]
    );
    assert_eq!(
        rows("right"),
        vec![(at(0.0), Some(7.0)), (at(1.0), Some(8.0))]
    );
    // One carried sample per split value.
    assert_eq!(meta(&b, meta::ROWS_IN_WINDOW), "2");
    assert_eq!(meta(&b, meta::ROWS_AFTER_CONDITIONS), "2");
}

#[test]
fn carried_sample_whose_line_breaks_before_the_next_one_is_not_counted() {
    // Every 10 s (hold 25 s) to 100 s, then an outage to 200 s.
    let mut t = times(0.0, 110.0, 10.0);
    t.extend(times(200.0, 300.0, 10.0));
    let v = vec![Some(1.0); t.len()];
    let tc = build_session(600.0, vec![topic("vesc1_temperature", 10.0, t, v)], vec![]);
    let b = query(&tc)
        .run(&ts_request(
            &["vesc1_temperature.data"],
            (105.0, 108.0),
            1000,
        ))
        .unwrap();
    // 100 s is still valid at 105 s, but its line ends with the hold break at 125 s: nothing in
    // the window is drawn, so the view may say "No data".
    let rows = series(&b, "vesc1_temperature.data");
    assert_eq!(rows[1], (at(125.0), None, None, None));
    assert_eq!(meta(&b, meta::ROWS_IN_WINDOW), "0");
    assert_eq!(meta(&b, meta::ROWS_AFTER_CONDITIONS), "0");
}

#[test]
fn matched_previous_sample_left_out_by_the_keep_set_is_not_unmatched() {
    let t = times(0.0, 600.0, 10.0);
    let v = (0..60).map(|i| Some(f64::from(i))).collect();
    let temperature = topic("vesc1_temperature", 10.0, t, v);
    let mut state = on_change("autonomy_manager_state");
    state.t_ns = vec![at(5.0)];
    state.cols = vec![("state", Col::Enum(vec![Some(1)], vec![(1, "EXECUTE")]))];
    let tc = build_session(600.0, vec![temperature, state], vec![]);
    let q = query(&tc);
    let mut req = ts_request(&["vesc1_temperature.data"], (12.0, 17.0), 1000);
    req.view.encodings.split = Some(enc("autonomy_manager_state.state"));
    // The window start (12 s) is not kept: the matched sample of 10 s is left out by the keep set.
    let keep = [Interval {
        t0_ns: at(14.0),
        t1_ns: at(20.0),
    }];
    let b = timeseries_with_keep(&q, &req, &keep).unwrap();
    assert_eq!(meta(&b, meta::UNMATCHED_SERIES), "[]");
    assert_eq!(meta(&b, meta::ROWS_IN_WINDOW), "1");
    assert_eq!(meta(&b, meta::ROWS_AFTER_CONDITIONS), "0");
}

#[test]
fn time_bins_over_the_point_cap_are_widened() {
    let opts = rde_query::QueryOptions {
        max_points_per_series: 100,
        ..rde_query::QueryOptions::default()
    };
    let q = open_fixture_with("drive_short_v3", opts);
    let mut req = ts_request(&["vesc1_current.data"], (0.0, 0.0), 1200);
    req.window = win(&q, 0.0, 600.0);
    let mut x = enc("@time");
    x.bin = Some(Bin::TimeNs(1_000_000_000));
    req.view.encodings.x = Some(x);
    let batch = q.run(&req).expect("run");
    let rows = series(&batch, "vesc1_current.data");
    assert!(!rows.is_empty() && rows.len() <= 100, "{} rows", rows.len());
    assert_eq!(meta(&batch, meta::BUCKET_NS), "6000000000");
    // the bins start at the session start, 6 s apart
    let t0 = start_ns(&q);
    assert!(rows.iter().all(|r| (r.0 - t0) % 6_000_000_000 == 0));
}

#[test]
fn time_bins_under_the_point_cap_keep_their_width() {
    let q = open_fixture("drive_short_v3");
    let mut req = ts_request(&["vesc1_current.data"], (0.0, 0.0), 1200);
    req.window = win(&q, 0.0, 600.0);
    let mut x = enc("@time");
    x.bin = Some(Bin::TimeNs(10_000_000_000));
    req.view.encodings.x = Some(x);
    let batch = q.run(&req).expect("run");
    assert_eq!(meta(&batch, meta::BUCKET_NS), "10000000000");
    assert_eq!(meta(&batch, meta::DOWNSAMPLED), "false");
}

#[test]
fn null_split_value_is_reserved_null_not_text_null() {
    let mut t = topic(
        "vesc1_current",
        1.0,
        times(0.0, 4.0, 1.0),
        vec![Some(1.0), Some(2.0), Some(3.0), Some(4.0)],
    );
    t.cols.push((
        "mode",
        Col::Text(vec![Some("null"), None, Some("null"), None]),
    ));
    let tc = build_session(600.0, vec![t], vec![]);
    let mut req = ts_request(&["vesc1_current.data"], (0.0, 600.0), 1000);
    req.view.encodings.split = Some(enc("vesc1_current.mode"));
    let b = query(&tc).run(&req).unwrap();
    let values = |name: &str| -> Vec<Option<f64>> {
        series(&b, name)
            .into_iter()
            .map(|r| r.1)
            .filter(Option::is_some)
            .collect()
    };
    assert_eq!(values("vesc1_current.data|null"), [Some(1.0), Some(3.0)]);
    assert_eq!(
        values("vesc1_current.data|__null__"),
        [Some(2.0), Some(4.0)]
    );
}

#[test]
fn time_bin_before_window_start_is_clipped() {
    // Samples at 6, 7 and 30 s; bins of 10 s from the session start, the window starts at 5 s.
    let tc = build_session(
        600.0,
        vec![topic(
            "vesc1_current",
            1.0,
            vec![at(6.0), at(7.0), at(30.0)],
            vec![Some(1.0), Some(3.0), Some(5.0)],
        )],
        vec![],
    );
    let mut req = ts_request(&["vesc1_current.data"], (5.0, 60.0), 1000);
    let mut x = enc("@time");
    x.bin = Some(Bin::TimeNs(10_000_000_000));
    req.view.encodings.x = Some(x);
    let b = query(&tc).run(&req).unwrap();
    let rows: Vec<(i64, Option<f64>)> = series(&b, "vesc1_current.data")
        .into_iter()
        .map(|r| (r.0, r.1))
        .collect();
    // The line still breaks at the end of the bin (10 s), not a bin width after the clipped start.
    assert_eq!(
        rows,
        [
            (at(5.0), Some(2.0)),
            (at(10.0), None),
            (at(30.0), Some(5.0))
        ]
    );
}

#[test]
fn negative_latency_at_the_left_window_edge_keeps_rows() {
    // Stamps 0.3 s after the receive times (a clock ahead): the row received at 5.0 s, before
    // the window, is stamped 5.3 s, inside it.
    let mut t = topic(
        "vesc1_current",
        1.0,
        times(0.0, 10.0, 1.0),
        (0..10).map(|i| Some(f64::from(i))).collect(),
    );
    t.stamp_ns = Some(t.t_ns.iter().map(|t| t + 300_000_000).collect());
    let tc = build_session(600.0, vec![t], vec![]);
    let mut req = ts_request(&["vesc1_current.data"], (5.2, 8.0), 1000);
    req.view.encodings.y[0].use_stamp = true;
    req.conditions = vec![always_true()];
    let b = query(&tc).run(&req).unwrap();
    let inside: Vec<i64> = series(&b, "vesc1_current.data")
        .into_iter()
        .filter(|r| r.1.is_some() && r.0 >= at(5.2) && r.0 < at(8.0))
        .map(|r| r.0)
        .collect();
    assert_eq!(inside, [at(5.3), at(6.3), at(7.3)]);
}

/// `n` keep intervals of 1 s every 2 s from the session start: `[0, 1), [2, 3), ...`.
fn every_other_second(n: usize) -> Vec<Interval> {
    (0..n)
        .map(|i| Interval {
            t0_ns: at(2.0 * i as f64),
            t1_ns: at(2.0 * i as f64 + 1.0),
        })
        .collect()
}

#[test]
fn many_keep_intervals_keep_exactly_their_half_open_time() {
    // Samples every 0.5 s: at the start of an interval, inside it, at its end and between two.
    let t = times(0.0, 6000.0, 0.5);
    let n = t.len();
    let mut topic = topic(
        "vesc1_current",
        0.5,
        t.clone(),
        (0..n).map(|i| Some(i as f64)).collect(),
    );
    topic.cols.push((
        "gear",
        Col::I64((0..n).map(|i| Some(i as i64 % 3)).collect()),
    ));
    let tc = build_session(6000.0, vec![topic], vec![]);
    let q = query(&tc);
    let keep = every_other_second(3000);
    let expected: Vec<i64> = t
        .iter()
        .copied()
        .filter(|t| rde_query::intervals::contains(&keep, *t))
        .collect();
    assert_eq!(expected.len(), n / 2);
    let mut req = ts_request(&["vesc1_current.data"], (0.0, 6000.0), 10_000);
    let opts = QueryOptions {
        max_points_per_series: 20_000,
        ..QueryOptions::default()
    };
    let wide = SessionQuery::open_with(&tc.cache, opts).unwrap();
    let kept = |b: &arrow::record_batch::RecordBatch| -> Vec<i64> {
        let mut t: Vec<i64> = col_i64(b, "t_ns")
            .into_iter()
            .zip(col_f64(b, "v"))
            .filter(|(_, v)| v.is_some())
            .map(|(t, _)| t.unwrap())
            .collect();
        t.sort_unstable();
        t
    };
    let b = timeseries_with_keep(&wide, &req, &keep).unwrap();
    assert_eq!(kept(&b), expected);
    assert_eq!(meta(&b, meta::ROWS_IN_WINDOW), n.to_string());
    assert_eq!(
        meta(&b, meta::ROWS_AFTER_CONDITIONS),
        expected.len().to_string()
    );
    // the same rows spread over three split values
    req.view.encodings.split = Some(enc("vesc1_current.gear"));
    let b = timeseries_with_keep(&wide, &req, &keep).unwrap();
    assert_eq!(kept(&b), expected);
    // and as a table
    req.view.encodings.split = None;
    req.view.kind = rde_model::ViewKind::Table;
    let b = table_with_keep(&q, &req, &keep).unwrap();
    let rows: Vec<i64> = col_i64(&b, "t_ns").into_iter().flatten().collect();
    assert_eq!(rows, expected);
    // nothing kept
    let b = table_with_keep(&q, &req, &[]).unwrap();
    assert_eq!(b.num_rows(), 0);
    assert_eq!(meta(&b, meta::TOTAL_ROWS), "0");
}

/// A periodic topic with one value per sample and the whole number `code` as the split of a view.
fn coded(entry: &'static str, codes: &[i64]) -> TopicSpec {
    let n = codes.len();
    let mut t = topic(entry, 1.0, times(0.0, n as f64, 1.0), vec![Some(1.0); n]);
    t.cols
        .push(("code", Col::I64(codes.iter().map(|c| Some(*c)).collect())));
    t
}

/// The split values of the series of `field`, in the order of the result.
fn split_values(b: &arrow::record_batch::RecordBatch, field: &str) -> Vec<String> {
    let mut out: Vec<String> = Vec::new();
    for name in col_str(b, "series").into_iter().flatten() {
        if let Some(value) = name.strip_prefix(&format!("{field}|"))
            && !out.iter().any(|o| o == value)
        {
            out.push(value.to_string());
        }
    }
    out
}

#[test]
fn a_split_draws_the_fifteen_values_with_the_most_samples() {
    // 1 to 20: the values 3 and 19 have three samples, the others one each.
    let mut codes: Vec<i64> = (1..=20).collect();
    codes.extend([19, 19, 3, 3]);
    let tc = build_session(600.0, vec![coded("vesc1_current", &codes)], vec![]);
    let mut req = ts_request(&["vesc1_current.data"], (0.0, 600.0), 1000);
    req.view.encodings.split = Some(enc("vesc1_current.code"));
    let b = query(&tc).run(&req).unwrap();
    // The two with most samples, then the smallest numbers: 2 before 10, in value order.
    let mut expected: Vec<String> = (1..=14).map(|v| v.to_string()).collect();
    expected.push("19".to_string());
    assert_eq!(split_values(&b, "vesc1_current.data"), expected);
    assert_eq!(meta(&b, meta::SPLIT_VALUES_LEFT_OUT), "5");
    // The rows of the values left out are still rows of the window.
    assert_eq!(meta(&b, meta::ROWS_IN_WINDOW), "24");
}

#[test]
fn every_y_of_a_split_draws_the_same_values() {
    // The code of another topic counts 0 to 19 in 20 s; vesc1 has one sample per second, vesc2
    // two, in the last 10 s only. Alone vesc1 would draw 0 to 14, vesc2 10 to 19.
    let mut second = periodic("vesc2_current", 0.5);
    second.t_ns = times(10.0, 20.0, 0.5);
    second.cols = vec![("data", Col::F64(vec![Some(2.0); 20]))];
    let codes: Vec<i64> = (0..20).collect();
    let tc = build_session(
        600.0,
        vec![
            topic(
                "vesc1_current",
                1.0,
                times(0.0, 20.0, 1.0),
                vec![Some(1.0); 20],
            ),
            second,
            coded("mode", &codes),
        ],
        vec![],
    );
    let mut req = ts_request(
        &["vesc1_current.data", "vesc2_current.data"],
        (0.0, 600.0),
        1000,
    );
    req.view.encodings.split = Some(enc("mode.code"));
    let b = query(&tc).run(&req).unwrap();
    let text = |codes: &mut dyn Iterator<Item = i64>| -> Vec<String> {
        codes.map(|c| c.to_string()).collect()
    };
    assert_eq!(
        split_values(&b, "vesc1_current.data"),
        text(&mut (0..5).chain(10..20))
    );
    assert_eq!(split_values(&b, "vesc2_current.data"), text(&mut (10..20)));
    assert_eq!(meta(&b, meta::SPLIT_VALUES_LEFT_OUT), "5");
}

#[test]
fn a_time_series_with_few_split_values_leaves_none_out() {
    let codes: Vec<i64> = (0..15).collect();
    let tc = build_session(600.0, vec![coded("vesc1_current", &codes)], vec![]);
    let mut req = ts_request(&["vesc1_current.data"], (0.0, 600.0), 1000);
    let b = query(&tc).run(&req).unwrap();
    assert_eq!(meta(&b, meta::SPLIT_VALUES_LEFT_OUT), "0");
    req.view.encodings.split = Some(enc("vesc1_current.code"));
    let b = query(&tc).run(&req).unwrap();
    assert_eq!(split_values(&b, "vesc1_current.data").len(), 15);
    assert_eq!(meta(&b, meta::SPLIT_VALUES_LEFT_OUT), "0");
}

#[test]
fn the_carried_samples_of_a_split_are_limited_too() {
    // One record with 20 devices before the window and one after it, none in it.
    let mut t = periodic("devices", 10.0);
    t.t_ns = vec![at(0.0), at(10.0)];
    let names = [
        "a", "b", "c", "d", "e", "f", "g", "h", "i", "j", "k", "l", "m", "n", "o", "p", "q", "r",
        "s", "t",
    ];
    t.children = vec![ChildSpec {
        field: "data",
        parent_row: (0..40).map(|i| i / 20).collect(),
        cols: vec![
            (
                "name",
                Col::Text(names.iter().cycle().take(40).map(|n| Some(*n)).collect()),
            ),
            ("value", Col::I64((0..40).map(Some).collect())),
        ],
    }];
    let tc = build_session(600.0, vec![t], vec![]);
    let mut req = ts_request(&["devices.data[].value"], (2.0, 8.0), 1000);
    req.view.encodings.split = Some(enc("devices.data[].name"));
    let b = query(&tc).run(&req).unwrap();
    assert_eq!(split_values(&b, "devices.data[].value"), names[..15]);
    assert_eq!(meta(&b, meta::SPLIT_VALUES_LEFT_OUT), "5");
}
