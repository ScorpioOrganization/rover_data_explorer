// The scene modules of the render worker by name; a module is made at its first message. Each later
// task adds one line.
import type { RendererApi, SceneModule } from "./rendererApi";

export const modules: Record<string, (api: RendererApi) => SceneModule> = {};
