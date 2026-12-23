// Tells the voxel module of the render worker which map to draw: the one of the playhead (or the
// final one), with the crop box around the robot. The module fetches it (worker/voxelModule.ts).
import { useQuery } from "@tanstack/react-query";
import { useEffect, useMemo, useState } from "react";
import { useSessionStore } from "../../app/stores/sessionStore";
import { useTimeStore } from "../../app/stores/timeStore";
import { fetchScenePose, fetchVoxelInfo, type ApiError } from "../../data/api";
import { asApiError } from "../../data/useViewData";
import type { ViewSpec } from "../../model/generated/ViewSpec";
import type { VoxelInfo } from "../../model/generated/VoxelInfo";
import type { SchemaContext } from "../../model/schemaContext";
import { positionTopics } from "../../views/map2d/defaults";
import { SCENE3D_SETTINGS } from "../config";
import type { RenderWorker } from "../host/useRenderWorker";
import type { Vec3 } from "../protocol";
import { positionAt } from "./cropFollow";
import { VOXEL_MODULE, type ColorMode, type VoxelRequest, type VoxelStatus } from "./messages";

/** What the hook needs of the render worker. */
export type VoxelScene = Pick<RenderWorker, "status" | "post" | "onModule" | "clearError">;

/** Added to the end of the session: the window of the poses is half open and times are doubles. */
const AFTER_END_NS = 1024;

interface VoxelStyle {
  colorMode: ColorMode;
  isFinal: boolean;
  cropEdgeM: number;
}

/** The voxel settings of a view (docs/ui/README.md); the default for a value that is none. */
function readVoxelStyle(style: ViewSpec["style"]): VoxelStyle {
  const s = (style ?? {}) as Record<string, unknown>;
  const edge = s.cropEdgeM;
  return {
    colorMode: s.colorMode === "time" ? "time" : "height",
    isFinal: s.mapTime === "final",
    cropEdgeM:
      typeof edge === "number" && Number.isFinite(edge) && edge >= 0
        ? edge
        : SCENE3D_SETTINGS.cropEdgeM,
  };
}

const middle = ({ min, max }: VoxelInfo["extent"]) =>
  min.map((low, axis) => (low + (max[axis] ?? low)) / 2) as Vec3;

/** The track of the robot over the whole session; null without a pose topic or while it loads. */
function useTrack(ctx: SchemaContext) {
  const sessionKey = useSessionStore((s) => s.key);
  // a goal is a position too, but not one of the robot
  const entry = positionTopics(ctx).find((e) => !e.includes("goal"));
  const query = useQuery({
    queryKey: ["scene-pose", sessionKey, entry, null],
    queryFn: ({ signal }) =>
      fetchScenePose(
        sessionKey as string,
        {
          entry: entry as string,
          window: { t0_ns: ctx.startNs, t1_ns: ctx.endNs + AFTER_END_NS },
          maxPoints: SCENE3D_SETTINGS.maxPathPoints,
        },
        signal,
      ),
    enabled: sessionKey !== null && entry !== undefined,
  });
  return { track: query.data ?? null, isWaiting: entry !== undefined && query.isPending };
}

export function useVoxelState(
  spec: ViewSpec,
  ctx: SchemaContext,
  scene: VoxelScene,
): {
  /** What the module last said; null before that. */
  status: VoxelStatus | null;
  /** Why there is no voxel map at all. */
  error: ApiError | null;
} {
  const sessionKey = useSessionStore((s) => s.key);
  const entry = spec.align?.base ?? null;
  const { data: info, error } = useQuery({
    queryKey: ["voxel-info", sessionKey, entry],
    queryFn: ({ signal }) => fetchVoxelInfo(sessionKey as string, entry as string, signal),
    enabled: sessionKey !== null && entry !== null,
  });
  const { track, isWaiting } = useTrack(ctx);
  const { colorMode, isFinal, cropEdgeM } = useMemo(() => readVoxelStyle(spec.style), [spec.style]);
  const [status, setStatus] = useState<VoxelStatus | null>(null);

  const { post, onModule } = scene;
  // without the poses the box would jump once they are here
  const isOn = scene.status === "ready" && !isWaiting;

  useEffect(() => onModule(VOXEL_MODULE, (s) => setStatus(s as VoxelStatus)), [onModule]);

  useEffect(() => {
    if (!isOn || sessionKey === null || entry === null || !info) return;
    const send = (payload: VoxelRequest) => post({ type: "module", name: VOXEL_MODULE, payload });
    send({ type: "source", sessionKey, entry, info });
    return () => {
      send({ type: "hide" });
      setStatus(null);
    };
  }, [post, isOn, sessionKey, entry, info]);

  useEffect(() => {
    if (!isOn || sessionKey === null || entry === null || !info) return;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let sentAt = 0;
    const send = () => {
      timer = undefined;
      sentAt = performance.now();
      const { playheadNs, playing } = useTimeStore.getState();
      const tNs = isFinal ? null : playheadNs;
      const payload: VoxelRequest = {
        type: "show",
        tNs,
        playing: playing && tNs !== null,
        colorMode,
        center: (track && positionAt(track, playheadNs)) ?? middle(info.extent),
        cropEdgeM,
      };
      post({ type: "module", name: VOXEL_MODULE, payload });
    };
    send();
    const stop = useTimeStore.subscribe((now, before) => {
      if (now.playheadNs === before.playheadNs && now.playing === before.playing) return;
      if (now.playing) {
        // a step that waits already takes the playhead of its time
        if (timer !== undefined && before.playing) return;
        clearTimeout(timer);
        const wait = SCENE3D_SETTINGS.playbackStepMs - (performance.now() - sentAt);
        timer = setTimeout(send, Math.max(0, wait));
      } else {
        clearTimeout(timer);
        timer = setTimeout(send, SCENE3D_SETTINGS.scrubDebounceMs);
      }
    });
    return () => {
      stop();
      clearTimeout(timer);
    };
  }, [post, isOn, sessionKey, entry, info, track, colorMode, isFinal, cropEdgeM]);

  const failure = useMemo(() => asApiError(error), [error]);
  return { status, error: failure };
}
