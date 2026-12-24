// Settings the editor draws that an engine export cannot, so the report names every one (16-PORTABILITY: no silent loss).
import type { ParticlePreviewPlan } from '../graph/toParticles.ts';
import type { LayerAnimation } from '../graph/keyframes.ts';
import type { MeshLayer } from '../graph/particlePlan.ts';
import type { SettingCode, SharedReportItem } from './report.ts';

const NAMES: Record<string, string> = { opacity: 'opacity', emission: 'emission', hueShift: 'colour shift', color: 'colour', colorOverLife: 'colour over life', grade: 'recolour', range: 'light range', intensity: 'light intensity' };
const keyedNames = (a: LayerAnimation | undefined, except: readonly string[]): string[] =>
  [...new Set([...(a?.numbers ?? []), ...(a?.colors ?? [])].map(t => String(t.path[0])))].filter(p => !except.includes(p)).map(p => NAMES[p] ?? p);

/** `keyedOk`: keyframed layer values the exporter does play over time. */
export function lostLooks(plan: ParticlePreviewPlan, keyedOk: { sprites?: readonly string[]; lights?: readonly string[] } = {}): SharedReportItem[] {
  const out: SharedReportItem[] = [];
  const lose = (item: string, message: string, code?: SettingCode, level: 'dropped' | 'approximated' = 'dropped') => out.push({ level, item, message, ...(code ? { code } : {}) });
  const keyed = (item: string, a: LayerAnimation | undefined, ok: readonly string[] = []) => {
    const names = keyedNames(a, ok);
    if (names.includes('opacity')) lose(item, 'Keyframed opacity is exported at its strongest value.', 'opacityKeys', 'approximated');
    const rest = names.filter(n => n !== 'opacity');
    if (rest.length) lose(item, `Keyframed ${rest.join(', ')} ${rest.length > 1 ? 'are' : 'is'} exported at the first key's value.`, undefined, 'approximated');
  };
  for (const l of plan.layers) {
    if (l.depthTest === false) lose(l.nodeId, 'Depth test off (drawn over solid objects) is not exported: walls and props hide it.', 'depthTest');
    if (l.groundFade) lose(l.nodeId, 'The soft fade where a sprite meets the floor is not exported: it cuts off hard there.', 'groundFade');
    if (l.uv) lose(l.nodeId, 'Sprite texture tiling, offset, rotation and scrolling are not exported.');
    if (l.spinOverLife) lose(l.nodeId, 'Spin speed over life is exported as a constant spin.', 'spinOverLife', 'approximated');
    if (l.blend === 'cutout') lose(l.nodeId, 'Cut-out sprites (hard edges) become soft-edged ones.', undefined, 'approximated');
    keyed(l.nodeId, l.animation, keyedOk.sprites);
  }
  for (const t of plan.trails) {
    if (t.depthTest === false) lose(t.nodeId, 'Depth test off (drawn over solid objects) is not exported: walls and props hide it.');
    keyed(t.nodeId, t.animation);
  }
  for (const l of plan.lights) keyed(l.nodeId, l.animation, ['intensity', ...(keyedOk.lights ?? [])]);
  return out;
}

/** Mesh looks no exporter carries (Roblox reports its own in meshBake.ts). `baked`: exported as bodies.ts tracks, which hold more. */
export function lostMeshLooks(meshes: readonly MeshLayer[], baked = false): SharedReportItem[] {
  return meshes.flatMap(m => {
    const s = m.surface, keyed = keyedNames(m.animation, baked ? ['opacity', 'color', 'colorOverLife'] : []), lost = [
      m.rim && 'rim glow', s?.reflection && 'reflection', s?.detail && 'surface grain', !baked && s?.variation && 'colour variation between pieces',
      m.normalMap && 'normal map', m.refraction && 'refraction', !baked && m.faceMode && 'which faces are drawn', m.depthTest === false && 'depth test off', keyed.length && `keyframed ${keyed.join(', ')}`,
    ].filter((x): x is string => typeof x === 'string');
    return lost.length ? [{ level: 'dropped' as const, item: m.nodeId, message: `Mesh look not exported: ${lost.join(', ')}.` }] : [];
  });
}
