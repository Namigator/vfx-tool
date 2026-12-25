// Plays an AI app: starts the built helper like Claude would, builds an effect in a real (headless) browser tab, looks at
// it, exports it, reloads the tab and hides it.   node tools/connect-ai-check.mjs [editor URL] [mcp.tgz URL]
// Needs the dev server (or a URL) and a built helper: node --experimental-strip-types tools/build-bridge.mjs work/bridge
// On a public page it also answers Chrome's "reach apps on this computer" question: refused first, then allowed.
// With an mcp.tgz URL the helper is installed from there by npx, the way the Connect AI window tells people to.
import { mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';

const page = process.argv[2] ?? 'http://127.0.0.1:5174/index.html', out = resolve('work/bridge/check'), cdp = 9347;
rmSync(out, { recursive: true, force: true });
mkdirSync(out, { recursive: true });
const profile = mkdtempSync(join(tmpdir(), 'vfx-connect-'));
const helper = process.argv[3] ? [...(process.platform === 'win32' ? ['cmd', '/c'] : []), 'npx', '-y', process.argv[3]] : [process.execPath, resolve('work/bridge/package/index.mjs')];
const client = new Client({ name: 'check', title: 'Check AI', version: '1' });
await client.connect(new StdioClientTransport({
  command: helper[0], args: helper.slice(1),
  env: { ...process.env, VFX_STUDIO_URL: page, VFX_STUDIO_BROWSER: process.execPath, NODE_OPTIONS: `--import ${pathToFileURL(resolve('tools/connect-ai-browser.mjs')).href}`, CHECK_CDP: String(cdp), CHECK_PROFILE: profile },
}));

let failed = 0;
const check = (name, good, detail = '') => { if (!good) failed++; console.log(`${good ? 'ok  ' : 'FAIL'} ${name}${detail ? `  ${detail}` : ''}`); };
const call = async (name, args = {}) => {
  const t = Date.now(), r = await client.callTool({ name, arguments: args }, undefined, { timeout: 120_000 });
  const text = r.content.filter(c => c.type === 'text').map(c => c.text).join('\n'), images = r.content.filter(c => c.type === 'image');
  return { text, images, error: r.isError === true, ms: Date.now() - t };
};
const tabs = async () => (await (await fetch(`http://127.0.0.1:${cdp}/json`)).json()).filter(t => t.type === 'page');
/** Runs one DevTools command on a tab. */
const devtools = async (tab, method, params = {}) => {
  const ws = new WebSocket(tab.webSocketDebuggerUrl);
  await new Promise((ok, no) => { ws.onopen = ok; ws.onerror = no; });
  const reply = new Promise(ok => { ws.onmessage = e => { const m = JSON.parse(e.data); if (m.id === 1) ok(m.result); }; });
  ws.send(JSON.stringify({ id: 1, method, params }));
  const r = await reply; ws.close(); return r;
};
/** Headless Chrome refuses a public page's "reach apps on this computer" question by itself: be the user who allows it. */
const allow = async () => {
  const run = async expression => (await devtools((await tabs())[0], 'Runtime.evaluate', { expression, returnByValue: true }))?.result?.value;
  const refused = `[...document.querySelectorAll('button')].some(b => b.textContent.trim() === 'Try again')`;
  let seen = false;
  for (let i = 0; i < 150 && !seen; i++) { await new Promise(ok => setTimeout(ok, 200)); seen = await run(refused).catch(() => false) === true; }
  check('a refused browser question shows the notice', seen);
  // Granted on the page's own connection and used on it at once: the grant ends when that connection closes.
  const ws = new WebSocket((await tabs())[0].webSocketDebuggerUrl);
  await new Promise((ok, no) => { ws.onopen = ok; ws.onerror = no; });
  ws.send(JSON.stringify({ id: 1, method: 'Browser.grantPermissions', params: { origin: new URL(page).origin, permissions: ['localNetworkAccess', 'loopbackNetwork', 'localNetwork'] } }));
  await new Promise(ok => { ws.onmessage = ok; });
  await run(`[...document.querySelectorAll('button')].find(b => b.textContent.trim() === 'Try again')?.click()`);
  permission = ws;
};
let permission;
const shot = async name => { const r = await devtools((await tabs()).find(t => t.url.startsWith(page.split('#')[0])), 'Page.captureScreenshot'); writeFileSync(join(out, `${name}.png`), Buffer.from(r.data, 'base64')); };

try {
  const listed = (await client.listTools()).tools;
  check('tools are listed before any browser is open', listed.length > 40, `${listed.length} tools, ${JSON.stringify(listed).length} characters`);
  const firstCall = call('vfx_list_components');
  if (!['127.0.0.1', 'localhost'].includes(new URL(page).hostname)) await allow();
  let r = await firstCall;
  check('the first call opens the editor and connects', !r.error && /fireball/.test(r.text), `${r.ms} ms ${r.error ? r.text : ''}`);
  if (r.error) throw new Error('no connection, nothing else can be checked');
  r = await call('vfx_new_document', { component: 'fireball', name: 'Agent fireball' });
  check('opens a preset', !r.error, r.text);
  r = await call('vfx_list_controls');
  const colour = /^(\S+) \[.*colour picker/m.exec(r.text)?.[1];
  check('lists the knobs', !!colour, colour);
  r = await call('vfx_set_control', { control: colour, value: '#3060FF' });
  check('turns a knob', !r.error, r.text);
  r = await call('vfx_compile');
  check('compiles', !r.error && /particles OK/.test(r.text) && !/FAILED/.test(r.text), r.text.split('\n').find(l => /audio/.test(l)) ?? '');
  r = await call('vfx_contact_sheet', { count: 8 });
  check('sends back a picture', r.images.length === 1, `${r.ms} ms`);
  if (r.images[0]) writeFileSync(join(out, 'sheet.png'), Buffer.from(r.images[0].data, 'base64'));
  await new Promise(ok => setTimeout(ok, 1500));
  await shot('editor');
  r = await call('vfx_guide', { topic: 'workflow' });
  check('serves the guide', !r.error && r.text.length > 1000);
  r = await call('vfx_connect', { from: 'nope.out', to: 'nope.in' });
  check('refuses a wrong edit', r.error, r.text.split('\n')[0]);
  r = await call('vfx_undo');
  check('undoes', !r.error, r.text);
  await call('vfx_redo');
  for (const kind of ['roblox', 'godot', 'unity', 'unreal', 'pack']) {
    r = await call(`vfx_export_${kind}`, { folder: join(out, kind) });
    check(`exports ${kind}`, !r.error && readdirSync(join(out, kind)).length > 0, r.error ? r.text : r.text.split('\n').find(l => l.startsWith('Saved')));
  }
  r = await call('vfx_export_media', { format: 'spritesheet', size: 64, fps: 10, folder: join(out, 'media') });
  check('exports a sprite sheet', !r.error && r.images.length === 1, r.error ? r.text : '');
  writeFileSync(join(out, 'pic.png'), Buffer.from((await call('vfx_render_frames', { ticks: [20], width: 256, height: 256 })).images[0].data, 'base64'));
  r = await call('vfx_import_texture', { path: join(out, 'pic.png') });
  check('imports a picture from disk', !r.error, r.text);
  r = await call('vfx_open_document', { path: join(out, 'pack', readdirSync(join(out, 'pack'))[0]) });
  check('opens a pack from disk and keeps the open effect', !r.error && /kept in Projects/.test(r.text), r.text.split('\n')[0]);
  r = await call('vfx_list_documents');
  check('lists Projects', /Agent fireball \(saved/.test(r.text), r.text.replace(/\n/g, ' | '));

  const evaluate = async (tab, expression) => (await devtools(tab, 'Runtime.evaluate', { expression }))?.result?.value;
  await evaluate((await tabs())[0], 'window.beforeReload = true; setTimeout(() => location.reload(), 50)');
  for (let i = 0; i < 100 && await evaluate((await tabs())[0], 'window.beforeReload') === true; i++) await new Promise(ok => setTimeout(ok, 50));
  check('the tab really reloaded', await evaluate((await tabs())[0], 'window.beforeReload') !== true);
  r = await call('vfx_get_document');
  check('a reload reconnects by itself, effect intact', !r.error && /Agent fireball/.test(r.text) && (await tabs()).length === 1, `${r.ms} ms ${r.error ? r.text : ''}`);

  const editor = (await tabs())[0];
  await fetch(`http://127.0.0.1:${cdp}/json/new?about:blank`, { method: 'PUT' });
  const hidden = await evaluate(editor, 'document.hidden');
  await call('vfx_set_control', { control: colour, value: '#30FF60' });
  r = await call('vfx_contact_sheet', { count: 16 });
  check('renders while the tab is hidden', hidden === true && r.images.length === 1 && r.ms < 20_000, `hidden ${hidden}, ${r.ms} ms`);
  r = await call('vfx_render_frames', { ticks: [10, 30] });
  check('looks again without measuring the effect again', r.images.length === 2, `${r.ms} ms`);
} catch (e) { check('ran to the end', false, e?.stack ?? String(e)); }

permission?.close();
const last = await tabs().catch(() => []);
await client.close();
await new Promise(ok => setTimeout(ok, 1500));
if (last[0]) {
  const v = await (await fetch(`http://127.0.0.1:${cdp}/json/version`)).json();
  await devtools({ webSocketDebuggerUrl: v.webSocketDebuggerUrl }, 'Browser.close').catch(() => {});
}
await new Promise(ok => setTimeout(ok, 800));
try { rmSync(profile, { recursive: true, force: true, maxRetries: 10, retryDelay: 500 }); } catch { console.log(`left behind (still in use): ${profile}`); }
console.log(failed ? `${failed} FAILED` : 'ALL PASSED', `- pictures and files in ${out}`);
process.exit(failed ? 1 : 0);
