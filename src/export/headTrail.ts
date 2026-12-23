// The trail behind one moving head (projectile streak, sword slash) as ribbon frames, for engines that draw baked ribbons
// (Unity, Godot): each tick the path is the head's track over the last lifetimeSec, oldest tail first. The head lives from
// its first burst for lifetimeSecMax; after it dies the rest of the trail drains away. Trails left by many free particles
// have no track and return null.
import { trackValue } from '../graph/keyframes.ts';
import type { UeFloatKey, UeParticleTrail, UeRibbon, Vec3Width } from './unreal/types.ts';

/** Linear interpolation of float keys at t (clamped to the end keys; 1 when there are none). */
function keyAt(keys: UeFloatKey[], t: number): number {
  if (!keys.length) return 1;
  if (t <= keys[0].t) return keys[0].v;
  for (let i = 1; i < keys.length; i++) if (t <= keys[i].t) { const a = keys[i - 1], b = keys[i]; return a.v + (b.v - a.v) * ((t - a.t) / Math.max(1e-6, b.t - a.t)); }
  return keys[keys.length - 1].v;
}

export function headTrailRibbon(tr: UeParticleTrail, durationTicks: number): UeRibbon | null {
  const track = tr.emitter.sourceTrack ?? [];
  if (track.length < 2) return null;
  const at = (tick: number): readonly number[] => {
    if (tick <= track[0][0]) return track[0][1];
    for (let i = 1; i < track.length; i++) if (tick <= track[i][0]) {
      const [t0, a] = track[i - 1], [t1, b] = track[i], f = (tick - t0) / Math.max(1, t1 - t0);
      return [0, 1, 2].map(k => a[k] + (b[k] - a[k]) * f);
    }
    return track[track.length - 1][1];
  };
  const { bursts, lifetimeSecMax } = tr.emitter;
  const born = bursts.length ? Math.min(...bursts.map(b => b.tick)) : track[0][0];
  const dies = bursts.length ? born + Math.round(lifetimeSecMax * 60) : durationTicks;
  const history = Math.max(1, Math.round(tr.lifetimeSec * 60));
  const step = Math.max(1, Math.ceil(history / Math.max(2, tr.maxPoints)));
  const alpha = Math.min(1, Math.max(...tr.opacityOverTrail.map(k => k.v), 0) || 1);
  const frames: UeRibbon['frames'] = [];
  for (let tick = born; tick <= Math.min(durationTicks, dies + history + 1); tick++) {
    const from = Math.max(born, tick - history), to = Math.min(tick, dies), all: (readonly number[])[] = [];
    for (let k = from; k <= to; k += step) all.push(at(k));
    if (to > from && (to - from) % step) all.push(at(to));
    const pts = all.filter((p, i) => i === 0 || Math.hypot(p[0] - all[i - 1][0], p[1] - all[i - 1][1], p[2] - all[i - 1][2]) > 0.01);
    const points = pts.length < 2 ? [] : pts.map((p, i): Vec3Width => [p[0], p[1], p[2], tr.widthCm * keyAt(tr.widthOverTrail, i / (pts.length - 1))]);
    frames.push({ tick, points, paths: points.length ? [{ points, alpha: alpha * (tr.gain ? trackValue(tr.gain, tick) : 1) }] : [] });
  }
  const c = tr.colorOverTrail[tr.colorOverTrail.length - 1] ?? { r: 1, g: 1, b: 1 };
  return {
    name: tr.name, ...(tr.order !== undefined ? { order: tr.order } : {}), color: { t: 0, r: c.r, g: c.g, b: c.b, a: 1 }, blend: tr.blend, emission: tr.emission ?? 0, widthCm: tr.widthCm,
    ...(tr.textureFile ? { textureFile: tr.textureFile } : { softness: 1 }), endFade: Math.min(0.5, tr.endFade), keepHead: true, frames,
  };
}
