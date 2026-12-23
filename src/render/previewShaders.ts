// GLSL of the preview: billboards, ribbons/trails, and the surface detail patched into lit meshes.

/** Object-space value-noise fBm (3 octaves) for 09 surface detail; it stays fixed on each piece as it tumbles. */
export const DETAIL_GLSL = /* glsl */ `
float vfxHash(vec3 p) { p = fract(p * 0.3183099 + 0.1); p *= 17.0; return fract(p.x * p.y * p.z * (p.x + p.y + p.z)); }
float vfxNoise(vec3 x) {
  vec3 i = floor(x), f = fract(x); f = f * f * (3.0 - 2.0 * f);
  return mix(mix(mix(vfxHash(i), vfxHash(i + vec3(1,0,0)), f.x), mix(vfxHash(i + vec3(0,1,0)), vfxHash(i + vec3(1,1,0)), f.x), f.y),
             mix(mix(vfxHash(i + vec3(0,0,1)), vfxHash(i + vec3(1,0,1)), f.x), mix(vfxHash(i + vec3(0,1,1)), vfxHash(i + vec3(1,1,1)), f.x), f.y), f.z);
}
float vfxFbm(vec3 p) { return 0.55 * vfxNoise(p) + 0.3 * vfxNoise(p * 2.13 + 7.1) + 0.15 * vfxNoise(p * 4.37 + 3.3); }
vec3 vfxPerturb(vec3 surfPos, vec3 surfNorm, vec2 dHdxy, float faceDir) {
  vec3 sx = normalize(dFdx(surfPos)), sy = normalize(dFdy(surfPos));
  vec3 r1 = cross(sy, surfNorm), r2 = cross(surfNorm, sx);
  float det = dot(sx, r1) * faceDir;
  return normalize(abs(det) * surfNorm - sign(det) * (dHdxy.x * r1 + dHdxy.y * r2));
}`;

export const VERTEX = /* glsl */ `
attribute float lifeOpacity;
attribute vec3 lifeColor;
attribute float spinAngle;
attribute vec3 worldVelocity;
attribute float cell;
attribute vec2 cellMix;
attribute vec2 lifeSeed;
varying vec2 vCellNext;
varying float vCellBlend;
varying vec2 vLifeSeed;
uniform vec2 uGrid;
uniform vec2 uInset;
varying vec2 vCell;
uniform float uAlign;
uniform vec3 uAxisU;
uniform vec3 uAxisV;
uniform float uStretch;
uniform float uPivot;
varying vec2 vUv;
varying float vLifeOpacity;
varying vec3 vLifeColor;
varying float vWorldY;
void main() {
  vUv = uv;
  vLifeOpacity = lifeOpacity;
  vLifeColor = lifeColor;
  vLifeSeed = lifeSeed;
  // Atlas cell (row 0 = top of the image; textures are flipY) with a half-texel inset against bleeding.
  float col = mod(cell, uGrid.x), row = floor(cell / uGrid.x);
  vCell = vec2(col, uGrid.y - 1.0 - row); // Atlas cell origin in cells; the fragment adds the (UV-op) position inside it.
  // 09 flipbook crossfade: the next cell and the blend toward it (blend 0 = no crossfade).
  float ncol = mod(cellMix.x, uGrid.x), nrow = floor(cellMix.x / uGrid.x);
  vCellNext = vec2(ncol, uGrid.y - 1.0 - nrow);
  vCellBlend = cellMix.y;
  // Instance matrix carries translation (column 3) and uniform size (column 0.x); quad faces the camera.
  vec4 mv = modelViewMatrix * vec4(instanceMatrix[3].xyz, 1.0);
  // Local quad: pivot shifts the particle along +Y (0 trailing end, 1 leading tip), then stretch along +Y.
  float stretch = uStretch;
  float ang = spinAngle;
  if (uAlign > 0.5 && uAlign < 1.5) {
    vec3 vv = (modelViewMatrix * vec4(worldVelocity, 0.0)).xyz;
    // Seen along its velocity (a jet flying toward/away from the camera) the screen direction is short and
    // unstable: sprites splayed into a spiky star and flipped between frames (user 2026-09-29). Fade the alignment
    // and the stretch out as the velocity turns toward the view axis, so end-on they become upright round puffs.
    float along = length(vv) > 1e-5 ? length(vv.xy) / length(vv) : 0.0;
    float w = smoothstep(0.25, 0.7, along);
    vec2 dir = dot(vv.xy, vv.xy) > 1e-10 ? normalize(vv.xy) : vec2(0.0, 1.0);
    // Blend directions (not angles, which wrap at ±pi): upright (0,1) end-on, the screen velocity side-on.
    vec2 b = mix(vec2(0.0, 1.0), dir, w);
    if (dot(b, b) < 1e-8) b = dir;
    ang = atan(b.y, b.x) - 1.5707963;
    stretch = mix(1.0, uStretch, w);
  }
  vec2 p = vec2(position.x, (position.y + 0.5 - uPivot) * stretch);
  float c = cos(ang), s = sin(ang);
  vec2 r = vec2(c * p.x - s * p.y, s * p.x + c * p.y) * instanceMatrix[0][0];
  vec3 centre = (modelMatrix * vec4(instanceMatrix[3].xyz, 1.0)).xyz;
  if (uAlign > 1.5) { mv.xyz += (modelViewMatrix * vec4(uAxisU * r.x + uAxisV * r.y, 0.0)).xyz; vWorldY = centre.y + (uAxisU * r.x + uAxisV * r.y).y; } // Quad in the world plane.
  else { mv.xy += r; vWorldY = centre.y + (vec3(r, 0.0) * mat3(viewMatrix)).y; } // View-space offset back to world (orthonormal view).
  gl_Position = projectionMatrix * mv;
}`;

