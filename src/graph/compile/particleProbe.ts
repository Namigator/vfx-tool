// What the path compiler asks the particle compiler: where another system's particles are at a tick (ParticlePaths draws
// lines to them), and where a PathFollower is (paths hung on a moving point).
// In: document, the node asked about, tick. Out: the answer, or compile errors, or why the simulation failed.
import type { ValidationResult } from '../../model/types.ts';
import { ParticleSimulation, type ParticleEmitterDescriptor, type ParticleState } from '../../runtime/particles.ts';
import type { ParticlePreviewPlan } from '../particlePlan.ts';
import { sameInputText } from '../prepare.ts';
import { compileFollower, compileParticlePreview } from '../toParticles.ts';
import type { Track } from './particleContext.ts';

/** One answer per node per document object (while its JSON is unchanged): the path compile runs every tick, these answers never differ. */
function perDocument<T>(compile: (input: unknown, nodeId: string) => T): (input: unknown, nodeId: string) => T {
  const known = new WeakMap<object, { text: string; byNode: Map<string, T> }>();
  return (input, nodeId) => {
    const text = typeof input === 'object' && input !== null ? sameInputText(input) : undefined;
    if (text === undefined) return compile(input, nodeId);
    let entry = known.get(input as object);
    if (!entry || entry.text !== text) known.set(input as object, entry = { text, byNode: new Map() });
    let r = entry.byNode.get(nodeId);
    if (!r) entry.byNode.set(nodeId, r = compile(input, nodeId));
    return r;
  };
}

export const particleSystemOf: (input: unknown, nodeId: string) => ValidationResult<ParticlePreviewPlan> =
  perDocument((input, nodeId) => compileParticlePreview(input, { audioHandled: true, ribbonsHandled: true, probeParticles: nodeId }));

/** World positions per tick of every path a PathFollower walks. */
export const followerOf: (input: unknown, nodeId: string) => ValidationResult<Track[]> = perDocument((input, nodeId) => compileFollower(input, nodeId));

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
