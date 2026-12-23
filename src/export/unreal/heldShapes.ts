// Which moments of a moving ribbon layer are kept when Unreal can only hold a few of its shapes. The importer cuts evenly,
// which showed a lightning bolt two ticks after its flash: here the big changes (a strike, a reappearance) start a new
// shape first, and the rest are spread over the longest stretches. Between them the shape is held and only its opacity moves.
import type { UeRibbon } from './types.ts';

type Frame = UeRibbon['frames'][number];
export type RibbonPath = NonNullable<Frame['paths']>[number];

export const pathsOf = (f: Frame): RibbonPath[] => (f.paths ?? (f.points.length >= 2 ? [{ points: f.points, alpha: 1 }] : [])).filter(p => p.alpha > 0 && p.points.length >= 2);
const top = (paths: readonly RibbonPath[]): number => paths.reduce((m, p) => Math.max(m, p.alpha), 0);

/** Indexes of the frames where the layer takes a new shape; opacity changing as a whole is not a new shape. */
export function shapeStarts(r: UeRibbon): number[] {
  const starts: number[] = [];
  let last = '';
  r.frames.forEach((f, i) => {
    const paths = pathsOf(f), most = top(paths);
    const shape = paths.length ? JSON.stringify(paths.map(p => [p.points, (p.alpha / most).toFixed(2), p.style])) : '';
    if (shape && shape !== last) starts.push(i);
    last = shape;
  });
  return starts;
}

/** Roughly how much light a frame draws: length x width x opacity. */
const drawn = (f: Frame): number => pathsOf(f).reduce((sum, { points, alpha }) => sum + alpha * points.reduce((n, p, i) =>
  (i ? n + Math.hypot(p[0] - points[i - 1][0], p[1] - points[i - 1][1], p[2] - points[i - 1][2]) * (p[3] + points[i - 1][3]) / 2 : 0), 0), 0);

/** Drawing this much more or less than the frame before (as a share of the larger) counts as a big change. */
const BIG_CHANGE = 0.3;

export function holdShapes(r: UeRibbon, most: number): UeRibbon {
  const starts = shapeStarts(r), { frames } = r;
  if (starts.length <= most) return r;
  const change = new Map(starts.map(i => { const a = i ? drawn(frames[i - 1]) : 0, b = drawn(frames[i]); return [i, Math.abs(b - a) / Math.max(a, b, 1e-9)]; }));
  const kept = [...new Set([starts[0], ...starts.filter(i => change.get(i)! > BIG_CHANGE).sort((a, b) => change.get(b)! - change.get(a)!).slice(0, Math.ceil(most / 2))])].sort((a, b) => a - b);
  const end = frames[frames.length - 1].tick;
  while (kept.length < most) {
    // Split the longest stretch that still has a shape to add, at the shape nearest its middle.
    let best = { ticks: 0, at: -1 };
    kept.forEach((from, k) => {
      const to = kept[k + 1] ?? frames.length, a = frames[from].tick, b = to < frames.length ? frames[to].tick : end, inside = starts.filter(i => i > from && i < to);
      if (!inside.length || b - a <= best.ticks) return;
      best = { ticks: b - a, at: inside.reduce((x, y) => (Math.abs(frames[y].tick - (a + b) / 2) < Math.abs(frames[x].tick - (a + b) / 2) ? y : x)) };
    });
    if (best.at < 0) break;
    kept.push(best.at); kept.sort((a, b) => a - b);
  }
  const isKept = new Set(kept);
  let held: RibbonPath[] = [];
  return { ...r, frames: frames.map((f, i) => {
    const paths = pathsOf(f);
    if (!paths.length) return f;
    if (isKept.has(i)) held = paths;
    const scale = top(paths) / top(held), shown = scale === 1 ? held : held.map(p => ({ ...p, alpha: p.alpha * scale }));
    return { tick: f.tick, points: shown[0].points, paths: shown };
  }) };
}
