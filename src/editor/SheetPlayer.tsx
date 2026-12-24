// Plays a sheet of frames (a shared effect's preview) at the effect's own speed with CSS alone, so a library full of
// them costs no script per frame. Stands still for people who ask for reduced motion, until they point at it.
import type { PreviewGrid } from '../community/share.ts';

export function SheetPlayer({ src, grid, label }: { src: string; grid: PreviewGrid; label: string }) {
  const seconds = Math.max(0.4, grid.durationTicks / 60);
  return (
    <div
      className="sheet-player" role="img" aria-label={label}
      style={{
        aspectRatio: `${grid.frameWidth} / ${grid.frameHeight}`,
        backgroundImage: `url("${src}")`,
        backgroundSize: `${grid.columns * 100}% ${grid.rows * 100}%`,
        animationDuration: `${seconds / grid.rows}s, ${seconds}s`,
        // One column or row has nowhere to step to, and steps(1, jump-none) is not valid CSS.
        animationName: `${grid.columns > 1 ? 'sheet-x' : 'none'}, ${grid.rows > 1 ? 'sheet-y' : 'none'}`,
        animationTimingFunction: `steps(${Math.max(2, grid.columns)}, jump-none), steps(${Math.max(2, grid.rows)}, jump-none)`,
      }}
    />
  );
}
