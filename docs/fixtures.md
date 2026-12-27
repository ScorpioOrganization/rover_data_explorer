# Fixtures

Test data of Rover Data Explorer. Every test of the data layer reads files that look exactly like
rover_data_manager output ([data-formats.md](data-formats.md)). There are two families under
`fixtures/`, plus the long session, which is generated on demand and never committed.

| Family | Where | Made by | Budget | README |
|---|---|---|---|---|
| generated | `fixtures/generated/<case>/` and `<case>.expected.json` | `rde-fixtures generate` (M0.7) | 8 MB | [fixtures/generated/README.md](../fixtures/generated/README.md) |
| sample | `fixtures/sample/` and `fixtures/sample.expected.json` | the synthetic sample session of the app, `rde-fixtures generate --case sample` (M0.11) | 3 MB | [fixtures/sample/README.md](../fixtures/sample/README.md) |

## Size rules

MB means 1,000,000 bytes. No committed file is above 2,000,000 bytes (unless
`scripts/size_allowlist.txt` lists it) and everything below `fixtures/` together stays below
20,000,000 bytes; `./dev check` runs `scripts/check_fixture_sizes.sh`. The generated family has a
budget of 8 MB and keeps every file below 1,000,000 bytes (test `fixture_budget`), the sample 3 MB.

## Real data

The repository holds synthetic data only: no recordings of a real rover or of the simulator. Some
tests read such recordings from your own folder and report as ignored without it. Point
`RDE_DEV_DATA` at a folder that holds `local-v1/` with `local-v1.expected.json` (excerpts of real
sessions, `rde-fixtures trim`) and `golden/session_v4/` (a v4 session of the recorder):

```bash
RDE_DEV_DATA=$HOME/rde-real-data ./dev cargo test --workspace
```

The robot model in `frontend/public/robot/` is a stand-in made of primitive shapes and one small
mesh. `tools/sync_description.sh` writes the model of your own rover to the ignored folder
`frontend/public/robot-local/`, which is then served in its place.

## Names: `_` instead of `:`

The recorder names a session `00000000000000000003_2026-08-08_12:58:01`. A `:` cannot be checked
out on Windows, so every committed session name has `_` in its place:
`00000000000000000003_2026-08-08_12_58_01`. `scripts/check_paths.sh` rejects a `:` in a committed
path. Tests that need the real names create them at test time:

```rust
let data_dir = rde_fixtures::write_case("v3_basic", tmp.path(), NameStyle::Colon)?;
```

## The generator (`rde-fixtures`)

```rust
pub fn case_names() -> &'static [&'static str];     // alphabetical, the cases of fixtures/generated
pub fn write_case(name: &str, root: &Path, style: NameStyle) -> io::Result<PathBuf>;
pub fn write_long_session(root: &Path, hours: f64, seed: u64, style: NameStyle, compress: bool)
    -> io::Result<PathBuf>;
```

- `write_case` writes `<root>/<name>/` (the data dir of the case: sessions, archives and the
  other names a data dir can hold) and `<root>/<name>.expected.json`, replaces an existing
  `<root>/<name>/` (a hand written `README.md` in it is kept), and returns `<root>/<name>`. So `root` is the directory that holds case
  directories, like `fixtures/generated`; the returned path is the data dir to point a source at.
- Everything is deterministic. Random choices come from `case_rng(case)`, timestamps are fixed
  integers, so two runs write the same bytes (test `generation_is_deterministic`) and the
  committed files equal a fresh run (test `committed_fixtures_are_current`).
