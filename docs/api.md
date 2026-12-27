# API

The JSON the backend exchanges with the frontend: conventions, the types that cross the API and
the TypeScript bindings generated from them, and the endpoints of `rde-server` (paths, request and
response bodies, status codes, the events WebSocket).

## JSON conventions

- Unit enums serialize as a snake_case string: `SourceKind::TarXz` is `"tar_xz"`,
  `Role::PositionX` is `"position_x"`, `ColumnType::FloatList` is `"float_list"`,
  `ResolvedBy::HeaderName` is `"header_name"`. The one exception is `ColumnType::UInt`, which is
  `"uint"` (explicit rename; plain snake_case would give `"u_int"`).
- Enums with data are internally tagged: `#[serde(tag = "type", rename_all = "snake_case")]`, the
  variant name goes to `type` and the fields sit next to it:
  `{"type":"ingesting","progress":0.5}`, `{"type":"not_ingested"}`,
  `{"type":"periodic","median_interval_s":1.0}`, `{"type":"entry_done","entry":"robot_pose","records":60}`.
  Internal tagging cannot hold newtype variants; an enum that needs one uses
  `tag = "type", content = "value"` instead (see rde-schema).
- `FieldRef` is a string: `robot_pose.pose.position.x`, `machine_resources.cpu_percent[0]`,
  `rover_can_driver_devices_status.data[].restart_counter`, or `@time` for the built-in Time. The
  grammar is the entry name (up to the first `.`), then `.` separated segments, each `name`,
  `name[<index>]` or `name[]`. An entry alone, an empty segment or a bad index is rejected
  (`ModelError::BadFieldRef`, also when deserializing).
- `SessionKey` is a string: the session name with every character outside `[A-Za-z0-9_-]`
  replaced by `_`, then `-` and the first 12 hex digits of the fingerprint.
- Every `i64` and `u64` that crosses the API is a JSON number and `number` in TypeScript
  (`#[ts(type = "number")]`). Timestamps are nanoseconds since the Unix epoch, about 1.8e18 for a
  recording of 2026, far above 2^53 (about 9.0e15). In the browser they are doubles, exact only to
  a step of 256 ns between 2^60 and 2^61 ns (years 2006 to 2043): a time read from JSON can be up
  to 128 ns off the recorded integer, and a time the client sends is parsed by the server from the
  shortest text that names the double. The server works in exact `i64` (queries, conditions, CSV
  and Arrow `t_ns` columns). The client never relies on exact nanoseconds: windows over the whole
  session are widened by `SESSION_SLACK_NS` (512 ns, `sessionWindow` in
  `frontend/src/model/time.ts`) so the first and last sample stay inside, and the client never
  compares sample times for equality.
- Local times (`start_local`) are ISO 8601 strings without a zone, in rover local time.
- The UI never shows text that comes from the backend (decision 0012). The backend sends codes
  with parameters and the UI translates them: `SessionWarning.code` (`sessions.warning.<code>`),
  `TopicNote.code` (`topics.note.<code>`) and the error `code`.

## Errors

Every failing request answers with the status code of the failure and a JSON body

```json
{ "error": { "code": "session_not_found", "message": "no session with this key" } }
```

`code` is a stable identifier the UI translates (`errors.<code>`); `message` is an English
sentence for logs and developers and is not shown to the user. A code that has machine readable
facts adds an optional `details` object next to `message`, present only where the code defines it
(today `workspace_conflict` and `voxels_invalid`).

