# Architecture

Rover Data Explorer (RDE) has a Rust backend and a browser UI, both shipped in one Docker image.
The backend reads a rover_data_manager session once (ingest), keeps it as columnar files in a
cache, and answers queries; the browser only receives what is on screen.

```mermaid
flowchart LR
  subgraph Browser
    UI[React UI: shell, data tree, builder, views, timeline]
    W3D[3D worker: r3v-renderer wasm on WebGPU]
  end
  subgraph Server[rde-server in Docker]
    API[REST + WebSocket API]
    Q[rde-query: ViewSpec to SQL, DuckDB]
    ING[rde-ingest]
    VOX[rde-voxels: replay, keyframes, LOD]
    FMT[rde-formats: sources, decoders, record formats]
    SCH[rde-schema: .msg registry, units, enums, roles]
  end
  DATA[(data dir, read only: session folders, .tar.xz)]
  CACHE[(cache dir: Parquet, voxel keyframes, workspaces)]
  UI <-- Arrow IPC / JSON --> API
  W3D <-- voxel bytes --> API
  API --> Q --> CACHE
  API --> ING --> FMT --> DATA
  ING --> SCH
  ING --> CACHE
  ING --> VOX --> CACHE
```

## Principles

- **Ingest once, query many times.** Parsing the text format is the slow part; it happens once per
  session and adapter version. Reopening a session is instant.
- **Formats are adapters.** Everything specific to the recorder's file layout lives in `rde-formats`
  behind three small traits. A format change adds or changes one adapter plus fixtures
  ([data-formats.md](data-formats.md)).
- **Generic first, semantic second.** Any topic is ingested without knowing its type (value tree to
  columns). Knowledge about types (units, enum names, "this is a position") is added from a
  registry and only improves the UI; missing knowledge never blocks loading data.
- **Views are data.** A view is a JSON `ViewSpec`; a workspace is a JSON list of views, conditions,
  layout and time window. Templates, saved workspaces and reports are the same files.
- **The server does the heavy work.** Downsampling, joins across topics, binning and voxel state
  are computed in the backend; the browser gets at most a few thousand points per series.
- **Seams for later, not features.** Shared server, live streaming, session stitching and MCAP are
  not built in v1, but the interfaces below leave a place for each.

## Repository layout

```
rover_data_explorer/
  run.sh, run.ps1              one command start (Docker); see "Running"
  docker/                      Dockerfile (multi stage), compose files, dev images
  backend/                     Cargo workspace
    crates/rde-formats/        sources, stream decoders, record formats (adapters)
    crates/rde-schema/         .msg parser, registry, semantics
    crates/rde-model/          normalized session model, flattening, ViewSpec types
    crates/rde-ingest/         ingest pipeline to the cache
    crates/rde-voxels/         voxel replay, keyframes, LOD, crop
    crates/rde-query/          DuckDB queries, downsampling, alignment, conditions
    crates/rde-server/         axum server, API, static files
    crates/rde-cli/            command line (ingest, inspect, export)
  frontend/                    React + TypeScript + Vite app
  schemas/msgs/<pkg>/msg/      vendored .msg files (synced from the rover software by a script)
  schemas/semantics/           units, labels, roles, derived fields (YAML)
  templates/                   workspace templates (JSON)
  fixtures/                    synthetic sessions and the generator
  docs/                        this documentation
```

## Backend

Rust stable, edition 2024. Main crates: `axum`, `tokio`, `duckdb` (linked to the prebuilt
`libduckdb`, not the bundled build), `arrow` and `parquet`, `zstd`, `xz2`/`liblzma`, `tar`, `rayon`, `serde`, `ts-rs` (TypeScript types from Rust),
and an own downsampler in `rde-voxels` with the rule of r3v-voxelizer. The image links the official
prebuilt `libduckdb` of a pinned version (no DuckDB compile in `./run.sh`).
Exact signatures of every crate are in [interfaces.md](interfaces.md).

### rde-formats: three layers

