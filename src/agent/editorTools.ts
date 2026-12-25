// The tools an outside AI app gets on the effect open in this editor tab (docs/connect-ai.md). Same names and behaviour
// as the project server's tools (mcp/server.ts), minus the document id: there is one effect, the one on screen.
// Node can load this file too: the helper's build lists the tools from it. Anything that needs a browser is in
// editorWork.ts, loaded by the first call that needs it.
import { z } from 'zod';
import type { EffectDocumentV2 } from '../model/types.ts';
import type { UserComponent } from '../graph/userComponents.ts';
import { validateDocument } from '../model/document.ts';
import { createRegistry } from '../graph/registry.ts';
import { createBlankDocument } from '../graph/fixtures.ts';
import { insertComponent } from '../graph/components.ts';
import { MEDIA_FORMATS, type MediaFormat } from '../export/media/layout.ts';
import { attachMesh, attachTexture } from './attachAsset.ts';
import { bad, fmtErrors, ok, registerDocumentTools, type Result, type Tool } from './documentTools.ts';
import type { FileIn, FileOut, ToolInfo } from './protocol.ts';

/** What the tools need from the editor. */
export type EditorHost = {
  document(): EffectDocumentV2;
  /** Commits one undoable edit. Returns why it was refused, or ''. */
  edit(label: string, next: EffectDocumentV2): string;
  /** Shows another effect; a non-empty one on screen goes to Projects first. Returns what happened to it. */
  open(next: EffectDocumentV2): string;
  undo(): boolean;
  redo(): boolean;
  projects(): { name: string; savedAt: string; text: string }[];
  userComponents: { list(): UserComponent[]; save(c: UserComponent): void; remove(id: string): void };
};

export type EditorResult = Result & { files?: FileOut[] };
type Entry = ToolInfo & { schema: z.ZodObject; run: (args: never, file?: FileIn) => EditorResult | Promise<EditorResult> };
type FileUse = Pick<ToolInfo, 'reads' | 'saves'>;

const vec3 = z.tuple([z.number(), z.number(), z.number()]);
const camera = z.object({ position: vec3, target: vec3, fov: z.number().min(5).max(120).optional() }).optional().describe('Explicit camera pose; default is an automatic fit of the whole effect.');
const orbit = z.object({ yaw: z.number(), pitch: z.number(), distance: z.number().min(0.2).max(5).optional() }).optional().describe('Keep the automatic framing but look from another side (yaw/pitch degrees, distance multiplier); ignored with camera.');
const look = { glow: z.boolean().optional(), background: z.enum(['dark', 'light']).optional(), solo: z.array(z.string()).optional().describe('Show only these nodes or components (Group nodes).'), orbit, camera };

