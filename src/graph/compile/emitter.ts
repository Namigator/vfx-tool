// One particle chain (Emitter + InitialProperties + forces) → the descriptor the simulation runs, in world space.
import type { CurveValue, Vec3 } from '../../model/types.ts';
import { TICKS_PER_SECOND } from '../../model/types.ts';
import type { ParticleBurst, ParticleEmitterDescriptor, ParticleRate } from '../../runtime/particles.ts';
import { rotate, transformPoint } from '../../runtime/rotate.ts';
import { lifeCurveError } from '../../render/billboardLife.ts';
import type { ExpandedNode } from '../expand.ts';
import { DEFAULT_PREVIEW_SIZE } from '../particlePlan.ts';
import { compilePathPreview } from '../toPaths.ts';
import { burstsOf, isParticleEvent } from './bursts.ts';
import { enabledSchedule, triggersOf } from './events.ts';
import { trackFields, tracksOf } from './followers.ts';
import { forceOperators } from './forces.ts';
import type { Chain, ParticleContext } from './particleContext.ts';

export function emitterDescriptor(c: ParticleContext, chain: Chain, depth: number): ParticleEmitterDescriptor {
  const em = chain.emitter, id = em.node.id, scale = c.transform.scale;
  const shape = c.param(em, 'shape') as string;
  checkInputs(c, chain, shape);

  const anchor = c.only(id, 'anchor'), triggers = triggersOf(c, id), tracks = tracksOf(c, anchor);
  const still = anchor && !tracks.length ? c.staticAnchor(anchor) : undefined;
  // Particle events and arrivals bring their own position; a Schedule cue does not.
  const positioned = triggers.length > 0 && c.into(id, 'window').length === 0 && c.param(em, 'useEventPosition') === true
    && triggers.every(t => isParticleEvent(t.node) || t.node.node.type === 'PathFollower');
  if (!tracks.length && !still && !positioned && shape !== 'path') {
    c.report('MISSING_REFERENCE', 'Emitter needs an enabled Anchor (or OffsetAnchor) referencing an existing document anchor on its anchor input (Schedule events carry no position; particle events do when Use event position is on).', id);
  }

  const bursts = burstsOf(c, em, depth), rate = rateOf(c, em), operators = forceOperators(c, chain.forces);
  const source = transformPoint(c.transform, still ?? [0, 0, 0]);
  const speed = { min: c.num(em, 'speedMin') * scale, max: c.num(em, 'speedMax') * scale }, { axis, velocity } = launchOf(c, em, source);
  const size = chain.initial ? { min: c.num(chain.initial, 'sizeMin'), max: c.num(chain.initial, 'sizeMax') } : DEFAULT_PREVIEW_SIZE;
  const ticks = (seconds: number) => Math.max(1, Math.floor(seconds * TICKS_PER_SECOND + 0.5));
  const d: ParticleEmitterDescriptor = {
    documentSeed: c.doc.seed, durationTicks: c.doc.durationTicks, emitterId: id, randomStreamId: em.node.randomStreamId,
    shape: (shape === 'path' ? 'point' : shape) as ParticleEmitterDescriptor['shape'],
    sourcePosition: tracks.length ? [...tracks[0].positions[0]] as Vec3 : source,
    initialVelocity: { kind: 'vector', value: velocity },
    bursts,
    lifetimeTicks: { min: ticks(c.num(em, 'lifetimeMin')), max: ticks(c.num(em, 'lifetimeMax')) },
    size: { min: size.min * scale, max: size.max * scale },
    operators,
    ...(rate ? { rate } : {}), ...trackFields(tracks), ...(chain.initial ? spinOf(c, chain.initial) : {}),
  };

  const shaped = shape !== 'path' && (shape !== 'point' || speed.min !== speed.max);
  if (shaped) d.emission = { shape: d.shape, axis, radius: c.num(em, 'radius') * scale, coneAngle: c.num(em, 'coneAngle'), speed };
  const follow = c.param(em, 'axisMode');
  if (follow === 'motionBackward' || follow === 'motionForward') {
    if (d.emission && d.emission.shape !== 'path') d.emission.followMotion = follow === 'motionBackward' ? 'backward' : 'forward';
    else c.report('INVALID_VALUE', 'Axis "follow motion" needs a shaped emitter (cone/sphere/disc/box or a speed range), not a point or path.', id, 'axisMode');
  }
  if (shape === 'path') {
    const paths = emissionPaths(c, em, bursts, rate);
    if (paths.length) Object.assign(d, { shape: 'path', sourcePosition: [...paths[0][0]], emission: { shape: 'path', axis, radius: 0, coneAngle: c.num(em, 'coneAngle'), speed, paths } });
  }
  const keyed = c.options.descriptorTracks?.get(id);
  if (keyed?.length) d.animation = structuredClone(keyed);
  return d;
}

function checkInputs(c: ParticleContext, { emitter: em, enabledInitials }: Chain, shape: string): void {
  const id = em.node.id, paths = c.into(id, 'paths').length;
  c.noDrivenParams(em, ['anchor', 'paths', 'trigger', 'window', 'aim']);
  if (c.param(em, 'space') !== 'world') c.report('INVALID_VALUE', 'Emitter local space is not supported by the point preview; use "world".', id, 'space');
  if (shape === 'path' && paths !== 1) c.report('MISSING_REFERENCE', 'Emitter shape "path" needs exactly one connected path (paths input), e.g. a LinePath, BezierPath or RingPath.', id, 'shape');
  if (shape !== 'path' && paths) c.report('INVALID_VALUE', 'Emitter paths input is only used with shape "path".', id, 'shape');
  for (const ip of enabledInitials) c.noDrivenParams(ip, ['particles']);
}

