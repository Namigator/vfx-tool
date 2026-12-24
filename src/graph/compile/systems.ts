// Particle systems of the plan: compiled once per chain, however many renderers draw it.
import type { CurveValue, Vec3 } from '../../model/types.ts';
import { validateParticleDescriptor, type ParticleEmitterDescriptor } from '../../runtime/particles.ts';
import { scheduleEventRandomKey } from '../../runtime/random.ts';
import { spansOf, type Spanned } from '../../runtime/spans.ts';
import type { ExpandedNode } from '../expand.ts';
import { requiredWindow } from './events.ts';
import { trackFields } from './followers.ts';
import type { Chain, ParticleContext } from './particleContext.ts';
import type { Place } from './places.ts';
import { windowOf } from './windows.ts';

/** Validates a descriptor and adds it to the plan; false (with the errors recorded at `nodeId`) when it is not valid. */
export function addSystem(c: ParticleContext, systemId: string, d: ParticleEmitterDescriptor, nodeId: string): boolean {
  const keyed = c.options.descriptorTracks?.get(d.emitterId);
  const v = validateParticleDescriptor(keyed?.length && !d.animation ? { ...d, animation: structuredClone(keyed) } : d);
  if (v.ok) c.plan.systems.push({ id: systemId, descriptor: v.value });
  else c.errors.push(...v.errors.map(e => ({ ...e, nodeId })));
  return v.ok;
}

export function ensureSystem(c: ParticleContext, chain: Chain): void {
  if (c.plan.systems.some(s => s.id === chain.terminalId)) return;
  const before = c.errors.length, d = c.descriptorOf(chain, 0);
  if (c.errors.length === before) addSystem(c, chain.terminalId, d, chain.emitter.node.id);
}

/** When a renderer without particles of its own (sprite, prop, motion trail) is on screen; undefined = never. */
export type Shown = { schedule: ExpandedNode; window: Spanned; /** Length of each opening. */ ticks: number };
export function shownWindow(c: ParticleContext, n: ExpandedNode): Shown | undefined {
  const schedule = requiredWindow(c, n);
  if (!schedule) return undefined;
  const window = windowOf(c, schedule);
  return window && { schedule, window, ticks: Math.max(1, Math.min(c.num(schedule, 'durationTicks'), c.doc.durationTicks - window.startTick)) };
}

/** Such a renderer is one particle per opening, born when it appears and living until it goes; on a follower it is held to the path. */
export function heldParticle(c: ParticleContext, n: ExpandedNode, shown: Shown, { still, tracks }: Place, size: number): ParticleEmitterDescriptor {
  const opens = spansOf(shown.window), stream = shown.schedule.node.randomStreamId;
  // Overlapping openings: in place they overlap (one ring after another), but on a follower both would sit on the same moving point.
  const ticks = tracks.length ? Math.min(shown.ticks, ...opens.slice(1).map((o, i) => o.startTick - opens[i].startTick)) : shown.ticks;
  return {
    documentSeed: c.doc.seed, durationTicks: c.doc.durationTicks, emitterId: n.node.id, randomStreamId: n.node.randomStreamId, shape: 'point',
    sourcePosition: [...(tracks[0]?.positions[0] ?? still!)] as Vec3, initialVelocity: { kind: 'vector', value: [0, 0, 0] },
    bursts: opens.map((o, i) => ({ tick: o.startTick, eventRandomKey: scheduleEventRandomKey(stream, o.startTick, i), count: 1 })),
    lifetimeTicks: { min: ticks, max: ticks }, size: { min: size, max: size }, operators: [],
    ...(tracks.length ? { ...trackFields(tracks), attachToSource: true } : {}),
  };
}

export const flatCurve = (): CurveValue => ({ domain: 'normalized', interpolation: 'linear', keys: [{ x: 0, y: 1 }, { x: 1, y: 1 }] });
