//! The error type of the API: a status, a stable machine readable code and a message.

use axum::Json;
use axum::extract::Request;
use axum::http::StatusCode;
use axum::middleware::Next;
use axum::response::{IntoResponse, Response};
use serde::Serialize;

/// The message of every 5xx answer. The real message can name files of the server (absolute
/// paths of the cache dir); it goes to the server log only (`log_server_errors`).
pub const INTERNAL_MESSAGE: &str = "internal error, the server log has the details";

/// An API error, sent as `{"error":{"code":..,"message":..}}` with its status, plus `details`
/// for a code that defines machine readable facts.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ApiError {
    pub status: StatusCode,
    pub code: &'static str,
    pub message: String,
    pub details: Option<serde_json::Value>,
}

impl ApiError {
    fn new(status: StatusCode, code: &'static str, message: impl Into<String>) -> Self {
        Self {
            status,
            code,
            message: message.into(),
            details: None,
        }
    }

    /// 404 `not_found`: a path that does not exist.
    pub fn not_found(message: impl Into<String>) -> Self {
        Self::new(StatusCode::NOT_FOUND, "not_found", message)
    }

    /// 404 `session_not_found`: no session has this key, also after the index was rebuilt.
    pub fn session_not_found(key: &str) -> Self {
        Self::new(
            StatusCode::NOT_FOUND,
            "session_not_found",
            format!("no session with the key {key:?}"),
        )
    }

    /// 409 `not_ingested`: the session has no cache, or its last ingest failed and there is no current
    /// cache to read.
    pub fn not_ingested(key: &str) -> Self {
        Self::new(
            StatusCode::CONFLICT,
            "not_ingested",
            format!("session {key} is not ingested"),
        )
    }

    /// 409 `stale`: the cache was written by another ingest version; ingest the session again.
    pub fn stale(key: &str) -> Self {
        Self::new(
            StatusCode::CONFLICT,
            "stale",
            format!("the cache of session {key} is stale, ingest it again"),
        )
    }

    /// 400 `bad_request`: the request is malformed.
    pub fn bad_request(message: impl Into<String>) -> Self {
        Self::new(StatusCode::BAD_REQUEST, "bad_request", message)
    }

    /// 405 `method_not_allowed`: a known path called with another method.
    pub fn method_not_allowed(message: impl Into<String>) -> Self {
        Self::new(
            StatusCode::METHOD_NOT_ALLOWED,
            "method_not_allowed",
            message,
        )
    }

    /// 403 `forbidden_host`: the `Host` header names a host outside the allowlist.
    pub fn forbidden_host(message: impl Into<String>) -> Self {
        Self::new(StatusCode::FORBIDDEN, "forbidden_host", message)
    }

    /// 500 `internal`: anything else that went wrong on the server. The message may name server
    /// paths: the answer carries `INTERNAL_MESSAGE` instead, the log the message.
    pub fn internal(message: impl Into<String>) -> Self {
        Self::new(StatusCode::INTERNAL_SERVER_ERROR, "internal", message)
    }

    /// 409 `voxels_invalid`: there is no voxel map at the asked time; `details` is the stretch
    /// `[t0_ns, t1_ns)` without one and why.
    pub fn voxels_invalid(t0_ns: i64, t1_ns: i64, reason: &str) -> Self {
        let mut e = Self::new(
            StatusCode::CONFLICT,
            "voxels_invalid",
            format!("no valid voxel map at this time ({reason})"),
        );
        e.details = Some(serde_json::json!({ "t0_ns": t0_ns, "t1_ns": t1_ns, "reason": reason }));
        e
    }

    /// 400 `unknown_entry`: the session has no entry of this name.
    pub fn unknown_entry(entry: &str) -> Self {
        Self::new(
            StatusCode::BAD_REQUEST,
            "unknown_entry",
            format!("no entry {entry:?} in this session"),
        )
    }

    /// 400 `unsupported`: the request asks for something this entry does not have.
    pub fn unsupported(message: impl Into<String>) -> Self {
        Self::new(StatusCode::BAD_REQUEST, "unsupported", message)
    }

    /// 409 `ingesting`: an ingest of the session is queued or running.
    pub fn ingesting(key: &str) -> Self {
        Self::new(
            StatusCode::CONFLICT,
            "ingesting",
            format!("session {key} is being ingested"),
        )
    }

    /// 404 `template_not_found`: no readable template of this id in `templates_dir`.
    pub fn template_not_found(id: &str) -> Self {
        Self::new(
            StatusCode::NOT_FOUND,
            "template_not_found",
            format!("no template {id:?}"),
        )
    }

    /// 409 `workspace_conflict`: the saved workspace is not at the revision the PUT was based on
    /// (another tab or window saved it meanwhile); `details` is `{"revision": <saved>}`.
    pub fn workspace_conflict(name: &str, saved: u64, based_on: u64) -> Self {
        let mut e = Self::new(
            StatusCode::CONFLICT,
            "workspace_conflict",
            format!(
                "the saved workspace {name:?} is at revision {saved}, the request was based on \
                 {based_on}"
            ),
        );
        e.details = Some(serde_json::json!({ "revision": saved }));
        e
    }

