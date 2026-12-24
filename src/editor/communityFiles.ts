// The editor's side of the shared library: turns the open effect into a share file, and opens a library effect with
// the same checks as a pack from disk.
import { COMMUNITY_BASE, fetchEffect } from '../community/library.ts';
import { buildShareFile, shareFileName, type PreviewGrid, type ShareInfo } from '../community/share.ts';
import type { EffectDocumentV2 } from '../model/types.ts';
import { exportPack, stagePack, storePackFiles, type StagedPack } from './packFiles.ts';

/** `?community=<address>` tries out another library in development; the published site always reads the real one. */
export const libraryBase = import.meta.env.DEV
  ? new URLSearchParams(location.search).get('community') ?? COMMUNITY_BASE
  : COMMUNITY_BASE;

export async function makeShareFile(doc: EffectDocumentV2, info: ShareInfo, preview: { grid: PreviewGrid; webp: Uint8Array }): Promise<{ blob: Blob; fileName: string }> {
  const { blob } = await exportPack({ ...doc, name: info.title }, true);
  const file = buildShareFile(info, new Uint8Array(await blob.arrayBuffer()), preview);
  if (!file.ok) throw new Error(file.message);
  return { blob: new Blob([file.value as Uint8Array<ArrayBuffer>], { type: 'application/zip' }), fileName: shareFileName(info.title) };
}

/** Fetches and checks a library effect without storing anything. It gets an id of its own, so it never replaces another effect. */
export async function stageLibraryEffect(ref: string): Promise<StagedPack> {
  const staged = await stagePack(new File([await fetchEffect(ref, libraryBase) as Uint8Array<ArrayBuffer>], `${ref}.vfxpack`));
  return { ...staged, name: staged.doc.name, doc: { ...staged.doc, id: `effect-${ref.slice(0, 40)}-${Date.now().toString(36)}` } };
}

/** Fetches, checks and stores a library effect; returns it as a new effect's text. */
export async function openLibraryEffect(ref: string): Promise<{ text: string; note: string }> {
  const staged = await stageLibraryEffect(ref);
  const unsaved = await storePackFiles(staged);
  return {
    text: JSON.stringify(staged.doc, null, 2),
    note: unsaved ? ` Its pictures or models could not be stored in this browser (${unsaved}): export a pack to keep them.` : '',
  };
}
