// "Share with everyone": name the effect, see its moving preview, agree to the terms; then the file is saved and the
// GitHub page that takes it opens. Nothing is sent by the editor itself (see docs/community.md for what follows).
import { useEffect, useRef, useState } from 'react';
import { shareIssueLink } from '../community/library.ts';
import { checkShareInfo, isBlank, SHARE_KINDS, SHARE_LIMITS, SHARE_TERMS, type PreviewGrid } from '../community/share.ts';
import type { EffectDocumentV2 } from '../model/types.ts';
import { makeShareFile } from './communityFiles.ts';
import { downloadFile } from './download.ts';
import { SheetPlayer } from './SheetPlayer.tsx';

type Preview = { grid: PreviewGrid; webp: Uint8Array; url: string };
type Ready = { blob: Blob; fileName: string; link: string };

export function ShareDialog({ getDocument, onClose }: { getDocument: () => EffectDocumentV2; onClose: () => void }) {
  // What is shared is the effect as it was when the dialog opened, the same one the preview shows.
  const [doc] = useState(getDocument);
  const [title, setTitle] = useState(doc.name === 'Untitled effect' ? '' : doc.name.slice(0, SHARE_LIMITS.title));
  const [author, setAuthor] = useState('');
  const [description, setDescription] = useState('');
  const [kind, setKind] = useState('');
  const [agreed, setAgreed] = useState(false);
  const [preview, setPreview] = useState<Preview | null>(null);
  const [progress, setProgress] = useState('Making the preview…');
  const [error, setError] = useState('');
  const [ready, setReady] = useState<Ready | null>(null);
  const [busy, setBusy] = useState(false);
  const empty = isBlank(doc);

  const started = useRef(false), closed = useRef(false), previewUrl = useRef('');
  useEffect(() => {
    closed.current = false;
    if (!started.current && !empty) {
      started.current = true;
      void (async () => {
        try {
          const { renderPreviewSheet } = await import('../community/previewSheet.ts');
          const sheet = await renderPreviewSheet(doc, { cancelled: () => closed.current, onProgress: (done, total) => { if (!closed.current) setProgress(`Making the preview… ${Math.round((100 * done) / total)}%`); } });
          previewUrl.current = URL.createObjectURL(new Blob([sheet.webp as Uint8Array<ArrayBuffer>], { type: 'image/webp' }));
          if (!closed.current) setPreview({ ...sheet, url: previewUrl.current });
        } catch (e) { if (!closed.current) { setProgress('No preview'); setError(`Could not make the preview: ${e instanceof Error ? e.message : String(e)}`); } }
      })();
    }
    return () => { closed.current = true; };
  }, [doc, empty]);
  useEffect(() => () => { if (previewUrl.current) URL.revokeObjectURL(previewUrl.current); }, []);

  const share = async () => {
    const info = checkShareInfo({ title, author, description, kind });
    if (!info.ok) { setError(info.message); return; }
    if (!preview) return;
    setBusy(true);
    setError('');
    try {
      const file = await makeShareFile(doc, info.value, preview), link = shareIssueLink(info.value, file.fileName);
      downloadFile(file.blob, file.fileName);
      window.open(link, '_blank', 'noopener');
      setReady({ ...file, link });
    } catch (e) { setError(`Could not prepare it: ${e instanceof Error ? e.message : String(e)}`); }
    setBusy(false);
  };

  if (ready) {
    return (
      <div className="pv2-banner pv2-share" role="dialog" aria-label="Share with everyone">
        <strong>Almost there: hand it in on GitHub</strong>
        <ol>
          <li>Go to the GitHub page that just opened (sign in if it asks).</li>
          <li>Drag <strong>{ready.fileName}</strong> from your downloads into the big text box.</li>
          <li>When its link appears in the box, press <strong>Create</strong>.</li>
        </ol>
        <span className="pv2-note">It shows up in the Community tab after it is looked at and approved. You can follow it on that GitHub page.</span>
        <div className="pv2-share-actions">
          <a className="pv2-link" href={ready.link} target="_blank" rel="noopener noreferrer">Open the GitHub page again</a>
          <button type="button" onClick={() => downloadFile(ready.blob, ready.fileName)}>Save the file again</button>
          <button type="button" className="pv2-primary" onClick={onClose}>Done</button>
        </div>
      </div>
    );
  }

  return (
    <div className="pv2-banner pv2-share" role="dialog" aria-label="Share with everyone">
      <strong>Share with everyone</strong>
      <span className="pv2-note">Puts this effect in the Community library, where anyone can use it. You need a free GitHub account; your GitHub name is visible on the page where you hand it in.</span>
      {empty ? <p className="pv2-error" role="alert">This effect is empty. Build or open one first.</p> : (
        <div className="pv2-share-columns">
          <div className="pv2-share-preview">
            {preview ? <SheetPlayer src={preview.url} grid={preview.grid} label={`Preview of ${title || 'your effect'}`} /> : <div className="pv2-share-waiting" role="status">{progress}</div>}
            {doc.assets.length > 0 && (
              <>
                <span className="pv2-warn">Files you imported that will be shared too:</span>
                <ul>{doc.assets.map(a => <li key={a.id}>{a.provenance.originalFilename}</li>)}</ul>
              </>
            )}
          </div>
          <div className="pv2-share-fields" onChange={() => setError('')}>
            <label>Name <input type="text" value={title} maxLength={SHARE_LIMITS.title} disabled={busy} onChange={e => setTitle(e.currentTarget.value)} /></label>
            <label>Made by <input type="text" value={author} maxLength={SHARE_LIMITS.author} disabled={busy} placeholder="The name everyone will see" onChange={e => setAuthor(e.currentTarget.value)} /></label>
            <label>Type
              <select value={kind} disabled={busy} onChange={e => setKind(e.currentTarget.value)}>
                <option value="">Choose…</option>
                {SHARE_KINDS.map(k => <option key={k}>{k}</option>)}
              </select>
            </label>
            <label>Description (optional) <textarea rows={2} value={description} maxLength={SHARE_LIMITS.description} disabled={busy} onChange={e => setDescription(e.currentTarget.value)} /></label>
          </div>
        </div>
      )}
      {!empty && (
        <>
          <ul>{SHARE_TERMS.map(t => <li key={t}>{t}</li>)}</ul>
          <label className="pv2-share-agree"><input type="checkbox" checked={agreed} disabled={busy} onChange={e => setAgreed(e.currentTarget.checked)} /> I agree to all of this</label>
        </>
      )}
      {error && <p className="pv2-error" role="alert">{error}</p>}
      <div className="pv2-share-actions">
        {!empty && <button type="button" className="pv2-primary" disabled={busy || !agreed || !preview} onClick={() => void share()}>{busy ? 'Preparing…' : 'Share'}</button>}
        <button type="button" disabled={busy} onClick={onClose}>Cancel</button>
      </div>
    </div>
  );
}
