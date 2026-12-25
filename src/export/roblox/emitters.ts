// One particle layer -> one Roblox ParticleEmitter (types.ts RbxEmitter), and its glow companions.
import { TICKS_PER_SECOND, type ColorValue } from '../../model/types.ts';
import type { ParticlePreviewLayer } from '../../graph/particlePlan.ts';
import { multiplyColors } from '../../graph/recolor.ts';
import { movingPointAt, movingRange, type MovingPoint } from '../../runtime/movingPoint.ts';
import type { ParticleEmitterDescriptor } from '../../runtime/particles.ts';
import { compileLifeCurve, compileLifeGradient, sampleLifeCurve, sampleLifeGradient } from '../../render/billboardLife.ts';
import { applyGrade, greyTextured, hueRotate, sheetGrey } from '../../graph/recolor.ts';
import { layerAt } from '../../graph/keyframes.ts';
import { INHERITED_MESSAGE, inheritedLaunch } from '../inheritedLaunch.ts';
import { changedTicks } from '../onTrack.ts';
import { rateTrack } from '../rateTrack.ts';
import { drawOrder } from '../drawOrder.ts';
import { DISSOLVE_MESSAGE, dissolveFade, dissolveTimes } from '../dissolveFade.ts';
import { MAX_SEQUENCE_KEYS, type RbxColorKey, type RbxEmitter, type RbxFlipbook, type RbxNumberKey, type RbxReportItem, type Vec3 } from './types.ts';
import { deg, greyNote, hex, linToSrgb, r3, S, toHex, VELOCITY_PARALLEL_ROTATION } from './convert.ts';

/** How far a fully clipped colour moves to white (the preview's ACES keeps a trace of hue). */
const WHITE_HOT = 0.85;
/** Sample times for a life sequence: the curve's own key positions (≤20), else evenly spaced. */
function lifeTimes(...sources: (number[] | undefined)[]): number[] {
  const set = new Set<number>([0, 1]);
  for (const s of sources) for (const x of s ?? []) if (x >= 0 && x <= 1) set.add(r3(x));
  let ts = [...set].sort((a, b) => a - b);
  if (ts.length > MAX_SEQUENCE_KEYS) ts = Array.from({ length: MAX_SEQUENCE_KEYS }, (_, i) => i / (MAX_SEQUENCE_KEYS - 1));
  return ts;
}

/**
 * Roblox Squash s draws a particle (1+s)x taller and 1/(1+s) as wide (measured in Studio 2026-10-14: Size 2 at
 * Squash 0/1/2 drew 60x60, 30x120 and 20x178 px). An editor velocity stretch r keeps the sprite's width and makes it
 * r times longer, so s = sqrt(r) - 1 with Size x sqrt(r). The old log2(r) mapping made sparks ~2.6x too thin at r = 3,
 * thin enough to vanish at gameplay distance. Squash caps at 3, so stretches above 16 are clamped.
 */
export function stretchToSquash(r: number): { squash: number; sizeScale: number } {
  const k = Math.min(4, Math.sqrt(Math.max(1, r)));
  return { squash: r3(k - 1), sizeScale: k };
}

/**
 * Colour + transparency sequences of a billboard layer (life colour × layer colour, then part grade and colour shift).
 * `heat` (additive layers: 1 + emission) bakes the editor's tone mapping in: where heat × opacity passes 1 the
 * preview's ACES curve clips a bright colour toward white (a white-hot fireball core). Roblox does not tone-map
 * particles, so the colour itself is shifted toward white there (fully at heat × opacity >= 3). `plain` is the
 * unshifted colour, used for the bloom halo. `sheetHue`: a recoloured part on a grey sheet variant carries the sheet's
 * hue in its colour (recolor.ts greyTextured).
 */
