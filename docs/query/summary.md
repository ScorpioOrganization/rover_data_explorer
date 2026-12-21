# Summary: statistics per field

A `summary` view gives a group of rows per field on Y, in the order of the shelf.

| Column | Type | Meaning |
|---|---|---|
| `field` | Utf8 | the field |
| `stat` | Utf8 | `mean`, `min`, `max`, `count`, `median`, `sum`, `first`, `last` or `time_in_state` |
| `value` | Float64, nullable | the number, for `time_in_state` in seconds; null without a value in the kept time (a `count` is then 0) |
| `label` | Utf8 | the state of a `time_in_state` row: the enum label (the number for a code without one), `true` or `false`; empty on other rows |

## Which statistics

A field with an aggregate gives the one row of that aggregate. Without an aggregate it depends on the
type:

| Type | Rows |
|---|---|
| Float, Int, UInt | `min`, `max`, `mean`, `count` |
| Enum, Bool | `count`, then one `time_in_state` row per state with time above 0, in the order of the codes (`false` first) |
| Text, lists | `count` |

Bools count as 0 and 1 and enums as their code, also for an explicit aggregate. Texts and whole lists can
only be counted. Null, nan and infinity are no values and are not counted. `first` and `last` go by
receive time, then by the order in the file. A `mean` of an angle that jumps from pi to -pi is misleading
([bins.md](bins.md), "Values"). A `mean` or `sum` beyond the range of a float is null.

A field can be on Y more than once, with different aggregates: each gives its own rows.

## Time in state

A sample holds its state until the next sample of the topic, at most for the hold of a periodic topic
(2.5 median intervals) and never past the end of the session
([decision 0014](../decisions/0014-robust-topic-timing.md)). A state from before the window counts from
the start of the window. A sample without a value ends the state before it. The rule is the one of the
bands of the Events view, so both show the same times.

The seconds are those inside the window and the conditions. A view that shows them as a share of the
window divides by the whole window, so with conditions, or with a silent topic, the shares add up to less
than 100 %.

The fields of a child table (`...data[].online`) have several values at one time, so they are counted but
have no time in state.

## Window, conditions and time

Rows count by their receive time; `use_stamp` is ignored, as in a table. Conditions keep the rows and the
part of each state inside their intervals.

## Metadata

Besides the keys of [every result](README.md):

| Key | Meaning |
|---|---|
| `rde.missing_fields` | the fields the session does not have, comma separated. A name that is no field reference is listed too. They give no rows and no error, so a saved workspace opens on other sessions too |
| `rde.rows_in_window`, `rde.rows_after_conditions` | rows with or without a value, summed over the Y fields; elements for a child table |

## Refused requests (`invalid_request`)

| Text | Reason |
|---|---|
| `summary_takes_no_split` | a split |
| `time_has_no_statistics` | `@time` on Y |
| `... is not a number ...` | an aggregate other than `count` of a text or a whole list |
