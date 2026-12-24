// Which rendered frames make up the small looping preview of a shared effect. Pure.
const SHARE_OF_PEAK = 0.08, MOST_FRAMES = 24, COLUMNS = 6;

/**
 * `lit` holds the number of lit pixels per rendered frame. The preview runs from the first to the last frame with a
 * fair share of the brightest one (a fade-out would leave it black for half its loop), thinned to at most 24 frames
 * that fill their grid, because the player steps through every cell.
 */
export function pickFrames(lit: readonly number[]): { frames: number[]; columns: number; rows: number; first: number; last: number } {
  const enough = Math.max(...lit) * SHARE_OF_PEAK, visible = lit.map(n => enough > 0 && n >= enough);
  const first = Math.max(0, visible.indexOf(true)), last = enough > 0 ? visible.lastIndexOf(true) : lit.length - 1;
  const length = last - first + 1, rows = Math.max(1, Math.floor(Math.min(length, MOST_FRAMES) / COLUMNS)), columns = Math.min(length, COLUMNS);
  const count = columns * rows;
  return { frames: Array.from({ length: count }, (_, i) => first + Math.floor((i * length) / count)), columns, rows, first, last };
}
