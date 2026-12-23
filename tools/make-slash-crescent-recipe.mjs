// Writes mcp/examples/slash-crescent.steps.json: "Slash crescent", the anime flying sword cut. A thin glowing
// crescent (white core, coloured rim, soft halo) launches from Source and flies to Target belly first, stretching
// a little and fading out on the way, with optional faint streaks behind it.
// How the shape is made from generic nodes: the crescent is a fan of STRANDS side by side across the cut. Each strand
// is a PathFollower riding its own straight line Source→Target with a very short MotionTrail behind it, so the heads
// draw the leading arc (middle strands start further forward = the belly) and each trail's history sets the local
// thickness (long in the middle, near zero at the tips). Strand lines start and end on OffsetAnchors whose Angle
// turns the whole fan (vertical / diagonal / horizontal cut) with one knob; the end offsets are wider than the start
// ones, which is the stretch. Layers, in breakdown order:
//   1 halo     wide dim trails in the rim colour (the soft glow)
//   2 rim      the coloured crescent body
//   3 core     narrow white-hot trails on the leading part
//   4 streaks  faint long thin trails on every other strand
// Usage: node tools/make-slash-crescent-recipe.mjs   (then node tools/build-components.mjs)
import { writeFileSync } from 'node:fs';
import { recipe } from './recipe-kit.mjs';

const DOC = 'slash';
const { S, add, wire, out, curve, col } = recipe(DOC);
const r = (x, d = 4) => +x.toFixed(d);

const RIM = '#2F8CFF', HALO = '#2A6BFF', CORE = '#F4FAFF';
const SRC = [-3, 1.2, 0], TGT = [3, 1.2, 0];
const START = 6, TRAVEL = 36, END = START + TRAVEL + 24;
const N = 27;            // strands across the cut
const HALF = 1;          // half length of the crescent at launch (m); it stretches to STRETCH × this by Target
const STRETCH = 1.3;
const BULGE = 0.8;       // how far the middle leads the tips (m)
const THICK = 0.5;       // crescent thickness in the middle (m)
const SPEED = Math.hypot(TGT[0] - SRC[0], TGT[1] - SRC[1]) / (TRAVEL / 60);
const MIN_HISTORY = 1 / 60;

S.push(['vfx_new_document', { template: 'blank', id: DOC }]);
S.push(['vfx_set_document', { docId: DOC, durationTicks: END, seed: 7 }]);
S.push(['vfx_set_anchor', { docId: DOC, anchorId: 'source', position: SRC }]);
S.push(['vfx_set_anchor', { docId: DOC, anchorId: 'target', position: TGT }]);

// Trails and followers share one window; the trail colour ramps to black (additive = invisible) by arrival.
add('Schedule', 'flight', { startTicks: START, durationTicks: TRAVEL + 2, mode: 'window' });
const fade = { stops: [
  { position: 0, color: { srgb: '#FFFFFF', alpha: 1 } }, { position: 0.45, color: { srgb: '#FFFFFF', alpha: 1 } },
  { position: 0.8, color: { srgb: '#707070', alpha: 1 } }, { position: 1, color: { srgb: '#000000', alpha: 1 } }] };

add('Material', 'halomat', { template: 'RibbonUnlit', blend: 'additive', tint: col(HALO), opacity: 0.18, emission: 0.3 });
add('Material', 'rimmat', { template: 'RibbonUnlit', blend: 'additive', tint: col(RIM), opacity: 0.36, emission: 0.35 });
add('Material', 'coremat', { template: 'RibbonUnlit', blend: 'additive', tint: col(CORE), opacity: 0.32, emission: 0.7 });
add('Material', 'streakmat', { template: 'RibbonUnlit', blend: 'additive', tint: col(RIM), opacity: 0.35, emission: 0.5 });

