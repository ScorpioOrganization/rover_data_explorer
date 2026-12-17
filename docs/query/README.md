# Query results

What `POST /api/v1/sessions/{key}/query` computes for each view kind. Every result is one Arrow
record batch; its columns are in the document of the kind (table below) and in
[interfaces.md](../interfaces.md), "Query result layouts". The export gives the data
at full resolution, for a time series in a layout of its own ([api.md](../api.md), "Export").

| Kind | Result | Described in |
|---|---|---|
| `timeseries` | one line per series, at the series' own times | [decision 0013](../decisions/0013-time-series-own-times.md) |
| `table`, `events` | the rows of a topic; state bands and markers | [interfaces.md](../interfaces.md) |
| `map2d`, `scatter` | points with path segments | [points.md](points.md) |
| `map2d`, `scatter` with a bin on X or Y, `bar`, `histogram` | cells or bars | [bins.md](bins.md) |
| `summary` | one row per field and statistic | [summary.md](summary.md) |
| `scene3d` | not a query of this endpoint yet (M6), answers `unsupported` | |

Conditions always decide on the receive time of a row (also the one
on an [area of the map](conditions-area.md)). Derived fields such as the yaw of a pose are ordinary columns
([derived-fields.md](../derived-fields.md)).

## Metadata of every result

The keys are in the schema metadata of the batch; every value is a string.

| Key | Meaning |
|---|---|
| `rde.kind` | the view kind |
| `rde.downsampled` | `true` when rows were left out or merged to keep the result small |
| `rde.base_entry` | the topic whose samples give the rows, empty for a time series |
| `rde.rows_in_window` | source rows in the window |
| `rde.rows_after_conditions` | source rows left by the conditions |
| `rde.failed_conditions` | JSON array of the ids of the conditions (and filters of the view) that could not be evaluated, in request order; the result was made without them |
| `rde.unmatched_series` | JSON array of the fields (or series) that found no value within the tolerance |
| `rde.bucket_ns` | width of the buckets of a downsampled time series, else `0` |

NaN and infinity are null in the results of views; the export of a table keeps them.
