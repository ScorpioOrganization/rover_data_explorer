//! Export of a view's data at full resolution (M2.6): no downsampling, no row cap, the
//! conditions applied as in the view.
//!
//! - TimeSeries: the wide frame of `build_frame` aligned on the view's default base entry (the
//!   time series inspector has no base select) with `align.method` and tolerance: `t_ns`,
//!   `time_utc`, one column per Y field then per tooltip field (named by FieldRef), then `split`.
//!   The keep set is matched on each row's receive time (`rt_ns`, ruling R-M2-15), which is not
//!   exported. On stamps, rows with a null stamp are left out (R-M2-3).
//! - Table: every row of the Table query. Events: the rows of the Events layout.
//! - Map2d, Scatter, Bar, Histogram, Summary: the rows of the view without its point and bin
//!   limits.
//!
//! Every enum column of a time series, table or events is followed by `<column>.label`. CSV and
//! JSON stream batch by batch through
//! the arrow writers; Parquet (zstd) is written to an unnamed temp file in `<cache_dir>/tmp/`
//! first, then copied to the output.

use std::collections::HashMap;
use std::io::{Seek, SeekFrom, Write};
use std::sync::Arc;

use arrow::array::{Array, ArrayRef, AsArray, BooleanArray, StringArray, StringBuilder};
use arrow::compute::{cast, filter_record_batch};
use arrow::datatypes::{DataType, Field, FieldRef as ArrowField, Float64Type, Int64Type, Schema};
use arrow::error::ArrowError;
use arrow::json::writer::{
    Encoder, EncoderFactory, EncoderOptions, JsonArray, NullableEncoder, make_encoder,
};
use arrow::record_batch::RecordBatch;
use chrono::{DateTime, SecondsFormat};
use parquet::arrow::ArrowWriter;
use parquet::basic::{Compression, ZstdLevel};
use parquet::file::properties::WriterProperties;
use rde_model::{
    Align, ColumnType, CondMode, ExportFormat, FieldRef, Interval, QueryRequest, ViewKind, ViewSpec,
};

use crate::QueryError;
use crate::events::events_rows;
use crate::fields::resolve;
use crate::frame::build_frame;
use crate::run::{self, checked_keep, effective_window, kind_name};
use crate::session::{Ctx, QueryOptions};
use crate::table::table_plan;

/// One output column, made from a column of the query batch (by index).
#[derive(Debug, Clone)]
enum Out {
    /// The column as it is.
    Column { source: usize, name: String },
    /// `time_utc`: the ns time of the column as RFC 3339 UTC with 9 fraction digits.
    TimeUtc { source: usize },
    /// The label text of each value of an enum column (null when the value has no label).
    Label {
        source: usize,
        name: String,
        labels: HashMap<i64, String>,
    },
}

/// Pushes the column `source` named `name`, followed by its label column when it is an enum.
fn push_column(
    outs: &mut Vec<Out>,
    source: usize,
    name: &str,
    ty: ColumnType,
    labels: Option<&Vec<(i64, String)>>,
) {
    outs.push(Out::Column {
        source,
        name: name.to_string(),
    });
    if ty == ColumnType::Enum {
        outs.push(Out::Label {
            source,
            name: format!("{name}.label"),
            labels: labels.into_iter().flatten().cloned().collect(),
        });
    }
}

fn index_of(schema: &Schema, name: &str) -> Result<usize, QueryError> {
    Ok(schema.index_of(name)?)
}

/// The schema of the output: every column nullable, labels and `time_utc` Utf8.
fn out_schema(query: &Schema, outs: &[Out]) -> Arc<Schema> {
    let fields: Vec<Field> = outs
        .iter()
        .map(|o| match o {
            Out::Column { source, name } => {
                Field::new(name, query.field(*source).data_type().clone(), true)
            }
            Out::TimeUtc { .. } => Field::new("time_utc", DataType::Utf8, true),
            Out::Label { name, .. } => Field::new(name, DataType::Utf8, true),
        })
        .collect();
    Arc::new(Schema::new(fields))
}

