// Path layers (lightning, streams, rings) -> Roblox Beam layers: geometry baked per tick, then simplified.
import { drawOrder } from '../drawOrder.ts';
import type { EffectDocumentV2 } from '../../model/types.ts';
import { multiplyColors } from '../../graph/recolor.ts';
import { compilePathPreview, type PathPreviewLayer } from '../../graph/toPaths.ts';
import { compileLifeCurve, sampleLifeCurve } from '../../render/billboardLife.ts';
import { applyGrade, greyTextured, hueRotate, type ColorGrade } from '../../graph/recolor.ts';
import type { StripPicture } from '../../graph/pathPlan.ts';
import type { RbxBeamLayer, RbxReportItem, Vec3 } from './types.ts';
import { greyNote, hex, r2, r3, S, safeName } from './convert.ts';
import { brightnessFor, lightFrom, shownLook, SOFT_EDGE, under } from './look.ts';
import { PICTURE_ALONG } from './pictureOpacity.generated.ts';

/** Paths with fewer points than this are straight rays: an end fade would zero every point of them. */
const MIN_BEAM_POINTS = 5;
/** Where along a path its points lie (0..1). A straight ray gets more where its width bends, or a beam that ends in points showed cut off square (helix beam, light rays, 2026-12-26). */
function stations(n: number, l: PathPreviewLayer): number[] {
  const at = Array.from({ length: n }, (_, i) => (n > 1 ? i / (n - 1) : 0));
  // A picture starts anew on every piece, so a ray with one stays whole.
  if (n >= MIN_BEAM_POINTS || l.sprite) return at;
  const ends = Math.min(0.5, l.endFade);
  return [...new Set([...at, ...(ends > 0 ? [ends, 1 - ends] : []), ...l.widthOverPath.keys.map(k => k.x).filter(x => x > 0 && x < 1)].map(r3))].sort((a, b) => a - b);
}
/** The point at share `u` of a path, counted in points. */
export function along(points: readonly Vec3[], u: number): Vec3 {
  const x = u * (points.length - 1), i = Math.min(points.length - 2, Math.floor(x)), f = x - i;
  return f === 0 ? points[i] : [0, 1, 2].map(k => points[i][k] + (points[i + 1][k] - points[i][k]) * f) as Vec3;
}
export function beamsFrom(doc: EffectDocumentV2, origin: Vec3, report: RbxReportItem[]): RbxBeamLayer[] {
  const layers = new Map<string, RbxBeamLayer & { last: string; fullFrame?: NonNullable<RbxBeamLayer['frames'][number]['paths']> }>();
  // Layer opacity per tick: a driven or keyframed opacity changes over time. It was frozen at its tick-0 value in the base
  // transparency (0.2 for an oscillator: the beam nearly vanished; feature grid driven-opacity, 2026-10-30). Kept apart
  // from the geometry frames so layers sharing a bolt still match.
  const opacity = new Map<string, [number, number][]>();
  for (let tick = 0; tick < doc.durationTicks; tick++) {
    const r = compilePathPreview(doc, tick, { audioHandled: true });
    if (!r.ok) { report.push({ level: 'dropped', item: 'paths', message: `Paths failed to compile at tick ${tick}: ${r.errors[0]?.message}` }); break; }
    for (const l of r.value.layers) {
      let b = layers.get(l.nodeId);
      if (!b) { b = beamLayer(l, report); layers.set(l.nodeId, b); }
      const la = r3(Math.min(1, l.opacity * l.color.alpha)), track = opacity.get(l.nodeId) ?? [];
      if (track.at(-1)?.[1] !== la) { track.push([tick, la]); opacity.set(l.nodeId, track); }
      const wCurve = compileLifeCurve(l.widthOverPath);
      const paths = (l.active ? l.paths : []).filter(p => p.points.length >= 2).map(p => {
        const pts = p.points, n = pts.length, whole = n < MIN_BEAM_POINTS && !!l.sprite;
        return { alpha: r3(p.opacityScale), points: stations(n, l).map((u, i, us) => {
          const q = us.length === n ? pts[i] : along(pts, u), fade = l.endFade > 0 && !whole ? Math.min(1, Math.min(u, 1 - u) / l.endFade) : 1;
          // Widths stay raw here (layers sharing a bolt need a constant width ratio); the player widens
          // hairlines to what shows on the screen.
          return [r2((q[0] - origin[0]) * S), r2((q[1] - origin[1]) * S), r2((q[2] - origin[2]) * S), r3(l.width * p.widthScale * sampleLifeCurve(wCurve, u) * fade * S)] as [number, number, number, number];
        }) };
      });
      const key = JSON.stringify(paths);
      if (key === b.last) continue;
      b.last = key;
      // Same shape as the last full frame with proportionally scaled widths → a width-only frame.
      const full = b.fullFrame;
      if (full && full.length === paths.length && full.every((p, i) => p.alpha === paths[i].alpha && p.points.length === paths[i].points.length && p.points.every((q, k) => q[0] === paths[i].points[k][0] && q[1] === paths[i].points[k][1] && q[2] === paths[i].points[k][2]))) {
        const ratio = widthRatio({ frames: [{ tick, paths: full }] } as RbxBeamLayer, { frames: [{ tick, paths }] } as RbxBeamLayer);
        if (ratio !== undefined) { b.frames.push({ tick, widthScale: r3(ratio) }); continue; }
      }
      b.fullFrame = paths;
      b.frames.push({ tick, paths });
      b.maxSegments = Math.max(b.maxSegments, paths.reduce((n, p) => n + p.points.length - 1, 0));
          }
  }
  const out: RbxBeamLayer[] = [...layers.entries()].map(([id, { last: _, fullFrame: __, ...b }]) => {
    const track = opacity.get(id) ?? [], peak = Math.max(0, ...track.map(([, v]) => v));
    return track.length > 1 && peak > 0 ? { ...b, transparency: r3(1 - peak), alphaTrack: track.map(([t, v]) => [t, r3(v / peak)] as [number, number]) } : b;
  });
  for (const b of out) if (liesOnFloor(b)) b.flat = true;
  for (const b of out) simplifyInTime(b);
  // Layers drawing the same paths at a constant width ratio (MergePaths passes) keep one copy of the geometry.
  // Each group points at its first member (never at a layer that itself points elsewhere).
  out.forEach((b, i) => {
    let a: RbxBeamLayer | undefined, ratio: number | undefined;
    for (const x of out.slice(0, i)) {
      if (x.sameGeometryAs || !x.frames.length || !sameGeometry(x, b)) continue;
      ratio = widthRatio(x, b);
      if (ratio !== undefined) { a = x; break; }
    }
    if (!a || ratio === undefined) return;
    b.sameGeometryAs = a.name; b.widthRatio = r3(ratio); b.frames = [];
  });
  // One Beam per segment: drop points the eye cannot miss (lightning had ~1460 Beams at once). Only geometry owners
  // (sharers follow them) and only layers that are not blended between frames (blending needs equal point counts).
  // Paths fainter than MIN_VISIBLE_OPACITY on the owner and every sharer are dropped (lightning: faint glow layers of
  // thin branches, ~1-4 % opacity, were half of all Beams).
  let culled = 0;
  for (const b of out) if (!b.sameGeometryAs && b.interpolate && !b.dash) {
    // Frames blended into each other need the same points of each, so one spacing has to suit them all.
    const pieces = new Map<string, number>(), paths = b.frames.flatMap(f => (f.paths ?? []).map((p, j) => ({ p, key: `${j}:${p.points.length}` })));
    for (const { p, key } of paths) pieces.set(key, Math.max(pieces.get(key) ?? 0, curvePieces(p.points) ?? p.points.length - 1));
    for (const { p, key } of paths) p.points = spacedOut(p.points, pieces.get(key)!);
    b.maxSegments = Math.max(0, ...b.frames.map(f => (f.paths ?? []).reduce((n, p) => n + p.points.length - 1, 0)));
  }
  for (const b of out) if (!b.sameGeometryAs && !b.interpolate && b.frames.length) {
    const visibility = Math.max(...[b, ...out.filter(x => x.sameGeometryAs === b.name)].map(x => (1 - x.transparency) * Math.max(1, x.brightness)));
    for (const f of b.frames) if (f.paths) {
      const n = f.paths.length;
      f.paths = f.paths.filter(p => p.alpha * visibility >= MIN_VISIBLE_OPACITY).map(p => ({ ...p, points: b.dash ? closelySpaced(p.points, b.dash.tile / DASH_POINTS) : fewest(p.points, b.textureKey?.endsWith('#line') ? SIMPLIFY_LINE_FRACTION : undefined) }));
      culled += n - f.paths.length;
    }
    b.maxSegments = Math.max(0, ...b.frames.map(f => (f.paths ?? []).reduce((n, p) => n + p.points.length - 1, 0)));
  }
  for (const b of out) if (b.sameGeometryAs) b.maxSegments = out.find(x => x.name === b.sameGeometryAs)?.maxSegments ?? b.maxSegments;
  if (culled) report.push({ level: 'approximated', item: 'beams', message: `Left out ${culled} path frame(s) fainter than ${MIN_VISIBLE_OPACITY * 100} % opacity (invisible Beams).` });
  const total = out.reduce((s, b) => s + b.maxSegments, 0);
  if (total > 1500) report.push({ level: 'info', item: 'beams', message: `Paths need up to ${total} Beam segments at once; heavy for mobile.` });
  return out;
}

