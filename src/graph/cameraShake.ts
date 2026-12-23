// One formula for CameraImpulse, for the preview, the media render and the engine exports.
import type { PresentationPlan } from './toParticles.ts';
import { valueNoise4 } from '../runtime/noise.ts';
import { PARTICLE_DT } from '../runtime/particles.ts';

export type Shake = { x: number; y: number; z: number; roll: number };
/** Camera offset (metres, world axes) and roll (radians) at a fractional tick; null while nothing shakes. */
export function cameraShakeAt(impulses: PresentationPlan['impulses'], tick: number): Shake | null {
  let out: Shake | null = null;
  for (const i of impulses) {
    const u = (tick - i.tick) / i.durationTicks;
    if (u < 0 || u >= 1) continue;
    const k = (1 - u) * (1 - u), ts = tick * PARTICLE_DT * 40;
    out ??= { x: 0, y: 0, z: 0, roll: 0 };
    out.x += valueNoise4(i.seed, ts, 0.1, 0.2, 0) * i.translation * k;
    out.y += valueNoise4(i.seed + 1, ts, 0.3, 0.4, 0) * i.translation * k;
    out.z += valueNoise4(i.seed + 2, ts, 0.5, 0.6, 0) * i.translation * k;
    out.roll += valueNoise4(i.seed + 3, ts, 0.7, 0.8, 0) * i.rotation * k;
  }
  return out;
}

/** Per-tick shake for engine exports: the first sampled tick and one [x, y, z, roll] per tick, ending at rest. */
export type ShakeTrack = { tick: number; frames: [number, number, number, number][] };
export function shakeTracks(impulses: PresentationPlan['impulses'], duration: number): ShakeTrack[] {
  const r = (v: number) => Math.round(v * 10000) / 10000, out: ShakeTrack[] = [];
  let open: ShakeTrack | null = null;
  for (let t = 0; t <= duration; t++) {
    const s = cameraShakeAt(impulses, t);
    if (s) { if (!open) { open = { tick: t, frames: [] }; out.push(open); } open.frames.push([r(s.x), r(s.y), r(s.z), r(s.roll)]); }
    else if (open) { open.frames.push([0, 0, 0, 0]); open = null; }
  }
  open?.frames.push([0, 0, 0, 0]);
  return out;
}
