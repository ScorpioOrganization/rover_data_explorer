# Configuration

Settings of Rover Data Explorer (RDE) when it runs from the release image (`./run.sh` or
`./run.ps1`). Settings of the development environment (`./dev`, dev mode) are in
[development.md](development.md).

Precedence, lowest to highest: **profile defaults < `rde.toml` < environment variables**. The
server reads the profile (`RDE_PROFILE`, else the file, else `default`), applies the defaults of
that profile, then the file, then the environment. An invalid value (or an unknown key in the file)
stops the server at start with a message that names the key. Every key of "`rde.toml`" below has
the environment variable `RDE_<KEY>`; a `.` in the key becomes `__`, for example
`RDE_TIMING__PERIODIC_HOLD_FACTOR`. Other `RDE_*` variables are ignored by the server.

## Run script variables (on your machine)

Set them in the shell that starts the script, for example `RDE_PORT=9000 ./run.sh` (Windows:
`$env:RDE_PORT = 9000; powershell -ExecutionPolicy Bypass -File .\run.ps1`).

### Windows: execution policy and downloaded ZIP files

The default PowerShell execution policy of Windows 10 and 11 clients (`Restricted`) refuses to run
any script, so a plain `./run.ps1` fails with "running scripts is disabled on this system". Start the
script with the policy bypassed for this one call, from the repository folder:

```powershell
powershell -ExecutionPolicy Bypass -File .\run.ps1 [start|demo|dev|stop|logs]
```

Files from a ZIP download carry the "downloaded from the internet" mark (Mark of the Web), which
even the `RemoteSigned` policy blocks. Remove the mark once after unpacking the ZIP:

```powershell
Get-ChildItem -Recurse . | Unblock-File
```

A `git clone` does not set the mark. Everywhere below, `./run.ps1` stands for the call above.

| Variable | Meaning | Default |
|---|---|---|
| `RDE_DATA_DIR` | Folder with the recorder sessions (rover_data_manager output). Not used by `demo`. Mounted read only at `/data`; RDE never writes there. A relative path is relative to where you start the script. The script creates the folder when it is missing and says so. | `~/rover_data` |
| `RDE_CACHE_DIR` | Folder for RDE's own cache (converted data, indexes); the only place RDE writes. Not used by `demo` (it uses `.rde_demo/cache`). Created by the script as you, so the files belong to you. A relative path is relative to where you start the script. It also holds your saved workspaces, and deleting it deletes them: the converted data is made again from the sessions, the workspaces are not. To free space keep `sessions/<key>/workspaces/`, or save each workspace first with Export menu, "Export workspace (JSON)". | `./.rde_cache` (in the repository) |
| `RDE_PORT` | Port on your machine. | `8080` |
| `RDE_PUBLISH_ADDRESS` | Address of your machine the port is published on: an IPv4 address, or IPv6 in brackets (`[::]`). With the default other machines cannot reach RDE. **RDE has no login: publishing it on another address shows every session to whoever reaches it.** Another machine also needs its name for you in `allowed_hosts` (see "Https"). | `127.0.0.1` |
| `RDE_ALLOWED_HOSTS` | Host names and addresses the server accepts in the `Host` header besides `localhost`, comma separated (`rde.lan,192.0.2.20`); the key `allowed_hosts`. Set, even to nothing, it **replaces** the list of `rde.toml`, it does not add to it. With https a changed list makes a new self signed certificate, so the browsers warn again. The script never adds an address itself. | unset (`rde.toml` decides) |
| `RDE_HTTPS` | `1`: serve https instead of http (it sets `RDE_TLS__ENABLED=true`) and open `https://localhost:<port>`. See "Https". | unset (http) |
| `RDE_PROFILE` | Resource profile, `default` or `small` (see "Profiles"). Use `small` on a Raspberry Pi. | `default` |
| `RDE_NO_BROWSER` | `1`: do not open a browser after the start. | unset (open it) |
| `RDE_DRY_RUN` | `1`: print the docker commands the script would run and run nothing (no folders are created either). | unset (run) |
| `RDE_HEALTH_TIMEOUT` | Seconds to wait for the server to answer its health check before the script gives up (exit code 5). Raise it on a slow machine. | `60` |

The script passes `RDE_UID` and `RDE_GID` (your user and group id, from `id`; on Windows `1000`,
Docker Desktop handles ownership there) and `GIT_REV` (the commit of the checkout, stored as the
image label `rde.git_rev`) to Docker Compose. You do not set them.

