// Vector maths shared by the runtime cores, the graph compilers and the exporters.
import type { Quaternion, Transform, Vec3 } from '../model/types.ts';

/** Rotates v by quaternion q (xyzw, normalized here; a zero quaternion leaves v unchanged). */
export function rotate(q: Quaternion, v: Vec3): Vec3 {
  const n = Math.hypot(q[0], q[1], q[2], q[3]) || 1;
  const qx = q[0] / n, qy = q[1] / n, qz = q[2] / n, qw = q[3] / n;
  const tx = 2 * (qy * v[2] - qz * v[1]);
  const ty = 2 * (qz * v[0] - qx * v[2]);
  const tz = 2 * (qx * v[1] - qy * v[0]);
  return [
    v[0] + qw * tx + (qy * tz - qz * ty),
    v[1] + qw * ty + (qz * tx - qx * tz),
    v[2] + qw * tz + (qx * ty - qy * tx),
  ];
}

/** world = rotation * (scale * p) + position. */
export function transformPoint(t: Transform, p: Vec3): Vec3 {
  const r = rotate(t.rotation, [p[0] * t.scale, p[1] * t.scale, p[2] * t.scale]);
  return [r[0] + t.position[0], r[1] + t.position[1], r[2] + t.position[2]];
}

/** The p that transformPoint turns into `world`. */
export function inverseTransformPoint(t: Transform, world: Vec3): Vec3 {
  const q = t.rotation, r = rotate([-q[0], -q[1], -q[2], q[3]], [world[0] - t.position[0], world[1] - t.position[1], world[2] - t.position[2]]);
  return [r[0] / t.scale, r[1] / t.scale, r[2] / t.scale];
}

/** Unit vector along v, or undefined when v has no direction. */
export function unit(v: Vec3): Vec3 | undefined {
  const l = Math.hypot(v[0], v[1], v[2]);
  return l > 1e-9 ? [v[0] / l, v[1] / l, v[2] / l] : undefined;
}
