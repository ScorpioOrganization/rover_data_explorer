//! Test helpers (feature `test-support`): hand made session caches in the M1 layout, request
//! builders and accessors of query results. Used by the tests of this crate, of rde-server and
//! of M3 through `use rde_query::test_support::*;`.

use std::collections::HashMap;
use std::fs::File;
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex, OnceLock};

use arrow::array::{
    Array, ArrayRef, BooleanArray, Float64Array, Float64Builder, Int64Array, ListBuilder,
    StringArray, UInt32Array, UInt64Array,
};
use arrow::datatypes::{DataType, Field, Schema};
use arrow::record_batch::RecordBatch;
use parquet::arrow::ArrowWriter;
use parquet::arrow::arrow_reader::ParquetRecordBatchReaderBuilder;
use parquet::basic::{Compression, ZstdLevel};
use parquet::file::properties::WriterProperties;
use rde_formats::SourceKind;
use rde_ingest::{
    CACHE_VERSION, CacheDir, EventKind, INGEST_VERSION, IngestEvent, IngestOptions, Meta,
    ProgressSink, SessionCache, SessionKey, TimingConfig,
};
use rde_model::{
    ChildTableInfo, ColumnType, Encoding, Encodings, FieldInfo, FieldRef, Interval, QueryRequest,
    SessionSchema, TimeScope, TimingClass, TopicInfo, TopicTiming, ViewKind, ViewSpec,
};
use rde_schema::{Registry, ResolvedBy, Semantics};

use crate::frame::build_frame;
use crate::session::{QueryOptions, SessionQuery, ident};
use crate::{QueryError, meta as meta_keys};

/// Session start of the hand made sessions (ns).
pub const S0: i64 = 1_700_000_000_000_000_000;

/// `S0` plus `s` seconds, in ns.
pub fn at(s: f64) -> i64 {
    S0 + (s * 1e9).round() as i64
}

