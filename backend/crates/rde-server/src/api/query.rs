//! The query API of an ingested session: query, conditions, records, record, availability,
//! timeline events and export. Arrow answers are one IPC stream with the batch's schema metadata.

use std::io::{BufWriter, Seek, Write};

use arrow::ipc::writer::StreamWriter;
use arrow::record_batch::RecordBatch;
use axum::Json;
use axum::body::{Body, Bytes};
use axum::extract::rejection::{PathRejection, QueryRejection};
use axum::extract::{self, Query, State};
use axum::http::{HeaderValue, header};
use axum::response::{IntoResponse, Response};
use rde_model::{
    ConditionResult, ConditionsRequest, ExportFormat, ExportRequest, Interval, QueryRequest,
    RecordTree,
};
use rde_query::{QueryError, export_file_name};
use serde::Deserialize;
use serde::de::DeserializeOwned;

use super::sessions::{key_of, lookup_candidate};
use crate::error::ApiError;
use crate::principal::Principal;
use crate::state::AppState;

/// Content type of the Arrow IPC stream answers.
pub const ARROW_STREAM: &str = "application/vnd.apache.arrow.stream";

/// A JSON request body; anything that does not parse is `400 invalid_request`.
pub(super) fn parse_body<T: DeserializeOwned>(body: &Bytes) -> Result<T, ApiError> {
    serde_json::from_slice(body)
        .map_err(|e| ApiError::invalid_request(format!("request body: {e}")))
}

/// The query parameters; missing or malformed ones are `400 invalid_request`.
pub(super) fn params<T>(query: Result<Query<T>, QueryRejection>) -> Result<T, ApiError> {
    query
        .map(|Query(p)| p)
        .map_err(|e| ApiError::invalid_request(e.body_text()))
}

/// `[t0, t1)` from the query parameters; an empty or reversed window is `400 invalid_request`.
fn window(t0: i64, t1: i64) -> Result<Interval, ApiError> {
    Ok(Interval::new(t0, t1)?)
}

/// `batch` as one Arrow IPC stream (schema with its metadata, then the batch).
fn ipc_bytes(batch: &RecordBatch) -> Result<Vec<u8>, QueryError> {
    let mut writer = StreamWriter::try_new(Vec::new(), &batch.schema())?;
    writer.write(batch)?;
    writer.finish()?;
    Ok(writer.into_inner()?)
}

/// An Arrow answer: the bytes of `ipc_bytes`.
fn arrow_response(bytes: Vec<u8>) -> Response {
    (
        [(header::CONTENT_TYPE, HeaderValue::from_static(ARROW_STREAM))],
        bytes,
    )
        .into_response()
}

/// Runs `f` on a connection of the session's pool and answers its batch as Arrow.
pub(super) async fn arrow_query(
    state: &AppState,
    path: Result<extract::Path<String>, PathRejection>,
    f: impl FnOnce(&rde_query::SessionQuery) -> Result<RecordBatch, QueryError> + Send + 'static,
) -> Result<Response, ApiError> {
    let key = key_of(path)?;
    let pool = state.queries.get(&key).await?;
    let bytes = pool.with(move |q| ipc_bytes(&f(q)?)).await?;
    Ok(arrow_response(bytes))
}

/// `POST /api/v1/sessions/{key}/query`: `QueryRequest` -> the view's data as Arrow.
pub async fn query(
    _principal: Principal,
    State(state): State<AppState>,
    path: Result<extract::Path<String>, PathRejection>,
    body: Bytes,
) -> Result<Response, ApiError> {
    let req: QueryRequest = parse_body(&body)?;
    arrow_query(&state, path, move |q| q.run(&req)).await
}

/// `POST /api/v1/sessions/{key}/conditions`: `ConditionsRequest` -> `[ConditionResult]` with
/// `@keep` and `@highlight`.
pub async fn conditions(
    _principal: Principal,
    State(state): State<AppState>,
    path: Result<extract::Path<String>, PathRejection>,
    body: Bytes,
) -> Result<Json<Vec<ConditionResult>>, ApiError> {
    let req: ConditionsRequest = parse_body(&body)?;
    req.window.check()?;
    let key = key_of(path)?;
    let pool = state.queries.get(&key).await?;
    let results = pool
        .with(move |q| q.conditions(&req.conditions, req.window))
        .await?;
    Ok(Json(results))
}

#[derive(Deserialize)]
pub struct RecordsParams {
    entry: String,
    t0: i64,
    t1: i64,
    limit: u32,
    #[serde(default)]
    offset: u32,
}

/// `GET /api/v1/sessions/{key}/records?entry&t0&t1&limit&offset`: rows of one entry, paged.
pub async fn records(
    _principal: Principal,
    State(state): State<AppState>,
    path: Result<extract::Path<String>, PathRejection>,
    query: Result<Query<RecordsParams>, QueryRejection>,
) -> Result<Response, ApiError> {
    let p = params(query)?;
    let window = window(p.t0, p.t1)?;
    arrow_query(&state, path, move |q| {
        q.records(&p.entry, window, p.limit, p.offset)
    })
    .await
}

