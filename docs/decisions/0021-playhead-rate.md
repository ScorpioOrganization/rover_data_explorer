# 0021 The playhead updates at most ten times a second

Status: Proposed 2026-12-27

## Context

Playback set the playhead on every display frame and a drag on every pointer event. Each change
renders every view that follows the playhead and repaints the page. On the test laptop this took
95 percent of a core, and the 3D view, whose worker waits for the same thread, updated 0.5 times a
second.

## Decision

While playing and while the handle is dragged, the playhead of the time store changes at most every
100 ms. The line in the timeline is an element of its own, so that moving it repaints no lane, and
it follows the pointer at once during a drag. Steps, clicks and keys act at once.
Playback waits while the handle is dragged and goes on from where it is released; before, it ran on
from the pointer, which with fewer updates would part the line from the views.

## Alternatives

- Keep the display rate and make every follower cheaper: much more work, and each new view would
  have to keep to it.
- A CSS transition of the line between two changes: smoother, but the browser then composites at
  the display rate all the time; measured on the test laptop it cost 0.35 of a core and some
  3D frames. At 1x the line moves less than a pixel between two changes.
- A second, fast playhead outside the store for the views that draw cheaply: two sources of the
  time, and most of the cost was the repaint.

## Consequences

- Cursors in charts, on maps and the time label move ten times a second during playback.
- A new view that follows the playhead costs at most ten renders a second.
