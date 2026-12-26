// Settings of the 3D scene (docs/ui/README.md "3D scene settings").

export const SCENE3D_SETTINGS = {
  /** Most voxels of the coarse map of the whole area; a finer level over it is not used. */
  coarseBudgetVoxels: 3_000_000,
  /** Most voxels of the full detail crop box; the box shrinks to keep to it. */
  detailBudgetVoxels: 8_000_000,
  /** Edge of the full detail crop box in meters (the view's style.cropEdgeM starts with it). */
  cropEdgeM: 12,
  /**
   * Outer part of the crop box: it is fetched again around the robot when the robot leaves the
   * inner 75 percent (1 - 0.25) of its edges.
   */
  cropRefetchMargin: 0.25,
  /** How long the playhead rests before the map of its time is fetched, in ms. */
  scrubDebounceMs: 150,
  /** While playing, the map follows the playhead at most this often, in ms. */
  playbackStepMs: 250,
  /** While playing, a map this much recorded time behind the playhead counts as current, in s. */
  playbackLagS: 1,
  /** While playing, a robot that lags and was not drawn again for this long is taken away, in ms. */
  playbackHoldMs: 3000,
  /** How long the map of another time is shown before a note says so, in ms. */
  staleNoteDelayMs: 500,
  /** Longest stretch of recorded time that is caught up with deltas, in s; beyond it the map is
   * fetched whole. */
  maxDeltaSpanS: 120,
  /** How much the final map of compare mode covers what is behind it, from 0 to 1. */
  compareOpacity: 0.35,
  /** Colours (and layers) of the voxels by the time first seen; at most 61. Each is a request the
   * server works on for seconds when the map is large. */
  timeBuckets: 8,
  /** How many of them are fetched at the same time. The server reads voxels for query.pool_size
   * requests at once, all sessions and tabs together: 4, or 2 with little memory. */
  timeBucketRequests: 2,
  /** How often a request for voxels is sent again after the connection was lost or the server failed. */
  requestRetries: 2,
  /** How long to wait before that, in ms. */
  requestRetryMs: 500,
  /** Most points of the driven path line; a longer path is thinned. */
  maxPathPoints: 20_000,
} as const;
