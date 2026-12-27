# Sample session

The sample session of the tutorial. It is **synthetic**: `rde-fixtures` generated it, nobody
recorded it, and the UI labels it "synthetic sample" (decision
[0016](../../docs/decisions/0016-synthetic-sample-session.md)). Do not use it as rover data.

| File | What it is |
|---|---|
| `00000000000000000000_2026-11-29_10_00_00.tar.xz` | one v3 session of 20 minutes, in the layout of the recorder's archives (top directory of the same name, `:` written as `_`) |
| `../sample.expected.json` | what the generator wrote: files, entries and record counts (fields as in the [generated README](../generated/README.md#expectedjson)) |

The release image copies the archive to `/usr/share/rde/sample`.

## Why it is generated

Recordings of a real rover do not go into the repository, and no single recording would hold radio
links, autonomy states, temperatures and a long drive together.

## Contents

- Rover: at the base (0, 0) for 90 s, then a smooth loop of about 60 m by 40 m around the base at
  0.3 m/s, back at the base after about 850 s, standing there until 1200 s.
- Topics: `robot_pose`, `routerboard_base_link_2_4ghz` and `_5ghz`, `ping_2_4_ghz` and
  `ping_5_ghz`, `vesc1..4_current`, `_temperature`, `_velocity`, `vesc1_input_voltage`,
  `machine_resources`, `joint_states`, `rover_can_driver_devices_status`, `autonomy_manager_state`,
  `path_planner_state`, `path_planner_path`, `errors_counter`, `warnings_counter` and the
  `*_enabled` flags (`vescs_enabled` included).
- Events: the 5 GHz link is down from 390 s to 447 s (a dead zone on the loop; `signal_dbm` and the
  rates are NaN there, the 5 GHz ping node publishes nothing), the 2.4 GHz link gets weak but
  stays up; warnings start about 25 s before the link dies and an error burst follows; the CAN
  board `mast` restarts at 418 to 426 s; one autonomy run: IDLE, EXECUTE at 90 s, FINISH at about
  852 s, with a planner run and a replan at the start of the loop.
- Entries `joint_states`, `machine_resources`, `routerboard_base_link_5ghz`, `obrotowa_enabled` and
  `manicam_enabled` are `.yaml.zst`, the others plain `.yaml`.
- The numbers are plausible, not measured. The model is in
  `backend/crates/rde-fixtures/src/cases/sample.rs`; the random values come from a ChaCha8 source
  seeded with the case name, so a run always writes the same bytes.

## Regenerate

```bash
./dev rde-fixtures generate --case sample --out ../fixtures
```

This rewrites the archive and `../sample.expected.json` and keeps this README. The sample is not
part of `generate` without `--case` and not checked by `committed_fixtures_are_current`; the test
`sample_is_current` (`backend/crates/rde-fixtures/tests/sample.rs`) fails when the files are stale.
