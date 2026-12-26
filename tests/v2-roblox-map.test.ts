// Roblox exporter mapping (src/export/roblox/fromPlan.ts): our compiled effect → RobloxEffect IR.
import test from 'node:test';
import assert from 'node:assert/strict';
import { insertComponent } from '../src/graph/components.ts';
import { createBlankDocument } from '../src/graph/fixtures.ts';
import { robloxEffectFrom } from '../src/export/roblox/fromPlan.ts';
import { reportMarkdown } from '../src/export/roblox/report.ts';
import { MAX_SEQUENCE_KEYS, STUDS_PER_METER } from '../src/export/roblox/types.ts';

const effect = (id: string, edit?: (d: ReturnType<typeof insertComponent>['doc']) => void) => {
  const d = insertComponent(createBlankDocument(), id, undefined, { group: true }).doc;
  edit?.(d);
  const r = robloxEffectFrom(d);
  if (!r.ok) assert.fail(r.message);
  return r.value;
};

test('Roblox map: flamethrower becomes emitters with rate windows, event bursts, lights and an honest report', () => {
  const e = effect('flamethrower');
  assert.equal(e.emitters.length, 7);
  assert.equal(e.lights.length, 2);
  const tongue = e.emitters.find(x => x.name.includes('tonguea'))!;
  assert.ok(tongue.rate.length > 2 && tongue.rate[0][1] > 0, 'emits during the burn');
  assert.equal(tongue.rate[tongue.rate.length - 1][1], 0, 'stops at the end');
  assert.equal(tongue.flipbook?.layout, 'Grid4x4');
  assert.equal(tongue.textureKey, 'flame-tongue-a.png');
  assert.ok(tongue.speed[1] > 20, `speed in studs/s (${tongue.speed})`);
  // velocity-parallel sprites are turned 90 degrees so flame tips point along the jet (seen in Studio 2026-09-30)
  assert.equal(tongue.orientation, 'VelocityParallel');
  assert.deepEqual(tongue.rotation, [90, 90]);
  assert.deepEqual(tongue.rotSpeed, [0, 0]);
  for (const em of e.emitters) {
    if (em.orientation === 'VelocityParallel') assert.deepEqual(em.rotation, [90, 90], em.name);
    for (const seq of [em.size, em.transparency, em.color]) {
      assert.ok(seq.length >= 2 && seq.length <= MAX_SEQUENCE_KEYS && seq[0].t === 0 && seq[seq.length - 1].t === 1, em.name);
    }
    assert.ok(em.transparency.every(k => k.v >= 0 && k.v <= 1));
  }
  const smoke = e.emitters.find(x => x.name.includes('smoke'))!;
  assert.ok(smoke.bursts.length > 10 && smoke.bursts.every(b => b.position), 'smoke is born where flames die');
  assert.ok(e.report.some(r => r.level === 'approximated' && /Turbulence/.test(r.message)));
  assert.ok(e.textures.includes('smoke-puff.png'));
  const md = reportMarkdown(e, { 'smoke-puff.png': '123' }, false);
  assert.match(md, /rbxassetid:\/\/123/);
  assert.match(md, /NOT UPLOADED/);
});

test('Roblox map: lightning beams share one bolt geometry and smooth motion is thinned to blendable frames', () => {
  const e = effect('lightning-strike');
  const shared = e.beams.filter(b => b.sameGeometryAs);
  assert.ok(shared.length >= 3, `core/inner/outer passes reuse the bolt (${shared.map(b => b.name)})`);
  for (const b of shared) {
    const src = e.beams.find(x => x.name === b.sameGeometryAs)!;
    assert.ok(src && src.frames.length > 0 && b.frames.length === 0 && (b.widthRatio ?? 0) > 0);
  }
  const ripple = e.beams.find(b => b.name.includes('ripple'))!;
  assert.ok(ripple.interpolate && ripple.frames.length < 10, `ripple frames ${ripple.frames.length}`);
  assert.ok(JSON.stringify(e).length < 400_000, 'export data stays compact');
  // Positions are origin-relative studs: the bolt spans the Source→Target distance (4 m in the blank layout).
  const pts = e.beams.flatMap(b => b.frames.flatMap(f => f.paths ?? []).flatMap(p => p.points));
  const xs = pts.map(p => p[0]);
  assert.ok(Math.max(...xs) - Math.min(...xs) > 3 * STUDS_PER_METER, 'bolt spans several metres in studs');
});

test('Roblox map: a keyframed Colour becomes colour frames on the emitters', () => {
  const e = effect('flamethrower', d => { d.controls.find(c => c.label === 'Colour')!.keys = [{ tick: 20, value: 0 }, { tick: 100, value: 180 }]; });
  const tongue = e.emitters.find(x => x.name.includes('tonguea'))!;
  assert.ok(tongue.colorFrames && tongue.colorFrames.length === 2, 'one colour frame per key');
  const [a, b] = tongue.colorFrames!;
  assert.equal(a.color.length, b.color.length);
  assert.ok(a.color.some((k, i) => k.c[2] < b.color[i].c[2]), 'blue rises toward the second key');
});

test('Roblox map: exports carry the authored Source/Target and the projectile flight for runtime aiming', async () => {
  const fire = effect('fireball');
  const { source, target } = fire.anchors;
  assert.ok(Math.hypot(target[0] - source[0], target[1] - source[1], target[2] - source[2]) > 10, 'Source→Target distance in studs');
  assert.ok(fire.travel && fire.travel.travelTicks > 0, 'the fireball flight is exported');
  assert.ok(fire.report.some(r => r.item === 'targeting'));
  const bolt = effect('lightning-strike');
  assert.equal(bolt.travel, undefined, 'no projectile flight in a strike');
  const { writeRbxmx } = await import('../src/export/roblox/rbxmx.ts');
  const xml = writeRbxmx(fire, { playerSource: '-- player' });
  assert.match(xml, /anchors/);
  assert.match(xml, /travelTicks/);
});

