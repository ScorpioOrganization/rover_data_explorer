# Style of a Scatter view

`ViewSpec.style` of a view of kind `scatter`. Every key is optional; a value of the wrong type reads
as missing and unknown keys are kept. Read by `readStyle` in `style.ts`.

| Key           | Type                 | Default             | Meaning                                                                                                                                 |
| ------------- | -------------------- | ------------------- | --------------------------------------------------------------------------------------------------------------------------------------- |
| `point_size`  | number from 1 to 40  | `6`                 | Diameter of a point in CSS pixels. With a field on Size the points are 4 to 16 px instead.                                              |
| `color_range` | `[min, max]` or null | null, from the data | Fixed colour scale. Values outside take the colour of the nearer end. With Time as colour the ends are seconds since the session start. |
| `hidden`      | list of texts        | `[]`                | Split values switched off by a click in the legend, by the name the legend shows. A value that is not in the result keeps its state.    |

With a bin on X or Y the view draws cells. Cells would cover each other with a Split and have no size
of their own, so the query of such a view leaves Split and Size out and the view says so.

A Split shows the 15 values with the most points; the others share one series, Other. The tooltip of a
point names its own value.
