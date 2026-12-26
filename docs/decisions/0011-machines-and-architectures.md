# 0011 Minimum machine and architectures

Status: Accepted 2026-11-29

## Context

The product owner wants RDE on anything with 4 or more cores and 16 GB of RAM, and preferably on a
Raspberry Pi 5 with 8 GB, but the Pi may be deferred or dropped if it costs too much.

## Decision

- Supported: 4 cores, 16 GB RAM, Docker Desktop with 8 GB, `linux/amd64` and `linux/arm64` images
  (the arm64 image also covers Apple Silicon).
- Raspberry Pi 5 (8 GB) is a best effort target, as a server only: RDE runs on the Pi and the
  browser on another machine draws the views (the 3D view needs WebGPU, which a Pi browser does not
  reliably have). A `small` profile lowers memory use. It is checked at the M3 release; if it needs
  more than configuration, it is dropped and recorded here.

## Consequences

- CI builds both architectures (cross build with buildx).
- Defaults (ingest memory budget, parallel entries, query limits) come from the profile.
- Ingest streams Parquet row groups to disk instead of holding a whole topic in RAM.
- The Pi check did not run at v0.2 for want of a device (owner, 2026-12-11) and is carried to a later
  release; the Pi stays a best effort target (docs/measurements.md, "Raspberry Pi 5"). It did not run
  at v0.3 either.
