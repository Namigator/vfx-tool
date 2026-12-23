// Godot shader for sprites StandardMaterial3D draws wrongly: it plays a sheet's cells only on camera billboards, so a
// velocity-stretched or flat quad showed the WHOLE sheet on every particle. 'velocity' repeats the editor's billboard
// (render/previewShaders.ts VERTEX): the quad turns to the camera, runs along the motion, and becomes an upright round
// puff when seen end-on. 'flat' keeps the particle's own orientation. Output: shader code; the caller sets `tex`.
export type SpriteShaderOptions = {
  facing: 'velocity' | 'flat';
  additive: boolean;
  /** Times longer than wide, along the motion; pivot 0 = the particle sits at the tail, 1 = at the tip. */
  stretch: number; pivot: number;
  columns: number; rows: number; loop: boolean;
  /** Linear colour gain, 1 + emission. */
  gain: number;
  textured: boolean; depthTest: boolean;
  /** Fade near surfaces behind the sprite, metres (0 = off). */
  fadeMetres: number;
};

const f = (x: number) => { const r = Math.round(x * 10000) / 10000; return Number.isInteger(r) ? `${r}.0` : String(r); };

const VELOCITY_VERTEX = (o: SpriteShaderOptions) => `
  // Align Y puts the velocity direction in the particle's Y axis; its length is the particle's size.
  float size = length(MODEL_MATRIX[1].xyz);
  vec3 v = (VIEW_MATRIX * vec4(MODEL_MATRIX[1].xyz / max(size, 0.000001), 0.0)).xyz;
  float w = smoothstep(0.25, 0.7, length(v.xy));
  vec2 up = mix(vec2(0.0, 1.0), dot(v.xy, v.xy) > 0.0000000001 ? normalize(v.xy) : vec2(0.0, 1.0), w);
  up = dot(up, up) < 0.00000001 ? normalize(v.xy) : normalize(up);
  vec2 p = vec2(VERTEX.x, (VERTEX.y + ${f(0.5 - o.pivot)}) * mix(1.0, ${f(o.stretch)}, w)) * size;
  VERTEX = (VIEW_MATRIX * vec4(MODEL_MATRIX[3].xyz, 1.0)).xyz + vec3(vec2(up.y, -up.x) * p.x + up * p.y, 0.0);
  NORMAL = vec3(0.0, 0.0, 1.0);`;

export function spriteShader(o: SpriteShaderOptions): string {
  const modes = ['unshaded', 'cull_disabled', 'shadows_disabled', o.additive ? 'blend_add' : 'blend_mix', ...(o.facing === 'velocity' ? ['skip_vertex_transform'] : []), ...(o.depthTest ? [] : ['depth_test_disabled'])];
  const cells = o.columns * o.rows;
  return `shader_type spatial;
render_mode ${modes.join(', ')};
${o.textured ? 'uniform sampler2D tex : source_color, filter_linear_mipmap, repeat_disable;\n' : ''}${o.fadeMetres > 0 ? 'uniform sampler2D depth_texture : hint_depth_texture, repeat_disable, filter_nearest;\n' : ''}varying flat vec2 cell;
vec3 to_linear(vec3 c) { return mix(c / 12.92, pow((c + 0.055) / 1.055, vec3(2.4)), step(vec3(0.04045), c)); }
void vertex() {
  float frame = floor(INSTANCE_CUSTOM.z * ${f(cells)} + 0.0001);
  frame = ${o.loop ? `mod(frame, ${f(cells)})` : `clamp(frame, 0.0, ${f(cells - 1)})`};
  cell = vec2(mod(frame, ${f(o.columns)}), floor(frame / ${f(o.columns)}));${o.facing === 'velocity' ? VELOCITY_VERTEX(o) : ''}
}
void fragment() {
  vec4 t = vec4(1.0);${o.textured ? `
  vec2 grid = vec2(${f(o.columns)}, ${f(o.rows)}), inset = 0.5 * grid / vec2(textureSize(tex, 0));
  t = texture(tex, (cell + clamp(UV, inset, 1.0 - inset)) / grid);` : ''}
  ALBEDO = t.rgb * to_linear(COLOR.rgb) * ${f(o.gain)};
  ALPHA = t.a * COLOR.a;${o.fadeMetres > 0 ? `
  float depth = textureLod(depth_texture, SCREEN_UV, 0.0).r;
#if CURRENT_RENDERER == RENDERER_COMPATIBILITY
  vec4 behind = INV_PROJECTION_MATRIX * vec4(vec3(SCREEN_UV, depth) * 2.0 - 1.0, 1.0);
#else
  vec4 behind = INV_PROJECTION_MATRIX * vec4(SCREEN_UV * 2.0 - 1.0, depth, 1.0);
#endif
  ALPHA *= smoothstep(0.0, ${f(o.fadeMetres)}, VERTEX.z - behind.z / behind.w);` : ''}
}`;
}
