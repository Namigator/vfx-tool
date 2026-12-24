// The shared library as the editor and the MCP server see it: read-only files on the `community` branch of the GitHub
// repository (index.json, effects/<id>/, pending/<issue>/), and the GitHub page where a new effect is handed in.
// The branch itself is written only by tools/community, after the owner approves.
import { SITE_URL } from '../feedback.ts';
import { checkPreviewGrid, checkShareInfo, SHARE_LIMITS, type PreviewGrid, type ShareInfo } from './share.ts';

export const COMMUNITY_REPO = 'Namigator/vfx-tool';
export const COMMUNITY_BRANCH = 'community';
export const COMMUNITY_BASE = `https://raw.githubusercontent.com/${COMMUNITY_REPO}/${COMMUNITY_BRANCH}/`;
/** Marks a GitHub issue as a shared effect; the GitHub job ignores every other issue. */
export const SHARE_ISSUE_PREFIX = 'Share: ';

export type CommunityEntry = ShareInfo & { id: string; issue: number; sharedAt: string; bytes: number; preview: PreviewGrid };

const ENTRY_ID = /^[a-z0-9][a-z0-9-]{0,63}$/;

export function readEntry(raw: unknown): CommunityEntry | null {
  const r = (raw ?? {}) as Record<string, unknown>;
  const info = checkShareInfo(r), grid = checkPreviewGrid(r.preview);
  if (!info.ok || !grid.ok || typeof r.id !== 'string' || !ENTRY_ID.test(r.id)) return null;
  return {
    id: r.id, ...info.value, preview: grid.value, issue: Number.isInteger(r.issue) ? r.issue as number : 0,
    sharedAt: typeof r.sharedAt === 'string' ? r.sharedAt : '', bytes: Number.isInteger(r.bytes) ? r.bytes as number : 0,
  };
}

/** Folder of an effect: an approved one by id, or `pending-<issue>` for one still waiting (the owner's review link). */
export function effectFolder(ref: string): string | null {
  const pending = /^pending-(\d{1,9})$/.exec(ref);
  if (pending) return `pending/${pending[1]}`;
  return ENTRY_ID.test(ref) ? `effects/${ref}` : null;
}

export const previewUrl = (id: string, base = COMMUNITY_BASE) => `${base}${effectFolder(id)}/preview.webp`;

/** Every approved effect, newest first. A library that does not exist yet reads as empty. */
export async function fetchLibrary(base = COMMUNITY_BASE, get: typeof fetch = fetch): Promise<CommunityEntry[]> {
  const res = await get(`${base}index.json`);
  if (res.status === 404) return [];
  if (!res.ok) throw new Error(`The library answered ${res.status}.`);
  const list = (await res.json() as { effects?: unknown }).effects;
  return Array.isArray(list) ? list.map(readEntry).filter(e => e !== null) : [];
}

export async function fetchEffect(ref: string, base = COMMUNITY_BASE, get: typeof fetch = fetch): Promise<Uint8Array> {
  const folder = effectFolder(ref);
  if (!folder) throw new Error('That is not a library effect.');
  const res = await get(`${base}${folder}/effect.vfxpack`);
  if (!res.ok) throw new Error(res.status === 404 ? 'That effect is not in the library (any more).' : `The library answered ${res.status}.`);
  const bytes = new Uint8Array(await res.arrayBuffer());
  if (bytes.length > SHARE_LIMITS.file) throw new Error('That effect is too large to open.');
  return bytes;
}

export function searchLibrary(all: readonly CommunityEntry[], query: string): CommunityEntry[] {
  const words = query.toLowerCase().split(/\s+/).filter(Boolean);
  return all.filter(e => { const text = `${e.title} ${e.author} ${e.kind} ${e.description}`.toLowerCase(); return words.every(w => text.includes(w)); });
}

/** Link that opens a library effect in the editor. */
export const effectLink = (ref: string, site = SITE_URL) => `${site}#community=${encodeURIComponent(ref)}`;

export function parseEffectHash(hash: string): string | null {
  const ref = new URLSearchParams(hash.replace(/^#/, '')).get('community');
  return ref !== null && effectFolder(ref) ? ref : null;
}

/** GitHub's "new issue" page, filled in; the person drops the share file into it. */
export function shareIssueLink(info: ShareInfo, fileName: string, repo = COMMUNITY_REPO): string {
  const body = `Drop the file \`${fileName}\` below this line, wait until its link appears, then press **Create**.\n\n`;
  return `https://github.com/${repo}/issues/new?title=${encodeURIComponent(SHARE_ISSUE_PREFIX + info.title)}&body=${encodeURIComponent(body)}`;
}
