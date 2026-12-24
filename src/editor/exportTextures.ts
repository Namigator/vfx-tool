// Bytes an engine export needs: included pictures from the site, the user's own pictures and 3D models from browser storage.
import { spriteUrl } from '../assets/spriteUrl.ts';
import { getAssetBytes } from '../model/assetStore.ts';
import type { EffectDocumentV2 } from '../model/types.ts';
import type { ImportedFile } from '../export/bodies.ts';
import { importedPicture, importedSource, type ImportedTextures } from '../export/importedTextures.ts';

/** The user's 3D models of a document, loaded so the exporters can read them. */
export async function importedModels(doc: EffectDocumentV2): Promise<ImportedFile> {
  const bytes = new Map<string, Uint8Array>();
  for (const a of doc.assets) if (a.kind === 'mesh') { const stored = await getAssetBytes(a.sha256); if (stored) bytes.set(a.sha256, new Uint8Array(await stored.blob.arrayBuffer())); }
  return sha256 => bytes.get(sha256);
}

async function toPng(image: Blob): Promise<Blob> {
  const bitmap = await createImageBitmap(image, { premultiplyAlpha: 'none', colorSpaceConversion: 'none' });
  const canvas = document.createElement('canvas');
  canvas.width = bitmap.width; canvas.height = bitmap.height;
  canvas.getContext('2d')!.drawImage(bitmap, 0, 0);
  bitmap.close();
  return new Promise((resolve, reject) => canvas.toBlob(b => (b ? resolve(b) : reject(new Error('PNG conversion failed'))), 'image/png'));
}

/** File name -> bytes; a texture whose bytes cannot be found is left out. */
export async function exportTextures(files: readonly string[], imported: ImportedTextures = {}): Promise<Map<string, Uint8Array>> {
  const out = new Map<string, Uint8Array>();
  for (const file of files) {
    let blob: Blob | undefined;
    if (imported[file]) {
      const stored = await getAssetBytes(importedSource(imported[file])), picture = stored && importedPicture(imported[file], new Uint8Array(await stored.blob.arrayBuffer()));
      if (picture) blob = stored.mime === 'image/webp' ? await toPng(stored.blob).catch(() => undefined) : new Blob([picture as Uint8Array<ArrayBuffer>]);
    } else {
      const res = await fetch(spriteUrl(file)).catch(() => null);
      if (res?.ok) blob = await res.blob();
    }
    if (blob) out.set(file, new Uint8Array(await blob.arrayBuffer()));
  }
  return out;
}
