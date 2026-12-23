// The scene modules of the render worker by name; a module is made at its first message. Each later
// task adds one line.
import { ROBOT_MODULE } from "../robot/messages";
import { VOXEL_MODULE } from "../voxels/messages";
import type { RendererApi, SceneModule } from "./rendererApi";
import { robotModule } from "./robotModule";
import { voxelModule } from "./voxelModule";

export const modules: Record<string, (api: RendererApi) => SceneModule> = {
  [VOXEL_MODULE]: voxelModule,
  [ROBOT_MODULE]: robotModule,
};
