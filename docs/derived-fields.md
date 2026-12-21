# Derived fields

Some values a user wants to plot are not recorded, but follow from what is: the heading of the rover
from its orientation quaternion, its speed from consecutive positions. The ingest computes them once
and writes them as ordinary columns of the entry's main table, so views, conditions, alignment and
export use them like any recorded field. In `schema.json` they have `derived: true` (the UI shows a
badge). A rebuilt record (the record view) leaves them out, because it shows what was recorded.

## Which types have them

The rules are the `derived` lists of `schemas/semantics/*.yaml` (file format: [schemas.md](schemas.md)).

| Type | Entries, for example | Derived columns |
|---|---|---|
| `geometry_msgs/PoseStamped` | `robot_pose` | `pose.orientation.yaw`, `pose.orientation.pitch`, `pose.orientation.roll` (rad), `pose.position.speed` (m/s) |
| `nav_msgs/Odometry` | `odometry_filtered` | `pose.pose.orientation.yaw`, `.pitch`, `.roll` (rad); its speed is recorded, in `twist` |
| `geometry_msgs/Pose` | `path_planner_set_goal`, `path_planner_closest_reachable_goal` | `orientation.yaw` (rad) |

Only main tables have derived columns: the poses of a `nav_msgs/Path` are rows of a child table and
get none. An entry whose type could not be resolved gets none either.

## Column names

A derived column is named after the first path of the rule's `from` list plus the name of the field:
`from: [pose.orientation]` and `name: yaw` give `pose.orientation.yaw`, so the field reference is
`robot_pose.pose.orientation.yaw`. When the table already has a column of that name, the recorded
column stays, the derived field is left out, and the topic gets the note `derived_column_exists`
([cache.md](cache.md), "Topic note codes").

## Angles

Yaw, pitch and roll follow the ROS convention (rotations about the fixed x, y and z axes, in
radians; yaw and roll from -pi to pi, pitch from -pi/2 to pi/2). The quaternion is normalised first.
A quaternion with a null or not finite part, or with a length below 1e-6, gives null.

A derived angle jumps from pi to -pi when the rover turns through that direction. The align method
`linear` knows this and turns the short way between two samples; the result stays between -pi and pi.
Recorded angles are not treated so, since one of a joint may count on beyond pi. A mean is taken of the
numbers as they are, also of a derived angle: the mean of 3.1 and -3.1 is 0
([query/bins.md](query/bins.md), "Values").

The recorder formats v1 to v3 write numbers with 6 decimals, so an angle computed from them is exact
to a few microradians, not more.

## Speed

Speed is the distance in the ground plane (x and y) between a position and the previous one,
divided by the time between them. It is null, never a guess, when there is nothing sound to compute:

- at the first position;
- when the time between the two positions is longer than the hold of the topic (2.5 median intervals
  for a periodic topic). The rover may have driven anywhere during such a silence, and a jump of the
  position after it would show as a speed spike. An on change topic holds its value until the next
  sample, so it has no such limit (`robot_pose`, the only entry with a speed, is periodic);
- when the time did not move forward.

A row without a finite x and y has no speed, and the next row is compared with the last row that has
one. The time is the header stamp when both rows have one, else the receive time.

## Changing a rule

The derived columns are part of the cache, so a change of a rule or a formula raises
`INGEST_VERSION` ([cache.md](cache.md), "Versions"). A session whose cache was written with an older
version is stale and is ingested again; its recording is not touched.
