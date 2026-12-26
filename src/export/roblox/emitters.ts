// One particle layer -> one Roblox ParticleEmitter (types.ts RbxEmitter), and its glow companions.
import { TICKS_PER_SECOND, type ColorValue } from '../../model/types.ts';
import type { ParticlePreviewLayer } from '../../graph/particlePlan.ts';
import { multiplyColors } from '../../graph/recolor.ts';
import { movingPointAt, movingRange, type MovingPoint } from '../../runtime/movingPoint.ts';
import { sampleParticlesAtTick, type ParticleEmitterDescriptor } from '../../runtime/particles.ts';
import { fnv1a32Utf8 } from '../../runtime/random.ts';
import { spriteCell } from '../../assets/spriteLibrary.ts';
import { compileLifeCurve, compileLifeGradient, sampleLifeCurve, sampleLifeGradient } from '../../render/billboardLife.ts';
import { applyGrade, greyTextured, hueRotate, sheetGrey } from '../../graph/recolor.ts';
import { layerAt } from '../../graph/keyframes.ts';
import { fitLaunch, flightsOf, headingMatch, wanderOf, type Launch } from './motionFit.ts';
import { brightnessFor, lightFrom, pictureLevels, shownLook, thinned, under, type Look } from './look.ts';
import { overlap } from './crowd.ts';
import { INHERITED_MESSAGE, inheritedLaunch } from '../inheritedLaunch.ts';
import { changedTicks } from '../onTrack.ts';
import { rateTrack } from '../rateTrack.ts';
import { drawOrder } from '../drawOrder.ts';
import { DISSOLVE_MESSAGE, dissolveFade, dissolveTimes } from '../dissolveFade.ts';
import { MAX_SEQUENCE_KEYS, type RbxColorKey, type RbxEmitter, type RbxFlipbook, type RbxNumberKey, type RbxReportItem, type Vec3 } from './types.ts';
import { deg, greyNote, hex, linToSrgb, r3, S, toHex, VELOCITY_PARALLEL_ROTATION } from './convert.ts';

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

/** A picture's own colour is divided out of the layer's; one with hardly any of a channel cannot give it back. */
const LEAST_TINT = 0.3;
/**
 * How a billboard layer shows at each of the times `ts` of its life (life colour × layer colour, then part grade and
 * colour shift; look.ts turns that into Roblox's terms). `plain`: the layer's own colour, for the bloom halo.
 * `sheetHue`: a recoloured part on a grey sheet variant carries the sheet's hue in its colour (recolor.ts greyTextured).
 * `glow`: an adding layer the editor draws over the same sprites (glowOver).
 * `crowd`: how many of its sprites lie over one another at a share of the exported life (crowd.ts).
 */
