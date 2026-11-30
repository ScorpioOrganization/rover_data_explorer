# Fixtures

Test data of Rover Data Explorer. Every test of the data layer reads files that look exactly like
rover_data_manager output ([data-formats.md](data-formats.md)). There are four families under
`fixtures/`, plus the long session, which is generated on demand and never committed.

| Family | Where | Made by | Budget | README |
|---|---|---|---|---|
| generated | `fixtures/generated/<case>/` and `<case>.expected.json` | `rde-fixtures generate` (M0.7) | 6 MB | [fixtures/generated/README.md](../fixtures/generated/README.md) |
| real | `fixtures/real/` | trimmed excerpts of real sessions, `rde-fixtures trim` (M0.8) | 4 MB | [fixtures/real/README.md](../fixtures/real/README.md) |
| golden | `fixtures/golden/<core-rev>/` | sessions recorded by the real recorder in simulation (M0.9) | 6 MB | `fixtures/golden/README.md` (added by M0.9, deferred: needs the simulation images) |
| sample | `fixtures/sample/` | the synthetic sample session of the app (M0.11) | 3 MB | `fixtures/sample/README.md` (added by M0.11) |

## Size rules

MB means 1,000,000 bytes. No committed file is above 2,000,000 bytes (unless
`scripts/size_allowlist.txt` lists it) and everything below `fixtures/` together stays below
20,000,000 bytes; `./dev check` runs `scripts/check_fixture_sizes.sh`. The family budgets above sum
to 19 MB. The generated family also keeps every file below 1,000,000 bytes (test `fixture_budget`).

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
pub fn case_names() -> &'static [&'static str];     // alphabetical
pub fn write_case(name: &str, root: &Path, style: NameStyle) -> io::Result<PathBuf>;
pub fn write_long_session(root: &Path, hours: f64, seed: u64, style: NameStyle, compress: bool)
    -> io::Result<PathBuf>;
```

- `write_case` writes `<root>/<name>/` (the data dir of the case: sessions, archives and the
  other names a data dir can hold) and `<root>/<name>.expected.json`, replaces an existing
  `<root>/<name>/`, and returns `<root>/<name>`. So `root` is the directory that holds case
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

### Long session

`write_long_session` writes one session of `hours` hours into the data dir `root` and returns the
session directory. It is the performance fixture (M2.8 uses 5 hours) and is written outside the
repository, for example to `$CARGO_TARGET_TMPDIR` in a test or to `.rde_cache/bench-data/`
(gitignored). With `compress` the entries that have a `compress` level in the model become
`.yaml.zst`.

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
shapes of the first local session; M0.10 calibrated the periods against local session 0
(provisional until the simulation session of M0.9, see [measurements.md](measurements.md)). After a template
changes, refresh `record_bytes` with
`./dev cargo test -p rde-fixtures --release --test cases measure -- --ignored --nocapture`.
The test `long_session_size_in_range` checks that a 0.1 hour session is within 10 percent of
`predicted_bytes(0.1)`.
