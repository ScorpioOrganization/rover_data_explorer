// The repository holds a stand-in robot model in public/robot/. A model of your own rover, written
// by tools/sync_description.sh into the ignored public/robot-local/, is served in its place.
import { cpSync, existsSync, rmSync } from "node:fs";
import { join } from "node:path";
import type { Plugin } from "vite";

/** The URL the dev server answers `url` with. */
export function localRobotUrl(url: string, hasLocal: boolean): string {
  return hasLocal && url.startsWith("/robot/")
    ? `/robot-local/${url.slice("/robot/".length)}`
    : url;
}

/** Puts the local model of a finished build in the place of the stand-in. */
export function applyLocalRobot(outDir: string): void {
  const local = join(outDir, "robot-local");
  if (!existsSync(local)) return;
  const robot = join(outDir, "robot");
  rmSync(robot, { recursive: true, force: true });
  cpSync(local, robot, { recursive: true });
  rmSync(local, { recursive: true, force: true });
}

export function robotLocal(): Plugin {
  let outDir = "dist";
  let publicDir = "public";
  return {
    name: "rde-robot-local",
    configResolved(config) {
      outDir = join(config.root, config.build.outDir);
      publicDir = config.publicDir;
    },
    configureServer(server) {
      server.middlewares.use((req, _res, next) => {
        req.url = localRobotUrl(req.url ?? "", existsSync(join(publicDir, "robot-local")));
        next();
      });
    },
    closeBundle() {
      applyLocalRobot(outDir);
    },
  };
}