function looksOver(layer: ParticlePreviewLayer, ts: number[], sheetHue?: ColorValue, lived = 1, glow?: ParticlePreviewLayer, crowd?: (t: number) => number): { looks: Look[]; plain: RbxColorKey[] } {
  const own = lifeOf(layer, sheetHue), over = glow && lifeOf(glow, sheetHue);
  const sprite = layer.sprite, levels = pictureLevels(sprite?.sheet.file, sprite?.sheet.kind === 'variants' ? sprite.variant : undefined);
  const mean = sprite?.sheet.meanColor, tint = (!sheetHue && mean ? hex({ srgb: mean, alpha: 1 }) : [1, 1, 1]).map(v => Math.max(LEAST_TINT, v));
  const plain: RbxColorKey[] = [], looks = ts.map(at => {
    const t = at * lived, { c, a } = own(t), additive = layer.blend === 'additive';
    plain.push({ t: at, c: c.map(r3) as [number, number, number] });
    const light = lightFrom(c.map((v, i) => v * tint[i]), layer.emission);
    if (over && a > LEAST_BODY) {
      const g = over(t), size = sizeRatio(glow, layer, t);
      lightFrom(g.c.map((v, i) => v * tint[i]), glow.emission).forEach((l, i) => { light[i] += (l * g.a * size * size) / a; });
    }
    const look = shownLook(light, a, additive, levels), shown = look.color.map((v, i) => v / tint[i]) as Vec3, most = additive ? Math.max(...shown, 1e-6) : 1;
    return { color: shown.map(v => v / most) as Vec3, strength: look.strength * most * (additive && crowd ? thinned(light, a, levels, look, crowd(at)) : 1), wide: look.wide };
  });
  return { looks, plain };
}
/** A layer's shown colour and opacity at a share of its life. */
function lifeOf(layer: ParticlePreviewLayer, sheetHue?: ColorValue): (t: number) => { c: number[]; a: number } {
  const grad = compileLifeGradient(layer.colorOverLife), op = compileLifeCurve(layer.opacityOverLife), out = [0, 0, 0, 0];
  return t => {
    sampleLifeGradient(grad, t, out);
    const life: ColorValue = { srgb: toHex([linToSrgb(out[0]), linToSrgb(out[1]), linToSrgb(out[2])]), alpha: 1 }, lit = multiplyColors(life, layer.color);
    return { c: hex(hueRotate(applyGrade(sheetHue ? multiplyColors(lit, sheetHue) : lit, layer.grade), layer.hueShift ?? 0)), a: layer.opacity * layer.color.alpha * out[3] * sampleLifeCurve(op, t) * dissolveFade(layer.dissolve, t) };
  };
}
/** A body fainter than this cannot carry its glow: the colour would run away. */
const LEAST_BODY = 0.02;
const sizeRatio = (a: ParticlePreviewLayer, b: ParticlePreviewLayer, t: number) => sampleLifeCurve(compileLifeCurve(a.sizeOverLife), t) / Math.max(1e-3, sampleLifeCurve(compileLifeCurve(b.sizeOverLife), t));
/**
 * Dark smoke with a coloured glow is one set of particles drawn twice in the editor. As two Roblox emitters the smoke
 * and the glow flew apart into black wisps and grey ones (shadow collapse, 2026-12-26), so the glow goes into the
 * smoke's own colour. Only where both draw the same picture at about the same size.
 */
export function glowOver(body: ParticlePreviewLayer, glow: ParticlePreviewLayer): boolean {
  const picture = (l: ParticlePreviewLayer) => JSON.stringify([l.sprite?.sheet.file, l.sprite?.variant, l.sprite?.mode, l.alignment, l.stretchRatio, l.groundFade]);
  return body.systemId === glow.systemId && body.blend === 'normal' && glow.blend === 'additive' && picture(body) === picture(glow)
    && ![body, glow].some(l => l.animation || l.pathTint) && drawOrder(glow) >= drawOrder(body)
    && [0.2, 0.5, 0.8].every(t => { const r = sizeRatio(glow, body, t); return r > 0.7 && r < 1.4; });
}
function sequences(looks: Look[], ts: number[], brightness: number, additive: boolean): { color: RbxColorKey[]; transparency: RbxNumberKey[] } {
  const shown = looks.map(l => under(brightness, l, additive));
  return { color: ts.map((t, i) => ({ t, c: shown[i].color.map(r3) as [number, number, number] })), transparency: ts.map((t, i) => ({ t, v: r3(1 - shown[i].alpha), e: 0 })) };
}
/** What Roblox shows along a fade bends (look.ts), and its sequences are straight between keys: more keys where opacity changes, most of them near its faint end. */
function bentTimes(ts: number[], opacity: (t: number) => number): number[] {
  const all = ts.flatMap((t, i) => {
    const next = ts[i + 1];
    if (next === undefined || Math.abs(opacity(next) - opacity(t)) < 0.1) return [t];
    return [t, ...(opacity(next) < opacity(t) ? [0.4, 0.7, 0.9] : [0.1, 0.3, 0.6]).map(f => r3(t + (next - t) * f))];
  });
  return [...new Set(all)].length <= MAX_SEQUENCE_KEYS ? [...new Set(all)] : ts;
}

