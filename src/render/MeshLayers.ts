// The mesh layers of a playing effect (MeshRenderer, PropMesh): one InstancedMesh per layer, moved every frame from the
// simulated particles. In: compiled layers + particle snapshots. How a piece is turned: runtime/meshPose.ts; how it
// looks: meshMaterial.ts. PreviewViewport owns the scene and the clock.
import * as THREE from 'three';
import { spriteCellBlend } from '../assets/spriteLibrary.ts';
import { animatedValues, setPath } from '../graph/keyframes.ts';
import { meshIsTransparent, type MeshLayer } from '../graph/particlePlan.ts';
import type { Diagnostic, Vec3 } from '../model/types.ts';
import { framesOf, meshQuat, pieceHash, type TrackFrames } from '../runtime/meshPose.ts';
import { PARTICLE_DT, type ParticleEmitterDescriptor, type ParticleState } from '../runtime/particles.ts';
import { compileLifeCurve, compileLifeGradient, lifeFraction, sampleLifeCurve, sampleLifeGradient, type LifeCurveSampler, type LifeGradientSampler } from './billboardLife.ts';
import { bendPhase } from './meshBend.ts';
import { meshMaterial, setMeshColour, showModelColours } from './meshMaterial.ts';
import { tintStateOf, tintTarget, type TintState } from './pathTintState.ts';
import type { ModelColours, PreviewAssets } from './previewAssets.ts';
import { layerRenderOrder } from './layerOrder.ts';
import { spinAverage } from './spinAverage.ts';

/** 15 hard limits, per layer; an error, never a silent cap. */
export const MAX_MESH_INSTANCES = 512, MAX_MESH_TRIANGLES = 250_000;

type Entry = {
  layer: MeshLayer; mesh: THREE.InstancedMesh; material: THREE.Material; source: THREE.BufferGeometry;
  opacity: number; transparent: boolean; size: LifeCurveSampler; fade?: LifeCurveSampler; bent?: LifeCurveSampler; color: LifeGradientSampler;
  frames?: TrackFrames[]; tint?: TintState;
};

const rgba = new Float32Array(4);

/** The shared geometry plus this layer's own per-piece attributes. */
function geometryFor(source: THREE.BufferGeometry): THREE.BufferGeometry {
  const g = source.clone();
  for (const [name, size] of [['vfxLife', 4], ['vfxCell', 3], ['vfxBent', 1]] as const) {
    const a = new THREE.InstancedBufferAttribute(new Float32Array(MAX_MESH_INSTANCES * size), size);
    a.setUsage(THREE.DynamicDrawUsage);
    g.setAttribute(name, a);
  }
  return g;
}

export class MeshLayers {
  readonly #scene: THREE.Scene;
  readonly #assets: PreviewAssets;
  readonly #time: { value: number };
  #entries: Entry[] = [];

