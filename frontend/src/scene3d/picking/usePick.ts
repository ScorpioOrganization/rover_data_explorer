// The picked voxel of a 3D view: a click asks the voxel module of the render worker what is there.
import { useCallback, useEffect, useRef, useState } from "react";
import { useTimeStore } from "../../app/stores/timeStore";
import type { Click, OnClick } from "../host/SceneHost";
import type { RenderWorker } from "../host/useRenderWorker";
import {
  VOXEL_MODULE,
  type PickedVoxel,
  type VoxelPicked,
  type VoxelRequest,
  type VoxelStatus,
} from "../voxels/messages";

export type PickScene = Pick<RenderWorker, "status" | "post" | "onModule">;

/** A picked voxel and the click it is shown at. */
export type Picked = PickedVoxel & { click: Click };

/** Whether the voxel still belongs to what is drawn; a playing map moves on under the tooltip. */
function isOfPicture(mapNs: number | null, status: VoxelStatus): boolean {
  if (status.state === "failed") return status.mapNs === mapNs;
  if (status.state !== "shown") return false;
  return status.tNs === mapNs || useTimeStore.getState().playing;
}

export function usePick(scene: PickScene, onClick: OnClick) {
  const [picked, setPicked] = useState<Picked | null>(null);
  /** The click whose answer is waited for. */
  const asked = useRef<{ id: number; click: Click } | null>(null);
  const lastId = useRef(0);
  const isOpen = useRef(false);
  const { post, onModule } = scene;
  const isReady = scene.status === "ready";

  useEffect(() => {
    isOpen.current = picked !== null;
  }, [picked]);

  const close = useCallback(() => {
    asked.current = null;
    isOpen.current = false;
    setPicked(null);
  }, []);

  useEffect(
    () =>
      onClick((click) => {
        if (!click) {
          const was = isOpen.current;
          close();
          return was;
        }
        if (!isReady) return false;
        const id = ++lastId.current;
        asked.current = { id, click };
        const payload: VoxelRequest = { type: "pick", id, ndc: click.ndc };
        post({ type: "module", name: VOXEL_MODULE, payload });
        return true;
      }),
    [onClick, post, isReady, close],
  );

  useEffect(
    () =>
      onModule(VOXEL_MODULE, (payload) => {
        const sent = payload as VoxelStatus | VoxelPicked;
        if ("state" in sent) {
          setPicked((now) => (now && isOfPicture(now.mapNs, sent) ? now : null));
        } else if (sent.id === asked.current?.id) {
          const { click } = asked.current;
          setPicked(sent.hit && { ...sent.hit, click });
        }
      }),
    [onModule],
  );

  // a new worker has no map yet
  if (!isReady && picked) setPicked(null);

  return { picked, close };
}