/** Roblox crowds a flat Sphere emitter's particles toward its middle: 600 of them spread 0.73 as wide as the editor's even disc.
 *  Wider than this and the outermost ones fly clear of the editor's edge. */
const DISC_WIDER = 1.25;
/** Studs per second given to still flat sprites so VelocityPerpendicular lays them flat (invisible drift). */
const FLAT_CREEP_SPEED = 0.01;
/** Flat sprites drifting less than this (m over a lifetime) still lie flat; the drift is dropped. */
const FLAT_MAX_DRIFT_M = 0.3;
/** Flat sprites launched within this cone (degrees) around their axis lie flat across their motion. */
const FLAT_MAX_SPREAD = 8;
/**
 * Which way each Roblox shape sends its particles (measured in Studio 2026-12-25): Box and Disc along the part's Top,
 * Sphere away from its middle, and a Sphere on a flat part outward in its plane, which is what the editor's disc does
 * (as a Roblox Disc, poison clouds and tornadoes rose as thin columns).
 */
const shapeOf = (s: string, from: Launch['from']): Pick<RbxEmitter, 'shape' | 'shapeStyle' | 'shapeInOut'> => ({
  shape: from !== 'direction' ? 'Sphere' : s === 'disc' ? 'Disc' : 'Box', shapeStyle: 'Volume', shapeInOut: from === 'inward' ? 'Inward' : 'Outward',
});
/** Forces a Roblox emitter lacks; their particles' travel is matched by its launch instead (motionFit.ts). */
const LOST_FORCES: Record<string, string> = { noise: 'Turbulence', vortex: 'A swirl', attract: 'A pull toward a point' };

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

/** At most this many particles in a whole effect: each is a thing of its own (a core, a flash), not one of a crowd. */
const SINGLE = 2;
/**
 * A lone particle keeps the picture the editor picked for it from a sheet of variants. Left to Roblox's own random
 * start, a projectile's core was a glow on one cast and a ring on the next (light pulse, 2026-12-26).
 */
function settledPicture(layer: ParticlePreviewLayer, d: ParticleEmitterDescriptor): ParticlePreviewLayer {
  const sp = layer.sprite, first = d.bursts.find(b => b.count > 0);
  if (!sp || sp.sheet.kind !== 'variants' || sp.variant >= 0 || d.rate || !first || d.bursts.reduce((n, b) => n + b.count, 0) > SINGLE) return layer;
  const born = sampleParticlesAtTick(d, first.tick), p = born.ok ? born.value.particles[0] : undefined;
  return p ? { ...layer, sprite: { ...sp, variant: spriteCell(sp.sheet, sp.mode, sp.fps, 0, 0, fnv1a32Utf8(p.parentRandomKey) / 4294967296, sp.randomStart) } } : layer;
}

