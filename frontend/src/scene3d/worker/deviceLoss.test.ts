import { describe, expect, it, vi } from "vitest";
import { watchDeviceLoss } from "./deviceLoss";

describe("watchDeviceLoss", () => {
  it("reports the loss of a device the adapter gives out", async () => {
    let lose: (info: object) => void = () => {};
    const device = { lost: new Promise<object>((r) => (lose = r)) };
    const calls: unknown[][] = [];
    const adapter = {
      requestDevice(...args: unknown[]) {
        calls.push([this, ...args]);
        return Promise.resolve(device);
      },
    };
    const onLost = vi.fn();
    watchDeviceLoss(onLost, adapter as never);
    expect(await adapter.requestDevice({ label: "x" } as never)).toBe(device);
    expect(calls).toEqual([[adapter, { label: "x" }]]);
    expect(onLost).not.toHaveBeenCalled();
    lose({ reason: "unknown" });
    await vi.waitFor(() => expect(onLost).toHaveBeenCalledOnce());
  });
});