/** Steady emission over the window input's Schedule. */
function rateOf(c: ParticleContext, em: ExpandedNode): ParticleRate | undefined {
  const id = em.node.id, window = c.only(id, 'window'), perSecond = c.num(em, 'rate');
  const s = window && enabledSchedule(c, window, id, 'window');
  if (!s) return undefined;
  if (c.param(s, 'mode') === 'repeat') { c.report('INVALID_VALUE', 'A repeating Schedule window is not supported by the point preview; use mode "window" or "once".', s.node.id, 'mode'); return undefined; }
  if (!(perSecond > 0)) return undefined;
  const startTick = c.num(s, 'startTicks');
  if (startTick >= c.doc.durationTicks) return undefined;
  const rate: ParticleRate = { perSecond, startTick, endTick: Math.min(c.doc.durationTicks, startTick + c.num(s, 'durationTicks')) };
  const curve = c.param(em, 'rateOverWindow') as CurveValue, error = lifeCurveError(curve, { min: 0, max: 4 });
  if (error !== undefined) c.report('INVALID_VALUE', `Emitter "${id}" rateOverWindow: ${error}`, id, 'rateOverWindow');
  else if (!curve.keys.every(k => k.y === 1)) {
    if (curve.interpolation === 'hold') c.report('INVALID_VALUE', 'Emitter rateOverWindow supports linear interpolation only.', id, 'rateOverWindow');
    rate.curve = curve.keys.map(k => ({ x: k.x, y: k.y }));
  }
  return rate;
}

/** Emission axis (unit) and the velocity at the lowest speed: toward the aim anchor, else along Direction. */
function launchOf(c: ParticleContext, em: ExpandedNode, source: Vec3): { axis: Vec3; velocity: Vec3 } {
  const id = em.node.id, { rotation, scale } = c.transform, speed = c.num(em, 'speedMin');
  const dir = c.param(em, 'direction') as Vec3, length = Math.hypot(dir[0], dir[1], dir[2]), k = (speed * scale) / length;
  let axis = rotate(rotation, [dir[0] / length, dir[1] / length, dir[2] / length]), velocity = rotate(rotation, [dir[0] * k, dir[1] * k, dir[2] * k]);
  const aim = c.only(id, 'aim'), at = aim && c.staticAnchor(aim);
  if (aim && !at) c.report('MISSING_REFERENCE', 'Emitter aim needs an enabled Anchor referencing an existing document anchor.', id);
  if (at) {
    const to = transformPoint(c.transform, at), v: Vec3 = [to[0] - source[0], to[1] - source[1], to[2] - source[2]], distance = Math.hypot(v[0], v[1], v[2]);
    if (distance < 1e-9) c.warnings.push({ code: 'INVALID_VALUE', severity: 'warning', nodeId: id, message: 'The aim anchor sits on the emitter, so there is no direction to aim in: it uses its own Direction. Move Target away from Source.' });
    else { axis = [v[0] / distance, v[1] / distance, v[2] / distance]; velocity = [axis[0] * speed * scale, axis[1] * speed * scale, axis[2] * speed * scale]; }
  }
  const n = Math.hypot(axis[0], axis[1], axis[2]);
  return { axis: [axis[0] / n, axis[1] / n, axis[2] / n], velocity };
}

function spinOf(c: ParticleContext, initial: ExpandedNode): Pick<ParticleEmitterDescriptor, 'spin'> {
  const rotation = { min: c.num(initial, 'rotationMin'), max: c.num(initial, 'rotationMax') };
  const angularVelocity = { min: c.num(initial, 'angularVelocityMin'), max: c.num(initial, 'angularVelocityMax') };
  if (rotation.min > rotation.max) c.report('INVALID_VALUE', 'InitialProperties rotationMin must be <= rotationMax.', initial.node.id, 'rotationMax');
  if (angularVelocity.min > angularVelocity.max) c.report('INVALID_VALUE', 'InitialProperties angularVelocityMin must be <= angularVelocityMax.', initial.node.id, 'angularVelocityMax');
  return [rotation.min, rotation.max, angularVelocity.min, angularVelocity.max].some(v => v !== 0) ? { spin: { rotation, angularVelocity } } : {};
}

/** 24 shape "path": the connected paths in world space at the first emission tick; later path motion does not move births. */
function emissionPaths(c: ParticleContext, em: ExpandedNode, bursts: ParticleBurst[], rate: ParticleRate | undefined): Vec3[][] {
  const id = em.node.id, inputs = c.into(id, 'paths');
  if (inputs.length !== 1 || inputs[0].source.kind !== 'node') return [];
  const first = Math.min(...bursts.map(b => b.tick), rate ? rate.startTick : Infinity), tick = Number.isFinite(first) ? first : 0;
  const r = compilePathPreview(c.input, tick, { audioHandled: true, probe: { nodeId: inputs[0].source.nodeId, port: inputs[0].source.port } });
  if (!r.ok) { c.errors.push(...r.errors.map(e => ({ ...e, nodeId: e.nodeId ?? id }))); return []; }
  const paths = (r.value.probe ?? []).map(p => p.points.map(q => [q[0], q[1], q[2]] as Vec3)).filter(p => p.length >= 2);
  if (!paths.length) c.report('MISSING_REFERENCE', `Emitter "${id}" path input produced no path at tick ${tick}.`, id);
  return paths;
}
