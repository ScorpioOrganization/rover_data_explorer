// PNG of the picture the render worker shows.
import type { WorkerEvent, WorkerRequest } from "./protocol";

/** The parts of the Worker the export uses. */
export interface ExportPort {
  postMessage(message: WorkerRequest): void;
  addEventListener(type: "message" | "error", listener: (e: Event) => void): void;
  removeEventListener(type: "message" | "error", listener: (e: Event) => void): void;
}

type Encode = (rgba: ArrayBuffer, width: number, height: number) => Promise<Blob>;

/** How long the worker has to answer. */
const TIMEOUT_MS = 10_000;

const encodePng: Encode = (rgba, width, height) =>
  new Promise((resolve, reject) => {
    const canvas = document.createElement("canvas");
    canvas.width = width;
    canvas.height = height;
    const context = canvas.getContext("2d");
    if (!context) return reject(new Error("no 2d canvas"));
    context.putImageData(new ImageData(new Uint8ClampedArray(rgba), width, height), 0, 0);
    canvas.toBlob(
      (blob) => (blob ? resolve(blob) : reject(new Error("the picture could not be encoded"))),
      "image/png",
    );
  });

let lastId = 0;

/** Asks the worker for its picture (export.png) and returns it as an image/png Blob. */
export function exportPng(
  worker: ExportPort,
  size: { width: number; height: number },
  encode: Encode = encodePng,
): Promise<Blob> {
  const id = ++lastId;
  return new Promise((resolve, reject) => {
    const done = () => {
      clearTimeout(timer);
      worker.removeEventListener("message", onMessage);
      worker.removeEventListener("error", onError);
    };
    const fail = (why: string) => {
      done();
      reject(new Error(why));
    };
    const onError = () => fail("worker_failed");
    const onMessage = (e: Event) => {
      const { data } = e as MessageEvent<WorkerEvent>;
      if (data.type === "exported" && data.id === id) {
        done();
        encode(data.rgba, data.width, data.height).then(resolve, reject);
      } else if (data.type === "error" && (data.fatal || data.id === id)) {
        // another error (a layer, a module) says nothing about the picture
        fail(data.code);
      }
    };
    const timer = setTimeout(() => fail("the render worker did not answer the export"), TIMEOUT_MS);
    worker.addEventListener("message", onMessage);
    worker.addEventListener("error", onError);
    worker.postMessage({ type: "export.png", id, ...size });
  });
}