function colourSequences(layer: Pick<ParticlePreviewLayer, 'color' | 'opacity' | 'colorOverLife' | 'opacityOverLife' | 'grade' | 'hueShift' | 'dissolve'>, ts: number[], heat = 0, sheetHue?: ColorValue) {
  const grad = compileLifeGradient(layer.colorOverLife), op = compileLifeCurve(layer.opacityOverLife), out = [0, 0, 0, 0];
  const color: RbxColorKey[] = [], plain: RbxColorKey[] = [], transparency: RbxNumberKey[] = [];
  for (const t of ts) {
    sampleLifeGradient(grad, t, out);
    const life: ColorValue = { srgb: toHex([linToSrgb(out[0]), linToSrgb(out[1]), linToSrgb(out[2])]), alpha: 1 };
    const lit = multiplyColors(life, layer.color);
    const c = hex(hueRotate(applyGrade(sheetHue ? multiplyColors(lit, sheetHue) : lit, layer.grade), layer.hueShift ?? 0));
    const a = layer.opacity * layer.color.alpha * out[3] * sampleLifeCurve(op, t) * dissolveFade(layer.dissolve, t);
    const w = WHITE_HOT * Math.min(1, Math.max(0, (heat * a - 1) / 2));
    plain.push({ t, c: c.map(r3) as [number, number, number] });
    color.push({ t, c: c.map(v => r3(v + (1 - v) * w)) as [number, number, number] });
    transparency.push({ t, v: r3(1 - Math.min(1, Math.max(0, a))), e: 0 });
  }
  return { color, transparency, plain };
}

/** Studs per second given to still flat sprites so VelocityPerpendicular lays them flat (invisible drift). */
const FLAT_CREEP_SPEED = 0.01;
/** Flat sprites drifting less than this (m over a lifetime) still lie flat; the drift is dropped. */
const FLAT_MAX_DRIFT_M = 0.3;
/** Flat sprites launched within this cone (degrees) around their axis lie flat across their motion. */
const FLAT_MAX_SPREAD = 8;
const shapeOf = (s: string): Pick<RbxEmitter, 'shape' | 'shapeStyle' | 'shapeInOut'> =>
  s === 'sphere' ? { shape: 'Sphere', shapeStyle: 'Volume', shapeInOut: 'Outward' }
    : s === 'disc' ? { shape: 'Disc', shapeStyle: 'Volume', shapeInOut: 'Outward' }
      : { shape: 'Box', shapeStyle: 'Volume', shapeInOut: 'Outward' };

function flipbookOf(layer: ParticlePreviewLayer, meanLifeSeconds: number, report: RbxReportItem[], file = layer.sprite?.sheet.file ?? ''): { textureKey?: string; flipbook?: RbxFlipbook } {
  const sp = layer.sprite;
  if (!sp) return {};
  const { columns, rows } = sp.sheet;
  if (columns === 1 && rows === 1) return { textureKey: file };
  const layout = columns === rows && [2, 4, 8].includes(columns) ? (`Grid${columns}x${rows}` as RbxFlipbook['layout']) : undefined;
  if (!layout) { report.push({ level: 'approximated', item: layer.nodeId, message: `Sprite sheet ${file} is ${columns}×${rows}; Roblox flipbooks are 2×2, 4×4 or 8×8, so it plays as a single image.` }); return { textureKey: file }; }
  const frames = columns * rows;
  // A variant sheet with a chosen cell holds that cell whatever the mode (as the editor and Unity do). Roblox cannot
  // start a flipbook at a set cell: cell 0 is held at framerate 0; another cell is its own image ("sheet.png#N"), and
  // until that is uploaded rbxmx.ts keeps the sheet held at cell 0 (it played the 4 cells as an animation: a glow ball
  // instead of the ring, feature grid 2026-10-30).
  // No chosen cell: one random cell per particle, held (never played as an animation).
  if (sp.sheet.kind === 'variants') {
    const held: RbxFlipbook = { layout, mode: 'Loop', framerate: [0, 0], startRandom: sp.variant < 0 };
    return sp.variant <= 0 ? { textureKey: file, flipbook: held } : { textureKey: `${file}#${sp.variant}`, flipbook: held };
  }
  // 'first' holds one cell: a random static cell when the sheet is a variant set (variant < 0), else cell 0.
  if (sp.mode === 'first') return { textureKey: file, flipbook: { layout, mode: 'Loop', framerate: [0, 0], startRandom: sp.variant < 0 } };
  if (sp.mode === 'overLife') { const fps = r3(frames / Math.max(0.05, meanLifeSeconds)); return { textureKey: file, flipbook: { layout, mode: 'OneShot', framerate: [fps, fps], startRandom: sp.randomStart } }; }
  return { textureKey: file, flipbook: { layout, mode: sp.loop === false ? 'OneShot' : 'Loop', framerate: [sp.fps, sp.fps], startRandom: sp.randomStart } };
}

