# Development

How to build, test and run Rover Data Explorer (RDE) while developing it. Runtime settings of the
server are documented in `docs/configuration.md`; this page documents the dev settings.

## Requirements

- Docker with Compose v2 (`docker compose`), and `git` and `bash` on the host. Nothing else is
  installed on the host: no Rust, Node, pnpm or Python. Every build, test and lint command runs in
  the dev containers through `./dev`.
- 4 cores and 16 GB RAM (Docker Desktop: 8 GB); x86_64 or arm64.
- Windows: developers use WSL 2 and run `./dev` inside it (the Docker engine of Docker Desktop with
  WSL integration works). Users of the finished product use `run.ps1`, not `./dev`.

## `./dev` commands

`./dev` builds the two dev images on first use (a few minutes; `rde-dev-rust:latest` and
`rde-dev-node:latest`). To rebuild after a Dockerfile or version change run
`docker compose -f docker/compose.dev.yml build`.

| Command | What it runs |
|---|---|
| `./dev cargo <args>` | `cargo <args>` in service `rust`, working dir `/work/backend` |
| `./dev pnpm <args>` | `pnpm <args>` in service `node`, working dir `/work/frontend` |
| `./dev node <args>` | `node <args>` in service `node`, working dir `/work/frontend` |
| `./dev rde <args>` | `cargo run -q --release -p rde-cli --bin rde -- <args>` in `/work/backend` |
| `./dev rde-fixtures <args>` | `cargo run -q --release -p rde-fixtures -- <args>` in `/work/backend` |
| `./dev bash <args>` | `bash <args>` in service `rust`, working dir `/work` |
| `./dev check` | every check below; stops at the first failure and ends with `check: OK` |

The repository is mounted at `/work`. Containers run as the calling user
(`--user $(id -u):$(id -g)`, `HOME=/tmp/home`), so files they create in the repository belong to
you. `./dev` passes `-T` (no pseudo terminal) when its stdin is not a terminal, so it works in
pipes and CI.

### Git worktrees

In a linked git worktree the file `.git` points at `<main repo>/.git/worktrees/<name>` by absolute
host path, which does not exist inside the container, so git would fail there. `./dev` detects a
worktree (`git rev-parse --git-common-dir` differs from `<root>/.git`) and additionally mounts the
git common dir of the main repository at the same absolute path inside the container. Nothing to
configure.

