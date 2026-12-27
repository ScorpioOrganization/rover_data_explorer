# Decision records

One file per decision: context, decision, alternatives, consequences. A decision is changed by a new
record that supersedes the old one (the old one stays, marked "Superseded by NNNN").

| No. | Decision | Status |
|---|---|---|
| [0001](0001-local-backend-web-ui.md) | Local Rust backend in Docker plus browser UI | Accepted 2026-11-29 |
| [0002](0002-ingest-parquet-duckdb.md) | Ingest once into a Parquet cache, query with DuckDB | Accepted 2026-11-29 |
| [0004](0004-react-typescript-vite.md) | React, TypeScript and Vite for the UI | Accepted 2026-11-29 |
| [0005](0005-r3v-renderer-for-3d.md) | r3v-renderer for the 3D scene, missing features contributed upstream | Accepted 2026-11-29 |
| [0008](0008-condition-filters-first.md) | Condition filters are the first power user feature | Accepted 2026-11-29 |
| [0009](0009-deployment-local-first.md) | Localhost single user first, shared server later | Accepted 2026-11-29 |
| [0010](0010-docking-layout-shelves-builder.md) | Docking workspace; shelves builder with the wizard behind "New view" | Accepted 2026-11-29 |
| [0011](0011-machines-and-architectures.md) | 4 cores and 16 GB, amd64 and arm64; Raspberry Pi 5 best effort as server | Accepted 2026-11-29 |
| [0012](0012-english-ui-i18n-ready.md) | English UI, every string through a translation catalog | Accepted 2026-11-29 |
| [0013](0013-time-series-own-times.md) | Time series draw each series at its own topic's times; alignment only where values must pair | Accepted 2026-11-30 |
| [0014](0014-robust-topic-timing.md) | Topic timing: CV after dropping outlier intervals, plus per entry rules | Accepted 2026-11-30 |
| [0015](0015-cut-tail-all-leaf-paths.md) | Cut tail check compares all leaf paths with the previous record | Accepted 2026-11-30 |
| [0016](0016-synthetic-sample-session.md) | Sample session is synthetic, labelled so in the UI | Accepted 2026-11-30 |
| [0017](0017-host-allowlist.md) | Host allowlist against DNS rebinding, extra names through `RDE_ALLOWED_HOSTS` | Accepted 2026-11-30 |
| [0018](0018-optional-https.md) | https is optional: off by default, given or self signed certificate | Accepted 2026-12-21 |
| [0019](0019-downsampled-voxels-by-default.md) | The 3D view draws a downsampled voxel map by default | Proposed 2026-12-26 |
| [0020](0020-minimum-panel-size.md) | Panels have a minimum size; the docking area scrolls | Proposed 2026-12-26 |
| [0021](0021-playhead-rate.md) | The playhead updates at most ten times a second | Proposed 2026-12-27 |
| [0022](0022-firefox-render-resolution.md) | Firefox draws the 3D view at one canvas pixel per CSS pixel | Proposed 2026-12-27 |
| [0023](0023-map-colour-level.md) | Level 0 and speed of the map colours are settings of a 3D view | Accepted 2026-12-27 |
