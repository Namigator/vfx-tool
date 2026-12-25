// One ready-made effect or part in the Library: its moving picture, its name and what pressing it does. The whole card
// is the button, so the picture people look at is also the thing they press.
import { SheetPlayer } from './SheetPlayer.tsx';
import previews from './libraryPreviews.json';
import type { PreviewGrid } from '../community/share.ts';

type Props = { id: string; label: string; description: string; action: string; hint: string; onUse: () => void };

export function LibraryCard({ id, label, description, action, hint, onUse }: Props) {
  const preview = (previews as Record<string, { grid: PreviewGrid; source: string } | undefined>)[id];
  return (
    <li className="lib-card lib-pick">
      <button type="button" onClick={onUse} title={`${description}\n${hint}`} aria-label={`${action} ${label}`}>
        {preview && <SheetPlayer src={`./library/${id}.webp?${preview.source}`} grid={preview.grid} label="" />}
        <strong>{label}</strong>
        <span className="lib-pick-action" aria-hidden="true">{action}</span>
      </button>
    </li>
  );
}
