// Writes src/intro/first-effect.vfx.json: the effect a new visitor finds already playing when the editor opens (pages
// of paper spiralling up in golden light). Its knobs are published, so Controls has something to turn at once.
// Usage: node --experimental-strip-types tools/build-first-effect.ts
import { writeFileSync } from 'node:fs';
import { createBlankDocument } from '../src/graph/fixtures.ts';
import { createRegistry } from '../src/graph/registry.ts';
import { validateDocument } from '../src/model/document.ts';
import type { ControlBinding, EffectDocumentV2, PublicControl } from '../src/model/types.ts';

const SECONDS = 10, POUR = 7; // Pages pour for POUR seconds and the last ones leave before the loop starts again.
const GOLD = { srgb: '#FFC766', alpha: 1 };
const curve = (...keys: [number, number][]) => ({ domain: 'normalized', interpolation: 'linear', keys: keys.map(([x, y]) => ({ x, y })) });

const nodes: [id: string, type: string, label: string, at: [number, number], params: Record<string, unknown>][] = [
  ['spiral', 'HelixPath', 'Spiral path', [270, 0], { radius: 1.1, turns: 2, phase: 0.4, taper: 'none', samples: 128 }],
  ['pour', 'Schedule', 'When', [0, 360], { startTicks: 0, durationTicks: POUR * 60, mode: 'window' }],
  ['pages', 'Emitter', 'Pages', [270, 200], { shape: 'sphere', radius: 0.28, rate: 13, burst: 0, speedMin: 0, speedMax: 0.2, lifetimeMin: 2.4, lifetimeMax: 3 }],
  ['pagesize', 'InitialProperties', 'Page size', [540, 200], { sizeMin: 0.34, sizeMax: 0.5, angularVelocityMin: -2.5, angularVelocityMax: 2.5 }],
  ['gusts', 'NoiseForce', 'Gusts', [810, 200], { amplitude: 1.6, frequency: 1.2 }],
  ['pageflow', 'PathFlow', 'Follow the path', [1080, 200], { easing: 'linear' }],
  ['paper', 'Material', 'Paper look', [1080, 380], { template: 'MeshLit', sprite: 'paper-cloth', variant: 0, blend: 'normal', tint: { srgb: '#FFFFFF', alpha: 1 }, emission: 0.06 }],
  ['sheets', 'MeshRenderer', 'Paper sheets', [1350, 200], { mesh: 'sheet', flutter: 0.75, opacityOverLife: curve([0, 0], [0.08, 1], [0.88, 1], [1, 0]) }],
  ['sparks', 'Emitter', 'Sparks', [270, 560], { shape: 'sphere', radius: 0.4, rate: 120, burst: 0, speedMin: 0.1, speedMax: 0.6, lifetimeMin: 1.4, lifetimeMax: 2.6 }],
  ['sparksize', 'InitialProperties', 'Spark size', [540, 560], { sizeMin: 0.02, sizeMax: 0.05 }],
  ['sparkdrift', 'NoiseForce', 'Spark drift', [810, 560], { amplitude: 2.5, frequency: 1.6 }],
  ['sparkflow', 'PathFlow', 'Follow the path', [1080, 560], { easing: 'linear' }],
  ['sparklook', 'Material', 'Spark look', [1080, 740], { template: 'SpriteTextured', sprite: 'soft-glow', variant: 0, blend: 'additive', tint: GOLD, emission: 2.2 }],
  ['sparkdots', 'BillboardRenderer', 'Spark dots', [1350, 560], { opacityOverLife: curve([0, 0], [0.1, 1], [0.7, 0.8], [1, 0]) }],
  ['poollook', 'Material', 'Glow look', [810, 900], { template: 'SpriteTextured', sprite: 'soft-glow', variant: 0, blend: 'additive', tint: GOLD, emission: 0.5, opacity: 0.55 }],
  ['pool', 'SpriteRenderer', 'Glow', [1080, 900], { size: 1.8, opacityOverWindow: curve([0, 0], [0.1, 1], [0.85, 1], [1, 0]) }],
  ['middle', 'OffsetAnchor', 'Middle', [270, 900], { offset: [0, 1.4, 0] }],
  ['lamp', 'PointLight', 'Light', [540, 900], { color: GOLD, intensity: 26, range: 6, flicker: 0.12, flickerRate: 6, intensityOverWindow: curve([0, 0], [0.08, 1], [0.85, 1], [1, 0]) }],
];
const wires = [
  'node-source.out spiral.start', 'node-target.out spiral.end',
  'node-source.out pages.anchor', 'pour.window pages.window', 'pages.particles pagesize.particles', 'pagesize.particles gusts.particles',
  'gusts.particles pageflow.particles', 'spiral.paths pageflow.paths', 'pageflow.particles sheets.particles', 'paper.material sheets.material',
  'node-source.out sparks.anchor', 'pour.window sparks.window', 'sparks.particles sparksize.particles', 'sparksize.particles sparkdrift.particles',
  'sparkdrift.particles sparkflow.particles', 'spiral.paths sparkflow.paths', 'sparkflow.particles sparkdots.particles', 'sparklook.material sparkdots.material',
  'node-source.out pool.anchor', 'poollook.material pool.material', 'pour.window pool.window',
  'node-source.out middle.anchor', 'middle.out lamp.anchor', 'pour.window lamp.window',
  'sheets.visual node-output.visual', 'sparkdots.visual node-output.visual', 'pool.visual node-output.visual', 'lamp.visual node-output.visual',
];

