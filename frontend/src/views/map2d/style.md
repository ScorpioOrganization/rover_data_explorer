# Style of a Map 2D view

`ViewSpec.style` of a view of kind `map2d`. Every key is optional; a value of the wrong type reads as
missing and unknown keys are kept. Read by `readStyle` in `style.ts`.

| Key           | Type                                         | Default                                 | Meaning                                                                                                                                                                                                                                                                                        |
| ------------- | -------------------------------------------- | --------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `overlays`    | list of `{ id, kind, label, x, y, visible }` | the candidates of the session           | Goals and planned paths drawn on top. `kind` is `points` (one marker per message) or `polyline` (one line per message, only the newest at the playhead is shown). `x` and `y` are FieldRefs. A repeated `id` is dropped. Missing: `visible` reads as true, `id` and `label` as the X FieldRef. |
| `markers`     | list of `{ label, x, y }`                    | `[{ "label": "Base", "x": 0, "y": 0 }]` | Labelled points at fixed places, in the unit of the axes.                                                                                                                                                                                                                                      |
| `robot`       | boolean                                      | `true`                                  | The robot at the playhead, turned by the derived yaw of the X topic when it has one.                                                                                                                                                                                                           |
| `min_count`   | integer from 1                               | `1`                                     | Heatmap: cells with fewer samples are not drawn.                                                                                                                                                                                                                                               |
| `color_range` | `[min, max]` or null                         | null, from the data                     | Fixed colour scale. Values outside take the colour of the nearer end. With Time as colour the ends are seconds since the session start.                                                                                                                                                        |

## Overlays

Without `overlays` the map offers every other topic with a position in its main table as points
(shown when the topic name contains `goal`) and every child table of positions, such as the poses of
a `nav_msgs/Path`, as a polyline (shown). With `overlays` only the listed ones are drawn; the
inspector still lists the other candidates, switched off. An overlay of a topic the session lacks is
not drawn and gives no error.

## What the layers ask for

The robot and the overlays are queries of their own: X and Y of one topic in the time window of the
view, without bins and without conditions, so excluding time from the analysis does not hide the goal
that was valid then. Outside the time window of the view the playhead shows neither robot nor planned
path, and the map says so. A goal or path sent before the window starts is therefore not shown. Each field
on the Tooltip shelf is one more query, the same view with that field as colour.
