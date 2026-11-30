# Pinned versions

Every tool and library version pinned by a task is recorded here: one row each, in the table of its
area. A task that pins a version appends its rows to its own table only, in the same commit. Dates
are the day the pin was chosen (newest stable release at that time).

## Dev images

| Component | Version | Where pinned | Checksum or digest | Date |
|---|---|---|---|---|
| Rust base image | `rust:1.100.0-bookworm` (rustc 1.100.0, 2026-11-09) | `docker/dev/rust.Dockerfile` (`FROM`) | `sha256:75d26c23c24cc6ea1cdabf0714a6bff8fd7bf3248716043fd7ae86dac7f41b94` (multi arch index) | 2026-11-30 |
| Rust toolchain | 1.100.0, with `rustfmt` and `clippy` of the same release | comes with the base image, components added in `docker/dev/rust.Dockerfile` | same as the base image | 2026-11-30 |
| Node base image | `node:26.13.1-bookworm-slim` (Node 26 LTS "Lithium") | `docker/dev/node.Dockerfile` (`FROM`) | `sha256:0042e17d232a87a2cd485be1da7900fca4d10a4ad11b29e9285da1d2e54798c9` (multi arch index) | 2026-11-30 |
| pnpm | 12.23.0 | `docker/dev/node.Dockerfile` (`PNPM_VERSION`), installed with `npm install -g` (Node 26 has no corepack) | npm integrity `sha512-AtqU/68TP0YHQyKv5VL5DUC19xriWa77zNrMUIWx1hfpjWXgEx9XSLm2dEWXjuUFXX1ZpHPx7vDVBIVP781ZdQ==` | 2026-11-30 |
| cargo-watch | 8.5.3 | `docker/dev/rust.Dockerfile` (`CARGO_WATCH_VERSION`), `cargo install --locked` | crates.io sha256 `6fee2a949f4d075f1d2ff3bc49feba865145eae3367f331596ecb47477903a16` | 2026-11-30 |
| DuckDB (`libduckdb`, linux amd64) | v2.0.1, asset `duckdb-shared-libs-linux-amd64.tar.gz` | `docker/dev/rust.Dockerfile` (`DUCKDB_VERSION`, `DUCKDB_SHA256_AMD64`) | sha256 `e25502612fed533a243b61f23a2a574daad030e7e88906222a5f0ab30d06769e` | 2026-11-30 |
| DuckDB (`libduckdb`, linux arm64) | v2.0.1, asset `duckdb-shared-libs-linux-arm64.tar.gz` | `docker/dev/rust.Dockerfile` (`DUCKDB_VERSION`, `DUCKDB_SHA256_ARM64`) | sha256 `811e8b4d0226f5e531f583aadc798070ffb33b350e3823be563a2ebeb2c68593` | 2026-11-30 |

## Backend (Rust crates and tools)

| Component | Version | Where pinned | Checksum or digest | Date |
|---|---|---|---|---|
| `duckdb` crate (links the prebuilt libduckdb v2.0.1) | 1.20001.0, no `bundled` feature | `backend/Cargo.toml` `[workspace.dependencies]`, `backend/Cargo.lock` | crates.io sha256 `eb19e64a2117302336d7e1cc85156b04e7cc2e6fbd974df918cf3b90d35e9f05` | 2026-11-30 |
| `arrow` | 60.2.0 (major of the `duckdb` crate's `arrow ^60`; one `arrow` in the tree) | `backend/Cargo.toml`, `backend/Cargo.lock` | crates.io sha256 `c5ae4998cf4c111d52898382fbe81f37213b1a420677f480c55925eddfd46217` | 2026-11-30 |
| `parquet` | 60.2.0 (same major as `arrow`) | `backend/Cargo.toml` (not in `Cargo.lock` until a crate uses it) | added to `Cargo.lock` with first use | 2026-11-30 |
| `axum` | 0.8.9 (feature `ws`) | `backend/Cargo.toml`, `backend/Cargo.lock` | crates.io sha256 `31b698c5f9a010f6573133b09e0de5408834d0c82f8d7475a89fc1867a71cd90` | 2026-11-30 |
| `ts-rs` | 12.0.1 (features `chrono-impl`, `serde-compat`, `serde-json-impl`) | `backend/Cargo.toml` (not in `Cargo.lock` until a crate uses it) | added to `Cargo.lock` with first use | 2026-11-30 |

## Frontend (Node packages)

| Component | Version | Where pinned | Checksum or digest | Date |
|---|---|---|---|---|

## Release image

| Component | Version | Where pinned | Checksum or digest | Date |
|---|---|---|---|---|

## CI

| Component | Version | Where pinned | Checksum or digest | Date |
|---|---|---|---|---|

## Notes

- DuckDB: the Rust crate `duckdb` 1.20001.0 (released 2026-11-20, needs Rust 1.88 or newer) is the
  crate release that matches DuckDB v2.0.1, the newest DuckDB release at the time. The crate
  version scheme is `1.<major><minor 2 digits><patch 2 digits>.<n>`. The crate itself is pinned by
  task M0.2 in `backend/Cargo.toml` and `Cargo.lock`.
- DuckDB v2.0.1 no longer publishes `libduckdb-linux-<arch>.zip`. The release asset that holds
  `libduckdb.so` and the C headers is `duckdb-shared-libs-linux-<arch>.tar.gz` (flat archive:
  `libduckdb.so`, `duckdb.h`, `duckdb_v2.h`, `duckdb_extension*.h`). The checksums above equal the
  digests GitHub shows for the assets. The glibc build (not the `-musl` one) is used.
- When a version changes, update the Dockerfile, this table and the date together, then rebuild:
  `docker compose -f docker/compose.dev.yml build`.