- `expected.json` is written by the generator from what it emitted and never by hand; its fields
  are in the [generated README](../fixtures/generated/README.md#expectedjson).

CLI (through `./dev`, working directory `backend/`):

```bash
./dev rde-fixtures generate --out ../fixtures/generated [--case <name>] [--names colon|underscore]
./dev rde-fixtures long-session --hours <h> --seed <n> --out <data dir> [--compress] [--names ...]
```

`--names` defaults to `underscore`, which is what is committed.

### Adding a case

1. A file `backend/crates/rde-fixtures/src/cases/<case>.rs` with `pub fn build(style: NameStyle) ->
   Case`. Entry generators shared by several cases are in `src/entries.rs`; the model of a case
   (`Case`, `Session`, `EntryExpected`) and the `expected.json` writer are in `src/expected.rs`.
2. One `mod` line and one line in the `registry!` list of `src/cases/mod.rs`, both in
   alphabetical order.
3. `./dev rde-fixtures generate --out ../fixtures/generated --case <case>`, a row in the
   generated README, and the new files in the commit.

The voxel cases `voxels_basic`, `voxels_gap` and `voxels_no_initial_full` (M6.4) replay the
stream of the entry `r3v_voxels_recording`; their sessions have the numbers 40, 41 and 42, because
the e2e helpers find a session by its name and `voxels` has the name of the sample session. The
payload encoders they share with `voxels` are in `src/voxel_payload.rs`.

`voxels_rover` (session number 44) is a voxel map with poses of the rover, for the colours that
start at its height.

`rover_scene` (M6.7, session number 43) holds the data of the 3D scene: three poses of
`robot_pose`, one `joint_states` message, one goal and one planned path. The e2e stack serves it
(`docker/compose.e2e.yml`) for `frontend/e2e/scene3d_robot.spec.ts`; it has no voxel stream, so the
spec turns a saved view into a 3D view.

### Long session

`write_long_session` writes one session of `hours` hours into the data dir `root` and returns the
session directory. It is the performance fixture (M2.8 uses 5 hours) and is written outside the
repository, for example to `$CARGO_TARGET_TMPDIR` in a test or to `.rde_cache/bench-data/`
(gitignored). With `compress` the entries that have a `compress` level in the model become
`.yaml.zst`. A session of the same name already in `root` is deleted first, so a rerun never mixes
the files of two runs. `long_session_written_counts(hours, seed)` returns the exact number of
records written per entry (the `ModelEntry::record_count` rate is only a prediction, used by
`predicted_bytes`); tests that compare row counts use the written counts.

The session follows `backend/crates/rde-fixtures/models/rover.toml`, one `[[entry]]` per entry of
the rover software's recorder config (59 entries, revision `0000000`). Its keys:

| Key | Meaning |
|---|---|
| `name` | entry name, also the file name |
| `type` | full ROS type of the entry |
| `template` | value generator of `src/long.rs` (the list is in the model file) |
| `period_s` | seconds between records (`filter_period`, or the publish rate when unfiltered); 0 for on change and for entries that record nothing |
| `changes_per_hour` | records per hour of an on change entry |
| `compress` | zstd level used with `--compress`; 0 keeps the file plain |
| `last_only` | `last_message_only` of the config |
| `record_bytes` | bytes of one record in the plain file, measured on a generated session; `predicted_bytes(hours)` multiplies it with the record count |

Initial values come from the reference recorder (the recorder config) and the record
shapes of the first local session; the periods were calibrated against a recorded session.
After a template changes, refresh `record_bytes` with
`./dev cargo test -p rde-fixtures --release --test cases measure -- --ignored --nocapture`.
The test `long_session_size_in_range` checks that a 0.1 hour session is within 10 percent of
`predicted_bytes(0.1)`.

## The e2e sessions

The generated case `drive_short_v3` (one plain v3 session,
`00000000000000000001_2026-11-29_11_00_00`, 10 minutes) is the data of the browser end to end test
of v0.1 (`frontend/e2e/v01-debug-drive.spec.ts`, run by `./docker/e2e.sh`, see
[development.md](development.md)). The spec's numbers (1201 current samples, one 42.0 A spike at
T+00:05:00, HALT from T+00:03:00 to T+00:04:00) come from
[`cases/drive_short_v3.rs`](../backend/crates/rde-fixtures/src/cases/drive_short_v3.rs) and are
checked by the test `drive_short_v3_story`; change them together. `./run.sh demo` copies the case
into the demo data folder next to the sample.

The specs of v0.2 (`frontend/e2e/v02-story.spec.ts`) use `m3_pose_gap` (radio signal, states and a
pose with a hole, [`cases/m3_pose_gap.rs`](../backend/crates/rde-fixtures/src/cases/m3_pose_gap.rs)),
`m3_v1_no_pose` (a session without a pose) and the sample session.

The spec of the voxel map in the 3D view (`frontend/e2e/scene3d_voxels.spec.ts`) uses
`voxels_basic` ([`cases/voxels_basic.rs`](../backend/crates/rde-fixtures/src/cases/voxels_basic.rs)):
the first FULL comes 1 s after the session start, then one DELTA per second, and the last record,
22 s in, is a FULL.

The spec of the voxel lane and of the incomplete map (`frontend/e2e/scene3d_gap.spec.ts`) uses
`voxels_gap` ([`cases/voxels_gap.rs`](../backend/crates/rde-fixtures/src/cases/voxels_gap.rs)):
a sequence gap, a new voxelizer session and a change of the voxel edge.

The spec of the colours of the map (`frontend/e2e/scene3d_coloring.spec.ts`) uses `voxels_rover`
([`cases/voxels_rover.rs`](../backend/crates/rde-fixtures/src/cases/voxels_rover.rs)): a voxel map
with poses of the rover at a height of 0.5 m.

## The sample session

`fixtures/sample/` holds the sample of the tutorial: one archive,
`00000000000000000000_2026-11-29_10_00_00.tar.xz`, of 20 minutes. It is **synthetic**: generated
by `rde-fixtures`, not recorded (decision [0016](decisions/0016-synthetic-sample-session.md)), and
the UI labels it "synthetic sample" (the badge `sessions.badge.synthetic`, set through
`SessionSummary.is_sample`, M3.8) so nobody takes it for rover data. No real session holds radio
links, autonomy states, temperatures and a long drive together: the local ones are v1 with empty
radio and autonomy files, and the simulation records no radio. A trimmed real session replaces it
when a good one exists; that is a data change plus new expectations.

What it holds: a loop of about 60 m by 40 m around the base at (0, 0) (`robot_pose`), one dead zone
on it where the 5 GHz link is down for about a minute (the 2.4 GHz link only gets weak, pings
follow), warnings before and an error burst after the link dies, one restart of a CAN board, one
autonomy run (IDLE, EXECUTE, FINISH, two planned paths), drive currents, temperatures, speeds and
voltage, machine resources, joint states and the camera and drive flags. Every entry the first
template set uses has records; some entries are `.yaml.zst`. The timeline and the models are in
[`cases/sample.rs`](../backend/crates/rde-fixtures/src/cases/sample.rs).

It is a registered case outside `case_names()` (`extra_case_names()`), so `generate` without
`--case`, `committed_fixtures_are_current` and `fixture_budget` only see `fixtures/generated/`. Its
own tests are `backend/crates/rde-fixtures/tests/sample.rs` (one archive below 2 MB, equal to a
fresh run, every template topic has records, a dead zone of at least 30 s). The release image
copies the archive to `/usr/share/rde/sample` (`docker/Dockerfile`).

```bash
./dev rde-fixtures generate --case sample --out ../fixtures   # fixtures/sample/ and fixtures/sample.expected.json
```
