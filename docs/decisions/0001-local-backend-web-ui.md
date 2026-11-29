# 0001 Local Rust backend in Docker plus browser UI

Status: Accepted 2026-11-29

## Context

The app must run on Linux (most important), Windows and macOS after `git clone` and one command.
Sessions are mostly under 1 h but must work for 3 to 5 h runs, with a full resolution voxel history
on top. `.tar.xz` archives are not seekable. Later the app should run on one shared server.

## Decision

A Rust server (`rde-server`) and the UI run from one Docker image started by `./run.sh` (or
`./run.ps1`). The UI is a web app in the browser; the server parses, caches and queries.

## Alternatives

- Browser only static app (parser in wasm, DuckDB-wasm, OPFS cache): no backend, but a 4 GB wasm
  memory cap, multi GB archives unpacked in the browser, and file access that differs per browser.
- Native desktop app (Rust egui with r3v-renderer): fast, but needs a Rust toolchain on the host (the
  team builds only in Docker), GUI in Docker does not work on macOS and Windows, and r3v-renderer
  cannot draw into egui's GPU device (a CPU readback per frame).

## Consequences

- Docker (Docker Desktop on macOS and Windows) is the only requirement.
- No memory cap from the browser; the browser only holds what is shown.
- The same image can later run on a team server; live streaming fits on the server side.
