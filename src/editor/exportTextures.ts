// Bytes of the textures an engine export needs: the included library from the site, the user's own from browser storage.
import { spriteUrl } from '../assets/spriteUrl.ts';
import { getAssetBytes } from '../model/assetStore.ts';
import type { ImportedTextures } from '../export/importedTextures.ts';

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
      const stored = await getAssetBytes(imported[file]);
      blob = stored && (stored.mime === 'image/webp' ? await toPng(stored.blob).catch(() => undefined) : stored.blob);
    } else {
      const res = await fetch(spriteUrl(file)).catch(() => null);
      if (res?.ok) blob = await res.blob();
    }
    if (blob) out.set(file, new Uint8Array(await blob.arrayBuffer()));
  }
  return out;
}
