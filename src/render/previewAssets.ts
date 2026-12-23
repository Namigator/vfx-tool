// Textures and meshes of the preview, each loaded once and shared by every layer that draws it.
import * as THREE from 'three';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import { RoomEnvironment } from 'three/addons/environments/RoomEnvironment.js';
import { ASSET_FILE_PREFIX } from '../assets/importTexture.ts';
import { spriteUrl } from '../assets/spriteUrl.ts';
import { whenAssetUrl } from '../assets/assetUrls.ts';
import type { MeshLayer } from '../graph/toParticles.ts';
import { createBuiltinMesh, type BuiltinMesh } from './builtinMeshes.ts';

function basePivot(g: THREE.BufferGeometry, base: boolean): THREE.BufferGeometry {
  if (!base) return g;
  g.computeBoundingBox();
  return g.translate(0, -g.boundingBox!.min.y, 0);
}

export class PreviewAssets {
  readonly #renderer: THREE.WebGLRenderer;
  readonly #onLoaded: () => void;
  readonly #onMeshLoaded: (placeholder: THREE.BufferGeometry, loaded: THREE.BufferGeometry) => void;
  #disposed = false;

  /** `onLoaded`: something new can be drawn. `onMeshLoaded`: swap the placeholder an imported mesh was given. */
  constructor(renderer: THREE.WebGLRenderer, onLoaded: () => void, onMeshLoaded: (placeholder: THREE.BufferGeometry, loaded: THREE.BufferGeometry) => void) {
    this.#renderer = renderer; this.#onLoaded = onLoaded; this.#onMeshLoaded = onMeshLoaded;
  }