const doc = structuredClone(createBlankDocument('first-effect', 'Paper spell')) as EffectDocumentV2;
const graph = doc.graphs[0], places = doc.editor.graphs[graph.id].nodes;
doc.durationTicks = SECONDS * 60;
doc.anchors = doc.anchors.map(a => ({ ...a, position: a.id === 'source' ? [0, 0.35, 0] : [0, 3, 0] }));
for (const [id, type, label, [x, y], params] of nodes) {
  graph.nodes.push({ id, type, definitionVersion: 1, label, enabled: true, randomStreamId: `rs-${id}`, params } as (typeof graph.nodes)[number]);
  places[id] = { x, y };
}
places['node-output'] = { x: 1640, y: 480 };
const order = new Map<string, number>();
for (const w of wires) {
  const [[from, out], [to, into]] = w.split(' ').map(p => p.split('.')), slot = `${to}.${into}`;
  graph.edges.push({ id: `edge-${from}-${to}-${into}`, source: { nodeId: from, port: out }, target: { nodeId: to, port: into }, order: order.get(slot) ?? 0 });
  order.set(slot, (order.get(slot) ?? 0) + 1);
}

const paramOf = (b: ControlBinding) => (graph.nodes.find(n => n.id === b.nodeId)!.params as Record<string, never>)[b.parameter];
const knob = (id: string, label: string, description: string, bindings: ControlBinding[], more: Partial<PublicControl>): PublicControl => {
  const value = more.value ?? paramOf(bindings[0]);
  return { id: `ctl-${id}`, scopeGraphId: graph.id, label, type: 'number', unit: 'none', value, default: value, section: 'Paper spell', description, editPolicy: 'resample', bindings, ...more };
};
doc.controls = [
  knob('colour', 'Magic colour', 'The colour of the sparks, the glow and the light on the paper.', ['sparklook.tint', 'poollook.tint', 'lamp.color'].map(b => ({ nodeId: b.split('.')[0], parameter: b.split('.')[1] })), { type: 'color', editPolicy: 'live' }),
  knob('pages', 'Pages per second', 'How many pages fly.', [{ nodeId: 'pages', parameter: 'rate' }], { unit: 'perSecond', min: 0, max: 60 }),
  knob('size', 'Page size', 'How big the pages are.', [{ nodeId: 'pagesize', parameter: 'sizeMin' }, { nodeId: 'pagesize', parameter: 'sizeMax', scale: 1.45 }], { unit: 'meter', min: 0.05, max: 1 }),
  knob('bend', 'Paper bend', 'How much the pages bend as they fly. 0 = stiff.', [{ nodeId: 'sheets', parameter: 'flutter' }], { unit: 'radian', min: 0, max: 1, editPolicy: 'live' }),
  knob('width', 'Spiral width', 'How wide the pages circle.', [{ nodeId: 'spiral', parameter: 'radius' }], { unit: 'meter', min: 0, max: 3 }),
  knob('gusts', 'Gusts', 'How much the wind pushes the pages around.', [{ nodeId: 'gusts', parameter: 'amplitude' }], { unit: 'metersPerSecondSquared', min: 0, max: 8 }),
];

// Through JSON, because the checker refuses a value two records share (the gold colour).
const checked = validateDocument(JSON.parse(JSON.stringify(doc)), { registry: createRegistry() });
if (!checked.ok) { for (const e of checked.errors) console.error(e.nodeId ?? '', e.message); process.exit(1); }
writeFileSync('src/intro/first-effect.vfx.json', `${JSON.stringify(checked.value)}\n`);
console.log(`${graph.nodes.length} nodes, ${doc.controls.length} knobs -> src/intro/first-effect.vfx.json`);
