# Message schemas

RDE knows the ROS message types of the rover from vendored `.msg` files (`schemas/msgs`), read by
the `rde-schema` crate. The recorder writes values without a schema (data-formats.md), so the
registry is what turns "a record with these fields" into a type, and a `uint8 state` field into
named states. Missing knowledge never blocks ingest: an entry whose type is not found is ingested
with inferred columns.

## Vendored messages

`schemas/msgs/<pkg>/msg/<Name>.msg` holds whole packages:

| Package | Source |
|---|---|
| `builtin_interfaces`, `std_msgs`, `geometry_msgs`, `nav_msgs`, `sensor_msgs` | the pinned `ros:humble-ros-core` image, `/opt/ros/humble/share/<pkg>/msg` |
| `scorpio_interfaces` | the submodule of the rover software at the gitlink of the pinned core commit |
| `r3v_interfaces` | `r3v-ros/r3v_interfaces` at its gitlink, itself the gitlink of the pinned core commit (the voxel stream) |

Whole packages are vendored, not only the types of the recorder config, so types the recorder will
get later (`sensor_msgs/NavSatFix`, `nav_msgs/Odometry`, `scorpio_interfaces/RouterboardStatus`,
`SubsystemsStatus`) need no new vendoring. The `scorpio_interfaces` definitions are not in the repository: the sync script copies them in from
your checkout, into folders git ignores. Without them RDE builds and runs, their topics are
ingested with inferred columns (no units, no named states) and the tests that need them report as
ignored. Their hand written rules, `schemas/semantics/scorpio_interfaces.yaml`, are local too.

The script writes `schemas/msgs/SOURCES.local.md` (ignored), which lists package, source,
revision or image digest and date of the last sync. Files under `schemas/msgs` are generated: do not edit them.

Re-run (from the repository root, needs Docker, git and tar; the rover software checkout is only read):

```bash
tools/sync_schemas.sh --core /path/to/core --core-rev HEAD
```

`--core-rev` defaults to `HEAD`. The script replaces the seven packages, writes `SOURCES.local.md` and
`schemas/semantics/core_entries.generated.yaml`, and ends with `all referenced types present` after
checking that every field type of every vendored message and every `type` of the config exists
(exit code 2 otherwise). The images are pinned in `docker/VERSIONS.md`.

`core_entries.generated.yaml` has one line per topic entry of the rover software's
the recorder config: its message type (normalized to `pkg/Name`) and
`timing: on_change` when the entry has `transient_local: true` (latched topics publish on change,
so a gap between samples is no outage). Hand written rules in the other files of `schemas/semantics`
take precedence over it.

## Registry

`Registry::load(dir)` reads `<dir>/<pkg>/msg/*.msg`. Field types: a primitive, `Header` (is
`std_msgs/Header`), an unqualified name (same package), `pkg/Name` or `pkg/msg/Name`. Arrays:
`T[N]`, `T[<=N]`, `T[]`; `string<=N`, default values and comments are parsed. A field whose type
is not in the registry is an error (`SchemaError::UnknownType`). `Registry::get` accepts
`pkg/Name` and `pkg/msg/Name`.

## Observed paths

Resolution compares the leaf paths seen in the records of one entry with the leaf paths of a type.
Syntax (the same as `rde_model::leaf_paths`):

- dotted leaf paths: `pose.position.x`;
- a message array field is `field[]` followed by the element's paths: `data[].can_id`; there is
  never a bare `field[]`;
- a primitive array, and any list seen empty (a message array too), is the field name alone:
  `position`, `data`.

A type "fits" the observed paths when every observed path is one of its leaf paths, or is a plain
`f` where `f` is an array field of the type of any kind (a message array seen empty is observed as
plain `f`). A type matches "exactly" when the sets are equal.

## Type resolution

`resolve_hinted(manifest_type, header_type, observed_paths, entry_type_hint)`, in this order:

1. A manifest type (format v4) wins: `(that type, Manifest)`, even when the registry does not know it.
   The ingest passes no manifest type here and applies the manifest once the entry is read
   ([architecture.md](architecture.md), "Type resolution").
2. The header `type:` is a short name (`PoseStamped`). The candidates are the types with that
   short name that fit. One candidate: `HeaderName`. Several: the hint when it is among them, else
   the first by package order `std_msgs`, `builtin_interfaces`, `geometry_msgs`, `nav_msgs`,
   `sensor_msgs`, `scorpio_interfaces`, `r3v_interfaces` (other packages after them,
   alphabetically). `HeaderName`. None: continue.
3. Field set: the types that match exactly. One: `FieldSet`. Several: the hint when it is among
   them (`FieldSet`). Otherwise `(None, Unresolved)`.

The hint is `Semantics::entry_type_hint` (a rule file names the type of an entry). Types the
registry does not hold, for example the made up `rde_test_msgs` types of the test fixtures, stay
`Unresolved`.

## Enum labels