/** Colours and opacities in Roblox's terms (look.ts): the layer's peak, then its paths and its fade as shares of that. Until here `brightness` is 1 + emission. */
export function shownBeams(beams: RbxBeamLayer[]): RbxBeamLayer[] {
  return beams.map(b => {
    const peak = 1 - b.transparency, additive = b.lightEmission > 0, light = lightFrom(b.color, b.brightness - 1), look = (a: number) => shownLook(light, a, additive, SOFT_EDGE), top = look(peak);
    if (!top.strength) return b;
    const brightness = brightnessFor([top], additive), { color, alpha } = under(brightness, top, additive), share = (a: number) => r3(Math.min(1, look(peak * a).strength / top.strength));
    return { ...b, color: color.map(r3) as [number, number, number], brightness: r3(brightness), transparency: r3(1 - alpha), ...(b.alphaTrack ? { alphaTrack: b.alphaTrack.map(([t, v]) => [t, share(v)] as [number, number]) } : {}),
      frames: b.frames.map(f => (f.paths ? { ...f, paths: f.paths.map(p => ({ ...p, alpha: share(p.alpha) })) } : f)) };
  });
}

/** Highest a ring may float and still count as lying on the floor, and the most its points may differ in height (studs). */
const FLOOR_REACH = 2, FLOOR_LEVEL = 0.1;
/** A curve turning at least this far (radians) on the floor is a ring or an arc; a straight ray keeps facing the camera. */
const RING_TURN = Math.PI * 0.75;
/**
 * A shockwave ring on the floor. Turned to the camera piece by piece its outer edge opened like the teeth of a gear
 * (Frost nova in Studio, 2026-12-25), so the player lays it flat with joined corners.
 */
