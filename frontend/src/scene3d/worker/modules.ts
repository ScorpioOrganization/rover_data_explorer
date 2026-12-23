// The scene modules of the render worker by name; a module is made at its first message. Each later
// task adds one line.
import { VOXEL_MODULE } from "../voxels/messages";
import type { RendererApi, SceneModule } from "./rendererApi";
import { voxelModule } from "./voxelModule";

export const modules: Record<string, (api: RendererApi) => SceneModule> = {
  [VOXEL_MODULE]: voxelModule,
};
