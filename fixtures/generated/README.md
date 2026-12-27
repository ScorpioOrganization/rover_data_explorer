# Generated fixtures

Every directory and every `<case>.expected.json` here is written by `rde-fixtures generate`
(crate `backend/crates/rde-fixtures`). Do not edit them by hand: the test
`committed_fixtures_are_current` fails when a file differs from what the generator writes.

```bash
./dev rde-fixtures generate --out ../fixtures/generated            # all cases
./dev rde-fixtures generate --out ../fixtures/generated --case cut_plain
```

Generation is deterministic: random values come from a ChaCha8 source seeded with the case name,
timestamps are fixed integers, and every case starts at 2026-11-29 10:00:00 local time (UTC+1).
Receive times are multiples of 100 ms plus a fixed sub tick offset per case (like the recorder's
time provider), header stamps are 0 to 90 ms earlier, and the field order of the messages is
shuffled once per file, as the recorder's hash map does.

## Layout

- `<case>/` is a data dir: it holds one or more sessions (directories, archives, or names that are
  no session). Session names use `_` instead of `:` in the time of day, because `:` cannot be
  checked out on Windows: `00000000000000000000_2026-11-29_10_00_00`. A test that needs the real
  names calls `rde_fixtures::write_case(case, tmp, NameStyle::Colon)`, which writes
  `<tmp>/<case>/` and `<tmp>/<case>.expected.json` with `:` in the names.
- `<case>.expected.json` is the truth the M1 tests compare with, see below.
- Entries with a made up type use the package `rde_test_msgs` (no real message has all the field
  kinds); every other type is the real one.
- Compressed files are written with the zstd and xz libraries bundled by the crates (`xz2` has the
  feature `static`, so liblzma is compiled from the vendored source and never taken from the dev
  image; a base image change cannot change the committed `.tar.xz` bytes), so their bytes
  differ from the rover's; frame structure, flush points and content are the recorder's.
- Total size is 6.46 MB after M6.4 (budget 8 MB, owner decision O6; no file above 1 MB).

## Cases

The "Rule" column names the part of [data-formats.md](../../docs/data-formats.md) a case exercises.

