import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { checkPreviewGrid, webpSize } from '../src/community/share.ts';
import { COMPONENT_TEMPLATES } from '../src/graph/components.ts';
import { previewSource, type LibraryPreviews } from '../tools/library/previewSource.ts';

const previews = JSON.parse(readFileSync('src/editor/libraryPreviews.json', 'utf8')) as LibraryPreviews;

test('every Library effect has a moving picture of what it looks like now (npm run previews)', () => {
  for (const t of COMPONENT_TEMPLATES) {
    assert.ok(previews[t.id], `${t.id} has no picture`);
    assert.equal(previews[t.id].source, previewSource(t), `${t.id} changed after its picture was made`);
  }
});

test('the picture files match the list', () => {
  assert.deepEqual(readdirSync('public/library').sort(), Object.keys(previews).map(id => `${id}.webp`).sort());
  for (const [id, { grid }] of Object.entries(previews)) {
    const checked = checkPreviewGrid(grid);
    assert.ok(checked.ok, id);
    assert.deepEqual(webpSize(readFileSync(`public/library/${id}.webp`)), { width: grid.columns * grid.frameWidth, height: grid.rows * grid.frameHeight }, id);
  }
});
