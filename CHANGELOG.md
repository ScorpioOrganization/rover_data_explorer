# Changelog

Versions of Rover Data Explorer (RDE). The plan of each milestone is in

## Unreleased

### Added

- Optional https, off by default: `RDE_HTTPS=1 ./run.sh`, or the keys `tls.enabled`,
  `tls.cert_file` and `tls.key_file`. Without a certificate the server makes a self signed one and
  keeps it in the cache folder. `RDE_PUBLISH_ADDRESS` publishes the port on another address than
  `127.0.0.1`; RDE has no login, so read "Https" in `docs/configuration.md` first.

### Changed

- The health check of the image is now `rde-server healthcheck`.

## 0.2.0 (2026-12-21)

Second release (milestone M3): the 2D map and more kinds of views, templates, guided setup and
help.

Every session has to be ingested again with this version (click Ingest once per session): the
ingest writes new columns and events, and the cache records more. Saved workspaces are kept. They
live in the cache folder, so do not delete it.

### Added

- Map 2D: the driven path coloured by any field, a heatmap in cells with an aggregation and a cell
  size, goals, planned paths, the base and the robot at the playhead, scale bar, colour
  bar. Dragging an area with the brush adds it as a condition.
- Scatter, with points or as a heatmap of two fields; Bar and Histogram, with bins, aggregation and
  a split; Summary, tiles with minimum, maximum, mean, median, count and the time in each state.
- "Show me" offers the marks that fit the fields on the shelves; shelves for Color and Size.
- Templates: Health check, Radio coverage, Drive and power, Autonomy run and Blind spots. A
  template binds to the topics the session has and names the views it had to leave out.
- Guided setup: asks what you want to see, then the fields, and shows a preview before it adds the
  view.
- Help: a tour of seven steps, a help sheet (`?`), a "?" on every panel, inspector section and
  shelf, a welcome card on the first start and a start panel in an empty workspace. `N` adds a
  view.
- Time series: up to four Y axes (Left, Right, Left 2, Right 2). A field added to Y goes to the
  axis of its unit, and "Axis" in the menu of its chip moves it. An axis with one line has the
  colour of that line. Saved views keep their axes.
- Workspace: the header shows "Saving is off" when the saved workspace could not be loaded; closing
  the page asks first, and leaving the session says that the changes were not saved.
- A synthetic sample session inside the app, listed after your own sessions.
- Derived fields: yaw, pitch and roll of orientations and the speed of positions
  ([docs/derived-fields.md](docs/derived-fields.md)).
- Conditions: "inside an area" of the map.
- Events of fields inside lists of messages, one lane per element, for example `restart_counter` of
  each CAN device.
- Events view: a Tooltip shelf; hovering an event shows the value each of its fields had at the
  start of the event.
- Shelves: the fields of Y and Tooltip are reordered by dragging a chip onto another one, or with
  Alt+Up and Alt+Down; the help lists the keys.
- The time display of the timeline (clock or since start) applies to every view; a view can still
  choose its own.
- Data tree: a list of numbers has a box that chooses the element to add.
- Keyboard: the data tree, the menus and the dialogs work without a mouse.
- Configuration: `query.max_points_2d` (default 20000, profile small 5000) limits the points of a
  Map 2D or Scatter layer, `query.max_bins` (20000, small 5000) the cells of a heatmap and the bars
  of a histogram.
- Configuration: `query.max_open_sessions` (default 8, profile small 3) limits how many sessions
  keep their query engine open; opening one more closes the one used longest ago, so a long
  running server no longer holds the memory of every session it ever showed.
- Configuration: `allowed_hosts` takes an IPv6 address in brackets (`[fd00::5]`).
- API: `POST .../templates/{id}/bind`, and queries of the kinds `map2d`, `scatter`, `bar`,
  `histogram` and `summary`.

### Changed

- Time series: the "right axis" switches of the Style section are gone; the axis of a field is
  chosen in the menu of its Y chip.
- Scatter: Split by draws the 15 values with the most points and one group Other; a field with
  thousands of values no longer freezes the page. Values switched off in the legend stay off and are
  saved with the view. The legend of bars takes no clicks.
- Time series: Split by draws the 15 values with the most samples, and the view says how many are
  left out (API: `rde.split_values_left_out`); a field with hundreds of values no longer blocks the
  session for minutes. Exports keep all values.
