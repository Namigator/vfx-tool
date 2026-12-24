// Editor-side Roblox export: a .rbxmx model (ParticleEmitters, Beams, PointLights + the EffectPlayer script) and its
// conversion report. Texture ids come from /work/roblox/asset-ids.json when that file exists (sheet file -> rbxassetid).
import type { EffectDocumentV2 } from '../model/types.ts';
import { documentFileName } from '../model/persistence.ts';
import { importedModels } from './exportTextures.ts';

export async function exportRobloxFiles(d: EffectDocumentV2): Promise<{ blob: Blob; fileName: string; more: { blob: Blob; fileName: string }[]; summary: string }> {
  const [{ robloxEffectFrom }, { writeRbxmx }, { reportMarkdown }, player, { ROBLOX_TEXTURE_IDS }] = await Promise.all([
    import('../export/roblox/fromPlan.ts'), import('../export/roblox/rbxmx.ts'), import('../export/roblox/report.ts'), import('../export/roblox/EffectPlayer.luau?raw'), import('../export/roblox/assets.ts'),
  ]);
  const r = robloxEffectFrom(d, await importedModels(d));
  if (!r.ok) throw new Error(`Roblox export failed: ${r.message}`);
  const assetIds: Record<string, string> = await fetch('/work/roblox/asset-ids.json', { cache: 'no-store' }).then(x => (x.ok ? x.json() : {})).catch(() => ({}));
  const base = documentFileName(d).replace(/\.vfx\.json$/, '');
  const file = (text: string, type: string) => new Blob([text], { type });
  const e = r.value, left = e.report.filter(x => x.level === 'dropped').length, missing = e.textures.filter(t => !assetIds[t] && !ROBLOX_TEXTURE_IDS[t]).length;
  return {
    blob: file(writeRbxmx(r.value, { assetIds, playerSource: player.default }), 'application/xml'), fileName: `${base}.rbxmx`,
    more: [{ blob: file(reportMarkdown(r.value, assetIds), 'text/markdown'), fileName: `${base}.roblox-report.md` }],
    summary: `Roblox export: ${e.emitters.length} emitters, ${e.beams.length} beam layers, ${e.lights.length} lights. ${left} feature(s) left out${missing ? `, ${missing} texture(s) not uploaded yet` : ''} - see the report file.`,
  };
}
