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
| ROS image that runs `xacro` for the robot model of the 3D view | `ros:humble-ros-base` with `ros-humble-xacro` installed in the throwaway container (2.1.1 on 2026-12-23, not pinned: the output is committed with its hashes) | `tools/sync_description.sh` (`RDE_XACRO_IMAGE`) | `sha256:c9216ad36f6d7c69994cb192df28f6d325766dc2e0851f0c2809f438d7e5c221` | 2026-12-23 |

## Backend (Rust crates and tools)

| Component | Version | Where pinned | Checksum or digest | Date |
|---|---|---|---|---|
| `duckdb` crate (links the prebuilt libduckdb v2.0.1) | 1.20001.0, no `bundled` feature | `backend/Cargo.toml` `[workspace.dependencies]`, `backend/Cargo.lock` | crates.io sha256 `eb19e64a2117302336d7e1cc85156b04e7cc2e6fbd974df918cf3b90d35e9f05` | 2026-11-30 |
| `arrow` | 60.2.0 (major of the `duckdb` crate's `arrow ^60`; one `arrow` in the tree) | `backend/Cargo.toml`, `backend/Cargo.lock` | crates.io sha256 `c5ae4998cf4c111d52898382fbe81f37213b1a420677f480c55925eddfd46217` | 2026-11-30 |
| `parquet` | 60.2.0 (same major as `arrow`) | `backend/Cargo.toml` (not in `Cargo.lock` until a crate uses it) | added to `Cargo.lock` with first use | 2026-11-30 |
| `axum` | 0.8.9 (feature `ws`) | `backend/Cargo.toml`, `backend/Cargo.lock` | crates.io sha256 `31b698c5f9a010f6573133b09e0de5408834d0c82f8d7475a89fc1867a71cd90` | 2026-11-30 |
| `xz2` (liblzma for the `.tar.xz` fixtures) | 0.1.7, feature `static` (`lzma-sys` 0.1.20 compiles its vendored liblzma; the system `liblzma-dev` of the base image is not used, so the committed `.tar.xz` bytes do not depend on it) | `backend/Cargo.toml`, `backend/Cargo.lock` | tests `committed_fixtures_are_current`, `sample_is_current` | 2026-11-30 |
| `ts-rs` | 12.0.1 (features `chrono-impl`, `serde-compat`, `serde-json-impl`) | `backend/Cargo.toml` (not in `Cargo.lock` until a crate uses it) | added to `Cargo.lock` with first use | 2026-11-30 |
| ROS image for vendored messages and type checks | `ros:humble-ros-core` (ROS Humble, std_msgs 4.9.2) | `tools/sync_schemas.sh` (`ROS_IMAGE`), recorded in `schemas/msgs/SOURCES.md` | `sha256:1f9ff77348bbd0a2c06c1ee222b71e2e6dbf54b73cff63387a7bd4467a23a354` (multi arch index) | 2026-11-30 |
| `yq` image (reads the rover software's recorder config) | `mikefarah/yq:4`, yq v4.54.3 | `tools/sync_schemas.sh` (`YQ_IMAGE`) | `sha256:7834187596ad56fd5a81436114e0b0b9dd54c91bb43946d1f7145b2be5f9c3d2` (multi arch index) | 2026-11-30 |
| `serde_yaml_ng`, `thiserror`, `tempfile` (first use in rde-schema) | versions of `backend/Cargo.toml` | `backend/Cargo.toml`, `backend/Cargo.lock` | in `Cargo.lock` | 2026-11-30 |
| `serde_json` feature `preserve_order` (rde-query: `record_tree` objects keep the field order; brings `indexmap` and `foldhash` 0.2.0 into `serde_json`) | 1.0.154 | `backend/crates/rde-query/Cargo.toml`, `backend/Cargo.lock` | in `Cargo.lock` | 2026-12-05 |
| `tokio-util` feature `io` (rde-server: `ReaderStream` of the export download; the version and feature `tower-http`'s `fs` already pulled in, no new crate in `Cargo.lock`) | 0.7.20 | `backend/Cargo.toml`, `backend/crates/rde-server/Cargo.toml`, `backend/Cargo.lock` | in `Cargo.lock` | 2026-12-08 |
| `axum-server` (rde-server https, M6.18; feature `tls-rustls-no-provider`, no default features) | 0.9.2 | `backend/Cargo.toml`, `backend/Cargo.lock` | crates.io sha256 `3766086d344b8f8d2a9cf6fb211b581de5b160e052d7bc75a92e58cc41909054` | 2026-12-25 |
| `rustls` (features `std`, `ring`, `tls12`, `logging`; `ring` 0.17.14, not aws-lc-rs, which needs cmake) | 0.23.46 | `backend/Cargo.toml`, `backend/Cargo.lock` | crates.io sha256 `48e13bd8c0e9365c43cfa5c9e8f9ad49d3c8444926c9aac819e0e4dc503c8fdf` | 2026-12-25 |
| `tokio-rustls` (the client of `rde-server healthcheck`; features `ring`, `tls12`, `logging`) | 0.26.6 | `backend/Cargo.toml`, `backend/Cargo.lock` | crates.io sha256 `c9cc2678c2cdd569ef8215e2afd7954ada2ae20b4fdd2c5fe6139a3b02d105db` | 2026-12-25 |
| `rustls-pki-types` (feature `std`: PEM files) | 1.16.0 | `backend/Cargo.toml`, `backend/Cargo.lock` | crates.io sha256 `102f35f7de7b06d8c61f1cff6592f5253e0dea431c74867aad5dfd70f44663fb` | 2026-12-25 |
| `rcgen` (the self signed certificate; default features `crypto`, `pem`, `ring`) | 0.14.12 | `backend/Cargo.toml`, `backend/Cargo.lock` | crates.io sha256 `583c44c2a24fa99b42f798a62fb22a13ec819d1d381d58a424453ebfda8e724e` | 2026-12-25 |
| `time` (validity dates of that certificate) | 0.3.55 | `backend/Cargo.toml`, `backend/Cargo.lock` | crates.io sha256 `cdb87b95ec50ddfa440816d227a17b2ccbdda963a316a727fda0fc4334f7d134` | 2026-12-25 |

## Frontend (Node packages)

| Component | Version | Where pinned | Checksum or digest | Date |
|---|---|---|---|---|
| Node (frontend runtime) | 26.13.1 (LTS) | `docker/dev/node.Dockerfile` (`FROM`), see Dev images | see Dev images | 2026-11-30 |
| pnpm (frontend package manager) | 12.23.0 | `frontend/package.json` (`packageManager`), same as `docker/dev/node.Dockerfile` | see Dev images | 2026-11-30 |
| react, react-dom | 19.3.1 | `frontend/package.json`, `frontend/pnpm-lock.yaml` | npm integrity `sha512-QNhWdt7nrgVWWQG58QuGsAR3jv3Hbe4mb4vz7w2csnHavciZJgda1CPNaldF6eVxv90ud3jUXpKlHL69gO38yw==` | 2026-11-30 |
| vite | 8.4.0 | `frontend/package.json`, `frontend/pnpm-lock.yaml` | npm integrity `sha512-X2nUJg+9cutlz3hzqyO6p+WTwk9H257DjwAEf9EQYUFrQbDItmetadi9gYmb+l7VDy4r3VXLUnmLTwuPmzejDw==` | 2026-11-30 |
| @vitejs/plugin-react | 6.3.0 | `frontend/package.json`, `frontend/pnpm-lock.yaml` | npm integrity `sha512-H9E955aVvD2F4zNHCw4eIZbIfF6xKldlh7MNu+hSU7xwQzh65lI/N+CJWqmfhi0PEjDXIt/H7T7J/4wU63KJiw==` | 2026-11-30 |
| typescript | 6.0.3 (not 7.0.2, which `typescript-eslint` 8.74.0 does not accept: peer range `<6.1.0`) | `frontend/package.json`, `frontend/pnpm-lock.yaml` | npm integrity `sha512-y2TvuxSZPDyQakkFRPZHKFm+KKVqIisdg9/CZwm9ftvKXLP8NRWj38/ODjNbr43SsoXqNuAisEf1GdCxqWcdBw==` | 2026-11-30 |
| i18next | 27.2.10 | `frontend/package.json`, `frontend/pnpm-lock.yaml` | npm integrity `sha512-v2hQPOZ4yvfhK5CNyXevVjneTX85rDxgTKSV96tftmp89yrF1MEFIDV0i6jYKEnzR3lnWDe62HktDFy6624/UQ==` | 2026-11-30 |
| react-i18next | 18.0.3 | `frontend/package.json`, `frontend/pnpm-lock.yaml` | npm integrity `sha512-S84rtVuaKuiRtoCOspbGEaDlFjka+KvK/A5YCOr4LQ41XF3iJOrJ5rqQTD/jJHFVUf6X1i4ZMN5PGGgpz8NN6g==` | 2026-11-30 |
| eslint | 10.16.0 | `frontend/package.json`, `frontend/pnpm-lock.yaml` | npm integrity `sha512-Xu3PRLG/wCaZWZ20gkExUcNqL2mWWsXTR+Lln3Sof4Y9WuA678fH9hrlQ8B6UNwbTnsKdDdBYOd2jxtycXVTGQ==` | 2026-11-30 |
| typescript-eslint | 8.74.0 | `frontend/package.json`, `frontend/pnpm-lock.yaml` | npm integrity `sha512-OsWQlsedt1ZpZXfZZMNK3m4SoQONFFcy4h/uRznsCeRfVuEic3gh4KGUs2pJJ5o0Jj0Jr7keUHQGN1Ns9aDw7Q==` | 2026-11-30 |
| eslint-plugin-i18next | 6.1.5 | `frontend/package.json`, `frontend/pnpm-lock.yaml` | npm integrity `sha512-xCTfstbK9ZpQ6UFT5S1s6zbZMhKn2o2jRSQYiU2UkV7wt8y1m3WjkUYGkGlipgRdFInYI9+LAqE+JQU/L73HmA==` | 2026-11-30 |
| eslint-plugin-react-hooks | 7.1.1 | `frontend/package.json`, `frontend/pnpm-lock.yaml` | npm integrity `sha512-f2I7Gw6JbvCexzIInuSbZpfdQ44D7iqdWX01FKLvrPgqxoE7oMj8clOfto8U6vYiz4yd5oKu39rRSVOe1zRu0g==` | 2026-11-30 |
| vitest | 5.1.2 | `frontend/package.json`, `frontend/pnpm-lock.yaml` | npm integrity `sha512-VIa2wXV208WraXUbzH+dQUrGcFpPuaiRA8HlhXS8R6/sy9cynw6OMqGj8fmAlH1hot7huTCtWUE14+FdXU3eLw==` | 2026-11-30 |
| jsdom | 31.0.1 | `frontend/package.json`, `frontend/pnpm-lock.yaml` | npm integrity `sha512-CbhJL8ZQg3eKswxSZth4QO9tW0jPIhmR0vtSXQSbKSfWbwIT6hoRc17wdHIVTQ43KI0mdV5iTJr3281IDgVZ5g==` | 2026-11-30 |
| @testing-library/react | 16.3.3 | `frontend/package.json`, `frontend/pnpm-lock.yaml` | npm integrity `sha512-Uo193NgQbPMz6lrrhtRQQFcMC6Re/ELLFbbuVL30WDlZxlpZf9/lMHTAVxPRLw1q1iu9OJmR1c2BLiENRstdBg==` | 2026-11-30 |
| @testing-library/jest-dom | 8.0.0 | `frontend/package.json`, `frontend/pnpm-lock.yaml` | npm integrity `sha512-Nu45KEeFgP/ydCMipnisMblq6YHViqEFi3fKN0a40s+zdKDDD7vEPCEavS0i7i4RxmclcEIL8q2o42pu+WgNgg==` | 2026-11-30 |
| @testing-library/dom | 10.4.2 | `frontend/package.json`, `frontend/pnpm-lock.yaml` | npm integrity `sha512-yzr2S9HyAIdhz2/6qHgbs665Q7PKVcDF05vsOlHPxG1mo36gKVesdYVeDLnXgfjJ03CrKRk08knc6+E/9m8v2Q==` | 2026-11-30 |
| prettier | 3.10.1 | `frontend/package.json`, `frontend/pnpm-lock.yaml` | npm integrity `sha512-70vp3ZUYoPlFbF9uiTdXHUUCGEIp7d4+6p+8DYbkm2jP7x/3i/paXVF6dopSI3zd/CEitrZN1rc4i85xWmmXlg==` | 2026-11-30 |
| lucide-react (icons of the UI kit) | 1.86.0 (1.87.0 was younger than the pnpm minimum release age) | `frontend/package.json`, `frontend/pnpm-lock.yaml` | npm integrity `sha512-sz3CEWXJFforErVZRHQ6mRG0v7DNHt/mW9eFwb+aURJQN963zxloYr+Qeqr2yQJeKopxVPZHQmAb2esyXG05Fw==` | 2026-12-03 |
| echarts (charts; `echarts/core` with the parts the views use) | 6.1.0 | `frontend/package.json`, `frontend/pnpm-lock.yaml` | npm integrity `sha512-q0yaFPggC9FUdsWH4blavRWFmxdrIodbkoKNAjJudAI6CA9gNPxHtV2RcZNEepZVlk4yvBYkOkbk6HIVpIyHZA==` | 2026-12-03 |
| zustand (UI stores) | 5.1.0 | `frontend/package.json`, `frontend/pnpm-lock.yaml` | npm integrity `sha512-ciJZlP48M1PTQbVQq81CGVFxHTLpZNrFjKqwjtCU34AWuXTZT/jrF3p9+fI84Cf1eSCMLapxqBy/SNTfwOBuqA==` | 2026-12-04 |
| @tanstack/react-query (server data cache of the views) | 5.108.4 (with `@tanstack/query-core` 5.108.4) | `frontend/package.json`, `frontend/pnpm-lock.yaml` | npm integrity `sha512-GlTa94kfEKTVsbzXe58rFA3GZ0ZE7N1aFtbZAfOS3XxMv8YNn4C+8rsz40LorHLazdm5PsqCroWaYAR+ZkMXMQ==` | 2026-12-04 |
| apache-arrow (decodes the Arrow IPC query results) | 21.2.0 | `frontend/package.json`, `frontend/pnpm-lock.yaml` | npm integrity `sha512-Hxe6Agq26gQOM954qpzYSllJBPJl+e16U5CkfuMUhLrNba+5nKkttIVlflaovN6oaTratqMGAO8H5u/aNhmHWQ==` | 2026-12-04 |
| dockview-react (docking layout of the views; with `dockview` and `dockview-core` 8.11.0) | 8.11.0 (the `dockview` package itself no longer has the React component) | `frontend/package.json`, `frontend/pnpm-lock.yaml` | npm integrity `sha512-Jk97iGpcpl1qoUExi58kHRiYHEAjhddpRQB9cjmHE6hN+lnHiMHd7OCM9fCalZktLI8HqkOyGHRffjiEJLbpZA==` | 2026-12-04 |
| @tanstack/react-table (rows, sorting and column filters of the table view; with `@tanstack/table-core` 9.3.1, `@tanstack/react-store` 0.11.4 and `@tanstack/store` 0.11.3; pnpm lists the agent `skills` the package ships as awaiting approval, they are not approved) | 9.3.1 | `frontend/package.json`, `frontend/pnpm-lock.yaml` | npm integrity `sha512-E6Ya5TnY6EaGyZYIUqig/29Lr/gJSAubQkLJFqiWkUl5nRCr0Xr9hvJot+NiRTtG+TzGxHTiqUW3bnLtQxlHug==` | 2026-12-09 |
| @tanstack/react-virtual (virtual rows of the table view; with `@tanstack/virtual-core` 3.19.17) | 3.14.32 | `frontend/package.json`, `frontend/pnpm-lock.yaml` | npm integrity `sha512-ptjGbGvyEm8zhdO8gdqLIz7QsS6cbWy5TRd6mhmir+U64Ka8NHa1qb6s6DSe97y/2eaU7WOxTA64DiooomXDbw==` | 2026-12-09 |
| @playwright/test (end to end tests, `frontend/e2e/`; with `playwright` and `playwright-core` 1.65.2; no install scripts, the browsers come from the Playwright image) | 1.65.2 (same version as the Playwright image, table "CI") | `frontend/package.json`, `frontend/pnpm-lock.yaml` | npm integrity `sha512-YCNiTHPXCL7V3SOXfjAW27WcmwhqtInvsSbz8by1nRKZ7n6/GGgZfXtEx2ALLs+yUpiMptPFCT9V4HskTVw8Tg==` | 2026-12-09 |

## r3v-renderer wasm build

Committed under `frontend/public/r3v/`, built by `tools/build_r3v_renderer.sh`. The Rust image and
`wasm-pack` are those of web_app's script of the same name, known to build this crate. `wasm-pack`
downloads `wasm-bindgen` (the version of the crate's `Cargo.lock`) and `wasm-opt` itself.

| Component | Version | Where pinned | Checksum or digest | Date |
|---|---|---|---|---|
| r3v-renderer (`R3V_RENDERER_COMMIT`, MIT and Apache-2.0) | `fa4bbdfb89542aa70eabf8866e2a7eea3bcb9591` (branch `a feature branch`, pull request 19, not merged at this date; checked again on 2026-12-26 for v0.3.0: still open, same head) | `frontend/public/r3v/VERSION` | commit id | 2026-12-23 |
| Rust image of the wasm build | `rust:1.98.1-slim` | `tools/build_r3v_renderer.sh` (`RUST_IMAGE`) | `sha256:4cd829461bd5c4d511c32e269da9cb8929223b666519d8004e35fc8d1d771ab7` (multi arch index) | 2026-12-23 |
| wasm-pack | 0.15.0 | `tools/build_r3v_renderer.sh` (`WASM_PACK_VERSION`, `WASM_PACK_SHA256_X86_64`, `WASM_PACK_SHA256_AARCH64`) | sha256 of the musl release archives: x86_64 `c09f971ecaed9a2efc80fdcea7a00ef6b53c7fadc8c57d1f61b53a6aa66b668a`, aarch64 `e17ef0806381c3a0acb9c9ddad643a49facaa5a2ecf657a421d4d8f3357a24b7` | 2026-12-23 |
| cargo-about (writes `THIRD_PARTY_LICENSES`) | 0.9.3 | `tools/build_r3v_renderer.sh` (`CARGO_ABOUT_VERSION`, `CARGO_ABOUT_SHA256_X86_64`, `CARGO_ABOUT_SHA256_AARCH64`), configured by `tools/r3v_about.toml` | sha256 of the musl release archives: x86_64 `3ad1e94ea1e63d69d1961f4fb15ccbbe9575d906111f96d2cb4dce6df48f71b4`, aarch64 `eb4d9ff6ebd2518152a8308729431a04b3836e71d2bd5ead7aea69f91a71162e` | 2026-12-23 |

## Release image

| Component | Version | Where pinned | Checksum or digest | Date |
|---|---|---|---|---|
| Web build stage (Node, pnpm) | `node:26.13.1-bookworm-slim`, pnpm 12.23.0 | `docker/Dockerfile` (`FROM`, `PNPM_VERSION`); same pins as the dev image | see Dev images | 2026-11-30 |
| Rust build stage | `rust:1.100.0-bookworm` | `docker/Dockerfile` (`FROM`); same pin as the dev image | see Dev images | 2026-11-30 |
| DuckDB (`libduckdb`, amd64 and arm64) | v2.0.1, asset `duckdb-shared-libs-linux-<arch>.tar.gz` | `docker/Dockerfile` (`DUCKDB_VERSION`, `DUCKDB_SHA256_AMD64`, `DUCKDB_SHA256_ARM64`); same assets as the dev image | see Dev images | 2026-11-30 |
| Runtime base image | `debian:12.15-slim` (Debian 12 "bookworm", same glibc as the Rust image) | `docker/Dockerfile` (`FROM` of stage `runtime`) | `sha256:e67eeead736ff7bbe258ef088bff683635c561b1fcfefad0806c1df4ab49ce0e` (multi arch index) | 2026-11-30 |
| PowerShell (runs `tests/run/run_ps1_test.ps1`) | 7.5.0 on Ubuntu 24.04, linux/amd64 only | `tests/run/run_ps1_test.ps1` (header comment, the `docker run` command): `mcr.microsoft.com/powershell:ubuntu-24.04@sha256:042240d57ec9e47e511033b92625a8d95875ee5860af3015992c248b58a8be81` | `sha256:042240d57ec9e47e511033b92625a8d95875ee5860af3015992c248b58a8be81` | 2026-11-30 |

## CI

| Component | Version | Where pinned | Checksum or digest | Date |
|---|---|---|---|---|
| actionlint (workflow linter, run by `./dev check`) | 1.7.12 (linux amd64 and arm64) | `docker/dev/rust.Dockerfile` (`ACTIONLINT_VERSION`, `ACTIONLINT_SHA256_AMD64`, `ACTIONLINT_SHA256_ARM64`) | sha256 of `actionlint_1.7.12_linux_amd64.tar.gz` `8aca8db96f1b94770f1b0d72b6dddcb1ebb8123cb3712530b08cc387b349a3d8`, of `actionlint_1.7.12_linux_arm64.tar.gz` `325e971b6ba9bfa504672e29be93c24981eeb1c07576d730e9f7c8805afff0c6` (the digests GitHub shows for the release assets) | 2026-11-30 |
| `actions/checkout` | v7.0.1 | `.github/workflows/ci.yml` (`uses:`, every job) | commit `3d3c42e5aac5ba805825da76410c181273ba90b1` | 2026-11-30 |
| `actions/upload-artifact` | v7.0.2 | `.github/workflows/ci.yml` (`uses:`, job `e2e`, Playwright results of a failed run) | commit `cf430e030ddbb5b0abf93d22962f4752f3646cd9` | 2026-12-09 |
| `docker/setup-qemu-action` | v4.4.0 | `.github/workflows/ci.yml` (job `image`) | commit `99012661954931238ded8c8b007157a8430204e1` | 2026-11-30 |
| `docker/setup-buildx-action` | v4.4.1 | `.github/workflows/ci.yml` (job `image`) | commit `f87e5991a6d7451dcb8d9637bfbc97413f497069` | 2026-11-30 |
| `docker/build-push-action` | v7.4.0 | `.github/workflows/ci.yml` (job `image`, three steps) | commit `c3c9e263c25d99ce0380d002d59b67737d91b0dc` | 2026-11-30 |
| PowerShell container (run.ps1 tests in job `check`) | 7.5.0 on Ubuntu 24.04, linux/amd64 | `.github/workflows/ci.yml` (job `check`); same pin as in the table "Release image" | `sha256:042240d57ec9e47e511033b92625a8d95875ee5860af3015992c248b58a8be81` | 2026-11-30 |
| Runner image | `ubuntu-latest` (not pinned: GitHub moves it; Docker, QEMU support and `git` come with it) | `.github/workflows/ci.yml` (`runs-on`) | none | 2026-11-30 |
| Playwright image (browsers of `./docker/e2e.sh` and the CI job `e2e`) | `mcr.microsoft.com/playwright:v1.65.2-noble` (Chromium, Firefox and WebKit of Playwright 1.65.2 on Ubuntu 24.04; same version as `@playwright/test`) | `docker/compose.e2e.yml` (service `playwright`) | `sha256:d25b33f3d4d72b7cdc149823ebe8ced8df5d9cd2ceb543cfc92e1bfac071d2e5` (multi arch index) | 2026-12-09 |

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
