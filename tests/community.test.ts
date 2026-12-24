import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createBlankDocument, createF01Document } from '../src/graph/fixtures.ts';
import { buildPack, readPack, readZip, writeZip } from '../src/model/vfxpack.ts';
import { effectFolder, effectLink, fetchEffect, fetchLibrary, parseEffectHash, searchLibrary, shareIssueLink, SHARE_ISSUE_PREFIX } from '../src/community/library.ts';
import { buildShareFile, checkShareInfo, readShareFile, shareFileName, SHARE_LIMITS, webpSize, type PreviewGrid, type ShareInfo } from '../src/community/share.ts';
import type { EffectDocumentV2 } from '../src/model/types.ts';
import { pickFrames } from '../src/community/previewFrames.ts';
import { changeBranch } from '../tools/community/branch.ts';
import { attachedFile, handle, type Deps, type IssueEvent } from '../tools/community/run.ts';

const info: ShareInfo = { title: 'Tiny Fireball', author: 'Sam', description: 'A small one.', kind: 'Fire' };
const grid: PreviewGrid = { columns: 6, rows: 4, frameWidth: 240, frameHeight: 180, durationTicks: 90 };

/** Only the header of an extended WebP: the checks read its size, never its pixels. */
function webp(width = 1440, height = 720): Uint8Array {
  const b = new Uint8Array(40), v = new DataView(b.buffer);
  b.set(new TextEncoder().encode('RIFF'), 0); b.set(new TextEncoder().encode('WEBPVP8X'), 8);
  v.setUint32(4, 32, true); v.setUint32(16, 10, true);
  v.setUint16(24, (width - 1) & 0xffff, true); v.setUint8(26, (width - 1) >> 16);
  v.setUint16(27, (height - 1) & 0xffff, true); v.setUint8(29, (height - 1) >> 16);
  return b;
}
async function pack(doc: EffectDocumentV2 = createF01Document()): Promise<Uint8Array> {
  const r = await buildPack(doc, new Map(), { draft: false });
  assert.ok(r.ok, r.ok ? '' : r.message);
  return r.value;
}
async function shareFile(over: Partial<ShareInfo> = {}): Promise<Uint8Array> {
  const r = buildShareFile({ ...info, ...over }, await pack(), { grid, webp: webp() });
  assert.ok(r.ok, r.ok ? '' : r.message);
  return r.value;
}
/** The same share file with one of its files replaced (undefined removes it). */
function swap(file: Uint8Array, path: string, bytes?: Uint8Array): Uint8Array {
  const z = readZip(file);
  assert.ok(z.ok);
  return writeZip([...z.entries.filter(e => e.path !== path), ...(bytes ? [{ path, bytes }] : [])]);
}
const rejects = async (file: Uint8Array, why: RegExp) => { const r = await readShareFile(file); assert.ok(!r.ok, 'must be refused'); assert.match(r.message, why); };

test('a shared file carries the effect, its maker and its preview', async () => {
  const r = await readShareFile(await shareFile());
  assert.ok(r.ok, r.ok ? '' : r.message);
  assert.deepEqual(r.value.info, info);
  assert.deepEqual(r.value.grid, grid);
  assert.deepEqual(r.value.document, createF01Document());
  assert.deepEqual(webpSize(r.value.preview), { width: 1440, height: 720 });
});

test('names are cleaned of characters that could disguise them, and bounded', () => {
  const r = checkShareInfo({ ...info, title: '  Fire\u202E\u0007   ball\n ', author: 'Sam' });
  assert.ok(r.ok);
  assert.equal(r.value.title, 'Fire ball');
  assert.ok(!checkShareInfo({ ...info, title: 'x'.repeat(SHARE_LIMITS.title + 1) }).ok);
  assert.ok(!checkShareInfo({ ...info, author: ' ' }).ok);
  assert.ok(!checkShareInfo({ ...info, kind: 'Fireworks' }).ok);
  assert.ok(!checkShareInfo(null).ok);
});

