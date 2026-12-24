// An Emitter's trigger input → bursts at ticks. Triggers can be Schedule cues, PathFollower arrivals, or events of
// another particle system (05 child emission), which is compiled and simulated once to find them.
// Every burst needs its own random key: the key decides the pattern, so two equal keys would draw identical particles.
import type { Vec3 } from '../../model/types.ts';
import { collectParticleEvents, DEFAULT_MAX_BURST_EVENTS, type ParticleBurst } from '../../runtime/particles.ts';
import { particleEventRandomKey, sampleUnit, scheduleEventRandomKey } from '../../runtime/random.ts';
import type { ExpandedNode } from '../expand.ts';
import { trackValue } from '../keyframes.ts';
import { chainFrom } from './chain.ts';
import { enabledSchedule, triggersOf, type RoutedEvent } from './events.ts';
import { followerTracks } from './followers.ts';
import type { ParticleContext } from './particleContext.ts';

/** Deepest emitter-triggers-emitter nesting. */
const MAX_CHILD_DEPTH = 4;

/** `depth`: how many emitters deep the child emission already is. */
export function burstsOf(c: ParticleContext, em: ExpandedNode, depth: number): ParticleBurst[] {
  const out: ParticleBurst[] = [], seen = new Set<string>();
  const add = (b: ParticleBurst) => {
    if (b.tick >= c.doc.durationTicks || seen.has(b.eventRandomKey)) return;
    seen.add(b.eventRandomKey);
    out.push(b);
  };
  for (const e of triggersOf(c, em.node.id)) {
    if (e.node.node.type === 'PathFollower') arrivalBursts(c, em, e).forEach(add);
    else if (isParticleEvent(e.node)) childBursts(c, em, e, depth).forEach(add);
    else scheduleBursts(c, em, e, seen, out);
  }
  return out;
}

export const isParticleEvent = (n: ExpandedNode) => n.node.type === 'ParticleEvents' || n.node.type === 'GroundCollision';

function scheduleBursts(c: ParticleContext, em: ExpandedNode, e: RoutedEvent, seen: Set<string>, out: ParticleBurst[]): void {
  const s = enabledSchedule(c, e.node, e.consumer, 'trigger');
  if (!s) return;
  const count = c.num(em, 'burst'), length = c.num(s, 'durationTicks'), repeat = c.param(s, 'mode') === 'repeat';
  const repeats = repeat ? c.num(s, 'repeatCount') : 1, interval = repeat ? c.num(s, 'repeatIntervalTicks') : 0;
  let k = 0; // Counts across every re-fire of a triggered Schedule.
  for (const start of c.startsOf(s)) {
    for (let r = 0; r < repeats; r++, k++) {
      const tick = start + r * interval + (e.port === 'end' ? length : 0) + e.delay;
      if (tick >= c.doc.durationTicks) break;
      const key = scheduleEventRandomKey(s.node.randomStreamId, tick, k);
      if (seen.has(key)) { c.report('DUPLICATE_ID', `Schedule "${s.node.id}" event at tick ${tick} reaches Emitter "${em.node.id}" more than once; distinct event IDs are not implemented yet.`, em.node.id); continue; }
      seen.add(key);
      if (count > 0) out.push({ tick, eventRandomKey: key, count });
    }
  }
}

/** One burst per path and flight, each at its own arrival tick and place. */
function arrivalBursts(c: ParticleContext, em: ExpandedNode, e: RoutedEvent): ParticleBurst[] {
  const arrivals = followerTracks(c, e.node), count = c.num(em, 'burst');
  if (count <= 0) return [];
  const atEvent = c.param(em, 'useEventPosition') === true;
  // An emitter riding the same follower bursts from the arriving path's source only.
  const anchor = c.only(em.node.id, 'anchor'), rides = arrivals.length > 1 && anchor !== undefined && c.anchors.riders(anchor)[0] === e.node;
  return arrivals.flatMap((t, i) => t.flights.map(({ arrivalTick, arrivalPos }) => {
    const tick = arrivalTick + e.delay, stream = e.node.node.randomStreamId;
    const key = JSON.stringify(arrivals.length > 1 ? ['arrival', stream, tick, i] : ['arrival', stream, tick]);
    return { tick, eventRandomKey: key, count, ...(atEvent ? { position: [...arrivalPos] as Vec3 } : rides ? { track: i } : {}) };
  }));
}

