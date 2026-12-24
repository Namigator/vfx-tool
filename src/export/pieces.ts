// The motion and look of every 3D object of one mesh layer, baked from the editor's own simulation for engine exports.
// In: a mesh layer and the particle system it draws. Out: one track per piece (editor metres and axes) holding what the
// preview draws at those ticks; the engine players blend between frames. Rotation: runtime/meshPose.ts.
import { spriteCellBlend } from '../assets/spriteLibrary.ts';
import { colorTrackValue, trackValue } from '../graph/keyframes.ts';
import type { MeshLayer } from '../graph/particlePlan.ts';
import { applyGrade, hueRotate } from '../graph/recolor.ts';
import { linearOf } from '../graph/pathColor.ts';
import type { ColorValue, Vec3 } from '../model/types.ts';
import { compileLifeCurve, compileLifeGradient, lifeFraction, sampleLifeCurve, sampleLifeGradient, type LifeGradientSampler } from '../render/billboardLife.ts';
import { tintStateOf, tintTarget } from '../render/pathTintState.ts';
import { spinAverage } from '../render/spinAverage.ts';
import { framesOf, meshQuat, pieceHash, qBlend, type Quat } from '../runtime/meshPose.ts';
import { ParticleSimulation, PARTICLE_DT, type ParticleEmitterDescriptor, type ParticleState } from '../runtime/particles.ts';
import { rotate } from '../runtime/rotate.ts';
import { dissolveFade } from './dissolveFade.ts';

export type PieceFrame = {
  tick: number;
  /** World place of the mesh's own origin, and its rotation. */
  pos: Vec3; rot: Quat;
  /** Metres per mesh unit across; the length is this × the layer's scaleY. */
  size: number;
  /** Tint, sRGB 0..1 (above 1 where colour variation brightens white), and opacity 0..1. */
  color: Vec3; alpha: number;
  /** Cell of the picture sheet. */
  cell: number;
  /** Share of the layer's bend that shows, 0..1. */
  bent: number;
};
export type Piece = { birthTick: number; deathTick: number; hash: number; frames: PieceFrame[] };

const linToSrgb = (l: number) => (l <= 0.0031308 ? l * 12.92 : 1.055 * l ** (1 / 2.4) - 0.055);
const hexOf = (rgb: readonly number[]) => `#${rgb.map(x => Math.round(Math.min(1, Math.max(0, x)) * 255).toString(16).toUpperCase().padStart(2, '0')).join('')}`;

/** The layer with its keyframed knobs at `tick`. */
function layerAt(layer: MeshLayer, tick: number): MeshLayer {
  const a = layer.animation;
  if (!a) return layer;
  const copy = structuredClone(layer) as MeshLayer & Record<string, unknown>;
  const put = (path: (string | number)[], value: unknown) => {
    let o: Record<string, unknown> = copy;
    for (const k of path.slice(0, -1)) { o = o?.[k as string] as Record<string, unknown>; if (!o) return; }
    o[path[path.length - 1] as string] = value;
  };
  for (const t of a.numbers) put(t.path, trackValue(t.keys, tick));
  for (const t of a.colors) put(t.path, colorTrackValue(t.keys, tick));
  return copy;
}

/** Is `m`, between `a` and `b`, within reach of the blend a player makes from a to b? */
function blendsTo(a: PieceFrame, m: PieceFrame, b: PieceFrame): boolean {
  if (a.cell !== m.cell || m.cell !== b.cell) return false;
  const f = (m.tick - a.tick) / (b.tick - a.tick), off = (x: number, y: number, z: number) => Math.abs(x + (z - x) * f - y);
  for (let i = 0; i < 3; i++) if (off(a.pos[i], m.pos[i], b.pos[i]) > 0.006 || off(a.color[i], m.color[i], b.color[i]) > 0.012) return false;
  if (off(a.size, m.size, b.size) > 0.004 + 0.02 * m.size || off(a.alpha, m.alpha, b.alpha) > 0.015 || off(a.bent, m.bent, b.bent) > 0.015) return false;
  const sign = a.rot[0] * b.rot[0] + a.rot[1] * b.rot[1] + a.rot[2] * b.rot[2] + a.rot[3] * b.rot[3] < 0 ? -1 : 1, q = a.rot.map((x, i) => x + (sign * b.rot[i] - x) * f), n = Math.hypot(q[0], q[1], q[2], q[3]) || 1;
  return Math.abs(q[0] * m.rot[0] + q[1] * m.rot[1] + q[2] * m.rot[2] + q[3] * m.rot[3]) / n > 0.9999; // about 1.6 degrees
}

/** What a player shows at `tick`: the blend of the frames around it. */
export function pieceAt(frames: readonly PieceFrame[], tick: number): PieceFrame {
  let i = 0;
  while (i + 2 < frames.length && frames[i + 1].tick <= tick) i++;
  const a = frames[i], b = frames[Math.min(i + 1, frames.length - 1)], u = Math.min(1, Math.max(0, (tick - a.tick) / Math.max(0.001, b.tick - a.tick))), mix = (x: number, y: number) => x + (y - x) * u;
  const mix3 = (x: Vec3, y: Vec3): Vec3 => [mix(x[0], y[0]), mix(x[1], y[1]), mix(x[2], y[2])];
  return { tick, pos: mix3(a.pos, b.pos), rot: qBlend(a.rot, b.rot, u), size: mix(a.size, b.size), color: mix3(a.color, b.color), alpha: mix(a.alpha, b.alpha), cell: a.cell, bent: mix(a.bent, b.bent) };
}

