# Session cache

What `rde ingest` and the server write for every ingested session, documented for reading it
from Python, DuckDB or a notebook. Every table is a plain Parquet file (zstd), every other file is
JSON or raw bytes, so no RDE code is needed to read a cache.

The converted data can be made again from the sessions at any time. The saved workspaces
(`workspaces/` below) cannot: they exist only here, so keep them when you delete a cache by hand.

## Layout

```text
<cache_dir>/sessions/
  <key>/                       a complete cache of one session
    meta.json                  written last: a dir with meta.json is complete
    schema.json                topics, fields, units, enums, roles, timing, notes
    report.json                what each entry gave, with warnings
    tables/<entry>.parquet     main table of an entry
    tables/<entry>__<field>.parquet   child table of a message array field
    events.parquet             state bands, counter steps, gaps, voxel breaks
    voxels/<entry>/updates.bin payloads of a voxel stream entry, as recorded
    voxels/<entry>/...         keyframes, deltas and their index, see "Voxel cache"
    workspaces/                saved workspaces (written by the server)
  <key>.tmp-<pid>-<n>/         an ingest in progress, or an old cache being removed
  <key>.kept-<pid>-<n>/        an old cache kept because its workspaces could not move (see below)
  <key>.failed.json            {"code": "...", "reason": "..."} of the last failed ingest of <key>
<cache_dir>/locks/
  <key>.commit.lock            held while an ingest of <key> puts its cache in place
<cache_dir>/tls/               the self signed https certificate (configuration.md, "Https");
                               key.pem is a private key, leave it out when you share a cache
```

`<key>` is the session name with every character outside `[A-Za-z0-9_-]` replaced by `_`, then
`-` and the first 12 hex digits of the fingerprint, for example
`00000000000000000003_2026-08-08_12_58_01-ab12cd34ef56`. The fingerprint is a SHA-256 over the
source name, its kind and its file listing (path, size and mtime of every file of a directory;
size and mtime of an archive), so any change of the recorded files gives a new key and a new
ingest.

An ingest writes into a staging dir `<key>.tmp-<pid>-<n>/` and renames it to `<key>/` at the end,
so a reader never sees a half written cache. A staging dir holds a locked `.lock` file while its
ingest runs; the server removes the unlocked `.tmp-` dirs (left by a killed ingest) at startup.
One that holds `workspaces/*.json` (the process died between moving an old
cache aside and moving its workspaces) is renamed to `<key>.kept-<pid>-<n>/` instead. Two ingests
of the same key (the CLI and the server, for example) put their caches in place one after the other:
each holds `<cache_dir>/locks/<key>.commit.lock` while it replaces `<key>/`, and the second one
replaces the cache of the first.
A failed ingest leaves no new `<key>/` and no `.tmp-` dir, only `<key>.failed.json` (`code`: the
error code the UI translates, see "Ingest failure codes" in [api.md](api.md); `reason`: the error
text; a file without `code`, written before codes existed, reads as `internal`); the next
successful ingest of the key removes it. An older `<key>/` with its saved workspaces stays as it
was: a cache of the current versions can still be opened, an out of date one shows the failure
(`Failed`) instead of `Stale` until an ingest works. Ingesting a session again replaces `<key>/` as
a whole,
except its saved workspaces: they move file by file into the new `<key>/workspaces/` (a name that
is taken gets the hex part of the key); on a disk without hard links, such as exFAT or FAT, they are
copied; when one cannot move, the old cache is kept as
`<key>.kept-<pid>-<n>/` and the log names it.

A `.kept-` dir is never removed by RDE, and the server logs a warning for each one at every start.
Its saved workspaces are in `<key>.kept-<pid>-<n>/workspaces/*.json`: copy the ones you want out
of the cache and open them with Import (Export menu, "Import workspace"), then delete the
`.kept-` dir by hand.
A successful ingest also removes the caches of earlier versions of the same session: the other
keys of the same name whose `meta.json` has the same `source_path` (a session still being
recorded, or touched, gets a new key). Its saved workspaces move file by file into the new
`<key>/workspaces/`; a name that is taken there gets the hex part of the old key
(`w.json` becomes `w-<12 hex>.json`), so nothing is overwritten, and a cache that still holds a
workspace file after the move is kept. The web UI loads only `default.json`, so such a copy of the
autosave is not shown: to get it back, copy
`<cache_dir>/sessions/<key>/workspaces/default-<12 hex>.json` out of the cache and open it with
Import (Export menu, "Import workspace"). A cache whose own
ingest runs is kept, and so is one with a later `fingerprinted_at` (it holds newer files: an
ingest of older files that ends last does not remove it). A session of the same name in another folder of the data dir has another
`source_path` and is never touched.

