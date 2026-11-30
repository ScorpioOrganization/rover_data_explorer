# 0013 Time series draw each series at its own times

Status: Accepted 2026-11-30

## Context

A time series can show fields from several topics, which are recorded at different rates (pose at
1 Hz, currents at 2 Hz, radio every 3 s). The first design aligned every other field onto the times
of one base topic. The owner was asked which behaviour the time series should have.

## Decision

Each Y series is read from its own topic at that topic's own times (`t_ns`, or `stamp_ns` when the
view uses the header stamp) and min/max downsampled per series. Nothing is aligned for Y. Alignment
(the `align` settings of the view) applies only where values must pair: split by a field of another
topic, color, scatter, 2D map, table columns and export. The built-in Time field in a time series
means each series' own times. The inspector says "each series on its own times" and shows the
alignment settings only when a split comes from another topic.

## Alternatives

- Align every series onto a base topic: matches values across a tolerance, but a slow base topic
  throws away the detail of the faster series, and the choice of base changes what the user sees.
  Not chosen.

## Consequences

- A tooltip item from another topic is returned as an undrawn series `tooltip:<field>` at its own
  times; the UI shows the previous sample within that topic's hold at the crosshair.
- CSV and JSON export of a time series is still the wide frame aligned on the default base topic,
  because a table needs one time column.
- Interface details are in `interfaces.md` (rde-model, views and query result
  layouts).