| code | status | when |
|---|---|---|
| `not_found` | 404 | an unknown `/api` path, also the bare `/api` and `/api/` |
| `session_not_found` | 404 | no session of the data directory has the key (looked up again before answering) |
| `not_ingested` | 409 | the session has no cache yet, or its last ingest failed (also when an out of date cache is still there) |
| `stale` | 409 | the cache was written by another ingest version or the session changed; ingest it again |
| `bad_request` | 400 | the request is malformed (a path that cannot be decoded, `GET /api/v1/events` without the WebSocket upgrade) |
| `method_not_allowed` | 405 | a known API path called with another method (`POST /api/v1/health`, `GET .../ingest`) |
| `forbidden_host` | 403 | the `Host` header names a host outside the allowlist (see "Host allowlist") |
| `internal` | 500 | anything else, for example a data directory that cannot be listed or a workspace that cannot be written; the message is always `internal error, the server log has the details`, the server logs the real one |
| `ingesting` | 409 | an ingest of the session is queued or running (`DELETE .../cache`, `PUT .../workspaces/{name}`) |
| `template_not_found` | 404 | `templates_dir` has no readable template of this id (also for an id outside `[a-z][a-z0-9_]{0,63}`) |
| `workspace_conflict` | 409 | `PUT .../workspaces/{name}` based on a revision other than the saved one (another tab or window saved it meanwhile); `details` is `{"revision": <saved revision>}` |
| `bad_workspace_name` | 400 | a workspace name outside `[A-Za-z0-9_-]{1,64}` (also an empty one) |
| `unsupported_version` | 400 | a workspace (or a view in it) of another `workspace_version` or `spec_version` |
| `invalid_request` | 400 | a body that is not the expected JSON, a missing or malformed query parameter, an empty or reversed interval (`t1 <= t0`, also in a body), a `pixel_width` outside 1 to 10000, a value out of range (`bins`, `limit`), or settings that do not fit together |
| `unknown_entry` | 400 | an entry (topic) the session does not have. This code and the next three belong to one condition when it causes them: `/query` and `/conditions` then answer 200 and name it (see "Query endpoints") |
| `unknown_field` | 400 | a field the session does not have |
| `unknown_enum_label` | 400 | a condition names a label the enum field does not have |
| `bad_value` | 400 | a condition value of the wrong type for its field |
| `no_stamp` | 400 | `use_stamp` on a topic without header stamps |
| `unsupported` | 400 | a request for something that is not there: a `scene3d` query or export (the 3D view reads `/voxels` and `/scene` instead), or a voxel endpoint for an entry without a voxel stream or whose voxel cache was not built |
| `voxels_invalid` | 409 | no voxel map at the asked time (see "Voxel endpoints"); `details` is `{"t0_ns", "t1_ns", "reason"}` |

The codes from `unknown_entry` down, `invalid_request` and the query `internal` come from
`rde_query::QueryError::code`. The UI shows `errors.<code>`; `message` is for logs only.

Every 5xx answer is logged once at error level with the request method and path, the code and
the real message (which can name files of the cache dir); the body of a 5xx never carries that
message, so no server path reaches the client.

## Endpoints

Every path is below `/api/v1`. Bodies are JSON (`Content-Type: application/json`). A request
body is at most 2 MiB (`MAX_BODY_BYTES` of rde-server, 2,097,152 bytes); a larger one is answered
`413 Payload Too Large` with a plain text body (not the JSON error body). The web UI's workspace
import refuses larger files with the same limit (`MAX_IMPORT_BYTES`), so an imported workspace can
be saved.

| Endpoint | Request | Response | Errors |
|---|---|---|---|
| `GET /health` | | `200 {"status":"ok","version":"<crate version>","data_dir":"<data dir of the config>"}` | |
| `GET /sessions` | | `200 [SessionSummary]`, sorted by `relative_path`, the sample session last | `internal` |
| `POST /sessions/{key}/ingest` | empty | `202`, empty body | `session_not_found` |
| `GET /sessions/{key}/schema` | | `200 SessionSchema` | `session_not_found`, `not_ingested`, `stale` |
| `GET /sessions/{key}/report` | | `200 IngestReport` | `session_not_found`, `not_ingested`, `stale` |
| `DELETE /sessions/{key}/cache` | | `204`, empty body | `session_not_found`, `ingesting` |
| `POST /sessions/{key}/query` | `QueryRequest` | `200` Arrow IPC stream | see "Query endpoints" |
| `POST /sessions/{key}/conditions` | `ConditionsRequest` | `200 [ConditionResult]` | see "Query endpoints" |
| `GET /sessions/{key}/records?entry&t0&t1&limit&offset` | | `200` Arrow IPC stream | see "Query endpoints" |
| `GET /sessions/{key}/record?entry&row` | | `200 RecordTree` | see "Query endpoints" |
| `GET /sessions/{key}/availability?entries&t0&t1&bins` | | `200` Arrow IPC stream | see "Query endpoints" |
| `GET /sessions/{key}/timeline-events?t0&t1` | | `200` Arrow IPC stream | see "Query endpoints" |
| `POST /sessions/{key}/export` | `ExportRequest` | `200` the file, as an attachment | see "Export" |
| `GET /sessions/{key}/workspaces/{name}` | | `200 Workspace`, `204` when none is saved | `session_not_found`, `not_ingested`, `stale`, `bad_workspace_name` |
| `PUT /sessions/{key}/workspaces/{name}` | `Workspace` | `200 Workspace` (the saved one, with its new `revision`) | `session_not_found`, `not_ingested`, `stale`, `ingesting`, `workspace_conflict`, `bad_workspace_name`, `unsupported_version`, `invalid_request` |
| `POST /sessions/{key}/templates/{id}/bind` | empty (a body is ignored) | `200 BindResult` | `session_not_found`, `not_ingested`, `stale`, `template_not_found`, `invalid_request` |
| `GET /sessions/{key}/voxels/{entry}/info` | | `200 VoxelInfo` | see "Voxel endpoints" |
| `GET /sessions/{key}/voxels/{entry}/state?t&lod[&crop&crop_mode][&seen_from&seen_to]` | | `200` FULL groups | see "Voxel endpoints" |
| `GET /sessions/{key}/voxels/{entry}/deltas?t0&t1&lod` | | `200` delta records | see "Voxel endpoints" |
| `GET /sessions/{key}/voxels/{entry}/probe?t&x&y&z[&lod]` | | `200 VoxelProbe` | see "Voxel endpoints" |
| `GET /sessions/{key}/scene/pose?entry&t0&t1&max_points[&color]` | | `200` Arrow IPC stream | see "Scene endpoints" |
| `GET /sessions/{key}/scene/joints?entry&t` | | `200 SceneJoints` or `null` | see "Scene endpoints" |
| `GET /sessions/{key}/scene/overlays?t&pose_entry` | | `200 SceneOverlays` | see "Scene endpoints" |
| `GET /templates` | | `200 [Workspace]` | `internal` |
| `GET /events` | WebSocket upgrade | one text message per `EventMessage` | `bad_request` |