for (const id of ['earth-upheaval', 'ice-eruption']) {
  test(`Roblox map: ${id} exports its mesh particles as Parts on baked trajectories`, () => {
    const e = effect(id);
    assert.ok(e.meshes.length > 0, 'has mesh layers');
    assert.ok(!e.report.some(r => /Mesh particles .* not exported/.test(r.message)), 'no longer reported as dropped');
    assert.ok(e.report.some(r => r.level === 'approximated' && /MeshParts with the editor's geometry|simple Roblox parts/.test(r.message)));
    let pieces = 0;
    for (const m of e.meshes) {
      assert.ok(['Block', 'Ball', 'Cylinder', 'Wedge', 'Mesh'].includes(m.shape) && m.pieces.length > 0, m.name);
      if (m.shape === 'Mesh') assert.match(m.meshId ?? '', /^\d+$/, `${m.name} carries its uploaded MeshId`);
      for (const p of m.pieces) {
        pieces++;
        assert.ok(p.deathTick > p.birthTick && p.frames.length >= 2, `${m.name} piece has frames`);
        assert.equal(p.frames[0].tick, p.birthTick);
        assert.equal(p.frames[p.frames.length - 1].tick, p.deathTick);
        for (let i = 0; i < p.frames.length; i++) {
          const f = p.frames[i];
          assert.ok(f.tick >= p.birthTick && f.tick <= p.deathTick, 'frame inside birth..death');
          if (i > 0) assert.ok(f.tick > p.frames[i - 1].tick, 'frames strictly increase');
          assert.ok(f.size.every(x => x >= 0 && Number.isFinite(x)), `size ${f.size}`);
          assert.ok(f.pos.every(x => Math.abs(x) < 200), `position near the effect ${f.pos}`);
          assert.ok(Math.abs(Math.hypot(...f.rot) - 1) < 0.01 && f.rot[3] >= 0, 'unit quaternion, w >= 0');
        }
        assert.ok(p.frames.some(f => f.size.every(x => x > 0)), 'sizes > 0 while alive');
      }
    }
    assert.ok(pieces > 0 && pieces <= 300, `${pieces} pieces within the cap`);
  });
}

test('Roblox map: earth-upheaval rocks are lit MeshParts (the editor rock mesh); ice-eruption crystals are Ice MeshParts', () => {
  const earth = effect('earth-upheaval'), ice = effect('ice-eruption');
  // The big stones keep Slate; small chips are Neon debris (unlitDebris: they rendered black in a dark place).
  const rocks = earth.meshes.filter(m => m.shape === 'Mesh' && (m.material === 'Slate' || m.material === 'SmoothPlastic'));

  assert.ok(rocks.length > 0 && rocks.every(m => m.meshId), `rocks: ${earth.meshes.map(m => `${m.source}:${m.shape}/${m.material}`)}`);
  assert.ok(ice.meshes.some(m => m.shape === 'Mesh' && m.material === 'Ice' && m.meshId), `ice: ${ice.meshes.map(m => `${m.source}:${m.shape}/${m.material}`)}`);
});

test('velocity stretch → Squash keeps the sprite width (Roblox draws (1+s)x tall, 1/(1+s) wide)', async () => {
  const { stretchToSquash } = await import('../src/export/roblox/emitters.ts');
  for (const r of [1.5, 2.2, 3, 9]) {
    const { squash, sizeScale } = stretchToSquash(r);
    assert.ok(Math.abs(sizeScale / (1 + squash) - 1) < 0.01, `width kept at stretch ${r}`);
    assert.ok(Math.abs(sizeScale * (1 + squash) - r) < 0.02, `length ×${r}`);
  }
  assert.deepEqual(stretchToSquash(1), { squash: 0, sizeScale: 1 });
  assert.equal(stretchToSquash(100).squash, 3); // Roblox caps Squash at 3
});

test('ice keeps its shape and its light: the mesh carries its own box, a Neon copy and a glow', () => {
  const crystals = effect('ice-eruption').meshes.filter(m => m.shape === 'Mesh' && m.material === 'Ice');
  assert.ok(crystals.length > 0);
  for (const m of crystals) {
    assert.ok(m.nativeSize && m.nativeSize.every(x => x > 0) && m.nativeSize[1] > m.nativeSize[0], `${m.name} box ${m.nativeSize}`);
    assert.ok(m.shine && m.shine.transparency >= 0.7 && m.shine.transparency < 1, `${m.name} shine ${JSON.stringify(m.shine)}`);
  }
});

test('a ring on the floor is drawn flat, a stream in the air is not', () => {
  const beams = effect('water-stream').beams;
  assert.ok(beams.filter(b => b.name.includes('ripple')).every(b => b.flat));
  assert.ok(beams.filter(b => !b.name.includes('ripple')).every(b => !b.flat));
});

test('big soft sprites near the floor move toward the camera, small ones stay, later layers stay in front', () => {
  const z = (id: string, part: string) => effect(id).emitters.find(e => e.name.includes(part))!.zOffset;
  assert.ok(z('fireball', 'flash_halo') > 5, 'the impact glow clears the floor');
  assert.ok(z('ice-eruption', 'mote') < 0.5, 'tiny motes stay where they are');
  assert.ok(z('ice-eruption', 'glint') >= z('ice-eruption', 'vapour'));
});
