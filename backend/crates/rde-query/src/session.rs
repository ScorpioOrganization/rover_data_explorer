//! Opening a session: one in memory DuckDB with a view per table of the session's cache.

use std::path::{Path, PathBuf};
use std::sync::Arc;
use std::sync::atomic::{AtomicU64, Ordering};

use arrow::record_batch::RecordBatch;
use duckdb::{Config, Connection};
use rde_ingest::SessionCache;
use rde_model::{
    ColumnType, Condition, ConditionResult, ExportFormat, FieldInfo, Interval, QueryRequest,
    RecordTree, SessionSchema,
};

use crate::QueryError;

/// Limits of the queries of one session.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct QueryOptions {
    /// Most rows of one time series before it is downsampled (Config
    /// `query_max_points_per_series`, default 5000, profile small 2000).
    pub max_points_per_series: u32,
    /// Most rows of a Table result and most markers of one Events marker lane (Config
    /// `query_max_table_rows`, default 100 000).
    pub max_table_rows: u32,
    /// Most rows of a Map2d or Scatter point result before it is thinned (default 20 000).
    pub max_points_2d: u32,
    /// Most cells or bars of a binned result before its bins are made wider (default 20 000).
    pub max_bins: u32,
    /// DuckDB worker threads; 0 = min(available cores, 4).
    pub duckdb_threads: usize,
    /// DuckDB memory limit in MiB (default 2048); above it DuckDB spills to its temp directory.
    pub duckdb_memory_limit_mib: u64,
}

impl Default for QueryOptions {
    fn default() -> Self {
        Self {
            max_points_per_series: 5000,
            max_table_rows: 100_000,
            max_points_2d: 20_000,
            max_bins: 20_000,
            duckdb_threads: 0,
            duckdb_memory_limit_mib: 2048,
        }
    }
}

/// What the connections of one session share: the condition cache and the work counters.
#[derive(Debug, Default)]
pub(crate) struct Shared {
    pub conditions: crate::conditions::ConditionCache,
    /// SQL statements run through `Ctx::prepare` and `Ctx::query_row`.
    statements: AtomicU64,
    /// Topic reads of conditions (`conditions::samples` and the reads of an InArea condition).
    pub condition_reads: AtomicU64,
}

/// What the query modules get: the connection, the session's schema and the limits.
#[derive(Clone, Copy)]
pub(crate) struct Ctx<'a> {
    conn: &'a Connection,
    pub schema: &'a SessionSchema,
    pub opts: &'a QueryOptions,
    /// `<cache_dir>/tmp`, for temp files (the Parquet export).
    pub tmp_dir: &'a Path,
    pub shared: &'a Shared,
}

impl<'a> Ctx<'a> {
    /// The same context with other limits.
    pub fn with_opts(self, opts: &'a QueryOptions) -> Self {
        Self { opts, ..self }
    }

    /// `conn.prepare`, counted.
    pub fn prepare(&self, sql: &str) -> duckdb::Result<duckdb::Statement<'a>> {
        self.shared.statements.fetch_add(1, Ordering::Relaxed);
        self.conn.prepare(sql)
    }

    /// `conn.query_row`, counted.
    pub fn query_row<T>(
        &self,
        sql: &str,
        f: impl FnOnce(&duckdb::Row<'_>) -> duckdb::Result<T>,
    ) -> duckdb::Result<T> {
        self.shared.statements.fetch_add(1, Ordering::Relaxed);
        self.conn.query_row(sql, [], f)
    }
}

/// A DuckDB connection with views over the session's Parquet files.
pub struct SessionQuery {
    conn: Connection,
    schema: SessionSchema,
    opts: QueryOptions,
    /// `<cache_dir>/tmp`.
    tmp_dir: PathBuf,
    /// Shared with the clones of `try_clone` (they query the same database).
    shared: Arc<Shared>,
}

impl std::fmt::Debug for SessionQuery {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.debug_struct("SessionQuery")
            .field("session_key", &self.schema.session_key)
            .field("opts", &self.opts)
            .finish_non_exhaustive()
    }
}

/// `name` as a quoted SQL identifier.
pub(crate) fn ident(name: &str) -> String {
    format!("\"{}\"", name.replace('"', "\"\""))
}

/// `text` as a SQL string literal.
pub(crate) fn literal(text: &str) -> String {
    format!("'{}'", text.replace('\'', "''"))
}

/// DuckDB type of a column of `ty`.
pub(crate) fn duckdb_type(ty: ColumnType) -> &'static str {
    match ty {
        ColumnType::Bool => "BOOLEAN",
        ColumnType::Int | ColumnType::Enum => "BIGINT",
        ColumnType::UInt => "UBIGINT",
        ColumnType::Float => "DOUBLE",
        ColumnType::Text => "VARCHAR",
        ColumnType::FloatList => "DOUBLE[]",
        ColumnType::IntList => "BIGINT[]",
        ColumnType::TextList => "VARCHAR[]",
    }
}

