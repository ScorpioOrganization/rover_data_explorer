// The body of a 3D view: the check for WebGPU, then the canvas of the render worker with the
// camera controls, or the reason why there is no picture.
import {
  useEffect,
  useMemo,
  useRef,
  useState,
  type KeyboardEvent,
  type PointerEvent,
  type ReactNode,
} from "react";
import { useTranslation } from "react-i18next";
import { Button } from "../../app/ui/Button";
import { Icon } from "../../app/ui/icons";
import { usePanelVisible } from "../../app/workspace/panelVisible";
import { i18nKey } from "../../i18n/keys";
import type { ViewSpec } from "../../model/generated/ViewSpec";
import type { SchemaContext } from "../../model/schemaContext";
import { NothingDrawnError, useRegisterViewHandle } from "../../views/viewHandles";
import { DEFAULT_CAMERA, orbit, pan, zoom, type OrbitState } from "../camera";
import { exportPng } from "../export";
import { Overlays } from "../overlays/Overlays";
import { Picking } from "../picking/Tooltip";
import type { ErrorCode } from "../protocol";
import { RobotModel } from "../robot/RobotModel";
import { VoxelLayers } from "../voxels/VoxelLayers";
import { detectWebGpu, type WebGpuStatus } from "../webgpu";
import { NoWebGpu } from "./NoWebGpu";
import { useRenderWorker, type RenderWorker } from "./useRenderWorker";
import "../../views/common/emptyState.css";
import "./scene.css";

/** A click on the picture: where it was, as ndc (-1 to 1, y up) and in CSS pixels. */
export interface Click {
  ndc: [number, number];
  x: number;
  y: number;
  /** What was clicked; it takes the focus back when what the click opened is closed. */
  surface: HTMLElement;
}

/**
 * Sets the one listener of the clicks; returns the way to take it back. The listener gets null
 * when what a click opened is to be dismissed (the camera moved, Escape) and says whether there
 * was something.
 */
export type OnClick = (listener: (at: Click | null) => boolean) => () => void;

/** Where the camera is. */
interface KeptCamera {
  get(): OrbitState;
  set(next: OrbitState): void;
}

interface PanelProps {
  viewId: string;
  width: number;
  height: number;
  /** Where the camera is, kept by the parent when it outlives this panel. */
  camera?: KeptCamera;
  /** The parts of the scene: they talk to their module in the worker and show their notes. */
  children?: (scene: RenderWorker, onClick: OnClick) => ReactNode;
}

/** A press that moves farther than this, in CSS pixels, is a drag and no click. */
const DRAG_PX = 4;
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

export function SceneHost(p: {
  spec: ViewSpec;
  ctx: SchemaContext;
  width: number;
  height: number;
}) {
  const { t } = useTranslation();
  const [gpu, setGpu] = useState<WebGpuStatus | null>(null);
  const isVisible = usePanelVisible();
  const [camera] = useState(keepCamera);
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
  if (!gpu.ok) return <NoWebGpu viewId={p.spec.id} reason={gpu.reason} />;
  // a scene takes hundreds of MB: one behind another tab is given up and made again
  if (!isVisible) return null;
  return (
    <RenderPanel viewId={p.spec.id} width={p.width} height={p.height} camera={camera}>
      {(scene, onClick) => (
        <>
          <VoxelLayers spec={p.spec} ctx={p.ctx} scene={scene} />
          <RobotModel spec={p.spec} ctx={p.ctx} scene={scene} />
          <Overlays spec={p.spec} ctx={p.ctx} scene={scene} />
          <Picking spec={p.spec} ctx={p.ctx} scene={scene} onClick={onClick} />
        </>
      )}
    </RenderPanel>
  );
}

function keepCamera(): KeptCamera {
  let state = DEFAULT_CAMERA;
  return { get: () => state, set: (next) => void (state = next) };
}

/** The one listener of the clicks on a picture. */
function createClicks() {
  let listener: ((at: Click | null) => boolean) | null = null;
  const onClick: OnClick = (next) => {
    listener = next;
    return () => {
      if (listener === next) listener = null;
    };
  };
  const tell = (at: Click) => void listener?.(at);
  const dismiss = () => listener?.(null) ?? false;
  return { onClick, tell, dismiss };
}

/**
 * The canvas of the worker; drag or arrow keys turn the camera, the wheel or + and - zoom. A drag
 * with the right or middle button, or with Shift, and Shift with the arrows, move the pivot; Home
 * goes back to the starting view. A click, or Enter for the middle of the picture, is given to the
 * children.
 */