`{key}` is a `SessionKey`. The server keeps an index of the sessions of the data directory by key;
`GET /sessions` rebuilds it, and a key the index does not know rebuilds it once more before the
answer is `session_not_found`. So a key from a bookmark works right after a restart.

### `GET /sessions`

`SessionSummary`:

| field | meaning |
|---|---|
| `key`, `name`, `kind`, `size_bytes`, `start_local`, `relative_path` | from the source: the session name (without `.tar.xz`), `dir` or `tar_xz`, bytes of the directory or archive, the start time in the name, the path below the data directory |
| `status` | `CacheStatus` of the cache; `{"type":"ingesting","progress":0.0}` while an ingest of the session is queued, then the fraction of bytes read; `{"type":"failed","code":"ingest_corrupt","reason":"..."}` after a failed ingest (see "Ingest failure codes"), also when an out of date cache of the session is still there; a cache of the current versions stays `ingested` when a new ingest of it fails |
| `warnings` | `SessionWarning`s, see below |
| `duration_s`, `topic_count`, `has_voxels` | from the cache when the session is ingested, else `null` |
| `formats` | distinct record formats of the topics, sorted (`["rdm-yaml-v3"]`); empty before ingest |
| `contains_zst` | whether a file of the session ends in `.zst`; for a directory from its file list; for an archive only after ingest, from the files the ingest read (`file` in `report.json`), `null` before (listing an archive means decompressing it) |
| `is_sample` | `true` for the synthetic session of `sample_dir` (`docs/configuration.md`), `false` for a session of the data directory; a sample that the data directory holds under the same key is listed once, with `false` |

Warnings of a session:

- `leftover_directory` (detail: the directory) when a session directory sits next to the archive
  of the same name; always.
- Before ingest, for directories only: the warnings of the file names (`used_backup`,
  `plain_and_zst`), computed with the mapping of the ingest itself.
- After ingest: the warnings of `report.json` merged by code and detail over all entries (so
  `cut_tail` has `count` = the number of cut entries), then `old_format` (`count` = the number of
  topics in the v1 format, the same count as `rde inspect`) and one `unresolved_type` per topic whose type stayed unresolved (detail: the entry
  name, `count` 1).

### Ingest failure codes

`CacheStatus::Failed` carries `code`, the code of the error (`IngestError::code`, stored in
`<key>.failed.json`), which the UI shows as `errors.<code>`, and `reason`, the error text, which
the UI shows only as a muted diagnostic line. A record without `code` (written before codes
existed) reads as `internal`.

| code | when |
|---|---|
| `session_not_found` | the source is no session any more (removed or replaced since it was listed) |
| `ingest_corrupt` | an entry or the archive is damaged beyond what the readers repair, or no record format recognizes an entry |
| `ingest_io` | reading the session or writing the cache failed (disk full, permissions, a file removed during the ingest). A voxel cache that cannot be written is not a failed ingest but the warning `voxel_cache_failed` |
| `ingest_schema` | the message definitions of the server could not be read |
| `ingest_write` | a table of the cache could not be written |
| `ingest_cancelled` | the ingest was stopped before it finished |
| `internal` | anything else |

### `POST /sessions/{key}/ingest`

Queues an ingest of the session and answers `202` at once. At most `max_parallel_ingests` ingests
run at a time, the others wait. Posting a session that is queued or running already changes
nothing; posting an ingested session ingests it again. Progress arrives on the events WebSocket.

### Events WebSocket

