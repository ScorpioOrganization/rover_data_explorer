//! The error type of the API: a status, a stable machine readable code and a message.

use axum::Json;
use axum::http::StatusCode;
use axum::response::{IntoResponse, Response};
use serde::Serialize;

/// An API error, sent as `{"error":{"code":..,"message":..}}` with its status.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ApiError {
    pub status: StatusCode,
    pub code: &'static str,
    pub message: String,
}

impl ApiError {
    fn new(status: StatusCode, code: &'static str, message: impl Into<String>) -> Self {
        Self {
            status,
            code,
            message: message.into(),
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

    /// 409 `not_ingested`: the session has no cache (never ingested, or the ingest failed).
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

    /// 500 `internal`: anything else that went wrong on the server.
    pub fn internal(message: impl Into<String>) -> Self {
        Self::new(StatusCode::INTERNAL_SERVER_ERROR, "internal", message)
    }

    /// 409 `ingesting`: an ingest of the session is queued or running.
    pub fn ingesting(key: &str) -> Self {
        Self::new(
            StatusCode::CONFLICT,
            "ingesting",
            format!("session {key} is being ingested"),
        )
    }

    /// 404 `workspace_not_found`: the session has no saved workspace of this name.
    pub fn workspace_not_found(name: &str) -> Self {
        Self::new(
            StatusCode::NOT_FOUND,
            "workspace_not_found",
            format!("no saved workspace {name:?}"),
        )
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

    /// 500 `internal` with a generic message; `detail` goes to the log only.
    pub fn internal_logged(detail: &str) -> Self {
        tracing::error!("internal error: {detail}");
        Self::internal("internal error, the server log has the details")
    }
}

/// A query error: its code (`QueryError::code`) with the status of that code. `internal` is
/// logged and answered with a generic message.
impl From<rde_query::QueryError> for ApiError {
    fn from(e: rde_query::QueryError) -> Self {
        let code = e.code();
        let status = match code {
            "internal" => return Self::internal_logged(&e.to_string()),
            "session_not_found" | "workspace_not_found" => StatusCode::NOT_FOUND,
            "not_ingested" | "ingesting" => StatusCode::CONFLICT,
            // unknown_entry, unknown_field, unknown_enum_label, bad_value, no_stamp, unsupported,
            // invalid_request and any code a later variant adds.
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
}

impl IntoResponse for ApiError {
    fn into_response(self) -> Response {
        let body = Body {
            error: Detail {
                code: self.code,
                message: &self.message,
            },
        };
        (self.status, Json(body)).into_response()
    }
}
