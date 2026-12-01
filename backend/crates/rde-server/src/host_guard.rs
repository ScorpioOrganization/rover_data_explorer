//! The Host allowlist, a guard against DNS rebinding (decision 0017).
//!
//! A page on another site can point its own name at 127.0.0.1 and then read the API with the
//! browser of the user. The browser still sends that name in `Host`, so a request whose `Host`
//! names another host than `localhost`, `127.0.0.1`, `[::1]` or one of `allowed_hosts` gets
//! `403 forbidden_host`. The port is ignored. A request without `Host` passes: health checks over
//! HTTP/1.0 send none, and a browser always sends it.

use axum::extract::{Request, State};
use axum::http::header;
use axum::middleware::Next;
use axum::response::{IntoResponse, Response};

use crate::error::ApiError;
use crate::state::AppState;

/// Hosts that are always allowed, lowercase.
const ALWAYS_ALLOWED: &[&str] = &["localhost", "127.0.0.1", "[::1]"];

/// The host part of a `Host` value, lowercase: `[::1]:5173` gives `[::1]`, `LocalHost:8080`
/// gives `localhost`. `None` when the value is not a host with an optional port.
fn host_part(value: &str) -> Option<String> {
    let value = value.trim();
    let (host, rest) = if value.starts_with('[') {
        // An IPv6 literal: up to and with the closing bracket.
        let end = value.find(']')?;
        value.split_at(end + 1)
    } else {
        match value.find(':') {
            Some(colon) => value.split_at(colon),
            None => (value, ""),
        }
    };
    let port_ok = rest.is_empty()
        || rest
            .strip_prefix(':')
            .is_some_and(|port| !port.is_empty() && port.bytes().all(|b| b.is_ascii_digit()));
    if host.is_empty() || !port_ok {
        return None;
    }
    Some(host.to_ascii_lowercase())
}

/// Whether the `Host` value `value` names an allowed host.
pub fn host_allowed(value: &str, allowed_hosts: &[String]) -> bool {
    let Some(host) = host_part(value) else {
        return false;
    };
    ALWAYS_ALLOWED.contains(&host.as_str())
        || allowed_hosts
            .iter()
            .any(|allowed| allowed.eq_ignore_ascii_case(&host))
}

/// Middleware of the whole router: 403 `forbidden_host` for a `Host` outside the allowlist.
/// Without a `Host` header the authority of the request URI (HTTP/2) is checked instead; a
/// request with neither passes.
pub async fn guard(State(state): State<AppState>, request: Request, next: Next) -> Response {
    let host = match request.headers().get(header::HOST) {
        Some(value) => Some(value.to_str().unwrap_or_default().to_owned()),
        None => request.uri().authority().map(|a| a.as_str().to_owned()),
    };
    if let Some(host) = host
        && !host_allowed(&host, &state.config.allowed_hosts)
    {
        tracing::warn!(host = %host, "request with a forbidden Host header");
        return ApiError::forbidden_host(format!(
            "host {host:?} is not allowed; add it to RDE_ALLOWED_HOSTS to serve it"
        ))
        .into_response();
    }
    next.run(request).await
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn host_part_strips_port_and_case() {
        assert_eq!(host_part("LocalHost:8080").as_deref(), Some("localhost"));
        assert_eq!(host_part("127.0.0.1").as_deref(), Some("127.0.0.1"));
        assert_eq!(host_part("[::1]:5173").as_deref(), Some("[::1]"));
        assert_eq!(host_part("[::1]").as_deref(), Some("[::1]"));
        assert_eq!(host_part(""), None);
        assert_eq!(host_part(":8080"), None);
        assert_eq!(host_part("[::1"), None);
        assert_eq!(host_part("localhost:"), None);
        assert_eq!(host_part("localhost:80x"), None);
        assert_eq!(host_part("[::1]x"), None);
    }

    #[test]
    fn allowlist() {
        let extra = vec!["App".to_owned()];
        for ok in [
            "localhost",
            "LOCALHOST:1",
            "127.0.0.1:8080",
            "[::1]:5173",
            "app:8080",
        ] {
            assert!(host_allowed(ok, &extra), "{ok}");
        }
        for bad in [
            "evil.example",
            "localhost.evil.example",
            "localhost@evil.example",
            "127.0.0.1.nip.io",
            "[::2]",
            "::1",
            "",
            "localhost:x",
        ] {
            assert!(!host_allowed(bad, &extra), "{bad}");
        }
        assert!(!host_allowed("app", &[]));
    }
}
