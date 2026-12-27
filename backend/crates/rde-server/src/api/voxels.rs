//! The voxel API of one entry: what it holds, the map at a time, the changes of a range and single
//! voxels. Coordinates are meters in the r3v Y-up world. The two binary bodies (FULL groups and
//! delta records) are zstd compressed when the client accepts it.

use std::hash::{DefaultHasher, Hash, Hasher};
use std::sync::Arc;

use axum::Json;
use axum::extract::rejection::{PathRejection, QueryRejection};
use axum::extract::{self, Query, State};
use axum::http::{HeaderMap, HeaderName, HeaderValue, StatusCode, Uri, header};
use axum::response::{IntoResponse, Response};
use rde_ingest::{INGEST_VERSION, SessionCache, SessionKey};
use rde_model::{VoxelExtent, VoxelInfo, VoxelProbe, VoxelSegment, VoxelValidity};
use rde_voxels::{CropBox, CropMode, StateAt, StateError, StateQuery, VoxelError, VoxelReader};
use serde::Deserialize;
use tokio::sync::Semaphore;

use super::blocking;
use super::query::params;
use super::sessions::schema_of;
use crate::error::ApiError;
use crate::principal::Principal;
use crate::state::AppState;

const OCTET_STREAM: &str = "application/octet-stream";
/// The browser keeps an answer and asks with its `ETag` before each use: a new ingest changes
/// what the same request answers.
const CACHE_CONTROL: &str = "private, no-cache";
/// zstd level of the bodies: they are compressed per request.
const BODY_LEVEL: i32 = 1;

type EntryPath = Result<extract::Path<(String, String)>, PathRejection>;

/// Runs `work` off the async workers once a permit is free. The permit goes with the work, so it
/// is held until the work ends, also when the client is gone by then.
async fn with_permit<T: Send + 'static>(
    permits: Arc<Semaphore>,
    work: impl FnOnce() -> Result<T, ApiError> + Send + 'static,
) -> Result<T, ApiError> {
    // The semaphore is never closed, so this does not fail.
    let permit = permits
        .acquire_owned()
        .await
        .map_err(|e| ApiError::internal(format!("no voxel permit: {e}")))?;
    blocking(move || {
        let result = work();
        drop(permit);
        result
    })
    .await
}

/// `work` on the voxel cache of `entry`. Blocking. A session cache that is gone (removed, or
/// being replaced by a commit) since the request was checked is `409 not_ingested`.
fn open_and_read<T>(
    cache: &SessionCache,
    key: &str,
    entry: &str,
    work: impl FnOnce(&VoxelReader) -> Result<T, ApiError>,
) -> Result<T, ApiError> {
    let result = match VoxelReader::open(&cache.dir, entry) {
        Ok(reader) => work(&reader),
        Err(e) => {
            // The ingest keeps the payloads of a cache it could not build.
            let dir = rde_voxels::voxel_dir(&cache.dir, entry);
            Err(if dir.is_dir() && !dir.join("validity.json").exists() {
                ApiError::unsupported(format!("the voxel cache of {entry:?} was not built"))
            } else {
                ApiError::internal(e.to_string())
            })
        }
    };
    result.map_err(|e| {
        if cache.meta_path().is_file() {
            e
        } else {
            ApiError::not_ingested(key)
        }
    })
}

/// The voxel entry of a request, checked.
struct VoxelEntry {
    state: AppState,
    key: SessionKey,
    entry: String,
    /// `meta.json` as it was when the request was checked: the identity of the ingest.
    meta: Vec<u8>,
}

impl VoxelEntry {
    /// `404 session_not_found`, `409 not_ingested` or `stale`, `400 unknown_entry`, and
    /// `400 unsupported` for an entry without a voxel stream.
    async fn check(state: AppState, path: EntryPath) -> Result<Self, ApiError> {
        let extract::Path((key, entry)) = path.map_err(|e| ApiError::bad_request(e.body_text()))?;
        let key = SessionKey(key);
        let schema = schema_of(state.clone(), key.clone()).await?;
        if !schema.topics.iter().any(|t| t.entry == entry) {
            return Err(ApiError::unknown_entry(&entry));
        }
        let cache = state.cache.session(&key);
        let (name, k) = (entry.clone(), key.clone());
        let meta = blocking(move || {
            let gone = || ApiError::not_ingested(&k.0);
            if !cache.voxel_updates_path(&name).is_file() {
                return Err(if cache.meta_path().is_file() {
                    ApiError::unsupported(format!("{name:?} has no voxel stream"))
                } else {
                    gone()
                });
            }
            std::fs::read(cache.meta_path()).map_err(|_| gone())
        })
        .await?;
        Ok(Self {
            state,
            key,
            entry,
            meta,
        })
    }

