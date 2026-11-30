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
`SubsystemsStatus`) need no new vendoring. `schemas/msgs/SOURCES.md` lists package, source,
revision or image digest and date of the last sync. Files under `schemas/msgs` are generated: do
not edit them.

Re-run (from the repository root, needs Docker, git and tar; the rover software checkout is only read):

```bash
tools/sync_schemas.sh --core /path/to/core --core-rev HEAD
```

`--core-rev` defaults to `HEAD`. The script replaces the seven packages, writes `SOURCES.md` and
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
