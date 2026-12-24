// The files of the `community` branch, as plain folder operations (no git, no network):
//   index.json                 every approved effect, newest first; the editor reads only this and effects/
//   effects/<id>/              effect.vfxpack, preview.webp, entry.json
//   pending/<issue number>/    the same files, waiting for the owner
// Approval moves the files that were checked and looked at, so changing the GitHub issue afterwards changes nothing.
import { existsSync, mkdirSync, readFileSync, readdirSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { readEntry, type CommunityEntry } from '../../src/community/library.ts';
import type { ReadShare } from '../../src/community/share.ts';

const json = (v: unknown) => `${JSON.stringify(v, null, 2)}\n`;
const pendingDir = (dir: string, issue: number) => join(dir, 'pending', String(issue));

const slug = (title: string) => title.normalize('NFKD').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 40).replace(/-+$/, '') || 'effect';

function readEntries(dir: string): CommunityEntry[] {
  const root = join(dir, 'effects');
  if (!existsSync(root)) return [];
  return readdirSync(root).flatMap(id => {
    const file = join(root, id, 'entry.json');
    const entry = existsSync(file) ? readEntry(JSON.parse(readFileSync(file, 'utf8'))) : null;
    return entry ? [entry] : [];
  });
}

function writeIndex(dir: string): void {
  const effects = readEntries(dir).sort((a, b) => b.sharedAt.localeCompare(a.sharedAt) || b.issue - a.issue);
  writeFileSync(join(dir, 'index.json'), json({ effects }));
}

export const isPending = (dir: string, issue: number) => existsSync(join(pendingDir(dir, issue), 'entry.json'));
export const approvedFrom = (dir: string, issue: number) => readEntries(dir).find(e => e.issue === issue);

export function addPending(dir: string, issue: number, share: ReadShare, now: Date): CommunityEntry {
  const entry: CommunityEntry = { id: `${slug(share.info.title)}-${issue}`, ...share.info, issue, sharedAt: now.toISOString(), bytes: share.pack.length, preview: share.grid };
  const to = pendingDir(dir, issue);
  mkdirSync(to, { recursive: true });
  writeFileSync(join(to, 'effect.vfxpack'), share.pack);
  writeFileSync(join(to, 'preview.webp'), share.preview);
  writeFileSync(join(to, 'entry.json'), json({ ...entry, terms: share.terms }));
  return entry;
}

export function approve(dir: string, issue: number): CommunityEntry {
  const from = pendingDir(dir, issue), entry = readEntry(JSON.parse(readFileSync(join(from, 'entry.json'), 'utf8')));
  if (!entry) throw new Error(`pending/${issue}/entry.json is not a valid entry.`);
  const to = join(dir, 'effects', entry.id);
  mkdirSync(join(dir, 'effects'), { recursive: true });
  rmSync(to, { recursive: true, force: true });
  renameSync(from, to);
  writeIndex(dir);
  return entry;
}

/** Drops whatever came from an issue; says whether there was anything. */
export function remove(dir: string, issue: number): 'pending' | 'approved' | null {
  const entry = approvedFrom(dir, issue), waiting = existsSync(pendingDir(dir, issue));
  rmSync(pendingDir(dir, issue), { recursive: true, force: true });
  if (entry) { rmSync(join(dir, 'effects', entry.id), { recursive: true, force: true }); writeIndex(dir); }
  return entry ? 'approved' : waiting ? 'pending' : null;
}
