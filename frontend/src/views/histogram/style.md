# Style of a Histogram view

`ViewSpec.style` of a view of kind `histogram`. Every key is optional; a value of the wrong type
reads as missing and unknown keys are kept. Read by `readStyle` in `style.ts`.

| Key         | Type    | Default | Meaning                                                                  |
| ----------- | ------- | ------- | ------------------------------------------------------------------------ |
| `normalize` | boolean | `false` | Bars in percent of all samples in the histogram instead of their number. |

A histogram of an enum or a true or false field always shows every value the field can have, also
those without a sample.
