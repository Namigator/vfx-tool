// How particles travel and how bright they show in Roblox (src/export/roblox/motionFit.ts, look.ts).
import test from 'node:test';
import assert from 'node:assert/strict';
import { insertComponent } from '../src/graph/components.ts';
import { createBlankDocument } from '../src/graph/fixtures.ts';
import { compileParticlePreview } from '../src/graph/toParticles.ts';
import { brightnessFor, lightFrom, shownLook, thinned, under, type Look } from '../src/export/roblox/look.ts';
import { robloxEffectFrom } from '../src/export/roblox/fromPlan.ts';
import { fitLaunch, flightsOf, headingMatch, launchError, type Flights, type Launch } from '../src/export/roblox/motionFit.ts';
import { overlap } from '../src/export/roblox/crowd.ts';
import { aboveFloor } from '../src/export/roblox/emitters.ts';
import { curvePieces, dashOf } from '../src/export/roblox/beams.ts';
import { meshLook } from '../src/export/roblox/meshLook.ts';
import { writeRbxmx } from '../src/export/roblox/rbxmx.ts';
import { ROBLOX_TEXTURE_IDS } from '../src/export/roblox/assets.ts';

const doc = (id: string) => insertComponent(createBlankDocument(), id, undefined, { group: true }).doc;
const roblox = (id: string) => { const r = robloxEffectFrom(doc(id)); if (!r.ok) assert.fail(r.message); return r.value; };
const system = (id: string, part: string) => {
  const plan = compileParticlePreview(doc(id), { ribbonsHandled: true, audioHandled: true });
  if (!plan.ok) assert.fail('does not compile');
  const s = plan.value.systems.find(x => x.id.includes(part));
  assert.ok(s, `${id} has no ${part}: ${plan.value.systems.map(x => x.id)}`);
  return s.descriptor;
};

test('a launch follows particles that turbulence, a swirl or a pull moves', () => {
  for (const [id, part, volume, most] of [['smoke-plume', 'drag', 'disc', 0.3], ['charge-up', 'drag', 'ball', 0.4], ['tornado', 'drag', 'disc', 0.4]] as const) {
    const d = system(id, part), f = flightsOf(d);
    assert.ok(f, id);
    const start: Launch = { from: 'outward', direction: d.emission!.axis, spread: 0, speed: [d.emission!.speed.min, d.emission!.speed.max], pull: [0, 0, 0], drag: 0 };
    const { launch, error } = fitLaunch(f, start, volume);
    assert.ok(error < most && error < launchError(f, start, volume === 'disc'), `${id}: ${error}`);
    if (id === 'charge-up') assert.equal(launch.from, 'inward', 'gathering sparks fly in');
  }
});

test('an emitter that spreads in a plane is a flat Sphere: a Roblox Disc shoots along its normal', () => {
  const cloud = roblox('poison-plume').emitters.find(e => e.name.includes('cloud'))!;
  assert.equal(cloud.shape, 'Sphere');
  assert.ok(cloud.partSize[1] < cloud.partSize[0] / 4, `flat: ${cloud.partSize}`);
});

test('particles the floor removes end early, with the look they had there', () => {
  const rain = roblox('rain-splash').emitters.filter(e => e.lifetime[1] < 0.6);
  assert.ok(rain.length > 0, 'rain drops lived two seconds and fell through the floor');
});

test('colour and opacity: faint things show, glowing ones keep their colour, dark smoke stays dark', () => {
  const orange = lightFrom([1, 0.5, 0.1], 2), full = (look: Look) => look.color.map(v => v * look.strength);
  const faint = shownLook(lightFrom([1, 1, 1], 0), 0.1, true, [1]);
  assert.ok(full(faint)[0] > 0.12, `a tenth of white light shows as more than a tenth: ${full(faint)}`);
  const hot = shownLook(orange, 1, true, [1]);
  assert.ok(hot.color[2] < hot.color[0] * 0.75, `orange stays orange: ${hot.color}`);
  assert.equal(shownLook(orange, 0, true, [1]).strength, 0);
  const smoke = shownLook(lightFrom([0.05, 0.05, 0.05], 0), 0.5, false, [1]);
  assert.ok(Math.max(...smoke.color) < 0.1 && smoke.strength > 0.1);
  for (const additive of [true, false]) for (let a = 0.05, last = 0; a <= 1; a += 0.05) { const { strength } = shownLook(orange, a, additive, [0.3, 0.7, 1]); assert.ok(strength >= last - 1e-6, `more opacity never shows less (${a})`); last = strength; }
  const looks = [0.2, 1].map(a => shownLook(orange, a, true, [0.3])), brightness = brightnessFor(looks, true);
  for (const l of looks) { const u = under(brightness, l, true); assert.ok(u.alpha <= 1 && Math.abs(u.alpha * Math.sqrt(brightness) - l.strength) < 1e-6, 'nothing is cut off'); }
});