export function emitterFrom(layer: ParticlePreviewLayer, d: ParticleEmitterDescriptor, origin: Vec3, duration: number, name: string, report: RbxReportItem[]): RbxEmitter & { plainColor: RbxColorKey[] } {
  const rel = (p: readonly number[]): Vec3 => [r3((p[0] - origin[0]) * S), r3((p[1] - origin[1]) * S), r3((p[2] - origin[2]) * S)];
  const inherited = inheritedLaunch(d);
  if (inherited) { d = inherited; if (!report.some(r => r.item === layer.nodeId && r.message === INHERITED_MESSAGE)) report.push({ level: 'approximated', item: layer.nodeId, message: INHERITED_MESSAGE }); }
  const em = d.emission;
  let direction: Vec3 = [0, 1, 0], speed: [number, number] = [0, 0], spread = 0, partSize: Vec3 = [0.2, 0.2, 0.2];
  if (em) {
    const a = em.axis, n = Math.hypot(a[0], a[1], a[2]) || 1;
    direction = [a[0] / n, a[1] / n, a[2] / n];
    speed = [r3(em.speed.min * S), r3(em.speed.max * S)];
    spread = em.shape === 'cone' ? deg(em.coneAngle) : em.shape === 'sphere' ? 180 : 0;
    const rr = Math.max(0.05, em.radius * S * 2);
    partSize = em.shape === 'cone' || em.shape === 'disc' ? [rr, 0.05, rr] : [rr, rr, rr];
    if (em.shape === 'disc') report.push({ level: 'approximated', item: layer.nodeId, message: 'Disc emission (outward in a plane) becomes a Roblox Disc shape emitting along its normal.' });
  } else if (d.initialVelocity.kind === 'vector') {
    const v = d.initialVelocity.value, n = Math.hypot(v[0], v[1], v[2]);
    if (n > 1e-9) direction = [v[0] / n, v[1] / n, v[2] / n];
    speed = [r3(n * S), r3(n * S)];
  } else speed = [r3(d.initialVelocity.speed * S), r3(d.initialVelocity.speed * S)];
  let acceleration: Vec3 = [0, 0, 0], drag = 0, inward = false;
  for (const op of d.operators) {
    if (op.kind === 'gravity') acceleration = [acceleration[0] + op.acceleration[0] * S, acceleration[1] + op.acceleration[1] * S, acceleration[2] + op.acceleration[2] * S];
    else if (op.kind === 'drag') drag += op.coefficient / Math.LN2;
    else if (op.kind === 'noise') report.push({ level: 'dropped', item: layer.nodeId, message: `Turbulence (noise ${op.amplitude} m/s²) has no Roblox equivalent; particles fly straighter.` });
    else if (op.kind === 'attract') {
      // Gathering motes (pull toward the emitter's own centre): Roblox Inward emission flies them straight in.
      const off = centreOffset(d, op.centers?.[0], op.center);
      if (em && (em.shape === 'sphere' || em.shape === 'disc') && em.radius > 0 && off <= Math.max(0.2, em.radius * 0.3) && !d.attachToSource) {
        inward = true;
        report.push({ level: 'approximated', item: layer.nodeId, message: 'Attraction toward the emitter centre becomes Roblox Inward emission: motes fly straight in at a steady speed instead of accelerating and curving.' });
      } else report.push({ level: 'dropped', item: layer.nodeId, message: 'Attraction toward a point has no Roblox equivalent.' });
    }
    else if (op.kind === 'vortex') report.push({ level: 'dropped', item: layer.nodeId, message: 'Vortex swirl has no Roblox equivalent.' });
    else if (op.kind === 'flow') { if (!d.attachToSource) report.push({ level: 'approximated', item: layer.nodeId, message: 'Particles carried along a path ride it in small groups (Roblox cannot steer them one by one).' }); }
    else if (op.kind === 'ground') report.push({ level: 'dropped', item: layer.nodeId, message: `Ground ${op.mode} is dropped: Roblox particles pass through the floor.` });
  }
  const life: [number, number] = [r3(d.lifetimeTicks.min / TICKS_PER_SECOND), r3(d.lifetimeTicks.max / TICKS_PER_SECOND)];
  if (inward && em) {
    // Reach the centre at about the end of the life (Roblox cannot kill on arrival); drag would stall them short.
    const v = (em.radius * S) / Math.max(0.1, (life[0] + life[1]) / 2);
    speed = [r3(v * 0.85), r3(v * 1.1)];
    drag = 0;
  }
  const sizeCurve = compileLifeCurve(layer.sizeOverLife);
  const ts = lifeTimes(layer.sizeOverLife.keys.map(k => k.x), layer.opacityOverLife.keys.map(k => k.x), layer.colorOverLife.stops.map(s => s.position), dissolveTimes(layer.dissolve));
  const mid = ((d.size.min + d.size.max) / 2) * S, env = ((d.size.max - d.size.min) / 2) * S;
  const size: RbxNumberKey[] = ts.map(t => { const k = sampleLifeCurve(sizeCurve, t); return { t, v: r3(mid * k), e: r3(env * k) }; });
  const grey = layer.sprite ? greyTextured(layer.sprite.sheet, layer.grade, layer.hueShift) : undefined;
  if (grey) report.push(greyNote(layer.nodeId, layer.sprite!.sheet.file, grey.file));
  // A coloured sheet the editor shows as is: a recoloured copy (VfxColor / VfxHueShift) swaps to its grey variant at
  // play time, or the sheet's own colour (an orange flame) stays put while only the white tint turns.
  const recolorSheet = !grey && layer.sprite ? sheetGrey(layer.sprite.sheet) : undefined;
  const { color, transparency, plain } = colourSequences(layer, ts, layer.blend === 'additive' ? 1 + layer.emission : 0, grey?.hue);
  const velocityAligned = layer.alignment === 'velocity';
  // Flat world-facing sprites (ground rings): Roblox VelocityPerpendicular faces a particle along its velocity, so a
  // sprite that barely moves (under FLAT_MAX_DRIFT_M over its life) gets a creep speed along its axis and lies flat,
  // its slow drift dropped. One that rises along its own axis is flat across its velocity already. Others face the camera.
  const drift = speed[1] * life[1];
  const along = layer.worldAxis[0] * direction[0] + layer.worldAxis[1] * direction[1] + layer.worldAxis[2] * direction[2];
  const rising = layer.alignment === 'worldAxis' && Math.abs(along) > 0.98 && spread < FLAT_MAX_SPREAD && speed[0] > 0 && acceleration.every(v => Math.abs(v) < 1e-6) && !inward;
  const flat = !rising && layer.alignment === 'worldAxis' && drift < FLAT_MAX_DRIFT_M * S && acceleration.every(v => Math.abs(v) < 1e-6) && !inward;
  if (flat && speed[1] >= 0.05) report.push({ level: 'approximated', item: layer.nodeId, message: `Flat sprites lie flat in Roblox only while still: their slow drift (up to ${r3(drift / S)} m) is dropped.` });
  if (flat) { direction = layer.worldAxis.map(r3) as Vec3; speed = [FLAT_CREEP_SPEED, FLAT_CREEP_SPEED]; spread = 0; drag = 0; }
  else if (!rising && layer.alignment === 'worldAxis') report.push({ level: 'approximated', item: layer.nodeId, message: 'Flat world-facing sprites that move face the camera in Roblox (only still ones, and ones moving straight along their axis, lie flat).' });
  const squash = velocityAligned && layer.stretchRatio > 1.05 ? (() => {
    const { squash: s, sizeScale } = stretchToSquash(layer.stretchRatio);
    for (const k of size) { k.v = r3(k.v * sizeScale); k.e = r3(k.e * sizeScale); }
    return [{ t: 0, v: s, e: 0 }, { t: 1, v: s, e: 0 }];
  })() : undefined;
  if (squash) report.push({ level: 'approximated', item: layer.nodeId, message: `Velocity stretch ×${layer.stretchRatio} becomes Roblox Squash ${squash[0].v}.` });
  if (layer.dissolve) report.push({ level: 'approximated', item: layer.nodeId, message: DISSOLVE_MESSAGE });
  if (layer.rim) report.push({ level: 'dropped', item: layer.nodeId, message: 'Sprite rim glow is not available on Roblox particles.' });
  const spin = d.spin;
  const path: [number, Vec3][] | undefined = d.sourceTrack && changedTicks(d.sourceTrack, rel);
  // Keyframed emitter fields → player tracks (scale relative to the exported value).
  const tracks: NonNullable<RbxEmitter['tracks']> = [];
  for (const t of d.animation ?? []) {
    const p = t.path.join('.'), base = t.keys[0][1] || 1;
    if (p === 'rate.perSecond') continue; // In the rate track.
    if (p === 'emission.speed.max' || p === 'initialVelocity.value.0') tracks.push({ property: 'SpeedScale', keys: t.keys.map(([k, v]) => [k, r3(v / base)]) });
    else if (p === 'size.max') tracks.push({ property: 'SizeScale', keys: t.keys.map(([k, v]) => [k, r3(v / base)]) });
    else if (p === 'lifetimeTicks.max') tracks.push({ property: 'LifetimeScale', keys: t.keys.map(([k, v]) => [k, r3(v / base)]) });
    else if (/^operators\.\d+\.coefficient$/.test(p)) tracks.push({ property: 'Drag', keys: t.keys.map(([k, v]) => [k, r3(v / Math.LN2)]) });
    else if (/^operators\.\d+\.acceleration\.1$/.test(p)) tracks.push({ property: 'AccelerationY', keys: t.keys.map(([k, v]) => [k, r3(v * S)]) });
    else if (!/^(emission\.speed\.min|size\.min|lifetimeTicks\.min|initialVelocity\.value\.[12])$/.test(p)) report.push({ level: 'dropped', item: layer.nodeId, message: `The keyframed value ${p} is not animated in Roblox (exported at its first key).` });
  }
  // A gravity or drag whose strength changes over the effect: the player sets the value per tick (its other axes stay put).
  for (const kind of ['gravity', 'drag'] as const) {
    const ops = d.operators.filter(o => o.kind === kind), op = ops[0], property = kind === 'gravity' ? 'AccelerationY' as const : 'Drag' as const;
    if (!op || !('gain' in op) || !op.gain?.some(g => g !== 1) || inward) continue;
    const full = kind === 'gravity' ? acceleration[1] : drag, keyed = tracks.some(t => t.property === property);
    const sideways = op.kind === 'gravity' && Math.hypot(op.acceleration[0], op.acceleration[2]) > 1e-6;
    if (ops.length > 1 || keyed || sideways) { report.push({ level: 'approximated', item: layer.nodeId, message: `A force strength that changes over time (${kind}) is exported at full strength.` }); continue; }
    const keys: [number, number][] = [];
    op.gain.forEach((g, i) => { const v = r3(full * g), last = keys.at(-1); if (v === last?.[1]) return; if (last && last[0] < i - 1) keys.push([i - 1, last[1]]); keys.push([i, v]); });
    tracks.push({ property, keys });
  }
  const keyTicks = [...new Set((layer.animation ? [...layer.animation.numbers, ...layer.animation.colors] : []).flatMap(t => t.keys.map(k => k[0])))].sort((a, b) => a - b);
  const colorFrames = keyTicks.length ? keyTicks.map(tick => { const l = layerAt(layer, tick), q = colourSequences(l, ts, l.blend === 'additive' ? 1 + l.emission : 0, grey?.hue); return { tick, color: q.color, transparency: q.transparency }; }) : undefined;
  return {
    name,
    position: rel(d.sourceTrack ? d.sourceTrack.positions[0] : d.sourcePosition),
    direction: direction.map(r3) as Vec3,
    partSize: partSize.map(r3) as Vec3,
    ...shapeOf(em?.shape ?? 'point'),
    ...(inward ? { shapeInOut: 'Inward' as const } : {}),
    spreadAngle: [r3(spread), r3(spread)],
    speed, lifetime: life,
    acceleration: acceleration.map(r3) as Vec3,
    drag: r3(drag),
    size, transparency, color,
    ...(squash ? { squash } : {}),
    lightEmission: layer.blend === 'additive' ? 1 : 0,
    lightInfluence: 0,
    brightness: r3(1 + layer.emission),
    ...flipbookOf(layer, (life[0] + life[1]) / 2, report, grey?.file),
    ...(recolorSheet ? { recolorTexture: { key: flipbookOf(layer, (life[0] + life[1]) / 2, [], recolorSheet.file).textureKey!, hue: hex(recolorSheet.hue) } } : {}),
    orientation: velocityAligned ? 'VelocityParallel' : flat || rising ? 'VelocityPerpendicular' : 'FacingCamera',
    // Velocity-aligned sprites ignore spin in the editor (the direction of travel sets their angle); a roll here
    // turned flame tongues into spiky stars (user 2026-09-30). No spin = upright.
    // VelocityParallel lays the texture's side along the motion; +90 puts its top (flame tip, streak head) there
    // (checked in Studio 2026-09-30: the flamethrower's tongues flow along the jet at 90, stand upright at 0).
    rotation: velocityAligned ? [VELOCITY_PARALLEL_ROTATION, VELOCITY_PARALLEL_ROTATION]
      : spin ? [r3(deg(spin.rotation.min)), r3(deg(spin.rotation.max))] : [0, 0],
    rotSpeed: spin && !velocityAligned ? [r3(deg(spin.angularVelocity.min)), r3(deg(spin.angularVelocity.max))] : [0, 0],
    zOffset: 0, order: drawOrder(layer),
    lockedToPart: d.attachToSource === true,
    rate: rateTrack(d, duration),
    plainColor: plain,
    bursts: d.bursts.filter(b => b.count > 0).map(b => ({ tick: b.tick, count: b.count, ...(b.position ? { position: rel(b.position) } : {}) })),
    ...(path ? { path } : {}),
    // Axis follows motion (editor axisMode motion*): the player turns the Part's Top along its path each tick.
    ...(path && d.emission?.followMotion ? { follow: d.emission.followMotion === 'backward' ? -1 : 1 } : d.emission?.axes && !flat ? { aim: changedTicks(d.emission.axes[0], a => a.map(r3) as Vec3) } : {}),
    ...(tracks.length ? { tracks } : {}),
    ...(colorFrames ? { colorFrames } : {}),
  };
}