    /// Runs `work` on the voxel cache of the entry, at most `query.pool_size` at a time over all
    /// requests.
    async fn read<T: Send + 'static>(
        &self,
        work: impl FnOnce(&VoxelReader) -> Result<T, ApiError> + Send + 'static,
    ) -> Result<T, ApiError> {
        let cache = self.state.cache.session(&self.key);
        let (key, entry) = (self.key.0.clone(), self.entry.clone());
        with_permit(Arc::clone(&self.state.voxel_permits), move || {
            open_and_read(&cache, &key, &entry, work)
        })
        .await
    }

    /// `ETag` of the answer to `uri`: the ingest (its version and `meta.json`), the request, the
    /// coding and the server limit the answer depends on (0 for none).
    fn etag(&self, uri: &Uri, zstd: bool, limit: u64) -> String {
        let mut hasher = DefaultHasher::new();
        (&self.meta, uri.path(), uri.query(), zstd, limit).hash(&mut hasher);
        format!("\"{INGEST_VERSION}-{:016x}\"", hasher.finish())
    }
}

/// `response` with the caching headers.
fn cached(mut response: Response, tag: &str) -> Result<Response, ApiError> {
    let headers = response.headers_mut();
    headers.insert(header::ETAG, header_value(tag)?);
    headers.insert(
        header::CACHE_CONTROL,
        HeaderValue::from_static(CACHE_CONTROL),
    );
    Ok(response)
}

fn header_value(value: &str) -> Result<HeaderValue, ApiError> {
    HeaderValue::from_str(value).map_err(|e| ApiError::internal(format!("header {value:?}: {e}")))
}

/// The `304` for a client that holds the answer of `tag` already; `varies` as the `200` does.
fn not_modified(
    request: &HeaderMap,
    tag: &str,
    varies: bool,
) -> Option<Result<Response, ApiError>> {
    let held = request.get(header::IF_NONE_MATCH)?.to_str().ok()?;
    if !held.split(',').any(|t| t.trim() == tag) {
        return None;
    }
    let mut response = StatusCode::NOT_MODIFIED.into_response();
    if varies {
        vary(&mut response);
    }
    Some(cached(response, tag))
}

fn vary(response: &mut Response) {
    response
        .headers_mut()
        .insert(header::VARY, HeaderValue::from_static("Accept-Encoding"));
}

/// Whether `Accept-Encoding` lists `zstd` (and not with `q=0`).
fn accepts_zstd(headers: &HeaderMap) -> bool {
    headers
        .get_all(header::ACCEPT_ENCODING)
        .iter()
        .filter_map(|v| v.to_str().ok())
        .flat_map(|v| v.split(','))
        .any(|item| {
            let mut parts = item.split(';').map(str::trim);
            let coding = parts.next().unwrap_or_default();
            let refused = parts
                .filter_map(|p| p.strip_prefix("q="))
                .any(|q| q.parse::<f64>().is_ok_and(|q| q <= 0.0));
            coding.eq_ignore_ascii_case("zstd") && !refused
        })
}

fn compress(bytes: Vec<u8>, zstd: bool) -> Result<Vec<u8>, ApiError> {
    if !zstd {
        return Ok(bytes);
    }
    zstd::bulk::compress(&bytes, BODY_LEVEL)
        .map_err(|e| ApiError::internal(format!("cannot compress a voxel body: {e}")))
}

/// A binary answer of `body`, compressed already when `zstd`.
fn binary(body: Vec<u8>, zstd: bool, tag: &str) -> Result<Response, ApiError> {
    let mut response = body.into_response();
    let headers = response.headers_mut();
    headers.insert(header::CONTENT_TYPE, HeaderValue::from_static(OCTET_STREAM));
    if zstd {
        headers.insert(header::CONTENT_ENCODING, HeaderValue::from_static("zstd"));
    }
    vary(&mut response);
    cached(response, tag)
}