  /** `time`: effect seconds, kept up to date by the owner. */
  constructor(scene: THREE.Scene, assets: PreviewAssets, time: { value: number }) { this.#scene = scene; this.#assets = assets; this.#time = time; }

  add(layer: MeshLayer, descriptor: ParticleEmitterDescriptor): void {
    const source = this.#assets.mesh(layer), material = meshMaterial(layer, this.#assets, this.#time);
    const mesh = new THREE.InstancedMesh(geometryFor(source), material, MAX_MESH_INSTANCES);
    mesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    mesh.instanceColor = new THREE.InstancedBufferAttribute(new Float32Array(MAX_MESH_INSTANCES * 3).fill(1), 3);
    mesh.count = 0;
    mesh.frustumCulled = false;
    mesh.renderOrder = layerRenderOrder(layer.renderOrderOffset, layer.visualOrder);
    this.#scene.add(mesh);
    const frames = framesOf(layer, descriptor);
    this.#entries.push({
      layer, mesh, material, source, opacity: layer.opacity, transparent: meshIsTransparent(layer), size: compileLifeCurve(layer.sizeOverLife), color: compileLifeGradient(layer.colorOverLife),
      ...(layer.opacityOverLife ? { fade: compileLifeCurve(layer.opacityOverLife) } : {}), ...(layer.bendOverLife ? { bent: compileLifeCurve(layer.bendOverLife) } : {}), ...(frames ? { frames } : {}), ...tintStateOf(layer.color, layer.pathTint),
    });
    if (layer.modelColors) showModelColours(material, source.userData.model as ModelColours | undefined);
  }

  /** An imported model finished loading: layers drawing its placeholder take the real shape. */
  geometryLoaded(placeholder: THREE.BufferGeometry, loaded: THREE.BufferGeometry): void {
    for (const e of this.#entries) {
      if (e.source !== placeholder) continue;
      e.mesh.geometry.dispose();
      e.source = loaded;
      e.mesh.geometry = geometryFor(loaded);
      if (e.layer.modelColors) showModelColours(e.material, loaded.userData.model as ModelColours | undefined);
    }
  }

  /** Places every piece; returns what is over the limits, if anything. `alpha` = fraction of the running tick. */
  update(snapshots: ReadonlyMap<string, ParticleState[]>, tick: number, alpha: number, camera: Vec3): Diagnostic | undefined {
    const step = alpha * PARTICLE_DT, q = new THREE.Quaternion(), s = new THREE.Vector3(), p = new THREE.Vector3(), ahead = new THREE.Vector3(), mtx = new THREE.Matrix4(), col = new THREE.Color();
    for (const e of this.#entries) {
      const { layer, mesh } = e, all = snapshots.get(layer.systemId) ?? [], n = all.length;
      const tris = n * ((mesh.geometry.index ? mesh.geometry.index.count : mesh.geometry.getAttribute('position').count) / 3);
      if (n > MAX_MESH_INSTANCES || tris > MAX_MESH_TRIANGLES) {
        return { code: 'BUDGET_EXCEEDED', severity: 'error', nodeId: layer.nodeId, message: `MeshRenderer "${layer.nodeId}" draws ${n} pieces (${Math.round(tris)} triangles); the limits are ${MAX_MESH_INSTANCES} pieces and ${MAX_MESH_TRIANGLES} triangles. Emit fewer or use a simpler mesh.` };
      }
      const far = (x: ParticleState) => (x.position[0] - camera[0]) ** 2 + (x.position[1] - camera[1]) ** 2 + (x.position[2] - camera[2]) ** 2;
      const ps = e.transparent && layer.blend !== 'additive' && n > 1 ? all.map(x => [far(x), x] as const).sort((a, b) => b[0] - a[0]).map(x => x[1]) : all;
      const life = mesh.geometry.getAttribute('vfxLife') as THREE.InstancedBufferAttribute, cell = mesh.geometry.getAttribute('vfxCell') as THREE.InstancedBufferAttribute, bent = mesh.geometry.getAttribute('vfxBent') as THREE.InstancedBufferAttribute;
      const sprite = layer.sprite, tintAlpha = layer.color.alpha, variation = layer.surface?.variation ?? 0;
      for (let i = 0; i < n; i++) {
        const pt = ps[i], u = lifeFraction(pt.ageTicks, pt.lifetimeTicks, alpha), h = pieceHash(pt);
        const turn = meshQuat(layer, pt, tick + alpha, spinAverage(layer.spinOverLife, u), e.frames), k = pt.size * layer.scale * sampleLifeCurve(e.size, u), ky = k * (layer.scaleY ?? 1);
        q.set(turn[0], turn[1], turn[2], turn[3]);
        p.set(pt.position[0] + pt.velocity[0] * step, pt.position[1] + pt.velocity[1] * step, pt.position[2] + pt.velocity[2] * step);
        if (layer.shiftY) p.add(ahead.set(0, layer.shiftY * ky, 0).applyQuaternion(q));
        mesh.setMatrixAt(i, mtx.compose(p, q, s.set(k, ky, k)));

        sampleLifeGradient(e.color, u, rgba);
        const alphaNow = rgba[3] * tintAlpha * (e.fade ? sampleLifeCurve(e.fade, u) : 1);
        if (e.tint && layer.pathTint) {
          const b = e.tint.base, c = tintTarget([b[0] * rgba[0], b[1] * rgba[1], b[2] * rgba[2]], e.tint, layer.pathTint, pt.track ?? 0, tick + alpha, Math.max(rgba[0], rgba[1], rgba[2]));
          for (let x = 0; x < 3; x++) rgba[x] = c[x] / Math.max(0.02, b[x]);
        }
        // 09 colour variation: a stable per-piece shade (up to +-40 %) and a slight warm/cool hue shift.
        const shade = 1 + variation * 0.4 * ((((h >>> 3) & 255) / 255) * 2 - 1), hue = variation * 0.12 * ((((h >>> 11) & 255) / 255) * 2 - 1);
        mesh.setColorAt(i, col.setRGB(rgba[0] * shade * (1 + hue), rgba[1] * shade, rgba[2] * shade * (1 - hue)));
        life.setXYZW(i, alphaNow, u, (h % 4096) / 4096, bendPhase(h));
        bent.setX(i, e.bent ? sampleLifeCurve(e.bent, u) : 1);
        if (sprite) {
          const b = spriteCellBlend(sprite.sheet, sprite.mode, sprite.fps, u, (pt.ageTicks + alpha) * PARTICLE_DT, h / 4294967296, sprite.randomStart, sprite.variant, sprite.loop !== false);
          cell.setXYZ(i, b.cell, b.next, sprite.crossfade ? b.t : 0);
        }
      }
      mesh.count = n;
      mesh.instanceMatrix.needsUpdate = life.needsUpdate = cell.needsUpdate = bent.needsUpdate = true;
      if (mesh.instanceColor) mesh.instanceColor.needsUpdate = true;
    }
    return undefined;
  }

  /** Keyframed knobs: per-tick opacity, emission, colour and colour over life. */
  animate(tick: number): void {
    for (const e of this.#entries) {
      const a = e.layer.animation;
      if (!a) continue;
      const v = animatedValues(a, tick);
      setMeshColour(e.material, (v.get('color.srgb') as string | undefined) ?? e.layer.color.srgb, (v.get('emission') as number | undefined) ?? e.layer.emission);
      if (v.has('opacity')) e.opacity = v.get('opacity') as number;
      const stops = [...v].filter(([k]) => k.startsWith('colorOverLife.'));
      if (stops.length) {
        const g = structuredClone(e.layer.colorOverLife);
        for (const [k, x] of stops) setPath(g, k.split('.').slice(1), x);
        e.color = compileLifeGradient(g);
      }
    }
  }

  /** Selection highlight: each layer's opacity × dim(node). */
  highlight(dim: (nodeId: string) => number): void {
    for (const { layer, material, opacity, transparent } of this.#entries) {
      material.opacity = opacity * dim(layer.nodeId);
      const blended = transparent || material.opacity < 1;
      // An opaque shader ignores opacity, so switching needs a recompile (three.js caches both variants).
      if (material.transparent !== blended) { material.transparent = blended; material.needsUpdate = true; }
    }
  }

  show(on: (nodeId: string) => boolean): void { for (const e of this.#entries) e.mesh.visible = on(e.layer.nodeId); }
  hide(): void { for (const e of this.#entries) e.mesh.count = 0; }

  clear(): void {
    for (const e of this.#entries) { this.#scene.remove(e.mesh); e.mesh.geometry.dispose(); e.mesh.dispose(); e.material.dispose(); }
    this.#entries = [];
  }
}