/// The output columns of one query batch.
fn shape(
    batch: &RecordBatch,
    outs: &[Out],
    schema: &Arc<Schema>,
) -> Result<RecordBatch, QueryError> {
    let columns: Vec<ArrayRef> = outs
        .iter()
        .map(|o| -> Result<ArrayRef, QueryError> {
            Ok(match o {
                Out::Column { source, .. } => batch.column(*source).clone(),
                Out::TimeUtc { source } => {
                    let t = cast(batch.column(*source), &DataType::Int64)?;
                    let text: StringArray = t
                        .as_primitive::<Int64Type>()
                        .iter()
                        .map(|t| {
                            t.map(|t| {
                                DateTime::from_timestamp_nanos(t)
                                    .to_rfc3339_opts(SecondsFormat::Nanos, true)
                            })
                        })
                        .collect();
                    Arc::new(text)
                }
                Out::Label { source, labels, .. } => {
                    let v = cast(batch.column(*source), &DataType::Int64)?;
                    let text: StringArray = v
                        .as_primitive::<Int64Type>()
                        .iter()
                        .map(|v| v.and_then(|v| labels.get(&v).map(String::as_str)))
                        .collect();
                    Arc::new(text)
                }
            })
        })
        .collect::<Result<_, _>>()?;
    Ok(RecordBatch::try_new(schema.clone(), columns)?)
}

/// The rows of `batch` whose receive time (column `rt`) lies in `keep` (normalized).
fn keep_rows(batch: &RecordBatch, rt: usize, keep: &[Interval]) -> Result<RecordBatch, QueryError> {
    let rt = cast(batch.column(rt), &DataType::Int64)?;
    let mask: BooleanArray = rt
        .as_primitive::<Int64Type>()
        .iter()
        .map(|t| Some(t.is_some_and(|t| crate::intervals::contains(keep, t))))
        .collect();
    Ok(filter_record_batch(batch, &mask)?)
}

/// A float as CSV text: shortest round trip form (`5`, `1.5`, `1e300`), `nan`, `inf`, `-inf`.
fn csv_float(v: f64) -> String {
    if v.is_nan() {
        "nan".to_string()
    } else if v.is_infinite() {
        if v > 0.0 { "inf" } else { "-inf" }.to_string()
    } else {
        let s = format!("{v:?}");
        match s.strip_suffix(".0") {
            Some(int) => int.to_string(),
            None => s,
        }
    }
}

/// JSON floats: finite ones as numbers in shortest round trip form (`5.0`), nan and inf as the
/// strings `"nan"`, `"inf"`, `"-inf"` (JSON has no such numbers).
#[derive(Debug)]
struct FloatEncoderFactory;

struct FloatEncoder(arrow::array::Float64Array);

impl Encoder for FloatEncoder {
    fn encode(&mut self, idx: usize, out: &mut Vec<u8>) {
        let v = self.0.value(idx);
        let text = if v.is_finite() {
            format!("{v:?}")
        } else {
            format!("\"{}\"", csv_float(v))
        };
        out.extend_from_slice(text.as_bytes());
    }
}

impl EncoderFactory for FloatEncoderFactory {
    fn make_default_encoder<'a>(
        &self,
        _field: &'a ArrowField,
        array: &'a dyn Array,
        _options: &'a EncoderOptions,
    ) -> Result<Option<NullableEncoder<'a>>, ArrowError> {
        if !matches!(
            array.data_type(),
            DataType::Float16 | DataType::Float32 | DataType::Float64
        ) {
            return Ok(None);
        }
        let v = cast(array, &DataType::Float64)?;
        let v = v.as_primitive::<Float64Type>().clone();
        let nulls = v.nulls().cloned();
        Ok(Some(NullableEncoder::new(Box::new(FloatEncoder(v)), nulls)))
    }
}