test('files that were tampered with are refused', async () => {
  const good = await shareFile(), json = (v: unknown) => new TextEncoder().encode(JSON.stringify(v));
  const manifest = { format: 'vfx-studio-share', version: 1, ...info, terms: 1, preview: grid };
  await rejects(new Uint8Array(100), /ZIP/);
  await rejects(new Uint8Array(SHARE_LIMITS.file + 1), /larger/);
  await rejects(swap(good, 'preview.webp'), /Share button/);
  await rejects(swap(good, 'extra.html', json('<script>')), /Share button/);
  await rejects(swap(good, 'preview.webp', new TextEncoder().encode('<svg onload="alert(1)"></svg>             ')), /WebP/);
  await rejects(swap(good, 'preview.webp', webp(16000, 16000)), /does not match/);
  await rejects(swap(good, 'share.json', json({ ...manifest, preview: { ...grid, columns: 4000 } })), /layout/);
  await rejects(swap(good, 'share.json', json({ ...manifest, terms: 0 })), /terms/);
  await rejects(swap(good, 'effect.vfxpack', new Uint8Array(50)), /ZIP/);
  await rejects(swap(good, 'effect.vfxpack', await pack(createBlankDocument())), /empty/);
});

test('a preview shows the part of the effect where something is visible', () => {
  assert.deepEqual(pickFrames([0, 0, 50, 900, 0, 400, 30, 0]), { frames: [3, 4, 5], columns: 3, rows: 1, first: 3, last: 5 });
  assert.deepEqual(pickFrames([0, 0, 0]).frames, [0, 1, 2], 'a dark effect is shown whole');
  assert.deepEqual(pickFrames([5]).frames, [0]);
  for (let n = 1; n <= 60; n++) {
    const p = pickFrames(new Array(n).fill(9));
    assert.equal(p.frames.length, p.columns * p.rows, 'no empty cell');
    assert.ok(p.frames.length <= 24 && new Set(p.frames).size === p.frames.length && p.frames.at(-1)! < n);
  }
});

test('library list: unusable entries are skipped, search looks at every word', async () => {
  const entry = { ...info, id: 'tiny-fireball-12', issue: 12, sharedAt: '2026-12-24T00:00:00.000Z', bytes: 1000, preview: grid };
  const get = (async (url: string) => (url.endsWith('index.json')
    ? new Response(JSON.stringify({ effects: [entry, { ...entry, id: '../../evil' }, { ...entry, preview: null }, 7] }))
    : new Response('', { status: 404 }))) as unknown as typeof fetch;
  const list = await fetchLibrary('https://x.test/', get);
  assert.deepEqual(list, [entry]);
  assert.equal(searchLibrary(list, 'sam FIRE').length, 1);
  assert.equal(searchLibrary(list, 'sam water').length, 0);
  await assert.rejects(fetchEffect('tiny-fireball-12', 'https://x.test/', get), /not in the library/);
  await assert.rejects(fetchEffect('../secret', 'https://x.test/', get), /not a library effect/);
  assert.deepEqual(await fetchLibrary('https://x.test/', (async () => new Response('', { status: 404 })) as unknown as typeof fetch), []);
});

test('links: only library effects open, and the GitHub page is filled in', () => {
  assert.equal(parseEffectHash(new URL(effectLink('tiny-fireball-12')).hash), 'tiny-fireball-12');
  assert.equal(effectFolder(parseEffectHash('#community=pending-12')!), 'pending/12');
  for (const bad of ['#community=https://evil.test/x', '#community=../x', '#community=', '#feedback=Bug', '']) assert.equal(parseEffectHash(bad), null);
  const url = new URL(shareIssueLink({ ...info, title: 'Rain & fog? #1' }, shareFileName('Rain & fog? #1')));
  assert.equal(url.searchParams.get('title'), `${SHARE_ISSUE_PREFIX}Rain & fog? #1`);
  assert.match(url.searchParams.get('body')!, /rain-fog-1-share\.zip/);
});

test('only files stored by GitHub are fetched', () => {
  assert.equal(attachedFile('Drop it here\n[a.zip](https://github.com/user-attachments/files/123/a-share.zip)'), 'https://github.com/user-attachments/files/123/a-share.zip');
  for (const body of [null, '', 'https://evil.test/a.zip', 'https://github.com/user-attachments/files/1/../../x/a.zip', 'https://github.com.evil.test/user-attachments/files/1/a.zip']) assert.equal(attachedFile(body), null);
});