function liesOnFloor(b: RbxBeamLayer): boolean {
  const paths = b.frames.flatMap(f => f.paths ?? []).filter(p => p.points.length >= MIN_BEAM_POINTS);
  return paths.length > 0 && b.frames.every(f => (f.paths ?? []).every(p => p.points.length >= MIN_BEAM_POINTS)) && paths.every(({ points }) => {
    const ys = points.map(p => p[1]), low = Math.min(...ys), high = Math.max(...ys);
    if (low < -FLOOR_LEVEL || high > FLOOR_REACH || high - low > FLOOR_LEVEL) return false;
    let turn = 0;
    for (let i = 1; i < points.length - 1; i++) {
      const a = [points[i][0] - points[i - 1][0], points[i][2] - points[i - 1][2]], c = [points[i + 1][0] - points[i][0], points[i + 1][2] - points[i][2]];
      turn += Math.atan2(a[0] * c[1] - a[1] * c[0], a[0] * c[0] + a[1] * c[1]);
    }
    return Math.abs(turn) >= RING_TURN;
  });
}

type BeamPoint = [number, number, number, number];
/** Pieces per dash (a dash is drawn by narrowing them), and the share of its cell's width a picture must leave empty at the ends to draw dashes. */
const DASH_POINTS = 7, DASH_EDGE = 0.5;
export function dashOf(l: Pick<PathPreviewLayer, 'sprite' | 'uvMode' | 'uvTileLength' | 'uvAnim'>): RbxBeamLayer['dash'] {
  const widths = l.uvMode === 'tile' && l.sprite ? PICTURE_ALONG[l.sprite.sheet.file] : undefined;
  if (!widths || Math.max(widths[0], widths[widths.length - 1]) > DASH_EDGE) return undefined;
  return { tile: r3(Math.max(0.1, l.uvTileLength * S)), scroll: r3(l.uvAnim?.scroll[0] ?? 0), widths };
}
function closelySpaced(points: BeamPoint[], step: number): BeamPoint[] {
  return points.flatMap((p, i) => {
    const q = points[i + 1];
    if (!q) return [p];
    const n = Math.max(1, Math.ceil(Math.hypot(q[0] - p[0], q[1] - p[1], q[2] - p[2]) / step - 0.25));
    return Array.from({ length: n }, (_, k) => p.map((v, a) => (a < 3 ? r2(v + ((q[a] - v) * k) / n) : r3(v + ((q[a] - v) * k) / n))) as BeamPoint);
  });
}
/** Path alpha x layer opacity (x brightness above 1) below this draws nothing visible on Roblox. */
const MIN_VISIBLE_OPACITY = 0.04;
/** Points closer than this fraction of the local beam width to the chord are invisible (floor 0.03 studs). */
const SIMPLIFY_WIDTH_FRACTION = 0.35;
/** A strip that draws a thin line down a wide band (electric arc): its jags show long before the band moves by a third. */
const SIMPLIFY_LINE_FRACTION = 0.05;
/** Near a fine tip 15 % of the width there is nothing to see (24 light rays took 188 pieces for it): this share of the widest part is let go too. */
const leastTaper = (points: BeamPoint[]) => Math.max(1e-3, 0.06 * Math.max(...points.map(p => p[3])));
/**
 * Ramer-Douglas-Peucker on [x, y, z, width] points: keep a point when it sits off the straight line between the kept
 * neighbours by more than SIMPLIFY_WIDTH_FRACTION of the beam width there, or when its width differs from the
 * interpolated width by more than 15 % (tapers and end fades survive).
 */