/// Whether the CSV writer needs `ty` as text: floats (own format) and nested values (as JSON).
fn csv_text(ty: &DataType) -> bool {
    matches!(
        ty,
        DataType::Float16
            | DataType::Float32
            | DataType::Float64
            | DataType::List(_)
            | DataType::LargeList(_)
            | DataType::FixedSizeList(..)
            | DataType::ListView(_)
            | DataType::LargeListView(_)
            | DataType::Struct(_)
            | DataType::Map(..)
    )
}

/// `batch` for the CSV writer: floats as [`csv_float`] text, lists and structs as JSON text.
fn csv_batch(batch: &RecordBatch) -> Result<RecordBatch, QueryError> {
    let schema = batch.schema();
    let mut fields = Vec::with_capacity(batch.num_columns());
    let mut columns: Vec<ArrayRef> = Vec::with_capacity(batch.num_columns());
    for (field, column) in schema.fields().iter().zip(batch.columns()) {
        if !csv_text(field.data_type()) {
            fields.push(field.as_ref().clone());
            columns.push(column.clone());
            continue;
        }
        let mut text = StringBuilder::new();
        if matches!(
            field.data_type(),
            DataType::Float16 | DataType::Float32 | DataType::Float64
        ) {
            let v = cast(column, &DataType::Float64)?;
            for v in v.as_primitive::<Float64Type>() {
                text.append_option(v.map(csv_float));
            }
        } else {
            let options = EncoderOptions::default()
                .with_explicit_nulls(true)
                .with_encoder_factory(Arc::new(FloatEncoderFactory));
            let mut encoder = make_encoder(field, column.as_ref(), &options)?;
            let mut buf = Vec::new();
            for i in 0..column.len() {
                if encoder.is_null(i) {
                    text.append_null();
                } else {
                    buf.clear();
                    encoder.encode(i, &mut buf);
                    text.append_value(String::from_utf8_lossy(&buf));
                }
            }
        }
        fields.push(Field::new(field.name(), DataType::Utf8, true));
        columns.push(Arc::new(text.finish()));
    }
    Ok(RecordBatch::try_new(
        Arc::new(Schema::new(fields)),
        columns,
    )?)
}

fn parquet_error(e: parquet::errors::ParquetError) -> QueryError {
    QueryError::Arrow(ArrowError::ExternalError(Box::new(e)))
}

/// Writes the batches (already shaped to `schema`) in `format` to `out`.
fn write_all(
    tmp_dir: &std::path::Path,
    format: ExportFormat,
    schema: &Arc<Schema>,
    batches: impl Iterator<Item = Result<RecordBatch, QueryError>>,
    out: &mut dyn Write,
) -> Result<(), QueryError> {
    match format {
        ExportFormat::Csv => {
            let mut writer = arrow::csv::WriterBuilder::new()
                .with_header(true)
                .build(&mut *out);
            // The header line also when there are no rows.
            writer.write(&csv_batch(&RecordBatch::new_empty(schema.clone()))?)?;
            for batch in batches {
                writer.write(&csv_batch(&batch?)?)?;
            }
        }
        ExportFormat::Json => {
            let mut writer = arrow::json::WriterBuilder::new()
                .with_explicit_nulls(true)
                .with_encoder_factory(Arc::new(FloatEncoderFactory))
                .build::<_, JsonArray>(&mut *out);
            for batch in batches {
                writer.write(&batch?)?;
            }
            writer.finish()?;
        }
        ExportFormat::Parquet => {
            let mut file = tempfile::tempfile_in(tmp_dir)?;
            let props = WriterProperties::builder()
                .set_compression(Compression::ZSTD(ZstdLevel::default()))
                .build();
            let mut writer = ArrowWriter::try_new(file.try_clone()?, schema.clone(), Some(props))
                .map_err(parquet_error)?;
            for batch in batches {
                writer.write(&batch?).map_err(parquet_error)?;
            }
            writer.close().map_err(parquet_error)?;
            file.seek(SeekFrom::Start(0))?;
            std::io::copy(&mut file, out)?;
        }
    }
    out.flush()?;
    Ok(())
}

