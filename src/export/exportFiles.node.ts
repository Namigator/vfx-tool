// The files an engine export needs from disk: included sprites, and what the user imported (kept next to the document, in
// the folders its assets name). For the MCP server and the command-line exporters; the editor has editor/exportTextures.ts.
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import type { EffectDocumentV2 } from '../model/types.ts';
import type { ImportedFile } from './bodies.ts';
import { importedPicture, importedSource, type ImportedTextures } from './importedTextures.ts';

const read = (path: string): Uint8Array | undefined => (existsSync(path) ? new Uint8Array(readFileSync(path)) : undefined);

export type ExportFiles = {
  /** An imported file by its SHA-256. */
  imported: ImportedFile;
  /** A texture of an export (`textures` / `importedTextures` of its result). undefined = missing, or WebP, which nothing here converts. */
  texture: (file: string, names?: ImportedTextures) => Uint8Array | undefined;
};

/** `root`: the project folder; `bundleDir`: the folder of the document. */
export function exportFiles(doc: EffectDocumentV2, root: string, bundleDir: string): ExportFiles {
  const assetOf = (sha256: string) => doc.assets?.find(a => a.sha256 === sha256);
  const imported: ImportedFile = sha256 => { const a = assetOf(sha256); return a?.source.kind === 'bundle' ? read(join(bundleDir, a.source.path)) : undefined; };
  return {
    imported,
    texture: (file, names = {}) => {
      if (!names[file]) return read(join(root, 'assets', 'sprites', file));
      const sha256 = importedSource(names[file]), bytes = assetOf(sha256)?.mime === 'image/webp' ? undefined : imported(sha256);
      return bytes && importedPicture(names[file], bytes);
    },
  };
}
