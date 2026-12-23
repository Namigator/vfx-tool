// Source and Target can be anywhere: an effect must keep its shape in every direction, also with both at one point
// (owner 2026-12-23: "the targets have some issues ... I meant source and target").
import test from 'node:test';
import assert from 'node:assert/strict';
import { COMPONENT_TEMPLATES, componentPlacement, insertComponent } from '../src/graph/components.ts';
import { removeAnchor, setComponentAnchor } from '../src/graph/componentAnchors.ts';
import { createBlankDocument } from '../src/graph/fixtures.ts';
import { compileParticlePreview } from '../src/graph/toParticles.ts';
import { compilePathPreview } from '../src/graph/toPaths.ts';
import { grownDuration } from '../src/graph/truncation.ts';
import type { EffectDocumentV2, Vec3 } from '../src/model/types.ts';
import { aimOffset } from '../src/runtime/paths.ts';

const near = (a: readonly number[], b: readonly number[], what: string, by = 1e-6) => assert.ok(a.every((v, i) => Math.abs(v - b[i]) <= by), `${what}: ${a.map(v => v.toFixed(3))} vs ${b.map(v => v.toFixed(3))}`);
const make = (id: string): EffectDocumentV2 => insertComponent(createBlankDocument(`x-${id}`, id), id, undefined, { group: true }).doc;
const place = (doc: EffectDocumentV2, target: (s: Vec3, t: Vec3) => Vec3): EffectDocumentV2 => {
  const d = structuredClone(doc), s = d.anchors.find(a => a.id === 'source')!, t = d.anchors.find(a => a.id === 'target')!;
  t.position = target(s.position, t.position);
  return d;
};
const compile = (d: EffectDocumentV2) => compileParticlePreview(d, { audioHandled: true, ribbonsHandled: true });
const quarter = (s: Vec3, t: Vec3): Vec3 => aim(s, [t[0] - s[0], t[1] - s[1], t[2] - s[2]]);
/** `v` turned a quarter turn about the vertical (+X becomes +Z), from `s`. */
const aim = (s: Vec3, v: Vec3): Vec3 => [s[0] - v[2], s[1] + v[1], s[2] + v[0]];

test('an offset written for a shot along +X turns with the shot', () => {
  near(aimOffset([2, 0.5, 0.1], [0, 0, 0], [5, 0, 0], true), [2, 0.5, 0.1], 'along +X nothing changes');
  near(aimOffset([2, 0.5, 0], [0, 0, 0], [0, 0, 5], false), [0, 0.5, 2], 'toward +Z');
  near(aimOffset([2, 0.5, 0], [0, 0, 0], [-5, 3, 0], false), [-2, 0.5, 0], 'backwards, up stays up');
  near(aimOffset([2, 0, 0], [0, 0, 0], [0, 4, 0], true), [0, 2, 0], 'tilt follows a shot straight up');
  near(aimOffset([2, 1, 0], [1, 1, 1], [1, 1, 1], true), [2, 1, 0], 'no direction: as written');
});

test('every component plays with Target anywhere, also on top of Source', () => {
  const places: Record<string, (s: Vec3, t: Vec3) => Vec3> = { behind: (s, t) => [2 * s[0] - t[0], t[1], 2 * s[2] - t[2]], 'on Source': s => [...s], 'straight up': s => [s[0], s[1] + 4, s[2]] };
  for (const c of COMPONENT_TEMPLATES) for (const [name, target] of Object.entries(places)) {
    const d = place(make(c.id), target), r = compile(d), p = compilePathPreview(d, 30, { audioHandled: true });
    assert.ok(r.ok, `${c.id} with Target ${name}: ${r.ok ? '' : r.errors[0].message}`);
    assert.ok(p.ok, `${c.id} ribbons with Target ${name}: ${p.ok ? '' : p.errors[0].message}`);
  }
});

