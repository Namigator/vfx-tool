// Force nodes (Gravity, Drag, NoiseForce, Attract, Vortex, PathFlow, GroundCollision) → simulation operators, in chain order.
// Gravity is world-space: the effect's scale applies to it, its rotation does not.
import type { CurveValue, Vec3 } from '../../model/types.ts';
import { TICKS_PER_SECOND } from '../../model/types.ts';
import type { ParticleOperator } from '../../runtime/particles.ts';
import { aimOffset, MAX_PATH_SAMPLES, resampleByArcLength, type Easing } from '../../runtime/paths.ts';
import { MAX_FLOW_POINTS } from '../../runtime/pathFlow.ts';
import { inverseTransformPoint, rotate, unit } from '../../runtime/rotate.ts';
import { EFFECT_TIME_NODES } from '../effectTime.ts';
import type { ExpandedNode } from '../expand.ts';
import { evalSignal, isTimeVarying, SignalError } from '../signals.ts';
import { trackData } from './followers.ts';
import type { ParticleContext } from './particleContext.ts';
import { pathsInto } from './pathInput.ts';
import { overPlaces, placeOf } from './places.ts';

/** Stands in for a force that could not be compiled; its error is already recorded, so the plan is never used. */
const NO_FORCE: ParticleOperator = { kind: 'drag', coefficient: 0 };

/** `tick`: when the emitter first emits; a PathFlow reads its path then. */
export function forceOperators(c: ParticleContext, forces: ExpandedNode[], tick: number): ParticleOperator[] {
  return forces.map(f => {
    if (f.node.type === 'PathFlow') return pathFlow(c, f, tick);
    const op = operatorOf(c, f);
    return f.node.type === 'GroundCollision' ? op : withStrength(op, strengthOf(c, f));
  });
}

function operatorOf(c: ParticleContext, f: ExpandedNode): ParticleOperator {
  const scale = c.transform.scale, num = (id: string) => c.num(f, id);
  c.noDrivenParams(f, ['particles', 'anchor', 'aim', 'strength']);
  switch (f.node.type) {
    case 'Drag': return { kind: 'drag', coefficient: num('coefficient') };
    case 'NoiseForce': return { kind: 'noise', mode: c.param(f, 'mode') as 'vector' | 'curl', amplitude: num('amplitude') * scale, frequency: num('frequency') / scale, evolution: num('evolution'), randomStreamId: f.node.randomStreamId };
    case 'GroundCollision': return { kind: 'ground', mode: c.param(f, 'mode') as 'kill' | 'slide' | 'bounce', restitution: num('restitution'), friction: num('friction'), maxBounces: num('maxBounces') };
    case 'Attract':
    case 'Vortex': return centredForce(c, f);
    default: { const a = c.param(f, 'acceleration') as Vec3; return { kind: 'gravity', acceleration: [a[0] * scale, a[1] * scale, a[2] * scale] }; }
  }
}

function pathFlow(c: ParticleContext, f: ExpandedNode, tick: number): ParticleOperator {
  const id = f.node.id;
  c.noDrivenParams(f, ['particles', 'paths']);
  if (c.into(id, 'paths').length !== 1) c.report('MISSING_REFERENCE', `PathFlow "${id}" needs exactly one connected path (paths input), e.g. a BezierPath or HelixPath.`, id);
  const paths = pathsInto(c, id, 'PathFlow', tick), samples = Math.max(2, Math.min(MAX_PATH_SAMPLES, Math.floor(MAX_FLOW_POINTS / Math.max(1, paths.length))));
  if (!paths.length) return NO_FORCE;
  return { kind: 'flow', paths: paths.map(p => (p.length === 2 ? p : resampleByArcLength(p, samples))), ticks: c.num(f, 'durationTicks'), easing: c.param(f, 'easing') as Easing };
}

