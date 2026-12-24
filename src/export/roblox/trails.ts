// Particle trails -> Roblox: a native Trail behind one moving head, baked Beam frames, or stretched particles.
import { TICKS_PER_SECOND } from '../../model/types.ts';
import type { ColorValue } from '../../model/types.ts';
import type { ParticlePreviewPlan, ParticleTrailLayer } from '../../graph/toParticles.ts';
import type { ParticleEmitterDescriptor } from '../../runtime/particles.ts';
import { applyGrade, greyTextured, hueRotate, multiplyColors } from '../../graph/recolor.ts';
import { layerTint } from '../../graph/pathColor.ts';
import { trackValue } from '../../graph/keyframes.ts';
import { ONE_COLOR } from '../report.ts';
import { drawOrder } from '../drawOrder.ts';
import { engineParts } from '../engineParts.ts';
import { plainLayer } from '../plainLayer.ts';
import { bakeTrailFrames, trailBakeReason } from '../trailBake.ts';
import { changedTicks, pathCount } from '../onTrack.ts';
import type { RbxBeamLayer, RbxEmitter, RbxReportItem, RbxTrail, Vec3 } from './types.ts';
import { greyNote, hex, r2, r3, S, VELOCITY_PARALLEL_ROTATION } from './convert.ts';
import { emitterFrom, stretchToSquash } from './emitters.ts';
import { beamTexture, softBeamKey } from './beams.ts';

/** Most points per baked trail path in Roblox (spiral trails need about this many for three smooth turns). */
const ROBLOX_TRAIL_POINTS = 24;
/** The same for the short trails of a swarm, where every particle has one. */
const SWARM_TRAIL_POINTS = 6;

/** The player steps from key to key: one key per tick on which the value changes. */
function everyTick(keys: [number, number][]): [number, number][] {
  const out: [number, number][] = [];
  for (let t = keys[0][0]; t <= keys[keys.length - 1][0]; t++) { const v = Math.round(trackValue(keys, t) * 100) / 100; if (v !== out.at(-1)?.[1]) out.push([t, v]); }
  return out;
}

/** The trail's picture as a texture key for a Trail or streak (one cell of a sheet), and the colour drawn over it. */
function pictureOf(t: ParticleTrailLayer, report: RbxReportItem[]): { file?: string; key: { textureKey?: string }; tinted: (color: ColorValue) => ColorValue } {
  const sheet = t.sprite?.sheet, grey = sheet && greyTextured(sheet, t.grade, t.hueShift), file = grey?.file ?? sheet?.file;
  if (grey) report.push(greyNote(t.nodeId, sheet.file, grey.file));
  if (t.uvAnim) report.push({ level: 'dropped', item: t.nodeId, message: 'A picture flowing along a trail stands still on Roblox Trails.' });
  return {
    file, key: !sheet ? softBeamKey(t.blend) : { textureKey: sheet.columns * sheet.rows > 1 ? `${file}#${Math.max(0, t.sprite!.variant)}` : file },
    tinted: color => hueRotate(applyGrade(grey ? multiplyColors(color, grey.hue) : color, t.grade), t.hueShift ?? 0),
  };
}

