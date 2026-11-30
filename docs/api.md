# API

The JSON the backend exchanges with the frontend: conventions, the types that cross the API and
the TypeScript bindings generated from them. The endpoints of `rde-server` (paths, request and
response bodies, status codes, the events WebSocket) are added to this page by the server task
(M1.15).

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
The list of codes is added with the
endpoints (M1.15).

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