/** Smooth motion needs fewer frames: drops those the blend of their kept neighbours reproduces. */
export function thinFrames<T>(frames: T[], blends: (a: T, m: T, b: T) => boolean): T[] {
  if (frames.length < 3) return frames;
  const kept = [frames[0]];
  let i = 1;
  while (i < frames.length) {
    let j = i;
    while (j + 1 < frames.length && frames.slice(i, j + 1).every(m => blends(kept[kept.length - 1], m, frames[j + 1]))) j++;
    kept.push(frames[j]);
    i = j + 1;
  }
  return kept;
}

/** One frame every `step` ticks of each piece's life plus its last moment; `hue` (greyTextured) is multiplied into the colour before grading. */
export function bakePieces(layer: MeshLayer, d: ParticleEmitterDescriptor, duration: number, step = 2, hue?: ColorValue): Piece[] | { error: string } {
  const created = ParticleSimulation.create(d);
  if (!created.ok) return { error: created.errors[0]?.message ?? 'invalid particle descriptor' };
  const sim = created.value, end = Math.min(duration, d.durationTicks), size = compileLifeCurve(layer.sizeOverLife), fade = layer.opacityOverLife && compileLifeCurve(layer.opacityOverLife), bent = layer.bendOverLife && compileLifeCurve(layer.bendOverLife);
  const frames = framesOf(layer, d), tint = tintStateOf(layer.color, layer.pathTint).tint, sheetHue = hue && linearOf(hue), variation = layer.surface?.variation ?? 0, out = [0, 0, 0, 0];
  const looks = new Map<number, { layer: MeshLayer; base: Vec3; life: LifeGradientSampler }>();
  const lookAt = (tick: number) => {
    const key = layer.animation ? tick : 0;
    let l = looks.get(key);
    if (!l) { const now = layerAt(layer, tick); l = { layer: now, base: linearOf(now.color), life: compileLifeGradient(now.colorOverLife) }; looks.set(key, l); }
    return l;
  };

  function frameOf(pt: ParticleState, tick: number, alpha: number): PieceFrame {
    const now = lookAt(tick), u = lifeFraction(pt.ageTicks, pt.lifetimeTicks, alpha), h = pieceHash(pt), dt = alpha * PARTICLE_DT;
    let rot = meshQuat(layer, pt, tick + alpha, spinAverage(layer.spinOverLife, u), frames);
    if (rot[3] < 0) rot = [-rot[0], -rot[1], -rot[2], -rot[3]];
    const k = pt.size * layer.scale * sampleLifeCurve(size, u), ahead = layer.shiftY ? rotate(rot, [0, layer.shiftY * k * (layer.scaleY ?? 1), 0]) : [0, 0, 0];
    const pos: Vec3 = [0, 1, 2].map(i => pt.position[i] + pt.velocity[i] * dt + ahead[i]) as Vec3;
    sampleLifeGradient(now.life, u, out);
    const own: Vec3 = [now.base[0] * out[0], now.base[1] * out[1], now.base[2] * out[2]];
    let c = tint && layer.pathTint ? tintTarget(own, tint, layer.pathTint, pt.track ?? 0, tick + alpha, Math.max(out[0], out[1], out[2])) : own;
    if (sheetHue) c = [c[0] * sheetHue[0], c[1] * sheetHue[1], c[2] * sheetHue[2]];
    if (layer.grade || layer.hueShift) c = linearOf(hueRotate(applyGrade({ srgb: hexOf(c.map(linToSrgb)), alpha: 1 }, layer.grade), layer.hueShift ?? 0));
    const shade = 1 + variation * 0.4 * ((((h >>> 3) & 255) / 255) * 2 - 1), warm = variation * 0.12 * ((((h >>> 11) & 255) / 255) * 2 - 1);
    const a = now.layer.opacity * now.layer.color.alpha * out[3] * (fade ? sampleLifeCurve(fade, u) : 1) * dissolveFade(layer.dissolve, u), sp = layer.sprite;
    return {
      tick: tick + alpha, pos, rot, size: k, color: [c[0] * shade * (1 + warm), c[1] * shade, c[2] * shade * (1 - warm)].map(x => linToSrgb(Math.max(0, x))) as Vec3, alpha: Math.min(1, Math.max(0, a)),
      cell: sp ? spriteCellBlend(sp.sheet, sp.mode, sp.fps, u, (pt.ageTicks + alpha) * PARTICLE_DT, h / 4294967296, sp.randomStart, sp.variant, sp.loop !== false).cell : 0,
      bent: bent ? sampleLifeCurve(bent, u) : 1,
    };
  }

  const live = new Map<string, { birth: number; frames: PieceFrame[]; last: ParticleState; lastTick: number }>(), pieces: Piece[] = [];
  const close = (id: string) => {
    const e = live.get(id)!;
    live.delete(id);
    e.frames.push(frameOf(e.last, e.lastTick, 1));
    pieces.push({ birthTick: e.birth, deathTick: e.lastTick + 1, hash: pieceHash(e.last), frames: thinFrames(e.frames, blendsTo) });
  };
  for (;;) {
    const tick = sim.tick, seen = new Set<string>();
    if (tick < end) for (const pt of sim.snapshot().particles) {
      seen.add(pt.id);
      let e = live.get(pt.id);
      if (!e) { e = { birth: tick, frames: [], last: pt, lastTick: tick }; live.set(pt.id, e); }
      e.last = pt; e.lastTick = tick;
      if ((tick - e.birth) % step === 0) e.frames.push(frameOf(pt, tick, 0));
    }
    for (const id of [...live.keys()]) if (!seen.has(id)) close(id);
    if (tick >= end) break;
    const r = sim.step();
    if (!r.ok) return { error: r.errors[0]?.message ?? 'particle simulation failed' };
  }
  return pieces.sort((a, b) => a.birthTick - b.birthTick);
}
