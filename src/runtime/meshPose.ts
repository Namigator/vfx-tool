// How a 3D object is turned at any moment: one rule for the live preview and every exporter.
// In: a mesh layer's orientation settings, a particle, and (for objects riding a path) the path's frames.
// Out: a unit quaternion [x, y, z, w]; the mesh's length is its +Y, the flat face of a sheet or plane its +Z.
import type { Vec3 } from '../model/types.ts';
import { movingPointAt, ofTrack, type MovingPoint } from './movingPoint.ts';
import { PARTICLE_DT, type ParticleEmitterDescriptor, type ParticleState } from './particles.ts';
import { fnv1a32Utf8 } from './random.ts';
import { unit } from './rotate.ts';

export type Quat = [number, number, number, number];
export type MeshOrientation = 'tumble' | 'velocity' | 'upright' | 'fixed' | 'path';
export type MeshTurn = { orientation: MeshOrientation; direction?: Vec3; tilt?: number; aimAt?: Vec3 | MovingPoint[] };

export const qMul = (a: Quat, b: Quat): Quat => [
  a[3] * b[0] + a[0] * b[3] + a[1] * b[2] - a[2] * b[1],
  a[3] * b[1] - a[0] * b[2] + a[1] * b[3] + a[2] * b[0],
  a[3] * b[2] + a[0] * b[1] - a[1] * b[0] + a[2] * b[3],
  a[3] * b[3] - a[0] * b[0] - a[1] * b[1] - a[2] * b[2],
];
export const qAxisAngle = (x: number, y: number, z: number, angle: number): Quat => { const s = Math.sin(angle / 2); return [x * s, y * s, z * s, Math.cos(angle / 2)]; };

/** Shortest turn taking +Y onto a direction of any length. */
export function qFromUp(x: number, y: number, z: number): Quat {
  const l = Math.hypot(x, y, z) || 1, r = y / l + 1;
  const q: Quat = r < 1e-6 ? [0, 0, 1, 0] : [z / l, 0, -x / l, r], n = Math.hypot(q[0], q[1], q[2], q[3]) || 1;
  return [q[0] / n, q[1] / n, q[2] / n, q[3] / n];
}

/** Blend of two close rotations. */
export function qBlend(a: Quat, b: Quat, t: number): Quat {
  const s = a[0] * b[0] + a[1] * b[1] + a[2] * b[2] + a[3] * b[3] < 0 ? -1 : 1;
  const q = a.map((v, i) => v + (s * b[i] - v) * t) as Quat, n = Math.hypot(q[0], q[1], q[2], q[3]) || 1;
  return [q[0] / n, q[1] / n, q[2] / n, q[3] / n];
}

const cross = (a: Vec3, b: Vec3): Vec3 => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
const across = (v: Vec3, axis: Vec3): Vec3 => { const d = v[0] * axis[0] + v[1] * axis[1] + v[2] * axis[2]; return [v[0] - axis[0] * d, v[1] - axis[1] * d, v[2] - axis[2] * d]; };

/** The rotation whose columns are x = y × z, y, z (orthonormal). */
export function qFromAxes(y: Vec3, z: Vec3): Quat {
  const x = cross(y, z), t = x[0] + y[1] + z[2];
  let q: Quat;
  if (t > 0) { const s = Math.sqrt(t + 1) * 2; q = [(y[2] - z[1]) / s, (z[0] - x[2]) / s, (x[1] - y[0]) / s, s / 4]; }
  else if (x[0] > y[1] && x[0] > z[2]) { const s = Math.sqrt(1 + x[0] - y[1] - z[2]) * 2; q = [s / 4, (y[0] + x[1]) / s, (z[0] + x[2]) / s, (y[2] - z[1]) / s]; }
  else if (y[1] > z[2]) { const s = Math.sqrt(1 + y[1] - x[0] - z[2]) * 2; q = [(y[0] + x[1]) / s, s / 4, (z[1] + y[2]) / s, (z[0] - x[2]) / s]; }
  else { const s = Math.sqrt(1 + z[2] - x[0] - y[1]) * 2; q = [(z[0] + x[2]) / s, (z[1] + y[2]) / s, s / 4, (x[1] - y[0]) / s]; }
  return q;
}

/** How much of the remaining roll toward level is taken back per tick, on a horizontal stretch. */
const LEVELLING = 0.12;

/**
 * One rotation per tick for something carried along `positions`: +Y points along the motion (or at `aimAt`, one point or one per tick), the flat face
 * looks as far up as the direction allows. The face is carried over from tick to tick and eased back to level, because
 * levelling it afresh each tick would spin it round wherever a path passes through vertical. `restarts`: indices where it
 * begins again; every run is turned on its own, like the first.
 */
export function pathFrames(positions: readonly Vec3[], aimAt?: readonly Vec3[], restarts: readonly number[] = []): Quat[] {
  const cuts = [0, ...restarts, positions.length];
  return restarts.length ? cuts.slice(1).flatMap((to, i) => runFrames(positions.slice(cuts[i], to), aimAt && aimAt.length > 1 ? aimAt.slice(cuts[i], to) : aimAt)) : runFrames(positions, aimAt);
}

