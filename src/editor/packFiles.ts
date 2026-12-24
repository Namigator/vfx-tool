// Portable .vfxpack files: writing one from a document, and opening one in two steps (check and show, then import).
import type { EffectDocumentV2 } from '../model/types.ts';
import { validateDocument } from '../model/document.ts';
import { createRegistry } from '../graph/registry.ts';
import { getAssetBytes, putAssetBytes } from '../model/assetStore.ts';
import { buildPack, readPack, type PackAsset } from '../model/vfxpack.ts';
import { describePack, pinBuiltins, referencedBuiltinSprites, type EmbeddedBuiltin, type PinnedBuiltin } from '../model/packBuiltins.ts';
import { documentFileName } from '../model/persistence.ts';
import { registerAssetUrl } from '../assets/assetUrls.ts';
import { BUILTIN_SPRITES } from '../assets/builtinSprites.generated.ts';
import { sha256Hex } from '../assets/importTexture.ts';
import { spriteUrl } from '../assets/spriteUrl.ts';
import type { SpriteSheet } from '../assets/spriteLibrary.ts';
import { compileAudio, soundsUsed } from '../graph/toAudio.ts';
import { loadSounds } from '../audio/sampleLoader.ts';
import { encodeWavPcm16Stereo } from '../audio/wav.ts';
import { hasRootAudio } from '../render/previewMode.ts';

/**
 * The effect plus every imported asset's bytes; missing bytes make a labelled draft. Throws with the reason.
 * `forSharing` refuses a draft and leaves out the rendered sound, which is large and which the editor makes again.
 */
export async function exportPack(d: EffectDocumentV2, forSharing = false): Promise<{ blob: Blob; fileName: string; summary: string }> {
  const bytes = new Map<string, PackAsset>();
  for (const a of d.assets) {
    const rec = a.source.kind === 'bundle' ? await getAssetBytes(a.sha256) : undefined;
    if (rec) bytes.set(a.sha256, { sha256: a.sha256, mime: rec.mime, bytes: new Uint8Array(await rec.blob.arrayBuffer()) });
  }
  // Included-library sprites and the rendered sound mix travel inside the pack (13-PERSISTENCE).
  const builtins: EmbeddedBuiltin[] = [];
  for (const id of referencedBuiltinSprites(d)) {
    const sheet = BUILTIN_SPRITES.find(x => x.id === id);
    const res = sheet ? await fetch(spriteUrl(sheet.file)).catch(() => null) : null;
    if (sheet && res?.ok) builtins.push({ id, sheet: structuredClone(sheet) as SpriteSheet, bytes: new Uint8Array(await res.arrayBuffer()) });
  }
  const audio = !forSharing && hasRootAudio(d) ? compileAudio(d, { samples: await loadSounds(soundsUsed(d)) }) : undefined;
  const mixWav = audio?.ok ? encodeWavPcm16Stereo(audio.value.mix.left, audio.value.mix.right, audio.value.mix.sampleRate) : undefined;
  const extras = { builtins, ...(mixWav ? { mixWav } : {}) };
  let r = await buildPack(d, bytes, extras);
  let note = '';
  if (!r.ok && !forSharing && /Missing asset bytes/.test(r.message)) { note = ` Exported as a DRAFT: ${r.message}`; r = await buildPack(d, bytes, { ...extras, draft: true }); }
  if (!r.ok) throw new Error(r.message);
  return { blob: new Blob([r.value as Uint8Array<ArrayBuffer>], { type: 'application/zip' }), fileName: documentFileName(d).replace(/\.vfx\.json$/, '.vfxpack'), summary: `Pack exported (${(r.value.length / 1024).toFixed(0)} KiB).${note}` };
}

export type StagedPack = { name: string; doc: EffectDocumentV2; assets: PackAsset[]; pinned: PinnedBuiltin[]; summary: string[] };

/** Checks a pack (checksums, paths, document) and describes it; stores nothing. Changed included sprites are pinned. Throws with the reason. */
export async function stagePack(f: File): Promise<StagedPack> {
  const r = await readPack(new Uint8Array(await f.arrayBuffer()));
  if (!r.ok) throw new Error(`Pack rejected: ${r.message}`);
  const v = validateDocument(r.value.document, { registry: createRegistry() });
  if (!v.ok) throw new Error(`Pack rejected: its effect is invalid (${v.errors[0]?.message ?? 'unknown error'}).`);
  const current = new Map<string, string>();
  for (const b of r.value.builtins) {
    const sheet = BUILTIN_SPRITES.find(x => x.id === b.id), res = sheet ? await fetch(spriteUrl(sheet.file)).catch(() => null) : null;
    if (res?.ok) current.set(b.id, await sha256Hex(new Uint8Array(await res.arrayBuffer())));
  }
  const pinned = await pinBuiltins(v.value, r.value.builtins, id => current.get(id));
  if (!pinned.ok) throw new Error(`Pack rejected: ${pinned.message}`);
  const summary = describePack(pinned.doc, r.value.manifest, { importedFiles: r.value.assets.length, builtins: r.value.builtins.length, pinned: pinned.pinned.map(p => p.id), mixWav: !!r.value.mixWav, notices: r.value.notices, warnings: v.warnings.map(w => w.message) });
  return { name: f.name, doc: pinned.doc, assets: r.value.assets, pinned: pinned.pinned, summary };
}

/** Stores a staged pack's files. Returns why they could not be kept in this browser ('' = kept). */
export async function storePackFiles(st: StagedPack): Promise<string> {
  let unsaved = '';
  for (const a of [...st.assets, ...st.pinned]) {
    const blob = new Blob([a.bytes as Uint8Array<ArrayBuffer>], { type: a.mime });
    const stored = await putAssetBytes(a.sha256, a.mime, blob);
    if (!stored.ok) unsaved = stored.message;
    registerAssetUrl(a.sha256, URL.createObjectURL(blob));
  }
  return unsaved;
}
