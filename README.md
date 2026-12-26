# Rover Data Explorer (RDE)

An app for exploring what the Scorpio rover records with rover_data_manager: time series, 2D maps
with the rover's path and heatmaps, a 3D voxel map with a timeline, tables, condition filters and
exports, for novices and experts.

**Status: version 0.3.0 (milestone M6).** Time series, tables, events and states, 2D maps with the
driven path and heatmaps, scatter, bar, histogram and summary views, conditions, a global timeline,
saved workspaces and exports work. Templates (health check, radio coverage, drive and power,
autonomy run, blind spots, 3D map), a guided setup, a tour and a help sheet get a new user started.
New in 0.3 is the 3D view: the voxel map over time with the robot and its path, for sessions recorded
with voxels, in a browser with WebGPU. What changed and the known limits are in
[CHANGELOG.md](CHANGELOG.md). The design and the development plan (milestones M0 to M7) are in

## Quick start

```bash
git clone <this repository>
cd rover_data_explorer
./run.sh            # Linux, macOS; needs only Docker
# opens http://localhost:8080, sessions are read from ~/rover_data
```

On Windows use PowerShell and run the script this way, because the default execution policy of
Windows clients refuses to run scripts:

```powershell
powershell -ExecutionPolicy Bypass -File .\run.ps1
# a ZIP download of the repository carries the "downloaded from the internet" mark; remove it once:
# Get-ChildItem -Recurse . | Unblock-File
```

To try it without your own data, run `./run.sh demo` (on Windows `.\run.ps1 demo`): it mounts a synthetic sample session and a few trimmed real sessions.

The first start builds the image (a few minutes). Settings are environment variables:
`RDE_DATA_DIR` (folder with the recorder sessions, default `~/rover_data`, mounted read only),
`RDE_PORT` (default 8080), `RDE_CACHE_DIR`, `RDE_PROFILE` (`small` on a Raspberry Pi) and more,
all in [docs/configuration.md](docs/configuration.md). `./run.sh stop` stops it, `./run.sh logs`
shows the log, `./run.sh dev` is the developer mode ([docs/development.md](docs/development.md)).
Example: `RDE_DATA_DIR=/mnt/rover RDE_PORT=9000 ./run.sh`.

RDE has no login and is reachable from this machine only. `RDE_HTTPS=1` serves https, which the 3D
view needs when RDE is opened from another machine; see "Https" in
[docs/configuration.md](docs/configuration.md) before you publish the port with
`RDE_PUBLISH_ADDRESS`.

Known limit of the 3D view: the colours "Time first seen" are slow on a large map. A session of 5 h
took about 25 s for each new time on a loaded machine, so the picture is not refreshed while playing
([docs/measurements.md](docs/measurements.md)). The colours by height are not affected.

## Documentation

| Document | What it is |
|---|---|
| [Status board](STATUS.md) | every milestone and task with its state |
| [Design (spec)](design.md) | goals, non-goals, decisions, behaviour |
| [Architecture](docs/architecture.md) | components, crates, API, cache, extension points |
| [Data formats](docs/data-formats.md) | what rover_data_manager writes, quirks, voxel stream, adapter contract |
| [User interface](docs/ui/README.md) | UI behaviour; [mockups](docs/ui/mockups/v2/index.html) (discussion draft) |
| [Decisions](docs/decisions/README.md) | one record per decision |
| [Contributing](CONTRIBUTING.md) | workflow, conventions, how to add a format or a view |

## Licenses of bundled parts

r3v-renderer is MIT (its turbo colormap is Apache-2.0) and r3v-voxelizer is MIT, recorded in
[docker/R3V_LICENSES](docker/R3V_LICENSES).

## Related repositories

- core (`the rover software repository`): rover_data_manager in `monitoring/`, message definitions in
  `scorpio_interfaces/`, r3v integration in `r3v-ros/`.
- r3v-renderer and r3v-voxelizer: voxel rendering and geometry used for the 3D view.
- web_app: the operator UI; RDE reuses its approach to running r3v-renderer in a Web Worker.