### Commands and exit codes

`./run.sh [start|demo|dev|stop|logs]` and `./run.ps1 [start|demo|dev|stop|logs]`, default `start`:

| Command | What it does |
|---|---|
| `start` | Builds the image `rde:local` when it is missing or was built from another commit than the checkout's `HEAD` (uncommitted edits are not detected: run `./run.sh stop` and `docker image rm rde:local` first), starts it, waits until it is healthy, prints `Rover Data Explorer is running at http://localhost:<port>` and opens it. Running it again while RDE runs just reprints the address. |
| `demo` | Starts like `start`, but with demo data, so you can try RDE without your own sessions. It rebuilds the folder `.rde_demo/data` in the repository from the fixtures on every call (the old content is deleted first, so never edit it) and mounts it as the data folder, with `.rde_demo/cache` as the cache, so demo conversions never mix with the cache of your real data. The data are the synthetic sample session (`fixtures/sample`, 20 minutes, v3), the three trimmed real sessions of `fixtures/real/local-v1` (v1 and header only) and, when the checkout has it, `fixtures/generated/drive_short_v3`. All sessions start as not ingested. `RDE_DATA_DIR` and `RDE_CACHE_DIR` are ignored (the script says so); `RDE_PORT`, `RDE_PROFILE`, `RDE_NO_BROWSER`, `RDE_DRY_RUN` and `RDE_HEALTH_TIMEOUT` work as for `start`, and a dry run only prints the copy commands. `stop` and `logs` are the same. Running `start` afterwards replaces the demo container with one on your data. |
| `dev` | Dev mode: Vite with live reload on `http://localhost:5173` plus the server restarted by `cargo watch` (see [development.md](development.md)). |
| `stop` | Stops and removes the RDE container and the dev services. The cache and data folders are left alone. |
| `logs` | Follows the server log; `logs dev` follows the dev services. |

| Exit code | Meaning |
|---|---|
| 0 | Done |
| 1 | Unknown command or an invalid setting (for example `RDE_PORT` or `RDE_HEALTH_TIMEOUT` is not a number) |
| 2 | Docker (or Docker Compose v2) is not installed |
| 3 | Docker is installed but its daemon is not running |
| 4 | The port is already in use; set `RDE_PORT` to another one |
| 5 | The server did not become healthy within `RDE_HEALTH_TIMEOUT` seconds (the script prints the last log lines and stops it) |

A script that exits with 1 to 4 has started nothing.

### Docker engines

Docker Engine on Linux and Docker Desktop (Windows, macOS) are supported. **Rootless Docker and
Podman are not supported**: with user namespaces the user id the container runs as (`RDE_UID`) maps
to a sub user id on the host, which cannot write the cache folder of the caller, so RDE fails as soon
as it needs to write its cache (from milestone M1 on).

## Server variables (inside the container)

Set by `docker/compose.yml` (and as defaults in the image); you normally do not change them. Each
is the environment variable of a key in "`rde.toml`" (the table there lists all of them), except
`RDE_CONFIG` and `RUST_LOG`.

The run scripts pass only the variables of "Run script variables" on to the container (`RDE_HTTPS`
as `RDE_TLS__ENABLED`). Any other
server variable set in your shell, for example `RDE_INGEST_THREADS=2 ./run.sh`, has no effect;
see "Changing a key" below.

| Variable | Meaning | Value in the image |
|---|---|---|
| `RDE_DATA_DIR` | Where the sessions are mounted. | `/data` |
| `RDE_CACHE_DIR` | Where the cache is mounted. | `/cache` |
| `RDE_BIND` | Address and port the server listens on. Outside Docker the default is `127.0.0.1:8080`. | `0.0.0.0:8080` |
| `RDE_CONFIG` | Path of the config file. | `/etc/rde/rde.toml` |
| `RDE_PROFILE` | Resource profile, from the run script variable of the same name. The image does not set it; the compose file does, and the server default is `default`. | not set in the image |
| `RDE_STATIC_DIR` | Folder with the built web UI. | `/usr/share/rde/web` |
| `RDE_SCHEMAS_DIR` | Folder with the message definitions. | not set in the image; the server default is `/usr/share/rde/schemas` |
| `RDE_SAMPLE_DIR` | Folder with the sample session. Its sessions are listed after those of `data_dir`, marked `is_sample`; they are ingested into the cache like any other. A missing or empty folder hides it. | not set in the image; the server default is `/usr/share/rde/sample` |
| `RDE_TEMPLATES_DIR` | Folder with the workspace templates. | not set in the image; the server default is `/usr/share/rde/templates` |
| `RUST_LOG` | Log filter, for example `debug` or `rde_server=debug`. | `info` |

