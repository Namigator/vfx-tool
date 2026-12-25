// The document tools of the VFX Studio MCP: catalog, components, knobs, graph editing, compile and simulate. They only
// touch the document their host hands them, so the same code serves the project server (mcp/server.ts, many documents by
// id) and the open editor tab (editorTools.ts, the one effect on screen).
import { z } from 'zod';
import type { Diagnostic, EffectDocumentV2, NodeDefinition, ParameterValue, Vec3 } from '../model/types.ts';
import type { createRegistry } from '../graph/registry.ts';
import type { GuideQuery } from './guide.ts';
import { hueShiftToward } from '../graph/recolor.ts';
import { canKeyframe, controlValueAt } from '../graph/keyframes.ts';
import { COMPONENT_TEMPLATES, eventSources, insertComponent, startComponentOnEvent } from '../graph/components.ts';
import { assetComponent } from '../graph/assetComponent.ts';
import { groupSelection } from '../graph/groupSelection.ts';
import { insertUserComponent, saveGroupAsComponent, type UserComponent } from '../graph/userComponents.ts';
import { componentAnchorSlots, removeAnchor, setComponentAnchor } from '../graph/componentAnchors.ts';
import { grownDuration, truncationWarning } from '../graph/truncation.ts';
import { compileParticlePreview } from '../graph/toParticles.ts';
import { compilePathPreview } from '../graph/toPaths.ts';
import { compileAudio, soundsUsed } from '../graph/toAudio.ts';
import { portabilityReport } from '../graph/portability.ts';
import { timelineInfo, timelineLanes } from '../render/timeline.ts';
import { sampleParticlesAtTick } from '../runtime/particles.ts';
import { spansOf } from '../runtime/spans.ts';
import { copySelection, duplicateSelection, parseClipboard, pasteSelection, removeAndReconnect } from '../editor/graphOps.ts';
import { removeAssetPatches } from '../model/assetRefs.ts';
import { tidyLayout } from '../model/tidyLayout.ts';

export const ID = /^[A-Za-z][A-Za-z0-9_-]{0,63}$/;

export type Content = { type: 'text'; text: string } | { type: 'image'; data: string; mimeType: string };
export type Result = { content: Content[]; isError?: boolean };
export type Tool = <S extends z.ZodRawShape>(name: string, description: string, shape: S, fn: (a: z.infer<z.ZodObject<S>>) => Result | Promise<Result>) => void;
export const ok = (text: string): Result => ({ content: [{ type: 'text', text }] });
export const bad = (text: string): Result => ({ content: [{ type: 'text', text }], isError: true });
export const fmtErrors = (errors: Diagnostic[]) => errors.map(e => `- [${e.code}]${e.nodeId ? ` ${e.nodeId}` : ''}${e.fieldPath ? ` (${e.fieldPath})` : ''}: ${e.message}`).join('\n');

export type DocumentHost = {
  registry: ReturnType<typeof createRegistry>;
  guide(q: GuideQuery): string | Promise<string>;
  /** Throws when no such document is open. */
  getDoc(id: string): EffectDocumentV2;
  /** Runs fn on a copy and commits it only if it validates; fn's text is the reply. */
  mutate(id: string, fn: (d: EffectDocumentV2) => string): Result;
  loadSounds(ids: string[]): Map<string, Float32Array> | Promise<Map<string, Float32Array>>;
  userComponents: { list(): UserComponent[]; save(c: UserComponent): void; remove(id: string): void };
};

