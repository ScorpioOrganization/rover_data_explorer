//! The Host allowlist, a guard against DNS rebinding (decision 0017).
//!
//! A page on another site can point its own name at 127.0.0.1 and then read the API with the
//! browser of the user. The browser still sends that name in `Host`, so a request whose `Host`
//! names another host than `localhost`, `127.0.0.1`, `[::1]` or one of `allowed_hosts` gets
//! `403 forbidden_host`. The port is ignored. A request without `Host` passes: health checks over
//! HTTP/1.0 send none, and a browser always sends it.
//!
//! The Host check cannot stop a page on another site from opening the events WebSocket or sending
//! a "simple" POST to `localhost` (the browser then sends the right `Host`). Browsers send
//! `Origin` with both, so a WebSocket upgrade or a request with another method than GET or HEAD
//! whose `Origin` names a host outside the same allowlist also gets `403 forbidden_host`
//! (`Origin: null` included). Without `Origin` (curl, the CLI) such a request passes.

use axum::extract::{Request, State};
use axum::http::{Method, header};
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

/// Whether the `Origin` value `value` (`<scheme>://<host>[:<port>]`) names an allowed host.
/// `null`, a value without a scheme and a value with a path are not allowed.
pub fn origin_allowed(value: &str, allowed_hosts: &[String]) -> bool {
    let Some((scheme, rest)) = value.trim().split_once("://") else {
        return false;
    };
    let scheme_ok = !scheme.is_empty()
        && scheme
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || b == b'+' || b == b'-' || b == b'.');
    scheme_ok && !rest.contains(['/', '@']) && host_allowed(rest, allowed_hosts)
}

/// Whether the request asks for a WebSocket (`Upgrade: websocket`, any case).
fn is_websocket_upgrade(request: &Request) -> bool {
    request.headers().get_all(header::UPGRADE).iter().any(|v| {
        v.to_str()
            .is_ok_and(|v| v.eq_ignore_ascii_case("websocket"))
    })
}

/// Middleware of the whole router: 403 `forbidden_host` for a `Host` outside the allowlist.
/// Without a `Host` header the authority of the request URI (HTTP/2) is checked instead; a
/// request with neither passes. Then a WebSocket upgrade or a method other than GET and HEAD
/// with an `Origin` outside the allowlist gets 403 too.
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
    let checks_origin =
        !matches!(*request.method(), Method::GET | Method::HEAD) || is_websocket_upgrade(&request);
    if checks_origin && let Some(origin) = request.headers().get(header::ORIGIN) {
        let origin = origin.to_str().unwrap_or_default();
        if !origin_allowed(origin, &state.config.allowed_hosts) {
            tracing::warn!(origin = %origin, "cross origin request refused");
            return ApiError::forbidden_host(format!(
                "origin {origin:?} is not allowed; add its host to RDE_ALLOWED_HOSTS to serve it"
            ))
            .into_response();
        }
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

    #[test]
    fn origins() {
        let extra = vec!["app".to_owned()];
        for ok in [
            "http://localhost:5173",
            "https://LOCALHOST",
            "http://127.0.0.1:8080",
            "http://[::1]:8080",
            "http://app:8080",
        ] {
            assert!(origin_allowed(ok, &extra), "{ok}");
        }
        for bad in [
            "null",
            "",
            "localhost",
            "http://evil.example",
            "http://localhost.evil.example",
            "http://localhost@evil.example",
            "http://localhost:8080/path",
            "://localhost",
            "http://",
        ] {
            assert!(!origin_allowed(bad, &extra), "{bad}");
        }
    }
}