export function simplifyPolyline(points: BeamPoint[], fraction = SIMPLIFY_WIDTH_FRACTION): BeamPoint[] {
  if (points.length <= 2) return points;
  const taper = leastTaper(points), keep = new Uint8Array(points.length); keep[0] = keep[points.length - 1] = 1;
  const stack: [number, number][] = [[0, points.length - 1]];
  while (stack.length) {
    const [i, j] = stack.pop()!, a = points[i], b = points[j];
    const d = [b[0] - a[0], b[1] - a[1], b[2] - a[2]], len2 = d[0] ** 2 + d[1] ** 2 + d[2] ** 2;
    let worst = -1, worstK = -1;
    for (let k = i + 1; k < j; k++) {
      const p = points[k], v = [p[0] - a[0], p[1] - a[1], p[2] - a[2]];
      const u = len2 > 0 ? Math.min(1, Math.max(0, (v[0] * d[0] + v[1] * d[1] + v[2] * d[2]) / len2)) : 0;
      const off = Math.hypot(v[0] - d[0] * u, v[1] - d[1] * u, v[2] - d[2] * u), w = a[3] + (b[3] - a[3]) * u;
      const tol = Math.max(0.03, fraction * Math.max(p[3], w));
      const score = Math.max(off / tol, Math.abs(p[3] - w) / Math.max(0.15 * Math.max(p[3], w), taper));
      if (score > worst) { worst = score; worstK = k; }
    }
    if (worst > 1) { keep[worstK] = 1; stack.push([i, worstK], [worstK, j]); }
  }
  return points.filter((_, k) => keep[k]);
}