```rust
/// A recorded session as named entries, whatever it is stored in.
pub trait Source: Send + Sync {
    fn info(&self) -> &SourceInfo;                          // name, kind, size, start time from the name
    fn entries(&self) -> Result<Vec<EntryInfo>>;            // one per file, with path, size, mtime
    fn open(&self, entry: &EntryInfo) -> Result<Box<dyn Read + Send>>;
    fn for_each_entry(&self, visit: &mut dyn FnMut(&EntryInfo, &mut dyn Read) -> Result<()>)
        -> Result<()>;                                      // one streaming pass over all entries
}
// Implementations: DirSource, TarXzSource. An archive is read in one streaming pass in archive
// order (for_each_entry); a second pass is made only for entries that need their backup twin.
// There is no temporary unpack of the whole archive.

/// Bytes of one entry, decoded.
pub trait StreamDecoder: Send + Sync {
    fn accepts(&self, entry: &EntryInfo) -> bool;           // by extension
    fn decode(&self, raw: Box<dyn Read + Send>) -> Box<dyn Read + Send>; // a cut zstd frame ends the
}                                                           // stream with DecodeWarning::Truncated
// Implementations: PlainDecoder, ZstdStreamDecoder.

/// Records of one entry.
pub trait RecordFormat: Send + Sync {
    fn id(&self) -> FormatId;                               // e.g. "rdm-yaml-v3"
    fn detect(&self, head: &[u8]) -> Detection;             // No / Maybe / Yes(confidence)
    fn read(&self, input: &mut dyn BufRead, sink: &mut dyn RecordSink) -> Result<ReadReport>;
}

pub struct RawRecord { pub recv_ns: i64, pub value: Value }
pub enum Value {
    Null, Bool(bool), Int(i64), UInt(u64), Float(f64), Text(String), Char(u32),
    NumList(Vec<f64>), BoolList(Vec<bool>),                 // lists of numbers or booleans
    Bytes(Vec<u8>),                                         // numeric list, all elements 0..=255
    List(Vec<Value>), Map(Vec<(String, Value)>),            // strings or messages; fields
}
```

A `FormatRegistry` tries every `RecordFormat` on the first 4 KiB of each entry and picks the best
`Detection`. Adding format v4 means one new `RecordFormat` and its fixtures.

### rde-schema: knowledge about types

- **.msg registry**: parses vendored `.msg` files (fields, types, constants). Constants named like
  `STOPPED = 3` next to a `uint8 state` field become enum labels for that field.
- **Type resolution**: an entry's full type comes, in order, from the session manifest (format v4),
  the header `type:` (short name, matched against the registry and the field set), or a field set
  match against all known types (v1). Unknown types still ingest, without enums. In the ingest the
  data decides first, because an archive can hold the manifest after the entries: the manifest then
  confirms the type, names it when none fitted, or leaves the note `manifest_type_differs`.
- **Semantics** (`schemas/semantics/*.yaml`): per type and field: unit, label, role
  (`position.x`, `orientation`, `path`, `voxel_stream`, `joint_state`, `state`, `counter`), and
  derived fields (`yaw`, `pitch`, `roll` from a quaternion; `speed` from consecutive positions).
  Name heuristics fill in units where no rule exists (`*_dbm`, `*_mbps`, `*_bps`, `temperature`).

### rde-model: from value trees to tables

- One table per entry: `t_ns` (receive time), `stamp_ns` (header stamp when present), `row`, then
  one column per leaf with dotted paths (`pose.position.x`).
- Primitive arrays become list columns (`cpu_percent`), with element access in queries.
- Arrays of messages become a child table `<entry>__<field>` with `parent_row`, e.g. one row per CAN
  device per message, so a view can split series by `device_name`.
- Enums are stored as integers plus a label dictionary in the schema.
- `FieldRef` is the single way to point at data everywhere: `"<entry>.<path>"`, with `[i]` for an
  array element and `[]` for a child table field (`rover_can_driver_devices_status.data[].restart_counter`).
- `ViewSpec`, `Workspace`, `Condition` and API types are Rust structs exported to TypeScript with
  `ts-rs`; CI fails when the generated file is out of date.

### rde-ingest

```
Source -> StreamDecoder -> RecordFormat -> flatten (rde-model + rde-schema) -> Arrow batches
       -> Parquet per table (zstd)          voxel entries -> rde-voxels
       -> stats (count, rate, gaps, min/max), events (state changes, counters), report (warnings)
```