/// Runs `sql` and writes its rows shaped by the columns `outs` makes from the query schema;
/// with `keep` (receive time column, keep set) only the rows whose receive time is kept.
fn write_query(
    ctx: &Ctx,
    sql: &str,
    outs: impl FnOnce(&Schema) -> Result<Vec<Out>, QueryError>,
    keep: Option<(&str, &[Interval])>,
    format: ExportFormat,
    out: &mut dyn Write,
) -> Result<(), QueryError> {
    let mut stmt = ctx.prepare(sql)?;
    let arrow = stmt.query_arrow([])?;
    let query_schema = arrow.get_schema();
    let outs = outs(&query_schema)?;
    let schema = out_schema(&query_schema, &outs);
    let keep = match keep {
        Some((rt, k)) => Some((index_of(&query_schema, rt)?, k)),
        None => None,
    };
    let batches = arrow.map(|batch| {
        let batch = match keep {
            Some((rt, k)) => keep_rows(&batch, rt, k)?,
            None => batch,
        };
        shape(&batch, &outs, &schema)
    });
    write_all(ctx.tmp_dir, format, &schema, batches, out)
}

/// The TimeSeries export: the wide frame on the default base entry.
fn timeseries(
    ctx: &Ctx,
    req: &QueryRequest,
    window: Interval,
    keep: Option<&[Interval]>,
    format: ExportFormat,
    out: &mut dyn Write,
) -> Result<(), QueryError> {
    let enc = &req.view.encodings;
    if let Some(x) = &enc.x
        && x.field != FieldRef::TIME
    {
        return Err(QueryError::InvalidRequest(format!(
            "the X of a time series is @time, not {}",
            x.field
        )));
    }
    let mut fields: Vec<String> = Vec::new();
    for e in enc.y.iter().chain(&enc.tooltip) {
        if e.field != FieldRef::TIME && !fields.contains(&e.field) {
            fields.push(e.field.clone());
        }
    }
    // The time series inspector offers no base select: the base is always the default one,
    // with the method and tolerance of the view.
    let mut spec = req.view.clone();
    if let (Some(align), Some(base)) = (&spec.align, spec.default_base_entry(ctx.schema)) {
        spec.align = Some(Align {
            base,
            ..align.clone()
        });
    }
    refuse_sparse_list(ctx, &spec, &fields)?;
    let frame = build_frame(ctx, &spec, &fields, window)?;
    let outs = |schema: &Schema| -> Result<Vec<Out>, QueryError> {
        let t = index_of(schema, "t_ns")?;
        let mut outs = vec![
            Out::Column {
                source: t,
                name: "t_ns".to_string(),
            },
            Out::TimeUtc { source: t },
        ];
        // Columns by name: rt_ns (receive time) is never exported.
        for c in &frame.columns {
            push_column(
                &mut outs,
                index_of(schema, &c.name)?,
                &c.field.field,
                c.field.ty,
                c.field.info.enum_labels.as_ref(),
            );
        }
        if let Some(s) = &frame.split {
            push_column(
                &mut outs,
                index_of(schema, "split")?,
                "split",
                s.ty,
                s.info.enum_labels.as_ref(),
            );
        }
        Ok(outs)
    };
    let keep = keep.map(|k| ("rt_ns", k));
    write_query(ctx, &frame.sql, outs, keep, format, out)
}

/// `InvalidRequest` when `fields` or the split have a field of a list of messages whose topic is
/// not the base. Such a field has several values at one time, so only its own topic can give the
/// rows, and that would leave out samples of the base, the Y topic with the most messages.
fn refuse_sparse_list(ctx: &Ctx, spec: &ViewSpec, fields: &[String]) -> Result<(), QueryError> {
    let Some(base) = spec.default_base_entry(ctx.schema) else {
        return Ok(());
    };
    let split = spec.encodings.split.iter().map(|s| &s.field);
    for field in fields.iter().chain(split.filter(|f| *f != FieldRef::TIME)) {
        let rf = resolve(ctx, field)?;
        if rf.child && rf.entry != base {
            return Err(QueryError::InvalidRequest(format!(
                "{field} has several values per message: export it in a time series without \
                 fields of {base}"
            )));
        }
    }
    Ok(())
}