export function registerDocumentTools(tool: Tool, host: DocumentHost): void {
  const { registry, getDoc, mutate } = host;
  const rootGraph = (d: EffectDocumentV2, graphId?: string) => {
    const g = d.graphs.find(x => x.id === (graphId ?? d.rootGraphId));
    if (!g) throw new Error(`Graph "${graphId}" not found.`);
    return g;
  };

  // ---------- catalog ----------
  tool('vfx_list_node_types', 'List registered node types with their ports. Use vfx_describe_node_type for parameters.', { filter: z.string().optional() }, ({ filter }) => {
    const lines = [...registry.values()].filter(s => !filter || s.type.toLowerCase().includes(filter.toLowerCase())).map(s =>
      `${s.type}  in[${s.inputs.map(p => `${p.id}:${p.type}${p.required ? '!' : ''}`).join(', ')}]  out[${s.outputs.map(p => `${p.id}:${p.type}`).join(', ')}]`);
    return ok(lines.join('\n'));
  });
  tool('vfx_describe_node_type', 'Parameters (id, type, unit, default, bounds, choices, description) and ports of one node type.', { type: z.string() }, ({ type }) => {
    const s = [...registry.values()].find(x => x.type === type);
    if (!s) return bad(`Unknown node type "${type}".`);
    return ok(JSON.stringify({ type: s.type, disabledBehavior: s.disabledBehavior, inputs: s.inputs, outputs: s.outputs, parameters: s.parameters }, null, 1));
  });

  tool('vfx_guide', 'The VFX Studio guide. No arguments = index of chapters with one-line summaries. { topic } = a chapter (readme, concepts, workflow, look, troubleshooting, export, editor, recipes/<family>, reference/<name>) or one of the short topics (basics, glow, fire, smoke, sparks, beams, projectile, props, materials, values, tools). { topic, section } = only one "##" section of it. { node: "Emitter" } = that node type\'s entry (ports, parameters, ranges) from reference/nodes; { component: "flamethrower" } = that component\'s knobs. Read "readme", "concepts" and "workflow" before building; read the family recipe for what you are making.', {
    topic: z.string().optional(), section: z.string().optional(), node: z.string().optional(), component: z.string().optional(),
  }, async ({ topic, section, node, component }) => ok(await host.guide({ topic, section, node, component })));
  tool('vfx_get_document', 'Readable summary: anchors, nodes (non-default params) and edges. full=true returns the raw JSON.', { docId: z.string(), full: z.boolean().optional() }, ({ docId, full }) => {
    const d = getDoc(docId);
    if (full) return ok(JSON.stringify(d, null, 1));
    const out = [`${d.id} "${d.name}" duration ${d.durationTicks} ticks, seed ${d.seed}`, 'anchors: ' + d.anchors.map(a => `${a.id}=${JSON.stringify(a.position)}`).join(' ')];
    for (const g of d.graphs) {
      out.push(`graph ${g.id}:`);
      for (const n of g.nodes) out.push(`  ${n.id} ${n.type}${n.enabled ? '' : ' (disabled)'}${Object.keys(n.params).length ? ' ' + JSON.stringify(n.params) : ''}`);
      for (const e of g.edges) out.push(`  ${e.id}: ${e.source.nodeId}.${e.source.port} -> ${e.target.nodeId}.${e.target.port}`);
    }
    return ok(out.join('\n'));
  });
  tool('vfx_set_document', 'Set document duration (ticks, 60/s), seed or name.', { docId: z.string(), durationTicks: z.number().int().optional(), seed: z.number().int().optional(), name: z.string().optional() }, a =>
    mutate(a.docId, d => { if (a.durationTicks !== undefined) d.durationTicks = a.durationTicks; if (a.seed !== undefined) d.seed = a.seed; if (a.name !== undefined) d.name = a.name; return 'Updated document settings.'; }));
  // Like the editor: moving a Target farther at a set speed lengthens the effect (never shortens).
  const fitDuration = (before: EffectDocumentV2, d: EffectDocumentV2): string => {
    const grow = grownDuration(before, d);
    if (grow === undefined) return '';
    d.durationTicks = grow;
    return ` (effect lengthened to ${grow} ticks so nothing is cut off)`;
  };
  tool('vfx_set_anchor', 'Create or move a document anchor (world meters).', { docId: z.string(), anchorId: z.string().regex(ID), position: z.tuple([z.number(), z.number(), z.number()]), name: z.string().optional() }, a =>
    mutate(a.docId, d => {
      const ex = d.anchors.find(x => x.id === a.anchorId);
      if (ex) { const before = structuredClone(d); ex.position = a.position as Vec3; if (a.name) ex.name = a.name; return `Moved anchor ${a.anchorId}.${fitDuration(before, d)}`; }
      d.anchors.push({ id: a.anchorId, name: a.name ?? a.anchorId, position: a.position as Vec3 }); return `Added anchor ${a.anchorId}.`;
    }));
  tool('vfx_remove_anchor', 'Remove an extra anchor and its unused Anchor nodes, like the × in the editor\'s Anchors list. Refused while something is still connected to it; Source and Target stay.', { docId: z.string(), anchorId: z.string() }, a =>
    mutate(a.docId, d => { const r = removeAnchor(d, a.anchorId); if (!r.ok) throw new Error(r.message); Object.assign(d, r.doc); return `Removed anchor ${a.anchorId}.`; }));
  tool('vfx_set_component_anchor', 'Choose which anchor an inserted component (Group node) starts from (role "source") or aims at (role "target"), like the From / To pickers in the editor.', { docId: z.string(), groupNodeId: z.string(), role: z.enum(['source', 'target']), anchorId: z.string() }, a =>
    mutate(a.docId, d => {
      if (!componentAnchorSlots(d, a.groupNodeId).some(s => s.role === a.role)) throw new Error(`"${a.groupNodeId}" is not a component with a ${a.role} anchor.`);
      const before = structuredClone(d); Object.assign(d, setComponentAnchor(d, a.groupNodeId, a.role, a.anchorId));
      return `${a.groupNodeId} ${a.role === 'source' ? 'starts from' : 'aims at'} ${a.anchorId}.${fitDuration(before, d)}`;
    }));
  tool('vfx_move_node', 'Place a node on the graph canvas (editor layout x/y), like dragging it in the editor.', { docId: z.string(), nodeId: z.string(), x: z.number(), y: z.number(), graphId: z.string().optional() }, a =>
    mutate(a.docId, d => {
      const g = rootGraph(d, a.graphId);
      if (!g.nodes.some(n => n.id === a.nodeId)) throw new Error(`No node "${a.nodeId}" in graph ${g.id}.`);
      (d.editor.graphs[g.id] ??= { nodes: {}, viewport: { x: 0, y: 0, zoom: 1 } }).nodes[a.nodeId] = { x: a.x, y: a.y };
      return `Moved ${a.nodeId} to (${a.x}, ${a.y}).`;
    }));
  tool('vfx_tidy_layout', 'Lay a graph out left to right by data flow (editor: Tidy up): short connections, no overlaps. Run it after building a graph so the user can read it.', { docId: z.string(), graphId: z.string().optional() }, a =>
    mutate(a.docId, d => {
      const g = rootGraph(d, a.graphId);
      const pos = tidyLayout(g.nodes.map(n => ({ id: n.id })), g.edges.map(e => ({ source: e.source.nodeId, target: e.target.nodeId })));
      d.editor.graphs[g.id] = { viewport: d.editor.graphs[g.id]?.viewport ?? { x: 0, y: 0, zoom: 1 }, nodes: pos };
      return `Tidied ${g.nodes.length} node(s) in ${g.id}.`;
    }));
  // ---------- components ----------
  tool('vfx_list_components', 'Ready-made, pre-wired components (the same list as the editor Add component menu), then saved user components as "user:<id>".', {}, () =>
    ok([...COMPONENT_TEMPLATES.map(c => `${c.id}: ${c.label} — ${c.description} (${c.nodes.length} nodes)`), ...host.userComponents.list().map(c => `user:${c.id}: ${c.name} — saved group (${c.graphs[0].nodes.length} nodes, ${c.controls.length} knobs)`)].join('\n')));
  tool('vfx_save_group_component', 'Save a Group node (its internal graph, nested groups, knobs, used anchors/assets) as a reusable user component, like the editor\'s "Save as my component". Same name replaces.', {
    docId: z.string(), groupNodeId: z.string(), name: z.string().min(1),
  }, a => {
    const r = saveGroupAsComponent(getDoc(a.docId), a.groupNodeId, a.name);
    if (!r.ok) return bad(r.message);
    host.userComponents.save(r.value);
    return ok(`Saved "${r.value.name}" as user:${r.value.id}. Insert with vfx_add_component component "user:${r.value.id}".`);
  });
  tool('vfx_delete_user_component', 'Remove a saved user component (effects already using it keep their copies).', { id: z.string() }, ({ id }) => {
    const key = id.replace(/^user:/, ''), l = host.userComponents.list();
    if (!l.some(c => c.id === key)) return bad(`No user component "${id}".`);
    host.userComponents.remove(key);
    return ok(`Deleted user:${key}.`);
  });
  tool('vfx_group_nodes', 'Wrap nodes of one graph into a new Group, like the editor\'s Group selection: crossing links become interface ports, knobs that only drive those nodes move inside. Output, sound nodes and split knobs are refused.', {
    docId: z.string(), nodeIds: z.array(z.string()).min(1), label: z.string().optional(), graphId: z.string().optional(),
  }, a => { let info = ''; const r = mutate(a.docId, d => { const x = groupSelection(d, a.graphId ?? d.rootGraphId, a.nodeIds, a.label); if (!x.ok) throw new Error(x.message); info = `Group node "${x.groupNodeId}" wraps graph "${x.childGraphId}"`; Object.assign(d, x.doc); return ''; }); return r.isError ? r : ok(`${info}.`); });
  tool('vfx_add_component', 'Insert a component, auto-wired to its Source/Target anchors and Output. Node ids are prefixed; returns the prefix. group=true wraps its visual nodes in one Group node (own graph "graph-<prefix>", knobs exposed on the Group; sound nodes stay in the root), like the editor. "user:<id>" inserts an independent copy of a saved user component as one Group.', {
    docId: z.string(), component: z.string(), prefix: z.string().regex(ID).optional(), group: z.boolean().optional(),
    startOn: z.string().optional().describe('Start the component when an event fires instead of at its own time: "nodeId.port" of an event output next to it (see vfx_list_events), e.g. "fireball.impactwin-start". Implies group=true.'),
  }, a => { let used = '', gid: string | undefined; const r = mutate(a.docId, d => {
    if (a.component.startsWith('user:')) {
      const c = host.userComponents.list().find(u => u.id === a.component.slice(5));
      if (!c) throw new Error(`No user component "${a.component}". Use vfx_list_components.`);
      const y = insertUserComponent(d, c); used = y.groupNodeId; gid = y.groupNodeId; Object.assign(d, y.doc); return '';
    }
    const x = insertComponent(d, a.component, a.prefix, { group: a.group === true || !!a.startOn }); used = x.prefix; gid = x.groupNodeId; let next = x.doc;
    if (a.startOn && gid) {
      const dot = a.startOn.lastIndexOf('.'), s = startComponentOnEvent(next, gid, { nodeId: a.startOn.slice(0, dot), port: a.startOn.slice(dot + 1) });
      if (!s.ok) throw new Error(s.message);
      next = s.doc;
    }
    Object.assign(d, next); return ''; }); return r.isError ? r : ok(`Inserted ${a.component} with prefix "${used}" (node ids "${used}-<node>")${gid ? `; Group node "${gid}" wraps graph "graph-${used}"` : ''}.`); });

  tool('vfx_list_events', 'Event outputs in a graph that a component can start from (vfx_add_component startOn), like the editor\'s Add component → Start choice.', { docId: z.string(), graphId: z.string().optional() }, ({ docId, graphId }) => {
    const d = getDoc(docId), list = eventSources(d, graphId ?? d.rootGraphId);
    return ok(list.map(e => `${e.nodeId}.${e.port}  (${e.label})`).join('\n') || 'No event outputs in this graph.');
  });
  tool('vfx_list_controls', 'Published knobs (document controls) with value, bounds and what they drive.', { docId: z.string() }, ({ docId }) =>
    ok(getDoc(docId).controls.map(c => `${c.id} [${c.section}] ${c.label} = ${JSON.stringify(c.value)}${c.swatch ? ` (colour picker, original ${c.swatch})` : ''} (${c.min ?? '-'}..${c.max ?? '-'} ${c.unit}) -> ${c.bindings.map(b => `${b.nodeId}.${b.parameter}${b.scale ? ' x' + b.scale : ''}`).join(', ')}${c.keys?.length ? ` keys: ${c.keys.map(k => `${k.tick}→${k.value}`).join(', ')}` : ''}`).join('\n') || 'No controls.'));
  tool('vfx_set_control', 'Set a published knob by id or label (document validation enforces its bounds). Colour knobs take {srgb:"#RRGGBB",alpha}; the whole-component Colour knob takes degrees or a "#RRGGBB" colour (turned toward that hue); vector knobs take [x,y,z].', { docId: z.string(), control: z.string(), value: z.union([z.number(), z.boolean(), z.string(), z.array(z.number()), z.object({ srgb: z.string(), alpha: z.number() })]) }, a =>
    mutate(a.docId, d => {
      const c = d.controls.find(x => x.id === a.control) ?? d.controls.filter(x => x.label === a.control).at(-1);
      if (!c) throw new Error(`No control "${a.control}". Use vfx_list_controls.`);
      const before = structuredClone(d);
      // A Colour knob (swatch) also takes a picked colour, like the editor's picker: the wheel turn toward its hue.
      const picked = typeof a.value === 'string' ? a.value : typeof a.value === 'object' && !Array.isArray(a.value) ? a.value.srgb : undefined;
      if (c.swatch && picked !== undefined) {
        if (!/^#[0-9A-Fa-f]{6}$/.test(picked)) throw new Error(`"${c.label}" takes degrees or a #RRGGBB colour.`);
        a.value = hueShiftToward({ srgb: c.swatch, alpha: 1 }, { srgb: picked.toUpperCase(), alpha: 1 });
      }
      c.value = a.value as never;
      // Like the editor: a knob that pushes the effect's end past its duration lengthens it (never shortens).
      const grow = grownDuration(before, d);
      if (grow !== undefined) d.durationTicks = grow;
      return `${c.label} = ${JSON.stringify(a.value)}${grow !== undefined ? ` (effect lengthened to ${grow} ticks so nothing is cut off)` : ''}`;
    }));

  tool('vfx_set_control_keys', 'Animate a number knob over the effect: keys are {tick, value} (ascending whole ticks 0..600, values within the knob bounds); the value between keys is linear, held before the first and after the last. An empty array stops animating (the knob keeps its value at tick 0). Timing knobs (Start at, Burn time, Travel...) cannot be animated.', { docId: z.string(), control: z.string(), keys: z.array(z.object({ tick: z.number().int(), value: z.number() })) }, a =>
    mutate(a.docId, d => {
      const c = d.controls.find(x => x.id === a.control) ?? d.controls.filter(x => x.label === a.control).at(-1);
      if (!c) throw new Error(`No control "${a.control}". Use vfx_list_controls.`);
      if (!canKeyframe(c)) throw new Error(`"${c.label}" cannot be animated: only number knobs that are not timing knobs (Start at, Burn time, Travel...) take keys.`);
      if (a.keys.length === 0) { c.value = controlValueAt(c, 0) as never; delete c.keys; return `${c.label}: no longer animated, held at ${JSON.stringify(c.value)}`; }
      c.keys = a.keys.map(k => ({ tick: k.tick, value: k.value }));
      return `${c.label} animated: ${c.keys.map(k => `${k.tick}→${k.value}`).join(', ')}`;
    }));

  // ---------- graph editing ----------
  tool('vfx_add_node', 'Add a node. Unspecified params use registry defaults. Returns the node id.', {
    docId: z.string(), type: z.string(), id: z.string().regex(ID).optional(), label: z.string().optional(),
    params: z.record(z.string(), z.unknown()).optional(), enabled: z.boolean().optional(), graphId: z.string().optional(),
  }, a => mutate(a.docId, d => {
    const spec = [...registry.values()].find(s => s.type === a.type);
    if (!spec) throw new Error(`Unknown node type "${a.type}". Use vfx_list_node_types.`);
    const g = rootGraph(d, a.graphId);
    let id = a.id ?? `node-${a.type.toLowerCase()}`;
    if (!a.id) for (let i = 2; g.nodes.some(n => n.id === id); i++) id = `node-${a.type.toLowerCase()}-${i}`;
    if (g.nodes.some(n => n.id === id)) throw new Error(`Node id "${id}" already exists.`);
    // A chosen id ("splitFollow") is a better card title than the type when no label is given.
    const node: NodeDefinition = { id, type: spec.type, definitionVersion: spec.definitionVersion, label: a.label ?? a.id ?? spec.type, enabled: a.enabled ?? true, randomStreamId: `rs-${id}`, params: (a.params ?? {}) as Record<string, ParameterValue> };
    g.nodes.push(node);
    const layout = d.editor.graphs[g.id]?.nodes;
    if (layout) layout[id] = { x: 260 * (Object.keys(layout).length % 7), y: 180 * Math.floor(Object.keys(layout).length / 7) + 320 };
    return `Added ${id} (${spec.type}).`;
  }));
  tool('vfx_remove_node', 'Remove a node and every edge touching it. reconnect=true joins its downstream connections to the same-typed upstream source (the editor menu item "Delete and reconnect").', { docId: z.string(), nodeId: z.string(), graphId: z.string().optional(), reconnect: z.boolean().optional() }, a => mutate(a.docId, d => {
    if (a.reconnect) {
      const r = removeAndReconnect(d, rootGraph(d, a.graphId).id, a.nodeId);
      if (!r.ok) throw new Error(r.message);
      Object.assign(d, r.doc);
      return [`Removed ${a.nodeId}; ${r.newIds.length} connection(s) now bypass it.`, ...r.notes].join('\n');
    }
    const g = rootGraph(d, a.graphId);
    if (!g.nodes.some(n => n.id === a.nodeId)) throw new Error(`No node "${a.nodeId}".`);
    g.nodes = g.nodes.filter(n => n.id !== a.nodeId);
    const before = g.edges.length;
    g.edges = g.edges.filter(e => e.source.nodeId !== a.nodeId && e.target.nodeId !== a.nodeId);
    delete d.editor.graphs[g.id]?.nodes[a.nodeId];
    return `Removed ${a.nodeId} and ${before - g.edges.length} edge(s).`;
  }));
  tool('vfx_set_params', 'Merge parameter values into a node (null resets a param to its default); optionally set enabled/label.', {
    docId: z.string(), nodeId: z.string(), params: z.record(z.string(), z.unknown()).optional(), enabled: z.boolean().optional(), label: z.string().optional(), graphId: z.string().optional(),
  }, a => mutate(a.docId, d => {
    const n = rootGraph(d, a.graphId).nodes.find(x => x.id === a.nodeId);
    if (!n) throw new Error(`No node "${a.nodeId}".`);
    for (const [k, v] of Object.entries(a.params ?? {})) { if (v === null) delete n.params[k]; else n.params[k] = v as ParameterValue; }
    if (a.enabled !== undefined) n.enabled = a.enabled;
    if (a.label !== undefined) n.label = a.label;
    return `Updated ${a.nodeId}.`;
  }));
  tool('vfx_connect', 'Connect "nodeId.port" → "nodeId.port" (output to input).', { docId: z.string(), from: z.string(), to: z.string(), graphId: z.string().optional() }, a => mutate(a.docId, d => {
    const split = (s: string) => { const i = s.lastIndexOf('.'); if (i < 1) throw new Error(`Expected "nodeId.port", got "${s}".`); return { nodeId: s.slice(0, i), port: s.slice(i + 1) }; };
    const g = rootGraph(d, a.graphId), source = split(a.from), target = split(a.to);
    const order = g.edges.filter(e => e.target.nodeId === target.nodeId && e.target.port === target.port).length;
    let id = `edge-${source.nodeId}-${target.nodeId}`.replace(/[^A-Za-z0-9_-]/g, '-').slice(0, 60);
    for (let i = 2; g.edges.some(e => e.id === id); i++) id = `${id.replace(/-\d+$/, '')}-${i}`;
    g.edges.push({ id, source, target, order });
    return `Connected ${a.from} -> ${a.to} (${id}).`;
  }));
  tool('vfx_disconnect', 'Remove an edge by id, or every edge from "node.port" to "node.port".', { docId: z.string(), edgeId: z.string().optional(), from: z.string().optional(), to: z.string().optional(), graphId: z.string().optional() }, a => mutate(a.docId, d => {
    const g = rootGraph(d, a.graphId), before = g.edges.length;
    g.edges = g.edges.filter(e => !(a.edgeId ? e.id === a.edgeId : `${e.source.nodeId}.${e.source.port}` === a.from && `${e.target.nodeId}.${e.target.port}` === a.to));
    if (g.edges.length === before) throw new Error('No matching edge.');
    return `Removed ${before - g.edges.length} edge(s).`;
  }));

  // ---------- compile / simulate / listen ----------
  tool('vfx_compile', 'Compile particles, paths (at tick 0) and audio; report diagnostics and a summary. Always run after editing.', { docId: z.string() }, async ({ docId }) => {
    const d = getDoc(docId), out: string[] = [];
    const p = compileParticlePreview(d, { audioHandled: true, ribbonsHandled: true });
    out.push(p.ok ? `particles OK: ${p.value.systems.length} system(s), ${p.value.layers.length} billboard layer(s), ${p.value.trails.length} trail layer(s)` + p.value.systems.map(s => `\n  ${s.id}: shape ${s.descriptor.shape}, ${s.descriptor.bursts.length} burst(s)${s.descriptor.rate ? `, rate ${s.descriptor.rate.perSecond}/s ticks ${s.descriptor.rate.startTick}-${s.descriptor.rate.endTick}` : ''}, ops [${s.descriptor.operators.map(o => o.kind).join(', ')}]`).join('') : `particles FAILED:\n${fmtErrors(p.errors)}`);
    const r = compilePathPreview(d, 0, { audioHandled: true });
    out.push(r.ok ? `paths OK at tick 0: ${r.value.layers.length} ribbon layer(s)` : `paths FAILED:\n${fmtErrors(r.errors)}`);
    { const pr = portabilityReport(d); out.push(`portability: ${pr.approximations.length ? `may need approximation — ${pr.approximations.join('; ')}` : 'all portable intent'}; optional enhancements — ${pr.enhancements.join('; ')}`); }
    const hasAudio = d.graphs.some(g => g.edges.some(e => e.target.nodeId === 'node-output' && e.target.port === 'audio'));
    // Things a still frame cannot prove (A-05 gap): when flashes, camera shakes and lights happen.
    if (p.ok) {
      for (const f of p.value.presentation.flashes) out.push(`screen flash ${f.nodeId}: ticks ${f.tick}-${f.tick + f.durationTicks}, alpha ${f.alpha}, colour ${f.color.srgb}`);
      for (const i of p.value.presentation.impulses) out.push(`camera shake ${i.nodeId}: ticks ${i.tick}-${i.tick + i.durationTicks}, translation ${i.translation} m, rotation ${i.rotation} rad`);
      for (const l of p.value.lights) out.push(`light ${l.nodeId}: ticks ${spansOf(l).map(s => `${s.startTick}-${s.endTick}`).join(', ')}, intensity ${l.intensity}, range ${l.range} m${l.track ? ', moving' : ''}`);
    }
    if (p.ok) for (const f of p.value.followers) out.push(f.pathCount > 1 ? `travel ${f.nodeId}: follows ${f.pathCount} paths (${f.speedMode ? 'speed' : 'duration'} mode), arrivals at ticks ${[...new Set(f.flights.flatMap(start => f.travels.map(t => start + t)))].sort((x, y) => x - y).join(', ')}` : `travel ${f.nodeId}: ${f.lengthMeters.toFixed(2)} m in ${f.travelTicks} ticks = ${(f.lengthMeters / (f.travelTicks / 60)).toFixed(1)} m/s (${f.speedMode ? 'speed' : 'duration'} mode)${f.flights.length > 1 ? `, flown ${f.flights.length} times from ticks ${f.flights.join(', ')}` : ''}`);
    const cut = truncationWarning(d);
    if (cut) out.push(`WARNING: ${cut.message}`);
    if (hasAudio) { const a = compileAudio(d, { samples: await host.loadSounds(soundsUsed(d)) }); out.push(a.ok ? `audio OK: ${a.value.kind}, peak ${a.value.mix.postPeak.toFixed(3)}${a.value.mix.severeLimiting ? ' (SEVERE LIMITING)' : ''}` : `audio FAILED:\n${fmtErrors(a.errors)}`); }
    return ok(out.join('\n'));
  });
  tool('vfx_list_timeline', 'One line per inserted component: its active tick span, Start at knob and length knob (Burn time / Travel ticks). Moving a component = vfx_set_control on its Start at; stretching it = its length control.', { docId: z.string() }, ({ docId }) => {
    const d = getDoc(docId);
    const p = compileParticlePreview(d, { audioHandled: true, ribbonsHandled: true });
    if (!p.ok) return bad(fmtErrors(p.errors));
    const r = compilePathPreview(d, 0, { audioHandled: true });
    if (!r.ok) return bad(fmtErrors(r.errors));
    const lanes = timelineLanes(d, timelineInfo(p.value, r.value).windows);
    const knob = (i: number) => { const c = d.controls[i]!; return `${c.label} = ${JSON.stringify(c.value)} (control ${c.id})`; };
    return ok(lanes.map(l => [`${l.label} [${l.prefix}]: ${l.span ? `ticks ${l.span[0]}-${l.span[1]}` : 'not visible'}`, ...(l.startControl !== undefined ? [knob(l.startControl)] : []), ...(l.lengthControl !== undefined ? [`length: ${knob(l.lengthControl)}`] : [])].join(' | ')).join('\n') || 'No components.');
  });
  tool('vfx_sample_particles', 'Simulate to a tick and report, per particle system, live count, bounding box, mean speed and the first few particles.', { docId: z.string(), tick: z.number().int().min(0), show: z.number().int().min(0).max(50).optional() }, ({ docId, tick, show }) => {
    const p = compileParticlePreview(getDoc(docId), { audioHandled: true, ribbonsHandled: true });
    if (!p.ok) return bad(fmtErrors(p.errors));
    const out: string[] = [];
    for (const s of p.value.systems) {
      const r = sampleParticlesAtTick(s.descriptor, Math.min(tick, s.descriptor.durationTicks));
      if (!r.ok) { out.push(`${s.id}: FAILED\n${fmtErrors(r.errors)}`); continue; }
      const ps = r.value.particles, lo = [Infinity, Infinity, Infinity], hi = [-Infinity, -Infinity, -Infinity];
      let speed = 0;
      for (const q of ps) { for (let i = 0; i < 3; i++) { lo[i] = Math.min(lo[i], q.position[i]); hi[i] = Math.max(hi[i], q.position[i]); } speed += Math.hypot(...q.velocity); }
      const f = (v: number[]) => `[${v.map(x => x.toFixed(2)).join(', ')}]`;
      out.push(`${s.id}: ${ps.length} live, births total ${r.value.totalBirths}` + (ps.length ? `, bbox ${f(lo)}..${f(hi)}, mean speed ${(speed / ps.length).toFixed(2)} m/s` : ''));
      for (const q of ps.slice(0, show ?? 3)) out.push(`  age ${q.ageTicks}/${q.lifetimeTicks} pos ${f(q.position)} vel ${f(q.velocity)} size ${q.size.toFixed(3)}`);
    }
    return ok(out.join('\n') || 'No particle systems.');
  });
  // 10 parity: the editor's asset list "Add to effect".
  tool('vfx_add_asset_component', 'Insert the ready-made component for an imported asset (the editor\'s "Add to effect"), as one Group node: color texture/flipbook → rising sprites; mask → glowing additive sprites; normal → lit rocks using it as a normal map; noise → dissolving puffs using it as the pattern; mesh → a tumbling burst of that model. Import alone never changes the graph.', {
    docId: z.string(), assetId: z.string(),
  }, ({ docId, assetId }) => { let info = ''; const r = mutate(docId, d => {
    const a = d.assets.find(x => x.id === assetId);
    if (!a) throw new Error(`No asset "${assetId}" in this document (vfx_get_document lists assets).`);
    const t = assetComponent(a);
    if (typeof t === 'string') throw new Error(t);
    const x = insertComponent(d, t, undefined, { group: true });
    info = `Added "${t.label}" as Group "${x.groupNodeId}" (knobs: ${t.knobs.map(k => k.label).join(', ')}).`;
    Object.assign(d, x.doc); return '';
  }); return r.isError ? r : ok(info); });
  // 12 parity: Duplicate / Copy / Paste (the editor's Ctrl+D / Ctrl+C / Ctrl+V).
  const applyWhole = (docId: string, label: string, next: EffectDocumentV2) => mutate(docId, d => { Object.assign(d, structuredClone(next)); return label; });
  tool('vfx_duplicate_nodes', 'Duplicate nodes (like the editor Ctrl+D): fresh ids and random streams, internal wiring kept; a Group becomes an independent copy of its component. preservePattern=true keeps the random streams (same sampled pattern, distinct ids), like the editor menu item "Duplicate, same random pattern".', { docId: z.string(), nodeIds: z.array(z.string()).min(1), graphId: z.string().optional(), preservePattern: z.boolean().optional() }, ({ docId, nodeIds, graphId, preservePattern }) => {
    const d = getDoc(docId), r = duplicateSelection(d, graphId ?? d.rootGraphId, nodeIds, { preservePattern });
    return r.ok ? applyWhole(docId, `Duplicated as: ${r.newIds.join(', ')}${r.notes.length ? `\n${r.notes.join('\n')}` : ''}`, r.doc) : bad(r.message);
  });
  tool('vfx_copy_nodes', 'Copy nodes as the editor clipboard JSON (like Ctrl+C); paste it with vfx_paste_nodes into this or another document.', { docId: z.string(), nodeIds: z.array(z.string()).min(1), graphId: z.string().optional() }, ({ docId, nodeIds, graphId }) => {
    const d = getDoc(docId), r = copySelection(d, graphId ?? d.rootGraphId, nodeIds);
    return r.ok ? ok(JSON.stringify(r.value)) : bad(r.message);
  });
  tool('vfx_paste_nodes', 'Paste clipboard JSON from vfx_copy_nodes (or the editor) into a graph (like Ctrl+V); validated, refused rather than partly applied.', { docId: z.string(), json: z.string(), graphId: z.string().optional() }, ({ docId, json, graphId }) => {
    const c = parseClipboard(json);
    if (!c.ok) return bad(c.message);
    const d = getDoc(docId), r = pasteSelection(d, graphId ?? d.rootGraphId, c.value);
    return r.ok ? applyWhole(docId, `Pasted: ${r.newIds.join(', ')}${r.notes.length ? `\n${r.notes.join('\n')}` : ''}`, r.doc) : bad(r.message);
  });
  tool('vfx_remove_asset', 'Remove an imported asset from a document (like the editor Remove). Refused while nodes still use it; the refusal lists them.', { docId: z.string(), assetId: z.string() }, ({ docId, assetId }) => {
    const r = removeAssetPatches(getDoc(docId), assetId);
    if (!r.ok) return bad(`Cannot remove: ${r.message}`);
    return mutate(docId, d => { d.assets = d.assets.filter(x => x.id !== assetId); return `Removed asset ${assetId}.`; });
  });
}
