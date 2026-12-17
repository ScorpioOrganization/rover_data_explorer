# Style of a Summary view

`ViewSpec.style` of a view of kind `summary`. Every key is optional; a value of the wrong type reads
as missing and unknown keys are kept. Read by `readStyle` in `style.ts`.

| Key       | Type            | Default        | Meaning        |
| --------- | --------------- | -------------- | -------------- |
| `columns` | integer 1 to 12 | as many as fit | Tiles per row. |

The statistics of a tile are not style: they are the `aggregate` of its item on Y (none: the default
statistics of the field, for a state field the time in each state).
