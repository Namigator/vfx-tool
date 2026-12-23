import { memo, useEffect, useRef, useState } from 'react';
import type { EffectDocumentV2 } from '../model/types.ts';
import type { Patch } from './history.ts';
import type { AiConnection, AiRequest, AiReply } from '../ai/types.ts';
import { AI_EDIT_FIELDS, runAiSession, type AiSessionResult } from '../ai/session.ts';
import { renderAiFrames } from '../ai/render.ts';
import { requestAiDirect } from '../ai/direct.ts';
import { MODEL_TIMEOUT_MS } from '../ai/provider.ts';

type Props = { document: EffectDocumentV2; onEdit: (label: string, patches: Patch[]) => void };
/** Gemini model ID verified working from the published site (2026-10-01); docs/ai-guide/assistant.md. */
const GEMINI_DEFAULT_MODEL = 'gemini-3-flash-preview';
/** Model ID filled in when a provider is picked (the user can type any other). */
const DEFAULT_MODELS: Record<string, string> = { gemini: GEMINI_DEFAULT_MODEL, anthropic: 'claude-sonnet-5-6' };
/** Where to get a key (shown next to the key box). */
const KEY_LINKS: Record<string, string> = { openai: 'https://platform.openai.com/api-keys', gemini: 'https://aistudio.google.com/apikey', anthropic: 'https://console.anthropic.com/settings/keys' };
const roots = { openai: 'https://api.openai.com/v1', anthropic: 'https://api.anthropic.com/v1', gemini: 'https://generativelanguage.googleapis.com/v1beta', custom: 'http://127.0.0.1:11434/v1' };
/** Private / self-hosted models that speak the OpenAI chat-completions format (base URL + example model ID). */
const PRIVATE_PRESETS: { label: string; url: string; model: string; vision: boolean; note: string }[] = [
  { label: 'Ollama (this PC)', url: 'http://127.0.0.1:11434/v1', model: 'qwen3:14b', vision: false, note: 'ollama pull qwen3:14b. Raise the context: OLLAMA_CONTEXT_LENGTH=32768 (the default 4096 cuts the graph and docs off).' },
  { label: 'LM Studio (this PC)', url: 'http://127.0.0.1:1234/v1', model: 'qwen/qwen3-14b', vision: false, note: 'Start the server in LM Studio (Developer tab) and load the model with a context length of 32k or more.' },
  { label: 'vLLM / llama.cpp server', url: 'http://127.0.0.1:8000/v1', model: 'Qwen/Qwen3-14B', vision: false, note: 'Use the model name your server was started with; context 32k or more.' },
  { label: 'Qwen (Alibaba Model Studio)', url: 'https://dashscope-intl.aliyuncs.com/compatible-mode/v1', model: 'qwen-plus', vision: false, note: 'API key from Alibaba Cloud Model Studio. qwen-vl-max accepts images.' },
  { label: 'GLM (Zhipu / Z.ai)', url: 'https://open.bigmodel.cn/api/paas/v4', model: 'glm-4.5', vision: false, note: 'API key from open.bigmodel.cn (international: https://api.z.ai/api/paas/v4). glm-4.5v accepts images.' },
  { label: 'OpenRouter (many models)', url: 'https://openrouter.ai/api/v1', model: 'qwen/qwen3-235b-a22b', vision: false, note: 'One key for Qwen, GLM, DeepSeek, Llama and more.' },
];
const SETTINGS_KEY = 'vfx-ai-connection';
/** route: 'direct' = this page calls the provider with the user's key (works on the public site, no install);
 *  'companion' = through the helper on this PC (pnpm ai:server), for models on this computer (Ollama, LM Studio…). */
type Saved = { provider?: 'openai' | 'anthropic' | 'gemini' | 'custom'; baseUrl?: string; model?: string; vision?: boolean; companion?: string; maxRounds?: number; route?: 'direct' | 'companion' };
function loadSaved(): Saved { try { return JSON.parse(localStorage.getItem(SETTINGS_KEY) ?? '{}') as Saved; } catch { return {}; } }
/** Opt-out remembered secrets (user 2026-10-01): API key per provider and the pairing token, in this browser only.
 *  Kept apart from the settings so "Forget" removes exactly them. Readable by any page of the same site origin. */
const SECRETS_KEY = 'vfx-ai-secrets';
type Secrets = { remember?: boolean; token?: string; keys?: Partial<Record<Saved['provider'] & string, string>> };
function loadSecrets(): Secrets { try { return JSON.parse(localStorage.getItem(SECRETS_KEY) ?? '{}') as Secrets; } catch { return {}; } }