/// The Table export: every row of the Table query, nan and inf kept.
fn table(
    ctx: &Ctx,
    req: &QueryRequest,
    keep: Option<&[Interval]>,
    format: ExportFormat,
    out: &mut dyn Write,
) -> Result<(), QueryError> {
    let plan = table_plan(ctx, req, keep, None, false)?;
    let outs = |schema: &Schema| -> Result<Vec<Out>, QueryError> {
        // The lead columns, then one per plan column.
        let lead = schema.fields().len() - plan.columns.len();
        let mut outs = Vec::new();
        for (i, f) in schema.fields().iter().enumerate().take(lead) {
            outs.push(Out::Column {
                source: i,
                name: f.name().clone(),
            });
        }
        for (i, (name, info)) in plan.columns.iter().enumerate() {
            push_column(
                &mut outs,
                lead + i,
                name,
                info.ty,
                info.enum_labels.as_ref(),
            );
        }
        Ok(outs)
    };
    write_query(ctx, &plan.sql, outs, None, format, out)
}

/// The Events export: the Events layout without the marker lane cap.
fn events(
    ctx: &Ctx,
    req: &QueryRequest,
    keep: Option<&[Interval]>,
    format: ExportFormat,
    out: &mut dyn Write,
) -> Result<(), QueryError> {
    write_batch(
        ctx.tmp_dir,
        &events_rows(ctx, req, keep, None)?,
        format,
        out,
    )
}

/// The points, bins or summary of a view without their limits.
fn two_d(
    ctx: &Ctx,
    req: &QueryRequest,
    keep: Option<&[Interval]>,
    format: ExportFormat,
    out: &mut dyn Write,
) -> Result<(), QueryError> {
    let opts = QueryOptions {
        max_points_2d: u32::MAX,
        max_bins: u32::MAX,
        ..ctx.opts.clone()
    };
    let full = ctx.with_opts(&opts);
    write_batch(ctx.tmp_dir, &run::two_d(&full, req, keep)?, format, out)
}

/// Rows of a computed result written at once: the CSV text of a slice is a copy of it.
const SLICE_ROWS: usize = 8192;

/// Writes every column of `batch` under its own name, `SLICE_ROWS` rows at a time.
fn write_batch(
    tmp_dir: &std::path::Path,
    batch: &RecordBatch,
    format: ExportFormat,
    out: &mut dyn Write,
) -> Result<(), QueryError> {
    let outs: Vec<Out> = batch
        .schema()
        .fields()
        .iter()
        .enumerate()
        .map(|(source, f)| Out::Column {
            source,
            name: f.name().clone(),
        })
        .collect();
    let schema = out_schema(&batch.schema(), &outs);
    let slices = (0..batch.num_rows())
        .step_by(SLICE_ROWS)
        .map(|offset| batch.slice(offset, SLICE_ROWS.min(batch.num_rows() - offset)));
    let shaped = slices.map(|slice| shape(&slice, &outs, &schema));
    write_all(tmp_dir, format, &schema, shaped, out)
}

pub(crate) fn export(
    ctx: &Ctx,
    req: &QueryRequest,
    format: ExportFormat,
    out: &mut dyn Write,
) -> Result<(), QueryError> {
    let kind = req.view.kind;
    if kind == ViewKind::Scene3d {
        return Err(QueryError::Unsupported(format!(
            "{} has no query, see /voxels and /scene",
            kind_name(kind)
        )));
    }
    let kept = checked_keep(ctx, req)?;
    // A file has no place to say that a condition was left out, and its rows would look
    // complete. A Highlight condition does not change them.
    if let Some(f) = (kept.failed.into_iter()).find(|f| f.mode != CondMode::Highlight) {
        return Err(f.error);
    }
    let keep = kept.keep.map(crate::intervals::normalize);
    let keep = keep.as_deref();
    let window = effective_window(req)?;
    match kind {
        ViewKind::TimeSeries => timeseries(ctx, req, window, keep, format, out),
        ViewKind::Table => table(ctx, req, keep, format, out),
        ViewKind::Events => events(ctx, req, keep, format, out),
        _ => two_d(ctx, req, keep, format, out),
    }
}