- Export: PNG and SVG carry the notices of the view (points, axes or split values left out, larger
  cells) as text below the chart.
- Conditions: one that cannot be evaluated no longer fails all conditions and views of the
  workspace. Its chip says why, a view drawn without it says so in its header. API: such a
  condition answers with its own `error`, `/query` lists its id in `rde.failed_conditions`.
- API: `GET .../workspaces/{name}` answers `204 No Content` when no workspace of that name is
  saved, instead of `404 workspace_not_found` (the code is gone).
- Ingest: a cache records the `[timing]` settings it was made with; a server or CLI with other
  settings sees it as stale and ingests it again, instead of reading a cache that means something
  else. Caches of earlier versions are stale once.
- Session warnings: a code lists at most 20 different details per file, then one `<N> more`.
- The events socket closes a client that fell behind (code 1013, `lagged`); the UI reconnects and
  reloads the session list instead of missing ingest events.
- `./run.sh demo` and `./run.ps1 demo` stop a running RDE before they replace the demo data.
- Session picker: the start column is called "Rover time" and says that it is the rover's local time.
- Timeline: the topic names of the data lane stand beside the bars instead of on them.

### Fixed

- Shelves: a long field name on a chip is cut at its start, so the end that tells fields apart
  stays, and the remove button can be reached at every inspector width.
- Long conditions wrap in the condition bar, and a popover (for example the filter form) stays
  inside the window when its content grows.
- Keys typed in an open popover (field picker, condition form) no longer start playback, and the
  search of a field picker has the focus when it opens.
- A menu opened with the keyboard has its first item focused, so the arrow keys and Enter work at once.
- Escape in a field search clears the text first and no longer closes the condition form.
- Edits made during playback are saved within five seconds.
- A save whose answer was lost, or a session reopened while it was being saved, is no longer reported
  as a change in another tab.
- "Export workspace" no longer writes an empty file while the saved workspace is loading.
- Time series with time bins: the crosshair tooltip shows the value over the whole bin, and a count
  has no unit there or on the axis.
- Only and Exclude conditions with thousands of intervals no longer make time series, tables and
  events take seconds.
- `linear` alignment of yaw, pitch and roll turns the short way through 180 degrees.
- The export of a time series with a list field beside another base topic says which topic to leave
  out.
- Export: a view that shows a message instead of a chart no longer saves an empty picture.
- Ingest: when ingesting an out of date session again fails, the session list says that it failed and
  why, instead of still calling it out of date.
- Cache: workspaces of an old cache are also kept on a file system without hard links.
- "Match nearest" on a view without a base topic picks the first topic of the view instead of doing
  nothing.
- Ingest: a cut or damaged `.tar.xz` keeps every file before the damage, with the warning
  "An archive part is damaged", instead of failing the whole session.
- Ingest: a read error of a `.zst` file (a dropped network share) fails the ingest instead of
  being reported as a file that ends early.
- Ingest: two ingests of the same session at the same time (the CLI and the server) both succeed.
- Cache: saved workspaces of an old cache are kept when the process dies while they move; such
  `.kept-` dirs are logged at every server start, and docs/cache.md says how to recover them.
- Export: a view of another spec version answers `unsupported_version`.
- `GET /sessions` reads each cached summary once while the cache is unchanged.
- Workspace: while the saved workspace of a session loads, the views, the data tree, the inspector,
  the condition bar, the timeline and New view cannot be used and the docking area says so, so an
  edit can no longer be replaced by the load. A failed load offers Retry.
- Workspace: views keep the order they were added in, also with ids that look like numbers; an
  edit that changes nothing no longer marks the workspace changed; a duplicated view gets new ids
  for its filters; a loaded view drops style entries of fields it no longer has.
- Workspace: a removed condition no longer keeps its intervals or error until the next answer.
- Workspace import: a condition whose value does not fit its operator (`in` without a list,
  `changed` with text) or that has an empty id is dropped and named; a condition id used in more
  than one place (files of 0.1.0 copied the filter ids of duplicated views) gets a new id. The
  import question closes when the session is left.
- Workspace: a save that fails again after its message was closed shows a new message.
- Workspace: when an ingest finds the autosave of an earlier version of the session next to a new
  one, the older copy is kept as `default-<12 hex>.json` in the cache but not shown;
  [docs/cache.md](docs/cache.md) says how to get it back with Import.
