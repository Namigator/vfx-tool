// Particles born from another particle can keep part of its speed (Emitter "Inherit velocity"). The engines launch every
// particle of an emitter from one direction, cone and speed range, so that range is fitted to the launches the editor makes.
import { ParticleSimulation, type ParticleEmitterDescriptor } from '../runtime/particles.ts';
import type { Vec3 } from '../model/types.ts';

export const INHERITED_MESSAGE = 'Speed inherited from the parent particle is exported as one launch direction, spread and speed range for the whole emitter (the editor gives each particle its own parent\'s speed).';

const len = (v: readonly number[]) => Math.hypot(v[0], v[1], v[2]);
const mean = (list: readonly number[]) => list.reduce((a, b) => a + b, 0) / list.length;

/** `d` with its inherited speeds folded into the launch; `undefined` when it inherits none. Not for simulating or baking. */
export function inheritedLaunch(d: ParticleEmitterDescriptor): ParticleEmitterDescriptor | undefined {
  if (!d.emission || d.emission.shape === 'path' || !d.bursts.some(b => b.addVelocity)) return undefined;
  const launches: Vec3[] = [], seen = new Set<string>();
  const made = ParticleSimulation.create({ ...d, rate: undefined, operators: [], animation: undefined });
  if (!made.ok) return undefined;
  const sim = made.value;
  for (let t = 0; t <= d.durationTicks; t++) {
    for (const p of sim.snapshot().particles) if (!seen.has(p.id)) { seen.add(p.id); launches.push([...p.velocity]); }
    if (!sim.step().ok) break;
  }
  const sum = launches.reduce<Vec3>((a, v) => [a[0] + v[0], a[1] + v[1], a[2] + v[2]], [0, 0, 0]), total = len(sum);
  if (!launches.length || total < 1e-6) return undefined;
  const axis: Vec3 = [sum[0] / total, sum[1] / total, sum[2] / total], speeds = launches.map(len);
  // Same average direction and same average / spread of speed as the launches: a cone's mean cosine is (1 + cos angle) / 2,
  // an even range from min to max deviates by its half width / sqrt(3).
  const cos = mean(launches.map((v, i) => (speeds[i] > 0 ? (v[0] * axis[0] + v[1] * axis[1] + v[2] * axis[2]) / speeds[i] : 1)));
  const speed = mean(speeds), half = Math.sqrt(3 * mean(speeds.map(s => (s - speed) ** 2)));
  return { ...d, shape: 'cone', bursts: d.bursts.map(({ addVelocity: _, ...b }) => b),
    emission: { ...d.emission, shape: 'cone', axis, coneAngle: Math.acos(Math.max(-1, Math.min(1, 2 * cos - 1))), speed: { min: Math.max(0, speed - half), max: speed + half } } };
}
