// Starts the render worker on a canvas of its own inside `container` and keeps its size.
import { useCallback, useEffect, useLayoutEffect, useRef, useState, type RefObject } from "react";
import { SCENE3D_SETTINGS } from "../config";
import type { ErrorCode, WorkerEvent, WorkerRequest } from "../protocol";

export interface RenderWorker {
  status: "loading" | "ready" | "failed";
  /** The size a PNG export is drawn at now: the screen's full resolution. */
  exportSize(): { width: number; height: number };
  /** The code of the last error of the worker, null without one. */
  error: ErrorCode | null;
  post(request: WorkerRequest): void;
  /** The running worker once it is ready, else null. */
  ready(): Worker | null;
  /** Starts a new worker on a new canvas. */
  reload(): void;
  /** Calls `listener` with what the scene module `name` sends; returns the way to stop it. */
  onModule(name: string, listener: (payload: unknown) => void): () => void;
  /** Takes the last error back when it is `code`: its cause is gone. */
  clearError(code: ErrorCode): void;
}

/** Sides of the canvas the renderer takes. */
const MAX_SIDE = 8192;
const pixels = (css: number, ratio: number) =>
  Math.min(MAX_SIDE, Math.max(1, Math.round(css * ratio)));
const screenRatio = () => window.devicePixelRatio || 1;
/** Canvas pixels per CSS pixel of the view; less than the screen's in Firefox (config.ts). */
const renderRatio = () =>
  /\bFirefox\//.test(navigator.userAgent)
    ? Math.min(screenRatio(), SCENE3D_SETTINGS.maxPixelRatioFirefox)
    : screenRatio();

export function useRenderWorker(
  container: RefObject<HTMLElement | null>,
  width: number,
  height: number,
): RenderWorker {
  const [generation, setGeneration] = useState(0);
  const [status, setStatus] = useState<RenderWorker["status"]>("loading");
  /** The last error, and the scene module it is from. */
  const [error, setError] = useState<{ code: ErrorCode; module?: string } | null>(null);
  const worker = useRef<Worker | null>(null);
  const isReady = useRef(false);
  const listeners = useRef(new Set<{ name: string; listener: (payload: unknown) => void }>());
  const ratio = renderRatio();
  const size = { width: pixels(width, ratio), height: pixels(height, ratio) };
  /** The size of the view in CSS pixels. */
  const shown = useRef({ width, height });
  useLayoutEffect(() => {
    shown.current = { width, height };
  }, [width, height]);
  // read when asked for: a move to another screen changes the ratio without a render
  const exportSize = useCallback(
    () => ({
      width: pixels(shown.current.width, screenRatio()),
      height: pixels(shown.current.height, screenRatio()),
    }),
    [],
  );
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
      setError({ code });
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
        else if (data.id === undefined) setError({ code: data.code, module: data.module });
      } else if (data.type === "recovered") {
        const isOver = (last: { code: ErrorCode; module?: string } | null) =>
          last?.code === "request_failed" && last.module === data.module;
        setError((last) => (isOver(last) ? null : last));
      } else if (data.type === "module") {
        for (const { name, listener } of listeners.current) {
          if (name === data.name) listener(data.payload);
        }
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

  const onModule = useCallback<RenderWorker["onModule"]>((name, listener) => {
    const entry = { name, listener };
    const all = listeners.current;
    all.add(entry);
    return () => void all.delete(entry);
  }, []);

  const clearError = useCallback(
    (code: ErrorCode) => setError((last) => (last?.code === code ? null : last)),
    [],
  );

  return {
    status,
    error: error?.code ?? null,
    exportSize,
    post,
    ready,
    reload,
    onModule,
    clearError,
  };
}