`GET /api/v1/events` upgrades to a WebSocket. The server sends one text message per ingest event
of any session, the JSON of `EventMessage`:

```json
{ "session_key": "00000000000000000000_2026-11-29_10_00_00-0123456789ab",
  "event": { "type": "entry_done", "entry": "robot_pose", "records": 60 } }
```

`event` is an `IngestEvent`. One ingest sends `started` (`entries`: the number of entries, 0 when
not known yet, which is the case for archives), `progress` (`fraction` 0 to 1, the share of bytes
read, non decreasing), one `entry_done` per entry with its `warning` events after it, and
`finished` with `ok`. Every queued ingest ends with exactly one `finished`, also when it fails
before reading anything (`ok: false`, for example a session removed since it was listed). Every
event carries the key the client posted, also when the session's files changed since it was
listed (the new cache then has another key, which the next `GET /sessions` shows). When
`finished` arrives the cache and the session list show the final status.
Text the client sends is ignored. A client that falls so far behind that events were dropped for
it is closed with close code 1013 (try again later) and reason `lagged`; the UI reconnects and
fetches the session list again, which shows the state the missed events led to. Events sent before
a client's socket opened are not sent to it later, so the UI also fetches the list on the first
open: a short ingest can end while the browser still connects. While an ingest runs or the last
load of the list failed, the UI also asks for the list every 3 s, so it works without the socket.
When the server stops it closes every events WebSocket with close code 1001 (going away).

### `DELETE /sessions/{key}/cache`

Removes the cache of the session: `<cache_dir>/sessions/<key>/`, including the saved workspaces of
the session (the UI says so and asks first), and `<key>.failed.json`; nothing else. Answers `204`;
removing a session without a cache is fine. While an ingest of the session is queued or running
the answer is `409 ingesting`. The open query connections of the session are closed first. A
session that is `stale` because a cache of an older key of the same source exists stays `stale`:
that older cache is not removed (every successful ingest removes such caches, so this happens only
when no new ingest ran).

## Query endpoints

Every query endpoint needs an ingested session: `404 session_not_found` for an unknown key,
`409 stale` or `409 not_ingested` otherwise (also when the cache vanishes while it is opened, for
example during the commit of an ingest). The server keeps up to `query.pool_size` DuckDB
connections per open session (`docs/configuration.md`); a session is opened at its first query
and closed when it is ingested again or its cache is removed. A request body that is not the
expected JSON and a missing or malformed query parameter are `400 invalid_request`; `t0`, `t1` are
integers in ns, `[t0, t1)` must not be empty.

Arrow answers have the content type `application/vnd.apache.arrow.stream`: one IPC stream with one
record batch whose schema metadata carries the `rde.*` keys of the result (`rde.kind`,
`rde.rows_in_window`, ...). The columns of each kind are described in [query/](query/README.md).

| Endpoint | Parameters | Answer |
|---|---|---|
| `POST .../query` | body `QueryRequest`: `view` (a `ViewSpec`), `window`, `pixel_width` (1 to 10000, drives downsampling), `conditions` (the workspace conditions) | the view's data; kinds of later milestones are `400 unsupported` |
| `POST .../conditions` | body `ConditionsRequest`: `conditions`, `window` | JSON `[ConditionResult]`: one per enabled condition in the given order, then `@keep` (the time Only and Exclude leave) and `@highlight`. A condition that cannot be evaluated has `intervals` `[]` and `error` `{ code, message }` (the codes of "Errors", for example `unknown_field`); the answer is still `200`, and `@keep` and `@highlight` combine only the others (left out when none is left) |
| `GET .../records` | `entry`, `t0`, `t1`, `limit` (at most 10000), `offset` (default 0) | main table rows of the entry in the window, ordered by `t_ns`, `row`; `rde.rows_in_window` counts the whole window |
| `GET .../record` | `entry`, `row` (the `row` column) | JSON `RecordTree`: the record rebuilt into its value tree |
| `GET .../availability` | `entries` (entry names, comma separated), `t0`, `t1`, `bins` (1 to 4000) | Availability layout: per entry (in the given order) and bin the sample count and the covered share |
| `GET .../timeline-events` | `t0`, `t1` | Events layout: state bands, counter markers, gaps and voxel breaks of the window |

A condition in effect for the view (a workspace condition or a filter) that cannot be evaluated does
not fail the query: it is left out, and the key `rde.failed_conditions` of the answer lists its id
(JSON array in request order, `[]` when none failed). This covers Only, Exclude and Highlight alike.
An internal error while a condition is evaluated (DuckDB, a cache file) still fails the request, here
and in `POST .../conditions`.

