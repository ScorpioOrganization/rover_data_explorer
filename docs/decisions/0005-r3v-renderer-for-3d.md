# 0005 r3v-renderer for the 3D scene, missing features contributed upstream

Status: Accepted 2026-11-29

## Context

The 3D view shows the voxel map (at a time or final), the robot, the path and markers, with a
timeline. r3v-renderer (Rust, wgpu, wasm build used by web_app's Rover Visualization Lite) already
reads the voxel stream's FULL and DELTA bytes and renders the URDF robot. It lacks line strips,
point markers, per vertex colour, picking, transparency, labels, asset update and removal and
textures in the JS bindings; it is WebGPU only and has no LICENSE file yet.

## Decision

Use r3v-renderer in a Web Worker for the 3D scene. Missing features are contributed to its
repository (milestone M5). Until they land, the path and markers use instanced meshes with per
instance colour, picking is a CPU ray march in the worker, and labels are HTML overlays placed with
the camera matrix.

## Alternatives

- three.js with r3v's CPU tesselator for voxel meshes: lines, picking, labels and a WebGL2 fallback
  come ready made, but it is a second voxel rendering path (colouring redone, chunk batching needed
  for big maps) and nothing flows back to the operator UI.

## Consequences

- Same look as the operator UI; features added for RDE (for example the planned path in 3D) also
  benefit web_app.
- WebGPU is required for the 3D view (Chrome, Edge, Safari, Zen with WebGPU on); other views work
  without it.
- r3v-renderer needs a LICENSE before RDE depends on it (open item for the owner).
