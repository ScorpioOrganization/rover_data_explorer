# Decision records

One file per decision: context, decision, alternatives, consequences. A decision is changed by a new
record that supersedes the old one (the old one stays, marked "Superseded by NNNN").

| No. | Decision | Status |
|---|---|---|
| [0001](0001-local-backend-web-ui.md) | Local Rust backend in Docker plus browser UI | Accepted 2026-11-29 |
| [0002](0002-ingest-parquet-duckdb.md) | Ingest once into a Parquet cache, query with DuckDB | Accepted 2026-11-29 |
| [0003](0003-format-adapters.md) | Session reading in three versioned adapter layers | Accepted 2026-11-29 |
| [0004](0004-react-typescript-vite.md) | React, TypeScript and Vite for the UI | Accepted 2026-11-29 |
| [0005](0005-r3v-renderer-for-3d.md) | r3v-renderer for the 3D scene, missing features contributed upstream | Accepted 2026-11-29 |
| [0006](0006-voxel-recording.md) | Voxels recorded through the compression update `.yaml.zst` plus a sync hook; keyframes at ingest | Accepted 2026-11-29 |
| [0007](0007-full-resolution-voxels-lod.md) | Record the full 0.02 m voxel stream with zstd; LOD built by the backend | Accepted 2026-11-29 |
| [0008](0008-condition-filters-first.md) | Condition filters are the first power user feature | Accepted 2026-11-29 |
| [0009](0009-deployment-local-first.md) | Localhost single user first, shared server later | Accepted 2026-11-29 |
| [0010](0010-docking-layout-shelves-builder.md) | Docking workspace; shelves builder with the wizard behind "New view" | Accepted 2026-11-29 |
