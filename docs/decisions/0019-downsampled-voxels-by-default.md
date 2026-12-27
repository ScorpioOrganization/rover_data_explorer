# 0019 The 3D view draws a downsampled voxel map by default

Status: Proposed 2026-12-26 (the owner asked for downsampled by default; the size of 0.08 m and the
selector wait for the owner's confirmation)

## Context

Decision 0007 records the full 0.02 m map and builds coarser levels at ingest. The view drew the
finest level within 3 000 000 voxels, which is the recorded one for a map of 2 million voxels
(76.5 MB unpacked, against 5.7 MB at 0.08 m on the session of 2026-12-26).

## Decision

The view draws 0.08 m unless its "Voxel detail" is set to full detail near the rover or everywhere.
Recording stays at 0.02 m.

## Alternatives

- Full detail near the rover by default: the box alone can add about 0.5 million voxels.
- A new 0.04 m level: every session would have to be ingested again.
- A smaller voxel budget: the size shown would depend on the size of the map.

## Consequences

- Saved workspaces show the downsampled map until the selector is changed.
- A click asks the server about the voxel of the level that is drawn (`probe` takes `lod`).