export function emitterFrom(layer: ParticlePreviewLayer, d: ParticleEmitterDescriptor, origin: Vec3, duration: number, name: string, report: RbxReportItem[], glow?: ParticlePreviewLayer): RbxEmitter & { plainColor: RbxColorKey[] } {
  const rel = (p: readonly number[]): Vec3 => [r3((p[0] - origin[0]) * S), r3((p[1] - origin[1]) * S), r3((p[2] - origin[2]) * S)];
  const inherited = inheritedLaunch(d);
  layer = settledPicture(layer, d);
  if (inherited) { d = inherited; if (!report.some(r => r.item === layer.nodeId && r.message === INHERITED_MESSAGE)) report.push({ level: 'approximated', item: layer.nodeId, message: INHERITED_MESSAGE }); }
  const em = d.emission;
  let direction: Vec3 = [0, 1, 0], speed: [number, number] = [0, 0], spread = 0, partSize: Vec3 = [0.2, 0.2, 0.2];
  if (em) {
    const a = em.axis, n = Math.hypot(a[0], a[1], a[2]) || 1;
    direction = [a[0] / n, a[1] / n, a[2] / n];
    speed = [r3(em.speed.min * S), r3(em.speed.max * S)];
    spread = em.shape === 'cone' ? deg(em.coneAngle) : 0;
    const rr = Math.max(0.05, em.radius * S * 2);
    partSize = em.shape === 'cone' || em.shape === 'disc' ? [rr, 0.05, rr] : [rr, rr, rr];
  } else if (d.initialVelocity.kind === 'vector') {
    const v = d.initialVelocity.value, n = Math.hypot(v[0], v[1], v[2]);
    if (n > 1e-9) direction = [v[0] / n, v[1] / n, v[2] / n];
    speed = [r3(n * S), r3(n * S)];
  } else speed = [r3(d.initialVelocity.speed * S), r3(d.initialVelocity.speed * S)];
  let acceleration: Vec3 = [0, 0, 0], drag = 0, inward = false, from: Launch['from'] = em?.shape === 'sphere' || em?.shape === 'disc' ? 'outward' : 'direction';
  const steered = !!em && !d.attachToSource && !em.followMotion && !em.axes && !d.operators.some(o => o.kind === 'flow') && d.operators.some(o => o.kind in LOST_FORCES);
  const flights = steered || d.operators.some(o => o.kind === 'ground' && o.mode === 'kill') ? flightsOf(d) : undefined, fitted = steered && !!flights;
  for (const op of d.operators) {
    if (op.kind === 'gravity') acceleration = [acceleration[0] + op.acceleration[0] * S, acceleration[1] + op.acceleration[1] * S, acceleration[2] + op.acceleration[2] * S];
    else if (op.kind === 'drag') drag += op.coefficient / Math.LN2;
    else if (fitted && op.kind in LOST_FORCES) report.push({ level: 'approximated', item: layer.nodeId, message: `${LOST_FORCES[op.kind]} has no Roblox equivalent: the particles leave so that they travel about as far and as wide as in the editor, along straighter lines.` });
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
    else if (op.kind === 'ground' && op.mode === 'kill' && flights) report.push({ level: 'approximated', item: layer.nodeId, message: 'Particles the floor removes in the editor end after about the same time in Roblox, wherever its floor is.' });
    else if (op.kind === 'ground') report.push({ level: 'dropped', item: layer.nodeId, message: `Ground ${op.mode} is dropped: Roblox particles pass through the floor.` });
  }
  // Removed early (the floor, the middle of a pull): the looks over life stop at that share of it too.
  const lived = flights?.cut?.share ?? 1, whole: [number, number] = [d.lifetimeTicks.min, d.lifetimeTicks.max];
  const life = (flights?.cut?.life ?? whole).map(t => r3(t / TICKS_PER_SECOND)) as [number, number], wholeLife = (whole[0] + whole[1]) / 2 / TICKS_PER_SECOND;
  let sway: [number, Vec3][] | undefined, astray = false;
  if (fitted && em) {
    const { launch } = fitLaunch(flights!, { from, direction, spread, speed: [em.speed.min, em.speed.max], pull: acceleration.map(v => v / S) as Vec3, drag: drag * Math.LN2 }, from === 'direction' ? undefined : em.shape === 'disc' ? 'disc' : 'ball');
    ({ from, direction, spread } = launch);
    speed = launch.speed.map(v => r3(v * S)) as [number, number];
    acceleration = launch.pull.map(v => v * S) as Vec3;
    drag = launch.drag / Math.LN2;
    astray = headingMatch(flights!, launch, em.shape === 'disc') < SAME_HEADING;
    sway = d.operators.some(o => o.kind === 'noise') ? wanderOf(flights!, launch) : undefined;
  }
  if (inward && em) {
    from = 'inward';
    // Reach the centre at about the end of the life (Roblox cannot kill on arrival); drag would stall them short.
    const v = (em.radius * S) / Math.max(0.1, (life[0] + life[1]) / 2);
    speed = [r3(v * 0.85), r3(v * 1.1)];
    drag = 0;
  }
  const sizeCurve = compileLifeCurve(layer.sizeOverLife);
  const ts = lifeTimes(...[layer.sizeOverLife.keys.map(k => k.x), layer.opacityOverLife.keys.map(k => k.x), glow?.opacityOverLife.keys.map(k => k.x), layer.colorOverLife.stops.map(s => s.position), dissolveTimes(layer.dissolve)].map(xs => xs?.map(x => x / lived)));
  const opacityCurve = compileLifeCurve(layer.opacityOverLife), looksAt = bentTimes(ts, t => sampleLifeCurve(opacityCurve, t * lived) * dissolveFade(layer.dissolve, t * lived));
  const mid = ((d.size.min + d.size.max) / 2) * S, env = ((d.size.max - d.size.min) / 2) * S;
  const grey = layer.sprite ? greyTextured(layer.sprite.sheet, layer.grade, layer.hueShift) : undefined;
  if (grey) report.push(greyNote(layer.nodeId, layer.sprite!.sheet.file, grey.file));
  // A coloured sheet the editor shows as is: a recoloured copy (VfxColor / VfxHueShift) swaps to its grey variant at
  // play time, or the sheet's own colour (an orange flame) stays put while only the white tint turns.
  const recolorSheet = !grey && layer.sprite ? sheetGrey(layer.sprite.sheet) : undefined;
  const velocityAligned = layer.alignment === 'velocity';
  // Flat world-facing sprites (ground rings): Roblox VelocityPerpendicular faces a particle along its velocity, so a
  // sprite that barely moves (under FLAT_MAX_DRIFT_M over its life) gets a creep speed along its axis and lies flat,
  // its slow drift dropped. One that rises along its own axis is flat across its velocity already. Others face the camera.
  const drift = speed[1] * life[1];
  const along = layer.worldAxis[0] * direction[0] + layer.worldAxis[1] * direction[1] + layer.worldAxis[2] * direction[2];
  const rising = layer.alignment === 'worldAxis' && from === 'direction' && Math.abs(along) > 0.98 && spread < FLAT_MAX_SPREAD && speed[0] > 0 && acceleration.every(v => Math.abs(v) < 1e-6) && !inward;
  const flat = !rising && layer.alignment === 'worldAxis' && drift < FLAT_MAX_DRIFT_M * S && acceleration.every(v => Math.abs(v) < 1e-6) && !inward;
  if (flat && speed[1] >= 0.05) report.push({ level: 'approximated', item: layer.nodeId, message: `Flat sprites lie flat in Roblox only while still: their slow drift (up to ${r3(drift / S)} m) is dropped.` });
  if (flat) { from = 'direction'; direction = layer.worldAxis.map(r3) as Vec3; speed = [FLAT_CREEP_SPEED, FLAT_CREEP_SPEED]; spread = 0; drag = 0; }
  else if (!rising && layer.alignment === 'worldAxis') report.push({ level: 'approximated', item: layer.nodeId, message: 'Flat world-facing sprites that move face the camera in Roblox (only still ones, and ones moving straight along their axis, lie flat).' });
  const stretch = velocityAligned && layer.stretchRatio > 1.05 ? stretchToSquash(layer.stretchRatio) : undefined;
  const squash = stretch && [0, 1].map(t => ({ t, v: stretch.squash, e: 0 }));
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
    if (!op || !('gain' in op) || !op.gain?.some(g => g !== 1) || inward || fitted) continue;
    const full = kind === 'gravity' ? acceleration[1] : drag, keyed = tracks.some(t => t.property === property);
    const sideways = op.kind === 'gravity' && Math.hypot(op.acceleration[0], op.acceleration[2]) > 1e-6;
    if (ops.length > 1 || keyed || sideways) { report.push({ level: 'approximated', item: layer.nodeId, message: `A force strength that changes over time (${kind}) is exported at full strength.` }); continue; }
    const keys: [number, number][] = [];
    op.gain.forEach((g, i) => { const v = r3(full * g), last = keys.at(-1); if (v === last?.[1]) return; if (last && last[0] < i - 1) keys.push([i - 1, last[1]]); keys.push([i, v]); });
    tracks.push({ property, keys });
  }
  const keyTicks = [...new Set((layer.animation ? [...layer.animation.numbers, ...layer.animation.colors] : []).flatMap(t => t.keys.map(k => k[0])))].sort((a, b) => a - b);
  // Streaks and sprites on the move cover too little of their cell, or too long a way, to lie over one another.
  const crowd = velocityAligned || d.sourceTrack ? undefined : (t: number) => overlap({
    from, flat: em?.shape === 'disc' || flat, radius: (em?.radius ?? 0) * S, speed, size: at => mid * sampleLifeCurve(sizeCurve, at * lived), spread, life: (life[0] + life[1]) / 2, drag, pull: acceleration,
    bursts: d.bursts, perSecond: d.rate?.perSecond ?? 0,
  }, t);
  const keyed = keyTicks.length ? keyTicks.map(tick => { return { tick, looks: looksOver(layerAt(layer, tick), looksAt, grey?.hue, lived, undefined, crowd).looks }; }) : undefined;
  const additive = layer.blend === 'additive', { looks, plain } = looksOver(layer, looksAt, grey?.hue, lived, glow, crowd), brightness = brightnessFor([...looks, ...(keyed ?? []).flatMap(f => f.looks)], additive);
  const middle = (life[0] + life[1]) / 4, climb = (from === 'direction' ? ((speed[0] + speed[1]) / 2) * direction[1] * middle : 0) + (acceleration[1] * middle * middle) / 2;
  const cut = layer.groundFade && !velocityAligned && !flat && !rising && !d.sourceTrack
    ? aboveFloor(d.sourcePosition[1] + climb / S, (mid / S / 2) * sampleLifeCurve(sizeCurve, lived / 2) * SEEN_RADIUS, layer.groundFade) : undefined;
  const size: RbxNumberKey[] = looksAt.map((t, i) => { const k = sampleLifeCurve(sizeCurve, t * lived) * looks[i].wide * (stretch?.sizeScale ?? 1) * (cut?.size ?? 1); return { t, v: r3(mid * k), e: r3(env * k) }; });
  const { color, transparency } = sequences(looks, looksAt, brightness, additive), colorFrames = keyed?.map(f => ({ tick: f.tick, ...sequences(f.looks, looksAt, brightness, additive) }));
  return {
    name,
    position: rel(d.sourceTrack ? d.sourceTrack.positions[0] : d.sourcePosition).map((v, i) => r3(i === 1 && cut ? v + cut.up * S : v)) as Vec3,
    direction: direction.map(r3) as Vec3,
    partSize: partSize.map((v, i) => r3(em?.shape === 'disc' && from === 'outward' && i !== 1 ? v * DISC_WIDER : v)) as Vec3,
    ...shapeOf(em?.shape ?? 'point', from),
    spreadAngle: [r3(spread), r3(spread)],
    speed, lifetime: life,
    acceleration: acceleration.map(r3) as Vec3,
    drag: r3(drag),
    size, transparency, color,
    ...(squash ? { squash } : {}),
    lightEmission: layer.blend === 'additive' ? 1 : 0,
    lightInfluence: 0,
    brightness: r3(brightness),
    ...flipbookOf(layer, wholeLife, report, grey?.file),
    ...(recolorSheet ? { recolorTexture: { key: flipbookOf(layer, wholeLife, [], recolorSheet.file).textureKey!, hue: hex(recolorSheet.hue) } } : {}),
    orientation: astray && velocityAligned ? 'FacingCamera' : velocityAligned ? 'VelocityParallel' : flat || rising ? 'VelocityPerpendicular' : 'FacingCamera',
    // Velocity-aligned sprites ignore spin in the editor (the direction of travel sets their angle); a roll here
    // turned flame tongues into spiky stars (user 2026-09-30). No spin = upright.
    // VelocityParallel lays the texture's side along the motion; +90 puts its top (flame tip, streak head) there
    // (checked in Studio 2026-09-30: the flamethrower's tongues flow along the jet at 90, stand upright at 0).
    rotation: astray && velocityAligned ? [-180, 180] : velocityAligned ? [VELOCITY_PARALLEL_ROTATION, VELOCITY_PARALLEL_ROTATION]
      : spin ? [r3(deg(spin.rotation.min)), r3(deg(spin.rotation.max))] : [0, 0],
    rotSpeed: spin && !velocityAligned ? [r3(deg(spin.angularVelocity.min)), r3(deg(spin.angularVelocity.max))] : [0, 0],
    zOffset: 0, order: drawOrder(layer),
    lockedToPart: d.attachToSource === true,
    rate: rateTrack(d, duration),
    plainColor: plain,
    bursts: d.bursts.filter(b => b.count > 0).map(b => ({ tick: b.tick, count: b.count, ...(b.position ? { position: rel(b.position) } : {}) })),
    ...(path ? { path } : {}),
    // Axis follows motion (editor axisMode motion*): the player turns the Part's Top along its path each tick.
    ...(path && d.emission?.followMotion ? { follow: d.emission.followMotion === 'backward' ? -1 : 1 } : d.emission?.axes && !flat ? { aim: changedTicks(d.emission.axes[0], a => a.map(r3) as Vec3) } : sway && !flat && !path ? { aim: steadyTurn(sway, duration) } : {}),
    ...(tracks.length ? { tracks } : {}),
    ...(colorFrames ? { colorFrames } : {}),
  };
}

