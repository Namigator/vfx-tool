// The editor tab's side of the link to the helper on this computer (protocol.ts). Runs one tool call at a time, in order.
import type { CallResult, EditorMessage, FileIn, HelperMessage, ToolInfo } from './protocol.ts';

export type LinkState = 'connecting' | 'connected' | 'unreachable' | 'ended' | 'replaced';
export type LinkOptions = {
  port: number; key: string;
  tools: ToolInfo[];
  call(name: string, args: unknown, file?: FileIn): Promise<CallResult>;
  onState(state: LinkState, app: string): void;
};

/** After a lost connection: the helper may only be busy, so try again for a while. */
const RETRY_MS = [500, 1000, 2000, 4000, 8000];

export function openLink(o: LinkOptions): () => void {
  const stop = new AbortController(), url = `http://127.0.0.1:${o.port}/link`, headers = { Authorization: `Bearer ${o.key}` };
  let app = '', queue = Promise.resolve(), greeted = false;

  const post = async (m: EditorMessage) => {
    const r = await fetch(url, { method: 'POST', headers: { ...headers, 'Content-Type': 'application/json' }, body: JSON.stringify(m), signal: stop.signal });
    if (!r.ok) throw new Error(`The helper answered ${r.status}.`);
  };
  const receive = async (m: HelperMessage): Promise<boolean> => {
    if (m.type === 'welcome') {
      app = m.app;
      await post({ type: 'hello', tools: o.tools });
      greeted = true;
      o.onState('connected', app);
    } else if (m.type === 'call') {
      queue = queue.then(async () => { await post({ type: 'result', id: m.id, result: await o.call(m.name, m.args, m.file) }); }).catch(() => { /* the link is gone; the helper tells the AI app */ });
    } else if (m.type === 'replaced') return false;
    return true;
  };
  /** One connection, until it ends. False = another tab took over. */
  const listen = async (): Promise<boolean> => {
    const r = await fetch(url, { headers, signal: stop.signal, cache: 'no-store' });
    if (!r.ok || !r.body) throw new Error(`The helper answered ${r.status}.`);
    const reader = r.body.pipeThrough(new TextDecoderStream()).getReader();
    let rest = '';
    for (;;) {
      const { value, done } = await reader.read();
      if (done) return true;
      const lines = (rest + value).split('\n');
      rest = lines.pop() ?? '';
      for (const l of lines) if (l && !await receive(JSON.parse(l) as HelperMessage)) return false;
    }
  };

  void (async () => {
    o.onState('connecting', app);
    for (let failures = 0; !stop.signal.aborted;) {
      greeted = false;
      try { if (!await listen()) { o.onState('replaced', app); return; } } catch { /* refused, blocked or cut off */ }
      if (stop.signal.aborted) return;
      if (greeted) failures = 0;
      // Never reached: most often the browser's own question was refused, which no retry can fix.
      if (failures >= (app ? RETRY_MS.length : 1)) { o.onState(app ? 'ended' : 'unreachable', app); return; }
      if (app) o.onState('connecting', app);
      await new Promise(r => setTimeout(r, RETRY_MS[failures++]));
    }
  })();
  return () => stop.abort();
}
