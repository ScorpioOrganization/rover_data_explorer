// Tells the overlay module of the render worker which session the path and the markers come from,
// which time to show them at and whether to. The module fetches them (worker/overlayModule.ts).
import { useEffect, useMemo, useState } from "react";
import { useSessionStore } from "../../app/stores/sessionStore";
import { useTimeStore } from "../../app/stores/timeStore";
import { themeColors } from "../../app/ui/themeColors";
import type { ViewSpec } from "../../model/generated/ViewSpec";
import type { SchemaContext } from "../../model/schemaContext";
import { followPlayhead } from "../host/followPlayhead";
import type { RenderWorker } from "../host/useRenderWorker";
import type { Vec3 } from "../protocol";
import { AFTER_END_NS } from "../robot/pose";
import { poseEntry } from "../robot/topics";
import { overlayColors } from "./colors";
import {
  OVERLAY_MODULE,
  type OverlayColors,
  type OverlayRequest,
  type OverlayStatus,
} from "./messages";

/** What the hook needs of the render worker. */
export type OverlayScene = Pick<RenderWorker, "status" | "post" | "onModule">;

/** "#rrggbb" of the theme as the renderer takes colours; gray for anything else. */
function fromHex(hex: string): Vec3 {
  const channel = (i: number) => {
    const v = parseInt(hex.slice(i, i + 2), 16) / 255;
    return hex.length === 7 && v >= 0 ? v : 0.7;
  };
  return [channel(1), channel(3), channel(5)];
}

/** Returns what the module last said; null before that. */
export function useOverlayData(
  spec: ViewSpec,
  ctx: SchemaContext,
  scene: OverlayScene,
): OverlayStatus | null {
  const sessionKey = useSessionStore((s) => s.key);
  const style = (spec.style ?? {}) as Record<string, unknown>;
  const showPath = style.showPath !== false;
  const showMarkers = style.showMarkers !== false;
  const color = spec.encodings.color?.field ?? null;
  const pose = poseEntry(ctx) ?? null;
  const { startNs, endNs } = ctx;
  const [status, setStatus] = useState<OverlayStatus | null>(null);
  // as text: the source is sent again only when a colour changes, not with every new object
  const colors = useMemo(
    () => JSON.stringify(overlayColors(ctx, pose, themeColors().categorical.map(fromHex))),
    [ctx, pose],
  );

  const { post, onModule } = scene;
  const isReady = scene.status === "ready";

  useEffect(() => onModule(OVERLAY_MODULE, (s) => setStatus(s as OverlayStatus)), [onModule]);

  useEffect(() => {
    if (!isReady || sessionKey === null) return;
    const send = (payload: OverlayRequest) =>
      post({ type: "module", name: OVERLAY_MODULE, payload });
    send({
      type: "source",
      sessionKey,
      poseEntry: pose,
      color,
      window: { t0_ns: startNs, t1_ns: endNs + AFTER_END_NS },
      colors: JSON.parse(colors) as OverlayColors,
    });
    return () => {
      send({ type: "hide" });
      setStatus(null);
    };
  }, [post, isReady, sessionKey, pose, color, colors, startNs, endNs]);

  // after the source, and again when there is a new one: it comes with nothing shown
  useEffect(() => {
    if (!isReady || sessionKey === null) return;
    return followPlayhead(() => {
      const { playheadNs, playing } = useTimeStore.getState();
      const payload: OverlayRequest = {
        type: "show",
        tNs: playheadNs,
        playing: playing && playheadNs !== null,
        showPath,
        showMarkers,
      };
      post({ type: "module", name: OVERLAY_MODULE, payload });
    });
  }, [post, isReady, sessionKey, pose, color, colors, startNs, endNs, showPath, showMarkers]);

  return status;
}
