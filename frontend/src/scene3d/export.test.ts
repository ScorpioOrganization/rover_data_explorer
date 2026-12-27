import { describe, expect, it, vi } from "vitest";
import { FakeWorker } from "../test/fakeWorker";
import { exportPng } from "./export";

const SIZE = { width: 640, height: 400 };

describe("png export", () => {
  it("asks the worker for export.png and returns an image/png Blob of the canvas size", async () => {
    const worker = new FakeWorker();
    const encode = vi.fn((_rgba: ArrayBuffer, width: number, height: number) =>
      Promise.resolve(new Blob([`${width}x${height}`], { type: "image/png" })),
    );
    const blob = exportPng(worker, SIZE, encode);
    const [request] = worker.of("export.png");
    expect(request?.message).toMatchObject(SIZE);
    const message = request?.message as { id: number };
    const rgba = new ArrayBuffer(3 * 2 * 4);
    // the answer to another export is not this one
    worker.emit({ type: "exported", id: message.id + 1, rgba, width: 9, height: 9 });
    worker.emit({ type: "exported", id: message.id, rgba, width: 3, height: 2 });
    expect((await blob).type).toBe("image/png");
    expect(await (await blob).text()).toBe("3x2");
    expect(encode).toHaveBeenCalledExactlyOnceWith(rgba, 3, 2);
  });

  const request = (worker: FakeWorker) => worker.of("export.png")[0]?.message as { id: number };

  it("rejects on the error of its own request", async () => {
    const worker = new FakeWorker();
    const blob = exportPng(worker, SIZE);
    const { id } = request(worker);
    worker.emit({ type: "error", code: "export_failed", fatal: false, id });
    await expect(blob).rejects.toThrow("export_failed");
  });

  it("goes on after another error", async () => {
    const worker = new FakeWorker();
    const blob = exportPng(worker, SIZE, () => Promise.resolve(new Blob(["ok"])));
    const { id } = request(worker);
    worker.emit({ type: "error", code: "layer_too_large", fatal: false });
    worker.emit({ type: "error", code: "export_failed", fatal: false, id: id + 1 });
    worker.emit({ type: "exported", id, rgba: new ArrayBuffer(4), width: 1, height: 1 });
    expect(await (await blob).text()).toBe("ok");
  });

  it("rejects on a fatal error and on an error of the worker", async () => {
    const fatal = new FakeWorker();
    const first = exportPng(fatal, SIZE);
    fatal.emit({ type: "error", code: "device_lost", fatal: true });
    await expect(first).rejects.toThrow("device_lost");
    const broken = new FakeWorker();
    const second = exportPng(broken, SIZE);
    broken.dispatchEvent(new Event("error"));
    await expect(second).rejects.toThrow("worker_failed");
  });
});