## meta.json

| Field | Meaning |
|---|---|
| `cache_version` | layout of the files (`CACHE_VERSION`) |
| `ingest_version` | meaning of the content (`INGEST_VERSION`, see "Ingest versions") |
| `session_name` | session name as recorded (with `:` where the recorder wrote one) |
| `source_path` | canonical path (absolute, symlinks resolved) of the session directory or archive given to the ingest; the path as given when it cannot be resolved |
| `source_kind` | `"dir"` or `"tar_xz"` |
| `fingerprint` | full SHA-256 hex of the source (see Layout) |
| `fingerprinted_at` | RFC 3339 UTC time the ingest started and took the fingerprint, nanoseconds: the age of the files the cache holds |
| `ingested_at` | RFC 3339 UTC time the cache was complete, nanoseconds |
| `start_ns`, `end_ns` | session bounds, as in `schema.json` |
| `timing` | the `[timing]` settings the ingest used (`docs/configuration.md`); the CLI uses the defaults. A cache whose `timing` differs from the settings of the reader, or that has none, is `stale`, so the next ingest makes it match |
| `voxels` | the `voxels.*` settings the voxel caches were built with (`docs/configuration.md`); the CLI uses the defaults. Only in a session with a voxel entry, and then a cache whose `voxels` differs from the settings of the reader is `stale`, as with `timing` |
| `recorder` | what the session manifest says about the recorder (format v4): `revision` (git revision of the rover software, or `unknown`), `hostname`, `start_time_utc` (RFC 3339, milliseconds), `timezone`, `utc_offset_s`; left out without a readable manifest |

All times in the cache are nanoseconds since the Unix epoch (UTC), as the recorder writes them.

## schema.json

The `SessionSchema` of the session (the TypeScript type `SessionSchema` in
`frontend/src/model/generated/`):

- `session_key`, `start_ns` (the earliest header `start_timestamp` or first receive time of any
  entry), `end_ns` (the latest receive time of any entry).
- `topics`: one per entry of the session, sorted by entry name, also for entries without records
  (header only files, unreadable files: `count` 0, an empty main table). A topic has `entry`,
  `full_type` and `short_type` (null when the type could not be resolved), `resolved_by`
  (`manifest`, `header_name`, `field_set` or `unresolved`), `format` (`rdm-yaml-v1` to
  `rdm-yaml-v4`, empty for an unreadable file), `count`, `rate_hz`, `first_ns`, `last_ns` (receive
  times of the first and last row in file order), `has_stamp`, `timing`, `fields`, `children` and
  `notes`.
- `timing`: `class` is `{"type":"periodic","median_interval_s":...}` or `{"type":"on_change"}`,
  `hold_s` how long a sample stays valid (2.5 median intervals for a periodic topic, until the
  session end for an on change topic, 0 without samples), `decided_by` (`semantics`, `data`, or
  `manifest` from format v4 on).
- `fields`: one per column of the main table that the UI shows: `field` (the field reference,
  `<entry>.<path>`), `column` (the Parquet column name), `ty` (`bool`, `int`, `uint`, `float`,
  `text`, `enum`, `float_list`, `int_list`, `text_list`), `unit`, `label`, `enum_labels`
  (`[[value, "LABEL"], ...]` for `enum` columns, from the constants of the message), `role`,
  `derived`, `min`, `max`, `null_count`.
