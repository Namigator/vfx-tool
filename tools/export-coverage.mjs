// Export coverage: exports every included component (and any extra documents) to all four engines with the CURRENT
// exporters and gathers what each exporter reports it approximated or dropped, grouped by kind of compromise.
//   node --experimental-strip-types --no-warnings tools/export-coverage.mjs [extra.json ...]
// -> work/coverage/coverage.json (every item) and work/coverage/coverage.md (per engine: each compromise, how many
// effects it touches, which). The exporters already write these notes into each package's report; this puts them side
// by side so gaps can be fixed by cause instead of one effect at a time.
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { createBlankDocument } from '../src/graph/fixtures.ts';
import { COMPONENT_TEMPLATES, insertComponent } from '../src/graph/components.ts';
import { unrealEffectFrom } from '../src/export/unreal/fromPlan.ts';
import { unityEffectFrom } from '../src/export/unity/fromUnreal.ts';
import { godotSceneFrom } from '../src/export/godot/scene.ts';
import { robloxEffectFrom } from '../src/export/roblox/fromPlan.ts';

const docs = COMPONENT_TEMPLATES.map(t => ({ name: t.id, doc: insertComponent({ ...createBlankDocument(), name: t.label }, t, undefined, { group: true }).doc }));
for (const p of process.argv.slice(2)) docs.push({ name: p.split('/').pop().replace(/\.json$/, ''), doc: JSON.parse(readFileSync(p, 'utf8')) });

// One compromise kind per message shape: numbers, quoted names and node ids vary between effects.
const kindOf = m => m.replace(/"[^"]*"/g, '"…"').replace(/\b[a-z0-9]+(-[a-z0-9]+)+\b/g, '<id>').replace(/-?\d+(\.\d+)?/g, '#').replace(/\s+/g, ' ').trim();
const items = [];
const add = (engine, name, list) => { for (const r of list ?? []) items.push({ engine, effect: name, level: r.level, item: r.item, message: r.message, kind: kindOf(r.message) }); };
for (const { name, doc } of docs) {
  const ue = unrealEffectFrom(doc);
  if (!ue.ok) { for (const e of ['unreal', 'unity', 'godot']) items.push({ engine: e, effect: name, level: 'failed', item: '', message: ue.message, kind: 'export failed' }); }
  else {
    add('unreal', name, ue.value.report);
    add('unity', name, unityEffectFrom(ue.value).report);
    add('godot', name, godotSceneFrom(ue.value).report);
  }
  const rb = robloxEffectFrom(doc);
  if (rb.ok) add('roblox', name, rb.value.report); else items.push({ engine: 'roblox', effect: name, level: 'failed', item: '', message: rb.message, kind: 'export failed' });
}

mkdirSync('work/coverage', { recursive: true });
writeFileSync('work/coverage/coverage.json', JSON.stringify(items, null, 1));
const md = [`# Export coverage (${docs.length} effects, ${new Date().toISOString().slice(0, 10)})`, ''];
for (const engine of ['unreal', 'unity', 'godot', 'roblox']) {
  const mine = items.filter(i => i.engine === engine && i.level !== 'info');
  const groups = new Map();
  for (const i of mine) { const g = groups.get(i.kind) ?? { level: i.level, effects: new Set(), example: i.message }; g.effects.add(i.effect); groups.set(i.kind, g); }
  md.push(`## ${engine}: ${groups.size} kinds of compromise`, '', '| effects | level | example |', '|---:|---|---|');
  for (const [, g] of [...groups].sort((a, b) => b[1].effects.size - a[1].effects.size)) md.push(`| ${g.effects.size} | ${g.level} | ${g.example.replace(/\|/g, '/')} |`);
  md.push('');
}
writeFileSync('work/coverage/coverage.md', md.join('\n'));
console.log(md.filter(l => l.startsWith('## ')).join('\n'));
