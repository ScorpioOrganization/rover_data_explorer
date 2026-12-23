// The renderer keeps its GPUDevice to itself and draws nothing while the scene is idle, so the
// loss of the device is watched where it asks for it: GPUAdapter.requestDevice of the worker.

type Adapter = Pick<GPUAdapter, "requestDevice">;

/** Calls `onLost` when a device that `adapter` gives out from now on is lost. */
export function watchDeviceLoss(
  onLost: () => void,
  adapter: Adapter | undefined = (globalThis as { GPUAdapter?: { prototype: Adapter } }).GPUAdapter
    ?.prototype,
): void {
  if (!adapter) return;
  const request = adapter.requestDevice;
  adapter.requestDevice = async function (this: GPUAdapter, ...args) {
    const device = await request.apply(this, args);
    void device.lost.then(() => onLost());
    return device;
  };
}