test('a cloud with ground fade is drawn as the part above the floor', () => {
  const high = aboveFloor(5, 1, 0.2), lying = aboveFloor(0, 1, 0), deep = aboveFloor(-3, 1, 0);
  assert.deepEqual([high.size, high.up], [1, 0]);
  assert.ok(Math.abs(lying.size - Math.SQRT1_2) < 1e-6 && Math.abs(lying.up - 4 / (3 * Math.PI)) < 1e-6, 'half a disc: 0.71 of the width, its middle 0.42 up');
  assert.ok(deep.size > 0.3 && deep.up < 1, 'never shrinks to nothing');
});

test('a ribbon with a repeated puff becomes dashes, one with a full picture stays whole', () => {
  const strip = (file: string, uvMode: 'tile' | 'stretch') => ({ sprite: { sheet: { file } }, uvMode, uvTileLength: 1.4, uvAnim: { scroll: [-1.6, 0], distort: 0 } }) as unknown as Parameters<typeof dashOf>[0];
  const dash = dashOf(strip('smoke-puff.png', 'tile'));
  assert.ok(dash && Math.abs(dash.tile - 5) < 1e-3 && dash.scroll === -1.6 && Math.max(...dash.widths) === 1);
  assert.equal(dashOf(strip('electric-arc.png', 'tile')), undefined);
  assert.equal(dashOf(strip('smoke-puff.png', 'stretch')), undefined);
});

test('heading: a straight launch matches itself, a swirl does not match an inward pull', () => {
  const ages = [0.5, 1], ring = Array.from({ length: 24 }, (_, i) => (i / 24) * 2 * Math.PI);
  const swirl: Flights = { ages, waves: [0], particles: ring.map(a => ({ offset: [Math.cos(a), 0, Math.sin(a)], wave: 0, moves: ages.map(t => [-Math.sin(a) * t * 0.1, 0, Math.cos(a) * t * 0.1]) })) };
  const inward: Launch = { from: 'inward', direction: [0, 1, 0], spread: 0, speed: [1, 1], pull: [0, 0, 0], drag: 0 };
  assert.ok(headingMatch(swirl, inward) < 0.1);
  const straight: Flights = { ages, waves: [0], particles: ring.map(() => ({ offset: [0, 0, 0], wave: 0, moves: ages.map(t => [0, t, 0]) })) };
  assert.ok(headingMatch(straight, { ...inward, from: 'direction' }) > 0.99);
});

test('a smooth ribbon takes few bent pieces, a jagged one keeps its corners', () => {
  const ring = (r: number, w = 0.1) => Array.from({ length: 65 }, (_, i) => [r * Math.cos((i / 32) * Math.PI), 1, r * Math.sin((i / 32) * Math.PI), w].map(v => Math.round(v * 100) / 100) as [number, number, number, number]);
  for (const r of [0.2, 1, 6]) { const pieces = curvePieces(ring(r)); assert.ok(pieces && pieces >= 9 && pieces <= 20, `ring of radius ${r}: ${pieces}`); }
  assert.equal(curvePieces([[0, 0, 0, 0.1], [2, 0, 0, 0.1], [4, 0, 0, 0.1], [6, 0, 0, 0.1]]), 1, 'a straight ray is one piece');
  assert.equal(curvePieces(Array.from({ length: 20 }, (_, i) => [i, i % 2, 0, 0.1])), undefined, 'lightning');
});

test('particles with a tail become comets that grow out of the start', () => {
  const [spark] = roblox('spark-burst').emitters, at = (t: number) => { const k = spark.squash!.find(k => k.t === t)!; return (k.v + 1) * spark.size.find(k => k.t === t)!.v; };
  assert.equal(spark.textureKey, 'spark-streak.png');
  assert.ok(at(0.3) > at(0) * 2 && at(0.3) > 3, `length ${at(0)} -> ${at(0.3)} studs`);
});

test('dark smoke carries the glow drawn over it in its own colour', () => {
  const names = roblox('shadow-collapse').emitters.map(e => e.name), wisp = roblox('shadow-collapse').emitters.find(e => /wispbb/.test(e.name))!;
  assert.ok(!names.some(n => /accentbb/.test(n)), `one emitter for both: ${names}`);
  const [r, , b] = wisp.color[Math.floor(wisp.color.length / 3)].c;
  assert.ok(wisp.lightEmission === 0 && b > r * 1.5, 'dark and purple');
});

test('a plain object gets no glow, stone stays stone, a burning one glows half way through', () => {
  type Mesh = Parameters<typeof meshLook>[0];
  const plain = { mesh: 'box', color: { srgb: '#FFFFFF', alpha: 1 }, opacity: 1, emission: 0, blend: 'normal', lit: true, roughness: 0.75, metalness: 0.05 } as unknown as Mesh;
  const box = meshLook(plain, true);
  assert.deepEqual([box.material, box.glow, box.shine], ['SmoothPlastic', undefined, undefined]);
  assert.equal(meshLook({ ...plain, mesh: 'rock-a' } as Mesh, true).material, 'Slate');
  const burning = meshLook({ ...plain, dissolve: { amount: 1, start: 0, softness: 0.1, edge: 0.12, edgeColor: { srgb: '#FFB040', alpha: 1 } } } as Mesh, true);
  assert.ok(burning.burns && burning.shine && burning.glow);
});

