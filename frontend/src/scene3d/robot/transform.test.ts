import { describe, expect, it } from "vitest";
import type { Pose } from "../worker/rendererApi";
import { compose, poseInWorld, rosToWorld, rotate } from "./transform";

const close = (a: readonly number[], b: readonly number[]) =>
  a.forEach((v, i) => expect(v).toBeCloseTo(b[i] ?? NaN, 6));

const identity: Pose = { linear: [0, 0, 0], rotational: [0, 0, 0, 1] };
const yaw90: Pose["rotational"] = [0, 0, Math.SQRT1_2, Math.SQRT1_2];

/** Where a point of the robot ends up. */
const place = (pose: Pose, point: Pose["linear"]) => {
  const p = rotate(pose.rotational, point);
  return p.map((v, i) => v + (pose.linear[i] ?? 0));
};

describe("robot transform", () => {
  it("maps ROS (1,2,3) to the renderer world (1,3,-2)", () => {
    close(rosToWorld([1, 2, 3]), [1, 3, -2]);
  });

  it("composes the robot pose with the render rotation", () => {
    const pose = poseInWorld({ linear: [1, 0, 0], rotational: [0, 0, 0, 1] }, identity);
    close(pose.linear, [1, 0, 0]);
    // the robot's up (ROS +Z) is the world's up
    close(rotate(pose.rotational, [0, 0, 1]), [0, 1, 0]);
  });

  it("a yaw of 90 degrees turns the robot toward ROS +Y", () => {
    const pose = poseInWorld({ linear: [0, 0, 0], rotational: yaw90 }, identity);
    // the nose of the robot, ROS +Y, is -Z in the world
    close(place(pose, [1, 0, 0]), [0, 0, -1]);
  });

  it("applies the visual's transform inside the pose of the robot", () => {
    const pose = poseInWorld(
      { linear: [1, 2, 0], rotational: yaw90 },
      { linear: [1, 0, 0.5], rotational: [0, 0, 0, 1] },
    );
    close(pose.linear, rosToWorld([1, 3, 0.5]));
  });

  it("composes a rotation after a rotation", () => {
    const both = compose(
      { linear: [0, 0, 0], rotational: yaw90 },
      {
        linear: [1, 0, 0],
        rotational: yaw90,
      },
    );
    close(both.linear, [0, 1, 0]);
    close(rotate(both.rotational, [1, 0, 0]), [-1, 0, 0]);
  });
});
