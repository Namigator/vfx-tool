// Path flow (runtime/pathFlow.ts) as keys for engines.
//   flowKeys(d)       the shared format's UeFlow, in metres relative to each particle's birthplace; undefined = no flow
//   flowAt(flow, t)   the carried distance at key time t
//   evenFlow(e)       for engines that only take a speed over normalized life (Unity, Godot): the emitter with one
//                     lifetime, and that speed
import type { Vec3 } from '../model/types.ts';
import { TICKS_PER_SECOND } from '../model/types.ts';
import type { ParticleEmitterDescriptor } from '../runtime/particles.ts';
import { flowOffset, type PathFlow } from '../runtime/pathFlow.ts';
import type { UeEmitter } from './unreal/types.ts';

/** Key times are 0..1 of `seconds`, or of each particle's own life when `seconds` is 0. */
export type FlowKeys = { seconds: number; keys: [t: number, offset: Vec3][] };

const SAMPLES = 128;
/** A key is left out when the line between its neighbours passes this close to it (metres). */
const TOLERANCE = 0.003;

export function flowKeys(d: ParticleEmitterDescriptor): FlowKeys | undefined {
  const flows = d.operators.filter((o): o is PathFlow => o.kind === 'flow');
  if (!flows.length || d.attachToSource) return undefined;
  const same = flows.every(f => f.ticks === flows[0].ticks), life = (d.lifetimeTicks.min + d.lifetimeTicks.max) / 2, whole = same && flows[0].ticks ? flows[0].ticks : life;
  const keys = Array.from({ length: SAMPLES + 1 }, (_, i): [number, Vec3] => {
    const at: Vec3 = [0, 0, 0];
    for (const f of flows) flowOffset(f, 0, (i / SAMPLES) * whole, life).forEach((v, k) => { at[k] += v; });
    return [i / SAMPLES, at];
  });
  return { seconds: same ? flows[0].ticks / TICKS_PER_SECOND : 0, keys: thin(keys) };
}

/** Drops keys a straight line between the kept ones already passes through (Douglas-Peucker over time). */
function thin(keys: [number, Vec3][]): [number, Vec3][] {
  if (keys.length < 3) return keys;
  const [t0, a] = keys[0], [t1, b] = keys[keys.length - 1];
  let worst = 0, at = 0;
  keys.forEach(([t, p], i) => { const u = (t - t0) / (t1 - t0), off = Math.hypot(...p.map((v, k) => v - a[k] - (b[k] - a[k]) * u)); if (off > worst) { worst = off; at = i; } });
  return worst <= TOLERANCE ? [keys[0], keys[keys.length - 1]] : [...thin(keys.slice(0, at + 1)).slice(0, -1), ...thin(keys.slice(at))];
}

export function flowAt(keys: readonly (readonly [number, readonly number[]])[], t: number): Vec3 {
  let i = 1;
  while (i < keys.length - 1 && keys[i][0] < t) i++;
  const [t0, a] = keys[i - 1], [t1, b] = keys[i], u = Math.min(1, Math.max(0, (t - t0) / (t1 - t0)));
  return [0, 1, 2].map(k => a[k] + (b[k] - a[k]) * u) as Vec3;
}

const SPEED_KEYS = 64;
export const EVEN_LIFE_MESSAGE = 'Particles carried along a path all live equally long here, so each one reaches the end (their lifetimes vary in the editor).';

/** Speed keys are cm/s at times 0..1 of the life; their trapezoid sum lands on the path's end. */
export function evenFlow(e: UeEmitter): { e: UeEmitter; speed?: [t: number, cmS: Vec3][]; evened: boolean } {
  if (!e.flow) return { e, evened: false };
  const evened = Math.abs(e.lifetimeSecMax - e.lifetimeSecMin) > 1e-3, life = evened ? (e.lifetimeSecMin + e.lifetimeSecMax) / 2 : e.lifetimeSecMax, h = 1 / SPEED_KEYS;
  const { seconds, keys } = e.flow, at = (i: number) => flowAt(keys, seconds ? (i * h * life) / seconds : i * h);
  const speed = Array.from({ length: SPEED_KEYS + 1 }, (_, i): [number, Vec3] => {
    const from = Math.max(0, i - 1), to = Math.min(SPEED_KEYS, i + 1), a = at(from), b = at(to);
    return [i * h, [0, 1, 2].map(k => (b[k] - a[k]) / ((to - from) * h * life)) as Vec3];
  });
  return { e: evened ? { ...e, lifetimeSecMin: life, lifetimeSecMax: life } : e, speed, evened };
}