- Table: enum cells show "HALT (2)" again instead of the bare number.
- Server: every 5xx answer is logged with the request, the error code and the message; the answer
  no longer carries server paths.
- Workspace: a second tab or window on the same session no longer overwrites the saved workspace
  with its stale copy (for example after a playhead move). Saved workspaces carry a revision; a
  save based on an old one is refused, and the tab asks "Load theirs" or "Keep mine". Workspaces
  saved by 0.1.0 read as revision 0. When the saved copy cannot be read by this
  version, Load theirs keeps the workspace on screen and asks again; closing the question during
  playback no longer reopens it at once.
- Workspace: "Remove from cache" also drops unsaved changes of that session kept by the page, so
  they no longer come back after the next ingest.
- Time series: a slow or on change field zoomed between two samples is drawn across the window
  from the sample before it instead of "No data in this window"; the line also runs on to the
  sample after the window, and the last value of an on change field holds to the window end. With
  a split of the same topic every split value gets its own samples. Not for time bins.
- Workspace import: a time that is not a whole number of nanoseconds (or beyond the server's 64 bit
  range) is refused with its part (view, window or playhead) and named in the import dialog,
  instead of making every later save fail.
- Workspace import: files above 2 MiB, the server's request body limit, are refused (it was
  5 MiB, so a file between the two imported and then could never be saved).
- Time series: samples without a split value are a series of their own named "no value", no longer
  mixed with the text "null"; the Tooltip shelf refuses text fields, which make the whole view fail
  (a saved view that has one still fails until the field is removed).
- Time series: the Y axis follows the line inside the window only: a spike just outside the window
  counts as far as its line reaches at the window edge, not with its full height. The first time
  bin starts at the window start.
- Alignment: a split sample matched from another topic whose value is null no longer counts as
  unmatched.
- Conditions: a whole number above 2^53 is compared exactly with a fractional value.
- Opening a view sends one query instead of two, and a view behind another tab none until it is
  shown.
- Events view: hidden lanes are no longer requested or exported; with every lane hidden the export
  is disabled and says why; typing a title no longer redraws the chart.
- Time series: long Y labels are no longer cut or drawn over the axis name; no empty margin when
  every field is on the right axis; two fields with the same split values get different colours.
- "Show the whole session" works on a view with a pinned time window: it unpins the view.
- Ingest: a session list loaded before an ingest started no longer ends its progress bar.
- Version errors of views and workspaces print the version the file has, also a very large one.

### Known limits

- Exported images of a map have no scale bar.
- Not in 0.2: the 3D scene and the voxel coverage of Blind spots (version 0.3).
- The small profile was not checked on a Raspberry Pi 5; the procedure is in
  [docs/measurements.md](docs/measurements.md).
- List fields: the field picker of a shelf adds only element `[0]`; the data tree has a box for the
  element. Fields of a list nested in a list are not queryable.
- Autonomy run shows no goals and no path follower state on the sample session, which has neither.
- An area condition fails in a session without its position topic.
- Short state bands in the Events view (for example a one minute HALT in a 10 minute window) are
  too narrow for their label.
- Times in the browser are exact to 256 ns (JSON numbers); the server keeps nanoseconds.
- The session picker shows the start in the rover's local time; the workspace shows times in the
  browser's time zone or UTC.

### Performance

On the same laptop and generated 5 hour session as 0.1.0, slowest of five runs
(`docs/measurements.md`):

| What | Measured | Target |
|---|---|---|
| Time series query, any zoom from 5 h to 10 s | 79 ms (aligned split), 59 ms without alignment | under 200 ms |
| Map 2D path coloured by the radio signal | 15 ms | under 200 ms |
| Map 2D heatmap, 2 m cells | 15 ms | under 200 ms |
| Bar, Histogram and Scatter heatmap | 31 ms | under 200 ms |
| Summary | 66 ms | under 200 ms |

## 0.1.0 (2026-12-09)

First usable release (milestone M2): debug a drive with time series, tables, events and
conditions.

### Added

- Session picker: every session of the data folder (folders and archives) with size, duration,
  format warnings and cache state; Ingest, Open and Remove from cache.
- Ingest progress in the picker row (live over a WebSocket), with warnings and the failure reason.
- Workspace with a docking layout: views side by side or in tabs; views can be moved, resized,
  duplicated, reset and closed, and a view can pin its own time window.