export function createEditorTools(host: EditorHost): { list: ToolInfo[]; call(name: string, args: unknown, file?: FileIn): Promise<EditorResult> } {
  const registry = createRegistry(), entries = new Map<string, Entry>(), work = () => import('./editorWork.ts');

  const add = <S extends z.ZodRawShape>(name: string, description: string, shape: S, run: (a: z.infer<z.ZodObject<S>>, file?: FileIn) => EditorResult | Promise<EditorResult>, use: FileUse = {}) => {
    const { docId: _one, ...rest } = shape as unknown as Record<string, z.ZodType>;
    const schema = z.object(rest), { $schema: _meta, ...inputSchema } = z.toJSONSchema(schema, { io: 'input' });
    entries.set(name, { name, description, inputSchema, schema, run: run as Entry['run'], ...use });
  };
  const current = () => host.document();
  const mutate = (_id: string, fn: (d: EffectDocumentV2) => string): Result => {
    const next = structuredClone(current()), message = fn(next), v = validateDocument(next, { registry });
    if (!v.ok) return bad(`Rejected (effect unchanged):\n${fmtErrors(v.errors)}`);
    const refused = host.edit(message.split('\n')[0].slice(0, 80) || 'Edit', v.value);
    return refused ? bad(refused) : ok(message);
  };
  const openText = (text: string, from: string): Result => {
    const raw = JSON.parse(text) as { schemaVersion?: unknown; format?: unknown };
    if (raw?.schemaVersion === 1 || raw?.format === 'vfx-studio-bundle') return bad(`${from} was made with the old editor. The user can bring it in with "Import old…" in the top bar.`);
    const v = validateDocument(raw, { registry });
    if (!v.ok) return bad(`${from} is not a valid effect:\n${fmtErrors(v.errors)}`);
    return ok(`Opened "${v.value.name}". ${host.open(v.value)}`.trim());
  };

  registerDocumentTools(add as Tool, {
    registry, mutate, getDoc: current, userComponents: host.userComponents,
    guide: async q => (await work()).guide(q),
    loadSounds: async ids => (await work()).loadSounds(ids),
  });

  // ---------- which effect is open ----------
  add('vfx_new_document', 'Start a new effect in the editor: blank, or a preset (component = an id from vfx_list_components, inserted as one Group with its knobs). The effect that was open is kept in the user\'s Projects.', {
    component: z.string().optional(), name: z.string().optional(),
  }, ({ component, name }) => {
    let d = createBlankDocument();
    if (component) d = { ...insertComponent(d, component, undefined, { group: true }).doc, name: component };
    if (name) d.name = name;
    const v = validateDocument(d, { registry });
    if (!v.ok) return bad(fmtErrors(v.errors));
    return ok(`Opened a new effect "${v.value.name}"${component ? ` from ${component}` : ''}. ${host.open(v.value)}`.trim());
  });
  add('vfx_list_documents', 'The effects saved in the user\'s Projects in this browser, newest first. Open one with vfx_open_document { project }.', {}, () =>
    ok([`open now: ${current().name}`, ...host.projects().map(p => `${p.name} (saved ${p.savedAt})`)].join('\n')));
  add('vfx_open_document', 'Open an effect: { project: name } from vfx_list_documents, or { path } to a .vfx.json or .vfxpack file on this computer. The effect that was open is kept in Projects.', {
    project: z.string().optional(), path: z.string().optional().describe('Absolute path of the file.'),
  }, async ({ project }, file) => {
    if (project) {
      const p = host.projects().find(x => x.name === project);
      return p ? openText(p.text, `Project "${project}"`) : bad(`No project "${project}". Use vfx_list_documents.`);
    }
    if (!file) return bad('Give project or path.');
    if (!/\.vfxpack$/i.test(file.name)) return openText(new TextDecoder().decode((await work()).bytesOf(file)), file.name);
    const { doc, notes } = await (await work()).openPack(file);
    return ok(`Opened "${doc.name}". ${host.open(doc)}\n${notes.join('\n')}`);
  }, { reads: 'path' });
  add('vfx_save_document', 'Save the effect as a .vfx.json file on this computer (recipe only; vfx_export_pack includes imported files).', {}, async () => (await work()).saveJson(current()), { saves: 'effects' });
  add('vfx_undo', 'Undo the last change (the same history as the editor\'s Undo button, so it can also undo the user\'s own last edit).', {}, () => (host.undo() ? ok('Undone.') : bad('Nothing to undo.')));
  add('vfx_redo', 'Redo the last undone change.', {}, () => (host.redo() ? ok('Redone.') : bad('Nothing to redo.')));

  // ---------- look ----------
  add('vfx_render_frames', 'Render the effect at the given ticks (60 per second) and return the images. Look at them before saying anything about how the effect looks. glow:false shows the raw shapes.', {
    ticks: z.array(z.number().int().min(0)).min(1).max(8), width: z.number().int().min(160).max(1920).optional(), height: z.number().int().min(120).max(1080).optional(), ...look,
  }, async a => (await work()).frames(current(), a));
  add('vfx_contact_sheet', 'Render frames at evenly spaced ticks (or the given ticks) and return them as ONE image, a timeline strip. The quickest way to judge an effect.', {
    count: z.number().int().min(2).max(16).optional(), ticks: z.array(z.number().int().min(0)).min(2).max(16).optional(), columns: z.number().int().min(1).max(8).optional(), ...look,
  }, async a => (await work()).contactSheet(current(), a));

  // ---------- files in ----------
  add('vfx_import_texture', 'Import a PNG, JPEG or static WebP from this computer as a texture or flipbook (up to 16 MiB, 4096 px; grid 1..16). materialId also puts it on that Material: color/mask as its picture, normal as normal map, noise as dissolve pattern. Returns the asset id for vfx_add_asset_component.', {
    path: z.string().describe('Absolute path of the image.'), role: z.enum(['color', 'mask', 'normal', 'noise']).optional(), rows: z.number().int().min(1).max(16).optional(), columns: z.number().int().min(1).max(16).optional(), materialId: z.string().optional(),
  }, async ({ role, rows = 1, columns = 1, materialId }, file) => {
    const asset = await (await work()).storeTexture(file!, role ?? 'color', rows * columns > 1 ? { rows, columns } : undefined);
    return mutate('', d => attachTexture(d, asset, materialId));
  }, { reads: 'path' });
  add('vfx_import_mesh', 'Import a self-contained .glb from this computer (up to 20 MiB, 50k triangles, no animation, cameras or lights). rendererId also sets it on that MeshRenderer or PropMesh with its own colours. Fitted to about 1 m.', {
    path: z.string().describe('Absolute path of the .glb.'), rendererId: z.string().optional(), importScale: z.number().positive().max(1000).optional(),
  }, async ({ rendererId, importScale }, file) => {
    const { asset, triangles } = await (await work()).storeMesh(file!, importScale ?? 1);
    return mutate('', d => attachMesh(d, asset, triangles, rendererId));
  }, { reads: 'path' });

  // ---------- files out ----------
  const engines = [
    ['roblox', 'Export for Roblox: a .rbxmx model with its player script, and a report of what was approximated or left out. In game: EffectPlayer.play(model, nil, {source, target, speed, scale}).'],
    ['godot', 'Export for Godot 4: a folder with a .tscn scene, textures, README and report. Copy it to res://vfx_studio/<name>/ and instance the scene.'],
    ['unity', 'Export for Unity 6: a folder with effect.unity.json, textures, README and report. The README says how to import it.'],
    ['unreal', 'Export for Unreal Engine (Niagara): a folder with effect.json, textures, README and report. The README says how to import it with the VfxStudioImporter plugin.'],
    ['pack', 'Export a portable .vfxpack: the effect plus its imported files, to reopen here or on another computer.'],
  ] as const;
  for (const [kind, description] of engines) add(`vfx_export_${kind}`, `${description} Read vfx_guide topic "export" first.`, {}, async () => (await work()).exportEffect(kind, current()), { saves: kind });
  add('vfx_export_media', 'Render the effect to a sprite sheet (PNG + JSON), PNG sequence, GIF, MP4 or WebM and return a preview picture. Sheets and sequences are transparent by default, GIF and video dark. Long exports run several times faster while the editor tab is visible.', {
    format: z.enum(MEDIA_FORMATS as unknown as [MediaFormat, ...MediaFormat[]]),
    size: z.number().int().min(16).max(4096).optional().describe('Square frame size in pixels (default 256; 512 suits video).'),
    width: z.number().int().min(16).max(4096).optional(), height: z.number().int().min(16).max(4096).optional(),
    fps: z.number().min(1).max(120).optional(), startTick: z.number().int().min(0).optional(), endTick: z.number().int().min(1).optional(),
    columns: z.number().int().min(1).max(64).optional(), background: z.enum(['transparent', 'dark', 'light']).optional(), glow: z.boolean().optional(), loop: z.boolean().optional(), orbit, camera,
  }, async a => (await work()).exportMedia(current(), a), { saves: 'media' });

  return {
    list: [...entries.values()].map(({ name, description, inputSchema, reads, saves }) => ({ name, description, inputSchema, ...(reads ? { reads } : {}), ...(saves ? { saves } : {}) })),
    async call(name, args, file) {
      const t = entries.get(name);
      if (!t) return bad(`This version of VFX Studio has no tool "${name}".`);
      const parsed = t.schema.safeParse(args ?? {});
      if (!parsed.success) return bad(`Wrong arguments for ${name}:\n${z.prettifyError(parsed.error)}`);
      try { return await t.run(parsed.data as never, file); } catch (e) { return bad(e instanceof Error ? e.message : String(e)); }
    },
  };
}
