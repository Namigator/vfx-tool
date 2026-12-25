import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createRegistry } from '../src/graph/registry.ts';
import { compileParticlePreview } from '../src/graph/toParticles.ts';
import { compilePathPreview } from '../src/graph/toPaths.ts';
import { validateDocument } from '../src/model/document.ts';

test('the effect a new visitor sees compiles, and its knobs are there to turn', () => {
  const doc = validateDocument(JSON.parse(readFileSync('src/intro/first-effect.vfx.json', 'utf8')), { registry: createRegistry() });
  assert.ok(doc.ok, JSON.stringify(doc));
  const particles = compileParticlePreview(doc.value, { ribbonsHandled: true, audioHandled: true });
  assert.ok(particles.ok, JSON.stringify(particles));
  assert.ok(compilePathPreview(doc.value, 150).ok);
  assert.deepEqual(doc.value.controls.map(c => c.label), ['Magic colour', 'Pages per second', 'Page size', 'Paper bend', 'Spiral width', 'Gusts']);
});
