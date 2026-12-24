// Bending of 3D objects (paper, cloth, flags, petals): the same formula in TypeScript for the exporters and in GLSL for the
// preview and the Godot export. The Unity player carries its own copy (VfxBend.cs): change them together;
// tests/v2-mesh-bend.test.ts holds this one to its rules and the copy to its numbers. Unreal gets baked shapes
// (export/unreal/bodyFrames.ts).
//
// The mesh is rolled along one direction of its own XY plane like a strip of paper: the angle of the surface varies along
// that direction (a constant part = curl, a travelling wave = flutter) and positions are the integral of the angle, so the
// sheet keeps its length instead of stretching. `softness` adds a second wave across it, which paper cannot do and cloth can.
import type { Vec3 } from '../model/types.ts';

export type MeshBend = {
  /** Largest angle of the travelling wave, radians. */
  flutter: number;
  /** Waves per second, and how many fit along the sheet. */
  speed: number; waves: number;
  /** Total constant turn from one end to the other, radians. */
  curl: number;
  /** Direction the sheet rolls along: 0 = its length (+Y), π/2 = its width. */
  angle: number;
  /** 0 = paper (rolls one way only), 1 = cloth (ripples across as well). */
  softness: number;
  /** front: the +Y edge is held still, like a flag on its pole. */
  hold: 'none' | 'front';
};

/** Steps of the integral; enough for four waves along a sheet. */
export const BEND_STEPS = 16;
const TAU = Math.PI * 2;

/** Per-piece start of the wave and speed factor, so a swarm does not flap in step. */
export const bendPhase = (hash: number): number => ((hash >>> 5) & 1023) / 1023;
export const phaseSpeed = (phase: number): number => 0.85 + 0.3 * ((phase * 7.31) % 1);

/**
 * A mesh point and its normal after bending, in and out in the proportions the mesh is drawn at: width 1, height `aspect`
 * (scaleY), so a long strip rolls like a long strip. `seconds` = effect time; `amount` = how much of the bend shows, 0..1.
 */
export function bendPoint(b: MeshBend, aspect: number, phase: number, seconds: number, p: Vec3, normal: Vec3, amount = 1): { p: Vec3; n: Vec3 } {
  const dx = Math.sin(b.angle), dy = Math.cos(b.angle), y = p[1];
  const s = p[0] * dx + y * dy, r = p[0] * dy - y * dx;
  const half = 0.5 * (Math.abs(dx) + Math.abs(dy) * aspect), halfR = 0.5 * (Math.abs(dy) + Math.abs(dx) * aspect);
  const t = s / (2 * half), from = b.hold === 'front' ? 0.5 : 0, time = seconds * b.speed * phaseSpeed(phase);
  const envelope = (x: number) => (b.hold === 'front' ? Math.min(1, Math.max(0, 0.5 - x)) : 1);
  const angleAt = (x: number) => amount * (b.curl * (x - from) + b.flutter * envelope(x) * Math.cos(TAU * (b.waves * x + time + phase)));
  let along = from * 2 * half, up = 0;
  const step = (t - from) / BEND_STEPS;
  for (let i = 0; i < BEND_STEPS; i++) { const a = angleAt(from + (i + 0.5) * step); along += Math.cos(a) * step * 2 * half; up += Math.sin(a) * step * 2 * half; }
  const a = angleAt(t), ca = Math.cos(a), sa = Math.sin(a);
  const k = TAU * 0.8 / (2 * halfR), ripple = 0.16 * b.softness * b.flutter * amount * envelope(t) * halfR, w = k * r + TAU * (0.63 * time + phase * 3.7) + 4 * t;
  const lift = p[2] + ripple * Math.sin(w), slope = ripple * k * Math.cos(w);
  // Across the roll: T = (ca, sa) along it, N = (-sa, ca) off it.
  const outS = along - sa * lift, outN = up + ca * lift;
  const nS = normal[0] * dx + normal[1] * dy, nR = normal[0] * dy - normal[1] * dx - slope * normal[2], nZ = normal[2];
  const mS = ca * nS - sa * nZ, mZ = sa * nS + ca * nZ;
  const out: Vec3 = [mS * dx + nR * dy, mS * dy - nR * dx, mZ], l = Math.hypot(out[0], out[1], out[2]) || 1;
  return { p: [outS * dx + r * dy, outS * dy - r * dx, outN], n: [out[0] / l, out[1] / l, out[2] / l] };
}

export const isBent = (b: MeshBend | undefined): b is MeshBend => !!b && (b.flutter > 0 || b.curl !== 0);

/** uBend = flutter, speed, waves, curl · uBendShape = angle, softness, hold (0/1), aspect · phase = per-piece 0..1 · amount as bendPoint. Drawn proportions, as bendPoint. */
export const BEND_GLSL = /* glsl */ `
uniform vec4 uBend;
uniform vec4 uBendShape;
uniform float uBendTime;
float vfxEnvelope(float x) { return uBendShape.z > 0.5 ? clamp(0.5 - x, 0.0, 1.0) : 1.0; }
float vfxBendAngle(float x, float from, float time, float phase, float amount) {
  return amount * (uBend.w * (x - from) + uBend.x * vfxEnvelope(x) * cos(6.2831853 * (uBend.z * x + time + phase)));
}
void vfxBend(inout vec3 p, inout vec3 n, float phase, float amount) {
  float dx = sin(uBendShape.x), dy = cos(uBendShape.x), aspect = uBendShape.w, y = p.y;
  float s = p.x * dx + y * dy, r = p.x * dy - y * dx;
  float halfS = 0.5 * (abs(dx) + abs(dy) * aspect), halfR = 0.5 * (abs(dy) + abs(dx) * aspect);
  float t = s / (2.0 * halfS), from = uBendShape.z > 0.5 ? 0.5 : 0.0;
  float time = uBendTime * uBend.y * (0.85 + 0.3 * fract(phase * 7.31));
  float along = from * 2.0 * halfS, up = 0.0, stepT = (t - from) / ${BEND_STEPS}.0;
  for (int i = 0; i < ${BEND_STEPS}; i++) {
    float a = vfxBendAngle(from + (float(i) + 0.5) * stepT, from, time, phase, amount);
    along += cos(a) * stepT * 2.0 * halfS; up += sin(a) * stepT * 2.0 * halfS;
  }
  float a = vfxBendAngle(t, from, time, phase, amount), ca = cos(a), sa = sin(a);
  float k = 6.2831853 * 0.8 / (2.0 * halfR), ripple = 0.16 * uBendShape.y * uBend.x * amount * vfxEnvelope(t) * halfR;
  float w = k * r + 6.2831853 * (0.63 * time + phase * 3.7) + 4.0 * t;
  float lift = p.z + ripple * sin(w), slope = ripple * k * cos(w);
  float outS = along - sa * lift, outN = up + ca * lift;
  float nS = n.x * dx + n.y * dy, nR = n.x * dy - n.y * dx - slope * n.z;
  float mS = ca * nS - sa * n.z, mZ = sa * nS + ca * n.z;
  p = vec3(outS * dx + r * dy, outS * dy - r * dx, outN);
  n = normalize(vec3(mS * dx + nR * dy, mS * dy - nR * dx, mZ));
}`;