- `children`: one per child table, `{ table, field, fields, position, element_key }`: `position` is
  the index of the list among the fields of its object in the message definition (for a type found
  from the records: among the sorted fields), `element_key` the column that tells the elements
  apart (`device_name`, from the [semantics](schemas.md#semantics)), left out when only the list
  index does.

## Tables

`tables/<entry>.parquet` is the main table of an entry: one row per kept record, in the order of
the file (receive times can step back, see `clock_backwards`). Its first columns are:

| Column | Type | Meaning |
|---|---|---|
| `row` | UInt64 | row number, 0, 1, 2, ... |
| `t_ns` | Int64 | receive time of the record (recorder clock) |
| `stamp_ns` | Int64, nullable | `header.stamp` of the message, else a top level `stamp` |

Then one column per leaf field, named by its dotted path (`pose.position.x`,
`header.frame_id`). Lists of primitives are list columns (`position`, `cpu_percent`). Enum fields
are Int64 columns with `enum_labels` in `schema.json`. A field missing in a record is null. A
field a record has and the resolved type lacks is not stored (topic note `extra_fields`). A
message without fields (`std_msgs/Empty`) has no column: the recorder writes the placeholder
`structure_needs_at_least_one_member: 0` for it, which is not stored.

A message array field (`data[]` of a CAN status message) becomes a child table
`tables/<entry>__<field>.parquet` with one row per element:

| Column | Type | Meaning |
|---|---|---|
| `parent_row` | UInt64 | `row` of the main table the element belongs to |
| `t_ns` | Int64 | receive time of that record |
| `idx` | UInt32 | index of the element in its list |
| `parent_idx` | UInt32 | second level tables only (`<entry>__<a>__<b>`): `idx` of the enclosing element |

followed by the element's fields. Arrays nested deeper than two levels are not stored (topic note
`late_field_not_stored`). Join a child table to its main table on `parent_row = row`.

Tables are written as a stream of row groups while an entry is read, so a large topic has
several row groups; the row order is still the file order.

```python
import pandas as pd, json
cache = "/path/to/cache/sessions/<key>"
schema = json.load(open(f"{cache}/schema.json"))
pose = pd.read_parquet(f"{cache}/tables/robot_pose.parquet")
```

## events.parquet

| Column | Type | Meaning |
|---|---|---|
| `entry` | Utf8 | entry name |
| `kind` | Utf8 | `state`, `counter`, `gap`, `voxel_break`, `voxel_validity`, `voxel_resolution` |
| `field` | Utf8, nullable | field reference of a `state` or `counter` row; null for `gap` and the voxel kinds |
| `t0_ns`, `t1_ns` | Int64 | start and end of the event (equal for a point event) |
| `label` | Utf8 | see below |
| `value` | Int64, nullable | the value of a `state` or `counter` row; 1 (valid) or 0 of a `voxel_validity` row |
| `element` | Utf8, nullable | the list element of a child table field, see "Events of list elements"; null for a main table field, `gap` and the voxel kinds |

Rows are sorted by `t0_ns`.

- `state`: one row per run of equal values of an enum or bool field, or of an integer field with
  role `state` (on a float or text field the topic gets the note `state_role_ignored`, on a list the role has no effect), from its first
  sample to the first sample of the next run (or the session end); `label` is the enum label,
  `true`/`false`, or the number.
- `counter`: one row per change of a `counter` role field (the first sample is the baseline);
  `label` is `+<delta>`, or `reset` when it went down.
- `gap`: a silence of a periodic topic, from `hold_s` after the last sample to the next one;
  `label` is `silent`.
- `voxel_break`: a break of a voxel stream's history at that record; `label` is
  `delta_before_full`, `sequence_gap` or `new_session` (see `voxel_history_break`).
- `voxel_validity` (lane `voxel_validity:<entry>`): one row per stretch of the voxel history
  ([Voxel cache](#voxel-cache)): `valid` with `value` 1, or why there is no map with `value` 0:
  `no_initial_full`, `sequence_gap`, `new_session`, `resolution_mismatch`, `decode_error`,
  `map_too_large`.
- `voxel_resolution` (lane `voxel_resolution:<entry>`): a point event at the start of every
  segment (a valid stretch with one voxelizer session and resolution), `label` like `0.02 m`.

### Events of list elements

A `state` or `counter` field of a child table is followed per list element, and `element` names
the element:

- the value of the table's `element_key` column as text (`left_front`), so the events of a device
  stay together when the order of the list changes;
- the index in the list (`3`) when the table has no `element_key`, or the key is empty;
- `<key>#<index>` for the second and later elements of one message with the same key;
- `<outer index>/<key or index>` in a second level table.

An element that a message lacks ends its state run at the time of that message (its value is not
known from there on), and its counter keeps the last value until the element is back.

## Voxel streams

An entry whose type has a field with role `voxel_stream` (`r3v_interfaces/VoxelMapUpdate`) keeps
its payloads out of the table. Every record's `data` bytes are appended to
`voxels/<entry>/updates.bin` exactly as recorded (still zstd compressed when the record's
`compression` is ZSTD), and the main table has two columns in place of `data`:

| Column | Type | Meaning |
|---|---|---|
| `data_offset` | UInt64 | byte offset of the payload in `updates.bin` (not listed in `fields`) |
| `data_len` | UInt64 | payload length in bytes (`fields`: label "data size", unit `B`, role `voxel_stream`) |

The other columns (`session`, `sequence`, `kind`, `compression`, `resolution` and the header) are
ordinary columns. `data_len` carries the role `voxel_stream` of the payload it stands for, so a
topic is a voxel stream when one of its `fields` has that role. The payload of row `k` is `updates.bin[data_offset[k] : data_offset[k] +
data_len[k]]`.

## Voxel cache

At the end of reading a voxel entry the ingest replays its history (crate `rde-voxels`) and writes
next to `updates.bin`:

```text
voxels/<entry>/
  index.parquet            one row per keyframe and delta
  keyframes/<t_ns>.bin.zst the whole map after every update up to t_ns: a FULL payload, zstd
  deltas.bin               the applied DELTAs
  validity.json            where the history can be trusted
  lod/<level>/keyframes/   the same for the coarser levels of detail
  lod/<level>/deltas.bin
  first_seen.bin.zst       when each voxel was first set
```

A keyframe is written at every FULL, after `voxels.keyframe_period_s`, and after
`voxels.keyframe_changed_blocks` changed blocks. There is none where the map is not valid. The map
at a valid time `t` is the latest keyframe not after `t` in the same valid stretch, with the deltas
`(keyframe t_ns, t]` applied in order. Receive times that step back count as the latest time before
them, so the times of the cache never decrease.

`deltas.bin` is a run of records, little endian: `i64 t_ns`, `u32 n`, then `n` blocks of 16 bytes
as in a DELTA payload ([data-formats.md](data-formats.md#voxel-stream)). A heartbeat has `n` 0.

| Column of `index.parquet` | Type | Meaning |
|---|---|---|
| `lod` | UInt8 | level of detail, 0 is the recorded resolution (see "Levels of detail") |
| `t_ns` | Int64 | receive time of the update |
| `sequence`, `session` | UInt64 | of the update |
| `kind` | Utf8 | `keyframe` or `delta` |
| `offset` | UInt64 | of the record in `deltas.bin`; 0 for a keyframe |
| `len` | UInt64 | bytes of the record, or of the compressed keyframe file |
| `blocks` | UInt32 | blocks of the record, or of the map |
| `segment` | UInt32 | index into `segments` of `validity.json` |

`validity.json` is `{"validity": [...], "segments": [...], "lod_levels": [...], "replaced_ns":
[...], "final_map": {...}}`: `lod_levels` is `voxels.lod_levels` of the ingest, `replaced_ns` the
times of the FULLs that replaced the map inside a segment (no run of deltas leads over them), and
`final_map` the voxels per level (`voxels_per_level`) and the box (`min`, `max`, meters in the r3v
world) of the map at the end of the last segment. A stretch of `validity` is half open:
`t0_ns`, `t1_ns`, `valid`, `reason` (null when valid, else as the `voxel_validity` labels),
`session`, `resolution`. A segment has `t0_ns`, `t1_ns`, `session`, `resolution`. The history ends
1 ns after its last update.

When the cache cannot be built the session is complete without it and the entry has the warning
`voxel_cache_failed`. `POST /sessions/{key}/ingest` ([api.md](api.md)) ingests the session again
and builds it.

The build holds the map, its coarser levels, the first seen times of the voxels that changed and
one update in memory, whatever `ingest_memory_budget_mib` says. What that takes depends on how the
map came to be:

- One large FULL (no voxel changes afterwards, so no first seen times): 300 MiB of payload (9600
  groups, 11 million blocks) adds about 890 MiB during the ingest.
- A map grown by DELTAs, where every block has first seen times: the build alone adds about 140 to
  190 MiB per million blocks of 4x4x2 voxels (measured in a debug build at 2 and 4 million blocks,
  `rde-voxels/tests/memory.rs`; the spread comes from hash tables that grow by doubling).

So a map grown by DELTAs is supported up to about 5 million blocks within the 1024 MiB of the
`small` profile and about 20 million within 4096 MiB (extrapolated from the sizes above, and
without the memory of the rest of the ingest). Larger maps need more than that budget. Backlog: a
more compact in-memory form of the first seen times.

Whatever the memory, a map also has to fit a keyframe: at most 1 GiB of FULL groups, uncompressed.
A group is a cube of 64 voxels per edge (1.28 m at 0.02 m) and takes 32,784 bytes however few of its
voxels are set, so the limit is 32,752 cubes with at least one voxel: about 53,000 m2 of ground at
0.02 m when it is one cube high, less with slopes and walls. When the map of a due keyframe is
larger, the valid stretch ends at that update with the reason `map_too_large` and starts again with
the next FULL that fits; the cache keeps everything before it.

### Levels of detail

The edge of level 0 is the resolution a segment was recorded at; the first of `lod_levels` stands
for it. Every further entry is one more level: a coarse voxel is set when at least one of its
recorded voxels is (the rule of r3v-voxelizer). A level finer than the recorded resolution
collapses to it and is read from level 0, so nothing is stored for it. A level that is no multiple
of the resolution is left out of that segment (warning `voxel_level_left_out`), and the levels
after it move up by one. A coarse level has a keyframe at the times of level 0 and a delta record
only for an update that changed it; its rows of `index.parquet` have its `lod`.

### First seen

A voxel that never changed within its segment is not stored: one that is in the map and not in
the file was there from the start of the segment. `first_seen.bin.zst` has one section per
segment, in order, little endian: `u32` segment, `i64`
start of the segment in ns, `u64` number of blocks, then per block `i32 x, y, z`, `u32` mask of the
voxels recorded and 32 times `u16`: the whole seconds from the start of the segment to the first
time the voxel of that bit was set (65535 and later read as 65535, 0 for a bit not in the mask).
A voxel that is removed later keeps its time.

### Coverage table

The ingest also writes `tables/<entry>_coverage.parquet` from the map at the end of the last
segment, and lists it in `schema.json` as a topic of its own ([data-formats.md](data-formats.md#coverage-table)).
It is left out when the session has a recorded entry of that name, or the voxel cache failed.

## report.json

The `IngestReport`: `session_key`, `seconds` the ingest took, and per entry `entry`, `file` (the
file that was read, relative to the session, for example `robot_pose.yaml.zst` or
`robot_pose.backup.yaml`), `format`, `records` (rows kept) and `warnings`.

## Warning codes

Warnings are `{ "code", "count", "detail" }`, one per code and detail, `count` = occurrences.
The UI translates `sessions.warning.<code>`; `detail` is machine readable. `report.json` holds the
per entry ones; the codes marked "session list only" are added by the sessions API.

| Code | Detail | Meaning |
|---|---|---|
| `leftover_directory` | the directory | a session directory next to its archive; the archive is used (session list only) |
| `cut_tail` | | the last record was cut and dropped (also a single record file that lacks a top level field of its type, and from format v4 on any last record that lacks a leaf of its type which the first record has) |
| `truncated_stream` | decoded bytes | a zstd stream ends inside a frame (a killed recording); the records before are kept |
| `used_backup` | `main_missing` or `main_shorter` | the backup file was read instead of the main file |
| `plain_and_zst` | | both `<file>` and `<file>.zst` exist; the `.zst` one is read |
| `bad_record` | `<index>:<line>:<reason>` | a record that does not parse was skipped; or, as `<row>::voxel payload is not a byte list`, the row of a voxel entry is kept but its payload is not stored (null `data_offset`/`data_len`) |
| `unreadable_entry` | the reason (`empty file`, `header cut`, ...) | the file could not be read at all |
| `manifest_unreadable` | the reason | `manifest.yaml` (format v4) does not parse or is of a later version; types and timing come from the data only. The entry of the report row is `manifest`, a reserved name that is never a topic |
| `old_format` | | `count` entries are in format v1 (no `type:` line); session list and `rde inspect` only |
| `unresolved_type` | the entry name | no message type fits, columns are inferred from the records; session list only, one per topic |
| `clock_backwards` | | the receive time stepped back `count` times; rows keep the file order |
| `voxel_history_break` | `delta_before_full`, `sequence_gap:<a>:<b>` or `new_session` | a DELTA before the first FULL of a session, a sequence step from `a` to `b` other than +1, a new voxelizer session |
| `voxel_cache_failed` | the reason | the voxel cache of the entry (keyframes, deltas, index) could not be built; the tables and `updates.bin` are complete |
| `voxel_level_left_out` | `0.08` | a level of `voxels.lod_levels` (meters) is no multiple of the resolution of a segment, so that segment does not have it |
| `archive_damaged` | the first file not kept, or `after <path>` of the last one kept | a `.tar.xz` is cut or damaged; every file completed before the damage is in the cache, the rest is not (nor the last file before damage that shows up between two files, when the copy holds wrong bytes). Its row in `report.json` has `records` 0 and an empty `format`. An archive without one complete file fails the ingest |

A code carries at most 20 warnings with distinct details per entry (`MAX_WARNING_DETAILS`); the
occurrences past that go to one more warning of the code with the detail `<N> more`, so a file
with many bad records does not grow `report.json` without bound.

## Topic note codes

Notes are `{ "code", "params" }` in `topics[].notes`; the UI translates `topics.note.<code>`.

| Code | Params | Meaning |
|---|---|---|
| `derived_from_voxel_map` | `entry` | the topic is a table RDE computed from the final voxel map of `entry`, see "Voxel cache" |
| `receive_time_resolution` | `resolution_ms` | receive times are sampled at this resolution (every topic) |
| `type_by_field_set` | `full_type` | the type was found by the set of fields |
| `type_inferred` | | no type fits; columns come from the first records |
| `recorder_deserialization_failed` | `count` | records the recorder wrote as `"Deserialization failed!"` |
| `value_did_not_fit` | `count` | records whose value did not fit the columns |
| `late_field_not_stored` | `path`, `count`, `infer_rows` | a field first seen after the columns were fixed |
| `extra_fields` | `paths`, `path_count`, `count` | records had fields the resolved type lacks; their values are not stored. `paths`: the first 20 such field paths (sorted, `a[].b` inside message arrays), `path_count`: how many paths there were, `count`: records with at least one |
| `timing_periodic` | `median_interval_s`, `hold_s`, `decided_by` | the topic is periodic |
| `timing_on_change` | `decided_by` | the topic changes on events |
| `stamp_other_clock` | `median_offset_s` | the median of `abs(stamp_ns - t_ns)` is above 10 s: the stamps come from another clock (a simulation) |
| `derived_column_exists` | `name`, `column` | a derived field was not added because the column exists (M3.2) |
| `state_role_ignored` | `field` | the field has role `state` and is a float or a text, so it gives no state bands |
| `recorder_filter_period` | `filter_period_s` | the recorder kept at most one message per period (format v4) |
| `manifest_type_differs` | `manifest_type`, `resolved_type` | the manifest names another type than the one used (format v4) |

## Versions

- `CACHE_VERSION` (in `meta.json` as `cache_version`) changes when the files change shape: a new
  file layout, a renamed or retyped fixed column. Readers of another layout must not read the
  cache.
- `INGEST_VERSION` (`ingest_version`) is raised by one whenever the content of a cache changes
  meaning: other rows kept, other columns, other timing or warnings for the same recording. A
  cache with another version of either number has the status `Stale` (`Failed` when ingesting it
  again failed) until it is ingested again; the
  versions are not part of the key.

Every change of `INGEST_VERSION` adds a row below. Tasks that raise it on parallel branches
renumber when they merge: the second one takes the previous highest version plus one, for its
constant and its row.

### Ingest versions

| Version | Task | Change |
|---|---|---|
| 1 | M1.12 | first cache layout |
| 2 | M1 final fixes | `data_len` of voxel streams has role `voxel_stream`; topic note `extra_fields`; `std_msgs/Empty` found by the recorder's placeholder field in v1 (no placeholder column); `file` in `report.json` entries; caches of earlier versions of a session are removed; canonical `source_path`; `fingerprinted_at` in `meta.json` |
| 3 | M3.2 | derived columns yaw, pitch, roll, speed ([derived-fields.md](derived-fields.md)); position roles of `geometry_msgs/Pose` and of the poses of `nav_msgs/Path`; units of `scorpio_interfaces/RouterboardLink` |
| 4 | M3.25 | `events.parquet` has the column `element` and rows of list elements (`state` and `counter` fields of child tables); `position` and `element_key` of child tables in `schema.json`; role `state` only on bool, integer and enum fields, else the topic note `state_role_ignored` (`cache_version` 2) |
| 5 | M4.9 | session manifest of format v4: `resolved_by` `manifest`, timing decided by the manifest for latched entries, notes `recorder_filter_period` and `manifest_type_differs`, `recorder` in `meta.json`, warning `manifest_unreadable`; the last record of a v4 entry is dropped when it lacks a leaf of its type |
| 6 | M6.4 | voxel cache (`index.parquet`, `keyframes/`, `deltas.bin`, `validity.json`); events `voxel_validity` and `voxel_resolution`; `voxels` in `meta.json` |
| 7 | M6.5 | voxel cache: levels of detail (`lod/`), `first_seen.bin.zst`, `lod_levels`, `replaced_ns` and `final_map` in `validity.json`; the coverage table as the topic `<entry>_coverage` |
