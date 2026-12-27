# 0020 Panels have a minimum size; the docking area scrolls

Status: Proposed 2026-12-26

## Context

The docking workspace (0010) divided a fixed area among any number of views. Templates with four
rows left about 73 px of plot height at 1440x900, which cannot be read.

## Decision

Each dockview group is at least 320 px high. The docking area scrolls down when the groups need
more room. Templates wrap rows whose views would be narrower than 360 px, a group can be maximized, and the timeline
is at most `min(25vh, 12rem)` high.

## Alternatives

- More views behind tabs in the templates: hides views and does not help hand made layouts.
- Only smaller chrome and columns: not enough for four rows.
- A page per template row: a second navigation next to tabs, and breaks drag and drop between rows.

## Consequences

- A large template needs scrolling; no longer everything on one screen.
- The same template is laid out differently on windows of different width.
- A window too small for a saved layout enlarges the small splits, which can save new proportions.