/** Stretched sprites whose copied flight points elsewhere (headingMatch; two random directions give 0.5) lie every way instead of along it. */
const SAME_HEADING = 0.85;
/**
 * The editor fades sprites out where they meet the floor (groundFade): of a cloud lying on it the upper half shows.
 * Roblox shows all of it, twice the cloud. Drawn as a round sprite as large as the part that shows, in its middle:
 * `size` = that share of the width, `up` = how far it moves, both for a sprite of radius `r` whose middle is at `height`.
 */
export function aboveFloor(height: number, r: number, fade: number): { size: number; up: number } {
  const x = Math.min(1, Math.max(-0.5, (height - fade / 2) / Math.max(1e-6, r)));
  const share = 1 - (Math.acos(x) - x * Math.sqrt(1 - x * x)) / Math.PI;
  return { size: Math.sqrt(share), up: (r * 2 * (1 - x * x) ** 1.5) / (3 * Math.PI * share) };
}
/** The part of a soft picture's half-width that is seen. */
const SEEN_RADIUS = 0.8;

/** The player holds a direction until the next one: a turn every few ticks looks smooth. */
const TURN_TICKS = 6;
function steadyTurn(track: [number, Vec3][], duration: number): [number, Vec3][] {
  const out: [number, Vec3][] = [];
  for (let tick = 0; tick < duration; tick += TURN_TICKS) {
    const i = track.findIndex(([t]) => t > tick), b = track[i < 0 ? track.length - 1 : i], a = track[i < 0 ? track.length - 1 : Math.max(0, i - 1)], u = a === b ? 0 : (tick - a[0]) / (b[0] - a[0]);
    const d = a[1].map((v, k) => v + (b[1][k] - v) * u), n = Math.hypot(...d) || 1;
    out.push([tick, d.map(v => r3(v / n)) as Vec3]);
  }
  return out;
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
 * above 2, and not at all at low graphics quality. Bright camera-facing cores get a big faint soft-glow halo instead:
 * ONE particle locked to the emitter for the core's whole active window:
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
  // The halo of a lone core grows and fades with it: a charge that starts as a dot had its full halo from the start.
  const lone = !e.rate.length && e.bursts.length === 1 && e.bursts[0].count === 1;
  const { squash: _s, tracks: _t, colorFrames: _c, path: _p, flipbook: _f, recolorTexture: _r, ...rest } = e;
  return {
    ...rest, ...(e.path ? { path: e.path } : {}), name: `${e.name}_${suffix}`,
    textureKey: SOFT_DISC,
    size: lone ? e.size.map(k => ({ t: k.t, v: r3(k.v * sizeScale), e: 0 })) : [{ t: 0, v: r3(peak * 0.6), e: 0 }, { t: 0.15, v: r3(peak), e: 0 }, { t: 1, v: r3(peak * 0.8), e: 0 }],
    transparency: lone ? e.transparency.map(k => ({ t: k.t, v: r3(1 - alpha * (1 - k.v)), e: 0 })) : [{ t: 0, v: 1, e: 0 }, { t: 0.08, v: r3(1 - alpha), e: 0 }, { t: 0.85, v: r3(1 - alpha), e: 0 }, { t: 1, v: 1, e: 0 }],
    color: color.length ? [{ t: 0, c: color[0].c }, { t: 1, c: color[color.length - 1].c }] : color,
    lifetime: [life, life], rate: [], bursts: [{ tick: start, count: 1 }],
    lightEmission: 1, brightness: 1, orientation: 'FacingCamera', rotation: [0, 0], rotSpeed: [0, 0],
    speed: [0, 0], spreadAngle: [0, 0], acceleration: [0, 0, 0], drag: 0, lockedToPart: true, partSize: POINT,
  };
}
/** A burst of at least this many bright sparks lights the air around it in the editor (their blooms add up); studs its glow is wide at first, and its opacity. */
const CROWD = 20, CROWD_GLOW_WIDTH = 4, CROWD_GLOW_ALPHA = 0.35;
/** One soft glow per such burst, growing with the sparks and gone before they are; undefined without one. */
export function crowdGlow(e: RbxEmitter, color: RbxColorKey[]): RbxEmitter | undefined {
  const bursts = e.bursts.filter(b => b.count >= CROWD).map(b => ({ ...b, count: 1 }));
  if (!bursts.length || !color.length) return undefined;
  const life = ((e.lifetime[0] + e.lifetime[1]) / 2) * 0.7, brake = Math.max(1e-3, e.drag * Math.LN2), speed = (e.speed[0] + e.speed[1]) / 2;
  const { c } = color.filter(k => k.t <= 0.4).at(-1)!; // while they still glow
  const width = (t: number) => r3(CROWD_GLOW_WIDTH + (2 * speed * (1 - Math.exp(-brake * t * life))) / brake);
  // It flies with the middle of the sparks: a fountain's glow stayed behind on the floor.
  const ahead = e.shape === 'Sphere' ? 0 : speed * Math.cos((Math.min(90, e.spreadAngle[0] * (2 / 3)) * Math.PI) / 180);
  const { squash: _s, tracks: _t, colorFrames: _c, flipbook: _f, recolorTexture: _r, ...rest } = e;
  return {
    ...rest, name: `${e.name}_glow`, textureKey: SOFT_DISC, bursts, rate: [], lifetime: [r3(life), r3(life)],
    size: [0, 0.25, 0.5, 1].map(t => ({ t, v: width(t), e: 0 })),
    transparency: [[0, 1], [0.1, 1 - CROWD_GLOW_ALPHA], [0.6, 1 - CROWD_GLOW_ALPHA * 0.7], [1, 1]].map(([t, v]) => ({ t, v: r3(v), e: 0 })),
    color: [{ t: 0, c }, { t: 1, c }],
    lightEmission: 1, brightness: 1, orientation: 'FacingCamera', rotation: [0, 0], rotSpeed: [0, 0], speed: [r3(ahead), r3(ahead)], spreadAngle: [0, 0], partSize: POINT,
  };
}
/** The glow is soft whatever the core is: its own hard disc made a second, bigger disc, a ring a second ring. */
const SOFT_DISC = 'soft-glow.png#1';
/** Halo and hot centre emit from one point (spread over the emitter volume they drew a cluster of dots). */
const POINT: Vec3 = [0.05, 0.05, 0.05];
