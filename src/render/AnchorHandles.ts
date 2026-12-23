// Overlay of the preview: Source/Target markers (double-tap, then drag to move an anchor) and numbered path badges.
import * as THREE from 'three';
import type { OrbitControls } from 'three/addons/controls/OrbitControls.js';

export type PathLabel = { position: readonly [number, number, number]; text: string; color?: string };
export type AnchorMarker = { position: readonly [number, number, number]; kind: 'source' | 'target' | 'other'; id?: string; color?: string };
export type AnchorHandlesEvents = {
  /** An anchor was dropped at a new place; absent = markers cannot be dragged. */
  move?: (id: string, position: [number, number, number]) => void;
  /** A drag started: the camera must stay where it is. */
  grab: () => void;
};

export class AnchorHandles {
  readonly #scene: THREE.Scene;
  readonly #camera: THREE.Camera;
  readonly #dom: HTMLElement;
  readonly #controls: OrbitControls;
  readonly #on: AnchorHandlesEvents;
  #markersOn = true;
  #hidden = false;

  constructor(scene: THREE.Scene, camera: THREE.Camera, dom: HTMLElement, controls: OrbitControls, on: AnchorHandlesEvents) {
    this.#scene = scene; this.#camera = camera; this.#dom = dom; this.#controls = controls; this.#on = on;
    for (const [event, handler] of this.#listeners()) dom.addEventListener(event, handler, true);
    window.addEventListener('keydown', this.#anchorKey);
  }

  #listeners(): ['pointerdown' | 'pointermove' | 'pointerup' | 'pointercancel' | 'lostpointercapture', (e: PointerEvent) => void][] {
    return [['pointerdown', this.#anchorDown], ['pointermove', this.#anchorMove], ['pointerup', this.#anchorUp], ['pointercancel', this.#anchorCancel], ['lostpointercapture', this.#anchorCancel]];
  }

  /** Markers follow the grid switch. */
  showMarkers(on: boolean): void { this.#markersOn = on; this.#refresh(); }
  /** Exports draw the effect alone. */
  hideAll(hidden: boolean): void { this.#hidden = hidden; this.#refresh(); }
  #refresh(): void {
    for (const m of this.#markers) m.visible = this.#markersOn && !this.#hidden;
    for (const s of this.#pathLabels) s.visible = !this.#hidden;
  }

  dispose(): void {
    this.#finishAnchor(true);
    window.removeEventListener('keydown', this.#anchorKey);
    for (const [event, handler] of this.#listeners()) this.#dom.removeEventListener(event, handler, true);
    this.setPathLabels(null);
    this.setMarkers([]);
  }

  /** 08 arena markers for Source/Target (world positions); hidden together with the grid. */
  #markers: THREE.Mesh[] = [];
  #armedAnchor: string | null = null;
  #anchorTap: { id: string; time: number; x: number; y: number } | null = null;
  #anchorPress: { id: string; pointer: number; x: number; y: number } | null = null;
  #anchorDrag: { id: string; pointer: number; start: THREE.Vector3; plane: THREE.Plane; offset: THREE.Vector3; current: THREE.Vector3 } | null = null;

  #pickAnchor(e: PointerEvent): THREE.Mesh | undefined {
    const r = this.#dom.getBoundingClientRect();
    let best: THREE.Mesh | undefined, distance = 22;
    for (const marker of this.#markers) {
      if (!marker.visible || !marker.userData.anchorId) continue;
      const p = marker.position.clone().project(this.#camera);
      if (p.z < -1 || p.z > 1) continue;
      const d = Math.hypot(e.clientX - r.left - (p.x + 1) * r.width / 2, e.clientY - r.top - (1 - p.y) * r.height / 2);
      if (d < distance) { best = marker; distance = d; }
    }
    return best;
  }

  #anchorRay(e: PointerEvent): THREE.Ray {
    const r = this.#dom.getBoundingClientRect(), ray = new THREE.Raycaster();
    ray.setFromCamera(new THREE.Vector2((e.clientX - r.left) / r.width * 2 - 1, 1 - (e.clientY - r.top) / r.height * 2), this.#camera);
    return ray.ray;
  }

  #armAnchor(id: string | null): void {
    this.#armedAnchor = id;
    this.#dom.style.cursor = id ? 'grab' : '';
    for (const marker of this.#markers) marker.scale.setScalar(marker.userData.anchorId === id ? 1.8 : 1);
  }

  #anchorDown = (e: PointerEvent): void => {
    if (!e.isPrimary || e.button !== 0 || !this.#on.move) return;
    const marker = this.#pickAnchor(e);
    if (!marker) { this.#armAnchor(null); this.#anchorTap = null; return; }
    const id = marker.userData.anchorId as string, tap = this.#anchorTap;
    this.#anchorPress = { id, pointer: e.pointerId, x: e.clientX, y: e.clientY };
    if (this.#armedAnchor !== id && !(tap?.id === id && performance.now() - tap.time < 450 && Math.hypot(e.clientX - tap.x, e.clientY - tap.y) < 22)) return;
    this.#armAnchor(id);
    const plane = new THREE.Plane().setFromNormalAndCoplanarPoint(this.#camera.getWorldDirection(new THREE.Vector3()), marker.position);
    const hit = this.#anchorRay(e).intersectPlane(plane, new THREE.Vector3());
    if (!hit) return;
    this.#anchorDrag = { id, pointer: e.pointerId, start: marker.position.clone(), current: marker.position.clone(), plane, offset: marker.position.clone().sub(hit) };
    this.#controls.enabled = false;
    this.#on.grab();
    this.#dom.style.cursor = 'grabbing';
    this.#dom.setPointerCapture(e.pointerId);
    e.preventDefault(); e.stopImmediatePropagation();
  };

  #anchorMove = (e: PointerEvent): void => {
    const drag = this.#anchorDrag;
    if (!drag || drag.pointer !== e.pointerId) return;
    const hit = this.#anchorRay(e).intersectPlane(drag.plane, new THREE.Vector3());
    if (hit) {
      drag.current.copy(hit).add(drag.offset);
      this.#markers.find(m => m.userData.anchorId === drag.id)?.position.copy(drag.current);
    }
    e.preventDefault(); e.stopImmediatePropagation();
  };

  #finishAnchor(cancel: boolean): void {
    const drag = this.#anchorDrag;
    if (!drag) return;
    this.#anchorDrag = null;
    this.#anchorPress = null;
    this.#anchorTap = null;
    this.#controls.enabled = true;
    this.#dom.style.cursor = this.#armedAnchor ? 'grab' : '';
    if (this.#dom.hasPointerCapture(drag.pointer)) this.#dom.releasePointerCapture(drag.pointer);
    if (cancel) this.#markers.find(m => m.userData.anchorId === drag.id)?.position.copy(drag.start);
    else if (drag.start.distanceToSquared(drag.current) > 1e-10) this.#on.move?.(drag.id, drag.current.toArray() as [number, number, number]);
  }

  #anchorUp = (e: PointerEvent): void => {
    if (this.#anchorDrag?.pointer === e.pointerId) {
      this.#anchorMove(e);
      this.#finishAnchor(false);
      e.stopImmediatePropagation();
    } else if (this.#anchorPress?.pointer === e.pointerId) {
      const press = this.#anchorPress;
      this.#anchorTap = Math.hypot(e.clientX - press.x, e.clientY - press.y) < 8 ? { id: press.id, time: performance.now(), x: e.clientX, y: e.clientY } : null;
      this.#anchorPress = null;
    }
  };
  #anchorCancel = (e: PointerEvent): void => {
    if (this.#anchorDrag?.pointer === e.pointerId) this.#finishAnchor(true);
    // OrbitControls releases capture after an ordinary tap. Preserve that tap for the second one.
    if (e.type === 'pointercancel') { this.#anchorPress = null; this.#anchorTap = null; }
  };
  #anchorKey = (e: KeyboardEvent): void => { if (e.key === 'Escape') { this.#finishAnchor(true); this.#armAnchor(null); } };
  /**
   * Path numbers (user 2026-10-07 "we need to be able to index them"): small numbered badges at the end of each path of
   * the selected path node / PathFollower / PathSplitter / MergePaths, in the order a splitter or Colour by path counts
   * them. Overlay only: always on top, hidden in exports. Empty or null clears them.
   */
  #pathLabels: THREE.Sprite[] = [];
  setPathLabels(labels: readonly PathLabel[] | null): void {
    for (const s of this.#pathLabels) { this.#scene.remove(s); s.material.map?.dispose(); s.material.dispose(); }
    this.#pathLabels = (labels ?? []).slice(0, 128).map(l => {
      const c = document.createElement('canvas');
      c.width = 64; c.height = 64;
      const g = c.getContext('2d');
      if (g) {
        g.fillStyle = 'rgba(12,14,20,0.82)';
        g.beginPath(); g.arc(32, 32, 28, 0, Math.PI * 2); g.fill();
        g.lineWidth = 4; g.strokeStyle = l.color ?? '#ffffff'; g.stroke();
        g.fillStyle = '#ffffff'; g.font = `bold ${l.text.length > 2 ? 22 : 30}px system-ui, sans-serif`; g.textAlign = 'center'; g.textBaseline = 'middle';
        g.fillText(l.text, 32, 34);
      }
      const tex = new THREE.CanvasTexture(c);
      tex.colorSpace = THREE.SRGBColorSpace;
      const s = new THREE.Sprite(new THREE.SpriteMaterial({ map: tex, depthTest: false, depthWrite: false, transparent: true, toneMapped: false }));
      s.scale.setScalar(0.28);
      s.position.set(l.position[0], l.position[1], l.position[2]);
      s.renderOrder = 1001;
      s.visible = !this.#hidden;
      this.#scene.add(s);
      return s;
    });
  }

  setMarkers(points: readonly AnchorMarker[]): void {
    for (const m of this.#markers) { this.#scene.remove(m); m.geometry.dispose(); (m.material as THREE.Material).dispose(); }
    this.#markers = points.map(pt => {
      // Drawn on top of everything (no depth test): an anchor at or just under floor height (a Target on the ground)
      // must stay visible from every angle, not vanish under the floor.
      const mesh = new THREE.Mesh(new THREE.OctahedronGeometry(0.09), new THREE.MeshBasicMaterial({ color: pt.color ?? (pt.kind === 'source' ? 0x6fd48f : pt.kind === 'target' ? 0xffa060 : 0x9aa4b8), wireframe: true, depthWrite: false, depthTest: false, transparent: true, opacity: 0.9 }));
      mesh.position.set(pt.position[0], pt.position[1], pt.position[2]);
      mesh.userData.anchorKind = pt.kind;
      mesh.userData.anchorId = pt.id ?? (pt.kind === 'other' ? undefined : pt.kind);
      mesh.scale.setScalar(mesh.userData.anchorId === this.#armedAnchor ? 1.8 : 1);
      mesh.visible = this.#markersOn && !this.#hidden;
      mesh.renderOrder = 1000;
      this.#scene.add(mesh);
      return mesh;
    });
  }
}
