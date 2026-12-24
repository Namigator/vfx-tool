// A shared effect as one file: a ZIP with share.json (name, maker, terms), effect.vfxpack and preview.webp (a sheet of
// frames). Written by the editor and the MCP server, read by the GitHub job that checks submissions
// (tools/community). Pure: bytes in, bytes out. Everything read here was made by a stranger, so it is checked in full.
import { createRegistry } from '../graph/registry.ts';
import { validateDocument } from '../model/document.ts';
import type { EffectDocumentV2 } from '../model/types.ts';
import { readPack, readZip, writeZip } from '../model/vfxpack.ts';

export const SHARE_KINDS = ['Fire', 'Lightning', 'Water', 'Ice', 'Earth', 'Wind', 'Poison', 'Shadow', 'Light', 'Energy', 'Other'] as const;
export type ShareKind = (typeof SHARE_KINDS)[number];

/** Raise when SHARE_TERMS changes: each shared file records which version its maker agreed to. */
export const SHARE_TERMS_VERSION = 1;
export const SHARE_TERMS = [
  'Anyone may use, change and ship this effect in their own projects, free or paid (CC0).',
  'My name is shown with it in the library, but nobody has to credit me.',
  'I made everything in it, or its licence lets me share it this way.',
  'I can ask for it to be removed from the library, but people who already have it may keep using it.',
] as const;

export const SHARE_LIMITS = { file: 10 * 1048576, preview: 2 * 1048576, title: 60, author: 40, description: 300, frameSide: 320, framesPerSide: 12 };

export type ShareInfo = { title: string; author: string; description: string; kind: ShareKind };
/** The preview sheet's grid; every cell is a frame, played in reading order over the effect's own length. */
export type PreviewGrid = { columns: number; rows: number; frameWidth: number; frameHeight: number; durationTicks: number };
export type ShareManifest = ShareInfo & { format: 'vfx-studio-share'; version: 1; terms: number; preview: PreviewGrid };
type Checked<T> = { ok: true; value: T } | { ok: false; message: string };

const bad = (message: string) => ({ ok: false as const, message });
// \p{C} covers control and direction-changing characters, which could make a name display as something else.
const cleanText = (v: unknown) => (typeof v === 'string' ? v.normalize('NFC').replace(/\s+/g, ' ').replace(/\p{C}/gu, '').trim() : '');

export function checkShareInfo(raw: unknown): Checked<ShareInfo> {
  const r = (raw ?? {}) as Record<string, unknown>;
  const title = cleanText(r.title), author = cleanText(r.author), description = cleanText(r.description);
  if (title.length < 2 || title.length > SHARE_LIMITS.title) return bad(`Give it a name of 2 to ${SHARE_LIMITS.title} characters.`);
  if (author.length < 1 || author.length > SHARE_LIMITS.author) return bad(`Add the name to show as its maker (up to ${SHARE_LIMITS.author} characters).`);
  if (description.length > SHARE_LIMITS.description) return bad(`The description can have up to ${SHARE_LIMITS.description} characters.`);
  if (!(SHARE_KINDS as readonly unknown[]).includes(r.kind)) return bad('Choose what type of effect it is.');
  return { ok: true, value: { title, author, description, kind: r.kind as ShareKind } };
}

export function checkPreviewGrid(raw: unknown): Checked<PreviewGrid> {
  const g = (raw ?? {}) as PreviewGrid;
  const whole = (v: unknown, max: number) => Number.isInteger(v) && (v as number) >= 1 && (v as number) <= max;
  const fits = whole(g.columns, SHARE_LIMITS.framesPerSide) && whole(g.rows, SHARE_LIMITS.framesPerSide)
    && whole(g.frameWidth, SHARE_LIMITS.frameSide) && whole(g.frameHeight, SHARE_LIMITS.frameSide) && whole(g.durationTicks, 3600);
  if (!fits) return bad('The preview has an invalid layout.');
  return { ok: true, value: { columns: g.columns, rows: g.rows, frameWidth: g.frameWidth, frameHeight: g.frameHeight, durationTicks: g.durationTicks } };
}

/** Width and height from a WebP header (lossy, lossless or extended), or null when the bytes are not a WebP. */
export function webpSize(b: Uint8Array): { width: number; height: number } | null {
  const text = (o: number) => String.fromCharCode(...b.subarray(o, o + 4));
  if (b.length < 30 || text(0) !== 'RIFF' || text(8) !== 'WEBP') return null;
  const v = new DataView(b.buffer, b.byteOffset, b.byteLength), kind = text(12);
  if (kind === 'VP8X') return { width: 1 + (v.getUint32(24, true) & 0xffffff), height: 1 + ((v.getUint32(26, true) >>> 8) & 0xffffff) };
  if (kind === 'VP8 ') return { width: v.getUint16(26, true) & 0x3fff, height: v.getUint16(28, true) & 0x3fff };
  if (kind === 'VP8L') { const n = v.getUint32(21, true); return { width: 1 + (n & 0x3fff), height: 1 + ((n >>> 14) & 0x3fff) }; }
  return null;
}

