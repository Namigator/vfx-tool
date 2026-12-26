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
import { BUILTIN_SPRITES } from '../../assets/builtinSprites.generated.ts';
import type { ParticlePreviewLayer } from '../../graph/particlePlan.ts';
import { engineParts } from '../engineParts.ts';
import { plainLayer } from '../plainLayer.ts';
import { bakeTrailFrames, trailBakeReason } from '../trailBake.ts';
import { changedTicks, pathCount } from '../onTrack.ts';
import type { RbxBeamLayer, RbxEmitter, RbxReportItem, RbxTrail, Vec3 } from './types.ts';
import { greyNote, hex, r2, r3, S, VELOCITY_PARALLEL_ROTATION } from './convert.ts';
import { brightnessFor, lightFrom, shownLook, SOFT_EDGE, under } from './look.ts';
import { emitterFrom, stretchToSquash } from './emitters.ts';
import { along, beamTexture, fewest, simplifyInTime, softBeamKey } from './beams.ts';

/** The editor blooms light above this; a bright trail gets a wide faint band of its own colour for it, this many times as wide, this opaque at most. */
const BLOOMS_FROM = 1, BAND_GLOW_WIDTH = 5, BAND_GLOW = 0.3;
/** Most points per baked trail path in Roblox (spiral trails need about this many for three smooth turns). */
const ROBLOX_TRAIL_POINTS = 24;
/** The same for the short trails of a swarm, where every particle has one. */
const SWARM_TRAIL_POINTS = 6;

/** A Roblox Trail gets one piece per frame, so a tail that lives fewer ticks than this has no room to thin out: it ended in a wide white block (slash crescent, 2026-12-26). */
const LEAST_TRAIL_TICKS = 8;
/** Where such a tail gets its points: they follow the soft step of its end fade, and are the same in every frame, so the player can blend from one to the next (it hung a frame behind its head otherwise). */
const shortTail = (fade: number): number[] => [0, ...(fade > 0 ? [0.3 * fade, 0.7 * fade, fade] : []), ...(fade < 0.4 ? [(1 + fade) / 2] : []), 1];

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

/**
 * A particle with a tail as one stretched sprite: the comet of the streak picture, whose line fills these shares of its
 * cell (measured on assets/sprites/spark-streak.png).
 */
const COMET = BUILTIN_SPRITES.find(s => s.id === 'spark-streak')!, COMET_HEAD = 0.11, COMET_TAIL = 0.08, COMET_LENGTH = 0.68;
/** The share of its size that shows of a tail's soft band, and of a sprite with and without a picture. */
const SEEN_BAND = 0.7, SEEN_PICTURE = 0.35;
/** The tail's faded end does not show, and a comet as wide as its head all along looks twice as thick as one that thins out. */
const SEEN_TAIL = 0.8, COMET_SLIM = 0.6;
/** A head this many times wider than its tail keeps its own sprite, and the tails become particles of their own. */
const BIG_HEAD = 6;
const seenWidth = (l: ParticlePreviewLayer, d: ParticleEmitterDescriptor) => ((d.size.min + d.size.max) / 2) * (l.sprite ? (l.sprite.sheet.id === COMET.id ? COMET_HEAD : SEEN_PICTURE) : 1);
const cometOf = (l: ParticlePreviewLayer): ParticlePreviewLayer => ({ ...l, sprite: { sheet: COMET, mode: 'first', fps: 0, randomStart: false, variant: -1 }, alignment: 'velocity', stretchRatio: 1, groundFade: 0 });

/** Shares of a life at which a tail's length is set: it grows out of the start, then shortens as drag brakes the particle. */
const TAIL_KEYS = [0, 0.06, 0.15, 0.3, 0.5, 0.75, 1];
/** Lays an emitter's sprites along their flight, `width` studs wide and as long as the way of the last `history` seconds plus `head` studs. */
function stretchOverLife(e: RbxEmitter, width: number, head: number, history: number, shown: number): void {
  const life = (e.lifetime[0] + e.lifetime[1]) / 2, speed = (e.speed[0] + e.speed[1]) / 2, brake = Math.max(1e-3, e.drag * Math.LN2), spread = e.size[0].v > 0 ? e.size[0].e / e.size[0].v : 0;
  // How much of the launch goes along the emitter's direction, on average, and how much sideways.
  const lean = e.shape === 'Sphere' ? Math.PI / 2 : (e.spreadAngle[0] * (2 / 3) * Math.PI) / 180, ahead = Math.cos(lean) * speed, aside = Math.sin(lean) * speed;
  const speedAt = (t: number) => { const kept = Math.exp(-brake * t); return Math.hypot(aside * kept, ...e.direction.map((v, i) => v * ahead * kept + (e.acceleration[i] * (1 - kept)) / brake)); };
  const keys = TAIL_KEYS.map(t => {
    const to = t * life, from = Math.max(0, to - history), steps = 8;
    let way = 0;
    for (let i = 0; i < steps; i++) { const at = from + ((to - from) * (i + 0.5)) / steps; way += (speedAt(at) * (to - from)) / steps; }
    return { t, ...stretchToSquash(Math.max(1, (way * SEEN_TAIL + head) / shown / width)) };
  });
  e.size = keys.map(k => ({ t: k.t, v: r3(width * k.sizeScale), e: r3(width * k.sizeScale * spread) }));
  e.squash = keys.map(k => ({ t: k.t, v: k.squash, e: 0 }));
  e.orientation = 'VelocityParallel';
  e.rotation = [VELOCITY_PARALLEL_ROTATION, VELOCITY_PARALLEL_ROTATION];
  e.rotSpeed = [0, 0];
}

