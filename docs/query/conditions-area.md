# Conditions on an area of the map

An `in_area` condition holds while a position is inside a rectangle:

```json
{"type": "in_area", "x": "robot_pose.pose.position.x", "y": "robot_pose.pose.position.y",
 "x0": 0.0, "x1": 10.0, "y0": -1.0, "y1": 1.0}
```

It works like every other condition: on the receive times of its topic, over the whole session, then
`min_duration_s` drops the short intervals, and the result is cut to the window. The modes Highlight,
Only and Exclude mean the same as for a comparison.

- `x` and `y` are numbers of the same topic, so each sample is one position. The fields of two topics are
  refused. An element of a list (`data[0]`) is a number too; an enum counts as its code, a bool as 0 and 1.
- The border belongs to the area. The bounds can come in any order (a rectangle drawn from right to left).
- A sample holds its answer until the next one, at most for the hold of a periodic topic (2.5 median
  intervals; on an on change topic until the next one or the end of the session). So an interval ends in a gap of the pose topic, even when the positions before and
  after the gap are both inside, and never bridges it.
- A sample without one of the two values (null or nan) is outside.
- For a child table (`path_planner_path.poses[].pose.position.x`) a message counts as inside while one or
  more of its points are inside; both values must be of the same point. A message without points is
  outside. One of the two can be a field of the message itself, which then counts for all its points.

## Errors

| Code | Text | Reason |
|---|---|---|
| `unknown_entry` | the topic | the session has no such topic, for example no `robot_pose` |
| `unknown_field` | the field | the topic has no such field; `@time` is no field here |
| `invalid_request` | `area_fields_different_topics` | `x` and `y` are of two topics |
| `invalid_request` | `area_bounds_not_finite` | a bound is nan or infinite |
| `invalid_request` | `fields of two child tables ...` | `x` and `y` are of two lists of messages |
| `invalid_request` | `... is not a number ...` | a text or a whole list |
| `bad_value` | `min_duration_s ...` | a negative minimum duration |
