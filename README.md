# Rover Data Explorer (RDE)

An app for exploring what the Scorpio rover records with rover_data_manager: time series, 2D maps
with the rover's path and heatmaps, a 3D voxel map with a timeline, tables, condition filters and
exports, for novices and experts.

**Status: planned, ready for implementation.** There is no code yet. This repository holds the
design and the development plan (milestones M0 to M7, 116 tasks); implementation follows

## Planned quick start

```bash
git clone <this repository>
cd rover_data_explorer
./run.sh            # Linux, macOS (Windows: ./run.ps1); needs only Docker
# open http://localhost:8080, sessions are read from ~/rover_data (RDE_DATA_DIR)
```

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
