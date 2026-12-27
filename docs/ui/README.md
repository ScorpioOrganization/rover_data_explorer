# User interface

This text is the UI specification. The mockups in [mockups/](mockups/) are a discussion draft
with fake data for the team; when they and this text disagree, this text wins. Changes after team
feedback go through a decision record.

Layout and builder decisions: [0010](../decisions/0010-docking-layout-shelves-builder.md).

## Look

- Dark theme in the operator UI's colours: accent `#cc6018`, panels `#444444`, darker background,
  light text. System font; monospace for field names and values.
- Categorical colours that stay readable on dark backgrounds and for colour blind users; sequential
  scales perceptually uniform (viridis like) with a colour bar. Errors red, warnings amber.
- Plain words, no jargon in labels; units always shown next to values.

## Screens

### Session picker

- Data folder path (from the server configuration) and a search box.
- One row per session: name, rover time (the start in the rover's local time, as in the session
  name; an open session shows its start in the browser's time zone or UTC), duration, size, format badges (`folder`, `.tar.xz`,
  `contains .zst`, recorder format version), topic count, voxel data yes or no, cache status (not
  ingested, ingesting with progress, ingested, failed with the translated error code and the raw
  reason as a muted diagnostic), actions (Open, Ingest, Remove from cache). Remove from cache also
  deletes the saved workspaces of that session, so it asks first and says so.
- Warnings per session, expandable: old format without type names, cut last records, unreadable
  files, voxel history gaps. The text of backend warnings and of topic notes comes from the
  translation catalogs by code (`sessions.warning.<code>`, `topics.note.<code>`), not from the
  backend.
- "Open sample session" for the tutorial; the sample row carries a "synthetic sample" badge
  ([0016](../decisions/0016-synthetic-sample-session.md)). (Upload of sessions arrives with the shared server.)

### Workspace (docking layout)

```
+ header: app name | session chip | Sessions | Templates | Export | Help | [New view | v] +
+ condition bar: chips with mode (Highlight / Only these times / Exclude) | + Condition   +
| data tree      | docking area: split panes, tab groups of views     | inspector         |
| (search,       |                                                    | (selected view:   |
|  Built-in Time,|                                                    |  mark, shelves,   |
|  topics,       |                                                    |  align on, style, |
|  fields)       |                                                    |  export)          |
+ timeline: play | speed | playhead | window | lanes, events, conditions, voxel validity    +
```

- Panes are resizable; views can be tabbed, split, moved, duplicated, closed. The arrangement is
  part of the workspace and is saved with it.
- A group of panes is at least 320 px high. When they need more room than the docking area has,
  it scrolls down ([0020](../decisions/0020-minimum-panel-size.md)).
- With more than one group, each has "Maximize view" at the end of its tab bar: it fills the
  docking area until "Restore view". This is not saved and alone does not change the workspace.
- The timeline is at most `min(25vh, 12rem)` high; more lanes scroll.
- The workspace (views, layout, conditions, window and playhead) is saved one second after the last
  change; an edit of views, layout or conditions waits five seconds at most, so it is saved during
  playback too. When another tab or window saved the same session's workspace meanwhile, the save is
  refused (docs/api.md, revision) and a dialog says "This workspace was changed in another tab or
  window." with **Load theirs** (the saved copy replaces the unsaved changes here) and **Keep mine**
  (this workspace is saved over theirs); nothing is saved until one is chosen. A save of this page
  whose answer was lost on the way does not count as a change elsewhere.
- When the saved workspace cannot be loaded, saving is off, so it is not overwritten by views that
  never saw it. The header says "Saving is off" until a Retry loads it, or a template or an import
  replaces it. The page asks before it is closed with changes, leaving the session says that they
  were not saved, and "Export workspace" keeps them in a file. While the saved workspace still
  loads, that export is refused: it would be empty.
- Clicking a view selects it; the inspector follows the selection.
- Every view header has a title, a "?" popover explaining the view, and a menu (duplicate, export,
  close, reset).

### Data tree