/** The player bends neighbouring pieces into each other unless they turn more than this (cosine; EffectPlayer SMOOTH_TURN). */
const SMOOTH_TURN = 0.8;
/** How far (share of the width, and studs) a bent piece may stray from the editor's curve. */
const CURVE_FRACTION = 0.15, CURVE_LEAST = 0.02, CORNER_STEP = 0.15, CORNER_LENGTH = 4;
const spacedOut = (points: BeamPoint[], pieces: number): BeamPoint[] => (pieces >= points.length - 1 ? points : Array.from({ length: pieces + 1 }, (_, i) => points[Math.round((i * (points.length - 1)) / pieces)]));
/** The fewest evenly spaced pieces that, bent as the player bends them, draw a smooth curve (a ring of 64 points takes about 10); undefined when none do. */
export function curvePieces(points: BeamPoint[], most = points.length - 1): number | undefined {
  const last = points.length - 1, sub = (a: readonly number[], b: readonly number[]) => [a[0] - b[0], a[1] - b[1], a[2] - b[2]], unit = (v: number[]) => { const n = Math.hypot(...v); return n > 1e-4 ? v.map(x => x / n) : undefined; };
  const closed = last > 3 && Math.hypot(...sub(points[0], points[last])) < 0.05, taper = leastTaper(points);
  // A corner stays a corner however the points are spaced (lightning).
  // Points are rounded to 0.01 studs: over shorter steps, and on a ring just born, that alone makes corners.
  let from = points[0], way: number[] | undefined;
  const length = points.reduce((n, p, i) => n + (i ? Math.hypot(...sub(p, points[i - 1])) : 0), 0);
  if (length > CORNER_LENGTH) for (const p of points) {
    if (Math.hypot(...sub(p, from)) < CORNER_STEP) continue;
    const next = unit(sub(p, from))!, turn = way ? way[0] * next[0] + way[1] * next[1] + way[2] * next[2] : 1;
    if (turn < SMOOTH_TURN) return undefined;
    from = p; way = next;
  }
  // Skipping from 1 to 2 to 3... costs the most where many are needed, so the steps grow.
  for (let pieces = 1; pieces < Math.min(last, most); pieces += Math.max(1, pieces >> 3)) {
    const at = Array.from({ length: pieces + 1 }, (_, i) => Math.round((i * last) / pieces)), chords = at.slice(1).map((k, i) => unit(sub(points[k], points[at[i]])));
    // The direction shared at each kept point; undefined at an end or a sharp corner.
    const shared = at.map((_, i) => {
      const a = i > 0 ? chords[i - 1] : closed && pieces > 2 ? chords[pieces - 1] : undefined, b = i < pieces ? chords[i] : closed && pieces > 2 ? chords[0] : undefined;
      if (!a || !b) return { end: true as const };
      const turn = a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
      return { end: false as const, smooth: turn > SMOOTH_TURN, dir: unit([a[0] + b[0], a[1] + b[1], a[2] + b[2]]) };
    });
    if (shared.some(s => !s.end && !s.smooth)) continue;
    if (chords.every((chord, i) => {
      const a = points[at[i]], b = points[at[i + 1]], span = Math.hypot(...sub(b, a));
      if (!chord) return at[i + 1] - at[i] === 1;
      const d0 = shared[i].dir ?? chord, d1 = shared[i + 1].dir ?? chord, h = span / 3, c0 = d0.map((v, k) => a[k] + v * h), c1 = d1.map((v, k) => b[k] - v * h);
      const curve = Array.from({ length: 17 }, (_, n) => { const u = n / 16, w = 1 - u; return [0, 1, 2].map(k => w ** 3 * a[k] + 3 * w * w * u * c0[k] + 3 * w * u * u * c1[k] + u ** 3 * b[k]); });
      for (let k = at[i] + 1; k < at[i + 1]; k++) {
        const p = points[k], width = a[3] + (b[3] - a[3]) * ((k - at[i]) / (at[i + 1] - at[i]));
        let off = Infinity;
        for (let n = 1; n < curve.length; n++) {
          const s = sub(curve[n], curve[n - 1]), v = sub(p, curve[n - 1]), len = s[0] ** 2 + s[1] ** 2 + s[2] ** 2, u = len ? Math.min(1, Math.max(0, (v[0] * s[0] + v[1] * s[1] + v[2] * s[2]) / len)) : 0;
          off = Math.min(off, Math.hypot(v[0] - s[0] * u, v[1] - s[1] * u, v[2] - s[2] * u));
        }
        if (off > Math.max(CURVE_LEAST, CURVE_FRACTION * p[3]) || Math.abs(p[3] - width) > Math.max(taper, 0.15 * Math.max(p[3], width))) return false;
      }
      return true;
    })) return pieces;
  }
  return undefined;
}
/** The same ribbon in as few points as draw it: evenly spaced ones on a smooth curve, else the ones that matter. */
export function fewest(points: BeamPoint[], fraction?: number): BeamPoint[] {
  const straight = simplifyPolyline(points, fraction), pieces = curvePieces(points, straight.length - 1);
  return pieces !== undefined ? spacedOut(points, pieces) : straight;
}

