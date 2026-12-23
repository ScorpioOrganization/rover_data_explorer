// Starts the render worker on a canvas of its own inside `container` and keeps its size.
import { useCallback, useEffect, useLayoutEffect, useRef, useState, type RefObject } from "react";
import type { ErrorCode, WorkerEvent, WorkerRequest } from "../protocol";

export interface RenderWorker {
  status: "loading" | "ready" | "failed";
  /** The code of the last error of the worker, null without one. */
  error: ErrorCode | null;
  post(request: WorkerRequest): void;
  /** The running worker once it is ready, else null. */
  ready(): Worker | null;
  /** Starts a new worker on a new canvas. */
  reload(): void;
}

/** Sides of the canvas the renderer takes. */
const MAX_SIDE = 8192;
const devicePixels = (css: number) =>
  Math.min(MAX_SIDE, Math.max(1, Math.round(css * (window.devicePixelRatio || 1))));

export function useRenderWorker(
  container: RefObject<HTMLElement | null>,
  width: number,
  height: number,
): RenderWorker {
  const [generation, setGeneration] = useState(0);
  const [status, setStatus] = useState<RenderWorker["status"]>("loading");
  const [error, setError] = useState<ErrorCode | null>(null);
  const worker = useRef<Worker | null>(null);
  const isReady = useRef(false);
  const size = { width: devicePixels(width), height: devicePixels(height) };
  /** The size last told to the worker. */
  const sent = useRef(size);
  const wanted = useRef(size);
  useLayoutEffect(() => {
    wanted.current = { width: size.width, height: size.height };
  }, [size.width, size.height]);

  useEffect(() => {
    const host = container.current;
    if (!host) return;
    const canvas = document.createElement("canvas");
    host.append(canvas);
    const w = new Worker(new URL("../worker/renderWorker.ts", import.meta.url), {
      type: "module",
    });
    worker.current = w;
    const fail = (code: ErrorCode) => {
      isReady.current = false;
      w.terminate();
      setError(code);
      setStatus("failed");
    };
    w.addEventListener("message", ({ data }: MessageEvent<WorkerEvent>) => {
      if (data.type === "ready") {
        isReady.current = true;
        setStatus("ready");
      } else if (data.type === "error") {
        if (data.detail !== undefined) console.warn(`3D view: ${data.code}: ${data.detail}`);
        if (data.fatal) fail(data.code);
        // a failed export says so where it was asked for
        else if (data.id === undefined) setError(data.code);
      }
    });
    w.addEventListener("error", (e) => {
      console.warn(`3D view: ${e.message}`);
      fail("worker_failed");
    });
    const offscreen = canvas.transferControlToOffscreen();
    sent.current = wanted.current;
    const url = (file: string) => new URL(`/r3v/${file}`, window.location.origin).href;
    w.postMessage(
      {
        type: "init",
        canvas: offscreen,
        glueUrl: url("r3v_renderer.js"),
        wasmUrl: url("r3v_renderer_bg.wasm"),
        ...sent.current,
      } satisfies WorkerRequest,
      [offscreen],
    );
    return () => {
      isReady.current = false;
      worker.current = null;
      w.terminate();
      canvas.remove();
    };
  }, [container, generation]);

  const post = useCallback((request: WorkerRequest) => worker.current?.postMessage(request), []);
  const ready = useCallback(() => (isReady.current ? worker.current : null), []);

  useEffect(() => {
    if (sent.current.width === size.width && sent.current.height === size.height) return;
    sent.current = { width: size.width, height: size.height };
    post({ type: "resize", ...sent.current });
  }, [post, size.width, size.height]);

  const reload = useCallback(() => {
    setStatus("loading");
    setError(null);
    setGeneration((g) => g + 1);
  }, []);

  return { status, error, post, ready, reload };
}
