# Templates

A template is a workspace file whose field references name placeholders such as `${pose}` instead
of topics. Binding it to a session replaces each placeholder with the topics of that session that
match it, and leaves out what the session cannot show. The code is
`backend/crates/rde-model/src/template.rs` (`bind_template`), the tests are
`backend/crates/rde-model/tests/template_binding.rs`.

## Files

- Location: `templates/<id>.json` in the repository. The image build copies the folder to
  `/usr/share/rde/templates`; the server reads the folder of the config key `templates_dir`
  ([configuration.md](configuration.md)) on every request, so a new file needs no restart.
- Format: a `Workspace` ([api.md](api.md), `workspace_version` 1, every view `spec_version` 1) with:
  - `session_key`: absent or `null`;
  - `layout`: `null` (the frontend builds the layout from `template.rows`);
  - `revision`: absent or `0`. A template never carries a revision; binding ignores the field;
  - `template`: a `TemplateMeta`:

| Field | Meaning |
|---|---|
| `id` | The file stem, e.g. `radio_coverage`. The bound workspace is named after it. |
| `title_key`, `description_key` | i18n keys, `templates.<id>.title` and `templates.<id>.description`, with English text in `frontend/src/i18n/en/templates.json`. |
| `placeholders` | The placeholders, see below. |
| `rows` | View ids per layout row, top to bottom; each row is shown as one horizontal strip, wrapped into several when the window is too narrow for its views at 360 px each. |

A placeholder:

| Field | Meaning |
|---|---|
| `name` | `[a-z][a-z0-9_]*`, written `${name}` in the views. Unique in the template. |
| `label_key` | i18n key of what the UI calls it, `templates.placeholder.<name>`. |
| `many` | `true`: bind every matching topic instead of the first one. |
| `rules` | Tried in order; the first rule with a match decides. |

A rule is one of `{"entry": "robot_pose"}`, `{"entry_glob": "routerboard_*"}`,
`{"type": "geometry_msgs/PoseStamped"}`, `{"role": "position_x"}` (the roles of
[schemas.md](schemas.md)).

A view with `style.tabOf` (the id of another view of the same file) is laid out as a tab behind
that view instead of a place of its own in `rows`, where it is listed too. When that view is not
bound, or is a tab itself, the view gets its own place (`frontend/src/builder/templates/applyRows.ts`).
Binding keeps the key as it is.

View titles and overlay labels are English data, like the titles users type; only the template
title, description and placeholder labels are i18n keys.

## Placeholder syntax

A placeholder is `${name}`. It may appear only:

- as the entry part of a FieldRef string: `${pose}.pose.position.x`;
- as a whole entry string: `align.base` `"${radio}"`;
- at the start of a string in `style`, with the same two forms (`"${goal}.position.x"`,
  `"${radio}"`); other style strings (labels, ids) are kept as they are. A literal FieldRef in
  `style` is not checked either, since it cannot be told from a label;
- anywhere in a view `title`, any number of times: `"Signal ${radio}"`.

Anything else is an error: a placeholder inside a path (`robot_pose.${x}`), after other text
(`a${x}`), followed by more than a path (`${pose}_x.y`), an unterminated `${`, or `${pose}` alone
where a field is expected.

## Binding rules

1. Places: see the syntax above.
2. Matching, against the topics of the session schema: `entry` matches the topic with that name;
   `entry_glob` matches names with `*` (any text) and `?` (one character); `type` matches a topic
   whose `full_type` is equal, or, when `full_type` is unknown (recorder v1 files have no type
   names), whose `short_type` is the part after `/`; `role` matches a topic when a field of its
   main table has that role. Child table fields do not count: `nav_msgs/Path` child fields have
   position roles, and a path must not bind a placeholder by role (ruling R-M3-12, N4). Matches are
   sorted by entry name; a placeholder takes the first one, a `many` placeholder takes all.
3. Required places are the encodings `x`, `color`, `size`, `split`, `align.base` and every view
   filter; optional places are the `y` and `tooltip` items and every `style` string. An unbound
   placeholder or a missing field in a required place skips the view; the reason is the first
   failing place in the order x, color, size, split, align, filters. A view filter is required
   because the view without it would show unfiltered data under the same title (ruling R-M3-17).
   In an optional place the item is
   dropped and the reason listed in `partial_views`. A view whose `y` was not empty and ends up
   empty is skipped with the first dropped reason. In `style`, an array element that contains a
   failing string is removed (for example one overlay of a Map 2D); another failing string is set
   to `null`.
4. A FieldRef exists when it is `@time`, when it equals the `field` of a main or child table field
   of the schema, or when it is an element `x[i]` of a list field `x`. FieldRefs without a
   placeholder are checked the same way; an `align.base` without a placeholder must be a topic of
   the session (else `missing_field` with the entry name).
5. `many`: in a `y` or `tooltip` item, the item becomes one item per bound entry, in entry order.
   Anywhere else (x, color, size, split, align.base, style) the view is duplicated per bound entry
   with id `<view id>__<entry>`; in each duplicate the placeholder stands for its one entry
   everywhere, title included. The duplicates replace the original id in `rows`, in entry order.
   A view that uses two different `many` placeholders outside `y` and `tooltip` is an error. A
   `many` placeholder with no match does not duplicate: the view is bound once with it unbound.
   When some copies bind, each skipped copy is reported under its own id `<view id>__<entry>`;
   when every copy is skipped, one `skipped_views` entry is reported under the template view id,
   with the reason of the first copy (ruling R-M3-17).
   The title is not a place that duplicates: a deliberate reading of this rule ("anywhere else"
   means the encoding, align and style places), so a `many` placeholder used only in `y`,
   `tooltip` and the title gives one view whose title lists the entries (see Titles below).