`enum_labels(type, path)` takes the type that owns the last segment of `path` (walking `[]`
through message arrays, for example `instructions[].instruction`) and its integer constants of
the field's primitive type:

- a constant whose name starts with the field name in upper case plus `_` belongs to that field,
  the prefix is removed from the label (`COMPRESSION_ZSTD` of `compression` is `ZSTD`);
- when the field has no such constants it gets the remaining constants of that primitive type
  (the ones no field claims by prefix), but only when it is the only non array field of that
  primitive type without prefixed constants of its own (`uint8 state` next to `IDLE`, `EXECUTE`);
- array fields (`uint8[] data`) never count and never get labels; otherwise the result is `None`.

Values are read as decimal, `0x` hex, negative numbers, or `true` and `false`.

## Semantics

Units, labels, roles, timing rules and derived fields live in `schemas/semantics/*.yaml`, loaded by
`Semantics::load(dir)` of the `rde-schema` crate. Every file starts with a comment block and every
rule may carry a comment saying why it exists.

| File | Content |
|---|---|
| `core_entries.generated.yaml` | generated by `tools/sync_schemas.sh`: `type` and `timing: on_change` per entry of the rover software's recorder config; do not edit |
| `geometry_msgs.yaml`, `nav_msgs.yaml`, `sensor_msgs.yaml`, `scorpio_interfaces.yaml`, `r3v_interfaces.yaml` | `types:` rules of one package |
| `entries.yaml` | `entries:` rules per entry name; the M4 entries (`battery_voltage`, `gnss_fix`, `odometry_filtered`, `routerboard_status`, `subsystems_status`) are listed here with their `type:` hint |

### File format

```yaml
types:
  geometry_msgs/PoseStamped:          # full type name
    fields:
      pose.position.x: { unit: m, role: position_x }   # key: observed leaf path, as in "Observed paths"
    derived:
      - { name: yaw, from: [pose.orientation], kind: yaw_from_quaternion, unit: rad }
  scorpio_interfaces/CbHeartbeatStatus:
    element_key: device_name          # text or integer field that names an element in a list of this type
entries:
  "vesc*_temperature":                # exact entry name, or a glob (globset syntax: * any run, ? one character, [0-9] a class, [*] a literal star)
    fields:
      data: { unit: "\u00b0C" }
  errors_counter:
    timing: on_change                 # on_change or periodic
    type: std_msgs/UInt16             # message type hint of the entry
    fields:
      data: { role: counter, label: Errors }
```

`unit`, `label` and `role` are all optional; `role` is one of the serde names of `Role`
(`position_x`, `position_y`, `position_z`, `orientation`, `path`, `voxel_stream`, `joint_state`,
`state`, `counter`). `derived` kinds are `yaw_from_quaternion`, `pitch_from_quaternion`,
`roll_from_quaternion`, `speed_from_position`. An unknown key, role or kind is a load error
(`SchemaError::Semantics`, naming the file).

`element_key` tells the elements of a list of that type apart: the events of `restart_counter` are
followed per `device_name`, whatever the order of the list. Without it the list index names the
element. A key that is no text or integer field of the type is ignored. Role `state` gives state
bands on bool, integer and enum fields only; on a float or a text the topic gets the note
`state_role_ignored`, on a list the role has no effect (an entry glob such as `"*_enabled"` also
meets list fields).

### Precedence

Per attribute (`unit`, `label`, `role`) `Semantics::entry_field(entry, type, path)` takes the first
value found in: the rule of the entry (an exact name beats a glob), the rule of the type, the
heuristics below. `Semantics::field(type, path)` is the same without the entry rule. For
`timing_rule` and `entry_type_hint` the order is: exact entry of a hand written file, glob entry
of a hand written file, `*.generated.yaml`. So `robot_pose` keeps the `type` of the generated file
and gets `timing: periodic` from `entries.yaml` (decision 0014: it is periodic even though its
intervals look irregular).

Load errors: the same type or entry key in two hand written files, and two globs of hand written
files that match one known entry name (names of the generated file and exact names count).

### Heuristics

Applied to the last segment of the path, and for a path ending in `data` also to the entry name,
when no rule gives a unit: ends with `_mbps` gives `Mbit/s`; `_bps` gives `bit/s`; `_dbm` gives
`dBm`; contains `temperature` gives the degree sign plus `C`.

### Units

One spelling per quantity in every file, test and doc: temperature is U+00B0 followed by `C`
(write `"\u00b0C"` in YAML, never `degC` or `C`), angles in degrees are U+00B0 alone (never `deg`),
angles in radians are `rad`.

### Adding a unit

1. Find the type or the entry name (the generated file lists every entry of the recorder config).
2. For a message type used by several entries add the path under `types:` in the file of its
   package; for one entry (or a family of names, with a glob) add it under `entries:` in
   `entries.yaml`. An entry rule wins, so the entry form also fixes a wrong type rule.
3. Keep the one spelling per quantity, add a comment when the reason is not obvious, and run
   `./dev cargo test -p rde-schema`.