#[derive(Deserialize)]
pub struct RecordParams {
    entry: String,
    row: u64,
}

/// `GET /api/v1/sessions/{key}/record?entry&row`: one record as a `RecordTree`.
pub async fn record(
    _principal: Principal,
    State(state): State<AppState>,
    path: Result<extract::Path<String>, PathRejection>,
    query: Result<Query<RecordParams>, QueryRejection>,
) -> Result<Json<RecordTree>, ApiError> {
    let p = params(query)?;
    let key = key_of(path)?;
    let pool = state.queries.get(&key).await?;
    let tree = pool.with(move |q| q.record_tree(&p.entry, p.row)).await?;
    Ok(Json(tree))
}

#[derive(Deserialize)]
pub struct AvailabilityParams {
    /// Entry names, comma separated.
    entries: String,
    t0: i64,
    t1: i64,
    bins: u32,
}

/// `GET /api/v1/sessions/{key}/availability?entries&t0&t1&bins`: per entry and bin the sample
/// count and the covered share, as Arrow.
pub async fn availability(
    _principal: Principal,
    State(state): State<AppState>,
    path: Result<extract::Path<String>, PathRejection>,
    query: Result<Query<AvailabilityParams>, QueryRejection>,
) -> Result<Response, ApiError> {
    let p = params(query)?;
    let window = window(p.t0, p.t1)?;
    let entries: Vec<String> = p
        .entries
        .split(',')
        .filter(|e| !e.is_empty())
        .map(str::to_owned)
        .collect();
    arrow_query(&state, path, move |q| {
        q.availability(&entries, window, p.bins)
    })
    .await
}

#[derive(Deserialize)]
pub struct WindowParams {
    t0: i64,
    t1: i64,
}

/// `GET /api/v1/sessions/{key}/timeline-events?t0&t1`: the events of the window, as Arrow in the
/// Events layout.
pub async fn timeline_events(
    _principal: Principal,
    State(state): State<AppState>,
    path: Result<extract::Path<String>, PathRejection>,
    query: Result<Query<WindowParams>, QueryRejection>,
) -> Result<Response, ApiError> {
    let p = params(query)?;
    let window = window(p.t0, p.t1)?;
    arrow_query(&state, path, move |q| q.timeline_events(window)).await
}

/// Content type of an export file.
fn export_content_type(format: ExportFormat) -> &'static str {
    match format {
        ExportFormat::Csv => "text/csv; charset=utf-8",
        ExportFormat::Json => "application/json",
        ExportFormat::Parquet => "application/vnd.apache.parquet",
    }
}

/// `POST /api/v1/sessions/{key}/export`: `ExportRequest` -> the file, as an attachment named by
/// `export_file_name`. The file is written to an unnamed temp file in `<cache_dir>/tmp/` first,
/// so an error at any point is a JSON error, never a cut file after a `200`.
pub async fn export(
    _principal: Principal,
    State(state): State<AppState>,
    path: Result<extract::Path<String>, PathRejection>,
    body: Bytes,
) -> Result<Response, ApiError> {
    let ExportRequest {
        mut request,
        format,
    } = parse_body(&body)?;
    // An export is at full resolution and ignores the width; any value passes validation.
    request.pixel_width = 1;
    // A bad request (a view of another spec_version) is answered before anything is opened.
    request.validate()?;
    let key = key_of(path)?;
    // One lookup of the session: its name for the file and its path for the cache status.
    let candidate = lookup_candidate(&state, &key).await?;
    let source_path = rde_ingest::source_path_text(&candidate.info.path);
    let pool = state.queries.get_for(&key, source_path).await?;
    let file_name = export_file_name(&candidate.info.name, &request.view, format);
    let tmp_dir = state.config.cache_dir.join("tmp");
    let file = pool
        .with(move |q| {
            std::fs::create_dir_all(&tmp_dir)?;
            let mut out = BufWriter::new(tempfile::tempfile_in(&tmp_dir)?);
            q.export(&request, format, &mut out)?;
            out.flush()?;
            let mut file = out
                .into_inner()
                .map_err(|e| QueryError::Io(e.into_error()))?;
            file.rewind()?;
            Ok(file)
        })
        .await?;
    let length = file.metadata().map(|m| m.len()).ok();
    let stream = tokio_util::io::ReaderStream::new(tokio::fs::File::from_std(file));
    let mut response = Body::from_stream(stream).into_response();
    let headers = response.headers_mut();
    headers.insert(
        header::CONTENT_TYPE,
        HeaderValue::from_static(export_content_type(format)),
    );
    // export_file_name keeps only [A-Za-z0-9._-], so the name needs no quoting or encoding.
    let disposition = HeaderValue::from_str(&format!("attachment; filename=\"{file_name}\""))
        .map_err(|e| ApiError::internal(format!("export file name {file_name:?}: {e}")))?;
    headers.insert(header::CONTENT_DISPOSITION, disposition);
    if let Some(length) = length {
        headers.insert(header::CONTENT_LENGTH, HeaderValue::from(length));
    }
    Ok(response)
}
