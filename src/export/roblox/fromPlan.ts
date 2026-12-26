// Roblox exporter, step 1: our compiled effect → RobloxEffect (types.ts). Reads the same plans the preview draws
// (compileParticlePreview + compilePathPreview per tick), so an export matches what the editor shows as closely as
// Roblox's native ParticleEmitter / Beam / PointLight allow. Every approximation or loss goes into `report`.
import type { EffectDocumentV2 } from '../../model/types.ts';
import type { ParticlePreviewLayer } from '../../graph/particlePlan.ts';
import { compileParticlePreview, type PointLightLayer } from '../../graph/toParticles.ts';
import { compileLifeCurve } from '../../render/billboardLife.ts';
import { lightTrack } from '../../graph/lightIntensity.ts';
import { shakeTracks } from '../../graph/cameraShake.ts';
import { lostLooks } from '../lostLooks.ts';
import { ONE_COLOR, sharedReport } from '../report.ts';
import type { ImportedFile } from '../bodies.ts';
import { bakeMeshes } from './meshBake.ts';
import { layerTint, settledColor } from '../../graph/pathColor.ts';
import { engineParts, partsReport } from '../engineParts.ts';
import { flowKeys } from '../flowKeys.ts';
import { flowRiders } from './flowRiders.ts';
import { rankOrders } from '../drawOrder.ts';
import type { RbxColorKey, RbxEmitter, RbxLight, RbxMeshLayer, RbxReportItem, RbxStepTrack, RobloxEffect, Vec3 } from './types.ts';
import { hex, r3, S, safeName } from './convert.ts';
import { crowdGlow, emitterFrom, glowOf, glowOver, HALO_ALPHA_MAX, HALO_ALPHA_PER_EMISSION, HALO_MIN_EMISSION, HALO_SIZE } from './emitters.ts';
import { beamsFrom, shownBeams } from './beams.ts';
import { trailsFrom } from './trails.ts';

/**
 * Debris: a burst of at least this many lit rock pieces (one piece is a prop, like the flamethrower barrel) whose median
 * piece is at most this big in studs (Meteor rocks 0.44, chips 0.14; earth-upheaval stones ~1 keep their shading).
 */
const DEBRIS_MIN_PIECES = 4, DEBRIS_MAX_STUDS = 0.75;

/** Studs between two layers of the draw order: enough for Roblox to sort them, too little to show through a wall. */
const Z_OFFSET_STEP = 0.02, Z_OFFSET_MAX = 0.5;

/**
 * Lit rock debris shows form in the editor because its preview has a studio key light (PreviewViewport); a Roblox place
 * has only its own lighting, so Meteor's rocks read as a black clump in a dark place (2026-10-17). A fill PointLight
 * barely lit them and pooled light on the floor; Neon draws each rock at its own colour in any lighting, as an evenly
 * lit rock in the editor (no shading).
 */
function unlitDebris(m: RbxMeshLayer): boolean {
  if (!m.castShadow || m.material !== 'Slate' || m.pieces.length < DEBRIS_MIN_PIECES) return false;
  const sizes = m.pieces.flatMap(p => p.frames.map(f => Math.max(...f.size))).sort((a, b) => a - b);
  if (sizes[sizes.length >> 1] > DEBRIS_MAX_STUDS) return false;
  // Mesh chips are seen up close beside the big stones: Neon would make them look lit from inside in a dark game.
  if (m.shape === 'Mesh') { m.material = 'SmoothPlastic'; return false; }
  m.material = 'Neon';
  m.castShadow = false;
  return true;
}

/** Preview intensity -> Roblox PointLight Brightness. 0.15 lit the whole grid floor (feature grid light row and the Arcane
 *  side-by-side both found the floor pools too strong, 2026-10-29). */
export const ROBLOX_LIGHT_SCALE = 0.1;
/** Roblox light falls off almost linearly to its range; the editor's (inverse square) pool is about half as wide. */
export const ROBLOX_LIGHT_RANGE = 0.5;

