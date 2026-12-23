import { useState } from 'react';

/**
 * Number input that commits on Enter or when it loses focus, and always shows the document's value otherwise (so Undo
 * updates it, and leaving it untouched never writes an old number back). Empty text and Escape cancel.
 */
export function NumberField({ value, label, onCommit, id, className = 'cp-num', disabled, min, max, step = 'any' }: {
  value: number; label: string; onCommit: (value: number) => void; id?: string; className?: string; disabled?: boolean; min?: number; max?: number; step?: number | 'any';
}) {
  const [draft, setDraft] = useState<string | null>(null);
  const commit = () => {
    if (draft === null) return;
    const number = Number(draft);
    setDraft(null);
    if (draft.trim() && Number.isFinite(number) && number !== value) onCommit(number);
  };
  return <input id={id} className={className || undefined} type="number" min={min} max={max} step={step} disabled={disabled} aria-label={label} value={draft ?? String(value)}
    onChange={e => setDraft(e.currentTarget.value)} onBlur={commit}
    onKeyDown={e => { if (e.key === 'Enter') { e.preventDefault(); commit(); } if (e.key === 'Escape') setDraft(null); }} />;
}