| Case | Content | Rule |
|---|---|---|
| `v1_basic` | 1 session, v1, plain, 60 s: `robot_pose` 1 Hz, `joint_states` 2 Hz with 19 joints, `rover_can_driver_devices_status` (7 devices), `errors_counter`, `autonomy_manager_state` (3 changes), `birds_eye_enabled` (header only) | Record grammar, v1 block lists |
| `v2_basic` | the same entries in v2 | Format versions (`type:` line) |
| `v3_basic` | the same in v3, plus `machine_resources`, `routerboard_base_link_2_4ghz` (3 s) and `path_planner_state` with exactly 1 record | v3 flow lists, single record file |
| `mixed_versions` | `robot_pose` v1, `joint_states` v2, `machine_resources` v3, `errors_counter` v3 in one session | Detection per file |
| `values_v3` | one entry per row of the value encoding table in v3: `nan`, `-nan`, `inf`, `-inf`, `0.000000`, `-0.000000`, `1e20`, `i64::MIN`, `u64::MAX`, bool, hex chars and the zero char `0`, char flow list with `0x0`, `uint8[]` and `octet[]` flow lists, `[]`, empty string and message arrays as `key:`, wstring as `"<unsupported type>"`, a `"Deserialization failed!"` record between good ones, `std_msgs/Empty`, a field order that changes from record to record | Value encoding table, quirk 1, 7 |
| `values_v1` | the v1 forms: block lists for primitive arrays (octets as hex elements), empty primitive array as `key:`, char block list with `- 0` | Value encoding table (v1, v2 rows) |
| `strings` | v3: inner quotes (`say "hi" now`, `abc"`, a lone `"`), empty string, block strings (`a\nb`, `a\n\nb`, `end\n` losing its newline, a line `  - timestamp: 1` inside a block), quotes and newlines inside a string array | Quirk 2 |
| `cut_plain` | v3 plain entries cut differently (names are the entry names, main and backup cut alike): in the timestamp line, after it, inside a nested message, after a newline with fewer fields, after a complete record, inside the header; single record complete, cut, and missing a top level field; an empty file | Quirk 5 (cut tail) |
| `cut_zst` | v3 `.yaml.zst`: `clean`, `cut_frame` (cut inside the last flush), `cut_mid_large_record` (a record above 300 KiB of text, the decoded text ends inside it), `concatenated` (two frames), `last_only` (standalone frame), `last_only_cut` | Per topic zstd while recording |
| `backups` | `main_missing`, `main_shorter`, `main_empty`, `backup_missing`, `main_longer`, `equal`, `plain_and_zst` | Files of a session, adapter contract 1 |
| `archives` | `S0.tar.xz` (complete, `.yaml.zst` inside, one path above 100 bytes), `S1.tar.xz` with `S1.tar.xz.partial` and a leftover `S1/`, `S2.tar.xz.partial` alone, `S3.deleting/`, `S4/` plain, `S5.tar.xz` whose top directory keeps `:` while the file name uses `_` (S0 to S5 stand for session names with indexes 0 to 5) | Session root, archives of earlier sessions |
| `header_only` | every file holds only its header: v1 headers, v2 and v3 headers with type names, one compressed last message only file | Files of a session (created at start) |
| `names` | sessions whose time of day uses `_`, `-`, `%3A` or U+F03A instead of `:`, plus a directory `notes/` and a file `readme.txt` that are no sessions | Session root (names copied through Windows) |
| `timing` | v3, 30 min: periodic 1 Hz, 2 Hz, 3 s and 10 s with 100 ms quantization jitter; a 2 Hz topic with one 60 s silence; on change entries; an irregular topic that repeats one value; one receive time step back by 5 s; `robot_pose` stamped by a simulation clock | Timestamps, spec "Topic timing" |
| `rdm_v4_complete` | format v4: the entries of `values_v3` (every value kind) with v4 floats, `.nan`, `.inf` and escaped strings, plus `robot_pose`, `joint_states` and `machine_resources` with random floats | Format v4, value encoding table |
| `rdm_v4_values` | v4 numbers: float64 shortest round trip (`0.30000000000000004`, `100.0`, `1e-07`, `1e+21`, `1e+05`, `10000.0`, `5e-324`), float32 (`0.1`, `16777216.0`, `3.4e+38`), `.nan`, `.inf`, `-.inf`, integers that stay integers, flow lists of floats, float32, specials, integers, bytes, booleans and `[]` | Format v4 floats |
| `rdm_v4_strings` | v4 strings on one line: `\"`, `\\`, `\n`, `\r`, `\t`, `\0`, `\xNN`, `\N`, `\L`, `\P`, UTF-8, the empty string, `a: b # c`, `key: [1, 2]`, a line that looks like a record start, strings in a string array | Format v4 strings |
| `rdm_v4_cut` | v4 plain entries cut like `cut_plain` (timestamp line, after it, nested message, fewer fields after a newline, after a complete record, header, the marker line without its newline) and single records; only the structural cut tail rule applies | Quirk 5 in v4 |
| `rdm_v4_manifest` | M4.9: one v4 session of 20 s (`joint_states`, `robot_pose`, `subsystems_status` with zstd) with its `manifest.yaml`, as a directory (`..01_`) and as an archive (`..02_`) where the manifest lies between the first two entries | Session manifest of format v4 |
| `rdm_v4_manifest_corrupt` | M4.9: the directory session of `rdm_v4_manifest` whose `manifest.yaml` ends inside the quoted `topic:` of the first entry | Unreadable session manifest |
| `voxels` | `voxels_recording.yaml.zst` (VoxelMapUpdate, v3, zstd 3): a DELTA before the first FULL, FULL, DELTAs, an empty DELTA heartbeat, a sequence gap, a new `session`, a FULL again and an empty FULL; payloads are real DELTA blocks and FULL groups (a floor and obstacles), `compression` ZSTD and NONE mixed | Voxel stream |
| `voxels_basic` | M6.4: session `..40_`, `r3v_voxels_recording.yaml.zst` (v3, zstd 3): a FULL, 20 DELTAs one second apart, a later FULL | Voxel stream, keyframes |
| `voxels_gap` | M6.4: session `..41_`: FULL, DELTAs, a sequence gap, FULL, a new voxelizer `session`, FULL, a FULL with `resolution` 0.08 | Voxel stream history breaks |
| `voxels_no_initial_full` | M6.4: session `..42_`: DELTAs for 10 s, then the first FULL | Voxel stream without initial FULL |
| `voxels_rover` | session `..44_`: `r3v_voxels_recording` with a FULL at 1 s and 20 DELTAs one second apart, and `robot_pose` once a second at (2, 2, 0.5) | Map colours from the height of the rover |
| `drive_short_v3` | the session of the v0.1 end to end test (M2.21, `frontend/e2e/v01-debug-drive.spec.ts`): one plain v3 session `00000000000000000001_2026-11-29_11_00_00` of 10 min; `vesc1_current` every 0.5 s at 5.0 A with one 42.0 at 300 s, `vesc1_temperature` every 10 s, `autonomy_manager_state` EXECUTE 30 s, HALT 180 s, EXECUTE 240 s, FINISH 540 s, `errors_counter` 0 then 1 at 180 s, `robot_pose` 1 Hz with header stamps, `rover_can_driver_devices_status` every 3 s with `left_front` and `right_front`, `path_planner_cancel_path` header only. `./run.sh demo` copies it into the demo data folder | The UI story of v0.1 (spec "How it works") |
| `m3_pose_gap` | M3.1: one plain v3 session `00000000000000000030_2026-11-29_10_00_00` of 180 s for the map and template tasks of M3; every header stamp equals the receive time. `robot_pose` 1 Hz at t = 0..59 and 120..179 (a 60 s hole; x = 0.5 t, then 1000 + 0.5 (t - 120) with yaw 90 degrees); `routerboard_base_link_2_4ghz` every 3 s (`signal_dbm` -60, -75, -90 in steps at 60 s and 120 s; `link_up` false from 150 s to 165 s); `ping_2_4_ghz` 1 Hz (5.0, then 50.0 from 60 s); `vesc1_current` 2 Hz (10.0, then 20.0 from 90 s); `autonomy_manager_state` 0, 1, 5, 1, 4 at 0, 10, 50, 130, 170 s; `errors_counter` 0, 2, 3; `is_path_follower_enabled`; `path_planner_set_goal`; `path_planner_path` (3 poses at 10 s, 2 poses at 130 s, the same 2 poses again at 175 s so that the cut tail rule keeps the 130 s record) | Gaps in a position series, topic start and end, event overlays |
| `m3_bins` | M3.1: one plain v3 session `00000000000000000031_2026-11-29_11_00_00` of 5 s: `probe` (`rde_test_msgs/Probe`, not in the registry) with float columns `x`, `y`, `v` (printed `1.000000`: an Int column without `bin` would be categorical) at t = 0..5 s, and `autonomy_manager_state` 0, 1, 2, 1, 5, 1 | Column type inference of an unresolved type, 2D bins |
| `m3_v1_no_pose` | M3.1: one plain v1 session `00000000000000000032_2026-03-21_23_20_39` of 20 s: no `type:` lines and no `robot_pose`; `vesc1_current` 2 Hz at 12.5, `errors_counter` 0 and 1, `machine_resources` and `routerboard_base_link_2_4ghz` every 3 s | v1 headers (no `type:`), a session without a pose topic |
| `rover_scene` | M6.7: one plain v3 session `..43_`: `robot_pose` at (1, 2, 0.5), (2, 2, 0.5) and (3, 2, 0.5) at 1, 2 and 3 s with identity orientation, `joint_states` with `shoulder` 0.5 and `elbow` -0.25 at 1 s, one `path_planner_set_goal` and one `path_planner_path` of three poses at 2 s | Scene data of the 3D view |