function AiPanel({ document: doc, onEdit }: Props) {
  // Connection settings are remembered in this browser; the API key and pairing token too unless "Remember" is off.
  const saved = useRef(loadSaved()).current, secrets = useRef(loadSecrets()).current;
  const [provider, setProvider] = useState<'openai' | 'anthropic' | 'gemini' | 'custom'>(saved.provider ?? 'openai');
  const [baseUrl, setBaseUrl] = useState<string>(saved.baseUrl ?? roots.openai), [model, setModel] = useState(saved.model ?? ''), [apiKey, setApiKey] = useState(secrets.keys?.[saved.provider ?? 'openai'] ?? '');
  const [vision, setVision] = useState(saved.vision ?? true), [companion, setCompanion] = useState(saved.companion ?? 'http://127.0.0.1:5181'), [token, setToken] = useState(secrets.token ?? '');
  const [remember, setRemember] = useState(secrets.remember !== false), keysRef = useRef<Secrets['keys']>({ ...(secrets.keys ?? {}) });
  useEffect(() => {
    try {
      if (!remember) { localStorage.setItem(SECRETS_KEY, JSON.stringify({ remember: false } satisfies Secrets)); return; }
      if (apiKey) keysRef.current = { ...keysRef.current, [provider]: apiKey }; else if (keysRef.current) delete keysRef.current[provider];
      localStorage.setItem(SECRETS_KEY, JSON.stringify({ remember: true, token, keys: keysRef.current } satisfies Secrets));
    } catch { /* private mode */ }
  }, [remember, apiKey, token, provider]);
  const [prompt, setPrompt] = useState(''), [maxRounds, setMaxRounds] = useState(saved.maxRounds ?? 4), [busy, setBusy] = useState(false), [status, setStatus] = useState('');
  const [presetNote, setPresetNote] = useState('');
  const [route, setRoute] = useState<'direct' | 'companion'>(saved.route ?? 'direct');
  const viaCompanion = route === 'companion', ready = !!model.trim() && (!viaCompanion || !!token.trim());
  useEffect(() => {
    try { localStorage.setItem(SETTINGS_KEY, JSON.stringify({ provider, baseUrl, model, vision, companion, maxRounds, route } satisfies Saved)); } catch { /* private mode */ }
  }, [provider, baseUrl, model, vision, companion, maxRounds, route]);
  const [result, setResult] = useState<AiSessionResult | null>(null), [base, setBase] = useState('');
  const abort = useRef<AbortController | null>(null), currentDoc = useRef(doc); currentDoc.current = doc;
  useEffect(() => () => abort.current?.abort(), []);
  const stale = !!result && base !== JSON.stringify(doc);
  const connection: AiConnection = { provider: provider === 'custom' ? 'openai' : provider, baseUrl, model: model.trim(), apiKey: apiKey || undefined, vision };
  const root = () => {
    const url = new URL(companion);
    if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password || url.search || url.hash) throw new Error('Enter a complete companion URL without credentials or query parameters.');
    // The companion is the helper on THIS computer; a model server typed here would be called straight from the page
    // (blocked as mixed content on the https site, and without the guide) - say which box it belongs in.
    if (!['127.0.0.1', 'localhost', '[::1]'].includes(url.hostname)) throw new Error(`The companion URL is the helper running on this computer (normally http://127.0.0.1:5181, printed by pnpm ai:server). Your model server (${url.host}) goes in "API base URL" instead.`);
    if (!token.trim()) throw new Error('Enter the companion pairing token.');
    return companion.replace(/\/+$/, '');
  };
  const request = async (input: AiRequest, signal?: AbortSignal): Promise<AiReply> => {
    if (!viaCompanion) return requestAiDirect(input, signal);
    const timeout = AbortSignal.timeout(MODEL_TIMEOUT_MS + 10_000); // The companion gives up first and says why.
    const r = await fetch(`${root()}/chat`, { method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token.trim()}` }, body: JSON.stringify(input), signal: signal ? AbortSignal.any([signal, timeout]) : timeout });
    const body = await r.json(); if (!r.ok) throw new Error(body.error || `Companion returned HTTP ${r.status}.`); return body;
  };
  const start = async (test: boolean) => {
    const controller = new AbortController(); abort.current = controller; setBusy(true); setStatus(test ? 'Testing the model…' : 'Starting a draft…');
    try {
      if (test) {
        const r = await request({ connection: { ...connection, vision: false }, system: 'You are testing an AI model connection. Respond briefly.', messages: [{ role: 'user', text: 'Reply with: Connection ready.' }], maxTokens: 128 }, controller.signal);
        if (!controller.signal.aborted) setStatus(`Model replied: ${r.text.slice(0, 500)}`);
      } else {
        setResult(null); const snapshot = structuredClone(currentDoc.current); setBase(JSON.stringify(snapshot));
        const r = await runAiSession({ document: snapshot, prompt, connection, maxRounds, signal: controller.signal, request, render: renderAiFrames, onProgress: setStatus });
        if (!controller.signal.aborted) { setResult(r); setStatus(`Draft ready after ${r.rounds} rounds. ${r.visuallyReviewed ? 'The model received and reviewed the latest frames.' : 'Final visual review was not completed.'}`); }
      }
    } catch (e) {
      if (controller.signal.aborted) setStatus('Cancelled. Your effect was not changed.');
      else setStatus(e instanceof Error && (e.name !== 'TypeError' || !viaCompanion) ? e.message : 'Cannot reach the AI companion. Check that pnpm ai:server is running (keep its window open) and the URL and pairing token match what it printed. On the public site, Chrome must also be allowed to reach apps on this device: answer Allow to its prompt, or click the icon left of the address, Site settings, and allow access to apps on this device (local network).');
    } finally { if (abort.current === controller) { setBusy(false); abort.current = null; } }
  };
  const apply = () => {
    if (!result) return;
    if (base !== JSON.stringify(currentDoc.current)) { setStatus('Your effect changed during this run. Discard the draft and run again against the current effect.'); return; }
    const patches: Patch[] = AI_EDIT_FIELDS.filter(k => JSON.stringify(doc[k]) !== JSON.stringify(result.document[k])).map(k => ({ op: 'set', path: [k], value: result.document[k] }));
    if (patches.length) onEdit('Apply AI draft', patches);
    setResult(null); setStatus(patches.length ? 'Applied as one edit. Undo restores your previous effect.' : 'The draft contains no changes.');
  };
  return <div className="ai-panel">
    <p>Describe a change. The AI edits a draft and checks rendered frames before you apply it.</p>
    <details open><summary>AI connection</summary>
      <fieldset disabled={busy}>
        <label>Provider<select aria-label="AI provider" value={provider} onChange={e => { const p = e.target.value as typeof provider; setProvider(p); setBaseUrl(roots[p]); setModel(DEFAULT_MODELS[p] ?? ''); setApiKey(remember ? keysRef.current?.[p] ?? '' : ''); setVision(p !== 'custom'); }}>
          <option value="openai">GPT / OpenAI API</option><option value="anthropic">Claude API</option><option value="gemini">Gemini API</option><option value="custom">Private / custom model</option>
        </select></label>
        {provider === 'custom' && <label>Quick setup<select aria-label="Private model preset" value="" onChange={e => {
          const p = PRIVATE_PRESETS[Number(e.target.value)]; if (!p) return;
          setBaseUrl(p.url); setModel(p.model); setVision(p.vision); setPresetNote(p.note);
        }}><option value="">Choose a server or service…</option>{PRIVATE_PRESETS.map((p, i) => <option key={p.label} value={i}>{p.label}</option>)}</select></label>}
        {provider === 'custom' && presetNote && <p>{presetNote}</p>}
        <label>API base URL<input aria-label="AI API base URL" value={baseUrl} onChange={e => setBaseUrl(e.target.value)} spellCheck={false} /></label>
        <label>Model ID<input aria-label="AI model ID" value={model} placeholder={provider === 'openai' ? 'e.g. a current GPT model name from your OpenAI account' : "Your server's model name"} onChange={e => setModel(e.target.value)} spellCheck={false} /></label>
        <label>API key{provider === 'custom' ? ' (optional)' : ''}<input type="password" aria-label="AI API key" autoComplete="off" value={apiKey} onChange={e => setApiKey(e.target.value)} /></label>
        {KEY_LINKS[provider] && <p>Use your own key: <a href={KEY_LINKS[provider]} target="_blank" rel="noreferrer noopener">get a {provider === 'openai' ? 'OpenAI' : provider === 'gemini' ? 'Gemini' : 'Claude'} API key</a>. Usage is billed to your account by the provider.</p>}
        <label className="ai-check"><input type="checkbox" checked={vision} onChange={e => setVision(e.target.checked)} />Model accepts images</label>
        {provider === 'custom' && <p>Any OpenAI-compatible server works (Qwen, GLM, DeepSeek, Llama…). The model needs a large context window (32k tokens or more): each request carries the effect graph and the relevant documentation. Reasoning models are fine; their thinking is ignored. Keep "accepts images" off for text-only models.</p>}
        {!vision && <p>Text-only mode edits and validates the graph. It renders thumbnails for you, but the model cannot inspect them.</p>}
        <label className="ai-check"><input type="checkbox" checked={viaCompanion} onChange={e => setRoute(e.target.checked ? 'companion' : 'direct')} />Connect through the helper on this PC (for models running on this computer)</label>
        {viaCompanion && <>
          <label>Companion URL (helper on this PC)<input aria-label="AI companion URL" value={companion} onChange={e => setCompanion(e.target.value)} spellCheck={false} /></label>
          <label>Pairing token<input type="password" aria-label="AI pairing token" autoComplete="off" value={token} onChange={e => setToken(e.target.value)} /></label>
        </>}
        <label className="ai-check"><input type="checkbox" checked={remember} onChange={e => { const r = e.target.checked; setRemember(r); if (!r) keysRef.current = {}; }} />Remember API keys{viaCompanion ? ' and pairing token' : ''} in this browser</label>
        <button type="button" disabled={!ready} onClick={() => void start(true)}>Test model connection</button>
      </fieldset>
      {viaCompanion
        ? <p>Start the helper with <code>pnpm ai:server</code> on this PC, then copy its pairing token here (it stays the same between restarts).</p>
        : <p>This page talks to the provider directly with your key; nothing to install.</p>}
      <p>Keys are remembered only in this browser (untick "Remember" to forget them) and are never saved with your effect. Pages of the same site can read browser storage: untick it on shared computers or sites. Requests and, when enabled, preview images go to your chosen model endpoint.</p>
      <p>These are API connections (pay-as-you-go keys). A ChatGPT, Gemini or Claude chat subscription cannot be used here.</p>
    </details>
    <label>Your request<textarea aria-label="AI request" value={prompt} maxLength={8000} rows={4} disabled={busy} onChange={e => setPrompt(e.target.value)} placeholder="Make the sparks spread wider and fade more slowly…" /></label>
    <label>Maximum rounds<select aria-label="AI maximum rounds" value={maxRounds} disabled={busy} onChange={e => setMaxRounds(Number(e.target.value))}>{[2, 3, 4, 5, 6].map(n => <option key={n}>{n}</option>)}</select></label>
    <div className="ai-actions"><button type="button" disabled={busy || !prompt.trim() || !ready} onClick={() => void start(false)}>Create draft</button>
      {busy && <button type="button" onClick={() => abort.current?.abort()}>Cancel AI run</button>}</div>
    <p role="status" aria-live="polite">{status}</p>
    {result && <section aria-label="AI draft"><p style={{ whiteSpace: 'pre-wrap' }}>{result.summary}</p>
      <p>{result.visuallyReviewed ? 'Model reviewed the latest rendered frames. Review them yourself before applying.' : 'Visual review incomplete. Inspect the draft frames before applying.'}</p>
      <div className="ai-frames">{result.frames.map((f, i) => <figure key={i}><img src={f.image} alt={`AI draft at tick ${f.tick}`} /><figcaption>Tick {f.tick}</figcaption></figure>)}</div>
      {stale && <p role="alert">Your effect changed. Run again to make a new draft.</p>}
      <div className="ai-actions"><button type="button" disabled={busy || stale} onClick={apply}>Apply draft</button><button type="button" disabled={busy} onClick={() => { setResult(null); setStatus('Draft discarded.'); }}>Discard draft</button></div>
    </section>}
    <style>{`.ai-panel{display:flex;flex-direction:column;gap:10px;font-size:13px}.ai-panel p{margin:4px 0;color:#aab5c8;overflow-wrap:anywhere}.ai-panel fieldset{border:0;padding:0;display:flex;flex-direction:column;gap:8px;min-width:0}.ai-panel label{display:flex;flex-direction:column;gap:4px}.ai-panel input:not([type=checkbox]),.ai-panel select,.ai-panel textarea{box-sizing:border-box;width:100%;min-width:0;background:#171c26;color:#e4eaf4;border:1px solid #3a4558;border-radius:4px;padding:7px;font:inherit}.ai-panel .ai-check{flex-direction:row;align-items:center}.ai-panel summary{cursor:pointer;margin-bottom:8px}.ai-actions{display:flex;gap:6px;flex-wrap:wrap}.ai-frames{display:flex;flex-direction:column;gap:8px}.ai-frames figure{margin:0}.ai-frames img{max-width:100%;height:auto;display:block;border-radius:4px}.ai-frames figcaption{font-size:11px;color:#aab5c8}`}</style>
  </div>;
}

// Memoized: it is always mounted (hidden when another tab is open), so it must not re-render on every selection.
export default memo(AiPanel);
