// Settings of the 3D scene (docs/ui/README.md "3D scene settings").

export const SCENE3D_SETTINGS = {
  /** Most voxels of the coarse map of the whole area; a finer level over it is not used. */
  coarseBudgetVoxels: 3_000_000,
  /** Most voxels of the full detail crop box; the box shrinks to keep to it. */
  detailBudgetVoxels: 8_000_000,
  /**
   * Smallest voxel edge drawn unless the view asks for full detail, in meters. Change this to
   * change the default size; a map without such a level is drawn at its coarsest one.
   */
  downsampledVoxelM: 0.08,
  /** Edge of the full detail crop box in meters (the view's style.cropEdgeM starts with it). */
  cropEdgeM: 12,
  /**
   * Outer part of the crop box: it is fetched again around the robot when the robot leaves the
   * inner 75 percent (1 - 0.25) of its edges.
   */
  cropRefetchMargin: 0.25,
  /**
   * Most frames of the 3D view the GPU may have unfinished; no new one is presented until one is
   * done (a PNG export draws one more). A higher value lets the picture lag further behind the
   * input on a slow GPU, 1 leaves a fast GPU idle between frames.
   */
  maxFramesInFlight: 2,
  /**
   * Most canvas pixels per CSS pixel the 3D view renders at in Firefox. Firefox reads the worker's
   * WebGPU canvas back from the GPU on every repaint of the page that finds no new frame, and that
   * costs more the larger the canvas is: a higher value gives a sharper picture on a high
   * resolution screen and a slower view. A PNG export keeps the screen's full resolution.
   */
  maxPixelRatioFirefox: 1,
  /**
   * A frame is presented this long after the one before even when maxFramesInFlight are
   * unfinished, in ms. While the map uploads, the notice that a frame is finished can come a
   * second late, and playback would stall for it.
   */
  frameWaitMs: 250,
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
  /** Link whose height is level 0 of the colors when that follows the rover. */
  levelLink: "base_footprint",
  /** Slowest and fastest change of the map colors that can be set, times the usual one. */
  minColorSpeed: 0.01,
  maxColorSpeed: 100,
  /** Farthest level 0 of the colors can be shifted, up or down, in meters. */
  maxLevelOffsetM: 10_000,
} as const;
