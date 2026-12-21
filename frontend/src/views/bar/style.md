# Style of a Bar view

`ViewSpec.style` of a view of kind `bar`. Every key is optional; a value of the wrong type reads as
missing and unknown keys are kept. Read by `readStyle` in `style.ts`.

| Key     | Type    | Default | Meaning                                                                                                                                       |
| ------- | ------- | ------- | --------------------------------------------------------------------------------------------------------------------------------------------- |
| `stack` | boolean | `false` | The bars of several series (a Split, or several fields on Y) on top of each other instead of side by side. Values below zero stack downwards. |

Stacked bars of a mean or a maximum add up to a number that means nothing: stack counts and sums.

A click in the legend does not hide a series: the other bars would keep their places.