    /// 400 `bad_workspace_name`: a workspace name outside `[A-Za-z0-9_-]{1,64}`.
    pub fn bad_workspace_name(name: &str) -> Self {
        Self::new(
            StatusCode::BAD_REQUEST,
            "bad_workspace_name",
            format!("bad workspace name {name:?}: use 1 to 64 of A-Z, a-z, 0-9, _ and -"),
        )
    }

    /// 400 `unsupported_version`: a workspace or view of a version this build does not read.
    pub fn unsupported_version(message: impl Into<String>) -> Self {
        Self::new(StatusCode::BAD_REQUEST, "unsupported_version", message)
    }

    /// 400 `invalid_request`: a body or parameter that cannot be read, or values that do not fit
    /// together (an empty interval, a missing parameter).
    pub fn invalid_request(message: impl Into<String>) -> Self {
        Self::new(StatusCode::BAD_REQUEST, "invalid_request", message)
    }
}

/// A query error: its code (`QueryError::code`) with the status of that code. `internal` is
/// answered with a generic message and logged, as every 5xx.
impl From<rde_query::QueryError> for ApiError {
    fn from(e: rde_query::QueryError) -> Self {
        let code = e.code();
        let status = match code {
            "internal" => return Self::internal(e.to_string()),
            "session_not_found" => StatusCode::NOT_FOUND,
            "not_ingested" | "ingesting" => StatusCode::CONFLICT,
            // unknown_entry, unknown_field, unknown_enum_label, bad_value, no_stamp, unsupported,
            // invalid_request, unsupported_version and any code a later variant adds.
            _ => StatusCode::BAD_REQUEST,
        };
        Self::new(status, code, e.to_string())
    }
}

/// A model error of a request body: `unsupported_version`, else `invalid_request`.
impl From<rde_model::ModelError> for ApiError {
    fn from(e: rde_model::ModelError) -> Self {
        match e {
            rde_model::ModelError::UnsupportedVersion { .. } => {
                Self::unsupported_version(e.to_string())
            }
            _ => Self::invalid_request(e.to_string()),
        }
    }
}

impl std::fmt::Display for ApiError {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.write_str(&self.message)
    }
}

impl std::error::Error for ApiError {}

#[derive(Serialize)]
struct Body<'a> {
    error: Detail<'a>,
}

#[derive(Serialize)]
struct Detail<'a> {
    code: &'a str,
    message: &'a str,
    #[serde(skip_serializing_if = "Option::is_none")]
    details: Option<&'a serde_json::Value>,
}

/// Code and message of a 5xx answer, kept in the response extensions for `log_server_errors`.
#[derive(Debug, Clone)]
struct ServerErrorDetail {
    code: &'static str,
    message: String,
}

/// A 4xx answer carries its message; a 5xx answer carries `INTERNAL_MESSAGE` (its message can
/// name server paths) and keeps the real one for the log.
impl IntoResponse for ApiError {
    fn into_response(self) -> Response {
        let server_error = self.status.is_server_error();
        let body = Body {
            error: Detail {
                code: self.code,
                message: if server_error {
                    INTERNAL_MESSAGE
                } else {
                    &self.message
                },
                details: self.details.as_ref(),
            },
        };
        let mut response = (self.status, Json(body)).into_response();
        if server_error {
            response.extensions_mut().insert(ServerErrorDetail {
                code: self.code,
                message: self.message,
            });
        }
        response
    }
}

/// Middleware of every route: logs each 5xx answer once at error level with the request method
/// and path, and the code and message of its `ApiError` (`-` for a 5xx that is not one).
pub async fn log_server_errors(request: Request, next: Next) -> Response {
    let method = request.method().clone();
    let path = request.uri().path().to_owned();
    let response = next.run(request).await;
    let status = response.status();
    if status.is_server_error() {
        let detail = response.extensions().get::<ServerErrorDetail>();
        tracing::error!(
            %method,
            path,
            status = status.as_u16(),
            code = detail.map_or("-", |d| d.code),
            "{}",
            detail.map_or("", |d| d.message.as_str())
        );
    }
    response
}

#[cfg(test)]
mod tests {
    use http_body_util::BodyExt;

    use super::*;

    async fn body(e: ApiError) -> (StatusCode, serde_json::Value) {
        let response = e.into_response();
        let status = response.status();
        let bytes = response.into_body().collect().await.unwrap().to_bytes();
        (status, serde_json::from_slice(&bytes).unwrap())
    }

    #[tokio::test]
    async fn internal_answer_has_no_detail() {
        let (status, json) = body(ApiError::internal("/srv/cache/x.json: denied")).await;
        assert_eq!(status, StatusCode::INTERNAL_SERVER_ERROR);
        assert_eq!(
            json,
            serde_json::json!({"error": {"code": "internal", "message": INTERNAL_MESSAGE}})
        );
    }

    #[tokio::test]
    async fn client_error_keeps_its_message() {
        let (status, json) = body(ApiError::invalid_request("empty interval")).await;
        assert_eq!(status, StatusCode::BAD_REQUEST);
        assert_eq!(json["error"]["message"], "empty interval");
    }
}
