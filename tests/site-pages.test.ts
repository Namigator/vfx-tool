import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { COMPONENT_TEMPLATES } from '../src/graph/components.ts';
import { SUPPORT_URL } from '../src/support.ts';
import { PAGES } from '../tools/site/pages.ts';
import { pageUrl, plainDescription, renderPage, renderSitemap, type EffectCard } from '../tools/site/render.ts';

const card = (id: string): EffectCard => ({ id, label: `<${id}>`, description: 'a & b', picture: `library/${id}.webp`, grid: { columns: 6, rows: 4, frameWidth: 240, frameHeight: 180, durationTicks: 60 } });

test('site pages: search engines show the whole title and description, and no two pages share one', () => {
  for (const p of PAGES) {
    assert.ok(p.title.length <= 70, `${p.slug}: title is ${p.title.length} long`);
    assert.ok(p.description.length >= 110 && p.description.length <= 190, `${p.slug}: description is ${p.description.length} long`);
    assert.match(p.slug, /^[a-z0-9-]+$/);
  }
  for (const key of ['slug', 'title', 'description', 'heading'] as const) assert.equal(new Set(PAGES.map(p => p[key])).size, PAGES.length, key);
});

test('site pages: every effect and picture they name exists', () => {
  const ids = new Set(COMPONENT_TEMPLATES.map(t => t.id));
  for (const p of PAGES) {
    if (p.effects !== 'all') for (const id of p.effects) assert.ok(ids.has(id), `${p.slug}: ${id}`);
    if (p.picture) assert.ok(existsSync(`docs/pictures/${p.picture.file}`), p.picture.file);
  }
});

test('site pages: effect descriptions carry no node names or internal reference numbers', () => {
  for (const t of COMPONENT_TEMPLATES) assert.doesNotMatch(plainDescription(t.description), /Source|Target|→|\d\d-[A-Z]|[a-z]Path\b|EventDelay|No-sprite/, t.id);
});

test('site pages: every row of a table has a cell for every column', () => {
  for (const p of PAGES) for (const r of p.table?.rows ?? []) assert.equal(r.length, p.table!.columns.length, `${p.slug}: ${r[0]}`);
});

test('site pages: only the page with all effects has a search box', () => {
  for (const p of PAGES) assert.equal(renderPage(p, PAGES, [card('fire-jet')]).includes('type="search"'), p.effects === 'all', p.slug);
});

test('every place that asks for support links to the same Ko-fi page', () => {
  for (const p of PAGES) assert.ok(renderPage(p, PAGES, []).includes(`href="${SUPPORT_URL}"`), p.slug);
  assert.ok(readFileSync('README.md', 'utf8').includes(`(${SUPPORT_URL})`));
  assert.equal(`https://ko-fi.com/${/^ko_fi: (\S+)/m.exec(readFileSync('.github/FUNDING.yml', 'utf8'))?.[1]}`, SUPPORT_URL);
});

test('site pages: text is escaped, effects open in the editor, and the sitemap lists every page', () => {
  const html = renderPage(PAGES[1], PAGES, [card('fire-jet')]);
  assert.ok(html.includes('&lt;fire-jet&gt;') && html.includes('a &amp; b') && !html.includes('<fire-jet>'));
  assert.ok(html.includes('href="index.html?preset=fire-jet"'));
  assert.ok(html.includes(`<link rel="canonical" href="${pageUrl(PAGES[1].slug)}">`));
  const map = renderSitemap(PAGES, '2026-01-02');
  for (const p of PAGES) assert.ok(map.includes(`<loc>${pageUrl(p.slug)}</loc>`), p.slug);
});

test('the front page and the AI summary link to every page', () => {
  const index = readFileSync('index.html', 'utf8'), llms = readFileSync('public/llms.txt', 'utf8');
  for (const p of PAGES) {
    assert.ok(index.includes(`href="${p.slug}.html"`), `index.html: ${p.slug}`);
    assert.ok(llms.includes(pageUrl(p.slug)), `llms.txt: ${p.slug}`);
  }
});