/** Keyframed knobs: a parameter's own keys, read at each event's tick instead of once. */
const keysOf = (c: ParticleContext, n: ExpandedNode, id: string) => c.options.nodeParamTracks?.get(`${n.node.id}|${id}`);

function childBursts(c: ParticleContext, em: ExpandedNode, e: RoutedEvent, depth: number): ParticleBurst[] {
  const src = e.node, id = src.node.id;
  if (!src.effectiveEnabled) return [];
  if (depth > MAX_CHILD_DEPTH) return c.fail('GRAPH_CYCLE', `Particle event chain into "${em.node.id}" is nested deeper than 4 levels.`, em.node.id);
  c.noDrivenParams(src, ['particles']);
  let start = src;
  if (src.node.type === 'ParticleEvents') {
    const up = c.into(id, 'particles');
    if (up.length > 1) return c.fail('MULTIPLE_DRIVERS', `ParticleEvents "${id}" resolves to ${up.length} particle sources.`, id);
    if (!up.length) return [];
    start = c.sourceNode(up[0].source, id, 'particles');
  }
  const chain = chainFrom(c, start, id);
  if (!chain) return [];
  const before = c.errors.length, parent = c.descriptorOf(chain, depth + 1);
  if (c.errors.length !== before) return [];
  const collected = collectParticleEvents(parent);
  if (!collected.ok) { c.errors.push(...collected.errors.map(x => ({ ...x, nodeId: id }))); return []; }

  const kind = src.node.type === 'GroundCollision' ? 'collision' : e.port;
  let events = collected.value.filter(x => x.kind === kind && x.tick < c.doc.durationTicks);
  const keyOf = (x: typeof events[number]) => particleEventRandomKey(x.parentRandomKey, x.kind, x.ordinal);
  if (src.node.type === 'ParticleEvents') {
    const chance = c.num(src, 'probability'), chanceKeys = keysOf(c, src, 'probability');
    if (chance < 1 || chanceKeys) {
      events = events.filter(x => sampleUnit({ documentSeed: c.doc.seed, randomStreamId: src.node.randomStreamId, eventRandomKey: keyOf(x), entityOrdinal: 0, propertyKey: 'probability', sampleOrdinal: 0 }) < (chanceKeys ? trackValue(chanceKeys, x.tick) : chance));
    }
    events = events.slice(0, c.num(src, 'maxEvents'));
  } else if (events.length > DEFAULT_MAX_BURST_EVENTS) {
    c.report('BUDGET_EXCEEDED', `GroundCollision "${id}" produces ${events.length} collision events; the limit is ${DEFAULT_MAX_BURST_EVENTS}. Route them through ParticleEvents-style thinning (lower rate or kill mode) — nothing is silently dropped.`, id);
    return [];
  }

  const count = c.num(em, 'burst'), countKeys = keysOf(c, em, 'burst');
  if (count <= 0 && !countKeys) return [];
  const atEvent = c.param(em, 'useEventPosition') === true, inherit = c.num(em, 'inheritVelocity');
  return events.map(x => ({
    tick: x.tick + e.delay, eventRandomKey: e.delay ? `${keyOf(x)}+${e.delay}` : keyOf(x),
    count: countKeys ? Math.max(0, Math.round(trackValue(countKeys, x.tick))) : count,
    ...(atEvent ? { position: [x.position[0], Math.max(0, x.position[1]), x.position[2]] as Vec3 } : {}),
    ...(inherit > 0 ? { addVelocity: [x.velocity[0] * inherit, x.velocity[1] * inherit, x.velocity[2] * inherit] as Vec3 } : {}),
  }));
}