In a worktree `./dev` also sets `CARGO_TARGET_DIR=/cargo-target/worktrees/<worktree dir name>`, so
parallel worktrees never share build output (they all mount their sources at `/work`, and one
worktree's build would otherwise replace the test binaries another one is running). Each such
directory holds a debug build (line tables only, see `[profile.dev]` in `backend/Cargo.toml`, a
few GB); after removing a worktree, delete its directory:
`docker run --rm -v rde-cargo-target:/t rde-dev-rust:latest rm -rf /t/worktrees/<name>`.

### Settings

| Setting | Where | Meaning | Default |
|---|---|---|---|
| `RDE_DEV_DATA=<absolute host dir>` | environment of `./dev` | Mounts that directory read only at `/data` in the container, for real recorder sessions outside the repository. RDE never writes to a data directory. | not mounted |
| `RDE_DRY_RUN=1` | environment of `./dev` | Prints the `docker compose run ...` command instead of running it (used by `tests/scripts/dev_test.sh`). | unset (run) |
| `CARGO_TARGET_DIR=/cargo-target` | `docker/compose.dev.yml`, service `rust` | Cargo build output lives in a named volume, not in the repository. | `/cargo-target` |
| `CARGO_HOME=/cargo-home` | `docker/compose.dev.yml`, service `rust` | Cargo home; its `registry` directory is a named volume. | `/cargo-home` |
| `pnpm_config_store_dir=/pnpm-store` | `docker/compose.dev.yml`, service `node` | pnpm store, a named volume. This is the environment name pnpm 12 reads for its `store-dir` setting (`PNPM_STORE_DIR` is not read). | `/pnpm-store` |
| `HOME=/tmp/home` | `docker/compose.dev.yml`, both services | Writable home directory for any uid. | `/tmp/home` |
| `CARGO_TERM_COLOR=auto` | `docker/compose.dev.yml`, service `rust` | Cargo colours output only on a terminal. | `auto` |
| `DUCKDB_LIB_DIR`, `DUCKDB_INCLUDE_DIR`, `LD_LIBRARY_PATH` | `docker/dev/rust.Dockerfile` | Where the prebuilt `libduckdb` lives (`/opt/duckdb/lib`, `/opt/duckdb/include`); the `duckdb` crate links against it instead of compiling DuckDB. | `/opt/duckdb/...` |
| Version args (`CARGO_WATCH_VERSION`, `DUCKDB_VERSION`, `DUCKDB_SHA256_AMD64`, `DUCKDB_SHA256_ARM64`, `ACTIONLINT_VERSION`, `ACTIONLINT_SHA256_AMD64`, `ACTIONLINT_SHA256_ARM64`, `PNPM_VERSION`) | `docker/dev/*.Dockerfile` | Pinned tool versions; see "Pinned versions" below. | see `docker/VERSIONS.md` |

### Named volumes

| Volume | Mounted at | Holds |
|---|---|---|
| `rde-cargo-target` | `/cargo-target` | cargo build output |
| `rde-cargo-registry` | `/cargo-home/registry` | downloaded crates |
| `rde-pnpm-store` | `/pnpm-store` | pnpm store |

The images create the mount points with mode 0777, so a new volume is writable by any uid. To start
from scratch (for example after a toolchain bump or a disk full) remove them:

```bash
docker volume rm rde-cargo-target rde-cargo-registry rde-pnpm-store
```

## `./dev check`

Runs in this order and stops at the first failing step. It ends with `check: OK`.

1. `scripts/check_paths.sh` (path rule)
2. `scripts/check_fixture_sizes.sh` (fixture size rule)
3. `scripts/check_prose.sh` (prose rule)
5. `shellcheck` over `dev`, `run.sh`, `docker/*.sh`, `docker/measure/*.sh`, `scripts/*.sh`, `tests/**/*.sh`, `fixtures/golden/tools/*.sh`, `tools/*.sh`
   (those that exist)
   `actionlint` over `.github/workflows` (skipped with `skip: .github/workflows missing` when it
   does not exist), see "CI"
6. If `backend/Cargo.toml` exists: `cargo fmt --all --check`,
   `cargo clippy --workspace --all-targets -- -D warnings`, `cargo test --workspace`; otherwise it
   prints `skip: backend/Cargo.toml missing`
7. If `frontend/package.json` exists: `pnpm install --frozen-lockfile`, `pnpm lint`,
   `pnpm typecheck`, `pnpm format:check`, `pnpm test`; otherwise it prints
   `skip: frontend/package.json missing`
8. Every `tests/scripts/*_test.sh` (tests of the scripts above, of `.gitattributes` and of `./dev`)
9. `tests/run/run_sh_test.sh` (tests of `run.sh` with a stub `docker`; the `run.ps1` test needs
   PowerShell and runs in CI, see "CI")

All steps run in the dev containers. To run only the script tests:
`./dev bash -c 'for t in tests/scripts/*_test.sh; do bash "$t" || exit 1; done'`.

## Repository rules checked by scripts

- **Fixture size rule** (`scripts/check_fixture_sizes.sh [--root DIR]`): no tracked file above
  2,000,000 bytes (MB means 1,000,000 bytes here) and tracked files under `fixtures/` together at
  most 20,000,000 bytes. "Tracked" means in the git index, so staged files count. Exceptions go
  into `scripts/size_allowlist.txt`: one repository relative path per line, `#` starts a comment,
  a line ending in `/` allows every file below that directory. Each line needs a comment saying
  why. The check reports `FILE TOO BIG: <path> (<bytes> > 2000000)` or
  `FIXTURES TOO BIG: <bytes> > 20000000`.
- **Path rule** (`scripts/check_paths.sh [--root DIR]`): no tracked path contains `:` `\` `*` `?`
  `"` `<` `>` `|`, and no path component ends in a dot or a space, so every checkout works on
  Windows. Committed session names replace `:` with `_`. The check reports `BAD PATH: <path>`.
- **Prose rule** (`scripts/check_prose.sh [--root DIR]`): no en dash, em dash or curly quotes
  (U+2013, U+2014, U+2018, U+2019, U+201C, U+201D) in `*.md`, `frontend/src/i18n/**/*.json`,
  `schemas/**/*.yaml` and `templates/*.json`. The check reports `<file>:<line>: <char name>`.
  Other characters such as the degree sign are fine.
- All three rule scripts exit 2 (and print `git ls-files failed`) when git cannot list the files,
  so a broken git never passes as a clean check.
- **Line endings** (`.gitattributes`): LF everywhere, `fixtures/**` is binary (byte exact, never
  converted), `*.ps1` keeps CRLF.

## Pinned versions

`docker/VERSIONS.md` lists every pinned version (both base images with digests, Rust toolchain,
DuckDB with the sha256 of both release assets, cargo-watch, pnpm) with the place it is pinned. A
task that pins a version adds its rows to the table of its area.

## Backend

The backend is one Cargo workspace in `backend/` (edition 2024, resolver 3, toolchain pinned in
`backend/rust-toolchain.toml`). External crates are pinned once in `[workspace.dependencies]` of
`backend/Cargo.toml`; crates write `foo.workspace = true`. DuckDB is linked from the prebuilt
`libduckdb` of the image (no `bundled` feature), `arrow` and `parquet` follow the major version of
the `duckdb` crate (one `arrow` in the tree: `./dev cargo tree -d -e normal --workspace`).

| Crate | Role |
|---|---|
| `rde-formats` | sources, stream decoders and record formats: the adapters for the recorder's file layout |
| `rde-schema` | the `.msg` parser, type registry and semantics (units, enums, roles) |
| `rde-model` | the normalized session model, flattening of value trees to tables, the `ViewSpec` types |
| `rde-ingest` | the ingest pipeline from a session source to the Parquet cache |
| `rde-voxels` | voxel replay, keyframes, level of detail and crop |
| `rde-query` | DuckDB queries: `ViewSpec` to SQL, downsampling, alignment, conditions |
| `rde-server` | the axum server: API and static files (binary `rde-server`) |
| `rde-cli` | the command line (binary `rde`): ingest, inspect, export |
| `rde-fixtures` | generator of synthetic recorder sessions (binary `rde-fixtures`) |

Commands:

```bash
./dev cargo build --workspace
./dev cargo test -p rde-server                 # tests of one crate: ./dev cargo test -p <crate>
./dev cargo test --workspace
./dev cargo run -q -p rde-server -- --version  # prints "rde-server <version> duckdb <version>"
./dev rde --version                            # release build of rde, prints "rde <version>"
```

ts-rs writes generated TypeScript types to `frontend/src/model/generated`; the path is set by
`TS_RS_EXPORT_DIR` in `backend/.cargo/config.toml`.

`GET /api/v1/health` answers `{"status":"ok","version":"<crate version>"}`; the other endpoints
are listed in [api.md](api.md). An unknown `/api/...` path answers 404 with
`{"error":{"code":"not_found","message":"..."}}`, a known API path called with another method
answers 405 with the code `method_not_allowed`. The server stops on SIGINT and SIGTERM: it closes
every events WebSocket first, so the stop does not wait for open browser tabs.

### Server settings

The server reads its settings (`RDE_BIND`, `RDE_STATIC_DIR` and the others) from the profile
defaults, the file `rde.toml` and environment variables; every key is documented in
[configuration.md](configuration.md). `RUST_LOG` sets the log filter of `tracing-subscriber`.

## rde CLI

`rde` (crate `rde-cli`) reads sessions without the server. In the dev container it has no
`RDE_CACHE_DIR` and no `/cache`, so pass `--cache-dir` and `--schemas ../schemas` (paths relative
to `backend/`, where `./dev rde` runs).

```bash
./dev rde inspect ../fixtures/generated/v3_basic/00000000000000000000_2026-11-29_10_00_00 --schemas ../schemas
./dev rde ingest <session> --cache-dir /tmp/rde-cache --schemas ../schemas
```

| Command | What it does |
|---|---|
| `rde inspect <session> [--json] [--schemas <dir>]` | Lists every file of a session (directory or `.tar.xz`) in storage order: role, whether the ingest reads it (`picked`), the detected record format, the record count and the warnings the ingest would report. Writes no cache. `--json` prints `{ source, entries, notes }`; `notes` holds warnings of the session as a whole (`old_format`). `--schemas` is accepted for symmetry with `rde ingest` and not used. |
| `rde ingest <session> [options]` | Reads the session into the cache. When the cache of this session and fingerprint is complete it prints `cache hit <key>` and does nothing else. Otherwise it prints one line per entry (format, records, warnings) and a summary, or with `--json` the `IngestReport`. Exit 0 on success, also with warnings; exit 1 with the error on stderr on failure. |

Options of `rde ingest`:

| Option | Meaning | Default |
|---|---|---|
| `--cache-dir <dir>` | Cache directory, created when missing. An unusable directory is an error that names the path and these two settings. | `$RDE_CACHE_DIR`, else `/cache` |
| `--schemas <dir>` | Schema directory: `msgs/` is read as the message registry, `semantics/` as the semantics. | `$RDE_SCHEMAS_DIR`, else `/usr/share/rde/schemas` |
| `--profile default\|small` | Resource profile; sets the defaults of the next two options to the values of `docs/configuration.md` ("Profiles"). | `default` |
| `--threads <n>` | Worker threads, 0 = all cores. | profile: `default` 0, `small` 2 |
| `--memory-mib <n>` | Memory budget of the ingest in MiB. | profile: `default` 4096, `small` 1024 |
| `--json` | Print the report as JSON (on a cache hit: the stored report). | off |

The timing thresholds are the defaults of `docs/configuration.md` (`timing.*`); the CLI has no
option for them. Logging uses `tracing-subscriber` with the filter in `RUST_LOG` (default `warn`,
to stderr): `RUST_LOG=info` shows, for an archive, the line `archive passes: <n>`.

## Frontend

React, TypeScript and Vite in `frontend/`, managed with pnpm (pinned in `frontend/package.json`
`packageManager`). Never run pnpm or node on the host; use `./dev pnpm ...`. Versions are listed in
`docker/VERSIONS.md` ("Frontend (Node packages)"). `node_modules` stays in `frontend/` of your
checkout (gitignored); the pnpm store is a named volume.

| Command | What it does |
|---|---|
| `./dev pnpm install` | installs the dependencies (`--frozen-lockfile` in `./dev check`) |
| `./dev pnpm dev` | Vite dev server with live reload; proxies `/api` (REST and WebSocket) to the backend. The command publishes no port and its default backend (`RDE_DEV_BACKEND=http://localhost:8080`) is the container itself, so it is not reachable from the browser: use `./run.sh dev`, which starts both services with ports published |
| `./dev pnpm build` | type checks, then builds to `frontend/dist` |
| `./dev pnpm lint` | ESLint (flat config `frontend/eslint.config.js`) |
| `./dev pnpm typecheck` | `tsc --noEmit` |
| `./dev pnpm format:check` | Prettier check (`frontend/.prettierrc.json`); `./dev pnpm prettier --write .` fixes |
| `./dev pnpm test` | Vitest (`vitest run`, jsdom, setup in `frontend/src/test/setup.ts`); one file: `./dev pnpm vitest run src/app/shell/route.test.ts` |

### Setting

| Setting | Where | Meaning | Default |
|---|---|---|---|
| `RDE_DEV_BACKEND=<url>` | environment of the Vite dev server (`frontend/vite.config.ts`) | Base URL of the RDE server that `/api` is proxied to, WebSocket included. | `http://localhost:8080` |

### End to end tests

`./docker/e2e.sh [spec]` runs the Playwright tests of `frontend/e2e/` in real browsers (Chromium
and Firefox) against the release image. It needs Docker on the host (it is not a `./dev check`
step, because the dev containers have no Docker socket; CI runs it in the job `e2e`). It runs
`./dev pnpm install --frozen-lockfile`, builds `docker/Dockerfile` as `rde:e2e`, starts the stack of
`docker/compose.e2e.yml` (project `rde-e2e`, no published port, so it does not clash with `./run.sh`
or `./run.sh dev`) and stops it again; the exit code is Playwright's. The app gets
the generated cases `drive_short_v3`, `m3_pose_gap`, `m3_v1_no_pose`, `voxels_basic`, `voxels_gap` and `rover_scene` as its read
only data folder ([fixtures.md](fixtures.md), "The e2e sessions"), the sample session, the
templates of the checkout and a fresh cache on a tmpfs. The tests start by removing the cache of
the session they use, so each browser starts from "not ingested". Failures leave a screenshot, the
page as an accessibility tree (`error-context.md`) and a trace in `frontend/test-results/`
(gitignored); the log of the app is printed. The server, the browsers (`timezoneId`) and both containers run in UTC
with the locale `en-US`, so times in the UI are the same on every machine.

The specs that need WebGPU (`r3v_wasm.spec.ts`, `scene3d_*.spec.ts`) run in a third project,
`chromium-webgpu`: the full headless Chromium with the software adapter SwiftShader and the flags
commented in `frontend/playwright.config.ts`. `chromium` and `firefox` ignore them, except
`scene3d_shell.spec.ts`.

```bash
./docker/e2e.sh                                  # every spec, both browsers
./docker/e2e.sh e2e/v01-debug-drive.spec.ts      # one file
./docker/e2e.sh --project firefox                # any Playwright argument
```

The browsers reach the app as `http://rde-app:8080` and the app allows that host
(`RDE_ALLOWED_HOSTS=rde-app`, decision 0017). The name is not `app`: `.app` is a top level domain on
the HSTS preload list of Chromium and Firefox, so both browsers turn `http://app:8080` into https.
Playwright `@playwright/test` (in `frontend/package.json`) and the image
`mcr.microsoft.com/playwright:v<version>-noble` must have the same version; both are pinned in
`docker/VERSIONS.md`.

| Setting | Where | Meaning | Default |
|---|---|---|---|
| `PLAYWRIGHT_BASE_URL=<url>` | environment of Playwright (`frontend/playwright.config.ts`), set in `docker/compose.e2e.yml` | Where the app answers. | `http://rde-app:8080` |
| `E2E_UID`, `E2E_GID` | environment of `docker/compose.e2e.yml`, set by `./docker/e2e.sh` | User and group the Playwright container runs as, so `frontend/test-results/` belongs to the caller. | `1000` |
| `CI` | environment of `docker/compose.e2e.yml` (GitHub Actions sets it) | Non empty: a `test.only` left in a spec fails the run. | empty |
| `GIT_REV` | environment of `docker/compose.e2e.yml`, set by `./docker/e2e.sh` | Commit written to the image label `rde.git_rev`. | `unknown` |
| `RDE_E2E_IMAGE` | environment of `docker/compose.e2e.yml` | Tag of the image that is built and run. Set it (and `COMPOSE_PROJECT_NAME`) when two checkouts run the tests at once. | `rde:e2e` |
| `RDE_E2E_5H=<dir>` | environment of `./docker/e2e.sh` | The `--out` directory of `rde-fixtures voxels-5h`. Adds `docker/compose.e2e-5h.yml`: the session at `/data/voxels_5h` and a cache on disk instead of the tmpfs. Without it `scene3d_memory_5h.spec.ts` is skipped and prints why ([measurements.md](measurements.md), "3D scene, 5 h synthetic"). | not set |
| `RDE_E2E_5H_CACHE=<dir>` | environment of `./docker/e2e.sh` | The cache of that run. It is kept, so a second run ingests nothing; delete it when done. | `<RDE_E2E_5H>-cache` |

### Translations and the literal string rule

Every UI string comes from the English catalog through `react-i18next`
(`const { t } = useTranslation()`, then `t("area.key")`). Keys are `<area>.<key>`, nested in the
JSON by their dots. The catalog is `frontend/src/i18n/en.json` deep merged with every area file
`frontend/src/i18n/en/<area>.json`, whose single top key is the file name
(`frontend/src/i18n/catalog.ts`); a key defined twice is an error. Each feature keeps its strings in
its own area file, so parallel work never edits the same catalog file. To add a string:

1. Add the key under its area in the area file (plain characters only; `./dev check` rejects en
   dash, em dash and curly quotes). Variables use `{{name}}` and are passed as
   `t("app.serverVersion", { version })`.
2. Use it with a string literal key: `t("area.key")`. The catalog test finds keys by this pattern,
   fails for a key missing from the catalog and for a key that no source file uses. Keys reached
   through a code or an id are exempt from the unused check: `errors.<code>`,
   `sessions.warning.<code>`, `topics.note.<code>` (texts of backend codes), the help topics
   (`helpKeys` of `src/help/topics.ts`) and the shortcut names (`SHORTCUTS` of
   `src/app/keyboard.ts`).

The ESLint rule `i18next/no-literal-string` (mode `jsx-only`: text and attributes in JSX) is an
error in `src/**/*.tsx`, so a literal string in a component fails `./dev pnpm lint` and
`./dev check`. The reason is that every string must be translatable and reviewable in one place.
Literals that are not UI text pass: a prop typed as a union of string literals (`icon="close"`,
`topic="panel.datatree"`; the rule reads the type, so this block of `eslint.config.js` lints with
type information through `projectService`). A prop that takes an i18n key gets it through
`i18nKey.t("area.key")`; a bare text that looks like a key is refused, it would be shown as it is.
Test files (`*.test.tsx`) and `src/model/generated/**` are exempt. The rule has its
own test, `frontend/tests/lint/literal-string.test.ts`, with fixtures in
`frontend/tests/lint/fixtures` (ignored by the normal lint).

### Theme

Colours are CSS variables on `:root` in `frontend/src/app/theme.css` (`--rde-accent`, `--rde-panel`,
`--rde-bg`, `--rde-text`, `--rde-border`, `--rde-error`, `--rde-warn`, categorical `--rde-c1` to
`--rde-c8`, `--rde-font-mono`). Components use the variables, not raw colours. A test keeps each
categorical colour at 3:1 contrast or better on `--rde-bg`.

## Run in dev mode

`./run.sh dev` starts two containers from `docker/compose.dev.yml` and opens
`http://localhost:5173`:

- `backend-dev` (the rust dev image): `cargo watch -x 'run -p rde-server'` in `/work/backend`.
  Every change under `backend/` rebuilds and restarts the server (the log shows `Running`).
- `web-dev` (the node dev image): `pnpm install --frozen-lockfile`, then `pnpm dev`, the Vite dev
  server with hot reload. It proxies `/api` to `http://backend-dev:8080`, so the UI on port 5173
  talks to your live server. Editing a file under `frontend/src` updates the page without a reload.

Both containers run as you with the repository mounted at `/work`, so `node_modules` and the cache
folder belong to you. The first start installs packages and compiles the server (a few minutes);
follow it with `./run.sh logs dev`. Stop with `./run.sh stop`; run `./dev ...` commands next to it
as usual (they share the cargo and pnpm volumes). `./run.sh dev` stops with exit code 4 when port
8080 (or `RDE_PORT`) or 5173 is taken.

The data and cache folders are resolved and created exactly as for `./run.sh` (see
[configuration.md](configuration.md): `RDE_DATA_DIR` default `~/rover_data`, read only at `/data`;
`RDE_CACHE_DIR` default `./.rde_cache`, writable at `/cache`). `RDE_DEV_DATA` is only for `./dev`
commands, not for dev mode.

| Setting | Where | Meaning | Default |
|---|---|---|---|
| `RDE_DATA_DIR`, `RDE_CACHE_DIR`, `RDE_PORT`, `RDE_UID`, `RDE_GID` | environment of `./run.sh dev` | Host folders, the host port of the API (`127.0.0.1:RDE_PORT` to `backend-dev`) and your user and group id; set by the script (see [configuration.md](configuration.md)). `docker/compose.dev.yml` defaults (`/nonexistent` folders, ids 1000) only keep `./dev` working, since compose reads every service. | set by the script |
| `RDE_BIND=0.0.0.0:8080` | `backend-dev` environment | The server listens on all interfaces of its container so Vite can reach it. | `0.0.0.0:8080` |
| `RDE_DATA_DIR=/data`, `RDE_CACHE_DIR=/cache` | `backend-dev` environment | Where the two mounts are inside the container. | `/data`, `/cache` |
| `RDE_SCHEMAS_DIR=/work/schemas`, `RDE_TEMPLATES_DIR=/work/templates`, `RDE_SAMPLE_DIR=/work/fixtures/sample` | `backend-dev` environment | Message definitions, view templates and the sample session of the working tree. `RDE_SCHEMAS_DIR` and `RDE_SAMPLE_DIR` are config keys; the server ignores `RDE_TEMPLATES_DIR` until M2.7 turns it into one. | as shown |
| `RDE_DEV_BACKEND=http://backend-dev:8080` | `web-dev` environment | Where Vite proxies `/api` to (see "Setting" under Frontend). | as shown |
| ports `127.0.0.1:5173` and `127.0.0.1:RDE_PORT` | `docker/compose.dev.yml` | Published on this machine only. | 5173, 8080 |

## CI

`.github/workflows/ci.yml` runs on every push to `main` and every pull request that targets `main`
(a newer push to the same branch cancels the older run). The repository has no GitHub remote yet,
so the workflow has only been linted locally (`./dev check` runs actionlint); it starts running
once the repository is pushed to GitHub. Every action is pinned by commit SHA, the pins are in
`docker/VERSIONS.md` (table "CI"). Jobs only read the repository (`permissions: contents: read`).

| Job | What it proves | Run the same locally |
|---|---|---|
| `check` | `./dev check` passes (all rules, lints, type checks and tests of the section above, including `tests/run/run_sh_test.sh`), and `tests/run/run_ps1_test.ps1` passes in the pinned PowerShell container. | `./dev check`; the PowerShell test with the command in the header of `tests/run/run_ps1_test.ps1` (it needs `docker`, so it cannot be a `./dev check` step) |
| `image` | `docker/Dockerfile` builds for `linux/amd64` and `linux/arm64`; the amd64 image started with `--network none --tmpfs /cache` answers `/api/v1/health` and serves the UI; `rde-server --version` runs in the arm64 image and the arm64 image answers `/api/v1/health` under QEMU (no binary links `libduckdb` yet, so the arm64 `libduckdb` is proven from task M1.15 on, when `rde-server` first links duckdb; a local arm64 run needs no arm64 machine, only QEMU binfmt). | `docker build -f docker/Dockerfile -t rde:local .` and `./run.sh`; an arm64 build or run needs QEMU binfmt on the host |
| `e2e` | `./docker/e2e.sh` passes: the Playwright tests of `frontend/e2e/` in Chromium and Firefox against the release image with generated fixtures (section "End to end tests"). A failed run keeps `frontend/test-results/` (screenshots, traces) as the artifact `e2e-test-results` for 14 days. | `./docker/e2e.sh` |
| `bindings` | The TypeScript types in `frontend/src/model/generated` are what `./dev cargo test -p rde-model export_bindings` generates: no changed file (`git diff --exit-code`) and no new untracked file (`git status --porcelain` is empty). It turns on by itself when `backend/crates/rde-model/src/api.rs` exists (task M1.8); before that its steps are skipped and the job is green. | `./dev cargo test -p rde-model export_bindings`, then `git status --short frontend/src/model/generated` shows nothing |

The `image` job builds with `docker/build-push-action` (the `docker buildx build` command with the
GitHub Actions cache token handed to buildx, which a plain `run:` step cannot do): once for both
platforms (fills the cache, nothing is pushed), then once per platform with `load: true` from the
cache, for the smoke test. The Rust stage cross compiles, but the runtime stage runs `apt-get` and
`ldconfig` for the target CPU, so building and running the arm64 image both need QEMU. The smoke
containers get `--tmpfs /cache`, because the server writes its cache there (the compose file mounts
the host cache folder at that place).

### Workflow linting

`./dev check` runs `actionlint` (step "actionlint") when `.github/workflows` exists; actionlint
runs `shellcheck` on every `run:` block. The binary is installed in the rust dev image
(`docker/dev/rust.Dockerfile`, version and sha256 pinned there and in `docker/VERSIONS.md`), because
the dev container has no Docker socket and so cannot start the `rhysd/actionlint` image. To lint
only the workflows: `./dev bash -c actionlint`. After a version bump rebuild the image:
`docker compose -f docker/compose.dev.yml build rust`.

| Setting | Where | Meaning | Default |
|---|---|---|---|
| `ACTIONLINT_VERSION`, `ACTIONLINT_SHA256_AMD64`, `ACTIONLINT_SHA256_ARM64` | `docker/dev/rust.Dockerfile` (build args) | Version of the actionlint release and the sha256 of its linux archive per CPU, checked at image build. | see `docker/VERSIONS.md` |
| `HEALTH_TIMEOUT=180` | step "Smoke test ..." of job `image` in `ci.yml` (`env`) | Seconds to wait until a container reports healthy; generous because the arm64 image runs under QEMU. | `180` |
| `timeout-minutes` (60, 90, 45) | jobs `check`, `image`, `bindings` | Hard stop of a stuck job; sized for a cold cache. | as shown |
| `cache-from` / `cache-to: type=gha,scope=rde-image` | job `image` | Docker layer cache in the GitHub Actions cache, one scope for both platforms; `mode=max` also keeps the intermediate build stages. | as shown |