/** How far a pull's centre gets from the emitter it pulls toward, at most, while either moves. */
function centreOffset(d: ParticleEmitterDescriptor, moving: MovingPoint | undefined, center: readonly number[]): number {
  const source = d.sourceTrack, both = [source, moving].filter((p): p is MovingPoint => !!p), [first, last] = both.length ? movingRange(both) : [0, 0];
  let most = 0;
  for (let t = first; t <= last; t++) {
    const a = source ? movingPointAt(source, t) : d.sourcePosition, b = moving ? movingPointAt(moving, t) : center;
    most = Math.max(most, Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]));
  }
  return most;
}

/** Bloom stand-in: emissive camera-facing layers get a soft-glow companion this many times larger... */
export const HALO_SIZE = 2.5;
/** ...whose opacity is this fraction of the layer's per unit of emission (clamped). */
export const HALO_ALPHA_PER_EMISSION = 0.12, HALO_ALPHA_MAX = 0.35, HALO_MIN_EMISSION = 1;

/**
 * The editor blooms bright pixels (UnrealBloom, threshold 1); Roblox only blooms a game's own BloomEffect, by default
 * above 2, and not at all at low graphics quality. Bright camera-facing cores get two companions instead: a white-hot
 * centre and a big faint soft-glow halo. Each is ONE particle locked to the emitter for the core's whole active window:
 * Roblox cannot pair particles across emitters, so per-particle copies drifted away or spawned as a cluster of dots
 * along the path (both seen in Studio 2026-10-14).
 */