test('curved shots keep their shape in every direction and never fold back when Target is close', () => {
  for (const c of COMPONENT_TEMPLATES) for (const n of c.nodes.filter(x => x.type === 'BezierPath')) {
    const points = (d: EffectDocumentV2) => {
      const nodeId = d.graphs.flatMap(g => g.nodes).find(x => x.type === 'BezierPath' && x.id.endsWith(n.id))!.id, r = compilePathPreview(d, 30, { audioHandled: true, probe: { nodeId, port: 'paths' } });
      assert.ok(r.ok, c.id);
      return r.value.probe![0].points;
    };
    const base = make(c.id), s = base.anchors.find(a => a.id === 'source')!.position, straight = points(base);
    points(place(base, quarter)).forEach((p, i) => near(p, aim(s, [straight[i][0] - s[0], straight[i][1] - s[1], straight[i][2] - s[2]]), `${c.id}.${n.id} point ${i}`));
    const close = points(place(base, (a, t) => [a[0] + (t[0] - a[0]) * 0.2, t[1], a[2]]));
    close.forEach((p, i) => assert.ok(!i || p[0] >= close[i - 1][0] - 1e-9, `${c.id}.${n.id} runs backwards at point ${i}`));
  }
});

test('no component hangs a part sideways of an anchor without turning it', () => {
  // Meant to stay put: key lights on the camera's side, and tendril tips spread all the way round the Target.
  const fixed = (id: string, node: string) => (/^(ice|earth)-/.test(id) && node === 'lamp') || (id === 'shadow-collapse' && /^tip\d/.test(node));
  for (const c of COMPONENT_TEMPLATES) for (const n of c.nodes) {
    const v = (n.type === 'OffsetAnchor' ? n.params?.offset : n.type === 'Vortex' ? n.params?.axis : undefined) as Vec3 | undefined;
    if (!v || Math.hypot(v[0], v[2]) < 1e-6 || fixed(c.id, n.id)) continue;
    assert.ok(c.edges.some(([, to]) => to === `${n.id}.aim` || to === `${n.id}.from`), `${c.id}: ${n.type} "${n.id}" needs its Aim (or From) connected, or it only looks right with Target along +X`);
  }
});

test('flamethrower lights and flash turn with the Target', () => {
  const base = make('flamethrower'), s = base.anchors.find(a => a.id === 'source')!.position, a = compile(base), b = compile(place(base, quarter));
  assert.ok(a.ok && b.ok);
  a.value.lights.forEach((l, i) => near(b.value.lights[i].position, aim(s, [l.position[0] - s[0], l.position[1] - s[1], l.position[2] - s[2]]), l.nodeId, 1e-6));
});

test('a farther Target at a set speed lengthens the effect instead of losing the hit', () => {
  const d = make('fireball');
  for (const g of d.graphs) for (const n of g.nodes) if (n.type === 'PathFollower') n.params.speed = 12;
  const far = place(d, (s, t) => [s[0] + (t[0] - s[0]) * 4, t[1], t[2]]), r = compile(far);
  assert.ok(r.ok);
  const f = r.value.followers[0], grown = grownDuration(d, far);
  assert.ok(f.startTick + f.travelTicks > far.durationTicks - 1, 'the ball would arrive after the end');
  assert.ok(grown !== undefined && grown > f.startTick + f.travelTicks + 10, `room for the impact: ${grown}`);
});

test('an extra anchor can be removed once nothing uses it', () => {
  const { doc, groupNodeId } = insertComponent(createBlankDocument(), 'energy-bolt', undefined, { group: true });
  doc.anchors.push({ id: 'anchor-1', name: 'Anchor 1', position: [0, 2, 3] });
  const used = setComponentAnchor(doc, groupNodeId!, 'target', 'anchor-1'), no = removeAnchor(used, 'anchor-1');
  assert.ok(!no.ok && /still used/.test(no.message));
  const yes = removeAnchor(setComponentAnchor(used, groupNodeId!, 'target', 'target'), 'anchor-1');
  assert.ok(yes.ok);
  assert.ok(!yes.doc.anchors.some(a => a.id === 'anchor-1') && !yes.doc.graphs.some(g => g.nodes.some(n => n.params.anchorId === 'anchor-1')));
  assert.ok(compile(yes.doc).ok);
  assert.ok(!removeAnchor(doc, 'target').ok, 'Target stays');
});

test('the component list says what Source and Target do', () => {
  assert.equal(componentPlacement('fireball'), 'travels from Source to Target');
  assert.equal(componentPlacement('flamethrower'), 'plays at Source, aimed at Target');
  assert.equal(componentPlacement('wind-whirl'), 'plays at Source, aimed at Target');
  assert.equal(componentPlacement('ice-eruption'), 'plays at Target');
});
