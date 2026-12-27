// How the voxel map of a 3D view is coloured: the level the height colours start from and how fast
// the colours change. The render worker puts it into the configuration of the renderer.
import { useEffect, useMemo } from "react";
import type { ViewSpec } from "../../model/generated/ViewSpec";
import { SCENE3D_SETTINGS } from "../config";
import type { RenderWorker } from "../host/useRenderWorker";

export interface ColoringStyle {
  /** Level 0 of the height colours: height 0 of the map, or the height of a link of the rover. */
  levelMode: "map" | "rover";
  /** The link of the URDF for "rover". */
  levelLink: string;
  /** Added to level 0, meters. */
  levelOffsetM: number;
  /** How fast the colours change, 1 is the usual. */
  colorSpeed: number;
}

/** Bounds the renderer can hold: a number beyond them would fail its configuration. */
export const isOffset = (m: number) => Math.abs(m) <= SCENE3D_SETTINGS.maxLevelOffsetM;
export const isSpeed = (speed: number) =>
  speed >= SCENE3D_SETTINGS.minColorSpeed && speed <= SCENE3D_SETTINGS.maxColorSpeed;

/** The colouring settings of a view (docs/ui/README.md); the default for a value that is none. */
export function readColoringStyle(style: ViewSpec["style"]): ColoringStyle {
  const s = (style ?? {}) as Record<string, unknown>;
  const { levelLink, levelOffsetM: offset, colorSpeed: speed } = s;
  return {
    levelMode: s.levelMode === "rover" ? "rover" : "map",
    levelLink:
      typeof levelLink === "string" && levelLink !== "" ? levelLink : SCENE3D_SETTINGS.levelLink,
    levelOffsetM: typeof offset === "number" && isOffset(offset) ? offset : 0,
    colorSpeed: typeof speed === "number" && isSpeed(speed) ? speed : 1,
  };
}

/** Tells the render worker how the view wants its map coloured. */
export function useColoring(spec: ViewSpec, scene: Pick<RenderWorker, "status" | "post">): void {
  const { levelMode, levelOffsetM, colorSpeed } = useMemo(
    () => readColoringStyle(spec.style),
    [spec.style],
  );
  const { post } = scene;
  const isReady = scene.status === "ready";
  useEffect(() => {
    if (!isReady) return;
    post({
      type: "coloring",
      followsRover: levelMode === "rover",
      offsetM: levelOffsetM,
      speed: colorSpeed,
    });
  }, [post, isReady, levelMode, levelOffsetM, colorSpeed]);
}
