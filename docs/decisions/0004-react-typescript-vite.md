# 0004 React, TypeScript and Vite for the UI

Status: Accepted 2026-11-29

## Context

The UI is large and interactive (layout, builder, linked views, timeline, 3D) and will be built by
several agents in parallel. Builds run in Docker only.

## Decision

React with strict TypeScript, built with Vite inside Docker. Types shared with the backend are
generated from Rust (`ts-rs`).

## Alternatives

- Svelte 5: less code, smaller ecosystem for docking layouts and virtual tables.
- Plain JavaScript like web_app: consistent with the operator UI, but hard to keep a large app
  consistent and weak typing for parallel work.

## Consequences

- Largest ecosystem: ECharts bindings, TanStack Table, layout libraries, testing tools.
- The UI does not share code with web_app except the r3v worker approach and the robot assets.