  readonly #meshGeometries = new Map<string, THREE.BufferGeometry>();
  /** The included or imported mesh a layer draws, one geometry per mesh, size mode and pivot. */
  mesh(layer: MeshLayer): THREE.BufferGeometry {
    const base = layer.pivot === 'base', size = layer.meshAssetSize;
    const gkey = `${layer.meshAsset ? `asset:${layer.meshAsset}:${size?.mode === 'real' ? `real${size.importScale}` : 'fit'}` : layer.mesh}${base ? ':base' : ''}`;
    let geometry = this.#meshGeometries.get(gkey);
    if (!geometry) { geometry = layer.meshAsset ? this.#importedMesh(layer.meshAsset, gkey, base, size?.mode === 'real' ? size.importScale : undefined) : basePivot(createBuiltinMesh(layer.mesh as BuiltinMesh), base); this.#meshGeometries.set(gkey, geometry); }
    return geometry;
  }

  /** 09 reflection: a prefiltered procedural studio environment (RoomEnvironment), built once per viewport on first use. */
  #envTexture: THREE.Texture | null = null;
  environment(): THREE.Texture {
    if (!this.#envTexture) {
      const pmrem = new THREE.PMREMGenerator(this.#renderer), room = new RoomEnvironment();
      this.#envTexture = pmrem.fromScene(room, 0.04).texture;
      room.dispose();
      pmrem.dispose();
    }
    return this.#envTexture;
  }

  #noiseTex: THREE.Texture | null = null;
  /** Included dissolve-noise mask, sampled as data (no colour-space conversion) and wrapped for per-particle offsets. */
  noise(): THREE.Texture {
    if (!this.#noiseTex) {
      this.#noiseTex = new THREE.TextureLoader().load(spriteUrl('dissolve-noise.png'), () => { if (!this.#disposed) this.#onLoaded(); });
      this.#noiseTex.wrapS = this.#noiseTex.wrapT = THREE.RepeatWrapping;
    }
    return this.#noiseTex;
  }

  /** 10 normal/noise role textures: imported bytes sampled as data (no colour-space conversion), wrap optional. */
  data(file: string, wrap: boolean): THREE.Texture {
    const key = `data:${wrap ? 'wrap:' : ''}${file}`;
    let t = this.#textures.get(key);
    if (!t) {
      const tex = new THREE.Texture();
      t = tex;
      tex.colorSpace = THREE.NoColorSpace;
      if (wrap) tex.wrapS = tex.wrapT = THREE.RepeatWrapping;
      whenAssetUrl(file.slice(ASSET_FILE_PREFIX.length), url => new THREE.ImageLoader().load(url, img => {
        if (this.#disposed) return;
        tex.image = img; tex.needsUpdate = true; this.#onLoaded();
      }));
      this.#textures.set(key, tex);
    }
    return t;
  }

  readonly #textures = new Map<string, THREE.Texture>();
  /** Included-library atlas, loaded once per file and shared across layers (sRGB, mipmapped). */
  sprite(file: string): THREE.Texture {
    let t = this.#textures.get(file);
    if (!t && file.startsWith(ASSET_FILE_PREFIX)) {
      // Imported asset: an empty texture until its bytes are registered (import or local asset store), then decoded.
      const tex = new THREE.Texture();
      t = tex;
      whenAssetUrl(file.slice(ASSET_FILE_PREFIX.length), url => new THREE.ImageLoader().load(url, img => {
        if (this.#disposed) return;
        tex.image = img; tex.needsUpdate = true; this.#onLoaded();
      }));
    } else if (!t) {
      t = new THREE.TextureLoader().load(spriteUrl(file), () => { if (!this.#disposed) this.#onLoaded(); });
    }
    if (!this.#textures.has(file)) {
      t.colorSpace = THREE.SRGBColorSpace;
      t.anisotropy = 4;
      this.#textures.set(file, t);
    }
    return t;
  }

  /**
   * Imported GLB for MeshRenderer: a small placeholder until the bytes are registered and parsed, then every
   * mesh in the scene is flattened (world transforms applied) into one non-indexed position+normal geometry,
   * centred and fitted to ≈1 m like the included meshes (or, with `realScale`, kept at file units × realScale
   * meters), and swapped into the instanced meshes using it.
   */
  #importedMesh(sha256: string, key: string, base = false, realScale?: number): THREE.BufferGeometry {
    const placeholder = new THREE.OctahedronGeometry(0.15, 0);
    whenAssetUrl(sha256, url => new GLTFLoader().load(url, gltf => {
      if (this.#disposed) return;
      gltf.scene.updateMatrixWorld(true);
      const pos: number[] = [], nor: number[] = [];
      gltf.scene.traverse(o => {
        const m = o as THREE.Mesh;
        if (!m.isMesh) return;
        let g = m.geometry.clone().applyMatrix4(m.matrixWorld);
        if (g.index) g = g.toNonIndexed();
        if (!g.getAttribute('normal')) g.computeVertexNormals();
        for (const x of Array.from(g.getAttribute('position').array as ArrayLike<number>)) pos.push(x);
        for (const x of Array.from(g.getAttribute('normal').array as ArrayLike<number>)) nor.push(x);
      });
      const merged = new THREE.BufferGeometry();
      merged.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
      merged.setAttribute('normal', new THREE.Float32BufferAttribute(nor, 3));
      merged.computeBoundingBox();
      const bb = merged.boundingBox!, size = new THREE.Vector3(), centre = new THREE.Vector3();
      bb.getSize(size); bb.getCenter(centre);
      const k = realScale ?? 1 / Math.max(1e-6, size.x, size.y, size.z);
      merged.translate(-centre.x, -centre.y, -centre.z).scale(k, k, k);
      basePivot(merged, base);
      this.#meshGeometries.set(key, merged);
      this.#onMeshLoaded(placeholder, merged);
      placeholder.dispose();
      this.#onLoaded();
    }, undefined, () => { /* Unreadable bytes: the placeholder stays; import already validated the file. */ }));
    return placeholder;
  }

  /** Every texture asked for so far has its image. */
  get ready(): boolean {
    for (const t of this.#textures.values()) if (!t.image) return false;
    return !this.#noiseTex || !!this.#noiseTex.image; // Sprites that dissolve are invisible until the noise is there.
  }

  dispose(): void {
    this.#disposed = true;
    for (const t of this.#textures.values()) t.dispose();
    for (const g of this.#meshGeometries.values()) g.dispose();
    this.#envTexture?.dispose();
    this.#noiseTex?.dispose();
    this.#textures.clear();
  }
}