type Frame = RbxBeamLayer['frames'][number];
const sameShape = (a: Frame, b: Frame) => !!a.paths && !!b.paths && a.paths.length === b.paths.length && a.paths.every((p, i) => p.points.length === b.paths![i].points.length);
/** Is `m` within tolerance of the linear blend of `a` and `b` at its tick (0.05 studs, 5 % width, 0.02 alpha)? */
function blends(a: Frame, m: Frame, b: Frame): boolean {
  if (!sameShape(a, m) || !sameShape(a, b)) return false;
  const u = (m.tick - a.tick) / (b.tick - a.tick);
  return m.paths!.every((p, i) => {
    const pa = a.paths![i], pb = b.paths![i];
    if (Math.abs(pa.alpha + (pb.alpha - pa.alpha) * u - p.alpha) > 0.02) return false;
    return p.points.every((q, k) => {
      const qa = pa.points[k], qb = pb.points[k];
      for (let c = 0; c < 3; c++) if (Math.abs(qa[c] + (qb[c] - qa[c]) * u - q[c]) > 0.05) return false;
      const w = qa[3] + (qb[3] - qa[3]) * u;
      return Math.abs(w - q[3]) <= 0.05 * Math.max(q[3], 0.02);
    });
  });
}
/**
 * Smooth motion (a growing ripple ring): drop full frames the player can rebuild by blending the kept neighbours;
 * the layer is then marked `interpolate` (the player blends consecutive frames of the same shape).
 */
export function simplifyInTime(b: RbxBeamLayer): void {
  const f = b.frames;
  if (f.length < 3) return;
  const kept: Frame[] = [f[0]], blended = new Set<Frame>();
  let i = 1;
  while (i < f.length) {
    // Extend from the last kept frame as far as every skipped frame still blends.
    let j = i;
    while (j + 1 < f.length && f.slice(i, j + 1).every(m => blends(kept[kept.length - 1], m, f[j + 1]))) j++;
    if (j > i) { kept.push(f[j]); blended.add(f[j]); i = j + 1; } else { kept.push(f[i]); i++; }
  }
  if (kept.length < f.length) {
    // The player blends every pair of kept frames once a layer interpolates. A shape the editor holds and then swaps
    // (lightning regenerating) must still jump: hold it until the tick before the next one. Morphing between two random
    // bolts averaged them into a near-straight line (Arcane Arc in Roblox, 2026-10-30).
    const out: Frame[] = [];
    kept.forEach((k, n) => {
      out.push(k);
      const next = kept[n + 1];
      if (next && !blended.has(next) && k.paths && next.tick - k.tick > 1) out.push({ tick: next.tick - 1, paths: k.paths });
    });
    b.frames = out; b.interpolate = true;
  }
}

