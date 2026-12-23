// Rigid transforms of the robot: a rotation by a quaternion, then a translation, as the renderer
// and RobotTransforms of r3v-renderer have them.
import type { Vec3 } from "../protocol";
import type { Pose } from "../worker/rendererApi";

type Quaternion = Pose["rotational"];

/** ROS axes (Z up) in the renderer's Y-up world: (x, y, z) is (x, z, -y). */
export const ROS_TO_WORLD: Pose = {
  linear: [0, 0, 0],
  rotational: [-Math.SQRT1_2, 0, 0, Math.SQRT1_2],
};

function multiply([ax, ay, az, aw]: Quaternion, [bx, by, bz, bw]: Quaternion): Quaternion {
  return [
    aw * bx + ax * bw + ay * bz - az * by,
    aw * by - ax * bz + ay * bw + az * bx,
    aw * bz + ax * by - ay * bx + az * bw,
    aw * bw - ax * bx - ay * by - az * bz,
  ];
}

/** `point` turned by the unit quaternion `q`. */
export function rotate(q: Quaternion, [x, y, z]: Vec3): Vec3 {
  const [rx, ry, rz] = multiply(multiply(q, [x, y, z, 0]), [-q[0], -q[1], -q[2], q[3]]);
  return [rx, ry, rz];
}

/** `child`, given in the frame of `parent`, in the frame of `parent`'s parent. */
export function compose(parent: Pose, child: Pose): Pose {
  const turned = rotate(parent.rotational, child.linear);
  return {
    linear: turned.map((v, i) => v + (parent.linear[i] ?? 0)) as Vec3,
    rotational: multiply(parent.rotational, child.rotational),
  };
}

/** A point of the ROS map frame in the renderer's world. */
export const rosToWorld = (point: Vec3): Vec3 => rotate(ROS_TO_WORLD.rotational, point);

/** A part of the robot in the world, from the pose of the robot in the ROS map frame. */
export const poseInWorld = (robot: Pose, part: Pose): Pose =>
  compose(ROS_TO_WORLD, compose(robot, part));
