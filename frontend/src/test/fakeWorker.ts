// A Worker that records what it was sent and answers what the test tells it to.
import { vi } from "vitest";
import type { WorkerEvent, WorkerRequest } from "../scene3d/protocol";

export class FakeWorker extends EventTarget {
  static all: FakeWorker[] = [];
  posted: { message: WorkerRequest; transfer: Transferable[] }[] = [];
  terminated = false;

  constructor() {
    super();
    FakeWorker.all.push(this);
  }

  postMessage(message: WorkerRequest, transfer: Transferable[] = []): void {
    this.posted.push({ message, transfer });
  }

  terminate(): void {
    this.terminated = true;
  }

  /** The worker answers. */
  emit(event: WorkerEvent): void {
    this.dispatchEvent(new MessageEvent("message", { data: event }));
  }

  of<T extends WorkerRequest["type"]>(type: T) {
    return this.posted.filter((p) => p.message.type === type);
  }
}

/** Stubs Worker and the canvas transfer; returns the OffscreenCanvas handed out. */
export function installFakeWorker(): object {
  const offscreen = {};
  FakeWorker.all = [];
  vi.stubGlobal("Worker", FakeWorker);
  Object.defineProperty(HTMLCanvasElement.prototype, "transferControlToOffscreen", {
    configurable: true,
    value: () => offscreen,
  });
  return offscreen;
}