export const FRAGMENT = /* glsl */ `
uniform float uHue;
uniform float uDim;
uniform vec4 uGrade;
uniform float uGradeMode;
// Per-part colour (recolor.ts applyGrade): HSV grade in sRGB. Mode 0 off, 1 relative hue, 2 absolute hue.
vec3 vfxGrade(vec3 lin) {
  if (uGradeMode < 0.5) return lin;
  vec3 c = pow(max(lin, vec3(0.0)), vec3(1.0 / 2.2));
  vec4 K = vec4(0.0, -1.0 / 3.0, 2.0 / 3.0, -1.0);
  vec4 p = mix(vec4(c.bg, K.wz), vec4(c.gb, K.xy), step(c.b, c.g));
  vec4 q = mix(vec4(p.xyw, c.r), vec4(c.r, p.yzx), step(p.x, c.r));
  float d = q.x - min(q.w, q.y), e = 1.0e-10;
  vec3 h = vec3(abs(q.z + (q.w - q.y) / (6.0 * d + e)), d / (q.x + e), q.x);
  h.x = uGradeMode > 1.5 ? uGrade.x : fract(h.x + uGrade.x + 1.0);
  h.y = clamp(h.y * uGrade.y + uGrade.z, 0.0, 1.0);
  h.z *= uGrade.w;
  vec3 rgb = h.z * mix(vec3(1.0), clamp(abs(fract(h.xxx + vec3(1.0, 2.0 / 3.0, 1.0 / 3.0)) * 6.0 - 3.0) - 1.0, 0.0, 1.0), h.y);
  return pow(rgb, vec3(2.2));
}
// Colour shift: CSS hue-rotate matrix (same as hueRotate in toParticles), luminance-preserving.
vec3 vfxHue(vec3 c, float r) {
  if (r == 0.0) return c;
  float a = cos(r), b = sin(r);
  return max(vec3(0.0), vec3(
    dot(c, vec3(0.213 + 0.787 * a - 0.213 * b, 0.715 - 0.715 * a - 0.715 * b, 0.072 - 0.072 * a + 0.928 * b)),
    dot(c, vec3(0.213 - 0.213 * a + 0.143 * b, 0.715 + 0.285 * a + 0.140 * b, 0.072 - 0.072 * a - 0.283 * b)),
    dot(c, vec3(0.213 - 0.213 * a - 0.787 * b, 0.715 - 0.715 * a + 0.715 * b, 0.072 + 0.928 * a + 0.072 * b))));
}
uniform vec3 uColor;
uniform float uAlpha;
uniform float uEmission;
uniform float uCutoff;
uniform float uCutout;
varying vec2 vUv;
varying float vLifeOpacity;
varying vec3 vLifeColor;
varying vec2 vCell;
varying vec2 vCellNext;
varying float vCellBlend;
uniform vec2 uGrid;
uniform vec2 uInset;
uniform sampler2D uTex;
uniform float uUseTex;
uniform float uUvOps;
uniform vec4 uUvTileOffset; // tiling xy, offset zw
uniform vec3 uUvRotScroll; // rotation, scroll xy (UV/s)
uniform float uTime;
uniform vec3 uRim; // strength, power, unused
uniform vec3 uRimColor;
uniform float uGroundFade;
varying float vWorldY;
varying vec2 vLifeSeed;
uniform float uDissolve;
uniform vec4 uDissolveShape; // start, softness, edge width, unused
uniform vec3 uDissolveEdgeColor;
uniform sampler2D uDissolveTex;
void main() {
  vec4 t = vec4(1.0);
  float mask;
  if (uUseTex > 0.5) {
    if (uUvOps > 0.5) {
      // 09 UV ops: rotate about the centre, tile, offset, scroll; wrap inside this particle's atlas cell.
      // Gradients come from the unwrapped coordinate so the fract() seam does not pick a tiny mip level.
      vec2 q = vUv - 0.5;
      float c = cos(uUvRotScroll.x), s = sin(uUvRotScroll.x);
      vec2 g = vec2(c * q.x - s * q.y, s * q.x + c * q.y) * uUvTileOffset.xy + 0.5 + uUvTileOffset.zw + uUvRotScroll.yz * uTime;
      vec2 cu = clamp(fract(g), uInset, 1.0 - uInset);
      t = textureGrad(uTex, (vCell + cu) / uGrid, dFdx(g) / uGrid, dFdy(g) / uGrid);
      if (vCellBlend > 0.0) t = mix(t, textureGrad(uTex, (vCellNext + cu) / uGrid, dFdx(g) / uGrid, dFdy(g) / uGrid), vCellBlend);
    } else {
      vec2 cu = clamp(vUv, uInset, 1.0 - uInset);
      t = texture2D(uTex, (vCell + cu) / uGrid);
      if (vCellBlend > 0.0) t = mix(t, texture2D(uTex, (vCellNext + cu) / uGrid), vCellBlend);
    }
    mask = t.a;
  }
  else { float d = length(vUv - 0.5) * 2.0; mask = 1.0 - smoothstep(0.6, 1.0, d); }
  float a = uAlpha * vLifeOpacity * mask;
  // Analytic ground fade (08): soft contact with the floor plane y = 0, no depth texture needed.
  if (uGroundFade > 0.0) a *= smoothstep(0.0, uGroundFade, vWorldY);
  vec3 edgeRgb = vec3(0.0);
  if (uDissolve > 0.0) {
    // 09 dissolve: threshold d rises over life from the start fraction; mask m from the noise texture, offset per particle.
    float d = uDissolve * clamp((vLifeSeed.x - uDissolveShape.x) / max(1e-3, 1.0 - uDissolveShape.x), 0.0, 1.0);
    float m = texture2D(uDissolveTex, vUv * 0.85 + vLifeSeed.y * vec2(7.13, 3.71)).r; // Repeat-wrapped; no fract() (its seam breaks mip selection).
    float s = uDissolveShape.y, w = uDissolveShape.z;
    float keep = d >= 0.999 ? 0.0 : smoothstep(d - s, d + s, m);
    // Edge glow fades out toward the quad border so clipped sprite edges never draw straight glowing lines.
    float border = smoothstep(0.0, 0.18, min(min(vUv.x, 1.0 - vUv.x), min(vUv.y, 1.0 - vUv.y)));
    if (w > 0.0 && d > 0.0) edgeRgb = uDissolveEdgeColor * (keep - smoothstep(d + w - s, d + w + s, m)) * 4.0 * border * mask;
    a *= keep;
  }
  if (uCutout > 0.5) { if (a < uCutoff) discard; a = 1.0; }
  else if (a <= 0.0) discard;
  // 09 sprite rim: radial (a camera-facing quad has no useful fresnel normal).
  vec3 rimRgb = uRim.x > 0.0 ? uRimColor * uRim.x * pow(clamp(length(vUv - 0.5) * 2.0, 0.0, 1.0), uRim.y) : vec3(0.0);
  gl_FragColor = vec4(vfxHue(vfxGrade(t.rgb * uColor * vLifeColor * (1.0 + uEmission) + edgeRgb + rimRgb), uHue), a * uDim);
  #include <colorspace_fragment>
}`;

