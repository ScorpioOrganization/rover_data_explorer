import { describe, expect, it, vi } from "vitest";
import { FakeWorker } from "../test/fakeWorker";
import { exportPng } from "./export";

describe("png export", () => {
  it("asks the worker for export.png and returns an image/png Blob of the canvas size", async () => {
    const worker = new FakeWorker();
    const encode = vi.fn((_rgba: ArrayBuffer, width: number, height: number) =>
      Promise.resolve(new Blob([`${width}x${height}`], { type: "image/png" })),
    );
    const blob = exportPng(worker, encode);
    const [request] = worker.of("export.png");
    const message = request?.message as { id: number };
    const rgba = new ArrayBuffer(3 * 2 * 4);
    // the answer to another export is not this one
    worker.emit({ type: "exported", id: message.id + 1, rgba, width: 9, height: 9 });
    worker.emit({ type: "exported", id: message.id, rgba, width: 3, height: 2 });
    expect((await blob).type).toBe("image/png");
    expect(await (await blob).text()).toBe("3x2");
    expect(encode).toHaveBeenCalledExactlyOnceWith(rgba, 3, 2);
  });

  it("rejects when the worker reports an error", async () => {
    const worker = new FakeWorker();
    const blob = exportPng(worker);
    worker.emit({ type: "error", message: "no frame", fatal: false });
    await expect(blob).rejects.toThrow("no frame");
  });
});