/// The cache root of a session cache: `SessionCache::dir` is `<root>/sessions/<key>`.
fn cache_root(cache: &SessionCache) -> Result<PathBuf, QueryError> {
    cache
        .dir
        .parent()
        .and_then(Path::parent)
        .map(Path::to_path_buf)
        .ok_or_else(|| {
            QueryError::Schema(format!(
                "{} is not below <cache_dir>/sessions",
                cache.dir.display()
            ))
        })
}

fn path_text(path: &Path) -> Result<String, QueryError> {
    path.to_str()
        .map(str::to_string)
        .ok_or_else(|| QueryError::Schema(format!("path is not UTF-8: {}", path.display())))
}

/// `CREATE VIEW` of one table: the Parquet file, or a typed empty view when it is missing.
fn view_sql(
    table: &str,
    path: &Path,
    lead: &[(&str, &str)],
    fields: &[FieldInfo],
) -> Result<String, QueryError> {
    let body = if path.is_file() {
        format!("SELECT * FROM read_parquet({})", literal(&path_text(path)?))
    } else {
        let columns: Vec<String> = lead
            .iter()
            .map(|(name, ty)| format!("CAST(NULL AS {ty}) AS {}", ident(name)))
            .chain(fields.iter().map(|f| {
                format!(
                    "CAST(NULL AS {}) AS {}",
                    duckdb_type(f.ty),
                    ident(&f.column)
                )
            }))
            .collect();
        format!("SELECT {} WHERE false", columns.join(", "))
    };
    Ok(format!("CREATE VIEW {} AS {body}", ident(table)))
}

/// The schema of the views that are no topic tables. The topic views live in `main` and are
/// named by entry (file stems, any name), so a view in this schema cannot collide with them.
const INTERNAL_SCHEMA: &str = "rde";

/// The view over `events.parquet` (M1.11), qualified: `"rde"."events"`.
pub(crate) fn events_view() -> String {
    format!("{}.{}", ident(INTERNAL_SCHEMA), ident("events"))
}

/// `CREATE VIEW` of `events.parquet`, or a typed empty view when the file is missing.
fn events_view_sql(path: &Path) -> Result<String, QueryError> {
    let body = if path.is_file() {
        format!(
            "SELECT \"entry\", \"kind\", \"field\", \"t0_ns\", \"t1_ns\", \"label\", \"value\", \
             \"element\" FROM read_parquet({})",
            literal(&path_text(path)?)
        )
    } else {
        "SELECT CAST(NULL AS VARCHAR) AS \"entry\", CAST(NULL AS VARCHAR) AS \"kind\", \
         CAST(NULL AS VARCHAR) AS \"field\", CAST(NULL AS BIGINT) AS \"t0_ns\", \
         CAST(NULL AS BIGINT) AS \"t1_ns\", CAST(NULL AS VARCHAR) AS \"label\", \
         CAST(NULL AS BIGINT) AS \"value\", CAST(NULL AS VARCHAR) AS \"element\" WHERE false"
            .to_string()
    };
    Ok(format!(
        "CREATE SCHEMA {}; CREATE VIEW {} AS {body}",
        ident(INTERNAL_SCHEMA),
        events_view()
    ))
}

const MAIN_LEAD: [(&str, &str); 3] = [
    ("row", "UBIGINT"),
    ("t_ns", "BIGINT"),
    ("stamp_ns", "BIGINT"),
];
const CHILD_LEAD: [(&str, &str); 3] = [
    ("parent_row", "UBIGINT"),
    ("t_ns", "BIGINT"),
    ("idx", "UINTEGER"),
];
const CHILD2_LEAD: [(&str, &str); 4] = [
    ("parent_row", "UBIGINT"),
    ("t_ns", "BIGINT"),
    ("idx", "UINTEGER"),
    ("parent_idx", "UINTEGER"),
];

impl SessionQuery {
    /// Opens the session with [`QueryOptions::default`].
    pub fn open(cache: &SessionCache) -> Result<Self, QueryError> {
        Self::open_with(cache, QueryOptions::default())
    }

