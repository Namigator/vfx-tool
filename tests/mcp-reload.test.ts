import test from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { tempDir } from './tempDir.ts';

// Stands in for mcp/vfx-mcp.ts: answers `echo` byte by byte, dies on `die`, never answers `hang`.
const FAKE_SERVER = `
let buf = '';
process.stdin.setEncoding('utf8');
process.stdin.on('data', c => { buf += c; let i; while ((i = buf.indexOf('\\n')) >= 0) { const m = JSON.parse(buf.slice(0, i)); buf = buf.slice(i + 1); on(m); } });
let queue = Promise.resolve();
const slow = text => { queue = queue.then(async () => { for (const b of Buffer.from(text + '\\n')) { process.stdout.write(Buffer.from([b])); await new Promise(r => setImmediate(r)); } }); };
const on = m => {
  if (m.method === 'die') process.exit(1);
  if (m.method === 'initialize') slow(JSON.stringify({ jsonrpc: '2.0', id: m.id, result: { ok: true } }));
  if (m.method === 'echo') slow(JSON.stringify({ jsonrpc: '2.0', id: m.id, result: m.params }));
};`;

test('the reloading MCP wrapper keeps non-English text intact and answers every request once across a server crash', { timeout: 30_000 }, async () => {
  const cwd = tempDir('vfx-reload-');
  mkdirSync(join(cwd, 'mcp')); mkdirSync(join(cwd, 'src'));
  writeFileSync(join(cwd, 'mcp', 'vfx-mcp.ts'), FAKE_SERVER);
  const proc = spawn(process.execPath, [resolve('mcp/vfx-mcp-reload.mjs')], { cwd, stdio: ['pipe', 'pipe', 'ignore'] });
  const got: { id?: unknown; method?: string; result?: { text?: string }; error?: unknown }[] = [];
  let buf = '', wake = () => {};
  proc.stdout.setEncoding('utf8');
  proc.stdout.on('data', (c: string) => { buf += c; let i; while ((i = buf.indexOf('\n')) >= 0) { got.push(JSON.parse(buf.slice(0, i))); buf = buf.slice(i + 1); } wake(); });
  const until = async (ok: () => boolean) => { while (!ok()) await new Promise<void>(r => { wake = r; }); };
  const send = (m: object) => proc.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', ...m })}\n`);
  try {
    send({ id: 1, method: 'initialize' });
    send({ id: 2, method: 'echo', params: { text: 'אש 火 é' } });
    await until(() => got.some(m => m.id === 2));
    assert.equal(got.find(m => m.id === 2)!.result!.text, 'אש 火 é');
    send({ id: 3, method: 'die' });
    await until(() => got.some(m => m.id === 3));
    assert.ok(got.find(m => m.id === 3)!.error, 'the request that was open gets an error');
    send({ id: 4, method: 'echo', params: { text: 'after' } }); // Arrives while no server is running.
    await until(() => got.some(m => m.id === 4));
    assert.deepEqual(got.filter(m => m.id === 4).map(m => m.result?.text), ['after']);
  } finally { proc.stdin.end(); proc.kill(); }
});