/// The values of one column, one per row.
#[derive(Debug, Clone)]
pub enum Col {
    F64(Vec<Option<f64>>),
    I64(Vec<Option<i64>>),
    /// Values and the enum labels (`FieldInfo.enum_labels`).
    Enum(Vec<Option<i64>>, Vec<(i64, &'static str)>),
    Bool(Vec<Option<bool>>),
    Text(Vec<Option<&'static str>>),
    F64List(Vec<Vec<f64>>),
}

/// One topic: its main table and child tables.
#[derive(Debug, Clone)]
pub struct TopicSpec {
    pub entry: &'static str,
    pub class: TimingClass,
    /// Receive times, one per row of the main table, in file order.
    pub t_ns: Vec<i64>,
    /// Header stamps (`has_stamp` true), or None (`has_stamp` false, `stamp_ns` null).
    pub stamp_ns: Option<Vec<i64>>,
    /// Main table columns: name (the dotted path) and values.
    pub cols: Vec<(&'static str, Col)>,
    pub children: Vec<ChildSpec>,
}

/// A child table `<entry>__<field>` of a message array field `<entry>.<field>[]`.
#[derive(Debug, Clone)]
pub struct ChildSpec {
    pub field: &'static str,
    /// `row` of the main table of each element (`t_ns` and `idx` follow from it).
    pub parent_row: Vec<u64>,
    pub cols: Vec<(&'static str, Col)>,
}

/// A periodic topic with no rows yet; `hold_s` = 2.5 * `interval_s`.
pub fn periodic(entry: &'static str, interval_s: f64) -> TopicSpec {
    TopicSpec {
        entry,
        class: TimingClass::Periodic {
            median_interval_s: interval_s,
        },
        t_ns: Vec::new(),
        stamp_ns: None,
        cols: Vec::new(),
        children: Vec::new(),
    }
}

/// An on change topic with no rows yet; `hold_s` as M1.11: (session end - first sample) / 1e9,
/// 0.0 without samples.
pub fn on_change(entry: &'static str) -> TopicSpec {
    TopicSpec {
        class: TimingClass::OnChange,
        ..periodic(entry, 1.0)
    }
}

/// One events.parquet row (M1.11 columns). The name is also rde_ingest::EventRow (glob
/// re-export): test files never glob import both crates.
#[derive(Debug, Clone)]
pub struct EventRow {
    pub entry: &'static str,
    /// `state`, `counter`, `gap` or `voxel_break`.
    pub kind: &'static str,
    pub field: Option<&'static str>,
    /// List element of a child table field.
    pub element: Option<&'static str>,
    pub t0: i64,
    pub t1: i64,
    pub label: &'static str,
    pub value: Option<i64>,
}

/// A hand made session cache in a temp dir (removed on drop).
#[derive(Debug)]
pub struct TestCache {
    pub dir: tempfile::TempDir,
    pub cache: SessionCache,
}

fn col_len(col: &Col) -> usize {
    match col {
        Col::F64(v) => v.len(),
        Col::I64(v) | Col::Enum(v, _) => v.len(),
        Col::Bool(v) => v.len(),
        Col::Text(v) => v.len(),
        Col::F64List(v) => v.len(),
    }
}

fn col_array(col: &Col) -> ArrayRef {
    match col {
        Col::F64(v) => Arc::new(Float64Array::from(v.clone())),
        Col::I64(v) | Col::Enum(v, _) => Arc::new(Int64Array::from(v.clone())),
        Col::Bool(v) => Arc::new(BooleanArray::from(v.clone())),
        Col::Text(v) => Arc::new(StringArray::from(v.clone())),
        Col::F64List(v) => {
            let mut b = ListBuilder::new(Float64Builder::new());
            for list in v {
                b.values().append_slice(list);
                b.append(true);
            }
            Arc::new(b.finish())
        }
    }
}

fn col_info(entry: &str, path: &str, column: &str, col: &Col) -> FieldInfo {
    let numbers: Vec<f64> = match col {
        Col::F64(v) => v
            .iter()
            .flatten()
            .copied()
            .filter(|x| x.is_finite())
            .collect(),
        Col::I64(v) | Col::Enum(v, _) => v.iter().flatten().map(|&x| x as f64).collect(),
        _ => Vec::new(),
    };
    let nulls = match col {
        Col::F64(v) => v.iter().filter(|x| x.is_none()).count(),
        Col::I64(v) | Col::Enum(v, _) => v.iter().filter(|x| x.is_none()).count(),
        Col::Bool(v) => v.iter().filter(|x| x.is_none()).count(),
        Col::Text(v) => v.iter().filter(|x| x.is_none()).count(),
        Col::F64List(_) => 0,
    };
    let (ty, enum_labels) = match col {
        Col::F64(_) => (ColumnType::Float, None),
        Col::I64(_) => (ColumnType::Int, None),
        Col::Enum(_, labels) => (
            ColumnType::Enum,
            Some(labels.iter().map(|(v, l)| (*v, l.to_string())).collect()),
        ),
        Col::Bool(_) => (ColumnType::Bool, None),
        Col::Text(_) => (ColumnType::Text, None),
        Col::F64List(_) => (ColumnType::FloatList, None),
    };
    FieldInfo {
        field: format!("{entry}.{path}"),
        column: column.to_string(),
        ty,
        unit: None,
        label: None,
        enum_labels,
        role: None,
        derived: false,
        min: numbers.iter().copied().reduce(f64::min),
        max: numbers.iter().copied().reduce(f64::max),
        null_count: nulls as u64,
    }
}

fn write_table(path: &Path, columns: Vec<(&str, ArrayRef)>) {
    let schema = Arc::new(Schema::new(
        columns
            .iter()
            .map(|(name, a)| Field::new(*name, a.data_type().clone(), true))
            .collect::<Vec<_>>(),
    ));
    let batch = RecordBatch::try_new(
        Arc::clone(&schema),
        columns.into_iter().map(|(_, a)| a).collect(),
    )
    .expect("table columns of equal length");
    let props = WriterProperties::builder()
        .set_compression(Compression::ZSTD(ZstdLevel::default()))
        .build();
    let mut writer =
        ArrowWriter::try_new(File::create(path).expect("table file"), schema, Some(props))
            .expect("parquet writer");
    writer.write(&batch).expect("parquet write");
    writer.close().expect("parquet close");
}

fn write_topic(cache: &SessionCache, spec: &TopicSpec, end_ns: i64) -> TopicInfo {
    let n = spec.t_ns.len();
    let entry = spec.entry;
    let mut columns: Vec<(&str, ArrayRef)> = vec![
        ("row", Arc::new(UInt64Array::from_iter_values(0..n as u64))),
        ("t_ns", Arc::new(Int64Array::from(spec.t_ns.clone()))),
        (
            "stamp_ns",
            Arc::new(match &spec.stamp_ns {
                Some(s) => {
                    assert_eq!(s.len(), n, "{entry}: stamp_ns length");
                    Int64Array::from(s.clone())
                }
                None => Int64Array::from(vec![None; n]),
            }),
        ),
    ];
    let mut fields = Vec::new();
    for (name, col) in &spec.cols {
        assert_eq!(col_len(col), n, "{entry}.{name}: column length");
        columns.push((name, col_array(col)));
        fields.push(col_info(entry, name, name, col));
    }
    write_table(&cache.table_path(entry), columns);

    let mut children = Vec::new();
    for child in &spec.children {
        let table = format!("{entry}__{}", child.field);
        let rows = child.parent_row.len();
        let t: Vec<i64> = child
            .parent_row
            .iter()
            .map(|&r| spec.t_ns[usize::try_from(r).expect("row")])
            .collect();
        let mut idx = Vec::with_capacity(rows);
        for (i, r) in child.parent_row.iter().enumerate() {
            let before = child.parent_row[..i].iter().filter(|p| *p == r).count();
            idx.push(u32::try_from(before).expect("idx"));
        }
        let mut columns: Vec<(&str, ArrayRef)> = vec![
            (
                "parent_row",
                Arc::new(UInt64Array::from(child.parent_row.clone())),
            ),
            ("t_ns", Arc::new(Int64Array::from(t))),
            ("idx", Arc::new(UInt32Array::from(idx))),
        ];
        let mut child_fields = Vec::new();
        for (name, col) in &child.cols {
            assert_eq!(col_len(col), rows, "{table}.{name}: column length");
            columns.push((name, col_array(col)));
            child_fields.push(col_info(
                entry,
                &format!("{}[].{name}", child.field),
                name,
                col,
            ));
        }
        write_table(&cache.table_path(&table), columns);
        children.push(ChildTableInfo {
            table,
            field: format!("{entry}.{}[]", child.field),
            fields: child_fields,
            // After every field of the main table; a test moves it through schema.json.
            position: u32::try_from(spec.cols.len()).expect("position"),
            element_key: None,
        });
    }

    let first_ns = spec.t_ns.first().copied();
    let hold_s = match spec.class {
        TimingClass::Periodic { median_interval_s } => 2.5 * median_interval_s,
        TimingClass::OnChange => first_ns.map_or(0.0, |f| (end_ns - f) as f64 / 1e9),
    };
    TopicInfo {
        entry: entry.to_string(),
        full_type: None,
        short_type: None,
        resolved_by: ResolvedBy::Unresolved,
        format: "rdm-yaml-v3".to_string(),
        count: n as u64,
        rate_hz: None,
        first_ns,
        last_ns: spec.t_ns.last().copied(),
        has_stamp: spec.stamp_ns.is_some(),
        timing: TopicTiming {
            class: spec.class.clone(),
            hold_s,
            decided_by: "data".to_string(),
        },
        fields,
        children,
        notes: Vec::new(),
    }
}

fn event_kind(kind: &str) -> EventKind {
    match kind {
        "state" => EventKind::State,
        "counter" => EventKind::Counter,
        "gap" => EventKind::Gap,
        "voxel_break" => EventKind::VoxelBreak,
        other => panic!("unknown event kind {other}"),
    }
}

/// Writes meta.json (rde_ingest::Meta with the current CACHE_VERSION and INGEST_VERSION, so
/// CacheDir::status says Ingested), schema.json, tables/*.parquet (zstd) and events.parquet
/// (through rde_ingest::write_events) in the M1 layout into a temp
/// `CacheDir::new(dir).session(key)`; a topic with no t_ns gets a 0 row main file (as M1.12).
pub fn build_session(end_s: f64, topics: Vec<TopicSpec>, events: Vec<EventRow>) -> TestCache {
    let dir = tempfile::tempdir().expect("temp dir");
    let key = SessionKey::new("test_session", &"0".repeat(64));
    let cache = build_session_in(dir.path(), &key, "test_session", end_s, topics, events);
    TestCache { dir, cache }
}

/// The same into `CacheDir::new(cache_root).session(key)`, for server tests whose key must
/// match a real source session.
pub fn build_session_in(
    cache_root: &Path,
    key: &SessionKey,
    session_name: &str,
    end_s: f64,
    mut topics: Vec<TopicSpec>,
    events: Vec<EventRow>,
) -> SessionCache {
    let cache = CacheDir::new(cache_root.to_path_buf()).session(key);
    std::fs::create_dir_all(cache.dir.join("tables")).expect("cache dir");
    let end_ns = at(end_s);
    topics.sort_by_key(|t| t.entry);
    let schema = SessionSchema {
        session_key: key.0.clone(),
        start_ns: S0,
        end_ns,
        topics: topics
            .iter()
            .map(|t| write_topic(&cache, t, end_ns))
            .collect(),
    };
    std::fs::write(
        cache.schema_path(),
        serde_json::to_vec_pretty(&schema).expect("schema json"),
    )
    .expect("schema.json");
    let rows: Vec<rde_ingest::EventRow> = events
        .iter()
        .map(|e| rde_ingest::EventRow {
            entry: e.entry.to_string(),
            kind: event_kind(e.kind),
            field: e.field.map(str::to_string),
            element: e.element.map(str::to_string),
            t0_ns: e.t0,
            t1_ns: e.t1,
            label: e.label.to_string(),
            value: e.value,
        })
        .collect();
    rde_ingest::write_events(&cache.events_path(), &rows).expect("events.parquet");
    let fingerprint = "0".repeat(64);
    let meta = Meta {
        cache_version: CACHE_VERSION,
        ingest_version: INGEST_VERSION,
        session_name: session_name.to_string(),
        source_path: String::new(),
        source_kind: SourceKind::Dir,
        fingerprint,
        fingerprinted_at: "2026-01-01T00:00:00.000000000Z".to_string(),
        ingested_at: "2026-01-01T00:00:00.000000000Z".to_string(),
        start_ns: S0,
        end_ns,
        // the default timing keys, which a server of the default configuration expects
        timing: Some(rde_ingest::TimingConfig::default()),
        voxels: None,
        recorder: None,
    };
    std::fs::write(
        cache.meta_path(),
        serde_json::to_vec_pretty(&meta).expect("meta json"),
    )
    .expect("meta.json");
    cache
}

/// Sets `stamp_ns` of the given rows of a main table to null (as a message without a usable
/// header stamp would leave it).
pub fn null_stamps(cache: &SessionCache, entry: &str, rows: &[usize]) {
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

/// The crate internal time series with a hand made keep set (no conditions needed).
pub fn timeseries_with_keep(
    q: &SessionQuery,
    req: &QueryRequest,
    keep: &[Interval],
) -> Result<RecordBatch, QueryError> {
    crate::timeseries::timeseries(&q.ctx(), req, Some(keep))
}

/// The crate internal table with a hand made keep set (no conditions needed).
pub fn table_with_keep(
    q: &SessionQuery,
    req: &QueryRequest,
    keep: &[Interval],
) -> Result<RecordBatch, QueryError> {
    crate::table::table(&q.ctx(), req, Some(keep))
}

/// A field with no aggregate, bin or time format, `use_stamp` false.
pub fn enc(field: &str) -> Encoding {
    Encoding {
        field: field.to_string(),
        aggregate: None,
        bin: None,
        time_format: None,
        use_stamp: false,
    }
}

/// A TimeSeries request of `fields` as Y over `window` (seconds from S0).
pub fn ts_request(fields: &[&str], window: (f64, f64), pixel_width: u32) -> QueryRequest {
    QueryRequest {
        view: ViewSpec {
            spec_version: ViewSpec::VERSION,
            id: "test".to_string(),
            kind: ViewKind::TimeSeries,
            title: String::new(),
            encodings: Encodings {
                y: fields.iter().map(|f| enc(f)).collect(),
                ..Encodings::default()
            },
            align: None,
            filters: Vec::new(),
            ignore_workspace_conditions: false,
            time: TimeScope::Global,
            style: serde_json::json!({}),
        },
        window: Interval {
            t0_ns: at(window.0),
            t1_ns: at(window.1),
        },
        pixel_width,
        conditions: Vec::new(),
    }
}

/// One TimeSeries row: (t_ns, v, v_min, v_max).
pub type SeriesRow = (i64, Option<f64>, Option<f64>, Option<f64>);

/// The rows of one series of a TimeSeries result.
pub fn series(batch: &RecordBatch, name: &str) -> Vec<SeriesRow> {
    let names = col_str(batch, "series");
    let t = col_i64(batch, "t_ns");
    let v = col_f64(batch, "v");
    let lo = col_f64(batch, "v_min");
    let hi = col_f64(batch, "v_max");
    (0..batch.num_rows())
        .filter(|&i| names[i].as_deref() == Some(name))
        .map(|i| (t[i].expect("t_ns"), v[i], lo[i], hi[i]))
        .collect()
}

/// A schema metadata value; panics when the key is missing.
pub fn meta(batch: &RecordBatch, key: &str) -> String {
    batch
        .schema()
        .metadata()
        .get(key)
        .unwrap_or_else(|| panic!("metadata {key} missing"))
        .clone()
}

/// The SQL of build_frame for the encoding fields of `spec` (`@time` skipped).
pub fn frame_sql(q: &SessionQuery, spec: &ViewSpec, window: (f64, f64)) -> String {
    let e = &spec.encodings;
    let mut fields: Vec<String> = Vec::new();
    for enc in e.x.iter().chain(&e.y).chain(&e.tooltip) {
        if enc.field != FieldRef::TIME && !fields.contains(&enc.field) {
            fields.push(enc.field.clone());
        }
    }
    let window = Interval {
        t0_ns: at(window.0),
        t1_ns: at(window.1),
    };
    build_frame(&q.ctx(), spec, &fields, window)
        .expect("build_frame")
        .sql
}

/// The types of the columns of build_frame for the Y fields of `spec`.
pub fn frame_types(q: &SessionQuery, spec: &ViewSpec, window: (f64, f64)) -> Vec<ColumnType> {
    let fields: Vec<String> = spec.encodings.y.iter().map(|e| e.field.clone()).collect();
    let window = Interval {
        t0_ns: at(window.0),
        t1_ns: at(window.1),
    };
    let frame = build_frame(&q.ctx(), spec, &fields, window).expect("build_frame");
    frame.columns.iter().map(|c| c.field.ty).collect()
}

/// build_frame as a batch: `t_ns`, one Float64 column per field named by its FieldRef (the
/// encoding fields x, y, color, size and tooltip, `@time` skipped), metadata rde.base_entry and
/// rde.unmatched_series (matched fields with no value while the base had rows).
pub fn frame(q: &SessionQuery, spec: &ViewSpec, window: (f64, f64)) -> RecordBatch {
    let e = &spec.encodings;
    let mut fields: Vec<String> = Vec::new();
    for enc in
        e.x.iter()
            .chain(&e.y)
            .chain(&e.color)
            .chain(&e.size)
            .chain(&e.tooltip)
    {
        if enc.field != FieldRef::TIME && !fields.contains(&enc.field) {
            fields.push(enc.field.clone());
        }
    }
    let window = Interval {
        t0_ns: at(window.0),
        t1_ns: at(window.1),
    };
    let ctx = q.ctx();
    let frame = build_frame(&ctx, spec, &fields, window).expect("build_frame");
    let select: Vec<String> = std::iter::once("\"t_ns\"".to_string())
        .chain(frame.columns.iter().map(|c| {
            format!(
                "TRY_CAST({} AS DOUBLE) AS {}",
                ident(&c.name),
                ident(&c.field.field)
            )
        }))
        .collect();
    let sql = format!(
        "SELECT {} FROM ({}) ORDER BY \"t_ns\"",
        select.join(", "),
        frame.sql
    );
    let mut stmt = ctx.prepare(&sql).expect("frame sql");
    let arrow = stmt.query_arrow([]).expect("frame query");
    let schema = arrow.get_schema();
    let batches: Vec<RecordBatch> = arrow.collect();
    let batch = arrow::compute::concat_batches(&schema, &batches).expect("frame batches");
    let unmatched: Vec<&str> = frame
        .columns
        .iter()
        .filter(|c| {
            c.matched
                && batch.num_rows() > 0
                && col_f64(&batch, &c.field.field).iter().all(Option::is_none)
        })
        .map(|c| c.field.field.as_str())
        .collect();
    let metadata = HashMap::from([
        (meta_keys::BASE_ENTRY.to_string(), frame.base_entry.clone()),
        (
            meta_keys::UNMATCHED_SERIES.to_string(),
            serde_json::to_string(&unmatched).expect("json"),
        ),
    ]);
    let schema = Arc::new(schema.as_ref().clone().with_metadata(metadata));
    batch.with_schema(schema).expect("frame schema")
}

/// The value of `column` in the row with this `t_ns` (the first one), None when null or when
/// no row has that time.
pub fn value_at(batch: &RecordBatch, column: &str, t_ns: i64) -> Option<f64> {
    let t = col_i64(batch, "t_ns");
    let v = col_f64(batch, column);
    t.iter().position(|x| *x == Some(t_ns)).and_then(|i| v[i])
}

fn repo() -> PathBuf {
    PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("../../..")
}

struct NoProgress;

impl ProgressSink for NoProgress {
    fn event(&self, _key: &SessionKey, _event: IngestEvent) {}
}

/// Ingests of `open_fixture`, by case, in one temp cache kept for the test process.
static FIXTURES: OnceLock<Mutex<(tempfile::TempDir, HashMap<String, SessionCache>)>> =
    OnceLock::new();

/// Ingests the single session of `fixtures/generated/<case>/` (rde_ingest::ingest with the
/// repository's message definitions and semantics, `TimingConfig::default()`) into a temp cache
/// kept for the test process, once per case, and opens it.
pub fn open_fixture(case: &str) -> SessionQuery {
    open_fixture_with(case, QueryOptions::default())
}

/// `open_fixture` with other limits (the cache of the case is shared).
pub fn open_fixture_with(case: &str, opts: QueryOptions) -> SessionQuery {
    let lock = FIXTURES
        .get_or_init(|| Mutex::new((tempfile::tempdir().expect("temp dir"), HashMap::new())));
    let cache = {
        let mut guard = lock.lock().unwrap_or_else(|e| e.into_inner());
        let (dir, cases) = &mut *guard;
        match cases.get(case) {
            Some(cache) => cache.clone(),
            None => {
                let case_dir = repo().join("fixtures/generated").join(case);
                let sessions: Vec<PathBuf> = std::fs::read_dir(&case_dir)
                    .unwrap_or_else(|e| panic!("{}: {e}", case_dir.display()))
                    .map(|e| e.expect("dir entry").path())
                    .filter(|p| p.is_dir() || p.to_string_lossy().ends_with(".tar.xz"))
                    .collect();
                assert_eq!(sessions.len(), 1, "{case}: one session expected");
                let source = rde_formats::open_source(&sessions[0]).expect("open source");
                let opts = IngestOptions {
                    memory_budget_mib: 256,
                    threads: 2,
                    timing: TimingConfig::default(),
                    voxels: rde_ingest::VoxelConfig::default(),
                    registry: Arc::new(
                        Registry::load(&repo().join("schemas/msgs")).expect("registry"),
                    ),
                    semantics: Arc::new(
                        Semantics::load(&repo().join("schemas/semantics")).expect("semantics"),
                    ),
                };
                let caches = CacheDir::new(dir.path().to_path_buf());
                let report = rde_ingest::ingest(source.as_ref(), &caches, &opts, &NoProgress)
                    .expect("ingest");
                let cache = caches.session(&report.session_key);
                cases.insert(case.to_string(), cache.clone());
                cache
            }
        }
    };
    SessionQuery::open_with(&cache, opts).expect("open fixture session")
}

/// `start_ns` of the session's schema.
pub fn start_ns(q: &SessionQuery) -> i64 {
    q.schema().start_ns
}

/// The window from `t0_s` to `t1_s` seconds after the session start.
pub fn win(q: &SessionQuery, t0_s: f64, t1_s: f64) -> Interval {
    let s = start_ns(q);
    Interval {
        t0_ns: s + (t0_s * 1e9).round() as i64,
        t1_ns: s + (t1_s * 1e9).round() as i64,
    }
}

fn column<'a>(b: &'a RecordBatch, name: &str) -> &'a ArrayRef {
    b.column_by_name(name)
        .unwrap_or_else(|| panic!("column {name} missing"))
}

fn typed<'a, T: 'static>(b: &'a RecordBatch, name: &str) -> &'a T {
    let c = column(b, name);
    c.as_any()
        .downcast_ref::<T>()
        .unwrap_or_else(|| panic!("column {name} is {:?}", c.data_type()))
}

pub fn col_f64(b: &RecordBatch, name: &str) -> Vec<Option<f64>> {
    typed::<Float64Array>(b, name).iter().collect()
}

pub fn col_i64(b: &RecordBatch, name: &str) -> Vec<Option<i64>> {
    typed::<Int64Array>(b, name).iter().collect()
}

pub fn col_u64(b: &RecordBatch, name: &str) -> Vec<Option<u64>> {
    typed::<UInt64Array>(b, name).iter().collect()
}

pub fn col_u32(b: &RecordBatch, name: &str) -> Vec<Option<u32>> {
    typed::<UInt32Array>(b, name).iter().collect()
}

/// A text column (Utf8, LargeUtf8 or Utf8View) as strings.
pub fn col_str(b: &RecordBatch, name: &str) -> Vec<Option<String>> {
    let c = column(b, name);
    let utf8 =
        arrow::compute::cast(c, &DataType::Utf8).unwrap_or_else(|e| panic!("column {name}: {e}"));
    let s = utf8
        .as_any()
        .downcast_ref::<StringArray>()
        .expect("utf8 after cast");
    s.iter().map(|x| x.map(str::to_string)).collect()
}