fn invalid_parameter(what: &str) -> ApiError {
    ApiError::invalid_request(what.to_owned())
}

/// A wrong level or a map too large for one answer is the request's fault.
fn voxel_error(e: VoxelError) -> ApiError {
    match e {
        VoxelError::BadLevel(_) | VoxelError::TooBig(_) => ApiError::invalid_request(e.to_string()),
        _ => ApiError::internal(e.to_string()),
    }
}

/// `409 voxels_invalid` also for a time without any voxel data: before the first message the map
/// has had no FULL, after the last one nothing is known of it (`no_data`).
fn state_error(reader: &VoxelReader, t_ns: i64, e: StateError) -> ApiError {
    match e {
        StateError::Invalid(v) => {
            ApiError::voxels_invalid(v.t0_ns, v.t1_ns, v.reason.map_or("no_data", |r| r.as_str()))
        }
        StateError::NoData => {
            let validity = reader.validity();
            // The reader says `NoData` for this too, but the history is fine here: the cache
            // is not.
            if validity
                .iter()
                .any(|v| v.valid && v.t0_ns <= t_ns && t_ns < v.t1_ns)
            {
                return ApiError::internal(format!("no keyframe for the valid time {t_ns}"));
            }
            match validity.last() {
                Some(last) if t_ns >= last.t1_ns => {
                    ApiError::voxels_invalid(last.t1_ns, t_ns.saturating_add(1), "no_data")
                }
                Some(first_break) => {
                    let first_full = reader
                        .segments()
                        .first()
                        .map_or(first_break.t1_ns, |s| s.t0_ns);
                    ApiError::voxels_invalid(t_ns, first_full, "no_initial_full")
                }
                None => ApiError::voxels_invalid(t_ns, t_ns.saturating_add(1), "no_data"),
            }
        }
        StateError::Voxel(e) => voxel_error(e),
    }
}

/// `GET /api/v1/sessions/{key}/voxels/{entry}/info` -> `VoxelInfo`.
pub async fn info(
    _principal: Principal,
    State(state): State<AppState>,
    path: EntryPath,
    uri: Uri,
    headers: HeaderMap,
) -> Result<Response, ApiError> {
    let voxels = VoxelEntry::check(state, path).await?;
    let tag = voxels.etag(&uri, false, 0);
    if let Some(response) = not_modified(&headers, &tag, false) {
        return response;
    }
    let info = voxels
        .read(|reader| {
            let info = reader.info();
            Ok(VoxelInfo {
                levels: info.levels,
                voxels_per_level: info.voxels_per_level,
                extent: VoxelExtent {
                    min: info.extent.min,
                    max: info.extent.max,
                },
                segments: info
                    .segments
                    .iter()
                    .map(|s| VoxelSegment {
                        t0_ns: s.t0_ns,
                        t1_ns: s.t1_ns,
                        session: s.session,
                        resolution: s.resolution,
                    })
                    .collect(),
                validity: reader
                    .validity()
                    .iter()
                    .map(|v| VoxelValidity {
                        t0_ns: v.t0_ns,
                        t1_ns: v.t1_ns,
                        valid: v.valid,
                        reason: v.reason.map(|r| r.as_str().to_owned()),
                    })
                    .collect(),
            })
        })
        .await?;
    cached(Json(info).into_response(), &tag)
}

#[derive(Deserialize)]
pub struct StateParams {
    /// Nanoseconds, or `final`.
    t: String,
    lod: u8,
    /// `x0,y0,z0,x1,y1,z1`.
    crop: Option<String>,
    crop_mode: Option<String>,
    seen_from: Option<u16>,
    seen_to: Option<u16>,
}

