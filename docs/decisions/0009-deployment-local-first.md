# 0009 Localhost single user first, shared server later

Status: Accepted 2026-11-29

## Context

The first iteration runs on each user's machine. Later it would be good to run it on one server that
everyone uses without building it locally.

## Decision

v1 binds to `127.0.0.1`, has no accounts and reads sessions from a configurable data directory.
Code keeps seams for a shared instance: a `Principal` in every API handler, per user workspace
directories, configurable data and cache directories, and an ingest queue.

## Consequences

- No auth or upload work in v1.
- A later milestone adds auth, uploads and a prebuilt image published by CI.