/** `streaks`: emitters for particles that only their trails draw; emitters in `emittersBySystem` are changed in place. */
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
    const brief = !t.sprite && d.attachToSource && !!d.sourceTrack && t.historyTicks < LEAST_TRAIL_TICKS && !trailBakeReason(t, d);
    const reason = trailBakeReason(t, d) ?? (swarm ? 'a path carrying its particles' : brief ? 'a life of a few frames' : undefined), always = { startTick: 0, endTick: plan.durationTicks };
    const picture = pictureOf(t, report);
    if (reason) {
      // A picture is stretched over the points, so they keep their spacing.
      const baked = bakeTrailFrames(t, d, plan.durationTicks), thin: typeof fewest = t.sprite ? p => p : p => fewest(p), tail = shortTail(Math.min(0.95, t.endFade));
      // One colour per beam layer, so paths with colours of their own each need one.
      for (let k = 0; k < (t.pathTint ? pathCount(d) : 1); k++) {
        const tint = layerTint(t, k, t.window ?? always), c = picture.tinted(tint.color), rel = (p: readonly number[]) => [(p[0] - origin[0]) * S, (p[1] - origin[1]) * S, (p[2] - origin[2]) * S];
        const frames: RbxBeamLayer['frames'] = baked.map(f => ({
          // At most `most` points per path: each segment is its own Beam, and an additive trail of many short
          // overlapping segments drew hatched (motion-trail-width, 2026-10-30).
          tick: f.tick, paths: f.paths.filter(p => !t.pathTint || p.track === k).map(p => {
            const point = (at: readonly number[], w: number) => { const v = rel(at); return [r2(v[0]), r2(v[1]), r2(v[2]), r3(w * S)] as [number, number, number, number]; }, alpha = r3(p.alpha * (tint.gain ? trackValue(tint.gain, f.tick) : 1));
            if (brief) return { alpha, points: tail.map(u => { const x = u / Math.max(0.01, t.endFade), fade = Math.min(1, x); return point(along(p.points, u), t.width * fade * fade * (3 - 2 * fade)); }) };
            const n = p.points.length, keep = n <= most ? p.points.map((_, i) => i) : Array.from({ length: most }, (_, k) => Math.round(k * (n - 1) / (most - 1)));
            return { alpha, points: thin(keep.map(i => point(p.points[i], p.widths[i]))) };
          }),
        }));
        bakedBeams.push({
          name: unique(t.nodeId), color: hex(c).map(r3) as [number, number, number], transparency: r3(1 - Math.min(1, t.opacity * t.color.alpha)),
          lightEmission: t.blend === 'additive' ? 1 : 0, brightness: r3(1 + t.emission), ...beamTexture(t, picture.file, report),
          textureMode: 'Stretch', textureLength: 1, textureSpeed: 0, zOffset: 0, order: drawOrder(t), frames,
          maxSegments: Math.max(0, ...frames.map(f => (f.paths ?? []).reduce((n, p) => n + p.points.length - 1, 0))),
        });
        if (brief) { simplifyInTime(bakedBeams.at(-1)!); bakedBeams.at(-1)!.interpolate = true; }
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
        const tint = layerTint(t, ti, t.window ?? always), c = picture.tinted(tint.color), additive = t.blend === 'additive', look = (share: number) => shownLook(lightFrom(hex(c), t.emission), Math.min(1, t.opacity * t.color.alpha) * share, additive, SOFT_EDGE);
        const brightness = brightnessFor([look(1)], additive), shown = under(brightness, look(1), additive), through = (share: number) => r3(1 - under(brightness, look(share), additive).alpha);
        const fade = Math.min(0.95, Math.max(0.05, t.endFade));
        const width = r3(t.width * S), light = lightFrom(hex(c), t.emission), over = 0.2126 * light[0] + 0.7152 * light[1] + 0.0722 * light[2] - BLOOMS_FROM;
        // The width too: the editor's ribbon keeps its full width and narrows to a point over the end fade.
        const narrows = [{ t: 0, v: 1, e: 0 }, { t: r3(1 - fade), v: 1, e: 0 }, { t: r3(1 - fade / 2), v: 0.5, e: 0 }, { t: 1, v: 0, e: 0 }];
        trails.push({
          name: unique(t.nodeId), position: path[0]?.[1] ?? rel(d.sourcePosition), path,
          window: [start, Math.min(plan.durationTicks, start + d.lifetimeTicks.max)],
          lifetime: r3(t.historyTicks / TICKS_PER_SECOND), width, color: shown.color.map(r3) as [number, number, number],
          transparency: [{ t: 0, v: through(1), e: 0 }, ...[1, 0.6, 0.3, 0.1, 0].map(share => ({ t: r3(1 - fade * share), v: through(share), e: 0 }))],
          widthScale: narrows,
          lightEmission: additive ? 1 : 0, brightness: r3(brightness), ...(tint.gain ? { gain: everyTick(tint.gain) } : {}),
          // The editor's trail ribbon has the untextured soft edge; without a texture a Trail is a hard solid band.
          ...picture.key,
        });
        // A core inside a wider coloured band has its halo already: a white one over it would wash that colour out.
        if (additive && over > 0 && !plan.trails.some(o => o.width > t.width)) {
          const { textureKey: _, ...band } = trails.at(-1)!, alpha = BAND_GLOW * Math.min(1, over);
          trails.push({ ...band, name: `${band.name}_glow`, width: r3(width * BAND_GLOW_WIDTH), color: hex(c).map(r3) as [number, number, number], brightness: 1, // Faint at the head too, or the wide band ends there in a straight cut.
            transparency: [{ t: 0, v: 1, e: 0 }, { t: r3(Math.min(0.15, (1 - fade) / 2)), v: r3(1 - alpha), e: 0 }, { t: r3(1 - fade), v: r3(1 - alpha), e: 0 }, { t: 1, v: 1, e: 0 }], ...softBeamKey('additive') });
        }
      }
      continue;
    }
    const heads = emittersBySystem.get(t.systemId) ?? [], head = plan.layers.find(l => l.systemId === t.systemId), history = t.historyTicks / TICKS_PER_SECOND, plain = !t.sprite && t.blend === 'additive';
    const parts = engineParts(d), wide = head ? seenWidth(head, d) : 0;
    if (head && plain && head.blend === 'additive' && heads.length === parts.length && wide < BIG_HEAD * t.width) {
      const width = Math.max((wide * COMET_SLIM) / COMET_HEAD, (t.width * SEEN_BAND) / COMET_TAIL) * S, length = ((d.size.min + d.size.max) / 2) * S * (head.sprite ? SEEN_PICTURE : 1) * Math.max(1, head.stretchRatio);
      parts.forEach(({ d: p }, i) => {
        const { plainColor: _, name: __, order: ___, squash: ____, ...comet } = emitterFrom(cometOf(head), p, origin, plan.durationTicks, heads[i].name, []);
        Object.assign(heads[i], comet);
        stretchOverLife(heads[i], width, length, history, COMET_LENGTH);
      });
    } else {
      const look = plainLayer(t, { grade: t.grade, hueShift: t.hueShift, ...(t.sprite ? { sprite: { ...t.sprite, mode: 'first' as const, fps: 0, randomStart: false } } : {}) }), width = plain ? (t.width * SEEN_BAND) / COMET_TAIL : t.width;
      for (const { d: p } of parts) {
        const { plainColor: _, ...e } = emitterFrom(plain ? cometOf(look) : look, { ...p, size: { ...p.size, min: width, max: width } }, origin, plan.durationTicks, unique(t.nodeId), report);
        const streak: RbxEmitter = { ...e, order: drawOrder(t), ...(t.sprite || plain ? {} : picture.key) };
        stretchOverLife(streak, width * S, 0, history, plain ? COMET_LENGTH : 1);
        streaks.push(streak);
      }
    }
    report.push({ level: 'approximated', item: t.nodeId, message: 'Trails behind many particles become stretched, velocity-aligned particles (Roblox cannot trail every particle).' });
  }
  return { trails, bakedBeams, streaks };
}
