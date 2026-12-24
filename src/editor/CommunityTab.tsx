// The library's Community tab: effects other people shared, with moving previews. Reads the list only when shown.
import { useEffect, useMemo, useState } from 'react';
import { fetchLibrary, previewUrl, searchLibrary, type CommunityEntry } from '../community/library.ts';
import { libraryBase, openLibraryEffect } from './communityFiles.ts';
import { SheetPlayer } from './SheetPlayer.tsx';

type Props = { query: string; onOpenNew: (text: string, label: string) => void; onNote: (text: string) => void; onShare: () => void };

export function CommunityTab({ query, onOpenNew, onNote, onShare }: Props) {
  const [effects, setEffects] = useState<CommunityEntry[] | null>(null);
  const [error, setError] = useState('');
  const [attempt, setAttempt] = useState(0);
  const [opening, setOpening] = useState('');
  useEffect(() => {
    let live = true;
    setError('');
    fetchLibrary(libraryBase).then(list => { if (live) setEffects(list); }, e => { if (live) setError(e instanceof Error ? e.message : String(e)); });
    return () => { live = false; };
  }, [attempt]);
  const shown = useMemo(() => searchLibrary(effects ?? [], query), [effects, query]);

  const open = async (e: CommunityEntry) => {
    setOpening(e.id);
    try {
      const r = await openLibraryEffect(e.id);
      onOpenNew(r.text, `Open ${e.title} by ${e.author}`);
      onNote(`Opened ${e.title} by ${e.author} as a new effect.${r.note}`);
    } catch (err) { onNote(`Could not open ${e.title}: ${err instanceof Error ? err.message : String(err)}`); }
    setOpening('');
  };

  return (
    <>
      <li className="lib-share">
        <span className="pv2-muted">Free to use anywhere.</span>
        <button type="button" className="pv2-share-btn" onClick={onShare} title="Share the open effect with everyone">Share yours</button>
      </li>
      {error && <li role="alert">Could not load the library: {error} <button type="button" onClick={() => setAttempt(n => n + 1)}>Try again</button></li>}
      {!error && effects === null && <li className="pv2-muted">Loading…</li>}
      {effects?.length === 0 && <li className="pv2-muted">Nothing here yet. Be the first to share an effect.</li>}
      {!!effects?.length && shown.length === 0 && <li className="pv2-muted">No shared effect matches “{query}”.</li>}
      {shown.length > 0 && (
        <li>
          <ul className="lib-cards" aria-label="Shared effects">
            {shown.map(e => (
              <li key={e.id} className="lib-card" title={e.description || undefined}>
                <SheetPlayer src={previewUrl(e.id, libraryBase)} grid={e.preview} label={`Preview of ${e.title}`} />
                <strong>{e.title}</strong>
                <span className="pv2-muted">by {e.author} · {e.kind}</span>
                {e.description && <span>{e.description}</span>}
                <button type="button" disabled={opening !== ''} onClick={() => void open(e)} title="Open as a new effect (your current effect is autosaved)">{opening === e.id ? 'Opening…' : 'Use this'}</button>
              </li>
            ))}
          </ul>
        </li>
      )}
    </>
  );
}
