// When something is on: from startTick up to (not including) endTick, or several such stretches when its Schedule repeats.
// Shared by the compilers, the simulation, the preview and the exporters.

export type Span = { startTick: number; endTick: number };

/** The whole time from the first stretch to the last; `spans` lists the stretches when there is more than one. */
export type Spanned = Span & { spans?: Span[] };

/** undefined when there is no stretch at all. */
export function spanned(spans: readonly Span[]): Spanned | undefined {
  if (!spans.length) return undefined;
  const whole = { startTick: Math.min(...spans.map(s => s.startTick)), endTick: Math.max(...spans.map(s => s.endTick)) };
  return spans.length > 1 ? { ...whole, spans: spans.map(s => ({ startTick: s.startTick, endTick: s.endTick })) } : whole;
}

export const spansOf = (w: Spanned): readonly Span[] => w.spans ?? [w];

/** The stretch `tick` (whole or fractional) falls in: where two overlap, the one that started last. */
export function spanAt(w: Spanned, tick: number): Span | undefined {
  if (!w.spans) return tick >= w.startTick && tick < w.endTick ? w : undefined;
  let found: Span | undefined;
  for (const s of w.spans) if (tick >= s.startTick && tick < s.endTick && (!found || s.startTick > found.startTick)) found = s;
  return found;
}

/** How far through a stretch `tick` is, 0..1. */
export const spanProgress = (s: Span, tick: number): number => Math.min(1, Math.max(0, (tick - s.startTick) / Math.max(1, s.endTick - s.startTick)));
