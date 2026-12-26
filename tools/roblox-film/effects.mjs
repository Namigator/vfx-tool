// The effects a hunt covers: effectsOf(root, 'library' | folder, folder for the library's documents, 'name,name' | '')
//   -> [{ name, doc (path from root), duration (ticks) }]
import { mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { basename, join, relative, resolve } from 'node:path';
import { COMPONENT_TEMPLATES } from '../../src/graph/components.ts';
import { presetDocument } from '../../src/graph/presetDocument.ts';

export function effectsOf(root, set, docsDir, only) {
  const names = only.split(',').filter(Boolean);
  let files;
  if (set === 'library') {
    mkdirSync(docsDir, { recursive: true });
    files = COMPONENT_TEMPLATES.map(t => { const file = join(docsDir, `${t.id}.json`); writeFileSync(file, JSON.stringify(presetDocument(t, `hunt-${t.id}`))); return file; });
  } else files = readdirSync(resolve(root, set)).filter(f => f.endsWith('.json')).map(f => join(resolve(root, set), f));
  return files.map(file => ({ name: basename(file).replace(/(\.vfx)?\.json$/, ''), doc: relative(root, file).replaceAll('\\', '/'), duration: JSON.parse(readFileSync(file, 'utf8')).durationTicks }))
    .filter(e => e.duration && (!names.length || names.includes(e.name)));
}
