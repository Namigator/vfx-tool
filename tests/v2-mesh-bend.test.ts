// Bending paper and cloth (src/render/meshBend.ts): the sheet keeps its length, a held edge stays still, normals fit the
// surface, and Unity's copy of the formula (VfxBend.cs) holds the same constants.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import type { Vec3 } from '../src/model/types.ts';
import { BEND_GLSL, bendPoint, isBent, type MeshBend } from '../src/render/meshBend.ts';

const PAPER: MeshBend = { flutter: 0.9, speed: 1.5, waves: 1.2, curl: 0.6, angle: 0, softness: 0, hold: 'none' };
const up: Vec3 = [0, 0, 1];
const at = (b: MeshBend, aspect: number, x: number, y: number, seconds = 0.4): Vec3 => bendPoint(b, aspect, 0.3, seconds, [x, y, 0], up).p;
const dist = (a: Vec3, b: Vec3) => Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]);

test('a bent sheet keeps its length along the roll, whatever its proportions', () => {
  for (const aspect of [0.5, 1, 3]) for (const angle of [0, Math.PI / 2, 0.7]) {
    const b = { ...PAPER, angle }, dx = Math.sin(angle), dy = Math.cos(angle), half = 0.5 * (dx + dy * aspect), n = 200;
    let length = 0;
    for (let i = 0; i < n; i++) { const p = (k: number) => ((k / n) * 2 - 1) * half; length += dist(at(b, aspect, p(i) * dx, p(i) * dy), at(b, aspect, p(i + 1) * dx, p(i + 1) * dy)); }
    assert.ok(Math.abs(length - 2 * half) < 0.02 * half, `aspect ${aspect}, angle ${angle}: ${length} instead of ${2 * half}`);
  }
});

test('no bend leaves a point where it is', () => {
  const flat = { ...PAPER, flutter: 0, curl: 0 };
  assert.equal(isBent(flat), false);
  const { p, n } = bendPoint(flat, 1.5, 0.7, 2, [0.3, -0.6, 0.1], up);
  assert.ok(dist(p, [0.3, -0.6, 0.1]) < 1e-9 && dist(n, up) < 1e-9);
});

test('no share of the bend is the flat sheet; half of it lies between', () => {
  const soft = { ...PAPER, softness: 1 }, lift = (amount: number) => Math.abs(bendPoint(soft, 1.5, 0.3, 0.4, [0.2, 0.7, 0], up, amount).p[2]);
  assert.ok(dist(bendPoint(soft, 1.5, 0.3, 0.4, [0.2, 0.7, 0], up, 0).p, [0.2, 0.7, 0]) < 1e-9);
  assert.ok(lift(0.5) > 0.02 && lift(0.5) < lift(1), `${lift(0.5)} and ${lift(1)}`);
});

test('the held front edge does not move while the other end waves', () => {
  const b: MeshBend = { ...PAPER, curl: 0, softness: 1, hold: 'front' }, times = [0, 0.13, 0.4, 0.77, 1.9];
  for (const x of [-0.5, 0, 0.5]) for (const t of times) assert.ok(dist(at(b, 2, x, 1, t), [x, 1, 0]) < 1e-9, `x ${x}, ${t} s`);
  assert.ok(Math.max(...times.map(t => dist(at(b, 2, 0, -1, t), at(b, 2, 0, -1, 0)))) > 0.05);
});

test('normals stand on the bent surface', () => {
  const b: MeshBend = { ...PAPER, softness: 0 }, e = 1e-3;
  for (const y of [-0.8, -0.2, 0.35, 0.9]) {
    const { n } = bendPoint(b, 2, 0.3, 0.4, [0.1, y, 0], up), a = at(b, 2, 0.1, y - e), c = at(b, 2, 0.1, y + e), t = c.map((v, i) => (v - a[i]) / (2 * e));
    assert.ok(Math.abs(t[0] * n[0] + t[1] * n[1] + t[2] * n[2]) < 0.02, `y ${y}`);
    assert.ok(Math.abs(Math.hypot(...n) - 1) < 1e-6);
  }
});

test('the shader and Unity copies use the constants of the TypeScript formula', () => {
  const unity = readFileSync('integrations/unity/VfxStudio/Runtime/VfxBend.cs', 'utf8'), ts = readFileSync('src/render/meshBend.ts', 'utf8');
  for (const constant of ['0.85', '0.3', '7.31', '0.16', '0.63', '3.7']) for (const [name, text] of [['GLSL', BEND_GLSL], ['Unity', unity], ['TypeScript', ts]]) assert.ok(text.includes(constant), `${constant} in ${name}`);
  assert.match(unity, /Steps = 16;/);
});