test('from a GitHub issue to the library and out again', async () => {
  const root = mkdtempSync(join(tmpdir(), 'community-test-'));
  const inBranch = (path: string) => (existsSync(join(root, path)) ? readFileSync(join(root, path)) : null);
  const said: string[] = [], closed: number[] = [];
  let file = await shareFile({ author: '@everyone `hi`' });
  const deps: Deps = {
    change: edit => edit(root).result, rawBase: 'https://raw.test/', now: () => new Date('2026-12-24T10:00:00Z'), download: async () => file,
    github: { comment: async (_n, t) => { said.push(t); }, close: async n => { closed.push(n); }, addLabels: async () => {} },
  };
  const link = 'https://github.com/user-attachments/files/1/a-share.zip';
  const event = (number: number, action: string, more: Partial<IssueEvent['issue']> & { label?: string } = {}): IssueEvent =>
    ({ action, ...(more.label ? { label: { name: more.label } } : {}), issue: { number, title: 'Share: Tiny Fireball', body: link, state: 'open', ...more } });
  try {
    assert.equal(await handle(event(1, 'opened', { title: 'Bug: it broke' }), deps), 'not a shared effect');
    assert.equal(await handle(event(12, 'labeled', { label: 'approved' }), deps), 'nothing to approve');
    assert.equal(await handle(event(12, 'opened', { body: 'no file' }), deps), 'no file');
    assert.equal(await handle(event(12, 'edited'), deps), 'waiting for approval');
    assert.match(said.at(-1)!, /`@everyone 'hi'`/, 'a name cannot mention people or break out of its box');
    assert.match(said.at(-1)!, /#community=pending-12/);
    assert.equal(inBranch('index.json'), null, 'nothing is in the library before approval');

    const reviewed = inBranch('pending/12/effect.vfxpack')!;
    file = await shareFile({ title: 'Something else' });
    assert.equal(await handle(event(12, 'edited'), deps), 'already checked');
    assert.equal(await handle(event(12, 'labeled', { label: 'approved' }), deps), 'approved tiny-fireball-12');
    assert.deepEqual(closed, [12]);
    assert.ok(reviewed.equals(inBranch('effects/tiny-fireball-12/effect.vfxpack')!), 'what was reviewed is what is published, byte for byte');
    assert.equal(inBranch('pending/12/entry.json'), null);
    assert.ok((await readPack(new Uint8Array(inBranch('effects/tiny-fireball-12/effect.vfxpack')!))).ok);
    const list = JSON.parse(inBranch('index.json')!.toString()).effects;
    assert.deepEqual(list.map((e: { id: string; sharedAt: string }) => [e.id, e.sharedAt]), [['tiny-fireball-12', '2026-12-24T10:00:00.000Z']]);

    assert.equal(await handle(event(13, 'opened'), deps), 'waiting for approval');
    assert.equal(await handle(event(13, 'closed', { state: 'closed' }), deps), 'refused');
    assert.equal(inBranch('pending/13/entry.json'), null);
    assert.equal(await handle(event(13, 'edited', { state: 'closed' }), deps), 'closed already');

    file = new Uint8Array(10);
    assert.match(await handle(event(14, 'opened'), deps), /^rejected/);

    assert.equal(await handle(event(12, 'labeled', { label: 'take-down', state: 'closed' }), deps), 'removed (approved)');
    assert.deepEqual(JSON.parse(inBranch('index.json')!.toString()), { effects: [] });
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('two approvals at the same moment both land', () => {
  const root = mkdtempSync(join(tmpdir(), 'community-race-')), remote = join(root, 'remote.git');
  execFileSync('git', ['init', '-q', '--bare', remote]);
  const target = { remote, branch: 'community' };
  try {
    let runs = 0;
    changeBranch(target, dir => {
      // The other job finishes between this one's fetch and push.
      if (runs++ === 0) changeBranch(target, other => { writeFileSync(join(other, 'b.txt'), 'b'); return { result: null, message: 'b' }; });
      writeFileSync(join(dir, 'a.txt'), 'a');
      return { result: null, message: 'a' };
    });
    assert.equal(runs, 2);
    assert.equal(execFileSync('git', ['--git-dir', remote, 'ls-tree', '--name-only', 'community'], { encoding: 'utf8' }).trim(), 'a.txt\nb.txt');
  } finally { rmSync(root, { recursive: true, force: true }); }
});
