# Bins: heatmap, Bar and Histogram

A `map2d` or `scatter` view with a bin on X or Y, a `bar` and a `histogram` give one row per cell.

| Column | Type | Meaning |
|---|---|---|
| `x0`, `x1` | Float64 | the edges of the bin on X; equal for a category |
| `y0`, `y1` | Float64, nullable | the same on Y; null for `bar` and `histogram`, which have bins on X only |
| `value` | Float64, nullable | the aggregate; null only when the sum behind a sum or a mean leaves the range of a float |
| `count` | UInt64 | how many values the cell holds |
| `split` | Utf8, nullable | the split value, or the Y field of a bar with several; null without a split, or where no split value matched |
| `label` | Utf8, nullable | the name of the category on X, else of the one on Y; null when both axes have a width |

Rows are ordered by `split` (as text, null last), `x0` and `y0`. A cell without a value has no row: an
empty cell is never a 0.

## Axes

X is the X field, Y the first Y field (`map2d` and `scatter` only).

| Field | Bin of the request | Bins |
|---|---|---|
| number, enum or bool | `width: w` | `[floor(v / w) * w, + w)`, counted from 0 |
| Float | none | automatic width: a 20th of the range of the values, rounded up to 1, 2 or 5 times a power of ten (1 when all values are equal) |
| `@time` | `time_ns: n` | `n` ns wide, counted from the start of the session |
| `@time` | none | automatic width: a 20th of the window, rounded up to a time people count in (1, 2, 5, 10, 15, 30 s, the same in minutes, 1, 2, 3, 6, 12 h, days; below a second 1, 2 or 5 times a power of ten) |
| enum, bool, Int, UInt | none | one category per value: the code, or 0 and 1 |
| Text | none | one category per text: its rank in the sort order of this result |

The label of a category is the enum label (the number for a code without one), `true` or `false`, the
number, or the text. The rank of a text depends on the texts in the result, so two results are matched
by `label`, not by `x0`.

The automatic width of Time depends on the window only, so every query of a view gets the same bins.
The one of a number depends on the values; a second query that must have the same bins takes the width
from `rde.bin_x` of the first.

## Values

| Kind | Value |
|---|---|
| `map2d`, `scatter` | the aggregate of the color field, the mean by default; without a color the number of samples |
| `bar` | the aggregate of each Y field, by default the mean of a Float or Int and the count of anything else; without a Y the number of samples of the topic of X |
| `histogram` | the number of samples |

- A bool counts as 0 and 1, so its mean is the share of `true`. An enum counts as its code.
- An angle is a number like any other: the mean of headings on both sides of pi and -pi (3.1 and -3.1 rad,
  almost the same direction) is near 0, the opposite direction. This holds for the time bins of a time
  series and for a summary too. Use `first` or `last`, or color points instead of cells.
- The median of an even number of values is the middle of the two in the middle. `first` and `last`
  go by the time of the samples.
- Null, nan and infinity are no values: they are in no cell and in no count.
- A text can only be counted.

A `bar` with several Y gives one group per Y, named in `split` by its field. Over `@time` each Y keeps
the times of its own topic, whatever `align.base` says; over any other X the fields are matched to the
base topic. A split next to several Y is refused, as both need the same column.

The size and tooltip fields are ignored, also when the base topic is chosen, and so is the color of a
bar or a histogram.

## Split

The 15 values with the most samples are groups of their own; the rest share the group `__other__`.

## Limit

A result has at most `max_bins` cells (20000 by default). When it has more, the widths of both axes are
doubled until it fits; `rde.bins_raised` is then `true`. Whole numbers without a width, which are one
category per value, get bins with a width in this case and lose their labels. The states of an enum or a
bool, texts and splits are never merged, so a result with very many texts can stay above the limit.
The export has no limit. Only a width so narrow that a float cannot count the bins (2^53 of them) is
made wider there too.

## Metadata

Besides the keys of [every result](README.md):

| Key | Meaning |
|---|---|
| `rde.bin_x`, `rde.bin_y` | the width used, as decimal text (ns for `@time`); empty for categories and for an axis that is not there |
| `rde.bins_raised` | `true` when the widths were doubled |
| `rde.null_stamp_rows` | as for [points](points.md) |
| `rde.rows_in_window`, `rde.rows_after_conditions` | summed over the Y fields of a bar over `@time` |
| `rde.base_entry` | empty when the Y fields of a bar over `@time` are of several topics |

## Refused requests (`invalid_request`)

| Text | Reason |
|---|---|
| `x_required`, `x_and_y_required` | no X (bar, histogram), no X or Y (map, scatter) |
| `histogram_takes_no_y` | a histogram with a Y field |
| `split_with_several_y` | a bar with several Y and a split |
| `time_needs_a_field` | `@time` alone: no topic to take samples from |
| `not a bin of ...` | a time bin on a field, a width on `@time` or a text, or a width that is not above 0 |
| `... is not a number ...` | a whole list, or an aggregate other than `count` of a text |