test('the trail behind a moving source keeps its width up to the end fade', () => {
  for (const t of roblox('fireball').trails!) { const last = t.widthScale.at(-1)!, before = t.widthScale.filter(k => k.v === 1).at(-1)!; assert.ok(last.v === 0 && before.t >= 0.05 && before.t < 1); }
});

test('a flame picture that is not uploaded is replaced by the uploaded flame that looks like it', () => {
  const fire = roblox('fire-burst'), emitter = { ...fire.emitters.find(e => e.flipbook)!, textureKey: 'sim-flame.png', recolorTexture: undefined };
  const xml = writeRbxmx({ ...fire, emitters: [emitter], textures: ['sim-flame.png'] }, { playerSource: '' });
  assert.ok(xml.includes(ROBLOX_TEXTURE_IDS['flame-tongue-a.png']) && !xml.includes('fire_main'));
  const own = writeRbxmx({ ...fire, emitters: [emitter], textures: ['sim-flame.png'] }, { playerSource: '', assetIds: { 'sim-flame.png': '4242424242' } });
  assert.ok(own.includes('4242424242') && !own.includes(ROBLOX_TEXTURE_IDS['flame-tongue-a.png']), 'an uploaded one of your own wins');
});

test('many glowing puffs over one another get fainter, one alone does not', () => {
  const puff = { from: 'outward' as const, flat: false, radius: 0.6, speed: [1.8, 4.3] as [number, number], size: () => 1.7, spread: 0, life: 0.4, drag: 2.9, pull: [0, 0, 0] as [number, number, number], bursts: [{ tick: 0, count: 18 }], perSecond: 0 };
  const many = overlap(puff, 0.4), one = overlap({ ...puff, bursts: [{ tick: 0, count: 1 }] }, 0.4), sparse = overlap({ ...puff, size: () => 0.1 }, 0.4);
  assert.ok(many > 3 && one === 1 && sparse < 1.2, `${many} ${one} ${sparse}`);
  const light = lightFrom([0.95, 0.98, 1], 0), levels = [0.17, 0.36, 0.5, 0.64, 0.81], look = shownLook(light, 0.4, true, levels);
  assert.equal(thinned(light, 0.4, levels, look, one), 1);
  const kept = thinned(light, 0.4, levels, look, many);
  assert.ok(kept < 0.85 && kept > 0.2, `keeps ${kept}`);
  assert.ok(thinned(light, 0.4, levels, look, 12) <= kept, 'more layers, fainter');
});

test('an unlit object has the colour Neon needs to show it, not a brighter one', () => {
  const look = meshLook({ mesh: 'crystal', color: { srgb: '#808080', alpha: 1 }, opacity: 1, emission: 0, blend: 'normal', lit: false } as unknown as Parameters<typeof meshLook>[0], false);
  const [v] = look.shown([0.5, 0.5, 0.5]);
  assert.equal(look.material, 'Neon');
  // Measured in Studio: a Neon box of 0.38 shows as 0.51, one of 0.5 as 0.93; the editor shows this grey as 0.55.
  assert.ok(v > 0.37 && v < 0.41, `${v}`);
});

test('the glow on ice keeps the hue of the ice', () => {
  const [r, g, b] = roblox('ice-eruption').meshes.find(m => m.shine)!.shine!.color.map(v => (v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4) ** 2);
  assert.ok(b > g && g > r && b / g < 2.5, `Neon shows the square of a colour: ${[r, g, b]}`);
});

test('a straight beam that ends in points keeps them', () => {
  const core = roblox('helix-beam').beams.find(b => b.name.endsWith('haze'))!, widths = core.frames.find(f => f.paths?.length)!.paths![0].points.map(p => p[3]);
  assert.equal(widths.length, 4);
  assert.equal(widths[0], 0); assert.equal(widths[3], 0); assert.ok(widths[1] > 0 && widths[1] === widths[2]);
});

test('a tail of a few frames thins out, in frames the player can blend', () => {
  const e = roblox('slash-crescent'), tails = e.beams.filter(b => /halo|rim|core/.test(b.name));
  assert.ok(tails.length > 60 && !e.trails.some(t => tails.some(b => b.name === t.name)));
  for (const b of tails) {
    const paths = b.frames.flatMap(f => f.paths ?? []);
    assert.equal(b.interpolate, true);
    assert.equal(new Set(paths.map(p => p.points.length)).size, 1);
    assert.ok(paths.every(p => p.points[0][3] === 0 && p.points.at(-1)![3] > 0));
  }
});