export function glowOf(e: RbxEmitter, color: RbxColorKey[], suffix: string, sizeScale: number, alpha: number): RbxEmitter | undefined {
  const ticks = [...e.bursts.map(b => b.tick), ...e.rate.filter(([, v]) => v > 0).map(([t]) => t)];
  if (!ticks.length) return undefined;
  const start = Math.min(...ticks);
  let lastRate = -1;
  e.rate.forEach(([, v], i) => { if (v > 0) lastRate = i; });
  const rateEnd = lastRate < 0 ? start : (e.rate[lastRate + 1]?.[0] ?? e.rate[lastRate][0] + 1);
  const end = Math.max(rateEnd, ...e.bursts.map(b => b.tick)) + e.lifetime[1] * TICKS_PER_SECOND;
  const life = r3(Math.max(0.1, (end - start) / TICKS_PER_SECOND));
  const peak = Math.max(...e.size.map(k => k.v)) * sizeScale;
  // Same texture + flipbook as the core: soft-glow.png is a 2x2 variant sheet, drawn whole it showed four dots and a ring.
  const { squash: _s, tracks: _t, colorFrames: _c, path: _p, ...rest } = e;
  return {
    ...rest, ...(e.path ? { path: e.path } : {}), name: `${e.name}_${suffix}`,
    size: [{ t: 0, v: r3(peak * 0.6), e: 0 }, { t: 0.15, v: r3(peak), e: 0 }, { t: 1, v: r3(peak * 0.8), e: 0 }],
    transparency: [{ t: 0, v: 1, e: 0 }, { t: 0.08, v: r3(1 - alpha), e: 0 }, { t: 0.85, v: r3(1 - alpha), e: 0 }, { t: 1, v: 1, e: 0 }],
    color: color.length ? [{ t: 0, c: color[0].c }, { t: 1, c: color[color.length - 1].c }] : color,
    lifetime: [life, life], rate: [], bursts: [{ tick: start, count: 1 }],
    lightEmission: 1, brightness: 1, orientation: 'FacingCamera', rotation: [0, 0], rotSpeed: [0, 0],
    speed: [0, 0], spreadAngle: [0, 0], acceleration: [0, 0, 0], drag: 0, lockedToPart: true, partSize: POINT,
  };
}
/** Halo and hot centre emit from one point (spread over the emitter volume they drew a cluster of dots). */
const POINT: Vec3 = [0.05, 0.05, 0.05];
/** White-hot centre of a bright core: this fraction of the core's size. */
export const HOT_CENTRE_SIZE = 0.35;
