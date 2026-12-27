# rover_data_manager output: format reference

This document describes what the rover's recorder, rover_data_manager, writes to disk. It is the
reference for every reader and adapter in RDE. When the recorder changes, update this file first,
then add or change one adapter (see [Adapter contract](#adapter-contract)).

## Session root

- Root: the folder `rover_data_manager` in the runtime directory of the recorder.
- One session directory per node start, including every respawn (the node respawns after 10 s). One
  mission can therefore span several sessions.
- Name: 20 digit zero padded index, then the local start time:
  `00000000000000000003_2026-08-08_12:58:01`. The time is local time of the rover, and the name
  contains `:`.
- The next index is the leading number of the last entry in sorted order plus one.
- History: the oldest entries beyond `history_size` are deleted at start (a setting of the recorder). Archives count like directories.

With compression the root can also contain:

| Entry | Meaning |
|---|---|
| `<session>.tar.xz` | finished archive of an earlier session |
| `<session>.tar.xz.partial` | archive being written or cut off; ignore it |
| `<session>.deleting/` | directory being removed after archiving; ignore it |

A session directory next to an archive of the same name is a leftover; prefer the archive and warn.

## Files of a session

One file pair per entry of `topics:` in the config. The file name is the config key, not the topic
name or type:

- `<name>.yaml` and `<name>.backup.yaml`, byte identical twins.
- With `topics.<name>.compress` : `<name>.yaml.zst` and `<name>.backup.yaml.zst`.
- Files are created at start with the header, even when no message ever arrives. - No rotation, no index, no manifest, no copy of the config.
- `last_message_only: true`: the file is truncated and rewritten with the header plus the latest
  message on every save.

Readers use the main file and fall back to the backup only when the main file is missing or shorter.

## Record grammar

The emitter is custom code that produces a YAML-like text. It is not guaranteed to be valid YAML,
so RDE uses its own parser.

```
data:
  start_timestamp: <int64 ns>
  type: "<short message name>"      # only in format v2 and v3
  messages:
  - timestamp: <int64 ns>
    message:<value at indent 6>
  - timestamp: ...
```

Value encoding :

| ROS field | Written as |
|---|---|
| nested message | newline, then `name:` lines indented 2 more |
| float32, float64 | `std::to_string`, always 6 decimals: `3.140000`. Values below 1e-6 become `0.000000`; `nan`, `-nan`, `inf`, `-inf` |
| integers | decimal |
| bool | `true` / `false` |
| string | `"` + raw bytes + `"`, no escaping. A string containing `\n` becomes a block `|` with lines at indent + 2 (a trailing newline is lost) |
| char, octet scalar | hex with prefix, `0x41`; zero prints as `0` |
| array of primitives (v3) | one flow list on the key line: `data: [0, 0, 128, 63]`, bytes in decimal, empty `[]` |
| array of primitives (v1, v2) | block list, one `- <value>` line per element |
| array of strings or messages | block list; message elements are a bare `-` line, fields indented 2 more |
| empty array of strings or messages | `key:` with nothing after it |
| wstring, unknown | `"<unsupported type>"` |
| failed deserialization | `message: "Deserialization failed!"` |
| `std_msgs/Empty` | `structure_needs_at_least_one_member: 0` |

### Format versions

| Version | Detect by |
|---|---|
| v1 | no `type:` line in the header; primitive arrays as block lists |
| v2 | `type:` line present; primitive arrays as block lists |
| v3 | `type:` line present; primitive arrays as flow lists |
| v4 | `format_version: 4` header line after the `type:` line; shortest round trip floats; escaped one line strings; primitive arrays as flow lists |

Detection is per file, not per session, and works on the first 4 KiB of the decoded text:

```text
no "data:\n  start_timestamp: <int>\n" at the start        -> every format says No
v1: third line is "  messages:"                             -> Yes, else No
has_type = third line starts with `  type: "`
flow     = some line matches ^ +[A-Za-z_][A-Za-z0-9_]*: \[
blockp   = some line matches ^ +- (-?[0-9]|nan|-nan|inf|-inf|true|false|0x)
v2: has_type and blockp and not flow -> Yes; has_type and not flow  -> Maybe; else No
v3: has_type and flow and not blockp -> Yes; has_type and not blockp -> Maybe; else No
marker   = has_type and the fourth line is `  format_version: 4`
v4: marker -> Yes, else No; v2 and v3 say No when marker (a v4 head would otherwise score for them)
```

The format with the best answer wins (`Yes` before `Maybe`); on a tie the newer version wins, so v3
before v2. A file with no list of primitives in its first 4 KiB (no records, or records without
such lists) cannot tell v2 from v3 and is read as v3. That is harmless: every version accepts both
list styles (one parser core reads all of them), so a wrong v2 or v3 guess never misreads data. A
file with both list styles in its first 4 KiB matches neither v2 nor v3. An input no format
recognizes is reported as `empty file` (no bytes), `header cut` (a proper prefix of the first two
lines) or an unknown format. v4 (see [Format v4](#format-v4)) has its own marker line, so it is
told from v3 even when its head holds no list; a v4 file cut before its marker line cannot be told
from a v3 file and is reported as `header cut` either way.

### Quirks every parser must handle

1. Field order inside a message is random (`std::unordered_map`). Never rely on order.
2. Strings are not escaped (not in v4: strings are escaped, one line). A string value runs from the first `"` after `key: ` to the last `"` on
   that line. A string containing a newline uses the block form. A string that itself contains
   `"` followed by more text still ends at the last `"` of the line.
3. Only the short type name is stored (`PoseStamped`), and not at all in v1. The full type comes from
   the config, which is not stored in the session.
4. Precision: 6 decimals (not in v4: shortest round trip text). Quaternions and small values lose precision; values below 1e-6 read as 0.
5. Crash or power loss cuts the last record. The writer emits each record with one write and flush,
   so a cut can land anywhere inside the last record. Every record followed by a `  - timestamp:`
   line is complete. Keep the last record only when the file ends with a newline and the record has
   the same set of leaf paths as the previous record of that file (nested message fields included;
   a list counts as one leaf, its elements are not compared by value). A single record file keeps its record
   when it ends with a newline. From v4 on, ingest also drops a last record that misses a leaf of its
   type. Otherwise drop it and report "last record cut off"
   ([0015](decisions/0015-cut-tail-all-leaf-paths.md)). A `message: "Deserialization failed!"`
   record has no leaf paths: the comparison skips it and uses the message record before it, and as
   the last record it is kept when its line is complete. A last line that is a partial
   `  - timestamp: ` (from `  -` on) shows that the record before it is complete. A last record
   that passes these checks is also dropped and reported when any of its block lists (`- ` lines:
   strings, messages, and numbers or booleans before v3; top level or nested) has fewer elements
   than the list at the same path in the previous message record (a longer or equal list, or a
   path the previous record lacks, keeps it), or when its trailing path (last field in file order,
   down through messages and last elements) is not whole: the last element of a list of messages
   there must have the leaf paths of the element before it (else of an element of that list in
   the previous record), and a block list there must not be shorter than the same list in the
   element before it when the previous record lacks that element. Flow lists (`[...]`, v3 lists
   of primitives) are not compared: a cut inside one already lacks its `]`. So a cut right after a
   newline inside a trailing block list or list of messages is caught, and a complete last record
   with a legitimately shorter block list is reported as cut. Known gaps, kept without a warning:
   a cut right after a newline inside a trailing `|` string; a trailing list of messages with one
   element and nothing to compare it with (single record file, or an empty list in the previous
   record); a list that grew since the previous record, cut right after one of its elements at or
   beyond the previous length (it looks complete).
6. Constants (enum values such as `REACHED=0`) are not stored; their names come from the `.msg`
   files (see the schema registry in [architecture.md](architecture.md)).
7. `nan` is not YAML `.nan`; generic YAML libraries read it as a string (not in v4: `.nan`, `.inf`,
   `-.inf`).

## Timestamps

- `timestamp` is the receive time on the rover, not the header stamp: wall clock (`system_clock`), ns
  since the Unix epoch.
- It comes from a time provider refreshed every `timer_period` (0.1 s), so it is quantized to about
  100 ms and can be up to 0.1 s late.
- Header stamps, where a message has one, are inside `message` and are more precise for that topic.
- `start_timestamp` is the same clock when the file was created.
- `filter_period` drops messages arriving sooner than the period after the last kept one.

RDE keeps both: `t_ns` (receive time, used for alignment across topics) and, when present,
`stamp_ns` (header stamp). The UI says which one a view uses.

## Compression

### Per topic zstd while recording

- `topics.<name>.compress`: 0 off (default), 1 to 19 the zstd level.
- One zstd frame for the whole file, flushed after the header and after every message
  (`ZSTD_e_flush`); the frame is ended (with checksum) only when the node stops cleanly.
- A crash leaves a frame without its end. A streaming decoder returns everything that was flushed,
  then reports an early end: treat that as a cut file, not as an error.
- `last_message_only` topics write a complete standalone frame on every save.
- One shot `ZSTD_decompress` does not work on these files; use a streaming decoder that also accepts
  several concatenated frames.

### Archives of earlier sessions

- `<session>.tar.xz`: one xz stream (CRC64) containing a POSIX ustar tar.
- First entry is the directory `<session>/`, then every file as `<session>/<file>`, sorted by name.
- 512 byte headers, uid and gid 0, sizes up to 8 GiB - 1, two zero blocks at the end.
- xz is not seekable: reading one file means decompressing everything before it. RDE unpacks an
  archive once, during ingest, as a stream (no temporary copy of the whole archive).
- Shell users need `tar -xf ./<archive>` because of the `:` in names.
- A cut or damaged archive (a copy that stopped early, a bad block) keeps every file completed
  before the damage: the ingest stores them and adds the warning `archive_damaged`
  ([cache.md](cache.md)). When the copy holds wrong bytes and the damage shows up between two
  files, the last file before it is left out too, because the wrong bytes may have started in it;
  its backup is used when the archive has one. An archive without one complete file fails, as does
  an intact archive that is no session (two top directories). A read error of the file
  itself (a dropped network share) fails the ingest, also for a `.zst` file.

## What is recorded

About 60 entries are configured on the rover, grouped:

| Group | Entries |
|---|---|
| Pose | `robot_pose` (`geometry_msgs/PoseStamped`, frame `map`, at most 1 Hz, best effort) |
| Power | `battery_voltage` (`std_msgs/Float64`, V; may have gaps) |
| Position | `gnss_fix` (`sensor_msgs/NavSatFix`, latitude and longitude in degrees, altitude m, covariance m^2), `odometry_filtered` (`nav_msgs/Odometry`, m, m/s, rad/s, orientation as quaternion) |
| Radio | `routerboard_status` (`RouterboardStatus`: V, degrees C, %, s, B, MHz, dBm, dB, Mbit/s, bit/s), `routerboard_base_link_2_4ghz`, `_5ghz` (`RouterboardLink`, every 3 s), `ping_2_4_ghz`, `ping_5_ghz` (ms, 1 Hz) |
| Drive | `vesc1..4_velocity`, `_current`, `_temperature`, `vesc1_input_voltage`, `vescs_enabled` |
| Computer | `machine_resources` (every 3 s) |
| CAN | `rover_can_driver_devices_status`, `manipulator_can_driver_devices_status` |
| Joints | `joint_states` (0.5 s) |
| Autonomy | manager state and status, safety monitor state, cmd_vel, instruction lists, planner and follower states, goals, planned and known paths, goal results |
| Cameras | `*_enabled` flags of the stream handlers (published at about 9 Hz although latched) |
| Health | `subsystems_status` (`SubsystemsStatus`: V, degrees C, ms, s, fps, bool flags as states) |
| Logs | `errors_counter`, `warnings_counter` |
| Point cloud | `fused_pointcloud` (`last_message_only`, never published today) |

Ground plane coordinates are `map` x and y (ROS: x forward, y left, z up). The renderer world of
r3v is Y-up: ROS `(x, y, z)` is r3v `(x, z, -y)`.

Not recorded: TF. Voxels are the entry `r3v_voxels_recording`; sessions recorded without it have no
voxels.

## Voxel stream

`r3v_interfaces/msg/VoxelMapUpdate`:

```
std_msgs/Header header     # stamp = publish time, frame_id = map
uint64 session             # random per voxelizer start, below 2^53
uint64 sequence            # +1 per message, per stream
uint8 kind                 # DELTA=0, FULL=1
uint8 compression          # NONE=0, ZSTD=1 (one standalone frame per message, content size set)
float64 resolution         # voxel edge in m
uint8[] data
```

Payload (little endian, coordinates in the r3v Y-up world, in voxels):

- DELTA: 16 byte blocks of 4x4x2 voxels: `int32 x, y, z` (origin, x and y multiples of 4, z of 2)
  and `uint32 mask` (bit `lx | ly << 2 | lz << 4`). A block replaces the stored mask; mask 0 clears it.
- FULL: 32784 byte groups of 64x64x64 voxels: 16 byte key (coordinates shifted right by 6, mask 0)
  and 4096 `uint64` page words in Morton order. Replaces the whole map. An empty FULL clears the map.

Synchronization rules a recorder and a replayer follow:

- A history is valid from a FULL on. DELTAs before the first FULL of a session cannot be applied.
- A gap in `sequence` or a new `session` breaks the history until the next FULL.
- The voxelizer sends a FULL when the stream gets its first subscriber, when the map is cleared or
  its resolution changes, and when a client publishes `FullSyncRequest {session, since}` on the
  stream's request topic.
- An empty DELTA is a heartbeat (every 1 s without changes).

Through the generic recorder `data` is written as a decimal flow list (`data: [40, 181, 47, ...]`),
about 4 text bytes per payload byte before the file's own zstd compression.

## Coverage table

RDE derives one table per voxel entry from the final voxel map: the synthetic topic
`<entry>_coverage`, for example `r3v_voxels_recording_coverage`. It has no message type and its
fields have no roles. One row per cell (`voxels.coverage_cell_m`) of the ground plane with occupied
voxels, ordered by `t_ns`, then `x` and `y`.

| Column | Type | Meaning |
|---|---|---|
| `row` | UInt64 | 0, 1, 2, ... |
| `t_ns` | Int64 | when a voxel of the cell was first set in the last segment, to the second |
| `stamp_ns` | Int64 | null |
| `x`, `y` | Float64 | center of the cell, ROS `map` meters |
| `occupied_voxels` | UInt32 | recorded voxels of the final map above the cell |
| `z_min`, `z_max` | Float64 | ROS `z` of the lowest and highest of them |

A voxel counts for the cell that holds its corner with the smallest voxel indices: the r3v voxel
`(i, j, k)` of edge `r` is at ROS `x = i r`, `y = -k r`, `z = j r`.

## Format v4

Format v4 (`rdm-yaml-v4`, read by `RdmYamlV4` in `rde-formats`) keeps the
record grammar of v3 and changes exactly this:

- A per file header marker `  format_version: 4` between `type:` and `messages:`. It is needed
  because v3 and v4 floats cannot be told apart otherwise.
- Floats are written in shortest round trip form instead of 6 decimals: the shortest text that
  reads back to the same value (`0.1 + 0.2` is `0.30000000000000004`, a float32 `0.1f` is `0.1`), the
  shorter of the plain and the exponent form (`1e-07`, `1e+21`, `100.0`), and `.0` appended to a
  value that has no `.` and no exponent, so `3.0` stays a float and `3` stays an integer.
  The reader knows which of the two it has: a number with `.` or an exponent is a float. A float32
  reads back as the `f64` of its shortest text (`0.1`, not `0.10000000149011612`).
- `nan` and `-nan` became `.nan`, `inf` and `-inf` became `.inf` and `-.inf` (YAML 1.2 spellings).
  The v1 to v3 spellings are not v4 values and make a bad record.
- Strings are YAML double quoted on one line, never in the `|` block form: `\"` `\\` `\n` `\r`
  `\t` `\0`, other C0 controls and DEL as `\xNN`, U+0085 as `\N`, U+2028 as `\L`, U+2029 as `\P`;
  valid UTF-8 as is; an invalid byte sequence was replaced by U+FFFD by the writer (lossy). The
  reader accepts exactly these escapes (`\xNN` up to `\x7F`); any other escape, a text after the
  closing quote or a missing closing quote makes a bad record. Items of arrays of strings are
  escaped the same way.
- Integers, booleans, chars, timestamps, flow lists of primitives and block lists of strings and
  messages are unchanged.
- `manifest.yaml` per session, a reserved file name that is never ingested as a topic: format
  version, recorder git revision, rover hostname, start time in UTC, time zone and UTC offset,
  timer period, and per entry the topic, full type, queue size, reliability, transient local, filter
  period, `last_message_only`, compression level and sync request topic (`Manifest` in
  [interfaces.md](interfaces.md), "Format v4"). RDE takes types, timing hints and the recorder facts of
  `meta.json` from it; without a readable one the session is ingested from its data alone.

The cut tail rule (quirk 5) is the same for v4. The format layer applies the structural part (leaf
paths and list lengths against the previous record); from v4 on, ingest also drops a last record
that misses a leaf of its type. A list seen empty misses nothing, a leaf the first record of the
file lacks too was never recorded, and a type that does not know a field of the record is not used
for the check. A string cut inside its quotes, or right after a backslash,
has no closing quote and counts as cut.

Old sessions stay readable by the v1 to v3 adapters forever. The fixtures are the cases
`rdm_v4_*` of [fixtures/generated](../fixtures/generated/README.md).

An example of `manifest.yaml`:

```yaml
manifest:
  format_version: 4
  recorder_revision: "0000000"          # revision the recorder was built from, "unknown" when not given
  rover_hostname: "rover"
  start_time_utc: "2026-11-29T12:34:56.789Z"
  timezone: "UTC"
  utc_offset_s: 0                       # offset at the session start
  timer_period_s: 0.1
  entries:
    robot_pose:                         # the entry name = the file name stem
      topic: "/robot_pose"
      type: "geometry_msgs/msg/PoseStamped"
      queue_size: 10
      reliable: false
      transient_local: false
      filter_period_s: 1.0              # omitted when not set
      last_message_only: false
      compress: 0                       # zstd level, 0 = off
      sync_request_topic: ""            # empty = no sync request topic
```

## Adapter contract

RDE reads a session in three layers. Each layer is a small trait with its own fixtures, so a format
change touches one implementation (details and Rust signatures in [architecture.md](architecture.md)):

1. **Source**: turns a path into named entries (directory, `.tar.xz`; later upload, MCAP). Ignores
   `.partial` and `.deleting`. Prefers `<name>.yaml` over `<name>.backup.yaml`.
2. **Stream decoder**: turns an entry into bytes (`plain`, `.zst` streaming and tolerant of a cut
   frame).
3. **Record format**: detects its version from the first bytes and turns the text into records
   (`recv_ns` plus a value tree), reporting warnings (cut tail, unparsable record, unknown type).

Every adapter version ships with fixtures produced from the real emitter's behaviour: one complete
file, one cut file, one with quoted and multi line strings, one with every value kind of the table
above. Recordings of a real rover never go into the
repository.
