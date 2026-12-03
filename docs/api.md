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
  (`#[ts(type = "number")]`); timestamps are nanoseconds since the Unix epoch and stay far below
  2^53 for any recording.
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
facts adds an optional `details` object next to `message`, present only where the code defines it.

| code | status | when |
|---|---|---|
| `not_found` | 404 | an unknown `/api` path, also the bare `/api` and `/api/` |
| `session_not_found` | 404 | no session of the data directory has the key (looked up again before answering) |
| `not_ingested` | 409 | the session has no cache yet, or its last ingest failed |
| `stale` | 409 | the cache was written by another ingest version or the session changed; ingest it again |
| `bad_request` | 400 | the request is malformed (a path that cannot be decoded, `GET /api/v1/events` without the WebSocket upgrade) |
| `method_not_allowed` | 405 | a known API path called with another method (`POST /api/v1/health`, `GET .../ingest`) |
| `forbidden_host` | 403 | the `Host` header names a host outside the allowlist (see "Host allowlist") |
| `internal` | 500 | anything else, for example a data directory that cannot be listed |

## Endpoints

Every path is below `/api/v1`. Bodies are JSON (`Content-Type: application/json`).

| Endpoint | Request | Response | Errors |
|---|---|---|---|
| `GET /health` | | `200 {"status":"ok","version":"<crate version>"}` | |
| `GET /sessions` | | `200 [SessionSummary]`, sorted by `relative_path` | `internal` |
| `POST /sessions/{key}/ingest` | empty | `202`, empty body | `session_not_found` |
| `GET /sessions/{key}/schema` | | `200 SessionSchema` | `session_not_found`, `not_ingested`, `stale` |
| `GET /sessions/{key}/report` | | `200 IngestReport` | `session_not_found`, `not_ingested`, `stale` |
| `GET /events` | WebSocket upgrade | one text message per `EventMessage` | `bad_request` |

`{key}` is a `SessionKey`. The server keeps an index of the sessions of the data directory by key;
`GET /sessions` rebuilds it, and a key the index does not know rebuilds it once more before the
answer is `session_not_found`. So a key from a bookmark works right after a restart.

### `GET /sessions`

`SessionSummary`:

| field | meaning |
|---|---|
| `key`, `name`, `kind`, `size_bytes`, `start_local`, `relative_path` | from the source: the session name (without `.tar.xz`), `dir` or `tar_xz`, bytes of the directory or archive, the start time in the name, the path below the data directory |
| `status` | `CacheStatus` of the cache; `{"type":"ingesting","progress":0.0}` while an ingest of the session is queued, then the fraction of bytes read |
| `warnings` | `SessionWarning`s, see below |
| `duration_s`, `topic_count`, `has_voxels` | from the cache when the session is ingested, else `null` |
| `formats` | distinct record formats of the topics, sorted (`["rdm-yaml-v3"]`); empty before ingest |
| `contains_zst` | whether a file of the session ends in `.zst`; for a directory from its file list; for an archive only after ingest, from the files the ingest read (`file` in `report.json`), `null` before (listing an archive means decompressing it) |

Warnings of a session:

- `leftover_directory` (detail: the directory) when a session directory sits next to the archive
  of the same name; always.
- Before ingest, for directories only: the warnings of the file names (`used_backup`,
  `plain_and_zst`), computed with the mapping of the ingest itself.
- After ingest: the warnings of `report.json` merged by code and detail over all entries (so
  `cut_tail` has `count` = the number of cut entries), then `old_format` (`count` = the number of
  topics in the v1 format, the same count as `rde inspect`) and one `unresolved_type` per topic whose type stayed unresolved (detail: the entry
  name, `count` 1).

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
Text the client sends is ignored. A client that falls far behind misses events (the server logs
it). When the server stops it closes every events WebSocket with close code 1001 (going away).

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
| `old_format` | |
| `unresolved_type` | the entry name; one warning per topic, `count` 1 |
| `clock_backwards` | |
| `voxel_history_break` | `delta_before_full`, `sequence_gap:<a>:<b>` or `new_session` |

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
