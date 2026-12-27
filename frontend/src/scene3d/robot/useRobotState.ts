// Tells the robot module of the render worker which topics the robot comes from and which time to
// draw it at. The module fetches the pose and the joints (worker/robotModule.ts).
import { useEffect, useState } from "react";
import { useSessionStore } from "../../app/stores/sessionStore";
import { useTimeStore } from "../../app/stores/timeStore";
import type { ViewSpec } from "../../model/generated/ViewSpec";
import type { SchemaContext } from "../../model/schemaContext";
import { readColoringStyle } from "../voxels/coloring";
import { readVoxelStyle } from "../voxels/useVoxelState";
import { followPlayhead } from "../host/followPlayhead";
import type { RenderWorker } from "../host/useRenderWorker";
import { ROBOT_MODULE, type RobotRequest, type RobotStatus } from "./messages";
import { AFTER_END_NS } from "./pose";
import { jointEntry, poseEntry } from "./topics";

/** What the hook needs of the render worker. */
export type RobotScene = Pick<RenderWorker, "status" | "post" | "onModule">;

/** Returns what the module last said; null before that and without a robot. */
export function useRobotState(
  spec: ViewSpec,
  ctx: SchemaContext,
  scene: RobotScene,
): RobotStatus | null {
  const sessionKey = useSessionStore((s) => s.key);
  const isShown = (spec.style as Record<string, unknown> | null)?.showRobot !== false;
  const { levelMode, levelLink: link } = readColoringStyle(spec.style);
  const { colorMode } = readVoxelStyle(spec.style);
  // the module also runs for the level of the map colors, with the model hidden
  const levelLink = levelMode === "rover" && colorMode === "height" ? link : null;
  const isNeeded = isShown || levelLink !== null;
  const pose = poseEntry(ctx) ?? null;
  const joints = jointEntry(ctx) ?? null;
  const holdS = pose === null ? null : ctx.holdS(pose);
  const holdNs = holdS === null ? null : holdS * 1e9;
  const { startNs, endNs } = ctx;
  const [status, setStatus] = useState<RobotStatus | null>(null);

  const { post, onModule } = scene;
  const isReady = scene.status === "ready";

  useEffect(() => onModule(ROBOT_MODULE, (s) => setStatus(s as RobotStatus)), [onModule]);

  useEffect(() => {
    if (!isReady || !isNeeded || sessionKey === null || pose === null) return;
    const send = (payload: RobotRequest) => post({ type: "module", name: ROBOT_MODULE, payload });
    send({
      type: "source",
      sessionKey,
      poseEntry: pose,
      jointEntry: joints,
      window: { t0_ns: startNs, t1_ns: endNs + AFTER_END_NS },
      holdNs,
    });
    return () => {
      send({ type: "hide" });
      setStatus(null);
    };
  }, [post, isReady, isNeeded, sessionKey, pose, joints, holdNs, startNs, endNs]);

  // Apart from the source: a change of these settings must not load the model again. It runs after
  // the effect above, and again whenever that one sends another source.
  useEffect(() => {
    if (!isReady || !isNeeded || sessionKey === null || pose === null) return;
    return followPlayhead(() => {
      const { playheadNs, playing } = useTimeStore.getState();
      const payload: RobotRequest = {
        type: "show",
        tNs: playheadNs,
        playing: playing && playheadNs !== null,
        visible: isShown,
        levelLink,
      };
      post({ type: "module", name: ROBOT_MODULE, payload });
    });
  }, [
    post,
    isReady,
    isNeeded,
    isShown,
    levelLink,
    sessionKey,
    pose,
    joints,
    holdNs,
    startNs,
    endNs,
  ]);

  // with the model off, only a failure is worth a note: the level of the colors comes from it
  return isShown || (levelLink !== null && status?.state === "failed") ? status : null;
}
