# Rover Data Explorer (RDE)

An app for exploring what the Scorpio rover records with rover_data_manager: time series, 2D maps
with the rover's path and heatmaps, a 3D voxel map with a timeline, tables, condition filters and
exports, for novices and experts.

**Status: in implementation, milestone M0 (foundation).** The dev containers, the server and
frontend skeletons and the release image with its run scripts exist; there is no feature yet
(the page shows an empty application shell). The design and the development plan (milestones M0
its "Start here" section.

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

To try it without your own data, run `./run.sh demo` (Windows: the same with `demo` after
`run.ps1`): it mounts a synthetic sample session and a few trimmed real sessions.

The first start builds the image (a few minutes). Settings are environment variables:
`RDE_DATA_DIR` (folder with the recorder sessions, default `~/rover_data`, mounted read only),
`RDE_PORT` (default 8080), `RDE_CACHE_DIR`, `RDE_PROFILE` (`small` on a Raspberry Pi) and more,
all in [docs/configuration.md](docs/configuration.md). `./run.sh stop` stops it, `./run.sh logs`
shows the log, `./run.sh dev` is the developer mode ([docs/development.md](docs/development.md)).
Example: `RDE_DATA_DIR=/mnt/rover RDE_PORT=9000 ./run.sh`.

## Documentation

| Document | What it is |
|---|---|
| [Design (spec)](design.md) | goals, non-goals, decisions, behaviour |
| [Architecture](docs/architecture.md) | components, crates, API, cache, extension points |
| [Data formats](docs/data-formats.md) | what rover_data_manager writes, quirks, voxel stream, adapter contract |
| [User interface](docs/ui/README.md) | UI behaviour; [mockups](docs/ui/mockups/v2/index.html) (discussion draft) |
| [Decisions](docs/decisions/README.md) | one record per decision |
| [Contributing](CONTRIBUTING.md) | workflow, conventions, how to add a format or a view |

## Related repositories

- core (`the rover software repository`): rover_data_manager in `monitoring/`, message definitions in
  `scorpio_interfaces/`, r3v integration in `r3v-ros/`.
- r3v-renderer and r3v-voxelizer: voxel rendering and geometry used for the 3D view.
- web_app: the operator UI; RDE reuses its approach to running r3v-renderer in a Web Worker.