/// The crop box of `crop` and `crop_mode`.
fn crop_of(
    crop: Option<&str>,
    mode: Option<&str>,
) -> Result<Option<(CropBox, CropMode)>, ApiError> {
    if crop.is_none() && mode.is_some() {
        return Err(invalid_parameter("crop_mode without crop"));
    }
    let mode = match mode {
        None | Some("inside") => CropMode::Inside,
        Some("outside") => CropMode::Outside,
        Some(_) => return Err(invalid_parameter("crop_mode is inside or outside")),
    };
    let Some(crop) = crop else {
        return Ok(None);
    };
    let values: Vec<f64> = crop
        .split(',')
        .map(|v| v.parse().ok().filter(|v: &f64| v.is_finite()))
        .collect::<Option<_>>()
        .ok_or_else(|| invalid_parameter("crop takes finite numbers"))?;
    let &[x0, y0, z0, x1, y1, z1] = values.as_slice() else {
        return Err(invalid_parameter("crop is x0,y0,z0,x1,y1,z1"));
    };
    if x0 > x1 || y0 > y1 || z0 > z1 {
        return Err(invalid_parameter("crop has a minimum above its maximum"));
    }
    let area = CropBox {
        min: [x0, y0, z0],
        max: [x1, y1, z1],
    };
    Ok(Some((area, mode)))
}

/// `GET .../state?t&lod[&crop][&crop_mode][&seen_from&seen_to]`: the map as FULL groups.
pub async fn state(
    _principal: Principal,
    State(state): State<AppState>,
    path: EntryPath,
    query: Result<Query<StateParams>, QueryRejection>,
    uri: Uri,
    headers: HeaderMap,
) -> Result<Response, ApiError> {
    let p = params(query)?;
    let t_ns = match p.t.as_str() {
        "final" => None,
        t => Some(
            t.parse::<i64>()
                .map_err(|_| invalid_parameter("t is a time in ns or final"))?,
        ),
    };
    let crop = crop_of(p.crop.as_deref(), p.crop_mode.as_deref())?;
    let seen = match (p.seen_from, p.seen_to) {
        (None, None) => None,
        (Some(from), Some(to)) if from < to => Some((from, to)),
        _ => {
            return Err(invalid_parameter(
                "seen_from and seen_to go together, from < to",
            ));
        }
    };
    if t_ns.is_none() && seen.is_some() {
        return Err(invalid_parameter("t=final takes no first seen range"));
    }
    let lod = p.lod;

    let voxels = VoxelEntry::check(state, path).await?;
    let zstd = accepts_zstd(&headers);
    let tag = voxels.etag(&uri, zstd, 0);
    if let Some(response) = not_modified(&headers, &tag, true) {
        return response;
    }
    let (map, body) = voxels
        .read(move |reader| {
            let answer = match t_ns {
                Some(t_ns) => reader.state_at(&StateQuery {
                    t_ns,
                    lod,
                    crop,
                    seen,
                }),
                None => reader.final_state(lod, crop),
            };
            let mut map: StateAt = answer.map_err(|e| match (t_ns, e) {
                (Some(t_ns), e) => state_error(reader, t_ns, e),
                // No segment at all: the last stretch says why there is no final map.
                (None, StateError::NoData) => match reader.validity().last() {
                    Some(v) => state_error(reader, v.t0_ns, StateError::Invalid(v.clone())),
                    None => state_error(reader, 0, StateError::NoData),
                },
                (None, e) => state_error(reader, i64::MAX, e),
            })?;
            let body = compress(std::mem::take(&mut map.full_bytes), zstd)?;
            Ok((map, body))
        })
        .await?;
    let mut response = binary(body, zstd, &tag)?;
    for (name, value) in [
        ("x-rde-t-ns", map.t_ns.to_string()),
        ("x-rde-session", map.session.to_string()),
        ("x-rde-sequence", map.sequence.to_string()),
        ("x-rde-resolution", map.resolution.to_string()),
        ("x-rde-lod", map.lod.to_string()),
        ("x-rde-voxels", map.voxels.to_string()),
    ] {
        response
            .headers_mut()
            .insert(HeaderName::from_static(name), header_value(&value)?);
    }
    Ok(response)
}

#[derive(Deserialize)]
pub struct DeltasParams {
    t0: i64,
    t1: i64,
    lod: u8,
}

