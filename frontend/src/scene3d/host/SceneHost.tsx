// The body of a 3D view: the check for WebGPU, then the canvas of the render worker with the
// camera controls, or the reason why there is no picture.
import { useEffect, useMemo, useRef, useState, type KeyboardEvent, type PointerEvent } from "react";
import { useTranslation } from "react-i18next";
import { Button } from "../../app/ui/Button";
import { Icon } from "../../app/ui/icons";
import { i18nKey } from "../../i18n/keys";
import { NothingDrawnError, useRegisterViewHandle } from "../../views/viewHandles";
import { DEFAULT_CAMERA, orbit, zoom, type OrbitState } from "../camera";
import { exportPng } from "../export";
import type { ErrorCode } from "../protocol";
import { detectWebGpu, type WebGpuStatus } from "../webgpu";
import { NoWebGpu } from "./NoWebGpu";
import { useRenderWorker } from "./useRenderWorker";
import "../../views/common/emptyState.css";
import "./scene.css";

interface Props {
  viewId: string;
  width: number;
  height: number;
}

/** Distance factor of a wheel step of 100 pixels. */
const WHEEL_FACTOR = 1.15;
/** An arrow key turns the camera like a drag of this many pixels. */
const KEY_DRAG_PX = 20;
/** The arrow keys as drags (x, y). */
const ARROWS: Record<string, [number, number]> = {
  ArrowLeft: [-KEY_DRAG_PX, 0],
  ArrowRight: [KEY_DRAG_PX, 0],
  ArrowUp: [0, -KEY_DRAG_PX],
  ArrowDown: [0, KEY_DRAG_PX],
};
/** Distance factor of the zoom keys; "=" is "+" without Shift. */
const ZOOM_KEYS: Record<string, number> = {
  "+": 1 / WHEEL_FACTOR,
  "=": 1 / WHEEL_FACTOR,
  "-": WHEEL_FACTOR,
};

const ERRORS: Record<ErrorCode, string> = {
  init_failed: i18nKey.t("scene3d.error.code.init_failed"),
  device_lost: i18nKey.t("scene3d.error.code.device_lost"),
  renderer_failed: i18nKey.t("scene3d.error.code.renderer_failed"),
  worker_failed: i18nKey.t("scene3d.error.code.worker_failed"),
  layer_too_large: i18nKey.t("scene3d.error.code.layer_too_large"),
  unknown_module: i18nKey.t("scene3d.error.code.unknown_module"),
  request_failed: i18nKey.t("scene3d.error.code.request_failed"),
  export_failed: i18nKey.t("scene3d.error.code.export_failed"),
};

export function SceneHost(p: Props) {
  const { t } = useTranslation();
  const [gpu, setGpu] = useState<WebGpuStatus | null>(null);
  useEffect(() => {
    let live = true;
    void detectWebGpu().then((status) => live && setGpu(status));
    return () => {
      live = false;
    };
  }, []);
  if (!gpu) {
    return (
      <div className="rde-empty-state" role="status">
        {t("scene3d.loading")}
      </div>
    );
  }
  if (!gpu.ok) return <NoWebGpu viewId={p.viewId} reason={gpu.reason} />;
  return <RenderPanel {...p} />;
}

/** The canvas of the worker; drag or arrow keys turn the camera, the wheel or + and - zoom. */
export function RenderPanel({ viewId, width, height }: Props) {
  const { t } = useTranslation();
  const surface = useRef<HTMLDivElement>(null);
  const { status, error, post, ready, reload } = useRenderWorker(surface, width, height);
  const camera = useRef<OrbitState>(DEFAULT_CAMERA);
  const drag = useRef<{ x: number; y: number } | null>(null);

  const handle = useMemo(
    () => ({
      toPng: () => {
        const worker = ready();
        return worker ? exportPng(worker) : Promise.reject(new NothingDrawnError());
      },
      toSvg: () => Promise.reject(new Error("a 3D view has no SVG")),
    }),
    [ready],
  );
  useRegisterViewHandle(viewId, handle);

  const move = (next: OrbitState) => {
    camera.current = next;
    post({ type: "camera", ...next });
  };

  // a new worker starts at the default camera
  useEffect(() => {
    if (status === "loading") camera.current = DEFAULT_CAMERA;
  }, [status]);

  // not onWheel: React's wheel listener is passive, so the page would scroll as well
  useEffect(() => {
    const el = surface.current;
    if (!el) return;
    const onWheel = (e: WheelEvent) => {
      e.preventDefault();
      camera.current = zoom(camera.current, WHEEL_FACTOR ** (e.deltaY / 100));
      post({ type: "camera", ...camera.current });
    };
    el.addEventListener("wheel", onWheel, { passive: false });
    return () => el.removeEventListener("wheel", onWheel);
  }, [post]);

  const onKeyDown = (e: KeyboardEvent<HTMLDivElement>) => {
    // with these the keys are shortcuts of the browser (page zoom, history)
    if (e.ctrlKey || e.metaKey || e.altKey) return;
    const arrow = ARROWS[e.key];
    const factor = ZOOM_KEYS[e.key];
    if (arrow) move(orbit(camera.current, ...arrow));
    else if (factor !== undefined) move(zoom(camera.current, factor));
    else return;
    // the page does not scroll and the timeline does not step
    e.preventDefault();
    e.stopPropagation();
  };

  const endDrag = () => {
    drag.current = null;
  };
  const onPointerDown = (e: PointerEvent<HTMLDivElement>) => {
    if (e.button !== 0) return;
    drag.current = { x: e.clientX, y: e.clientY };
    e.currentTarget.setPointerCapture?.(e.pointerId);
  };
  const onPointerMove = (e: PointerEvent<HTMLDivElement>) => {
    const from = drag.current;
    if (!from) return;
    drag.current = { x: e.clientX, y: e.clientY };
    move(orbit(camera.current, e.clientX - from.x, e.clientY - from.y));
  };

  return (
    <div className="rde-scene3d" data-status={status}>
      <div
        ref={surface}
        className="rde-scene3d-surface"
        data-testid="scene3d-surface"
        aria-label={t("scene3d.canvas")}
        role="application"
        tabIndex={0}
        onKeyDown={onKeyDown}
        hidden={status === "failed"}
        onPointerDown={onPointerDown}
        onPointerMove={onPointerMove}
        onPointerUp={endDrag}
        onPointerCancel={endDrag}
      />
      {status === "loading" && (
        <div className="rde-scene3d-over rde-empty-state" role="status">
          {t("scene3d.loading")}
        </div>
      )}
      {status === "ready" && error !== null && (
        <div className="rde-scene3d-note rde-empty-banner" role="status">
          <Icon name="warning" />
          <span>{t("scene3d.error.partial", { message: t(ERRORS[error]) })}</span>
        </div>
      )}
      {status === "failed" && (
        <div className="rde-empty-state" role="alert" data-reason="error">
          <Icon name="error" />
          <strong>{t("scene3d.error.title")}</strong>
          <span className="rde-empty-text">{error && t(ERRORS[error])}</span>
          <Button onClick={reload}>{t("scene3d.error.reload")}</Button>
        </div>
      )}
    </div>
  );
}