- **Built-in** group at the top with the **Time** field (always present, see [Time](#time)).
- One node per topic (the recorder's entry name), showing message type, message count and rate (or
  "on change"), and a notes icon when the data has caveats (receive time resolution, cut records,
  missing type, timing class and hold).
- Topics without records (count 0, often an unknown type) are listed after all other topics and
  drawn in the muted text colour; they still open and their fields can still be used.
- Fields as children with a unit badge or enum badge; nested fields as sub nodes; arrays of
  messages as a child node (`data[]`) whose fields can split series (for example by `device_name`).
- Search filters topics and fields as you type (Ctrl+K focuses it).
- Fields are dragged onto shelves; double click adds the field to the selected view.
- A list of numbers (for example `joint_states.position`) is added as one element: its row has a
  number box that chooses it (`joint_states.position[3]`, 0 until changed), for double click, Enter
  and drag; the shelf field picker always adds element 0. A field the target shelf does not take (a list of texts on Y) is refused with a toast that says why, the
  same rule as a drop on an inspector shelf.

### Inspector and shelves

- **Mark**: Line, Scatter, Heatmap, Path, Bar, Histogram, Table, Events, Summary, 3D. Heatmap is
  the Map 2D view with bins and Path is Map 2D with points (there are no separate view kinds).
- **Shelves**: X, Y (several), Color (with aggregation for binned marks), Size, Split by, Filter (view
  level conditions), Tooltip. A chip has an x to remove it and a small menu (aggregation, show as,
  bin). Several fields on one shelf are ordered by dragging a chip onto another one, or with Alt+Up
  and Alt+Down on it.
- **Show me**: a row of marks, each enabled when the fields on the shelves fit it (for example
  Heatmap when X and Y are positions or Time and Color is numeric). The Mark list offers every
  mark; it drops the fields the new mark does not draw. Heatmap gives positions cells of 2 m, Time
  bins of one minute and two plain numbers bins of a 20th of the range of X (else of Y); bins that are
  there stay, except on positions.
- **Align on**: base topic, method (previous, nearest, linear), tolerance in seconds (default:
  each matched topic's hold, shown), and a short explanation of the effect. Shown whenever values
  of several topics must pair (scatter, map, table, color, split). A time series with fields from
  several topics shows "each series on its own times" instead and the align settings only for a
  split by a field of another topic ([0013](../decisions/0013-time-series-own-times.md)).
  Events and Summary read every field on its own times and never show it.
- **Style**: title, axis labels, colour scale, bin size, ranges.
- **Export**: PNG, SVG, CSV, JSON of this view; disabled with the reason when the view shows
  nothing (every lane of an Events view hidden). An image has the notices of
  the view (points, axes or split values left out, larger cells) as text lines below the chart. A
  view that shows a message instead of a chart gives no image and says so.

### New view

- "New view" is a split button. The main part creates an empty view with empty shelves and the hint
  "Drag fields from the data tree onto X, Y, Color".
- The expand button next to it opens: Empty view, Guided setup (wizard), From template.
- Guided setup asks what you want to see (value over time, value over position, compare two values,
  distribution, 3D map, table, events and states), then the fields and summary, shows a preview,
  and creates the view; the user continues in the shelves inspector.

### Time

- The Time field can go on any shelf (X, Y, Color, Size, Split by, Filter).
- Its chip menu: show as like the timeline (the default: clock or since start, as the timeline's
  "Since start" switch), clock (13:21:42), since start (T+00:23:41) or seconds since start; bin
  none, 10 s, 1 min, 5 min.
- With fields from one topic it uses that topic's timestamps; in a time series each series uses its
  own topic's timestamps; in other views with several topics, the base topic's. A view
  can switch a topic to its header stamp; the chip then says so.
- Its "?" text explains the receive time resolution (about 100 ms).

### Condition bar

- Chips `field op value [for at least N s]` with a mode: Highlight, Only these times, Exclude these
  times; the chip shows the number of intervals and their total length.
- A condition the server cannot evaluate (a field the session lacks, a wrong value) has a red chip
  whose tooltip says why, on the Filter shelf too. The others keep working. A view drawn without
  it says "1 condition failed" in its header, and its exports (images and data) are refused until
  the condition is corrected or disabled; a failed Highlight refuses nothing.
- "+ Condition" form: field (searchable), operator, value (enum fields offer their names), minimum
  duration.
- Brushing an area on a map offers "Add as condition" (rover inside the area).
- Conditions apply to every view; a view can opt out in its Filter shelf.

### Timeline

- Axis over the whole session, clock or since start. The "Since start" switch also sets how times
  read in every view without a Time format of its own; since start counts from the recorded
  session start everywhere.
- Lanes: data availability of the topics used by open views (gaps visible; the topic names stand
  beside the bars), autonomy state band,
  error and warning markers, condition intervals, voxel history validity.
- Time window: a brush that can be moved, resized or drawn anew; every view follows it. Dragging
  inside a time series zooms the window; double click resets.
- Playhead: draggable; play and pause with speed (1x to 60x); moves the robot on maps and in 3D and
  the crosshair in time series. While playing and while dragged the views follow it at most every
  100 ms (`PLAYBACK_UPDATE_MS` in `frontend/src/timeline/usePlayback.ts`), the line in the timeline
  too. Playback waits while the handle is dragged.

### Views

| View                    | Behaviour                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                     |
| ----------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Time series             | several fields, each drawn at its own topic's times, up to four Y axes (left, right, second left, second right): a field added to Y goes to the axis of its unit, the chip menu moves it, an axis with one line has its colour, and outer axes that would leave the plot less than half of the width are left out with a note; legend toggles, crosshair tooltip with the previous sample of every topic within its hold (with time bins the value of the bin; a count has no unit), condition bands, drag to zoom; the margins grow with the axis labels, and two fields with the same split values get different colours while the palette lasts                                                                                                            |
| Table                   | one topic, virtual scrolling, sort, per column filters (`<-80`, text), click a row for the raw record drawer (indented tree as recorded)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                      |
| Events and states       | shelves Y, Tooltip (several fields; the hover tooltip shows the value each had at the start of the event, or "no sample" beyond its hold) and Filter; one lane per field (enum, bool, text, integer; fields of message arrays have no events), its name in a label column of at most about 40 % of the view width (a longer name is cut at its start, the hover tooltip shows it whole): state fields as coloured bands with names, counters and errors as markers (errors red, warnings amber), click to move the playhead; arrow keys choose an item and Enter moves the playhead to it; Style hides and orders lanes (a removed field forgets its lane settings; a hidden lane is not requested and not exported; with every lane hidden the view says so) |
| Summary                 | tiles with min, max, mean, count, time in state, for chosen fields, over the window                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                           |
| Map 2D                  | ground plane x and y of `map` (metres, equal scale): path coloured by any field, heatmap bins with aggregation and cell size, goals, planned paths, base, robot at playhead, colour bar, scale bar, area brush                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                |
| Scatter, bar, histogram | any fields including Time; binning and aggregation; split by field: the 15 values with the most samples and one group Other for the rest; the legend of a scatter hides and shows split values and the view keeps the choice, the legend of bars only names them                                                                                                                                                                                                                                                                                                                                                                                                                                                                                              |
| 3D scene                | voxel map at playhead or final, coarse level for the whole area and full detail in a crop box, colour by height or time first seen, robot, path, markers, click a voxel for details, play along the timeline, compare with the end of the session, PNG export. Needs a session with voxels and WebGPU; without WebGPU it explains why and offers Map 2D                                                                                                                                                                                                                                                                                                                                                                                                       |

#### 3D scene settings

Fixed settings of the scene (`frontend/src/scene3d/config.ts`):

| Setting                | Value     | Meaning                                                                                                                                           |
| ---------------------- | --------- | ------------------------------------------------------------------------------------------------------------------------------------------------- |
| `coarseBudgetVoxels`   | 3 000 000 | most voxels of the coarse map of the whole area                                                                                                   |
| `downsampledVoxelM`    | 0.08      | smallest voxel edge in metres drawn unless the view asks for full detail; a map without such a level is drawn at its coarsest one                 |
| `detailBudgetVoxels`   | 8 000 000 | most voxels of the full detail crop box; the box shrinks to keep to it                                                                            |
| `cropEdgeM`            | 12        | edge of the crop box in metres that a new view starts with                                                                                        |
| `cropRefetchMargin`    | 0.25      | outer part of the crop box; the box is fetched again around the robot when the robot leaves the inner 75 percent of its edges                     |
| `scrubDebounceMs`      | 150       | how long the playhead rests before the map of its time is fetched, in ms                                                                          |
| `playbackStepMs`       | 250       | while playing, the map follows the playhead at most this often, in ms                                                                             |
| `playbackLagS`         | 1         | while playing, a map this much recorded time behind the playhead counts as current, in s                                                          |
| `playbackHoldMs`       | 3000      | while playing, a robot that lags and was not drawn again for this long is taken away, in ms                                                       |
| `maxFramesInFlight`    | 2         | most frames the GPU may have unfinished; no new frame is presented until one is done, so the picture stays close to the input                     |
| `frameWaitMs`          | 250       | a frame is presented this long after the one before even at that limit, in ms: the notice of a finished frame can come late while the map uploads |
| `maxPixelRatioFirefox` | 1         | most canvas pixels per CSS pixel in Firefox, which reads a larger canvas back at a high cost; a PNG export keeps the screen's resolution          |
| `staleNoteDelayMs`     | 500       | how long the map of another time is shown before a note says so, in ms                                                                            |
| `maxDeltaSpanS`        | 120       | longest stretch of recorded time that is caught up with deltas, in s; beyond it the map is fetched whole                                          |
| `compareOpacity`       | 0.35      | how much the final map of compare mode covers what is behind it, from 0 to 1                                                                      |
| `timeBuckets`          | 8         | colours (and layers) of the voxels by the time first seen; at most 61; each is a request the server works on for seconds when the map is large    |
| `timeBucketRequests`   | 2         | how many of them are fetched at the same time; the server reads voxels for `query.pool_size` requests at once                                     |
| `requestRetries`       | 2         | how often a request for voxels is sent again after the connection was lost or the server failed (5xx)                                             |
| `requestRetryMs`       | 500       | how long to wait before that, in ms                                                                                                               |
| `maxPathPoints`        | 20 000    | most points of the driven path; a longer path is thinned                                                                                          |

Settings a view keeps (`style` of a `scene3d` ViewSpec):

| Key                                    | Values (new view)                            | Meaning                                                                                                                                                      |
| -------------------------------------- | -------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `colorMode`                            | `height` (default), `distance`, `time`       | voxel colour by height, by the distance from the camera or by the time first seen                                                                            |
| `levelMode`                            | `map` (default), `rover`                     | level 0 of the colours by height: height 0 of the map, or the height of a part of the rover at the playhead                                                  |
| `levelLink`                            | a link of the robot model (`base_footprint`) | the part of the rover for `levelMode` `rover`                                                                                                                |
| `levelOffsetM`                         | 0                                            | metres added to level 0, from -10000 to 10000                                                                                                                |
| `colorSpeed`                           | 1, from 0.01 to 100                          | how fast the colours by height and by distance change                                                                                                        |
| `mapTime`                              | `playhead` (default), `final`                | the map at the playhead or at the end of the session                                                                                                         |
| `compareFinal`                         | `false` (default), `true`                    | compare mode: the final map translucent over the map of the playhead                                                                                         |
| `showRobot`, `showPath`, `showMarkers` | `true`                                       | what is drawn over the map                                                                                                                                   |
| `voxelDetail`                          | `downsampled` (default), `near`, `full`      | the whole map at `downsampledVoxelM` or coarser; the same with full detail in the crop box around the robot; or the finest level within `coarseBudgetVoxels` |
| `cropEdgeM`                            | 12                                           | edge of the full detail crop box in metres (not used when `downsampled`)                                                                                     |
| `tabOf`                                | id of another view (not set)                 | the template layout puts this view behind that one as a tab; read only when a template is applied ([templates.md](../templates.md))                          |

**Camera.** A drag turns the view around the pivot and the wheel zooms. A drag with the right or
middle button, or with Shift, moves the pivot, as do Shift and the arrow keys. Home goes back to the
starting view.

**Level and speed of the colours.** With "Level 0" on "Rover" the colours by height start from
the height of the chosen part of the rover, also with the model hidden and on the final map. Only the
height of the part counts, not its tilt. Without a pose at the playhead, without a pose topic or
when the robot model cannot be loaded, level 0 is that of the map; a part that the model does not
have counts as the base of the rover. While the pose of a new time is on its way the last level
stays. "Color change speed" 1 is the usual look, a higher one changes the colours over a smaller
difference of height or distance; the colours by time are not affected. The rover is followed only
while the colours are by height. The map of compare mode has
the same level and speed.

**Inspector.** The section "3D view" sets the keys above: map time (playhead or end of the
session), compare with the end of the session, colour, level 0, its offset and the colour change
speed, voxel detail, show robot, path and markers, and the edge of
the full detail box (0 draws none; hidden while the detail is `downsampled`).
The export is `<view title>.png` of the picture, with characters outside `[A-Za-z0-9._-]` as `_`.

**Templates.** "3D map" (`map_3d`) is a 3D view of the map at the playhead and, in a second tab, one
of the final map; a session without a voxel stream skips both. Only the tab in front is drawn: the
other one gives its memory back and loads its map again, with the camera it had, when it is opened.
"Blind spots" has a Map 2D of the voxel coverage (occupied voxels per 0.5 m cell, topic
`<entry>_coverage`), skipped without voxels. Its cells and its title assume the default
`voxels.coverage_cell_m` of 0.5 ([configuration.md](../configuration.md)).

**Memory.** The settings keep one 3D view of a 5 h session below 1.5 GB of browser memory. Every 3D view that is on the screen has a renderer and maps
of its own and nothing limits their number, so two of them side by side can need more than that. As
tabs of one group they do not: only the one in front is drawn.

**Picking.** A click on a voxel opens a tooltip with the position of its centre in the ROS map
frame, when it was first seen, its edge, the pose of the robot that came closest to it up to the
time of the map (time and distance) and the time of the map. The voxel is one of the drawn map, so
all of this is of its time, also while the map of the playhead is still on its way. The voxels are
those of the map in the worker (the finest level where two are drawn), not the drawn surface; the
robot, path and markers are not picked. The server says when a voxel of the recorded size was first
seen; for a voxel of a coarser level (outside the box around the robot) the tooltip says that this
is only known at full detail. A press that moves more than 4 px turns the camera and is no click.
With the view focused Enter picks in the middle of the picture. The tooltip goes with a click
beside the map, its close button, Esc, a move of the camera, a new size of the view and every change
of the drawn map (another time, level, box or colours), also while playing. Closing it gives the
focus back to the view.
When the server does not answer, only the position is shown.

`align.base` names the voxel stream entry of the view; a new view takes the first one by name.
The only shelf is Color, the field that colours the driven path. Export is PNG only. Drag turns
the camera, the wheel zooms, a click shows the voxel there, and Enter the one in the middle. With the view focused the arrow keys turn the camera and + and -
zoom; the arrows then do not step the timeline. Without WebGPU the view says why (plain http from another machine,
no WebGPU in the browser, no adapter, no OffscreenCanvas) and offers Map 2D. When the GPU device
is lost or the renderer fails, a button reloads the 3D view.

**Voxel map.** The whole area is drawn at the finest level that keeps to `coarseBudgetVoxels` and,
unless "Voxel detail" is `full`, is at least `downsampledVoxelM` (0.08 m). The default,
`downsampled`, has no box. With `near`, and with `full` when that level is not the full detail, a box with yellow edges around the robot shows the full detail.
The box follows the last robot pose at or before the playhead; a session without poses has the box
at the centre of the map. A box that does not fit is halved up to three times, then the map is
drawn without it and a note says that not everything is drawn; when the robot leaves the inner part
of the box, the full edge is tried again. Without a playhead, or with `mapTime` `final`, the last
map is shown. With `final` only the voxel map is of the end; robot, path, markers and the detail box
still follow the playhead. While playing, only the changes of the map are fetched. In the `time` mode each colour
is one stretch of the recording (dark is old, yellow is new) and there is no box. While playing it
is not fetched again: the picture stays until the playhead rests. Known limit: on a large map these
colours are slow, about 25 s for each new time of a 5 h session on a loaded machine, and that keeps two of the voxel readers of the server busy.

Notes over the picture say when there is no map: it still loads, the map is too large even at the
coarsest level, the recording had another resolution then and may lack the coarser levels, or the
voxel map of the session was not built (the session information says why). While the map of the playhead is on its
way the older one stays; a note then says of what time the picture is. In the `time` mode this is
also so while playing.

**Compare mode.** With `compareFinal` the map of the end of the session lies over the map of the
playhead as a translucent layer, in the colours by height, so what was mapped later shows faintly.
It is fetched once, at the level the whole area would have at this voxel detail (it
has no detail box), and clicks do not pick it. On a map so large that this is not the full detail,
its larger voxels enclose the small ones of the detail box: the whole box then looks veiled, also
where nothing was mapped later. It is hidden while there is no map of the playhead,
and there is none without a playhead or with `mapTime` `final`, where the switch is off limits.
The map of the playhead comes first: when the two do not fit the GPU together, compare mode is
turned off with a note and the map of the playhead stays. A note also says when the final map is
incomplete or cannot be fetched. The switch stays on; turn it off and on to try again.

**Incomplete map.** Where the recording has no complete voxel map (before the first whole map,
after messages went missing, after the voxel mapper was restarted, after the last voxel message)
no voxels are drawn, never a part of a map; robot, path and markers stay. A banner says "Voxel map
incomplete here" with the reason, and a button moves the playhead to the nearest time with a map.
A session without any such time says so instead. With `mapTime` `final` the banner is about the
voxel map at the end of the session, whatever the playhead, and it has no button.

The timeline has a lane "Voxel map" for a session with voxels, one row per voxel stream: time with
a map is a solid bar, time without one is hatched (also a short stretch stays visible) and its
tooltip names the reason, the rows are named when there is more than one, and a tick marks
a change of the voxel edge. Before the first and after the last voxel message the lane is empty.

**Robot.** With `showRobot` the model of the rover description package is drawn with its
base_footprint at the last robot pose at or before the playhead, with the joints of the last
`joint_states` message at or before it; a joint the message does not name is at 0. As on Map 2D there
is no robot without a playhead, and it is hidden when the pose topic was silent for longer than its
hold. Its meshes are removed from the renderer when `showRobot` is turned off or the view closes.
Pose and joints of one time are drawn together; when they take longer than
`staleNoteDelayMs`, the robot of the older time is hidden until they are here. A note says when the
robot cannot be fetched; a model that cannot be loaded is not tried again until the view is opened
anew, unless the network or the server failed. The pose topic is the first one with a position that is no goal
(`robot_pose` first). The renderer lights the robot from above, so faces turned away from that
light are nearly black on the dark background.

**Path and markers.** With `showPath` the whole driven path of the session is a line, broken where
the pose topic was silent for longer than its hold; over `maxPathPoints` it is thinned. It is
coloured through viridis by the field on the Color shelf (gray where it has no value) over the
range of the path. Without a field, or with one that cannot colour it (a text or a list), it is
white. The latest planned path of each path topic at or before the playhead is drawn too. With
`showMarkers` the latest goal of each goal topic at or before the playhead is an arrow of 1 m lying
on the goal and pointing where the goal heads; all goals are one batch of markers, removed when
there is none to show. Goals and planned paths have the colour their topic has on a new Map 2D, whichever
topics have a message at that time. Lines are drawn over everything, the map included. Without a
playhead there are no planned paths and goals. When those of the playhead take longer than
`staleNoteDelayMs`, the ones of the older time are hidden until they are here. A note says when the
path or the markers cannot be fetched; a driven path that the server refuses is not asked for again
until the view is opened anew or its Color field changes.

Linked behaviour: hover in one time view shows the crosshair in all; the playhead is shared; the
window is shared unless a view pins its own.

Empty and error states: every view says why it is empty (no data in window, topic missing, all data
excluded by conditions, alignment tolerance too small) and offers the fix.

### Help

- Welcome card on the session picker on first use: "Open the sample session and take the tour"
  ingests the sample when needed, opens it and starts the tour; "Skip" hides the card for good.
  Without a sample session the card offers the tour alone.
- Start panel in a workspace without views: guided setup, from template, an empty view, and the
  templates that fit the session.
- Tour of seven steps (open a session, data tree and search, new view, time window and playhead,
  conditions, export, templates), started from the welcome card and from the Help menu. The help
  sheet can be open on top of it.
- Help side sheet: getting started, building a view, time and alignment, conditions, exporting,
  keyboard shortcuts, about the data (receive time, precision, old formats).
- "?" popovers on every panel, inspector section and shelf.
- Keyboard: Space play and pause, Left and Right step, Ctrl+K search, N new view, ? help, Esc close, Alt+Up
  and Alt+Down move a field on its shelf. Space, Left, Right and N do nothing while the focus is in
  an open popover (a menu, a form, a field picker) or a dialog. A popover with a field search opens
  with the focus in it. Esc in a field search with text clears the text; the next Esc closes the
  popover, dialog or tour.

## Mockups

| Version                             | Content                                                                                                                                                | Status           |
| ----------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------ | ---------------- |
| [mockups/v2](mockups/v2/index.html) | docking layout, shelves builder with wizard behind "New view", built-in Time field, open questions for the team; dashboard and notebook as later ideas | discussion draft |

Open `index.html` directly from disk (no server needed). All data is fake.