function checkPreview(grid: PreviewGrid, image: Uint8Array): string {
  if (image.length > SHARE_LIMITS.preview) return 'The preview picture is larger than 2 MB.';
  const size = webpSize(image);
  if (!size) return 'The preview picture is not a WebP image.';
  return size.width === grid.columns * grid.frameWidth && size.height === grid.rows * grid.frameHeight ? '' : 'The preview picture does not match its layout.';
}

export function buildShareFile(info: ShareInfo, pack: Uint8Array, preview: { grid: PreviewGrid; webp: Uint8Array }): Checked<Uint8Array> {
  const checked = checkShareInfo(info);
  if (!checked.ok) return checked;
  const grid = checkPreviewGrid(preview.grid);
  if (!grid.ok) return grid;
  const problem = checkPreview(grid.value, preview.webp);
  if (problem) return bad(problem);
  const manifest: ShareManifest = { format: 'vfx-studio-share', version: 1, ...checked.value, terms: SHARE_TERMS_VERSION, preview: grid.value };
  const bytes = writeZip([
    { path: 'share.json', bytes: new TextEncoder().encode(JSON.stringify(manifest, null, 2)) },
    { path: 'effect.vfxpack', bytes: pack },
    { path: 'preview.webp', bytes: preview.webp },
  ]);
  return bytes.length > SHARE_LIMITS.file ? bad(`The effect is ${(bytes.length / 1048576).toFixed(1)} MB; the limit for sharing is 10 MB. Smaller imported pictures or models would help.`) : { ok: true, value: bytes };
}

/** A new effect already holds its Source, Target and Output nodes; nothing is drawn until something is connected. */
export const isBlank = (d: EffectDocumentV2) => !d.graphs.some(g => g.edges.length > 0);

export type ReadShare = { info: ShareInfo; terms: number; grid: PreviewGrid; pack: Uint8Array; preview: Uint8Array; document: EffectDocumentV2; importedFiles: string[] };

const PICTURE_OR_MODEL = ['image/png', 'image/jpeg', 'image/webp', 'model/gltf-binary'];

/** Opens a shared file and checks all of it: its own fields, the preview, and that the editor accepts the effect. */
export async function readShareFile(b: Uint8Array): Promise<Checked<ReadShare>> {
  if (b.length > SHARE_LIMITS.file) return bad('The file is larger than 10 MB.');
  const zip = readZip(b);
  if (!zip.ok) return bad(zip.message);
  const files = new Map(zip.entries.map(e => [e.path, e.bytes]));
  const json = files.get('share.json'), pack = files.get('effect.vfxpack'), preview = files.get('preview.webp');
  if (!json || !pack || !preview || files.size !== 3) return bad('This is not a file made by the Share button.');
  let m: ShareManifest;
  try { m = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(json)); } catch { return bad('share.json is not valid JSON.'); }
  if (m?.format !== 'vfx-studio-share' || m.version !== 1) return bad('This file was made by a version of the tool that is not supported here.');
  if (m.terms !== SHARE_TERMS_VERSION) return bad('It was shared under different terms; share it again from the editor.');
  const info = checkShareInfo(m);
  if (!info.ok) return info;
  const grid = checkPreviewGrid(m.preview);
  if (!grid.ok) return grid;
  const problem = checkPreview(grid.value, preview);
  if (problem) return bad(problem);
  const read = await readPack(pack);
  if (!read.ok) return bad(read.message);
  if (read.value.manifest.state !== 'validated') return bad('Some imported files are missing from it.');
  const odd = read.value.assets.find(a => !PICTURE_OR_MODEL.includes(a.mime));
  if (odd) return bad(`It contains a file type that cannot be shared (${cleanText(odd.mime).slice(0, 40)}).`);
  const doc = validateDocument(read.value.document, { registry: createRegistry() });
  if (!doc.ok) return bad(`The effect is not valid: ${doc.errors[0]?.message ?? 'unknown problem'}`);
  if (isBlank(doc.value)) return bad('The effect is empty.');
  return { ok: true, value: { info: info.value, terms: m.terms, grid: grid.value, pack, preview, document: doc.value, importedFiles: doc.value.assets.map(a => cleanText(a.provenance.originalFilename)) } };
}

export const shareFileName = (title: string) => `${title.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 40) || 'effect'}-share.zip`;
