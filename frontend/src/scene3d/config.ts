// Settings of the 3D scene (docs/ui/README.md "3D scene settings").

export const SCENE3D_SETTINGS = {
  /** Most voxels of the coarse map of the whole area; a finer level over it is not used. */
  coarseBudgetVoxels: 3_000_000,
  /** Most voxels of the full detail crop box; the box shrinks to keep to it. */
  detailBudgetVoxels: 8_000_000,
  /** Edge of the full detail crop box in meters (the view's style.cropEdgeM starts with it). */
  cropEdgeM: 12,
  /** Part of the crop edge the robot moves from the box centre before the box is fetched again. */
  cropRefetchMargin: 0.25,
  /** Most points of the driven path line; a longer path is thinned. */
  maxPathPoints: 20_000,
} as const;
