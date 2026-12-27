# 0023 The level and speed of the map colours are view settings

Status: Accepted 2026-12-27 (chosen by the owner)

## Context

The 3D view colours the voxel map by height around height 0 of the map, at one fixed speed. On
uneven ground the colours near the rover say little, and small height steps are hard to see.

## Decision

A 3D view chooses level 0 of the colours by height: height 0 of the map (default) or the height of a
link of the robot model at the playhead. An offset in metres is added to it, and a factor sets how
fast the colours by height and by distance change. The defaults give the picture of before. The
renderer is not changed: all of it is in its configuration.

## Alternatives

- Level 0 always follows the rover: the same ground would change its colour while the rover drives.
- Follow the tilt of the link as well: a tilted colour plane over the whole map is hard to read.
- A fixed level typed by the user only: it has to be typed again for every place of the map.

## Consequences

- With level 0 on the rover, the colours of the whole map move with the height of the rover.
- The robot module of the render worker also runs with the model hidden.
