import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { localRobotUrl, applyLocalRobot } from "../robotLocal";

describe("the local robot model", () => {
  it("takes the place of the stand-in in a build", () => {
    const dist = mkdtempSync(join(tmpdir(), "dist-"));
    for (const [dir, text] of [
      ["robot", "stand-in"],
      ["robot-local", "mine"],
    ] as const) {
      mkdirSync(join(dist, dir));
      writeFileSync(join(dist, dir, "rover.urdf"), text);
    }
    applyLocalRobot(dist);
    expect(readFileSync(join(dist, "robot", "rover.urdf"), "utf8")).toBe("mine");
    expect(existsSync(join(dist, "robot-local"))).toBe(false);
  });

  it("leaves the stand-in when there is no local model", () => {
    const dist = mkdtempSync(join(tmpdir(), "dist-"));
    mkdirSync(join(dist, "robot"));
    writeFileSync(join(dist, "robot", "rover.urdf"), "stand-in");
    applyLocalRobot(dist);
    expect(readFileSync(join(dist, "robot", "rover.urdf"), "utf8")).toBe("stand-in");
  });

  it("is what the dev server answers with when it exists", () => {
    expect(localRobotUrl("/robot/meshes/a.stl", true)).toBe("/robot-local/meshes/a.stl");
    expect(localRobotUrl("/robot/meshes/a.stl", false)).toBe("/robot/meshes/a.stl");
    expect(localRobotUrl("/api/robot/x", true)).toBe("/api/robot/x");
  });
});
