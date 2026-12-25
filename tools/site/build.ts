// Adds the website's pages and sitemap to a finished build. Part of `npm run build`; reads the Library's own effect
// list and moving pictures, so the pages never fall behind the editor.
// Usage: node --experimental-strip-types tools/site/build.ts [folder = dist]
import { cpSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { COMPONENT_TEMPLATES } from '../../src/graph/components.ts';
import type { LibraryPreviews } from '../library/previewSource.ts';
import { PAGES } from './pages.ts';
import { plainDescription, renderPage, renderSitemap, type EffectCard } from './render.ts';

const out = process.argv[2] ?? 'dist';
const previews = JSON.parse(readFileSync('src/editor/libraryPreviews.json', 'utf8')) as LibraryPreviews;
const cards = new Map<string, EffectCard>(COMPONENT_TEMPLATES.filter(t => previews[t.id]).map(t =>
  [t.id, { id: t.id, label: t.label, description: plainDescription(t.description), picture: `library/${t.id}.webp?${previews[t.id].source}`, grid: previews[t.id].grid }]));

for (const page of PAGES) {
  const effects = page.effects === 'all' ? [...cards.values()] : page.effects.map(id => {
    const card = cards.get(id);
    if (!card) throw new Error(`${page.slug}: there is no Library effect "${id}".`);
    return card;
  });
  writeFileSync(join(out, `${page.slug}.html`), renderPage(page, PAGES, effects));
}
writeFileSync(join(out, 'sitemap.xml'), renderSitemap(PAGES, new Date().toISOString().slice(0, 10)));
cpSync('docs/pictures', join(out, 'pictures'), { recursive: true });
console.log(`${PAGES.length} pages, ${cards.size} effects -> ${out}`);