const sameGeometry = (a: RbxBeamLayer, b: RbxBeamLayer) => a.frames.length === b.frames.length && a.frames.every((f, i) => {
  const g = b.frames[i];
  if (!f.paths || !g.paths) return f.tick === g.tick && !f.paths && !g.paths && f.widthScale === g.widthScale;
  return f.tick === g.tick && f.paths.length === g.paths.length && f.paths.every((p, j) => p.alpha === g.paths![j].alpha && p.points.length === g.paths![j].points.length && p.points.every((q, k) => q[0] === g.paths![j].points[k][0] && q[1] === g.paths![j].points[k][1] && q[2] === g.paths![j].points[k][2]));
});
/** b's widths / a's widths when that ratio is the same (±1%) for every point, else undefined. */
function widthRatio(a: RbxBeamLayer, b: RbxBeamLayer): number | undefined {
  let ratio: number | undefined;
  for (let i = 0; i < a.frames.length; i++) {
    const pa = a.frames[i].paths, pb = b.frames[i].paths;
    if (!pa || !pb) continue;
    for (let j = 0; j < pa.length; j++) for (let k = 0; k < pa[j].points.length; k++) {
    const wa = pa[j].points[k][3], wb = pb[j].points[k][3];
    if (wa < 1e-3 && wb < 1e-3) continue;
    if (wa < 1e-3) return undefined;
    ratio ??= wb / wa;
    if (Math.abs(wb / wa - ratio) > 0.01 * ratio + 2e-3 / wa) return undefined;
    }
  }
  return ratio ?? 1;
}

/**
 * A path is a chain of Beams and each Beam restarts its Texture, so a multi-cell sheet (electric-arc) drew the whole
 * atlas squeezed into every short segment: a comb of vertical squiggles (Studio 2026-10-17). Such beams use the sheet's
 * straightened line instead ("sheet.png#line": the cells' line profile across the strip, cut at upload by
 * roblox-texture-bytes.mjs); the path keeps its own shape. An untextured beam uses a soft cross-section
 * ("@beam-soft-100.png": alpha falling to 0 over the outer softness fraction of the half-width, RibbonGeometry
 * ribbonSoftness) instead of the particle sparkle that made rays and haze faint.
 */
export function softBeamKey(blend: string): { textureKey?: string } {
  const softness = blend === 'additive' ? 1 : blend === 'normal' ? 0.25 : 0;
  return softness > 0 ? { textureKey: `@beam-soft-${Math.round(softness * 100)}.png` } : {};
}
export function beamTexture(l: StripPicture & Pick<PathPreviewLayer, 'nodeId' | 'blend'>, file: string | undefined, report: RbxReportItem[]): { textureKey?: string } {
  if (!l.sprite) return softBeamKey(l.blend);
  const sheet = l.sprite.sheet, cells = sheet.columns * sheet.rows, base = file ?? sheet.file;
  if (cells <= 1) return { textureKey: base };
  report.push({ level: 'approximated', item: l.nodeId, message: `${sheet.file} becomes its straightened line across the beam (Roblox Beams restart their texture on every path segment); the path keeps its own shape.` });
  return { textureKey: `${base}#line` };
}

function beamLayer(l: PathPreviewLayer, report: RbxReportItem[]): RbxBeamLayer & { last: string } {
  const grey = l.sprite ? greyTextured(l.sprite.sheet, l.grade as ColorGrade | undefined, l.hueShift) : undefined;
  if (grey) report.push(greyNote(l.nodeId, l.sprite!.sheet.file, grey.file));
  const c = hueRotate(applyGrade(grey ? multiplyColors(l.color, grey.hue) : l.color, l.grade as ColorGrade | undefined), l.hueShift);
  const dash = dashOf(l);
  if (l.liquid > 0) report.push({ level: 'approximated', item: l.nodeId, message: 'The liquid look (clear core, lit edges) becomes a plain translucent Beam.' });
  if (l.uvAnim && l.uvAnim.distort > 0) report.push({ level: 'dropped', item: l.nodeId, message: 'Texture distortion on ribbons is not available on Roblox Beams.' });
  return {
    name: safeName(l.nodeId), color: hex(c).map(r3) as [number, number, number], transparency: r3(1 - Math.min(1, l.opacity * l.color.alpha)),
    lightEmission: l.blend === 'additive' ? 1 : 0, brightness: r3(1 + l.emission),
    ...beamTexture(l, grey?.file, report),
    textureMode: l.uvMode === 'tile' ? 'Wrap' : 'Stretch', textureLength: r3(Math.max(0.1, l.uvTileLength * S)), textureSpeed: r3(l.uvAnim?.scroll[0] ?? 0), ...(dash ? { dash } : {}),
    zOffset: 0, order: drawOrder(l), frames: [], maxSegments: 0, last: '',
  };
}
