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
import { SCENE3D_SETTINGS } from "../config";
import { followPlayhead } from "../host/followPlayhead";
import type { RenderWorker } from "../host/useRenderWorker";
import type { Vec3 } from "../protocol";
import { AFTER_END_NS } from "../robot/pose";
import { poseEntry } from "../robot/topics";
import { positionAt } from "./cropFollow";
import type { VoxelDetail } from "./lod";
import {
  VOXEL_MODULE,
  type ColorMode,
  type VoxelCompare,
  type VoxelPicked,
  type VoxelRequest,
  type VoxelStatus,
} from "./messages";

/** What the hook needs of the render worker. */
export type VoxelScene = Pick<RenderWorker, "status" | "post" | "onModule" | "clearError">;

interface VoxelStyle {
  colorMode: ColorMode;
  isFinal: boolean;
  cropEdgeM: number;
  detail: VoxelDetail;
  compareFinal: boolean;
}

/** The voxel settings of a view (docs/ui/README.md); the default for a value that is none. */
export function readVoxelStyle(style: ViewSpec["style"]): VoxelStyle {
  const s = (style ?? {}) as Record<string, unknown>;
  const edge = s.cropEdgeM;
  return {
    colorMode: s.colorMode === "time" || s.colorMode === "distance" ? s.colorMode : "height",
    isFinal: s.mapTime === "final",
    cropEdgeM:
      typeof edge === "number" && Number.isFinite(edge) && edge >= 0
        ? edge
        : SCENE3D_SETTINGS.cropEdgeM,
    detail: s.voxelDetail === "near" || s.voxelDetail === "full" ? s.voxelDetail : "downsampled",
    compareFinal: s.compareFinal === true,
  };
}

const middle = ({ min, max }: VoxelInfo["extent"]) =>
  min.map((low, axis) => (low + (max[axis] ?? low)) / 2) as Vec3;

/** The track of the robot over the whole session; null without a pose topic or while it loads. */
export function useTrack(ctx: SchemaContext) {
  const sessionKey = useSessionStore((s) => s.key);
  const entry = poseEntry(ctx);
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
  /** The view shows the final map, not the one of the playhead. */
  isFinal: boolean;
  /** Why compare mode is off although the view asks for it; null when it is not. */
  compareProblem: string | null;
} {
  const sessionKey = useSessionStore((s) => s.key);
  const entry = spec.align?.base ?? null;
  const { data: info, error } = useQuery({
    queryKey: ["voxel-info", sessionKey, entry],
    queryFn: ({ signal }) => fetchVoxelInfo(sessionKey as string, entry as string, signal),
    // it is asked for again after an ingest: a new object then, also when it says the same, so that
    // the source is sent again and the map of the new cache is fetched
    structuralSharing: false,
    enabled: sessionKey !== null && entry !== null,
  });
  const { track, isWaiting } = useTrack(ctx);
  const { colorMode, isFinal, cropEdgeM, detail, compareFinal } = useMemo(
    () => readVoxelStyle(spec.style),
    [spec.style],
  );
  const [status, setStatus] = useState<VoxelStatus | null>(null);
  const [problem, setProblem] = useState<string | null>(null);

  const { post, onModule } = scene;
  // without the poses the box would jump once they are here
  const isOn = scene.status === "ready" && !isWaiting;

  useEffect(
    () =>
      onModule(VOXEL_MODULE, (payload) => {
        const sent = payload as VoxelStatus | VoxelPicked | VoxelCompare;
        // the answers to a pick are not about the map (picking/usePick.ts)
        if ("state" in sent) setStatus(sent);
        else if (sent.type === "compare") setProblem(sent.problem);
      }),
    [onModule],
  );

  useEffect(() => {
    if (!isOn || sessionKey === null || entry === null || !info) return;
    const send = (payload: VoxelRequest) => post({ type: "module", name: VOXEL_MODULE, payload });
    send({ type: "source", sessionKey, entry, info });
    return () => {
      send({ type: "hide" });
      setStatus(null);
      setProblem(null);
    };
  }, [post, isOn, sessionKey, entry, info]);

  useEffect(() => {
    if (!isOn || sessionKey === null || entry === null || !info) return;
    return followPlayhead(() => {
      const { playheadNs, playing } = useTimeStore.getState();
      const tNs = isFinal ? null : playheadNs;
      const payload: VoxelRequest = {
        type: "show",
        tNs,
        playing: playing && tNs !== null,
        colorMode,
        center: (track && positionAt(track, playheadNs)) ?? middle(info.extent),
        cropEdgeM,
        detail,
        compareFinal,
      };
      post({ type: "module", name: VOXEL_MODULE, payload });
    });
  }, [
    post,
    isOn,
    sessionKey,
    entry,
    info,
    track,
    colorMode,
    isFinal,
    cropEdgeM,
    detail,
    compareFinal,
  ]);

  const failure = useMemo(() => asApiError(error), [error]);
  const compareProblem = compareFinal && !isFinal ? problem : null;
  return { status, error: failure, isFinal, compareProblem };
}