function runFrames(positions: readonly Vec3[], aimAt?: readonly Vec3[]): Quat[] {
  const n = positions.length, dirs: (Vec3 | undefined)[] = positions.map((p, i) => {
    if (aimAt) { const to = aimAt[Math.min(i, aimAt.length - 1)]; return unit([to[0] - p[0], to[1] - p[1], to[2] - p[2]]); }
    const a = positions[Math.max(0, i - 1)], b = positions[Math.min(n - 1, i + 1)];
    return unit([b[0] - a[0], b[1] - a[1], b[2] - a[2]]);
  });
  // Before departure and after arrival it keeps facing the way it is about to go, or went.
  const firstMoving = dirs.find(d => d) ?? [0, 1, 0] as Vec3;
  let y = firstMoving, z: Vec3 | undefined;
  return dirs.map(d => {
    y = d ?? y;
    const level = unit(across([0, 1, 0], y));
    let face = z && unit(across(z, y));
    if (!face) face = level && Math.abs(y[1]) < 0.99 ? level : unit(across([0, 0, 1], y))!;
    else if (level) {
      const k = LEVELLING * (1 - y[1] * y[1]);
      // Exactly upside down has no shorter way round; lean it to one side so it can start turning.
      const pull = face[0] * level[0] + face[1] * level[1] + face[2] * level[2] < -0.999 ? cross(y, face) : level;
      face = unit([face[0] + (pull[0] - face[0]) * k, face[1] + (pull[1] - face[1]) * k, face[2] + (pull[2] - face[2]) * k]) ?? face;
    }
    z = face;
    return qFromAxes(y, face);
  });
}

const isPoint = (a: Vec3 | MovingPoint[]): a is Vec3 => typeof a[0] === 'number';

export type TrackFrames = { startTick: number; frames: Quat[] };

/** The frames of every path a riding system follows; undefined for layers that do not turn with a path. */
export function framesOf(turn: MeshTurn, d: Pick<ParticleEmitterDescriptor, 'sourceTrack' | 'extraSourceTracks'>): TrackFrames[] | undefined {
  if (!d.sourceTrack || (turn.orientation !== 'path' && !(turn.orientation === 'fixed' && turn.aimAt))) return undefined;
  const aim = turn.aimAt;
  const aimOver = (t: MovingPoint, k: number): Vec3[] | undefined => aim && (isPoint(aim) ? [aim] : t.positions.map((_, i) => movingPointAt(ofTrack(aim, k), t.startTick + i)));
  return [d.sourceTrack, ...(d.extraSourceTracks ?? [])].map((t, k) => ({ startTick: t.startTick, frames: pathFrames(t.positions, aimOver(t, k), t.restarts?.map(r => r - t.startTick)) }));
}

function frameAt(t: TrackFrames, tick: number): Quat {
  const at = Math.max(0, Math.min(t.frames.length - 1, tick - t.startTick)), i = Math.floor(at), next = t.frames[Math.min(i + 1, t.frames.length - 1)];
  return at === i ? t.frames[i] : qBlend(t.frames[i], next, at - i);
}

/** Stable per-piece random bits, shared by orientation, colour variation and flutter. */
export const pieceHash = (p: Pick<ParticleState, 'parentRandomKey'>): number => fnv1a32Utf8(p.parentRandomKey);

/**
 * The rotation of one piece. `tick` is fractional effect time; `spinMean` the average spin-speed multiplier so far (OverLife).
 * tumble: random axis, spun. velocity: +Y along its own motion. upright: +Y up, random yaw, small lean. fixed: +Y along
 * `direction`. path: turned with the path it rides. A piece carrying spin also rolls about its length in fixed and path.
 */
export function meshQuat(turn: MeshTurn, p: ParticleState, tick: number, spinMean: number, frames?: readonly TrackFrames[]): Quat {
  const h = pieceHash(p), age = (p.ageTicks + (tick - Math.floor(tick))) * PARTICLE_DT;
  const spun = (p.angularVelocity ?? 0) * age * spinMean;
  const rolled = (q: Quat): Quat => (p.rotation === undefined ? q : qMul(q, qAxisAngle(0, 1, 0, p.rotation + spun)));
  const v = p.velocity;
  if (turn.orientation === 'path' || turn.orientation === 'fixed') {
    const frame = frames?.[p.track ?? 0], d = turn.direction ?? [0, 1, 0];
    return rolled(frame ? frameAt(frame, tick) : qFromUp(d[0], d[1], d[2]));
  }
  if (turn.orientation === 'upright') {
    const yaw = (h & 1023) / 1023 * Math.PI * 2, lean = ((h >>> 10) & 1023) / 1023 * (turn.tilt ?? 0.2), dir = ((h >>> 20) & 1023) / 1023 * Math.PI * 2;
    return qMul(qAxisAngle(Math.cos(dir), 0, Math.sin(dir), lean), qAxisAngle(0, 1, 0, yaw));
  }
  if (turn.orientation === 'velocity' && Math.hypot(v[0], v[1], v[2]) > 1e-6) return qFromUp(v[0], v[1], v[2]);
  const a = (h & 1023) / 1023 * Math.PI * 2, b = ((h >>> 10) & 1023) / 1023 * 2 - 1, r = Math.sqrt(1 - b * b);
  return qAxisAngle(r * Math.cos(a), b, r * Math.sin(a), (p.rotation ?? (h >>> 20) / 4096 * Math.PI * 2) + spun);
}