/// `GET .../deltas?t0&t1&lod`: the records with `t0 < t_ns <= t1`, at most
/// `voxels.max_delta_bytes` of them (`x-rde-truncated: true` when there are more).
pub async fn deltas(
    _principal: Principal,
    State(state): State<AppState>,
    path: EntryPath,
    query: Result<Query<DeltasParams>, QueryRejection>,
    uri: Uri,
    headers: HeaderMap,
) -> Result<Response, ApiError> {
    let p = params(query)?;
    if p.t1 <= p.t0 {
        return Err(invalid_parameter("t1 must be after t0"));
    }
    let voxels = VoxelEntry::check(state, path).await?;
    let zstd = accepts_zstd(&headers);
    let tag = voxels.etag(&uri, zstd, voxels.state.config.voxels_max_delta_bytes);
    if let Some(response) = not_modified(&headers, &tag, true) {
        return response;
    }
    let max_bytes =
        usize::try_from(voxels.state.config.voxels_max_delta_bytes).unwrap_or(usize::MAX);
    let (truncated, body) = voxels
        .read(move |reader| {
            let chunk = reader
                .deltas(p.t0, p.t1, p.lod, max_bytes)
                .map_err(voxel_error)?;
            Ok((chunk.truncated, compress(chunk.bytes, zstd)?))
        })
        .await?;
    let mut response = binary(body, zstd, &tag)?;
    if truncated {
        response.headers_mut().insert(
            HeaderName::from_static("x-rde-truncated"),
            HeaderValue::from_static("true"),
        );
    }
    Ok(response)
}

#[derive(Deserialize)]
pub struct ProbeParams {
    t: i64,
    x: f64,
    y: f64,
    z: f64,
    /// Level of detail, 0 (the recorded resolution) when left out.
    #[serde(default)]
    lod: u8,
}

/// `GET .../probe?t&x&y&z[&lod]` -> `VoxelProbe`: the voxel at a point.
pub async fn probe(
    _principal: Principal,
    State(state): State<AppState>,
    path: EntryPath,
    query: Result<Query<ProbeParams>, QueryRejection>,
    uri: Uri,
    headers: HeaderMap,
) -> Result<Response, ApiError> {
    let p = params(query)?;
    let at = [p.x, p.y, p.z];
    if !at.iter().all(|v| v.is_finite()) {
        return Err(invalid_parameter("x, y and z are finite numbers"));
    }
    let voxels = VoxelEntry::check(state, path).await?;
    let tag = voxels.etag(&uri, false, 0);
    if let Some(response) = not_modified(&headers, &tag, false) {
        return response;
    }
    let probe = voxels
        .read(move |reader| {
            let probe = reader
                .probe(p.t, at, p.lod)
                .map_err(|e| state_error(reader, p.t, e))?;
            Ok(VoxelProbe {
                present: probe.present,
                first_seen_ns: probe.first_seen_ns,
                resolution: probe.resolution,
            })
        })
        .await?;
    cached(Json(probe).into_response(), &tag)
}

#[cfg(test)]
mod tests {
    use std::sync::Arc;
    use std::sync::mpsc;
    use std::time::Duration;

    use tokio::sync::Semaphore;

    use super::*;

    #[test]
    fn a_cache_removed_after_the_check_is_not_ingested() {
        let dir = tempfile::tempdir().unwrap();
        let cache = SessionCache {
            dir: dir.path().join("gone"),
        };
        let e = open_and_read(&cache, "k", "v", |_| Ok(())).unwrap_err();
        assert_eq!(e.code, "not_ingested");

        // There, but its voxel cache was never built.
        let cache = SessionCache {
            dir: dir.path().to_path_buf(),
        };
        std::fs::write(cache.meta_path(), b"{}").unwrap();
        std::fs::create_dir_all(rde_voxels::voxel_dir(&cache.dir, "v")).unwrap();
        let e = open_and_read(&cache, "k", "v", |_| Ok(())).unwrap_err();
        assert_eq!(e.code, "unsupported");
    }

    #[tokio::test]
    async fn the_permit_is_held_until_the_work_ends() {
        let permits = Arc::new(Semaphore::new(1));
        let (release, wait) = mpsc::channel::<()>();
        let (started, start) = tokio::sync::oneshot::channel();
        let request = tokio::spawn(with_permit(Arc::clone(&permits), move || {
            started.send(()).unwrap();
            wait.recv().unwrap();
            Ok(())
        }));
        start.await.unwrap();
        // The client goes away; the blocking work goes on.
        request.abort();
        assert!(request.await.unwrap_err().is_cancelled());
        assert_eq!(permits.available_permits(), 0);
        release.send(()).unwrap();
        let again = tokio::time::timeout(Duration::from_secs(5), permits.acquire()).await;
        assert!(again.is_ok(), "the permit never came back");
    }
}