The image also contains `/usr/share/rde/schemas` (message definitions), `/usr/share/rde/templates`
(view templates), `/usr/share/rde/sample` (the synthetic sample session of the tutorial, one
`.tar.xz` archive, see [fixtures](fixtures.md#the-sample-session)), `/usr/local/bin/rde-server`,
`/usr/local/bin/rde` (command line) and `/usr/local/lib/libduckdb.so`. It needs no network at
runtime. The config key `sample_dir` (default `/usr/share/rde/sample`) tells the server where the
sample is.

The image sets `HOME=/tmp` and the working directory `/tmp`, and creates `/data` and a world
writable `/cache` (mode 1777), so the server also works for any user id (`docker run --user ...`)
and without the compose file. A plain `docker run rde:local` keeps the cache inside the container;
add `-v <folder>:/cache` to keep it, or `--tmpfs /cache` for a throwaway one.

## `rde.toml`

`docker/rde.toml` is installed as `/etc/rde/rde.toml` and read by the server at start. Every line
of it is a comment with the default and a description; remove the `#` to change a value. The path
comes from `RDE_CONFIG` (default `/etc/rde/rde.toml`): a missing default file is fine (the defaults
apply), a missing file named by `RDE_CONFIG` is an error. Keys in a section are written in the file
under `[query]`, `[timing]`, `[voxels]` or `[tls]` (the section line is commented out too).

### Changing a key

The file is part of the image, so a change needs a new image:

1. Edit `docker/rde.toml`: remove the `#` of the key, and of its `[query]`, `[timing]`, `[voxels]` or `[tls]` line.
2. Remove the old image and start again, with the variables you always use (`RDE_DATA_DIR`, ...).
   The start script does not notice an edit that is not committed, but it builds a missing image:

```bash
./run.sh stop
docker image rm rde:local
./run.sh
```

The build reuses the unchanged parts, so it is short. The cache and your saved workspaces stay.

### Keys

| Key | Environment variable | Default | `small` profile | Meaning |
|---|---|---|---|---|
| `profile` | `RDE_PROFILE` | `"default"` | `"small"` | Resource profile, `default` or `small` (see "Profiles"). |
| `data_dir` | `RDE_DATA_DIR` | `"/data"` | same | Folder with the recorder sessions, read only. |
| `cache_dir` | `RDE_CACHE_DIR` | `"/cache"` | same | Folder for RDE's own cache; the only place RDE writes. |
| `bind` | `RDE_BIND` | `"127.0.0.1:8080"` | same | Address and port to listen on. The image sets `0.0.0.0:8080`. |
| `static_dir` | `RDE_STATIC_DIR` | `"/usr/share/rde/web"` | same | Folder with the built web UI (`index.html` and `assets/`). A path that is not a file there gets `index.html`, so client side routes work. A missing folder means API only (the server logs a warning and the root path answers a JSON 404). |
| `schemas_dir` | `RDE_SCHEMAS_DIR` | `"/usr/share/rde/schemas"` | same | Folder with the message definitions. |
| `sample_dir` | `RDE_SAMPLE_DIR` | `"/usr/share/rde/sample"` | same | Folder with the sample session. |
| `max_parallel_ingests` | `RDE_MAX_PARALLEL_INGESTS` | `2` | `1` | How many sessions are converted at the same time. At least 1. |
| `ingest_memory_budget_mib` | `RDE_INGEST_MEMORY_BUDGET_MIB` | `4096` | `1024` | Memory budget of the conversion of a session, in MiB. At least 64. |
| `ingest_threads` | `RDE_INGEST_THREADS` | `0` | `2` | Threads used by one conversion; 0 means all cores. |
| `query.max_points_per_series` | `RDE_QUERY__MAX_POINTS_PER_SERIES` | `5000` | `2000` | Most points one series returns for a plot; more are downsampled. |
| `query.max_table_rows` | `RDE_QUERY__MAX_TABLE_ROWS` | `100000` | `20000` | Most rows a table view receives (and most markers of one Events marker lane); more are cut and the view says "truncated". At least 1. |
| `query.max_points_2d` | `RDE_QUERY__MAX_POINTS_2D` | `20000` | `5000` | Most points of one Map 2D or Scatter layer, or of the pose track of the 3D scene, sent to the browser; more are thinned out. At least 1. |
| `query.max_bins` | `RDE_QUERY__MAX_BINS` | `20000` | `5000` | Most cells of a heatmap or bars of a histogram in one result; when there would be more, the bins are made wider until they fit. At least 1. |
| `query.duckdb_threads` | `RDE_QUERY__DUCKDB_THREADS` | `0` | `2` | Threads of the query engine (DuckDB) per open session; 0 means the number of cores, at most 4. |
| `query.duckdb_memory_limit_mib` | `RDE_QUERY__DUCKDB_MEMORY_LIMIT_MIB` | `2048` | `768` | Memory limit of the query engine per open session, in MiB; above it the engine spills to `<cache_dir>/tmp/duckdb`. At least 64. |
| `query.pool_size` | `RDE_QUERY__POOL_SIZE` | `4` | `2` | How many queries of one session run at the same time (query connections per open session); the others wait. Also how many voxel requests (all sessions together) read a voxel cache at the same time. At least 1. |
| `query.max_open_sessions` | `RDE_QUERY__MAX_OPEN_SESSIONS` | `8` | `3` | How many sessions keep their query engine open at the same time; opening one more closes the one used longest ago, which opens again on its next query. Each open session can use up to `query.duckdb_memory_limit_mib`. At least 1. |
| `templates_dir` | `RDE_TEMPLATES_DIR` | `"/usr/share/rde/templates"` | same | Folder with the workspace templates (`*.json`) that `GET /api/v1/templates` returns, sorted by file name. Read on every request; a file that is not a valid workspace is left out with a log warning, a missing folder means no templates. `./run.sh dev` sets `RDE_TEMPLATES_DIR=/work/templates` (the working tree). |
| `timing.periodic_hold_factor` | `RDE_TIMING__PERIODIC_HOLD_FACTOR` | `2.5` | same | A periodic topic holds its last value for this many times its median interval. Above 1. |
| `timing.on_change_cv` | `RDE_TIMING__ON_CHANGE_CV` | `1.0` | same | A topic whose coefficient of variation of the intervals is above this is "on change". Above 0. |
| `timing.outlier_factor` | `RDE_TIMING__OUTLIER_FACTOR` | `10.0` | same | Intervals longer than this many times the median are left out of that coefficient of variation. Above 1. Changing a `timing.*` value makes every cache stale: click Ingest once per session to open it again (saved workspaces are kept); `rde ingest` always uses the default values. |
| `voxels.keyframe_period_s` | `RDE_VOXELS__KEYFRAME_PERIOD_S` | `120.0` | same | Longest time between keyframes of the voxel map inside a stretch of valid history, in seconds. Above 0. |
| `voxels.keyframe_changed_blocks` | `RDE_VOXELS__KEYFRAME_CHANGED_BLOCKS` | `300000` | same | A keyframe is also written after this many changed voxel blocks since the last one. At least 1. |
| `voxels.lod_levels` | `RDE_VOXELS__LOD_LEVELS` | `[0.02, 0.08, 0.32]` | same | Voxel edge lengths of the levels of detail, in meters, ascending; the first one is the resolution the map is recorded at. At least one, all above 0. |
| `voxels.coverage_cell_m` | `RDE_VOXELS__COVERAGE_CELL_M` | `0.5` | same | Edge of a ground cell of the voxel coverage table, in meters. Above 0. The template "Blind spots" (`templates/blind_spots.json`) assumes 0.5: with another value set the two bin widths and the title in it to match, else its cells add up several ground cells or leave gaps. Changing a `voxels.*` value (other than `voxels.max_delta_bytes`) makes the cache of every session with a voxel entry stale; `rde ingest` always uses the default values. |
| `voxels.max_delta_bytes` | `RDE_VOXELS__MAX_DELTA_BYTES` | `67108864` (64 MiB) | `16777216` (16 MiB) | Most bytes of one answer of the voxel deltas endpoint; a longer range is cut and the browser asks for the rest. At least 1048576. A limit of the server only: changing it makes no cache stale. |
| `allowed_hosts` | `RDE_ALLOWED_HOSTS` | `[]` | same | Extra host names the Host header check accepts, besides `localhost`, `127.0.0.1` and `[::1]`, which are always accepted (protection against DNS rebinding). Host names or IP addresses only: no port, scheme, `/` or whitespace. An IPv6 address goes in brackets, as in the Host header (`[fd00::5]`); a bare one is refused. |
| `tls.enabled` | `RDE_TLS__ENABLED` | `false` | same | Serve https instead of http on `bind`; the port then answers https only (see "Https"). |
| `tls.cert_file` | `RDE_TLS__CERT_FILE` | `""` | same | PEM certificate chain, the certificate of the server first. Empty: a self signed certificate. |
| `tls.key_file` | `RDE_TLS__KEY_FILE` | `""` | same | PEM private key of `tls.cert_file`, without a passphrase. Set both or none. |

A key that holds a list takes it comma separated in the environment, for example
`RDE_VOXELS__LOD_LEVELS=0.02,0.08,0.32`.

`allowed_hosts` is a list in the file (`allowed_hosts = ["app", "rde.lan"]`); in the environment it
is comma separated (`RDE_ALLOWED_HOSTS=app,rde.lan`), an empty value is the empty list and an item
with whitespace is invalid. An invalid value stops the server at start.

## Https

Off by default. A browser offers WebGPU, which the 3D view needs, only over https or on
`localhost`, so https is for opening RDE from another machine; on the machine RDE runs on, and
through an ssh tunnel, plain http is enough (decision [0018](decisions/0018-optional-https.md)).

```bash
RDE_HTTPS=1 ./run.sh        # https://localhost:8080
```

`RDE_HTTPS=1` decides the address the script prints. When you turn https on with `tls.enabled` in
`rde.toml` instead, the server speaks https, but the script still prints `http://`: open
`https://` yourself.

With https on the port answers https only, and offers HTTP/1.1. The image's health check
(`rde-server healthcheck`) follows the setting. Dev mode (`./run.sh dev`) is always plain http.

Without https the port also accepts HTTP/2 with prior knowledge (h2c), besides HTTP/1.1: the https
server library turns on HTTP/2 support for the whole build. Browsers do not use it over plain http.

### The certificate

Without `tls.cert_file` and `tls.key_file` the server makes a self signed certificate at the first
start and keeps it in `<cache_dir>/tls/` (`cert.pem`, `key.pem` readable by you only, and
`meta.json`). Later starts use it again, so the exception you make in a browser stays. It is made
for `localhost`, `127.0.0.1`, `::1` and every `allowed_hosts` item, is valid for 825 days (the
longest Apple platforms accept), and is made again when that list changed, it has expired, or the
clock is before its start (it was made while the clock was ahead);
deleting the folder also makes a new one. The browser then warns once more.

The browser warns about a self signed certificate. Before you accept it, compare the SHA-256
fingerprint it shows with the one in the server log (`./run.sh logs`):

```text
https: certificate SHA-256 fingerprint AB:CD:...
```

For your own certificate set both `tls.cert_file` (PEM chain) and `tls.key_file` (PEM, without a
passphrase) to paths inside the container, for example files in a folder of your own in the cache
folder (`/cache/my-certificate/`). Not in `/cache/tls/`: that folder belongs to RDE, which
overwrites the files there when it makes its own certificate. A file that cannot be read stops the server at start with the name of the key.
It is read at start only: restart after you renew it.

### From another machine

https is not a login. Whoever reaches the port sees every session, so do this only in a network
you trust.

1. Start with the name or address the other machine will use in `RDE_ALLOWED_HOSTS`:
   `RDE_HTTPS=1 RDE_PUBLISH_ADDRESS=0.0.0.0 RDE_ALLOWED_HOSTS=192.0.2.20 ./run.sh`.
   Without it the server answers `403 forbidden_host`.
2. Open `https://192.0.2.20:8080` on the other machine and accept the certificate.

Give the same `RDE_ALLOWED_HOSTS` at every start: a start with another list, or without it, makes
a new certificate. To keep the list in the image set `allowed_hosts` in `docker/rde.toml` instead
("Changing a key").

### What was checked in browsers

2026-12-25, automated only: the Playwright builds of Chromium 159.0.8154.6 and Firefox 159.0,
headless on Linux in a container without a GPU, opening the server by a name that is not
`localhost` on a Docker network.

| | Chromium build | Firefox build |
|---|---|---|
| Self signed certificate not accepted | refused (`ERR_CERT_AUTHORITY_INVALID`) | refused (`SSL_ERROR_UNKNOWN`) |
| https with the certificate errors ignored: `window.isSecureContext` | `true` | `true` |
| `navigator.gpu` | exists, no adapter (no GPU in the container) | missing in this build |
| Ingest progress over `wss` | arrives | arrives |
| Plain http by the same name (for comparison): `isSecureContext`, `navigator.gpu` | `false`, missing | `false`, missing |

"Errors ignored" is a setting of the test tool, not the click on the warning page. Not checked: an
installed Chrome or Firefox on a second machine, accepting the certificate by hand, the 3D view on
a GPU over https, Edge and Safari.

## Profiles

A profile bundles resource limits. `default` suits 4 cores and 16 GB RAM or more; `small` is for a
Raspberry Pi 5 with 8 GB (server only). The profile is chosen by `RDE_PROFILE` or `profile` in the
file; keys set in the file or the environment override the profile's values.

| Key | `default` | `small` | Meaning |
|---|---|---|---|
| `ingest_memory_budget_mib` | 4096 | 1024 | Memory budget of conversion (ingest) of a session, in MiB. |
| `max_parallel_ingests` | 2 | 1 | How many sessions are converted at the same time. |
| `ingest_threads` | 0 | 2 | Threads used by one conversion; 0 means all cores. |
| `query.max_points_per_series` | 5000 | 2000 | Most points one series returns for a plot; more are downsampled. |
| `query.max_table_rows` | 100000 | 20000 | Most rows a table view receives. |
| `query.max_points_2d` | 20000 | 5000 | Most points of one Map 2D or Scatter layer and of the 3D pose track. |
| `query.max_bins` | 20000 | 5000 | Most cells or bars of one binned result; the bins grow to fit. |
| `query.duckdb_threads` | 0 | 2 | Query engine threads per open session; 0 means the number of cores, at most 4. |
| `query.duckdb_memory_limit_mib` | 2048 | 768 | Query engine memory limit per open session, in MiB. |
| `query.pool_size` | 4 | 2 | Queries of one session that run at the same time. |
| `query.max_open_sessions` | 8 | 3 | Sessions whose query engine stays open; the oldest closes first. |

## Compose settings (`docker/compose.yml`)

Every line has a comment in the file; this is the summary.

| Setting | Meaning |
|---|---|
| `image: rde:local`, `container_name: rde` | The built image and a fixed container name (the scripts inspect its health). |
| `build.args.GIT_REV` | The commit the image is built from; becomes the label `rde.git_rev`. |
| `user: RDE_UID:RDE_GID` | The container runs as you, so cache files belong to you. |
| `ports: RDE_PUBLISH_ADDRESS:RDE_PORT:8080` | Published on `127.0.0.1` (this machine only) unless `RDE_PUBLISH_ADDRESS` says else. |
| `environment: RDE_ALLOWED_HOSTS` | Passed on when it is set; unset, `rde.toml` decides. |
| `environment: RDE_TLS__ENABLED` | Passed on when it is set (the script sets it for `RDE_HTTPS=1`); unset, `rde.toml` decides. |
| `volumes` | `RDE_DATA_DIR` read only at `/data` (a missing folder is an error, not created by Docker); `RDE_CACHE_DIR` writable at `/cache`. |
| `restart: "no"` | A crash stays visible; start again with the script. |
| `healthcheck.interval: 2s` | How often the health check runs (`GET /api/v1/health`); the image defines the check itself, and the script waits for `healthy`. |

## Browser settings (`localStorage`)

Display choices the web app keeps in the browser, per browser profile and origin. They are not
sent to the server; clearing the site data of the browser resets them.

| Key | Values | Meaning | Default |
|---|---|---|---|
| `rde.utc` | `true`, `false` | Clock times in UTC instead of the browser's time zone (UTC switch of the timeline). | `false` |
| `rde.timeline.mode` | `clock`, `relative` | How times read in the timeline axis, the playhead time and every view without a Time format of its own (a Time chip set to "like the timeline", table time columns, the record drawer): clock time, or time since the recorded session start (`T+00:02:00`, "Since start" switch). | `clock` |
