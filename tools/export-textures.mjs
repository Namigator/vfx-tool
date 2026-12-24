// Writes the textures of an engine export for the command-line exporters. Interface: writeTextures(dir, files, texture)
// with `texture` from src/export/exportFiles.node.ts; prints what is missing.
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

/** `files`: file name -> bytes or undefined; returns those that exist. */
export function presentTextures(names, texture) {
  const found = new Map();
  for (const name of names) { const bytes = texture(name); if (bytes) found.set(name, bytes); else console.warn(`texture ${name} is missing`); }
  return found;
}

export function writeTextures(dir, names, texture) {
  mkdirSync(dir, { recursive: true });
  for (const [name, bytes] of presentTextures(names, texture)) writeFileSync(join(dir, name), bytes);
}
