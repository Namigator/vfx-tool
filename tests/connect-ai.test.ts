import test, { type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { request } from 'node:http';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { ToolListChangedNotificationSchema } from '@modelcontextprotocol/sdk/types.js';
import { createBridge } from '../mcp/bridge/bridge.ts';
import { defaultFolder, readFile, saveFiles } from '../mcp/bridge/files.ts';
import { createVfxServer } from '../mcp/server.ts';
import { createEditorTools, type EditorHost } from '../src/agent/editorTools.ts';
import { openLink, type LinkState } from '../src/agent/link.ts';
import { agentHash, parseAgentHash, type CallResult, type ToolInfo } from '../src/agent/protocol.ts';
import { installWays } from '../src/agent/install.ts';
import { createBlankDocument } from '../src/graph/fixtures.ts';
import type { EffectDocumentV2 } from '../src/model/types.ts';
import { tempDir } from './tempDir.ts';

const SITE = 'https://editor.example', PAGE = `${SITE}/app/index.html`;
const TOOLS: ToolInfo[] = [
  { name: 'echo', description: 'e', inputSchema: { type: 'object', properties: {} } },
  { name: 'load', description: 'l', inputSchema: { type: 'object', properties: { path: { type: 'string' } } }, reads: 'path' },
  { name: 'save', description: 's', inputSchema: { type: 'object', properties: {} }, saves: 'out' },
];

// The browser adds the page's Origin to every request by itself; Node's fetch does not.
const plainFetch = globalThis.fetch;
globalThis.fetch = (url, init) => plainFetch(url, { ...init, headers: { Origin: SITE, ...(init?.headers as Record<string, string>) } });

/** A helper with a pretend browser: each opened link becomes a tab that answers calls with `answer`. */
async function start(t: TestContext, o: { waitMs?: number; opens?: boolean; tabTools?: ToolInfo[]; answer?: (name: string, args: unknown, file?: { name: string; base64: string }) => Promise<CallResult> } = {}) {
  const tabs: { close(): void; states: LinkState[] }[] = [], folder = tempDir('vfx-connect-');
  const openTab = (url: string) => {
    const target = parseAgentHash(new URL(url).hash)!, states: LinkState[] = [];
    const close = openLink({ ...target, tools: o.tabTools ?? TOOLS, call: o.answer ?? (async (name, args) => ({ content: [{ type: 'text', text: `${name} ${JSON.stringify(args)}` }] })), onState: s => states.push(s) });
    tabs.push({ close, states });
  };
  const opened: string[] = [];
  const bridge = createBridge({ tools: TOOLS, page: PAGE, version: '1', folder, waitMs: o.waitMs ?? 3000, open: url => { opened.push(url); if (o.opens !== false) openTab(url); } });
  const client = new Client({ name: 'test-app', version: '1' }), [a, b] = InMemoryTransport.createLinkedPair();
  await Promise.all([bridge.server.connect(a), client.connect(b)]);
  t.after(() => { for (const x of tabs) x.close(); bridge.close(); });
  const call = async (name: string, args: Record<string, unknown> = {}) => { const r = await client.callTool({ name, arguments: args }) as CallResult; return { text: r.content.map(c => (c.type === 'text' ? c.text : '[image]')).join('\n'), error: r.isError === true }; };
  return { bridge, client, call, tabs, opened, openTab, folder };
}

const until = async (what: () => boolean) => { for (let i = 0; i < 200; i++) { if (what()) return; await new Promise(r => setTimeout(r, 10)); } assert.fail(`never happened: ${what}`); };

test('the first tool call opens the editor once and is answered by the tab', async t => {
  const { client, call, opened } = await start(t);
  assert.deepEqual((await client.listTools()).tools.map(x => x.name), ['vfx_open_editor', 'echo', 'load', 'save']);
  assert.equal(opened.length, 0, 'listing tools opens nothing');
  assert.deepEqual(await call('echo', { a: 1 }), { text: 'echo {"a":1}', error: false });
  await Promise.all([call('echo'), call('echo')]);
  assert.equal(opened.length, 1);
  assert.ok(opened[0].startsWith(`${PAGE}?ai=1#agent=`), 'the key sits after #, which browsers never send to a site');
});

test('no tab: the answer says what to do, and trying again does not open more tabs', async t => {
  const { call, opened } = await start(t, { opens: false, waitMs: 50 });
  const r = await call('echo');
  assert.ok(r.error);
  assert.match(r.text, /press Allow/);
  assert.ok(r.text.includes(opened[0]));
  await call('echo');
  assert.equal(opened.length, 1);
  await call('vfx_open_editor');
  assert.equal(opened.length, 2, 'asking for the editor opens it again');
});

test('a reloaded tab reconnects without a second one; a call cut off by it fails with a warning', async t => {
  let hang = true;
  const { call, opened, openTab, tabs } = await start(t, { answer: async name => (hang && name === 'echo' ? new Promise(() => {}) : { content: [{ type: 'text', text: 'done' }] }) });
  assert.equal((await call('load')).text, 'done');
  const cut = call('echo');
  await new Promise(r => setTimeout(r, 50));
  tabs[0].close();
  assert.match((await cut).text, /closed or reloaded/);
  hang = false;
  const next = call('echo');
  setTimeout(() => openTab(opened[0]), 100);
  assert.equal((await next).text, 'done');
  assert.equal(opened.length, 1);
});

test('a second tab takes over and the first one stops', async t => {
  const { call, opened, openTab, tabs } = await start(t);
  await call('echo');
  openTab(opened[0]);
  await until(() => tabs[0].states.at(-1) === 'replaced' && tabs[1].states.at(-1) === 'connected');
  assert.equal((await call('echo')).error, false);
});

test('an installed helper takes the tool list of a newer site', async t => {
  const { client, call } = await start(t, { tabTools: [...TOOLS, { name: 'newer', description: 'n', inputSchema: { type: 'object', properties: {} } }] });
  let told = false;
  client.setNotificationHandler(ToolListChangedNotificationSchema, () => { told = true; });
  await call('echo');
  await until(() => told);
  assert.ok((await client.listTools()).tools.some(x => x.name === 'newer'));
  assert.equal((await call('newer')).error, false);
});

test('files: the helper reads what is imported and saves what is exported', async t => {
  const dir = tempDir('vfx-connect-files-'), picture = join(dir, 'a.png');
  writeFileSync(picture, 'pixels');
  let path = 'Fire/fire.tscn';
  const { call, folder } = await start(t, { answer: async (name, _args, file) => (name === 'load'
    ? { content: [{ type: 'text', text: `${file?.name} ${Buffer.from(file?.base64 ?? '', 'base64')}` }] }
    : { content: [{ type: 'text', text: 'made' }], files: [{ path, base64: Buffer.from('scene').toString('base64') }] }) });
  assert.equal((await call('load', { path: picture })).text, 'a.png pixels');
  assert.match((await call('load', { path: join(dir, 'missing.png') })).text, /No file at/);
  assert.match((await call('load', { path: join(homedir(), '.ssh', 'id_rsa') })).text, /Only these files/);
  await call('save');
  assert.equal(readFileSync(join(folder, 'out', 'Fire', 'fire.tscn'), 'utf8'), 'scene');
  await call('save', { folder: join(dir, 'game') });
  assert.equal(readFileSync(join(dir, 'game', 'Fire', 'fire.tscn'), 'utf8'), 'scene');
  path = '../escape.tscn';
  assert.match((await call('save', { folder: join(dir, 'game') })).text, /not allowed/);
  assert.equal(existsSync(join(dir, 'escape.tscn')), false);
});

test('saved names stay inside the folder and are never programs', () => {
  const dir = tempDir('vfx-connect-save-');
  for (const path of ['../a.png', 'a/../../b.png', '/etc/a.png', 'C:/a.png', 'a\\..\\b.png', 'a//b.png', 'run.exe', 'run.bat', '.bashrc', 'a.png:x.png']) assert.throws(() => saveFiles([{ path: 'ok.png', base64: '' }, { path, base64: '' }], dir), /not allowed/, path);
  assert.equal(existsSync(join(dir, 'ok.png')), false, 'nothing is written when one name is refused');
  assert.throws(() => readFile(join(dir, 'x.env')), /Only these files/);
  assert.equal(defaultFolder(dir, homedir()).startsWith(join(homedir(), 'AppData')), false);
  assert.equal(defaultFolder(homedir(), homedir()), join(homedir(), 'Downloads', 'vfx-studio'));
});

test('only the editor\'s site with this run\'s key gets through', async t => {
  const { bridge } = await start(t, { opens: false });
  const url = await bridge.link.url(), { port, key } = parseAgentHash(new URL(url).hash)!;
  const ask = (headers: Record<string, string>, method = 'POST') => new Promise<{ status: number; origin?: string }>((ok, no) => {
    const r = request({ host: '127.0.0.1', port, path: '/link', method, headers }, res => { res.resume(); ok({ status: res.statusCode!, origin: res.headers['access-control-allow-origin'] }); });
    r.on('error', no); r.end(method === 'POST' ? '{"type":"result","id":0,"result":{"content":[]}}' : undefined);
  });
  const right = { Origin: SITE, Authorization: `Bearer ${key}`, Host: `127.0.0.1:${port}` };
  assert.deepEqual(await ask(right), { status: 204, origin: SITE });
  assert.equal((await ask({ ...right, Origin: 'https://evil.example' })).status, 403);
  assert.equal((await ask({ Authorization: right.Authorization, Host: right.Host })).status, 403, 'no Origin');
  assert.equal((await ask({ ...right, Authorization: `Bearer ${'x'.repeat(key.length)}` })).status, 403);
  assert.equal((await ask({ ...right, Host: 'evil.example' })).status, 403, 'a domain pointed at this computer');
  assert.deepEqual(await ask({ Origin: 'https://evil.example', Host: right.Host }, 'OPTIONS'), { status: 403, origin: undefined });
  assert.equal((await ask({ Origin: SITE, Host: right.Host }, 'OPTIONS')).status, 204);
});

test('the link is read back exactly, and nothing else is taken for one', () => {
  const key = 'abcdefghijklmnopqrstuvwxyz-_12';
  assert.deepEqual(parseAgentHash(agentHash(50123, key)), { port: 50123, key });
  for (const bad of ['', '#agent=', '#agent=80.' + key, `#agent=70000.${key}`, '#agent=50123.short', `#agent=50123.${key}/x`, '#community=a']) assert.equal(parseAgentHash(bad), null, bad);
});

function fakeEditor() {
  let doc: EffectDocumentV2 = createBlankDocument();
  const edits: string[] = [];
  const host: EditorHost = { document: () => structuredClone(doc), edit: (label, next) => { edits.push(label); doc = next; return ''; }, open: next => { doc = next; return ''; }, undo: () => false, redo: () => false, projects: () => [], userComponents: { list: () => [], save: () => {}, remove: () => {} } };
  return { tools: createEditorTools(host), edits, doc: () => doc };
}
const textOf = (r: CallResult) => r.content.map(c => (c.type === 'text' ? c.text : '')).join('\n');

test('the tools edit the open effect: preset, knob, refused change', async () => {
  const { tools, edits, doc } = fakeEditor();
  assert.match(textOf(await tools.call('vfx_new_document', { component: 'fireball', name: 'Mine' })), /Opened a new effect "Mine"/);
  assert.equal((await tools.call('vfx_set_control', { control: 'Colour', value: '#3060FF' })).isError, undefined);
  assert.equal(edits.length, 1);
  const before = JSON.stringify(doc());
  const refused = await tools.call('vfx_connect', { from: 'nope.out', to: 'nope.in' });
  assert.equal(refused.isError, true);
  assert.equal(JSON.stringify(doc()), before);
  assert.match(textOf(await tools.call('vfx_set_control', { control: 'Colour' })), /Wrong arguments/);
  assert.match(textOf(await tools.call('vfx_nope', {})), /no tool/);
});

test('editor tools carry the project server\'s names and never ask for a document id', async () => {
  const { tools } = fakeEditor(), client = new Client({ name: 't', version: '1' }), [a, b] = InMemoryTransport.createLinkedPair();
  await Promise.all([createVfxServer({ root: tempDir('vfx-connect-names-') }).connect(a), client.connect(b)]);
  const server = new Set((await client.listTools()).tools.map(x => x.name));
  for (const x of tools.list) {
    assert.ok(server.has(x.name), `${x.name} is not a project server tool, so the guide does not explain it`);
    assert.equal(JSON.stringify(x.inputSchema).includes('"docId"'), false, x.name);
  }
});

test('install instructions: typed lines survive every shell; links and settings start the same helper', () => {
  const ways = installWays(), by = (id: string) => ways.find(w => w.id === id)!;
  // PowerShell drops "--" and Git Bash rewrites "/c": both broke the first version of these lines.
  for (const id of ['claude-code', 'codex']) assert.doesNotMatch(by(id).copy!, / -- | \/c | -y |["'$&|]/, id);
  assert.match(by('claude-code').copy!, /^claude mcp add -s user vfx-studio npx https:\/\/\S+\/mcp\.tgz$/);
  const server = JSON.parse(by('other').copy!).mcpServers['vfx-studio'];
  assert.deepEqual(JSON.parse(atob(new URL(by('cursor').link!.href).searchParams.get('config')!)), server);
  assert.deepEqual(JSON.parse(decodeURIComponent(by('vscode').link!.href.split('?')[1])), { name: 'vfx-studio', ...server });
});
