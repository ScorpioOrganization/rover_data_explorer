# 0002 Ingest once into a Parquet cache, query with DuckDB

Status: Accepted 2026-11-29

## Context

Parsing the recorder's text format is the expensive step (hundreds of MB of text for a 5 h run).
Users zoom, filter and rebuild views many times on the same session, and need joins across topics
recorded at different rates (signal every 3 s, pose every 1 s).

## Decision

On first open a session is ingested into one Parquet file per topic (and per array of messages) in a
cache directory. Queries run in an embedded DuckDB over those files: as-of joins, binning,
aggregation, condition intervals, downsampling.

## Alternatives

- Parse on every open and keep everything in RAM: slow reopen, memory grows with session length.
- Polars instead of DuckDB: also fast, but no SQL; a SQL console is a planned power user feature and
  DuckDB's `ASOF JOIN` matches the alignment problem directly.
- A server database (PostgreSQL, ClickHouse): another service to run, no gain for one user.

## Consequences

- Reopening an ingested session is instant; the cache is invalidated by a fingerprint of the source
  files and the ingest version.
- The Parquet files are usable from Python and notebooks without the app.
- Disk use: the cache is roughly the size of the zstd compressed data.
