# 0018 Optional https

Status: Accepted 2026-12-21

## Context

A browser offers WebGPU, which the 3D scene needs, only in a secure context: `https://`, or plain
http on `localhost`. RDE serves plain http, so the 3D view works on the machine RDE runs on and
through an ssh tunnel, but not for another machine that opens `http://<host>:8080`.

## Decision

The server can serve https. It is off by default; one configuration key turns it on. The
certificate is given by the user (certificate and key file) or, without one, a self signed
certificate that the server makes once and keeps in its cache folder. With https on, the port
answers https only. Task M6.18 builds it.

## Alternatives

- https always on: every local user would meet a certificate warning for nothing, `localhost` is a
  secure context already.
- No https, a reverse proxy or the ssh tunnel instead: works today, but every user of a shared
  machine has to set it up.

## Consequences

- A self signed certificate makes the browser warn once per machine; the certificate is kept so
  that the exception the user made stays valid over restarts.
- https is not a login: whoever reaches the port sees every session. RDE stays published on
  127.0.0.1 unless the user publishes it on another address on purpose (decision 0009), and other
  names still have to be in `allowed_hosts` (decision 0017).
- The health check of the image has to speak https too when it is on.
