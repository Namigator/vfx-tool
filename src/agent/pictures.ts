// Picture helpers for the agent's visual loop that need no Node: contact-sheet layout and "how lit is this frame".

export type Rgba = { w: number; h: number; px: Uint8Array };
export type FrameStats = { lit: number; bright: number };

/** Images laid out left-to-right, top-to-bottom in `columns`, separated by a 4 px dark gutter. */
export function grid(images: Rgba[], columns: number): Rgba {
  const cw = Math.max(...images.map(i => i.w)), chh = Math.max(...images.map(i => i.h)), gap = 4;
  const cols = Math.max(1, Math.min(columns, images.length)), rows = Math.ceil(images.length / cols);
  const w = cols * cw + (cols - 1) * gap, h = rows * chh + (rows - 1) * gap, px = new Uint8Array(w * h * 4);
  for (let i = 0; i < px.length; i += 4) { px[i] = 20; px[i + 1] = 22; px[i + 2] = 28; px[i + 3] = 255; }
  images.forEach((img, n) => {
    const ox = (n % cols) * (cw + gap), oy = Math.floor(n / cols) * (chh + gap);
    for (let y = 0; y < img.h; y++) px.set(img.px.subarray(y * img.w * 4, (y + 1) * img.w * 4), ((oy + y) * w + ox) * 4);
  });
  return { w, h, px };
}

/** Share of the frame that is visibly lit (luminance > .12, halo included) and bright (> .55). */
export function rgbaFrameStats(px: ArrayLike<number>): FrameStats {
  let lit = 0, bright = 0;
  for (let i = 0; i < px.length; i += 4) {
    const l = (0.2126 * px[i] + 0.7152 * px[i + 1] + 0.0722 * px[i + 2]) / 255;
    if (l > 0.12) lit++;
    if (l > 0.55) bright++;
  }
  const n = px.length / 4;
  return { lit: lit / n, bright: bright / n };
}

/** One line for the tool result; flags a probable glow flood (large lit area around a small bright core). */
export function describeFrameStats(tick: number, s: FrameStats | undefined): string {
  if (!s) return `tick ${tick}: (no statistics)`;
  const pct = (v: number) => `${(v * 100).toFixed(1)}%`;
  const halo = s.lit > 0.25 && s.lit > s.bright * 6;
  return `tick ${tick}: lit ${pct(s.lit)} of frame, bright ${pct(s.bright)}${halo ? ' — WARNING: a large dim halo around a small bright core (glow flooding). Lower additive emission/overlap or EffectOutput glowLimit/glowRadius.' : ''}`;
}