/** A sprite this many studs nearer the camera at most: any more would show through whoever stands in front of the effect. */
const MAX_FLOOR_LIFT = 8;
/** The same for a ribbon: it is drawn from its new place, so more shows it in the wrong one. */
const MAX_BEAM_LIFT = 0.5;
/** The halo of a flash is the editor's bloom, which covers whatever stands before it too. */
const MAX_GLOW_LIFT = 20;
/** Share of a sprite's radius that shows: smoke fades out half way, a glow on a dark floor is seen almost to its edge. */
const SEEN_SMOKE = 0.5, SEEN_GLOW = 0.8;
/** The camera angle (radians above the floor) at which a sprite must clear the floor. */
const FLOOR_VIEW = 0.6;
/**
 * The editor blends big soft sprites into the floor; Roblox cuts them there in a straight line (mist of the frost nova,
 * 2026-12-25). Moved this many studs toward the camera they clear it.
 */
function floorLift(e: RbxEmitter): number {
  if (e.orientation !== 'FacingCamera') return 0;
  const low = Math.min(...[e.position, ...(e.path ?? []).map(p => p[1]), ...e.bursts.flatMap(b => (b.position ? [b.position] : []))].map(p => p[1]));
  const radius = Math.max(...e.size.map(k => k.v + k.e)) / 2 * (e.lightEmission > 0.5 ? SEEN_GLOW : SEEN_SMOKE);
  return Math.min(e.lightEmission > 0.5 ? MAX_GLOW_LIFT : MAX_FLOOR_LIFT, Math.max(0, (radius * Math.cos(FLOOR_VIEW) - Math.max(0, low)) / Math.sin(FLOOR_VIEW)));
}

function lightFrom(l: PointLightLayer, origin: Vec3, duration: number, report: RbxReportItem[]): RbxLight {
  const rel = (p: readonly number[]): Vec3 => [r3((p[0] - origin[0]) * S), r3((p[1] - origin[1]) * S), r3((p[2] - origin[2]) * S)];
  // Preview intensity (candela-like, ~20 typical) -> Roblox Brightness (~0..5).
  const tint = layerTint(l, l.pathTrack ?? 0, l);
  if ((l.pathTint || l.colorOverWindow) && !report.some(r => r.item === l.nodeId && r.message === ONE_COLOR)) report.push({ level: 'approximated', item: l.nodeId, message: ONE_COLOR });
  const brightness: RbxStepTrack = lightTrack(l, compileLifeCurve(l.intensityOverWindow), duration, v => Math.round(v * ROBLOX_LIGHT_SCALE * 20) / 20, tint.gain);
  const range = l.range * S * ROBLOX_LIGHT_RANGE;
  if (range > 60) report.push({ level: 'approximated', item: l.nodeId, message: `Light range ${r3(range)} studs is capped at Roblox's 60.` });
  return {
    name: safeName(l.nodeId), color: hex(tint.color).map(r3) as [number, number, number], range: r3(Math.min(60, range)), position: rel(l.position), brightness,
    ...(l.track ? { path: l.track.positions.map((p, i) => [l.track!.startTick + i, rel(p)] as [number, Vec3]) } : {}),
  };
}

/** Converts a validated document into the Roblox IR. Fails only when the effect itself does not compile.
 *  `file` gives the bytes of imported 3D models (their size and colour). */