/** `streaks`: emitters for particles that only their trails draw; emitters in `emittersBySystem` may be stretched in place. */
export function trailsFrom(plan: ParticlePreviewPlan, systems: Map<string, ParticleEmitterDescriptor>, emittersBySystem: Map<string, RbxEmitter[]>, origin: Vec3,
  unique: (base: string) => string, report: RbxReportItem[]): { trails: RbxTrail[]; bakedBeams: RbxBeamLayer[]; streaks: RbxEmitter[] } {
  // Trails: one particle riding a moving source → a native Roblox Trail; trails behind many particles → stretched
  // velocity-aligned particles on that system's emitter (Roblox cannot trail every particle).
  const trails: RbxTrail[] = [], bakedBeams: RbxBeamLayer[] = [], streaks: RbxEmitter[] = [];
  for (const t of plan.trails) {
    const d = systems.get(t.systemId);
    if (!d) continue;
    // A spiral or a width over the trail: a Roblox Trail cannot shape either, so the editor's trail is baked into beam
    // frames (src/export/trailBake.ts), as for the other engines (feature grid motion-trail-spiral / -width, 2026-10-30).
    const swarm = d.operators.some(o => o.kind === 'flow'), most = swarm ? SWARM_TRAIL_POINTS : ROBLOX_TRAIL_POINTS;
    const reason = trailBakeReason(t, d) ?? (swarm ? 'a path carrying its particles' : undefined), always = { startTick: 0, endTick: plan.durationTicks };
    const picture = pictureOf(t, report);
    if (reason) {
      const baked = bakeTrailFrames(t, d, plan.durationTicks);
      // One colour per beam layer, so paths with colours of their own each need one.
      for (let k = 0; k < (t.pathTint ? pathCount(d) : 1); k++) {
        const tint = layerTint(t, k, t.window ?? always), c = picture.tinted(tint.color), rel = (p: readonly number[]) => [(p[0] - origin[0]) * S, (p[1] - origin[1]) * S, (p[2] - origin[2]) * S];
        const frames: RbxBeamLayer['frames'] = baked.map(f => ({
          // At most `most` points per path: each segment is its own Beam, and an additive trail of many short
          // overlapping segments drew hatched (motion-trail-width, 2026-10-30).
          tick: f.tick, paths: f.paths.filter(p => !t.pathTint || p.track === k).map(p => {
            const n = p.points.length, keep = n <= most ? p.points.map((_, i) => i) : Array.from({ length: most }, (_, k) => Math.round(k * (n - 1) / (most - 1)));
            return { alpha: r3(p.alpha * (tint.gain ? trackValue(tint.gain, f.tick) : 1)), points: keep.map(i => { const v = rel(p.points[i]); return [r2(v[0]), r2(v[1]), r2(v[2]), r3(p.widths[i] * S)] as [number, number, number, number]; }) };
          }),
        }));
        bakedBeams.push({
          name: unique(t.nodeId), color: hex(c).map(r3) as [number, number, number], transparency: r3(1 - Math.min(1, t.opacity * t.color.alpha)),
          lightEmission: t.blend === 'additive' ? 1 : 0, brightness: r3(1 + t.emission), ...beamTexture(t, picture.file, report),
          textureMode: 'Stretch', textureLength: 1, textureSpeed: 0, zOffset: 0, order: drawOrder(t), frames,
          maxSegments: Math.max(0, ...frames.map(f => (f.paths ?? []).reduce((n, p) => n + p.points.length - 1, 0))),
        });
      }
      report.push({ level: 'approximated', item: t.nodeId, message: `A trail with ${reason} is baked from the editor into Beam frames (a Roblox Trail cannot shape it).` });
      continue;
    }
    const births = d.bursts.reduce((n, b) => n + b.count, 0);
    if (d.attachToSource && d.sourceTrack && !d.rate && births <= 2) {
      if (t.pathTint || t.colorOverWindow) report.push({ level: 'approximated', item: t.nodeId, message: ONE_COLOR });
      for (const [ti, track] of [d.sourceTrack, ...(d.extraSourceTracks ?? [])].entries()) {
        const start = Math.min(...d.bursts.map(b => b.tick));
        const rel = (p: readonly number[]): Vec3 => [r3((p[0] - origin[0]) * S), r3((p[1] - origin[1]) * S), r3((p[2] - origin[2]) * S)];
        const path = changedTicks(track, rel);
        const tint = layerTint(t, ti, t.window ?? always), c = picture.tinted(tint.color), base = r3(1 - Math.min(1, t.opacity * t.color.alpha));
        const fade = Math.min(0.95, Math.max(0.05, t.endFade));
        trails.push({
          name: unique(t.nodeId), position: path[0]?.[1] ?? rel(d.sourcePosition), path,
          window: [start, Math.min(plan.durationTicks, start + d.lifetimeTicks.max)],
          lifetime: r3(t.historyTicks / TICKS_PER_SECOND), width: r3(t.width * S), color: hex(c).map(r3) as [number, number, number],
          transparency: [{ t: 0, v: base, e: 0 }, { t: r3(1 - fade), v: base, e: 0 }, { t: 1, v: 1, e: 0 }],
          widthScale: [{ t: 0, v: 1, e: 0 }, { t: 1, v: 0.3, e: 0 }],
          lightEmission: t.blend === 'additive' ? 1 : 0, brightness: r3(1 + t.emission), ...(tint.gain ? { gain: everyTick(tint.gain) } : {}),
          // The editor's trail ribbon has the untextured soft edge; without a texture a Trail is a hard solid band.
          ...picture.key,
        });
      }
      continue;
    }
    let ems = emittersBySystem.get(t.systemId) ?? [];
    if (!ems.length) {
      // Particles drawn only by their trails: the streaks themselves, in the trail's look.
      const look = plainLayer(t, { grade: t.grade, hueShift: t.hueShift });
      ems = engineParts(d).map(({ d: p }) => { const { plainColor: _, ...e } = emitterFrom(look, { ...p, size: { ...p.size, min: t.width, max: t.width } }, origin, plan.durationTicks, unique(t.nodeId), report); return { ...e, order: drawOrder(t), ...picture.key }; });
      streaks.push(...ems);
    }
    for (const em of ems) {
      const speed = (em.speed[0] + em.speed[1]) / 2, size = Math.max(0.01, em.size[0]?.v ?? 0.1);
      const { squash: s, sizeScale } = stretchToSquash(Math.max(Math.SQRT2, 1 + (speed * t.historyTicks) / TICKS_PER_SECOND / size));
      em.size = em.size.map(k => ({ ...k, v: r3(k.v * sizeScale), e: r3(k.e * sizeScale) }));
      em.orientation = 'VelocityParallel';
      em.rotation = [VELOCITY_PARALLEL_ROTATION, VELOCITY_PARALLEL_ROTATION];
      em.rotSpeed = [0, 0];
      em.squash = [{ t: 0, v: s, e: 0 }, { t: 1, v: s, e: 0 }];
    }
    report.push({ level: 'approximated', item: t.nodeId, message: 'Trails behind many particles become stretched, velocity-aligned particles (Roblox cannot trail every particle).' });
  }
  return { trails, bakedBeams, streaks };
}
