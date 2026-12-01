import * as THREE from 'three';
import { TerrainField } from '../terrain-field';
import { FrameContext, SceneModule } from './scene-types';

const WATER_SIZE = 150;
const WATER_SEGMENTS = 120;
/** Vertex spacing; the plane follows the player in whole steps of this. */
const WATER_STEP = WATER_SIZE / WATER_SEGMENTS;
const DEEP_COLOR = new THREE.Color('#1f79a6');
const SHALLOW_COLOR = new THREE.Color('#3fb7c2');
const DEEP_ALPHA = 0.96;
const SHALLOW_ALPHA = 0.42;
/** Depth (normalised terrain units) by which the water is fully deep-coloured. */
const SHALLOW_DEPTH = 0.045;

/**
 * The sea: a subdivided plane following the player, its vertices displaced by
 * the {@link WaveField} so the sea has real height. Heights and analytic
 * normals are written straight into the buffers (no per-frame
 * `computeVertexNormals()` and no per-vertex wind trigonometry).
 *
 * Over the terrain, each vertex is tinted and made more transparent where the
 * water is shallow, so beaches get turquoise shallows and the seabed shows
 * through. The plane moves in whole vertex steps, so a vertex always samples
 * the same world point and the depth colours are only recomputed when it steps
 * (or the map changes) — not every frame.
 */
export class WaterSurface implements SceneModule {
  private readonly mesh: THREE.Mesh;
  private readonly geo: THREE.PlaneGeometry;
  private readonly mat: THREE.MeshStandardMaterial;
  /** Rest-pose local x/z of every vertex (xyz triplets). */
  private readonly base: Float32Array;
  private readonly colors: Float32Array;
  private field: TerrainField | null = null;
  private colorsDirty = true;
  private originX = Number.NaN;
  private originZ = Number.NaN;

  constructor(private readonly scene: THREE.Scene) {
    this.geo = new THREE.PlaneGeometry(WATER_SIZE, WATER_SIZE, WATER_SEGMENTS, WATER_SEGMENTS);
    this.geo.rotateX(-Math.PI / 2);
    const pos = this.geo.attributes['position'] as THREE.BufferAttribute;
    this.base = Float32Array.from(pos.array as Float32Array);
    pos.setUsage(THREE.DynamicDrawUsage);
    (this.geo.attributes['normal'] as THREE.BufferAttribute).setUsage(THREE.DynamicDrawUsage);
    this.colors = new Float32Array(pos.count * 4);
    const colorAttr = new THREE.BufferAttribute(this.colors, 4);
    colorAttr.setUsage(THREE.DynamicDrawUsage);
    this.geo.setAttribute('color', colorAttr);
    this.mat = new THREE.MeshStandardMaterial({
      color: 0xffffff,
      vertexColors: true, // rgb tint + alpha per vertex (deep: #1f79a6 at 0.96)
      roughness: 0.78,
      metalness: 0.04,
      transparent: true,
    });
    this.mesh = new THREE.Mesh(this.geo, this.mat);
    // The plane follows the player and always covers the view; skip the
    // bounding-sphere test (its rest-pose bounds would be stale anyway).
    this.mesh.frustumCulled = false;
    scene.add(this.mesh);
  }

  /** Terrain under the water (null = open water everywhere). */
  setTerrain(field: TerrainField | null): void {
    if (field !== this.field) {
      this.field = field;
      this.colorsDirty = true;
    }
  }

  update(frame: FrameContext): void {
    const { t, waves } = frame;
    // Greyer water under a heavy sky (the lights already handle day and night).
    const tint = frame.env.waterTint;
    this.mat.color.setRGB(tint[0], tint[1], tint[2]);
    const ox = Math.round(frame.focusX / WATER_STEP) * WATER_STEP;
    const oz = Math.round(frame.focusY / WATER_STEP) * WATER_STEP;
    this.mesh.position.set(ox, 0, oz);
    if (this.colorsDirty || ox !== this.originX || oz !== this.originZ) {
      this.originX = ox;
      this.originZ = oz;
      this.colorsDirty = false;
      this.updateColors(ox, oz);
    }
    const posAttr = this.geo.attributes['position'] as THREE.BufferAttribute;
    const nrmAttr = this.geo.attributes['normal'] as THREE.BufferAttribute;
    const pos = posAttr.array as Float32Array;
    const nrm = nrmAttr.array as Float32Array;
    const base = this.base;
    for (let i = 0; i < pos.length; i += 3) {
      waves.sampleInto(base[i] + ox, base[i + 2] + oz, t, pos, nrm, i);
    }
    posAttr.needsUpdate = true;
    nrmAttr.needsUpdate = true;
  }

  dispose(): void {
    this.scene.remove(this.mesh);
    this.geo.dispose();
    this.mat.dispose();
  }

  private updateColors(ox: number, oz: number): void {
    const field = this.field;
    const base = this.base;
    const out = this.colors;
    for (let v = 0, i = 0; i < base.length; v += 4, i += 3) {
      let k = 1; // 1 = deep
      if (field) {
        const h = field.heightAt(base[i] + ox, base[i + 2] + oz);
        const depth = h < 0 ? -h : 0;
        const x = Math.min(1, depth / SHALLOW_DEPTH);
        k = x * x * (3 - 2 * x);
      }
      out[v] = SHALLOW_COLOR.r + (DEEP_COLOR.r - SHALLOW_COLOR.r) * k;
      out[v + 1] = SHALLOW_COLOR.g + (DEEP_COLOR.g - SHALLOW_COLOR.g) * k;
      out[v + 2] = SHALLOW_COLOR.b + (DEEP_COLOR.b - SHALLOW_COLOR.b) * k;
      out[v + 3] = SHALLOW_ALPHA + (DEEP_ALPHA - SHALLOW_ALPHA) * k;
    }
    (this.geo.attributes['color'] as THREE.BufferAttribute).needsUpdate = true;
  }
}
