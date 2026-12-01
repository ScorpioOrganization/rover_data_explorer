# 0017 Host allowlist against DNS rebinding

Status: Accepted 2026-11-30

## Context

The server answers any `Host` header. A page on another site can rebind its own name to
127.0.0.1 after the browser loaded it; from then on the page's scripts reach the local RDE API
under that name, same origin as far as the browser knows, and can read sessions and start ingests
(final review of M0, m7). Publishing the port on 127.0.0.1 only does not help: the attacking
script runs in the user's browser on the same machine.

## Decision

A middleware on the whole router (API, WebSocket and web UI) checks the `Host` header. The host
part, compared case insensitively and without the port, must be `localhost`, `127.0.0.1`, `[::1]`
(always allowed, any port) or a name listed in the config key `allowed_hosts` (environment
`RDE_ALLOWED_HOSTS`, comma separated; any port). Any other `Host` gets
`403 {"error":{"code":"forbidden_host",..}}`.

A request without `Host` passes. The image `HEALTHCHECK` and the CI smoke test send HTTP/1.0
requests without it, and a DNS rebinding attack runs in a browser, which always sends `Host`.
Without `Host` the authority of the request URI is checked instead when it has one (HTTP/2).

The Vite dev proxy keeps the browser's `Host: localhost:5173` (no `changeOrigin`), so dev mode
passes.

## Alternatives

- No check: the port is published on 127.0.0.1 only, but the browser of the user still reaches
  it, which is exactly what the attack uses.
- A token or a cookie: needs a login flow or a secret handed to the browser; decision 0009 keeps
  v1 single user on localhost without accounts.
- Checking `Origin` only: browsers omit it on plain navigations and on same origin GET requests,
  and a rebound page is same origin, so it cannot replace the Host check.

## Consequences

- A new config key, `allowed_hosts` (`RDE_ALLOWED_HOSTS`), documented in `docs/configuration.md`.
- Reaching the server under another name (a container name, a LAN name) needs that name in
  `RDE_ALLOWED_HOSTS`. The browser tests of M2.21 run against `http://app:8080`, so their compose
  setup sets `RDE_ALLOWED_HOSTS=app`.
- A shared server (decision 0009, later) lists its own name there.

## Amendment: Origin check (added 2026-12-01)

The Host check does not stop a page on another site from opening
`ws://localhost:8080/api/v1/events` or sending a "simple" POST to `localhost`: the browser then
sends the right `Host`, and WebSockets are not bound by the same origin policy, so such a page
could read every ingest event and start ingests (task review of M1.15, I1). Browsers send
`Origin` on WebSocket handshakes and on cross origin POSTs. So a WebSocket upgrade, and a request
with another method than GET or HEAD, whose `Origin` header names a host outside the same
allowlist (same normalisation: case insensitive, port stripped, IPv6 in brackets; `Origin: null`
counts as outside) gets `403 forbidden_host`. A request without `Origin` (curl, the CLI, scripts)
passes. The Vite dev server's `Origin: http://localhost:5173` passes. GET requests are not
checked: the same origin policy already keeps their answers from other sites.