6. Conditions: a workspace condition whose field is unbound or missing is dropped and listed in
   `skipped_conditions`; a failing view filter skips its view (rule 3). A `many` placeholder in
   any condition, view filters included, is an error.
7. Errors (`ModelError::Template`, answered as `400 invalid_request` by the server): an unknown
   placeholder name, a bad or repeated placeholder name, a placeholder in a place it may not
   stand, a `many` placeholder in a condition or two outside `y` and `tooltip`, a view id used
   twice, a view id starting with `<id>__` where `<id>` is a view duplicated by a `many`
   placeholder (a copy could take it), an id of `rows` that names no view or is listed twice, a
   `session_key` that is not `null`, a workspace without `template`. These errors do not depend
   on the session.
8. Result (`BindResult`): `workspace_version` is 1 (`Workspace::VERSION`), `workspace.name` is
   the template id, `session_key` the schema's,
   `template` absent, `layout` `null`, `window` and `playhead_ns` `null`, `revision` `0`. The
   revision of a fresh workspace means nothing until it is saved: the save path of the frontend
   and server sets the revision of the workspace it replaces. Skipped ids are removed from
   `rows` and empty rows are removed. A view that no row lists gets a row of its own after the
   listed rows (in view order), so the layout built from `rows` shows every bound view.

Titles: `${name}` becomes the bound entry; in a view that is not duplicated, a `many`
placeholder becomes its entries joined by `, `; an unbound placeholder becomes its name.

The rest of `BindResult`: `rows` (the bound view ids per row), `bound` (every placeholder in
template order with its entries, empty when nothing matched), `skipped_views` (`view_id`, the
bound `title`, `reason`), `partial_views` (`view_id`, `title`, `dropped`: distinct reasons in the
order found) and `skipped_conditions` (`condition_id`, `reason`). A reason is
`{"type": "unbound", "placeholder": .., "label_key": ..}` or
`{"type": "missing_field", "field": ..}`.

## Binding API

`POST /api/v1/sessions/{key}/templates/{id}/bind` binds the template file
`<templates_dir>/<id>.json` to an ingested session and answers `200` with the `BindResult`
described above. The request needs no body. Nothing is saved: the client opens the workspace of
the result and its normal save keeps it.

| Answer | When |
|---|---|
| `404 template_not_found` | `<id>` is not `[a-z][a-z0-9_]{0,63}`, there is no such file, or it does not parse (the server log says why) |
| `404 session_not_found`, `409 not_ingested`, `409 stale` | as for `GET .../schema`; checked before the template |
| `400 invalid_request` | the file breaks a rule of this page (the message names it) |

The file is read on every request, so an edited template counts at once.

## Example

```json
{
  "workspace_version": 1,
  "name": "radio_coverage",
  "session_key": null,
  "layout": null,
  "template": {
    "id": "radio_coverage",
    "title_key": "templates.radio_coverage.title",
    "description_key": "templates.radio_coverage.description",
    "placeholders": [
      {"name": "pose", "label_key": "templates.placeholder.pose", "many": false,
       "rules": [{"entry": "robot_pose"}, {"type": "geometry_msgs/PoseStamped"}, {"role": "position_x"}]},
      {"name": "radio", "label_key": "templates.placeholder.radio", "many": true,
       "rules": [{"type": "scorpio_interfaces/RouterboardLink"}, {"entry_glob": "routerboard_*"}]}
    ],
    "rows": [["v_heat"], ["v_signal_ts"]]
  },
  "views": [
    {"spec_version": 1, "id": "v_heat", "kind": "map2d", "title": "Signal ${radio}",
     "encodings": {
       "x": {"field": "${pose}.pose.position.x", "bin": {"width": 2.0}},
       "y": [{"field": "${pose}.pose.position.y", "bin": {"width": 2.0}}],
       "color": {"field": "${radio}.signal_dbm", "aggregate": "min"}},
     "align": {"base": "${radio}", "method": "nearest", "tolerance_s": null},
     "time": {"scope": "global"}, "style": {}},
    {"spec_version": 1, "id": "v_signal_ts", "kind": "timeseries", "title": "Signal",
     "encodings": {"y": [{"field": "${radio}.signal_dbm"}]},
     "time": {"scope": "global"}, "style": {}}
  ],
  "conditions": []
}
```

On a session with `robot_pose` and the links `routerboard_base_link_2_4ghz` and
`routerboard_base_link_5ghz`, `radio` binds both links: `v_heat` becomes
`v_heat__routerboard_base_link_2_4ghz` and `v_heat__routerboard_base_link_5ghz` (titles
"Signal routerboard_base_link_2_4ghz" and "Signal routerboard_base_link_5ghz", side by side in
the first row), and `v_signal_ts` gets two Y items. On a session without a pose topic the two
heatmaps are skipped (`unbound` `pose`) and `rows` is `[["v_signal_ts"]]`.

## Adding a template

1. Write `templates/<id>.json` as above: `<id>` is `[a-z][a-z0-9_]*` and equal to `template.id`.
   View ids must not look like integers (`"1"`): the frontend keeps views in a record keyed by id.
2. Add the English text to `frontend/src/i18n/en/templates.json`: `templates.<id>.title`,
   `templates.<id>.description` and `templates.placeholder.<name>` for each new placeholder.
   Reuse the shared placeholders (`pose`, `radio`, ...) of the existing files where they fit.
3. Bind it against the fixture sessions in the server tests
   (`backend/crates/rde-server/tests/template_files.rs`) and check which views are skipped or
   partial on a session that lacks topics.
4. Run `./dev check`.