- Data tree of the session's topics and fields with the built-in Time field on top: search
  (Ctrl+K), type, record count and rate badges, topic notes (timing class, interval, hold), empty
  topics sorted last; drag a field onto a view or a shelf, or double click it.
- Inspector for the selected view: mark choice, shelves (X, Y, Split by, Tooltip, and Filter for
  conditions of one view), style and export.
- Align on: views that pair values of several topics have a base topic, a method (`previous`,
  `nearest`, `linear`) and a tolerance, shown in the inspector. Time series draw each series on
  its own topic's times.
- Header stamps: a view can use a topic's header stamp instead of the receive time.
- Condition bar: conditions `field op value` (`==`, `!=`, `<`, `<=`, `>`, `>=`, `in`, `changed`)
  with "holds for at least N s"; modes highlight, only these times, exclude these times; the
  intervals and their total time on each chip; several conditions combine with AND.
- Global timeline: lanes for the data availability of the open views, the autonomy state, errors
  and warnings, and the condition intervals; brush to zoom, double click to reset, playhead with
  play, pause and step; clock time or time since start, local time zone or UTC.
- Time series: several fields, a right Y axis, min/max downsampling to the view width,
  crosshair, drag to zoom, split by a field.
- Table: the records of one topic, sort, per column filters, raw record drawer, playhead row.
- Events and states: state fields as coloured bands, counters and errors as markers, one lane
  per field.
- Export of a view: PNG and SVG images (time series, events), CSV and JSON data at full
  resolution over the view's window (time series, table, events).
- Workspace: saved per session automatically, restored on open; export to a JSON file and import
  from one.
- Keyboard shortcuts: Space play or pause, Left and Right step the playhead, Ctrl+K (Cmd+K on a
  Mac) searches the data tree, Escape closes menus and dialogs; listed in the Help menu.
- `./run.sh demo` (`.\run.ps1 demo` on Windows): starts RDE with a synthetic sample session and
  trimmed real sessions, no data of your own needed.

### Known limits

- Not in 0.1: templates, guided setup, help sheet, tour, Map 2D, scatter, bar, histogram,
  summary (M3) and the 3D scene (M6).
- No sample session inside the app (M3); use `./run.sh demo`.
- The `N` and `?` shortcuts arrive with the M3 help.
- List fields: only element `[0]` can be added from the data tree and the shelves (an element
  picker comes with M3); a table can show the whole list. Fields of a list nested in a list are
  not queryable ("nested list too deep").
- No state or counter lanes for fields inside lists of messages (for example `restart_counter` of
  the CAN device list).
- One condition that cannot be evaluated fails all conditions of the workspace; the failure is
  shown on the condition chip only, the views show no marker.
- Short state bands in the Events view (for example a one minute HALT in a 10 minute window) are
  too narrow for their label.
- Times in the browser are exact to 256 ns (JSON numbers); the server keeps nanoseconds.
- Views show clock time even when the timeline shows time since start.
- The session picker shows the start time from the session name (rover local time); the
  workspace shows times in the browser's time zone or UTC.
- The server keeps every opened session open until it stops, so its memory grows with the number
  of sessions opened.

### Performance

Measured by task M2.8 (`docs/measurements.md`, "Query benchmark (M2)") on a generated 5 hour
session (59 entries, 931,069 records, 274 MB) on a laptop with a 12th Gen Intel Core i5-1240P
(12 cores, 16 threads), 16 GB RAM and an NVMe disk, `default` profile, slowest of two runs:

| What | Measured | Target |
|---|---|---|
| Reopen of an ingested session (schema and first query) | 0.073 s | under 2 s |
| Time series query, any zoom from 5 h to 10 s | 101 ms (aligned split), 59 ms without alignment | under 200 ms |
| Conditions over the whole session | 71 ms first call, 10 ms after | under 200 ms |
| Availability of the open views' entries, 5 h, 4000 bins | 50 ms | under 200 ms |
| Events of fast fields over 5 h | 24 ms | under 200 ms |
| Timeline events over 5 h | 4 ms | under 200 ms |

A rerun of the same benchmark for this release (2026-12-09, same laptop, one run) passed every
target with times up to a third higher, for example 108 ms for the aligned split, 86 ms for the
reopen and 65 ms for the availability.