export const RIBBON_VERTEX = /* glsl */ `
attribute float opacity;
attribute float side;
attribute vec3 strip;
attribute vec3 tint;
varying float vOpacity;
varying float vSide;
varying vec3 vStrip;
varying vec3 vTint;
void main() {
  vOpacity = opacity;
  vTint = tint;
  vSide = side;
  vStrip = strip;
  gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
}`;

export const RIBBON_FRAGMENT = /* glsl */ `
uniform float uHue;
uniform float uDim;
uniform vec4 uGrade;
uniform float uGradeMode;
// Per-part colour (recolor.ts applyGrade): HSV grade in sRGB. Mode 0 off, 1 relative hue, 2 absolute hue.
vec3 vfxGrade(vec3 lin) {
  if (uGradeMode < 0.5) return lin;
  vec3 c = pow(max(lin, vec3(0.0)), vec3(1.0 / 2.2));
  vec4 K = vec4(0.0, -1.0 / 3.0, 2.0 / 3.0, -1.0);
  vec4 p = mix(vec4(c.bg, K.wz), vec4(c.gb, K.xy), step(c.b, c.g));
  vec4 q = mix(vec4(p.xyw, c.r), vec4(c.r, p.yzx), step(p.x, c.r));
  float d = q.x - min(q.w, q.y), e = 1.0e-10;
  vec3 h = vec3(abs(q.z + (q.w - q.y) / (6.0 * d + e)), d / (q.x + e), q.x);
  h.x = uGradeMode > 1.5 ? uGrade.x : fract(h.x + uGrade.x + 1.0);
  h.y = clamp(h.y * uGrade.y + uGrade.z, 0.0, 1.0);
  h.z *= uGrade.w;
  vec3 rgb = h.z * mix(vec3(1.0), clamp(abs(fract(h.xxx + vec3(1.0, 2.0 / 3.0, 1.0 / 3.0)) * 6.0 - 3.0) - 1.0, 0.0, 1.0), h.y);
  return pow(rgb, vec3(2.2));
}
// Colour shift: CSS hue-rotate matrix (same as hueRotate in toParticles), luminance-preserving.
vec3 vfxHue(vec3 c, float r) {
  if (r == 0.0) return c;
  float a = cos(r), b = sin(r);
  return max(vec3(0.0), vec3(
    dot(c, vec3(0.213 + 0.787 * a - 0.213 * b, 0.715 - 0.715 * a - 0.715 * b, 0.072 - 0.072 * a + 0.928 * b)),
    dot(c, vec3(0.213 - 0.213 * a + 0.143 * b, 0.715 + 0.285 * a + 0.140 * b, 0.072 - 0.072 * a - 0.283 * b)),
    dot(c, vec3(0.213 - 0.213 * a - 0.787 * b, 0.715 - 0.715 * a + 0.715 * b, 0.072 + 0.928 * a + 0.072 * b))));
}
uniform vec3 uColor;
uniform float uAlpha;
uniform float uEmission;
uniform float uCutoff;
uniform float uCutout;
uniform float uSoftness;
uniform float uUseTex;
uniform sampler2D uTex;
uniform vec2 uGrid;
uniform float uVariant;
uniform float uTile;
uniform vec2 uScroll;
uniform float uDistort;
uniform float uTime;
uniform sampler2D uNoise;
uniform float uEndFade;
uniform float uFadeHead;
uniform float uLiquid;
varying float vOpacity;
varying float vSide;
varying vec3 vStrip;
varying vec3 vTint;
void main() {
  // Transverse falloff: full on the centreline, fading to 0 at the strip edge over the outer
  // uSoftness fraction (1 = whole half-width, soft glow; 0 = hard edge).
  float s = abs(vSide);
  float edge = uSoftness > 0.0 ? 1.0 - smoothstep(1.0 - uSoftness, 1.0, s) : 1.0;
  vec3 rgb = uColor * vTint;
  float a = uAlpha * vOpacity * edge;
  if (uLiquid > 0.0 && uUseTex < 0.5) {
    // 09 liquid: see-through core, bright edges (like a lit tube seen side-on) and highlights that run along
    // the flow (two drifting streaks on one side of the centreline). Opacity comes mostly from edges and streaks.
    float rimL = smoothstep(0.45, 0.97, s);
    float flow = vStrip.x * 5.0 - uTime * 7.0;
    float streak = pow(0.5 + 0.5 * sin(flow + 2.1 * sin(vStrip.x * 1.7 + uTime)), 8.0);
    float band = 1.0 - smoothstep(0.08, 0.3, abs(vSide - 0.35));
    float hi = streak * band + 0.15 * band;
    a *= mix(1.0, clamp(0.05 + 0.8 * rimL + 0.8 * hi, 0.0, 1.0), uLiquid);
    rgb = mix(rgb, vec3(1.0), clamp(0.55 * rimL + 0.9 * hi, 0.0, 1.0) * uLiquid);
    // Refraction edge: a thin darker line just inside the silhouette so clear liquid still reads on light
    // backgrounds (on a dark arena it is nearly invisible, the bright rim carries the shape there).
    float edgeD = smoothstep(0.84, 0.95, s) * (1.0 - smoothstep(0.95, 1.0, s));
    rgb = mix(rgb, uColor * 0.32, edgeD * 0.85 * uLiquid);
    a = max(a, uAlpha * vOpacity * edgeD * 0.6 * uLiquid);
  }
  if (uUseTex > 0.5) {
    if (vStrip.z < -0.001) discard; // Round-join fans would smear the texture into spikes.
    // u along the strip (stretched over the path, or tiled every uTile metres), v across it.
    float u = uTile > 0.0 ? vStrip.x / uTile : clamp(vStrip.x / max(vStrip.y, 1e-6), 0.0, 1.0);
    float vAcross = vSide * 0.5 + 0.5;
    if (uDistort > 0.0) {
      // 09 UV distortion: a scrolling noise lookup nudges both texture coordinates.
      float n = texture2D(uNoise, vec2(vStrip.x * 0.35 - uTime * 0.6, vAcross * 0.5 + uTime * 0.2)).r - 0.5;
      u += n * uDistort; vAcross += n * uDistort * 2.0;
    }
    u += uScroll.x * uTime; vAcross += uScroll.y * uTime;
    if (uTile > 0.0 || uScroll.x != 0.0) u = fract(u);
    float cells = uGrid.x * uGrid.y;
    float cell = uVariant >= 0.0 ? min(uVariant, cells - 1.0) : floor(vStrip.z * cells);
    float col = mod(cell, uGrid.x), row = floor(cell / uGrid.x);
    vec2 cu = clamp(vec2(u, uScroll.y != 0.0 ? fract(vAcross) : vAcross), 0.002, 0.998);
    vec4 t = texture2D(uTex, vec2((col + cu.x) / uGrid.x, (uGrid.y - 1.0 - row + cu.y) / uGrid.y));
    rgb *= t.rgb;
    a = uAlpha * vOpacity * t.a; // The texture supplies the cross-section; no procedural edge falloff.
  }
  float fadeLength = uEndFade * vStrip.y;
  if (fadeLength > 0.000001) {
    float along = uFadeHead > 0.5 ? min(vStrip.x, vStrip.y - vStrip.x) : vStrip.x;
    a *= smoothstep(0.0, fadeLength, max(0.0, along));
  }
  if (uCutout > 0.5) { if (a < uCutoff) discard; a = 1.0; }
  else if (a <= 0.0) discard;
  gl_FragColor = vec4(vfxHue(vfxGrade(rgb * (1.0 + uEmission)), uHue), a * uDim);
  #include <colorspace_fragment>
}`;
