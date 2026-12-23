// The user's own textures in an engine export. The document names them "asset:<sha256>", which no file system accepts and
// no engine can load: exports write them as Textures/imported-<hash>.<ext> and remember where the bytes come from.
import type { AssetReference } from '../model/types.ts';
import { ASSET_FILE_PREFIX } from '../assets/importTexture.ts';

/** File name in the export -> sha256 of the imported bytes. */
export type ImportedTextures = { [file: string]: string };

/** Renames imported textures in place (`textureFile` of each item) and lists them. */
export function nameImportedTextures(items: readonly { textureFile?: string }[], assets: readonly AssetReference[]): ImportedTextures {
  const out: ImportedTextures = {};
  for (const item of items) {
    if (!item.textureFile?.startsWith(ASSET_FILE_PREFIX)) continue;
    const sha256 = item.textureFile.slice(ASSET_FILE_PREFIX.length), mime = assets.find(a => a.sha256 === sha256)?.mime;
    // WebP is written as PNG: neither Unity nor Unreal reads WebP (editor/exportTextures.ts converts it).
    item.textureFile = `imported-${sha256.slice(0, 12)}.${mime === 'image/jpeg' ? 'jpg' : 'png'}`;
    out[item.textureFile] = sha256;
  }
  return out;
}
