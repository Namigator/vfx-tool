// Material node → the look fields of a layer. In: a Material (or a PointLight, for the colour grade).
import type { ColorValue, GradientValue } from '../../model/types.ts';
import type { SpriteSheet } from '../../assets/spriteLibrary.ts';
import type { ExpandedNode } from '../expand.ts';
import { dataTextureFile, isTexturedTemplate, MATERIAL_TEMPLATE_IDS, materialSheet, templateLitsMeshes } from '../materialSprite.ts';
import type { MeshLayer, ParticlePreviewLayer } from '../particlePlan.ts';
import { applyGrade, gradeGradient, gradeOf, gradeOfRendered, hueRotate, multiplyColors, type ColorGrade } from '../recolor.ts';
import type { GraphContext } from './graphContext.ts';

/** The enabled Material a renderer must have. */
export function requiredMaterial(c: GraphContext, rendererId: string): ExpandedNode {
  const m = c.only(rendererId, 'material');
  if (!m || m.node.type !== 'Material' || !m.effectiveEnabled) return c.fail('MISSING_REFERENCE', `Required input "material" of "${rendererId}" needs an enabled Material (a disabled Material acts absent).`, rendererId);
  return m;
}

export const isTextured = (c: GraphContext, m: ExpandedNode) => isTexturedTemplate(c.param(m, 'template'), m.node.params);

/** The sheet a textured material draws; undefined for the procedural soft shape. */
export function sheetOf(c: GraphContext, m: ExpandedNode): SpriteSheet | undefined {
  if (!isTextured(c, m)) {
    const template = c.param(m, 'template');
    if (!(MATERIAL_TEMPLATE_IDS as readonly unknown[]).includes(template)) c.report('INVALID_VALUE', `Material template "${String(template)}" is not supported.`, m.node.id, 'template');
    return undefined;
  }
  const r = materialSheet(c.doc, c.param(m, 'sprite'), c.param(m, 'textureAsset'));
  if ('sheet' in r) return r.sheet;
  c.report('MISSING_REFERENCE', r.error, m.node.id, r.field);
  return undefined;
}

/** Per-part colour (recolorFrom → recolorTo). A textured material grades from what renders: its tint × the sheet's average colour. */
export function gradeFor(c: GraphContext, n: ExpandedNode): ColorGrade | undefined {
  const from = c.param(n, 'recolorFrom') as ColorValue, to = c.param(n, 'recolorTo') as ColorValue;
  if (n.node.type !== 'Material' || !isTextured(c, n)) return gradeOf(from, to);
  const r = materialSheet(c.doc, c.param(n, 'sprite'), c.param(n, 'textureAsset'));
  return gradeOfRendered(from, to, 'sheet' in r ? r.sheet.meanColor : undefined);
}

/** A colour with the node's own grade and Colour shift baked in, for what the shaders do not recolour (meshes, lights). */
export const bakedColor = (c: GraphContext, n: ExpandedNode, color: ColorValue): ColorValue => hueRotate(applyGrade(color, gradeFor(c, n)), c.num(n, 'hueShift'));

export function bakedGradient(c: GraphContext, n: ExpandedNode, g: GradientValue): GradientValue {
  const degrees = c.num(n, 'hueShift'), graded = gradeGradient(structuredClone(g), gradeFor(c, n));
  return degrees ? { ...graded, stops: graded.stops.map(s => ({ ...s, color: hueRotate(s.color, degrees) })) } : graded;
}

/** 09 depth test off is stored only when set. */
const depthTest = (c: GraphContext, m: ExpandedNode): { depthTest?: false } => (c.param(m, 'depthTest') === false ? { depthTest: false } : {});

/** What sprites and trails share; `base` is the particles' own colour. The shaders apply the grade and Colour shift. */
export function inkOf(c: GraphContext, m: ExpandedNode, base?: ColorValue) {
  const tint = c.param(m, 'tint') as ColorValue, grade = gradeFor(c, m);
  return {
    color: base ? multiplyColors(base, tint) : tint, hueShift: c.num(m, 'hueShift'), ...(grade ? { grade } : {}), ...depthTest(c, m),
    opacity: c.num(m, 'opacity'), emission: c.num(m, 'emission'), blend: c.param(m, 'blend') as ParticlePreviewLayer['blend'], alphaCutoff: c.num(m, 'alphaCutoff'),
  };
}

/** 09 dissolve, UV and rim settings of a sprite, each present only when it does something. */
export function spriteOps(c: GraphContext, m: ExpandedNode): Pick<ParticlePreviewLayer, 'dissolve' | 'noiseTexture' | 'uv' | 'rim'> {
  const num = (id: string) => c.num(m, id), pair = (id: string) => { const v = c.param(m, id) as number[]; return [v[0], v[1]] as [number, number]; };
  const out: Pick<ParticlePreviewLayer, 'dissolve' | 'noiseTexture' | 'uv'> = {};
  if (num('dissolve') > 0) {
    out.dissolve = { amount: num('dissolve'), start: num('dissolveStart'), softness: num('dissolveSoftness'), edge: num('dissolveEdge'), edgeColor: c.param(m, 'dissolveEdgeColor') as ColorValue };
    const file = dataFile(c, m, 'noiseAsset', 'noise');
    if (file) out.noiseTexture = file;
  }
  const uv = { tiling: pair('uvTiling'), offset: pair('uvOffset'), rotation: num('uvRotation'), scroll: pair('uvScroll') };
  if (uv.rotation !== 0 || uv.tiling.some(v => v !== 1) || [...uv.offset, ...uv.scroll].some(v => v !== 0)) out.uv = uv;
  return { ...out, ...rimOf(c, m) };
}

function rimOf(c: GraphContext, m: ExpandedNode): Pick<ParticlePreviewLayer, 'rim'> {
  return c.num(m, 'rim') > 0 ? { rim: { strength: c.num(m, 'rim'), color: structuredClone(c.param(m, 'rimColor') as ColorValue), power: c.num(m, 'rimPower') } } : {};
}

function dataFile(c: GraphContext, m: ExpandedNode, param: 'noiseAsset' | 'normalAsset', role: 'noise' | 'normal'): string | undefined {
  const r = dataTextureFile(c.doc, c.param(m, param), role);
  if (r && 'error' in r) c.report('MISSING_REFERENCE', r.error, m.node.id, param);
  return r && 'file' in r ? r.file : undefined;
}

/** The look of a mesh: colours baked, PBR fields, 09 faces and refraction (an enhancement, lit meshes only). */
export function meshMaterial(c: GraphContext, m: ExpandedNode, renderer: ExpandedNode, base?: ColorValue) {
  const num = (id: string) => c.num(m, id), faces = c.param(m, 'faceMode'), tint = c.param(m, 'tint') as ColorValue, normalMap = dataFile(c, m, 'normalAsset', 'normal');
  return {
    color: bakedColor(c, m, base ? multiplyColors(base, tint) : tint),
    opacity: num('opacity'), emission: num('emission'), blend: c.param(m, 'blend') as MeshLayer['blend'],
    lit: c.param(renderer, 'lit') === true || templateLitsMeshes(c.param(m, 'template')), roughness: num('roughness'), metalness: num('metalness'),
    surface: { reflection: num('reflection'), detail: num('surfaceDetail'), detailScale: num('detailScale'), variation: num('colorVariation') },
    ...rimOf(c, m), ...depthTest(c, m), ...(faces === 'back' || faces === 'double' ? { faceMode: faces as 'back' | 'double' } : {}),
    ...(num('refraction') > 0 ? { refraction: num('refraction') } : {}), ...(normalMap ? { normalMap } : {}),
  };
}