## expected.json

```json
{ "case": "cut_plain", "generator_version": 1,
  "sessions": { "<name on disk>": { "kind": "dir", "listed": true, "source_warnings": [],
    "files": [ { "path": "x.backup.yaml", "size_bytes": 1886 } ],
    "entries": { "<entry>": { "...": "..." } } } } }
```

Fields of a session (keyed by its name on disk, which also covers `.partial`, `.deleting`, `notes`
and `readme.txt`):

| Field | Meaning |
|---|---|
| `kind` | `"dir"` or `"tar_xz"` (a `.partial` file counts as `tar_xz`); `null` for a plain file that is no session |
| `listed` | false for `.partial`, `.deleting`, names that are no session, leftover directories |
| `source_warnings` | warnings of the source, for example `["leftover_directory"]` on the archive that has a leftover directory next to it |
| `top_dir` | archives: name of the top directory inside the archive (`S5` keeps the `:`) |
| `files` | every file of the session in storage order (byte sorted relative path, which is also the tar order), each `{ "path", "size_bytes" }`; for an archive the tar member size; empty for a `.partial` archive and for a plain file |
| `entries` | the entries a listed session has, see below; empty for sessions that are not listed |

Fields of an entry (`entries.<entry>`); `null` where a field does not apply:

| Field | Meaning |
|---|---|
| `files` | files of the entry, for example `["robot_pose.backup.yaml", "robot_pose.yaml"]` |
| `picked`, `picked_role`, `pick_reason` | the file that is read; `"main"` or `"backup"`; `"main"`, `"main_missing"`, `"main_shorter"` or `"plain_and_zst"` (`main_empty` is `main_shorter`; with both forms the `.zst` is picked) |
| `format` | `"rdm-yaml-v1"` to `"rdm-yaml-v4"`, null without a complete header (header only v2 and v3 count as v3) |
| `type_name`, `full_type`, `start_ns` | the header type (null in v1), the full type the generator used, `start_timestamp` of the header |
| `records_written` | records the generator emitted, a cut one included (0 for `cut_in_header` and `empty_file`); for a last message only entry the records of the file; `null` in the real excerpts (`fixtures/real/local-v1.expected.json`), where no generator wrote the file |
| `records_read` | complete records the format layer returns |
| `records_kept` | rows the ingest keeps; below `records_read` only for `single_record_fewer_fields` |
| `cut_tail`, `truncated_stream` | warnings that must be reported (`cut_tail` also for `single_record_fewer_fields`, where the ingest reports it and the format layer does not) |
| `unreadable` | `"header cut"` or `"empty file"` when the entry cannot be read at all (the ingest reports `unreadable_entry` with that detail), else null |
| `decoded_bytes` | zstd entries: bytes a tolerant streaming decoder returns |
| `first_recv_ns`, `last_recv_ns` | receive time of the first and last kept record, null when none |
| `payload_sha256` | `voxels` and `voxels_*` cases: sha256 (hex) of each record's `data` bytes, in order, as stored (zstd compressed when `compression` is ZSTD) |
| `expected_timing` | `timing` case: `{ "class": "periodic" or "on_change", "median_interval_s": f64 or null, "decided_by": "data" or "semantics", "backwards_steps": n }` by the spec's "Topic timing" rules with `periodic_hold_factor` 2.5, `on_change_cv` 1.0 and `outlier_factor` 10.0; `decided_by` is `semantics` for the latched entries (`transient_local: true` in core's config) and for `robot_pose`; `median_interval_s` is the median of the positive intervals for `periodic` and null for `on_change`; `backwards_steps` counts the intervals below zero |