export function RenderPanel({ viewId, width, height, camera: kept, children }: PanelProps) {
  const { t } = useTranslation();
  const [own] = useState(keepCamera);
  const camera = kept ?? own;
  const surface = useRef<HTMLDivElement>(null);
  const scene = useRenderWorker(surface, width, height);
  const { status, error, exportSize, post, ready, reload } = scene;
  const drag = useRef<{ x: number; y: number; isDrag: boolean; isPan: boolean } | null>(null);
  const [{ onClick, tell, dismiss }] = useState(createClicks);

  const handle = useMemo(
    () => ({
      toPng: () => {
        const worker = ready();
        return worker ? exportPng(worker, exportSize()) : Promise.reject(new NothingDrawnError());
      },
      toSvg: () => Promise.reject(new Error("a 3D view has no SVG")),
    }),
    [ready, exportSize],
  );
  useRegisterViewHandle(viewId, handle);

  const move = (next: OrbitState) => {
    camera.set(next);
    dismiss();
    post({ type: "camera", ...next });
  };

  const panned = (dx: number, dy: number) => pan(camera.get(), dx, dy, Math.max(1, height));

  // a new worker starts at the default camera: it gets the one of the worker before it
  useEffect(() => {
    const state = camera.get();
    if (status === "loading" && state !== DEFAULT_CAMERA) post({ type: "camera", ...state });
  }, [status, post, camera]);

  // not onWheel: React's wheel listener is passive, so the page would scroll as well
  useEffect(() => {
    const el = surface.current;
    if (!el) return;
    const onWheel = (e: WheelEvent) => {
      e.preventDefault();
      camera.set(zoom(camera.get(), WHEEL_FACTOR ** (e.deltaY / 100)));
      dismiss();
      post({ type: "camera", ...camera.get() });
    };
    el.addEventListener("wheel", onWheel, { passive: false });
    return () => el.removeEventListener("wheel", onWheel);
  }, [post, dismiss, camera]);

  // a point of the old size is elsewhere in the new picture
  useEffect(() => void dismiss(), [dismiss, width, height]);

  const onKeyDown = (e: KeyboardEvent<HTMLDivElement>) => {
    // with these the keys are shortcuts of the browser (page zoom, history)
    if (e.ctrlKey || e.metaKey || e.altKey) return;
    const arrow = ARROWS[e.key];
    const factor = ZOOM_KEYS[e.key];
    if (e.key === "Enter") {
      // without a pointer: the middle of the picture
      const surface = e.currentTarget;
      const { width, height } = surface.getBoundingClientRect();
      tell({ ndc: [0, 0], x: width / 2, y: height / 2, surface });
    } else if (e.key === "Escape") {
      if (!dismiss()) return;
    } else if (e.key === "Home") move(DEFAULT_CAMERA);
    else if (arrow) move(e.shiftKey ? panned(...arrow) : orbit(camera.get(), ...arrow));
    else if (factor !== undefined) move(zoom(camera.get(), factor));
    else return;
    // the page does not scroll and the timeline does not step
    e.preventDefault();
    e.stopPropagation();
  };

  const endDrag = () => {
    drag.current = null;
  };
  const onPointerDown = (e: PointerEvent<HTMLDivElement>) => {
    if (e.button > 2) return;
    // the middle button would start the browser's scrolling
    if (e.button === 1) e.preventDefault();
    const isPan = e.button !== 0 || e.shiftKey;
    drag.current = { x: e.clientX, y: e.clientY, isDrag: false, isPan };
    e.currentTarget.setPointerCapture?.(e.pointerId);
  };
  const onPointerMove = (e: PointerEvent<HTMLDivElement>) => {
    const from = drag.current;
    if (!from) return;
    const [dx, dy] = [e.clientX - from.x, e.clientY - from.y];
    // until then x and y stay where the press was
    if (!from.isDrag && Math.hypot(dx, dy) <= DRAG_PX) return;
    drag.current = { x: e.clientX, y: e.clientY, isDrag: true, isPan: from.isPan };
    move(from.isPan ? panned(dx, dy) : orbit(camera.get(), dx, dy));
  };
  const onPointerUp = (e: PointerEvent<HTMLDivElement>) => {
    const from = drag.current;
    endDrag();
    if (!from || from.isDrag || from.isPan) return;
    if (Math.hypot(e.clientX - from.x, e.clientY - from.y) > DRAG_PX) return;
    const box = e.currentTarget.getBoundingClientRect();
    const [x, y] = [e.clientX - box.left, e.clientY - box.top];
    const ndc: [number, number] = [(2 * x) / box.width - 1, 1 - (2 * y) / box.height];
    tell({ ndc, x, y, surface: e.currentTarget });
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
        onPointerUp={onPointerUp}
        onPointerCancel={endDrag}
        onContextMenu={(e) => e.preventDefault()}
      />
      {status === "loading" && (
        <div className="rde-scene3d-over rde-empty-state" role="status">
          {t("scene3d.loading")}
        </div>
      )}
      <div className="rde-scene3d-notes" hidden={status !== "ready"}>
        {status === "ready" && error !== null && (
          <div className="rde-empty-banner" role="status">
            <Icon name="warning" />
            <span>{t("scene3d.error.partial", { message: t(ERRORS[error]) })}</span>
          </div>
        )}
        {children?.(scene, onClick)}
      </div>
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