export function robloxEffectFrom(doc: EffectDocumentV2, file?: ImportedFile): { ok: true; value: RobloxEffect } | { ok: false; message: string } {
  const plan = compileParticlePreview(doc, { ribbonsHandled: true, audioHandled: true });
  if (!plan.ok) return { ok: false, message: plan.errors.map(e => e.message).join(' ') };
  const report: RbxReportItem[] = sharedReport(lostLooks(plan.value, { sprites: ['opacity', 'emission', 'hueShift', 'color', 'colorOverLife', 'grade'] }), ['groundFade']);
  for (const l of plan.value.layers) if (l.groundFade) report.push({ level: 'approximated', item: l.nodeId, message: 'The soft fade where a sprite meets the floor becomes a smaller sprite, as large as the part above the floor, pushed toward the camera so the floor does not cut it.' });
  const src = doc.anchors.find(a => a.id === 'source')?.position ?? [0, 0, 0];
  const origin: Vec3 = [src[0], 0, src[2]]; // Source anchor over the floor: Roblox origin = where the effect stands.
  const systems = new Map(plan.value.systems.map(s => [s.id, s.descriptor]));
  const usedBy = new Map<string, string>(), names = new Set<string>();
  const unique = (base: string) => { let n = safeName(base), i = 2; while (names.has(n)) n = `${safeName(base)}_${i++}`; names.add(n); return n; };
  const emitters: RbxEmitter[] = [];
  const emittersBySystem = new Map<string, RbxEmitter[]>();
  const glows = new Map<ParticlePreviewLayer, ParticlePreviewLayer>();
  for (const body of plan.value.layers) { const glow = plan.value.layers.find(l => l !== body && glowOver(body, l)); if (glow && ![...glows.values()].includes(glow)) glows.set(body, glow); }
  for (const layer of plan.value.layers) {
    const d = systems.get(layer.systemId);
    if (!d) continue;
    if ([...glows.values()].includes(layer)) { report.push({ level: 'info', item: layer.nodeId, message: 'Drawn over the same particles as a darker layer: its glow is part of that layer\'s colour in Roblox.' }); continue; }
    const shared = usedBy.get(layer.systemId);
    if (shared) report.push({ level: 'approximated', item: layer.nodeId, message: `Shares its particles with ${shared} in the editor; in Roblox it emits its own (same timing and look, different random particles).` });
    else usedBy.set(layer.systemId, layer.nodeId);
    const at = (k: number) => (layer.pathTint ? { ...layer, color: settledColor(layer.color, layer.pathTint, k) } : layer);
    if (layer.pathTint) report.push({ level: 'approximated', item: layer.nodeId, message: 'Colour by path / colour over window: each path exports the colour it settles on (the fade from the original colour is not exported).' });
    const parts = engineParts(d);
    report.push(...partsReport(d, parts).map(message => ({ level: 'approximated' as const, item: layer.nodeId, message })));
    const own = parts.flatMap(p => {
      const e = emitterFrom(at(p.path), p.d, origin, plan.value.durationTicks, unique(layer.nodeId + p.suffix), report, glows.get(layer)), flow = flowKeys(p.d);
      return flow ? flowRiders(e, { ...flow, keys: flow.keys.map(([t, o]): [number, Vec3] => [t, o.map(v => v * S) as Vec3]) }, p.d.lifetimeTicks, plan.value.durationTicks) : [e];
    });
    // The glow companions mark one steady core; a stream has none.
    const stream = parts.some(p => flowKeys(p.d));
    const sent: RbxEmitter[] = [];
    for (const e of own) {
      const { plainColor, ...main } = e as RbxEmitter & { plainColor?: RbxColorKey[] };
      sent.push(main);
      if (!stream && layer.blend === 'additive' && layer.emission >= HALO_MIN_EMISSION && main.orientation === 'FacingCamera' && plainColor) {
        // The editor's bloom around a bright camera-facing core: a big soft halo.
        const halo = glowOf(main, plainColor, 'halo', HALO_SIZE, Math.min(HALO_ALPHA_MAX, HALO_ALPHA_PER_EMISSION * layer.emission));
        emitters.push(main, ...(halo ? [halo] : []));
      } else {
        const glow = !stream && layer.blend === 'additive' && layer.emission >= HALO_MIN_EMISSION && plainColor ? crowdGlow(main, plainColor) : undefined;
        emitters.push(main, ...(glow ? [glow] : []));
      }
      if (layer.blend === 'additive' && layer.emission >= HALO_MIN_EMISSION && main.orientation === 'FacingCamera' && plainColor) {
        if (!report.some(r => r.item === layer.nodeId && r.message.startsWith('Glow halo'))) report.push({ level: 'approximated', item: layer.nodeId, message: 'Glow halo: the editor blooms this bright layer; Roblox gets a soft-glow companion emitter instead.' });
      }
    }
    if (!emittersBySystem.has(layer.systemId)) emittersBySystem.set(layer.systemId, sent);
  }
  const { trails, bakedBeams, streaks } = trailsFrom(plan.value, systems, emittersBySystem, origin, unique, report);
  emitters.push(...streaks);
  const meshes = bakeMeshes(plan.value.meshes, systems, origin, plan.value.durationTicks, unique, report, file);
  // Screen flashes: a full-screen ScreenGui frame the player fades on the client (they were dropped; feature grid 2026-10-30).
  const flashes = plan.value.presentation.flashes.map(f => [f.tick, f.durationTicks, ...[1, 3, 5].map(i => r3(parseInt(f.color.srgb.slice(i, i + 2), 16) / 255)), r3(f.alpha)] as [number, number, number, number, number, number]);
  if (flashes.length) report.push({ level: 'approximated', item: 'presentation', message: 'Screen flashes become a full-screen ScreenGui frame on the client (server-side players draw none).' });
  const shake = shakeTracks(plan.value.presentation.impulses, plan.value.durationTicks).map(t => ({ tick: t.tick, frames: t.frames.map(([x, y, z, roll]) => [r3(x * S), r3(y * S), r3(z * S), r3(roll)] as [number, number, number, number]) }));
  if (shake.length) report.push({ level: 'info', item: 'presentation', message: 'The effect shakes the player\'s camera (client only, fading out with distance); options.cameraShake scales it, 0 turns it off.' });
  const lights = plan.value.lights.map(l => lightFrom(l, origin, plan.value.durationTicks, report));
  for (const m of meshes) if (unlitDebris(m)) report.push({ level: 'approximated', item: m.name, message: 'Lit rock debris is Neon at its own colour (no shading): the editor lights it with a studio key light, and in a dark Roblox place it rendered black.' });
  const beams = shownBeams([...beamsFrom(doc, origin, report), ...bakedBeams]);
  rankOrders([...emitters, ...beams]);
  // A layer drawn later stays in front of the ones before it, so it moves at least as far as they do. A Beam hardly:
  // unlike a particle it is drawn from its new place, and a ring 8 studs nearer floated larger above its flash.
  let lift = 0;
  for (const l of [...emitters, ...beams].sort((a, b) => (a.order ?? 0) - (b.order ?? 0))) {
    const onFloor = 'flat' in l ? l.flat : 'orientation' in l && l.orientation === 'VelocityPerpendicular';
    const own = !onFloor && 'orientation' in l ? floorLift(l) : 0;
    lift = Math.max(lift, Math.min(MAX_FLOOR_LIFT, own));
    l.zOffset = r3(Math.min(Z_OFFSET_MAX, (l.order ?? 0) * Z_OFFSET_STEP) + (onFloor ? 0 : 'orientation' in l ? Math.max(lift, own) : Math.min(MAX_BEAM_LIFT, lift)));
    delete l.order;
  }
  report.push({ level: 'info', item: 'scale', message: `1 m = ${r3(S)} studs; the effect origin (model pivot) is the floor point under the Source anchor, so the effect starts ${r3(src[1] * S)} studs above it. Without source/target options it plays exactly as authored; with them it re-aims (see targeting).` });
  const textures = [...new Set([...emitters.flatMap(e => [e.textureKey, e.recolorTexture?.key]), ...beams.map(b => b.textureKey), ...trails.map(t => t.textureKey)].filter((x): x is string => !!x))];
  const rel = (p: readonly number[]): Vec3 => [r3((p[0] - origin[0]) * S), r3((p[1] - origin[1]) * S), r3((p[2] - origin[2]) * S)];
  const tgt = doc.anchors.find(a => a.id === 'target')?.position ?? src;
  const flight = [...plan.value.followers].sort((a, b) => b.travelTicks - a.travelTicks)[0];
  report.push({ level: 'info', item: 'targeting', message: 'Aim it in Roblox with EffectPlayer.play(model, nil, { source = casterPosition, target = hitPosition, speed = studsPerSecond }): the effect stretches from the caster to the target and the flight is retimed to that speed.' });
  return { ok: true, value: {
    name: safeName(doc.name || 'Effect'), durationTicks: plan.value.durationTicks, studsPerMeter: r3(S), emitters, beams, lights,
    anchors: { source: rel(src), target: rel(tgt) },
    ...(flight ? { travel: { startTick: flight.startTick, travelTicks: flight.travelTicks } } : {}),
    trails, meshes, ...(flashes.length ? { flashes } : {}), ...(shake.length ? { shake } : {}),
    textures, report,
  } };
}