- Entries are ingested in parallel (rayon) under a memory budget; a `.tar.xz` is read once in
  archive order. Parquet is written as a stream of row groups, so a topic is never held in memory
  whole; rows keep the file order (there is no sorted runs spill).
- Every topic gets a timing class (periodic with its median interval, or on change) and a hold,
  stored in the schema; they drive alignment tolerance defaults, conditions and gap lanes. In
  order: the semantics rule, the session manifest (an entry recorded with `transient_local` or
  `last_message_only` is on change), then the data.
- Progress and warnings stream to the UI over WebSocket.
- The cache key is the session name plus a fingerprint (entry paths, sizes, mtimes); any change
  triggers a new ingest. The cache and ingest versions are not part of the key: they are stored in
  `meta.json`, and a session ingested with other versions has the status `Stale`.

### rde-voxels

Reads the voxel table of the ingest (`tables/<entry>.parquet` plus the payloads in
`voxels/<entry>/updates.bin`), decodes the `VoxelMapUpdate` payloads (zstd per message, at most
1 GiB decoded) and replays them. A map holds at most 2^25 blocks and FULL bytes written from it at
most 1 GiB; above that an update or an answer is refused, and a keyframe ends the valid stretch.

- The store keeps one 32 bit occupancy mask per 4x4x2 block and no empty block. It takes DELTA
  blocks and FULL groups and writes FULL groups, optionally cut to a crop box in meters (voxels
  whose center is inside it, or the others).
- Validity: the history is valid from a FULL on, and a DELTA is never applied to a map that is
  not valid. A sequence gap, a new voxelizer session, a DELTA with another resolution or an
  undecodable payload make it invalid from the last applied message until the next FULL. So does a
  map that is too large for a keyframe, from the update the keyframe was due at. A FULL
  with a new resolution starts a new segment. The UI shows invalid intervals on the timeline and
  does not draw a map there.
- Settings are `VoxelConfig`, the `voxels.*` keys of [configuration.md](configuration.md); the
  defaults of v0.3 are start values, not tuned on recorded data (M6.3 is open).

