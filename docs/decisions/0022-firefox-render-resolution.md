# 0022 Firefox draws the 3D view at one canvas pixel per CSS pixel

Status: Proposed 2026-12-27

## Context

Firefox reads the worker's WebGPU canvas back from the GPU on every repaint of the page that finds
no new frame, and the cost grows with the canvas. At device pixel ratio 2 the test laptop drew
four canvas pixels per CSS pixel; during playback the map updated at most twice a second. The
rover's web app has the same view and draws at most one pixel per CSS pixel in Firefox.

## Decision

In Firefox the canvas has at most `maxPixelRatioFirefox` (1) pixels per CSS pixel and the browser
scales the picture up. Other browsers draw at the screen's resolution. A PNG export is drawn at the
screen's resolution everywhere. The renderer keeps the RGBA canvas format: with the smaller canvas
a BGRA canvas, which Firefox copies less, measured no clear gain, and Firefox 159 showed it with red
and blue swapped.

## Alternatives

- A BGRA canvas at the screen's resolution: camera lag was as low, playback stayed at about half
  the map updates, and it depends on the browser's colour handling.
- A setting in the view, as the web app has (full, half, automatic): more interface for a choice
  nobody has asked for.

## Consequences

- On a high resolution screen the 3D view is softer in Firefox than before, and lines given in
  canvas pixels (path, axes, crop box) look as thick as on a screen of ratio 1.