function centredForce(c: ParticleContext, f: ExpandedNode): ParticleOperator {
  const { id, type } = f.node, scale = c.transform.scale, num = (p: string) => c.num(f, p);
  const at = placeOf(c, c.only(id, 'anchor'));
  if (!at) { c.report('MISSING_REFERENCE', `${type} "${id}" needs an enabled Anchor referencing an existing document anchor.`, id); return NO_FORCE; }
  const moving = at.tracks.length > 0, center = { center: [...(moving ? at.tracks[0].positions[0] : at.still!)] as Vec3, ...(moving ? { centers: at.tracks.map(trackData) } : {}) };
  if (type === 'Attract') return { kind: 'attract', ...center, acceleration: num('acceleration') * scale, softRadius: num('softRadius') * scale, killRadius: num('killRadius') * scale };

  const toward = placeOf(c, c.only(id, 'aim'));
  if (c.into(id, 'aim').length && !toward) { c.report('MISSING_REFERENCE', `Vortex "${id}" aim needs an enabled Anchor referencing an existing document anchor.`, id); return NO_FORCE; }
  const written = c.param(f, 'axis') as Vec3, local = (p: Vec3) => inverseTransformPoint(c.transform, p);
  const axisFrom = (a: Vec3, b: Vec3) => { const v = unit(aimOffset(written, local(a), local(b), true)); return v && rotate(c.transform.rotation, v); };
  const plain = unit(written);
  if (!plain) { c.report('INVALID_VALUE', 'Vortex axis must be nonzero.', id, 'axis'); return NO_FORCE; }
  const upright = rotate(c.transform.rotation, plain), axes = toward && overPlaces(at, toward, axisFrom, upright);
  const axis = axes?.[0].positions[0] ?? (toward && axisFrom(at.still!, toward.still!)) ?? upright;
  return { kind: 'vortex', ...center, axis: [...axis] as Vec3, ...(axes ? { axes } : {}), tangential: num('tangential') * scale, inward: num('inward') * scale, falloff: num('falloff') * scale };
}

/** Force Strength: one factor, or a gain per tick when a time signal drives it. */
type Strength = number | number[];

function strengthOf(c: ParticleContext, f: ExpandedNode): Strength {
  const e = c.into(f.node.id, 'strength'), link = e.length === 1 && e[0].source.kind === 'node' ? e[0].source : undefined;
  const src = link && c.nodes.get(link.nodeId);
  if (!src?.effectiveEnabled || (!EFFECT_TIME_NODES.has(src.node.type) && !isTimeVarying(c.signals, src.node.id))) return c.num(f, 'strength');
  if (src.node.type === 'EffectTimeCurve' && (c.param(src, 'curve') as CurveValue)?.domain !== 'effectSeconds') {
    c.report('DOMAIN_MISMATCH', `EffectTimeCurve "${src.node.id}" curve must use domain "effectSeconds".`, src.node.id, 'curve');
    return 1;
  }
  try {
    return Array.from({ length: c.doc.durationTicks + 1 }, (_, t) => Math.min(1, Math.max(0, evalSignal(c.signals, src.node.id, link!.port, t / TICKS_PER_SECOND))));
  } catch (e) {
    if (!(e instanceof SignalError)) throw e;
    c.report('INVALID_VALUE', e.message, e.nodeId, e.parameter);
    return 1;
  }
}

function withStrength(op: ParticleOperator, k: Strength): ParticleOperator {
  if (typeof k !== 'number') return { ...op, gain: k } as ParticleOperator;
  if (k === 1) return op;
  switch (op.kind) {
    case 'gravity': return { ...op, acceleration: [op.acceleration[0] * k, op.acceleration[1] * k, op.acceleration[2] * k] };
    case 'drag': return { ...op, coefficient: op.coefficient * k };
    case 'noise': return { ...op, amplitude: op.amplitude * k };
    case 'attract': return { ...op, acceleration: op.acceleration * k };
    case 'vortex': return { ...op, tangential: op.tangential * k, inward: op.inward * k };
    default: return op;
  }
}
