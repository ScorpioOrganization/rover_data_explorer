# 0010 Docking workspace; shelves builder with the wizard behind "New view"

Status: Accepted 2026-11-29

## Context

Three layouts (docking workspace, dashboard grid, notebook) and two builders (wizard plus shelves,
shelves only) were mocked and reviewed in the browser (mockups v1).

## Decision

- Layout: docking workspace (resizable split panes and tab groups, data tree left, inspector right,
  timeline at the bottom). Dashboard grid and notebook/report are possible later expansions, not
  priorities.
- Builder: shelves (X, Y, Color, Size, Split by, Filter, Tooltip) with a "Show me" row of marks.
  "New view" is a split button: the main part creates an empty view with shelves; a small expand
  button next to it offers "Guided setup (wizard)" and "From template". The wizard ends in the
  shelves inspector.
- A built-in Time field is always available on every shelf, independent of topics.

## Alternatives

- Dashboard grid: simple for novices, weaker for debugging; kept as a later idea (saved layouts and
  the Summary view cover the health check case).
- Notebook / report: good for reports, clumsy for exploring side by side; kept as a later idea.
- Wizard first: easiest start but slower for experts; the wizard stays one click away.

## Consequences

- The mockups (`docs/ui/mockups/`) are discussion material for the team, not a specification;
  [ui/README.md](../ui/README.md) describes the behaviour to build.
- The layout host must support saving and restoring layouts as part of a workspace.
