// Connects this editor tab to the user's own AI app when the page was opened by its helper (#agent= link), and gives the
// tools access to the open effect. The key stays in this tab's session storage, so a reload reconnects.
import { useCallback, useEffect, useRef, useState } from 'react';
import type { EffectDocumentV2 } from '../model/types.ts';
import type { ShelfEntry } from '../model/persistence.ts';
import type { DocumentHistory, Patch } from '../editor/history.ts';
import { loadUserComponents, removeUserComponent, saveUserComponent } from '../editor/userComponentStore.ts';
import { isBlank } from '../community/share.ts';
import type { EditorHost } from './editorTools.ts';
import { openLink, type LinkState } from './link.ts';
import { parseAgentHash } from './protocol.ts';

const SESSION_KEY = 'vfx-agent-link';

export type AgentEditor = {
  history(): DocumentHistory;
  /** Shows the history's current document. */
  publish(semanticChanged: boolean): void;
  replace(text: string, origin: string): boolean;
  undo(): void;
  redo(): void;
  projects(): ShelfEntry[];
  keep(doc: EffectDocumentV2): { ok: true } | { ok: false; message: string };
  /** The AI changed what is on screen. */
  changed(): void;
};
export type AgentLink = { state: LinkState | 'off'; app: string; retry(): void; dismiss(): void };

/** True when the AI app's helper opened this page: no intro or tour in front of the work. */
export const openedByAgent = () => typeof location !== 'undefined' && parseAgentHash(location.hash) !== null;

function hostFor(editor: () => AgentEditor, components: Awaited<ReturnType<typeof loadUserComponents>>): EditorHost {
  const step = (can: (h: DocumentHistory) => boolean, go: (e: AgentEditor) => void) => () => {
    if (!can(editor().history())) return false;
    go(editor());
    editor().changed();
    return true;
  };
  return {
    document: () => editor().history().snapshot(),
    edit(label, next) {
      const h = editor().history(), before = h.snapshot() as unknown as Record<string, unknown>, after = next as unknown as Record<string, unknown>;
      const patches: Patch[] = Object.keys(after).filter(k => JSON.stringify(before[k]) !== JSON.stringify(after[k])).map(k => ({ op: 'set', path: [k], value: after[k] }));
      if (!patches.length) return '';
      const begun = h.begin(`agent-${crypto.randomUUID()}`, `AI: ${label}`);
      if (!begun.ok) return begun.message;
      const applied = h.apply(patches), done = applied.ok ? h.commit() : applied;
      if (!done.ok) { h.cancel(); return done.message; }
      editor().publish(done.semanticChanged);
      if (done.semanticChanged) editor().changed();
      return '';
    },
    open(next) {
      const e = editor(), old = e.history().snapshot();
      let note = '';
      if (!isBlank(old)) {
        // Projects are saved by name and the same name replaces, so another effect of that name gets a number.
        const saved = new Map(e.projects().map(p => [p.name, p.text])), base = (old.name || 'effect').trim() || 'effect', text = JSON.stringify(old);
        let name = base;
        for (let n = 2; saved.has(name) && saved.get(name) !== text; n++) name = `${base} (${n})`;
        const kept = e.keep(name === base ? old : { ...old, name });
        if (!kept.ok) throw new Error(`The open effect could not be kept in Projects, so it was not replaced: ${kept.message}`);
        note = `The effect that was open is kept in Projects as "${name}".`;
      }
      if (!e.replace(JSON.stringify(next), `AI: open ${next.name}`)) throw new Error('The editor refused the effect.');
      e.changed();
      return note;
    },
    undo: step(h => h.canUndo(), e => e.undo()),
    redo: step(h => h.canRedo(), e => e.redo()),
    projects: () => editor().projects(),
    userComponents: { list: components, save: saveUserComponent, remove: removeUserComponent },
  };
}

export function useAgentLink(editor: AgentEditor): AgentLink {
  const [link, setLink] = useState<{ state: LinkState | 'off'; app: string }>({ state: 'off', app: '' });
  const [attempt, setAttempt] = useState(0);
  const latest = useRef(editor);
  latest.current = editor;

  useEffect(() => {
    const fromHash = parseAgentHash(location.hash);
    if (fromHash) {
      sessionStorage.setItem(SESSION_KEY, location.hash);
      history.replaceState(null, '', location.pathname + location.search);
    }
    const target = fromHash ?? parseAgentHash(sessionStorage.getItem(SESSION_KEY) ?? '');
    if (!target) return;
    let close = () => {}, live = true, release = () => {};
    setLink({ state: 'connecting', app: '' });
    void (async () => {
      const [{ createEditorTools }, components] = await Promise.all([import('./editorTools.ts'), loadUserComponents()]);
      if (!live) return;
      const tools = createEditorTools(hostFor(() => latest.current, components));
      close = openLink({
        ...target, tools: tools.list, call: tools.call,
        onState: (state, app) => {
          if (!live) return;
          setLink({ state, app });
          if (state === 'ended' || state === 'replaced') sessionStorage.removeItem(SESSION_KEY);
        },
      });
      // Browsers freeze hidden tabs to save power, except those holding a lock; the AI app usually covers this one.
      void navigator.locks?.request(`vfx-agent-${target.port}`, { mode: 'shared' }, () => new Promise<void>(r => { release = r; if (!live) r(); }));
    })().catch(() => { if (live) setLink({ state: 'unreachable', app: '' }); });
    return () => { live = false; close(); release(); };
  }, [attempt]);

  // A second #agent= link pasted into an open tab.
  useEffect(() => {
    const on = () => { if (openedByAgent()) setAttempt(n => n + 1); };
    window.addEventListener('hashchange', on);
    return () => window.removeEventListener('hashchange', on);
  }, []);
  return {
    ...link,
    retry: useCallback(() => setAttempt(n => n + 1), []),
    dismiss: useCallback(() => { sessionStorage.removeItem(SESSION_KEY); setLink({ state: 'off', app: '' }); }, []),
  };
}