- Voxel cache: at ingest a FULL group keyframe (zstd) at every FULL, every `keyframe_period_s`
  or every `keyframe_changed_blocks` changed blocks, plus the deltas in between with a time index
  ([cache.md](cache.md#voxel-cache)). A cache that cannot be built is a warning of the entry, not
  a failed ingest.

- Levels of detail: at ingest one `Level` per coarser level of `voxels.lod_levels` follows the
  changes of the replayed map (the rule of r3v-voxelizer: a coarse voxel is set when one of its
  fine voxels is); their keyframes and deltas are stored, so a state of any level is read the same
  way. `Downsampler` is a `Level` with its own fine map, for a caller that has payloads only.
- First seen: per voxel, the second of its segment it was first set in.
- Coverage: `coverage_table` turns the final map into one row per ground cell of
  `coverage_cell_m` ([data-formats.md](data-formats.md#coverage-table)).
- Answers (`VoxelReader`): map state at time t (level, optional crop box, optional first seen
  range) as FULL bytes; the deltas between t0 and t1 with history breaks marked (for playback);
  the final map; a probe of one voxel.

### rde-query

- DuckDB in process, reading the session's Parquet files as views.
- `ViewSpec` compiles to SQL; nothing in the UI writes SQL directly in v1.
- Alignment across topics: the view's base topic gives the timestamps; other fields are joined with
  `ASOF JOIN` (previous or nearest) or linear interpolation, with a tolerance; values outside the
  tolerance are null. Time series are the exception: each Y series is read at its own topic's
  times and downsampled per series; alignment is used only for split from another topic, color,
  scatter, map, table columns and export ([0013](decisions/0013-time-series-own-times.md)).
- Time series downsampling (per series): for a request of N pixels, buckets of the time window return min, max,
  first and last per bucket (spikes stay visible); raw rows when the window holds few enough.
- Binning for heatmaps and histograms, aggregation (mean, min, max, count, median).
- What each view kind returns, with its rules and metadata, is in [query/README.md](query/README.md);
  the columns ingest derives (yaw, pitch, roll, speed) are in [derived-fields.md](derived-fields.md).
- Conditions: `field op value` with "holds for at least N s", evaluated with sample and hold
  semantics using each topic's timing class and hold (see "Topic timing" in the spec), result as
  time intervals.
  Views use intervals to highlight, keep only, or exclude data.
- Results go out as Arrow IPC.
- Data export (`SessionQuery::export`, CSV, JSON or Parquet): the view's data at full resolution,
  no downsampling and no row cap, with the conditions applied as in the view. Columns, formats,
  the rows left out (null stamps, ruling R-M2-3) and the file name are in [api.md](api.md),
  "Export".

### rde-server and API (v1)

All under `/api/v1`, JSON unless noted. Single user in v1, but every handler receives a `Principal`
(always the local user for now) so auth can be added without changing handlers.

The endpoint list, with request and response types and the task that adds each, is in
[interfaces.md](interfaces.md) (section rde-server); it is the single source. In
short:

- Sessions: list, ingest, ingest progress over a WebSocket (`/events`), schema, report, remove from
  cache.
- Data: `query` (a `ViewSpec`, returns Arrow IPC), `conditions`, `records` and `record` (table and
  raw inspector), `availability` and `timeline-events` (timeline lanes), `export`.
- Voxels: `info`, `state` (FULL bytes), `deltas`, `probe` under
  `/sessions/{key}/voxels/{entry}` ([api.md](api.md), "Voxel endpoints"); the two binary bodies are
  zstd compressed for a client that accepts it.
- Scene: `scene/pose` (the pose track, Arrow IPC), `scene/joints` and `scene/overlays` (goals and
  planned paths at a time) under `/sessions/{key}` ([api.md](api.md), "Scene endpoints").
- Workspaces and templates: get and put per session, list and bind templates.

Configuration (file `rde.toml` plus environment variables, every key commented; the full list is in
`docs/configuration.md` and the Config table of interfaces.md): `data_dir`, `cache_dir`, `bind`
(default `127.0.0.1:8080`), `max_parallel_ingests`, `ingest_memory_budget_mib`,
`voxels.keyframe_period_s`, `voxels.keyframe_changed_blocks`, `voxels.lod_levels`,
`voxels.coverage_cell_m`, `voxels.max_delta_bytes`, `query.max_points_per_series`, `timing.periodic_hold_factor` (2.5),
`timing.on_change_cv` (1.0), `timing.outlier_factor` (10.0), `tls.enabled` (false), `tls.cert_file`,
`tls.key_file`.

Security. There is no login. The release stack publishes the port on `127.0.0.1` only (decision
[0009](decisions/0009-deployment-local-first.md)); `RDE_PUBLISH_ADDRESS` publishes it elsewhere,
and then whoever reaches it sees every session. The `Host` header of every request, and the
`Origin` of writes and WebSocket upgrades, must name `localhost`, `127.0.0.1`, `[::1]` or one of
`allowed_hosts` (decision [0017](decisions/0017-host-allowlist.md)). https is optional and off by
default (decision [0018](decisions/0018-optional-https.md), `rde-server/src/tls.rs`): with
`tls.enabled` the port answers https only, HTTP/1.1 (a WebSocket over HTTP/2 needs extended
CONNECT), with a given certificate or a self signed one kept in `<cache_dir>/tls/`, the key with
mode 0600. No content of a certificate or key file goes into an error or the log. The checks above
are the same over https.

### rde-cli

`rde ingest <path>`, `rde inspect <path>` (detected formats, warnings, entry stats) in M1 for
development and tests; `rde export` for scripts and notebooks later.

## Frontend

React, TypeScript (strict), Vite, built in Docker. Every UI string goes through `t()` with an
English catalog (`react-i18next`), so other languages can be added later. Libraries: TanStack Query
(server state),
Zustand (UI state), `apache-arrow` (query results), Apache ECharts (2D charts, SVG renderer for
export), TanStack Table + Virtual (tables), dockview (docking layout, decision
[0010](decisions/0010-docking-layout-shelves-builder.md)). Tests: Vitest + Testing Library, Playwright end to end in Docker.

```
frontend/src/
  app/          shell, routing, header, session picker, layout host
  data/         API client, Arrow decoding, caching, WebSocket events
  model/        generated types (ts-rs), FieldRef helpers
  views/<kind>/ one folder per view type: `register.ts`, defaults, inspector sections, renderer, exporters, help
  builder/      wizard and shelves
  timeline/     window brush, playhead, lanes, events
  conditions/   condition bar and editor
  scene3d/      r3v worker, voxel streaming, robot, overlays
  help/         tour, help panel, popovers
```

### View plugins

A view type registers one object:

```ts
interface ViewType<S extends ViewSpec> {
  kind: S["kind"];                       // "timeseries" | "map2d" | "scene3d" | "table" | ...
  label: string; icon: IconName; help: HelpTopicId;
  defaults(ctx: SchemaContext): S;       // used by the wizard and by "Show me"
  accepts(encodings: Encodings, ctx: SchemaContext): boolean;
  Inspector: React.FC<InspectorProps<S>>;
  Renderer: React.FC<RendererProps<S>>;  // gets data through useViewData(spec)
  exporters: Exporter<S>[];              // png, svg, csv, json
  ignoresStamp?: boolean;                // receive times only (table, events): no "Use header stamp"
  nothingShown?(spec: S): boolean; // nothing is drawn (every lane hidden): the exports are disabled
  keepStyleValid?(spec: S, ctx: SchemaContext): S; // on load and after every inspector edit: drop style keys of removed fields
  onYAdded?(spec: S, field: string, ctx: SchemaContext): S; // a gesture added a field to Y (time series: picks its axis)
  yAxes?: YAxes<S>;                      // the axes a Y chip shows and offers in its menu (time series)
}
```

Adding a view type is one folder: its `register.ts` is imported automatically (a glob), so there is
no registry line and no change elsewhere.

### 3D scene

- The r3v-renderer wasm build is committed under `frontend/public/r3v/` with a `VERSION` file
  (commit, toolchain, sha256), produced by a Docker build script like web_app's
  `tools/build_r3v_renderer.sh`; `./run.sh` never compiles it.
- Target and loading: wasm-pack's `web` target. `/r3v/r3v_renderer.js` is an ES module; a module
  worker imports it and calls its default export (`init`), which fetches the wasm next to it. The
  import must use the full URL (`new URL("/r3v/r3v_renderer.js", self.location.origin).href`, with
  `/* @vite-ignore */`): for a root path the Vite dev server appends `?import` and refuses a file
  of `public/`.
- To rebuild: `tools/build_r3v_renderer.sh --ref <commit>` (or the path of a checkout), in Docker,
  needs the network. `tools/build_r3v_renderer.sh --verify` checks the committed files against
  `VERSION` without Docker and requires the license notices that ship with the build (`LICENSE`,
  `LICENSE-APACHE`, `NOTICE`, `THIRD_PARTY_LICENSES`). The pinned toolchain is in
  `docker/VERSIONS.md`.
- A Web Worker owns r3v-renderer (wasm) on an `OffscreenCanvas`, like web_app's Rover
  Visualization Lite (`web_app/widgets/roverVisualizationLite/roverVisualizationLiteWorker.js`).
- Only a 3D view that can be seen has a worker. dockview keeps the component of a panel behind
  another tab mounted, so the docking area passes on whether the panel is visible
  (`app/workspace/panelVisible.ts`) and `SceneHost` ends the worker of a hidden one. The camera is
  kept; the map is fetched again when the tab comes back.
- Voxels: a coarse LOD for the whole area plus full 0.02 m inside a crop box, both fetched as FULL
  bytes for the playhead time. They are drawn as two geometry layers (each with its own tint and
  visibility), the r3v-renderer feature of M5.3; compare mode adds the final map as a translucent one
  (M5.7). Two `replace_input_bytes` calls on one
  tesselator would overwrite each other, because the renderer keys chunks by index only. Playback
  applies deltas.
- Robot: the URDF and the visual meshes of the rover description package are committed under
  `frontend/public/robot/`, served at `/robot/`. `tools/sync_description.sh <path to core>` makes
  them: xacro in Docker (needs the network when the image lacks xacro), collision geometry removed,
  mesh names relative to the URDF, and `VERSION` with the core revision and the sha256 of every
  file (`--check` compares them without Docker). The robot module of the render worker
  (`scene3d/worker/robotModule.ts`) uploads one asset per visual and places them with
  `UrdfRobot.feed_sensor_input`: base_footprint at the pose of `robot_pose`
  (`GET .../scene/pose`: the thinned track of the session once, then per step of the playhead the
  stretch from its last sample before the playhead, so the drawn pose is not a thinned one), joints
  by name from `joint_states`
  (`GET .../scene/joints`, per step of the playhead), ROS `(x, y, z)` to the renderer's
  `(x, z, -y)`. The hold of the pose topic is that of Map 2D (`views/map2d/hold.ts`). URDF colours
  are sRGB and are converted to the linear RGB of `set_asset_color`.
- Paths and the outline of the crop box: line strips (M5.4) with a colour per vertex. Goals:
  one batch of markers (M5.6).
- Picking: CPU ray march through the voxel blocks the worker already holds (no renderer support
  needed); tooltip with position, time first seen, nearest pose sample.
- Export: `render_rgba` to PNG.
- Requires WebGPU, which a browser offers only over https or on localhost; without it the scene view
  says why and offers the Map 2D view.

## Running

- `./run.sh` (Linux, macOS) or `./run.ps1` (Windows): checks Docker, builds the image if needed,
  starts `docker compose`, prints and opens `http://localhost:8080`.
- Data dir: `RDE_DATA_DIR` (default `~/rover_data`), mounted read only. Cache: `RDE_CACHE_DIR`
  (default `./.rde_cache`), bind mounted.
- Images for `linux/amd64` and `linux/arm64`. `RDE_PROFILE=small` selects lower memory defaults
  (fewer parallel entries, a smaller ingest memory budget, smaller query result limits) for 8 GB
  machines such as a Raspberry Pi 5 acting as a server.
- `./run.sh dev`: backend with `cargo watch` and Vite dev server with hot reload, both in containers.

## Seams for later

| Later feature | Where it plugs in |
|---|---|
| Shared server for the team | `Principal` in every handler, per user workspace dirs, upload endpoint into the data dir, ingest queue with `max_parallel_ingests`, a prebuilt image published by CI so nobody builds locally |
| Session stitching | `Source` for an ordered list of sessions; `t_ns` stays absolute; tables merge by entry name; voxel histories stay per voxelizer session |
| Run comparison | session catalog with per session KPIs computed at ingest (`stats`), queries across cached sessions |
| MCAP | one `Source` plus `RecordFormat` decoding CDR with the embedded schema; MCAP export |
| Live streaming | a `LiveSource` feeding the same flatten step into append only in memory tables, flushed to Parquet; views subscribe to incremental results over WebSocket |
| User defined derived fields, SQL console, Python | derived fields as `rde-schema` expressions compiled into SQL; SQL console over the same DuckDB views; Parquet cache layout documented for notebooks |

## Cache layout

```
<cache_dir>/sessions/<name>-<fingerprint>/
  meta.json          source, fingerprint, ingest version, times
  report.json        warnings per entry
  schema.json        entries, fields, units, enums, roles, stats
  tables/<entry>.parquet, tables/<entry>__<field>.parquet
  events.parquet
  voxels/<entry>/updates.bin, index.parquet, keyframes/<t_ns>.bin.zst, deltas.bin,
                 validity.json, lod/<level>/...
  workspaces/<name>.json
<cache_dir>/tls/    cert.pem, key.pem, meta.json of the self signed https certificate (only with https)
```

The layout is versioned (`meta.json` `cache_version`) and documented for use from Python.

## Performance targets (to be checked in M0 with a real session)

| Measure | Target |
|---|---|
| Ingest of a 5 h session without voxels on an 8 core laptop | under 2 min |
| Reopen of an ingested session | under 2 s |
| Time series query for a window, any zoom | under 200 ms |
| Browser memory with full map (coarse LOD) and a full detail crop | under 1.5 GB |

Measured on a synthetic 5 h voxel history on a loaded 16 core machine (M6.16,
[measurements.md](measurements.md), "3D scene, 5 h synthetic"): browser 1.38 to 1.46 GiB (software
WebGPU), ingest peak RSS 174 MiB, state p95 7 to 22 ms (level 2, whole map) and 409 to 514 ms (level
0, 12 m crop; limit 500 ms).
