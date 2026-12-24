// The user's own pictures in an engine export. The document names them "asset:<sha256>", which no file system accepts and
// no engine can load: exports write them as Textures/imported-<hash>.<ext> and remember where the bytes come from. A
// picture inside an imported 3D model is "model:<sha256>:<index>:<ext>" and is cut out of that file.
import type { AssetReference } from '../model/types.ts';
import { readGlb } from '../assets/glbGeometry.ts';
import { ASSET_FILE_PREFIX } from '../assets/importTexture.ts';

const MODEL_PREFIX = 'model:';
/** File name in the export -> SHA-256 of the imported file, with "#<index>" for a picture inside a 3D model. */
export type ImportedTextures = { [file: string]: string };

export const modelPictureFile = (sha256: string, index: number, mime: string): string => `${MODEL_PREFIX}${sha256}:${index}:${mime === 'image/jpeg' ? 'jpg' : 'png'}`;

/** Which imported file holds a picture's bytes. */
export const importedSource = (source: string): string => source.split('#')[0];
/** The picture itself, given the bytes of that file. */
export function importedPicture(source: string, bytes: Uint8Array): Uint8Array | undefined {
  const index = source.split('#')[1];
  return index === undefined ? bytes : readGlb(bytes)?.pictures[Number(index)]?.bytes;
}

/** Renames imported pictures in place (`textureFile` of each item) and lists them. */
export function nameImportedTextures(items: readonly { textureFile?: string }[], assets: readonly AssetReference[]): ImportedTextures {
  const out: ImportedTextures = {};
  for (const item of items) {
    if (item.textureFile?.startsWith(MODEL_PREFIX)) {
      const [, sha256, index, ext] = item.textureFile.split(':');
      item.textureFile = `model-${sha256.slice(0, 12)}-${index}.${ext}`;
      out[item.textureFile] = `${sha256}#${index}`;
      continue;
    }
    if (!item.textureFile?.startsWith(ASSET_FILE_PREFIX)) continue;
    const sha256 = item.textureFile.slice(ASSET_FILE_PREFIX.length), mime = assets.find(a => a.sha256 === sha256)?.mime;
    // WebP is written as PNG: neither Unity nor Unreal reads WebP (editor/exportTextures.ts converts it).
    item.textureFile = `imported-${sha256.slice(0, 12)}.${mime === 'image/jpeg' ? 'jpg' : 'png'}`;
    out[item.textureFile] = sha256;
  }
  return out;
}
