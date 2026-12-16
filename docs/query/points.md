# Points of Map 2D and Scatter

A `map2d` or `scatter` view without a bin on X or Y gives one row per point.

| Column | Type | Meaning |
|---|---|---|
| `x`, `y` | Float64 | the X field and the first Y field; `@time` is nanoseconds since the epoch |
| `color`, `size` | Float64, nullable | the color and size fields; null without such a field or without a value |
| `split` | Utf8, nullable | the split value as text: the enum label, `true` or `false`, the text, or the number |
| `t_ns` | Int64 | time of the row (the header stamp when the base topic runs on stamps) |
| `segment` | UInt32 | which piece of the path the point belongs to |

X, Y, color and size must be numbers, enums (their code) or booleans (0 and 1). Text fields and
whole lists are `invalid_request`; without X or Y the error text is `x_and_y_required`.

## Which rows

The rows are the samples of the base topic in the window, in time order: `align.base`, else the topic
of the color field, else the topic of Y. Fields of other topics are matched to those times with the
method and tolerance of the view's `align`; a value outside the tolerance is null, never invented.
A row without X or Y is dropped, and so is a row whose receive time the conditions exclude.

Fields of a child table (`path_planner_path.poses[].pose.position.x`) give one row per element.
They need their own topic as base.

## Segments

A line may join two points only when they have the same `segment`. The number starts at 0 and grows by
one before a point when, since the point before it,

- a row of the base topic was dropped (no X or Y, or excluded by a condition), or
- more time passed than the hold of the base topic (2.5 median intervals of a periodic topic; an on
  change topic has no such limit), or
- another message began (child tables only).

So a path never jumps over a silence of the pose topic, and each message of a planned path is a line
of its own.

## Point limit

More than `max_points_2d` points (20000 by default) are thinned: with `k = ceil(points / limit)`
every `k`-th point of each segment stays, counted from the first one of the segment, plus the last
one. Segments therefore keep their ends, and a result can have slightly more rows than the limit.
`rde.downsampled` is then `true`. The export has no limit.

## Metadata

Besides the keys of [every result](README.md):

| Key | Meaning |
|---|---|
| `rde.rows_in_window` | samples of the base topic in the window, matched or not |
| `rde.rows_after_conditions` | those the conditions leave, also the ones without X or Y |
| `rde.unmatched_series` | matched fields (X, Y, color, size) without a value in any row of the window |
| `rde.total_rows` | points before the limit |
| `rde.null_stamp_rows` | JSON object: field to rows received in the window that are left out because the field runs on stamps and the stamp is null. A base topic without a field of its own in the view is listed as `@time` |