/// Most bytes of an export file name, extension included.
const MAX_FILE_NAME_BYTES: usize = 200;

/// `text` with every character outside `[A-Za-z0-9._-]` replaced by `_`.
fn sanitize(text: &str) -> String {
    text.chars()
        .map(|c| {
            if c.is_ascii_alphanumeric() || matches!(c, '.' | '_' | '-') {
                c
            } else {
                '_'
            }
        })
        .collect()
}

/// The download file name of an export: `<session name>_<title or kind>.<csv|json|parquet>`,
/// with `:` of the session name (its time of day) replaced by `-` and every other character
/// outside `[A-Za-z0-9._-]` by `_`, cut to at most 200 bytes with the extension kept.
pub fn export_file_name(session_name: &str, spec: &ViewSpec, format: ExportFormat) -> String {
    let title = if spec.title.trim().is_empty() {
        kind_name(spec.kind)
    } else {
        spec.title.clone()
    };
    let extension = match format {
        ExportFormat::Csv => "csv",
        ExportFormat::Json => "json",
        ExportFormat::Parquet => "parquet",
    };
    let mut stem = format!(
        "{}_{}",
        sanitize(&session_name.replace(':', "-")),
        sanitize(&title)
    );
    // Long names are cut (file systems take 255 bytes); the extension stays.
    let max = MAX_FILE_NAME_BYTES - extension.len() - 1;
    if stem.len() > max {
        let mut end = max;
        while !stem.is_char_boundary(end) {
            end -= 1;
        }
        stem.truncate(end);
    }
    format!("{stem}.{extension}")
}

#[cfg(test)]
mod tests {
    use super::*;
    use arrow::array::{Float64Array, Int64Array};

    /// A batch of `n` rows: an integer, a float (CSV text) and a nullable float.
    fn batch(n: usize) -> RecordBatch {
        let ints: Int64Array = (0..n as i64).collect();
        let floats: Float64Array = (0..n).map(|i| i as f64 / 3.0).collect();
        let holes: Float64Array = (0..n).map(|i| (i % 7 != 0).then_some(i as f64)).collect();
        RecordBatch::try_from_iter([
            ("i", Arc::new(ints) as ArrayRef),
            ("f", Arc::new(floats) as ArrayRef),
            ("h", Arc::new(holes) as ArrayRef),
        ])
        .expect("batch")
    }

    fn written(b: &RecordBatch, format: ExportFormat) -> Vec<u8> {
        let tmp = tempfile::tempdir().expect("tmp");
        let mut out = Vec::new();
        write_batch(tmp.path(), b, format, &mut out).expect("write");
        out
    }

    #[test]
    fn a_large_result_is_written_in_slices_as_one() {
        let b = batch(2 * SLICE_ROWS + 5);
        // CSV: the header once, then every row in order.
        let csv = String::from_utf8(written(&b, ExportFormat::Csv)).expect("utf8");
        let lines: Vec<&str> = csv.lines().collect();
        assert_eq!(lines.len(), 1 + b.num_rows());
        assert_eq!(lines[0], "i,f,h");
        assert_eq!(lines[1], "0,0,");
        assert!(lines[SLICE_ROWS + 1].starts_with(&format!("{SLICE_ROWS},")));
        assert!(
            lines
                .last()
                .expect("rows")
                .starts_with(&format!("{},", b.num_rows() - 1))
        );
        // JSON: one array of every row.
        let json: serde_json::Value =
            serde_json::from_slice(&written(&b, ExportFormat::Json)).expect("json");
        assert_eq!(json.as_array().map(Vec::len), Some(b.num_rows()));
        // An empty result still has its header.
        let csv = String::from_utf8(written(&batch(0), ExportFormat::Csv)).expect("utf8");
        assert_eq!(csv.trim_end(), "i,f,h");
    }
}