A TimeSeries answer also has, per Y and tooltip field, the samples next to the window (ruling
R-M2-45), so a slow or on change field zoomed between two samples is drawn across the window
instead of showing "No data":

- The previous sample: the last sample with a value before the window start, at its own time,
  as the events view reads it. It is sent when it is still valid at the window start (on change:
  always; periodic: no older than its hold, else the hold break would end its line before the
  window anyway) and, with Only/Exclude conditions, when the window start is kept (its receive
  time on the sample's clock). A sent one counts in `rde.rows_in_window` and
  `rde.rows_after_conditions` when its line reaches into the window (a row with a value follows
  it, not a break), so a window drawn only by this sample is not "no data" and one where it draws
  nothing is; a valid one left out by the keep set counts in `rde.rows_in_window` only (the view
  says the conditions exclude it). It makes a series of its own when its split value has no row
  in the window.
- The next sample: the first sample with a value at or after the window end, at its own time,
  sent when its series has another row and the last ns of the window is kept. Not counted.
- An on change field without split whose last sample is the last one of the session gets a row
  at the window end with that value (its value is valid until the session end), when the window
  ends at or before the session end.
- With a split of the same topic, every split value of the record at that time (the last time
  before the window with a value, the first one at or after its end) gets its own sample in its
  own series (one per split value; a value missing from that record gets none). A split of
  another topic is matched at the sample's time as inside the window, an unmatched one is not
  sent.
- The gap rules are unchanged: a break follows a periodic sample after its hold, also after the
  previous sample; between it and the first row of the window the keep set breaks the line as
  between any two rows.
- Time bins (`@time` with a bin) send none of these rows: an aggregate of one sample outside the
  window has no meaning there.

Time bins of a time series: at most `query.max_points_per_series` bins per series. When the
window holds more, the bin is made wider by a whole factor that fits, the smallest one in the
usual case (bins still start at the session start; a cap below 2 counts as 2, since a window that
does not start on a bin touches two bins whatever their width), and `rde.bucket_ns` says the width used (for time bins it is always the
bin width; `rde.downsampled` stays "false").

A split of a time series draws at most 15 split values: those with the most values in the window
that the conditions leave, summed over the Y fields, so every Y shows the same ones; of values with
equally many the first in value order (numbers and enum codes by number, texts by text, no value last).
The others are left out, not merged into one series. `rde.split_values_left_out` is their number,
"0" when all are drawn and without a split. `rde.rows_in_window` and `rde.rows_after_conditions` count
their rows too, and the export has them all.

## Voxel endpoints

All four are below `/sessions/{key}/voxels/{entry}`. Coordinates are meters in the r3v Y-up world:
ROS `(x, y, z)` is r3v `(x, z, -y)`. Times are integers in ns. The byte layouts of FULL groups and
delta blocks are those of [data-formats.md](data-formats.md), "Voxel stream".

| Endpoint | Parameters | Answer |
|---|---|---|
| `GET .../info` | | JSON `VoxelInfo`: `levels` (voxel edge per level of detail, of the last segment), `voxels_per_level` and `extent` `{ min, max }` of the final map, `segments` and `validity` |
| `GET .../state` | `t` (ns, or `final` for the final map), `lod` (0 is the recorded resolution), `crop` (`x0,y0,z0,x1,y1,z1`), `crop_mode` (`inside`, the default, or `outside`), `seen_from` and `seen_to` (only voxels first seen in these seconds of their segment, `from <= s < to`, both or neither, at most 65535, not with `t=final`) | the map as uncompressed FULL groups of 32784 bytes, with the headers `x-rde-t-ns`, `x-rde-session` and `x-rde-sequence` (the last update the map holds), `x-rde-resolution`, `x-rde-lod` and `x-rde-voxels` |
| `GET .../deltas` | `t0`, `t1` (`t1 > t0`), `lod` | records `i64 t_ns, u32 n, n * 16 bytes` with `t0 < t_ns <= t1`. `n == 4294967295` has no blocks and means "history break at `t_ns`, fetch `/state` again". At most `voxels.max_delta_bytes`: then `x-rde-truncated: true` and the client continues from the time of the last record (records of one time are never split, so the first time of an answer can be longer than the limit) |
| `GET .../probe` | `t`, `x`, `y`, `z`, `lod` (0 when left out) | JSON `VoxelProbe` of the voxel of level `lod` at the point: `present`, `first_seen_ns` (`null` when the voxel was not seen by `t`; a coarse voxel is first seen when its first recorded voxel is) and `resolution` |

Errors: the session is checked as everywhere (`404 session_not_found`, `409 not_ingested`,
`409 stale`), then the entry: `400 unknown_entry` when the session does not have it,
`400 unsupported` when it has no voxel stream or its cache was not built (warning
`voxel_cache_failed`). A missing or malformed parameter, a level the map does not have and a map too
large for one answer are `400 invalid_request`.

`state` and `probe` answer `409 voxels_invalid` for a time without a trusted map. `details.t0_ns`
and `details.t1_ns` are a half open stretch that holds the time, `details.reason` is why:

- the reason of the invalid interval (`no_initial_full`, `sequence_gap`, `new_session`,
  `resolution_mismatch`, `decode_error`, `map_too_large`);
- `no_initial_full` also for a time before the first voxel message (the stretch then starts at the
  asked time and ends at the first FULL);
- `no_data` for a time after the last voxel message, also when the session goes on: the stretch is
  from 1 ns after that message to 1 ns after the asked time.

The validity intervals are also the lanes `voxel_validity:<entry>` of `GET .../timeline-events`.

The bodies of `state` and `deltas` are sent with `Content-Encoding: zstd` (level 1) when
`Accept-Encoding` lists `zstd`, else as they are, always with `Vary: Accept-Encoding`. `fetch`
decodes it. Browsers offer `zstd` over https and on localhost; over plain http from another machine
the body goes uncompressed. All four answers have `Cache-Control: private, no-cache` (kept by the
browser, but checked before each use) and an `ETag` made of the ingest (its version and
`meta.json`), the request, the coding and for `deltas` also `voxels.max_delta_bytes`;
`If-None-Match` with that tag is answered `304`. So a new ingest or a changed limit is seen at
once.

At most `query.pool_size` voxel requests (4, 2 in the `small` profile; over all sessions) read a
voxel cache at the same time; the others wait.

## Scene endpoints

The data of the 3D view besides the voxels. All three are below `/sessions/{key}/scene`.
Coordinates are meters in the ROS map frame (not the r3v world of the voxel endpoints). Times are
receive times in ns. Columns are found by the role the schema gives them (`position_x`,
`position_y`, `position_z`, `orientation`, `joint_state`), not by their names.

| Endpoint | Parameters | Answer |
|---|---|---|
| `GET .../pose` | `entry` (the pose topic), `t0`, `t1`, `max_points` (at least 2), `color` (a `FieldRef` of a number) | Arrow IPC with `t_ns`, `x`, `y`, `z`, `qx`, `qy`, `qz`, `qw`, `c` and `segment` for the poses in `[t0, t1)`. `max_points` above `query.max_points_2d` (20000) counts as that. Over it every k-th sample and the first and last of each segment stay, so a track with breaks can have more rows. `segment` (UInt32) counts up where the topic was silent for longer than its hold or a sample had no x or y, computed before thinning as for Map 2D: between two rows of one segment the robot was there, and after the last row of a segment it is shown for the hold of the topic. `c` is the value of `color` at the pose (for another topic the previous sample within its hold), null without one. A topic without an orientation gives the identity, without a z it gives 0; samples without x or y are left out |
| `GET .../joints` | `entry`, `t` | `SceneJoints` `{ "t_ns", "positions": { "<joint>": <rad> } }` of the latest message not after `t`, `null` before the first one |
| `GET .../overlays` | `t`, `pose_entry` | `SceneOverlays` `{ "goals": [{ entry, t_ns, x, y, z, yaw }], "paths": [{ entry, t_ns, points: [[x, y, z]] }] }`, the latest message of each topic not after `t`, sorted by entry |

Overlays are those of Map 2D: goals are the topics other than `pose_entry` that have a position in
their main table and `goal` in their name, paths are the lists of positions inside a message (the
poses of a `nav_msgs/Path`) of the other topics. A topic without a message by `t` is left out. A
`pose_entry` the session does not have excludes nothing.

Errors: those of the session (`404 session_not_found`, `409 not_ingested`, `409 stale`),
`400 unknown_entry`, `400 unknown_field` (`color`), and `400 invalid_request` for a missing or
malformed parameter, an empty window, `max_points` below 2, a `color` that is no number, or an
`entry` without a position (`pose`) or without joint states (`joints`).

## Export

`POST /sessions/{key}/export` with an `ExportRequest` `{ "request": QueryRequest, "format":
"csv" | "json" | "parquet" }` answers the view's data as a file: `Content-Disposition: attachment;
filename="<name>"` and the content type `text/csv; charset=utf-8`, `application/json` or
`application/vnd.apache.parquet`. The server writes the file to an unnamed temp file in
`<cache_dir>/tmp/` first and sends it only when it is complete, so any error is a JSON error with
its status, never a cut file after a `200`. The errors are those of `POST .../query`, and those of an
Only or Exclude condition that cannot be evaluated, which a query only lists in
`rde.failed_conditions`.

- Kinds: every view kind but Scene3d, which is `400 unsupported`.
- The request is checked before the session is looked up: a view of another `spec_version` is
  `400 unsupported_version`, a malformed one `400 invalid_request`. A failure while the temp file
  is written (a full disk, for example) answers that error and leaves no file behind.
- Map2d and Scatter: the columns of their points without the point limit ([query/points.md](query/points.md));
  with a bin on X or Y they give cells, as in the view.
- Bar, Histogram and binned Map2d and Scatter: the rows of the view without the limit on bins, so a bin
  that the view had to make wider has its own width in the file ([query/bins.md](query/bins.md)).
- Summary: the rows of the view ([query/summary.md](query/summary.md)).
- A time series with a field of a list of messages (`devices.data[].temperature`) and a base topic
  other than that of the list is `400 invalid_request`, although the view draws it. The list has several
  values at one time, so only its own topic can give the rows of the file, and that would leave out
  samples of the base topic (the Y topic with the most messages). Export the list in a time series of
  its own. A list of the base topic itself can stand beside fields of other topics.
- Full resolution: no downsampling and no row cap; `pixel_width` is ignored (any value passes).
  The conditions apply as in the view, but an Only or Exclude condition that cannot be evaluated
  fails the export with its error: a file cannot say that a filter is missing from it.
- Columns: a time series is the wide frame aligned on the default base topic (`t_ns`, `time_utc`
  as RFC 3339 UTC with 9 fraction digits, one column per Y field, then the tooltip fields, then
  `split`); a table gives every row of its query with the Table column names; events give the
  Events layout rows. In these, every enum column is followed by `<column>.label` (empty or null for a
  value without a label); the points of Map2d and Scatter give an enum on X, Y, color or size as its
  code and the split as its label.
- CSV: header line, `,`, `\n`, null as an empty field, RFC 4180 quoting, floats in shortest round
  trip form, `nan`, `inf`, `-inf`; an integral float is written without `.0` (`5`), so spreadsheets
  and pandas may read a column of such values as integers. List and struct columns are JSON text.
- JSON: one array of row objects with the CSV header as keys, null as `null`, floats as numbers
  (`5.0`), non finite floats as the strings `nan`, `inf`, `-inf`, lists as arrays.
- Parquet: zstd.
- Rows of a series on header stamps whose stamp is null are left out without a count (ruling
  R-M2-3): a file has no metadata channel, the view shows the count. A time series, Map2d or Scatter
  on stamps evaluates the conditions over the window widened by the stamp latency of its series and of the
  base topic, so base rows near the window edges keep their conditions.
- File name (`rde_query::export_file_name`): `<session name>_<title, or the kind when the title is
  empty>.<csv|json|parquet>`, `:` of the session name replaced by `-`, every other character
  outside `[A-Za-z0-9._-]` by `_`, at most 200 bytes with the extension kept.

## Workspaces and templates

A saved workspace lives in the cache of its session, `<cache_dir>/sessions/<key>/workspaces/<name>.json`,
so the session must be ingested (`409 not_ingested` or `409 stale` otherwise), and removing the
cache removes it. Ingesting the session again keeps its saved workspaces (they move into the new
cache, see [cache.md](cache.md)). `<name>` is 1 to 64 characters of `[A-Za-z0-9_-]` (`400 bad_workspace_name`,
checked before any file name is built); the autosave is `default`.

- `GET .../workspaces/{name}`: the workspace with its `revision`, `204 No Content` (empty body, no
  revision) when none is saved: a session without a saved workspace is no error. The first `PUT`
  then sends revision 0.
- `PUT .../workspaces/{name}`: the body is a `Workspace` whose `name` is the one of the path
  (`400 invalid_request` otherwise); `workspace_version` and the `spec_version` of each view must
  be 1 (`400 unsupported_version`), the window and the pinned intervals of the views must not be
  empty (`400 invalid_request`). Unknown fields are dropped. While an ingest of the session is
  queued or running the answer is `409 ingesting` (the ingest replaces the cache dir at its end). The server writes it to a temp file
  in the same folder and renames it, so a reader never sees half a file, and answers the saved
  workspace.
- Revision: `Workspace.revision` (a `u64`) is owned by the server. The saved file carries it, and
  GET answers it. A PUT sends the revision it was based on: the one its GET or its last PUT
  answered, `0` (or no `revision`) when it saw no saved workspace. Under one server wide lock the
  server compares it with the saved revision (`0` when there is no file, and for a file saved by
  RDE 0.1.0, which has no `revision`; no migration is needed); on a mismatch it writes nothing
  and answers `409 workspace_conflict` with `details: {"revision": <saved>}`, else it saves the
  workspace as revision saved + 1 and answers it. So two tabs that saved from the same revision
  cannot both win: the second learns of the first. To overwrite on purpose a client PUTs again
  based on the revision of `details`. Templates and exported files carry `revision: 0`; it means
  nothing there. The web UI stops its autosave of the session on `workspace_conflict` and asks
  the user to load the saved copy or keep theirs (it never retries it), except when an earlier PUT
  of its own got no answer and the saved copy equals what it sent: then it goes on from the saved
  revision; `409 ingesting`,
  `not_ingested` and `stale` stay retried as before, told apart by the code.
- `GET /templates`: the `*.json` files of `templates_dir` (`docs/configuration.md`) that parse as
  workspaces, sorted by file name, read on every request; a file that does not parse is left out
  with a log warning, a missing folder gives `[]`.
- `POST .../templates/{id}/bind`: binds the template `<templates_dir>/<id>.json` to the topics of
  the session and answers the `BindResult`: a fresh workspace and what could not be bound. It
  saves nothing. The rules are in [templates.md](templates.md).

## Host allowlist

Every request (API, WebSocket and web UI) whose `Host` header names another host than
`localhost`, `127.0.0.1`, `[::1]` or a name of the config key `allowed_hosts`
(`RDE_ALLOWED_HOSTS=app,rde.lan`) gets `403 forbidden_host`. The comparison ignores case and the
port. A request without `Host` passes (HTTP/1.0 health checks send none); over HTTP/2 the authority
of the request URI is checked in its place. A WebSocket upgrade, and a request with another method
than GET or HEAD, whose `Origin` header names a host outside the same allowlist (`Origin: null`
included) also gets `403 forbidden_host`; without `Origin` (curl, scripts) it passes. This guards
against DNS rebinding and against other sites using the events WebSocket or starting ingests, see
decision [0017](decisions/0017-host-allowlist.md).

## Session warnings

`SessionWarning { code, count, detail }`: `count` is the number of occurrences, `detail` is
machine readable and never shown as it is (empty where the table says nothing).

| code | detail |
|---|---|
| `leftover_directory` | the directory name |
| `cut_tail` | |
| `truncated_stream` | decoded bytes |
| `used_backup` | `main_missing` or `main_shorter` |
| `plain_and_zst` | |
| `bad_record` | `<index>:<line>:<reason>` |
| `unreadable_entry` | the reason, for example `empty file` |
| `manifest_unreadable` | the reason; the entry of the report row is `manifest` |
| `old_format` | |
| `unresolved_type` | the entry name; one warning per topic, `count` 1 |
| `clock_backwards` | |
| `voxel_history_break` | `delta_before_full`, `sequence_gap:<a>:<b>` or `new_session` |
| `voxel_cache_failed` | why the voxel cache (keyframes and index) could not be built; the ingest succeeded and the rest of the session is complete. To rebuild it, remove the cause and ingest the session again (`POST /sessions/{key}/ingest`, saved workspaces are kept) |
| `voxel_level_left_out` | the edge in meters of a level of `voxels.lod_levels` the voxel map does not have, being no multiple of its recorded resolution |
| `archive_damaged` | where a cut or damaged `.tar.xz` stops: the path of the first file not kept, or `after <path>` of the last one kept when a cut falls between files; the files before it are in the cache |

A code carries at most 20 warnings with distinct details per entry; past that one more warning of
the code has the detail `<N> more` (`N` occurrences), so `report.json`, `GET /sessions` and the
events socket carry at most 21 per code and entry.

Topic note codes (`TopicNote { code, params }`) are listed in `docs/cache.md` (M1.12).

## Generated TypeScript types

Every type that crosses the API derives `ts_rs::TS` with `#[ts(export)]`. The files are written to
`frontend/src/model/generated/` (one `<Type>.ts` per type, the types of `rde-formats` and
`rde-schema` that the API types use included) and are committed. Never edit them by hand.

```bash
./dev cargo test -p rde-model export_bindings    # regenerate
./dev pnpm typecheck                              # the frontend still compiles against them
```

The directory is set by `TS_RS_EXPORT_DIR` in `backend/.cargo/config.toml`. ESLint and Prettier
ignore it, so the files stay exactly as ts-rs writes them.

### CI check

The `bindings` job of `.github/workflows/ci.yml` runs the regeneration command and fails when
`git diff` or `git status` shows a change in `frontend/src/model/generated`, so a change of an API
type needs the regenerated files in the same commit. The job turns on by itself once
`backend/crates/rde-model/src/api.rs` exists. Locally:

```bash
./dev cargo test -p rde-model export_bindings && git status --porcelain frontend/src/model/generated
```

prints nothing when the committed files are current.