const spacing = (2 * HALF) / N;
const strands = [];
for (let k = 0; k < N; k++) {
  const u = -1 + (2 * (k + 0.5)) / N, body = 1 - u * u;          // body: 1 in the middle, ~0 at the tips
  const lead = BULGE * body, thick = THICK * body ** 0.75;
  // Floor keeps the shortest (core) trail above the MotionTrail minimum with room for the Thickness knob to go down.
  const hist = Math.max((1.3 * MIN_HISTORY) / 0.55, thick / SPEED), w = spacing * (0.6 + 2.6 * Math.sqrt(body));
  add('OffsetAnchor', `s${k}a`, { offset: [r(lead), r(u * HALF), 0], angle: 0, angleAxis: [0, 0, 1] });
  add('OffsetAnchor', `s${k}b`, { offset: [r(lead), r(u * HALF * STRETCH), 0], angle: 0, angleAxis: [0, 0, 1] });
  wire('node-source.out', `s${k}a.anchor`); wire('node-target.out', `s${k}b.anchor`);
  wire('node-target.out', `s${k}a.aim`); wire('node-source.out', `s${k}b.from`); // the blade faces the shot
  add('LinePath', `s${k}line`, { samples: 2 }); wire(`s${k}a.out`, `s${k}line.start`); wire(`s${k}b.out`, `s${k}line.end`);
  add('PathFollower', `s${k}head`, { durationTicks: TRAVEL, easing: 'easeOut' });
  wire(`s${k}line.paths`, `s${k}head.paths`); wire('flight.window', `s${k}head.window`);
  const trail = (id, mat, history, width, endFade, extra = {}) => {
    add('MotionTrail', id, { history: r(history, 5), maxPoints: 12, width: r(width), endFade, colorOverWindow: fade, ...extra });
    wire(`s${k}head.anchor`, `${id}.anchor`); wire(`${mat}.material`, `${id}.material`); wire('flight.window', `${id}.window`); out(id);
  };
  trail(`s${k}halo`, 'halomat', hist * 1.5, spacing * 2.4 * (0.4 + 0.6 * body), 0.5);
  trail(`s${k}rim`, 'rimmat', hist, w, 0.45);
  trail(`s${k}core`, 'coremat', hist * 0.55, w * 0.75 * body, 0.3);
  const streak = k % 3 === 1 && Math.abs(u) < 0.85;
  if (streak) trail(`s${k}streak`, 'streakmat', 0.13 + 0.05 * body, spacing * 0.35, 0.5, { widthOverTrail: curve([[0, 0], [0.7, 0.6], [1, 1]]) });
  strands.push({ k, u, lead, hist, streak });
}

S.push(['vfx_compile', { docId: DOC }]);
S.push(['vfx_render_frames', { docId: DOC, ticks: [START + 6, START + 14, START + 24, START + 34] }]);
writeFileSync('mcp/examples/slash-crescent.steps.json', JSON.stringify(S, null, 1) + '\n');

// Knob bindings for tools/build-components.mjs (KNOBS['slash-crescent'] reads this file).
// Middle strand first: its bindings set each knob value exactly (lead scale > 0, rim scale 1).
strands.sort((a, b) => Math.abs(a.u) - Math.abs(b.u));
const L = 2 * HALF, axisBinds = [];
for (const s of strands) {
  if (s.u) axisBinds.push([`s${s.k}a`, 'offset', r(s.u * HALF / L), 0, 1], [`s${s.k}b`, 'offset', r(s.u * HALF * STRETCH / L), 0, 1]);
  axisBinds.push([`s${s.k}a`, 'offset', r(s.lead / L), 0, 0], [`s${s.k}b`, 'offset', r(s.lead / L), 0, 0]);
}
const knobs = [
  ['length', 'Crescent length (m)', axisBinds],
  // Knob = the middle strand's rim history; every other trail keeps its authored ratio to it.
  ['thickness', 'Thickness (trail seconds)', strands.flatMap(s => {
    const mid = strands[0].hist;
    return [[`s${s.k}rim`, 'history', r(s.hist / mid)], [`s${s.k}halo`, 'history', r(s.hist * 1.5 / mid)], [`s${s.k}core`, 'history', r(s.hist * 0.55 / mid)]];
  })],
  ['travel', 'Travel ticks', [...strands.map(s => [`s${s.k}head`, 'durationTicks']), ['flight', 'durationTicks', 1, 2]]],
  ['angle', 'Cut angle (0 vertical, 0.79 diagonal, 1.57 horizontal)', strands.flatMap(s => [[`s${s.k}a`, 'angle'], [`s${s.k}b`, 'angle']])],
  ['glow', 'Glow', [['halomat', 'opacity']]],
  ['trails', 'Trail streaks', [['streakmat', 'opacity']]],
];
writeFileSync('tools/slash-crescent-knobs.json', JSON.stringify(knobs) + '\n');
console.log(`wrote mcp/examples/slash-crescent.steps.json (${S.length} steps) and tools/slash-crescent-knobs.json`);