    /// Opens an in memory DuckDB with `opts`, its temp and home directories below the cache root
    /// (`<cache_dir>/tmp/duckdb`, `<cache_dir>/tmp/duckdb-home`, so DuckDB never writes to the
    /// working dir or `HOME`), reads `schema.json` and creates one view per table plus the view
    /// `"rde"."events"` over `events.parquet`.
    pub fn open_with(cache: &SessionCache, opts: QueryOptions) -> Result<Self, QueryError> {
        let root = cache_root(cache)?;
        let temp = root.join("tmp").join("duckdb");
        let home = root.join("tmp").join("duckdb-home");
        std::fs::create_dir_all(&temp)?;
        std::fs::create_dir_all(&home)?;
        let threads = if opts.duckdb_threads > 0 {
            opts.duckdb_threads
        } else {
            std::thread::available_parallelism()
                .map_or(1, usize::from)
                .min(4)
        };
        let config = Config::default()
            .threads(i64::try_from(threads).unwrap_or(4))?
            .max_memory(&format!("{}MiB", opts.duckdb_memory_limit_mib))?
            .with("temp_directory", path_text(&temp)?)?
            .with("home_directory", path_text(&home)?)?;
        let conn = Connection::open_in_memory_with_flags(config)?;

        let text = std::fs::read_to_string(cache.schema_path())
            .map_err(|e| QueryError::Schema(format!("schema.json: {e}")))?;
        let schema: SessionSchema = serde_json::from_str(&text)
            .map_err(|e| QueryError::Schema(format!("schema.json: {e}")))?;

        let mut sql = vec![events_view_sql(&cache.events_path())?];
        for topic in &schema.topics {
            sql.push(view_sql(
                &topic.entry,
                &cache.table_path(&topic.entry),
                &MAIN_LEAD,
                &topic.fields,
            )?);
            for child in &topic.children {
                let lead: &[(&str, &str)] = if is_second_level(&child.field) {
                    &CHILD2_LEAD
                } else {
                    &CHILD_LEAD
                };
                sql.push(view_sql(
                    &child.table,
                    &cache.table_path(&child.table),
                    lead,
                    &child.fields,
                )?);
            }
        }
        conn.execute_batch(&format!("{};", sql.join(";\n")))?;
        Ok(Self {
            conn,
            schema,
            opts,
            tmp_dir: root.join("tmp"),
            shared: Arc::default(),
        })
    }

    /// A second connection to the same database (the views are shared), for another thread.
    pub fn try_clone(&self) -> Result<Self, QueryError> {
        Ok(Self {
            conn: self.conn.try_clone()?,
            schema: self.schema.clone(),
            opts: self.opts.clone(),
            tmp_dir: self.tmp_dir.clone(),
            shared: Arc::clone(&self.shared),
        })
    }

    pub fn schema(&self) -> &SessionSchema {
        &self.schema
    }

    pub(crate) fn ctx(&self) -> Ctx<'_> {
        Ctx {
            conn: &self.conn,
            schema: &self.schema,
            opts: &self.opts,
            tmp_dir: &self.tmp_dir,
            shared: &self.shared,
        }
    }

    /// SQL statements this session's connections have run (all clones together).
    #[cfg(feature = "test-support")]
    pub fn statements_run(&self) -> u64 {
        self.shared.statements.load(Ordering::Relaxed)
    }

    /// Topic reads of conditions on this session's connections (all clones together); a
    /// condition answered from the cache reads none.
    #[cfg(feature = "test-support")]
    pub fn condition_reads(&self) -> u64 {
        self.shared.condition_reads.load(Ordering::Relaxed)
    }

    /// Runs a view query: validates it, applies the conditions and dispatches on the kind.
    pub fn run(&self, req: &QueryRequest) -> Result<RecordBatch, QueryError> {
        crate::run::run(&self.ctx(), req)
    }

    /// Intervals of every enabled condition, then "@keep" and "@highlight" (M2.4).
    pub fn conditions(
        &self,
        conds: &[Condition],
        window: Interval,
    ) -> Result<Vec<ConditionResult>, QueryError> {
        crate::conditions::conditions(&self.ctx(), conds, window)
    }

    /// Main table rows of `entry` in the window, paged (M2.5).
    pub fn records(
        &self,
        entry: &str,
        window: Interval,
        limit: u32,
        offset: u32,
    ) -> Result<RecordBatch, QueryError> {
        crate::records::records(&self.ctx(), entry, window, limit, offset)
    }

    /// One record rebuilt into its value tree (M2.5).
    pub fn record_tree(&self, entry: &str, row: u64) -> Result<RecordTree, QueryError> {
        crate::records::record_tree(&self.ctx(), entry, row)
    }

    /// Samples and coverage per bin of each entry (M2.5).
    pub fn availability(
        &self,
        entries: &[String],
        window: Interval,
        bins: u32,
    ) -> Result<RecordBatch, QueryError> {
        crate::availability::availability(&self.ctx(), entries, window, bins)
    }

    /// Rows of `events.parquet` in the window (M2.5).
    pub fn timeline_events(&self, window: Interval) -> Result<RecordBatch, QueryError> {
        crate::timeline::timeline_events(&self.ctx(), window)
    }

    /// The view's data at full resolution, no downsampling (M2.6).
    pub fn export(
        &self,
        req: &QueryRequest,
        format: ExportFormat,
        out: &mut dyn std::io::Write,
    ) -> Result<(), QueryError> {
        crate::export::export(&self.ctx(), req, format, out)
    }
}

/// Whether a child table field (`ChildTableInfo.field`, `<entry>.a[]` or `<entry>.a[].b[]`)
/// names a second level table, which has `parent_idx` and is not queried (ruling R-M2-4).
pub(crate) fn is_second_level(child_field: &str) -> bool {
    child_field.matches("[]").count() >= 2
}
