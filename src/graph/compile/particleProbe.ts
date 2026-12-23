// Where another particle system's particles are at a tick (ParticlePaths draws lines to them).
// In: document, the node its chain ends at, tick. Out: the live particles, or compile errors, or why the simulation failed.
import type { ValidationResult } from '../../model/types.ts';
import { ParticleSimulation, type ParticleEmitterDescriptor, type ParticleState } from '../../runtime/particles.ts';
import type { ParticlePreviewPlan } from '../particlePlan.ts';
import { sameInputText } from '../prepare.ts';
import { compileParticlePreview } from '../toParticles.ts';

type Compiled = ValidationResult<ParticlePreviewPlan>;

/** Compiled systems per document object (while its JSON is unchanged): the path compile runs every tick, this result never differs. */
const compiled = new WeakMap<object, { text: string; byNode: Map<string, Compiled> }>();

export function particleSystemOf(input: unknown, nodeId: string): Compiled {
  const compile = () => compileParticlePreview(input, { audioHandled: true, ribbonsHandled: true, probeParticles: nodeId });
  const text = typeof input === 'object' && input !== null ? sameInputText(input) : undefined;
  if (text === undefined) return compile();
  let entry = compiled.get(input as object);
  if (!entry || entry.text !== text) compiled.set(input as object, entry = { text, byNode: new Map() });
  let r = entry.byNode.get(nodeId);
  if (!r) entry.byNode.set(nodeId, r = compile());
  return r;
}

const CHECKPOINT_TICKS = 30, CACHED_SIMULATIONS = 16;
/** Untouched simulation states every CHECKPOINT_TICKS, so a per-tick compile does not replay the system from tick 0. */
const checkpoints = new Map<string, ParticleSimulation[]>();

/** The particles alive at `tick`, or an error text. */
export function particlesAt(d: ParticleEmitterDescriptor, tick: number): ParticleState[] | string {
  const key = JSON.stringify(d);
  let saved = checkpoints.get(key);
  if (!saved) {
    const first = ParticleSimulation.create(d);
    if (!first.ok) return first.errors.map(e => e.message).join(' ');
    checkpoints.set(key, saved = [first.value]);
    if (checkpoints.size > CACHED_SIMULATIONS) checkpoints.delete(checkpoints.keys().next().value as string);
  }
  const end = Math.min(tick, d.durationTicks);
  let nearest = saved[0];
  for (const s of saved) if (s.tick <= end && s.tick > nearest.tick) nearest = s;
  const sim = nearest.clone();
  while (sim.tick < end) {
    const r = sim.step();
    if (!r.ok) return r.errors.map(e => e.message).join(' ');
    if (sim.tick % CHECKPOINT_TICKS === 0 && !saved.some(s => s.tick === sim.tick)) saved.push(sim.clone());
  }
  return sim.snapshot().particles;
}
