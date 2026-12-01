import * as THREE from 'three';
import { Island } from '../../../../store/simulation/simulation.models';
import { TerrainField } from '../terrain-field';
import { BEACH_TOP, ROCK_RGB, TerrainPalette } from '../terrain-palette';

/**
 * Vertical scale of the terrain: land heights 0..1 become hills a few units
 * tall (taller on bigger lakes, whose islands are bigger), water -1..0 becomes
 * a seabed that is shallow near the shore. Beaches sit just above the water.
 */
export class TerrainRelief {
  readonly peak: number;
  readonly depth = 2.4;

  constructor(cell: number) {
    this.peak = Math.max(2.4, Math.min(7, 4 * Math.sqrt(cell / 0.42)));
  }

  /** Scene Y of a normalised terrain height. */
  y(h: number): number {
    return h > 0 ? this.peak * Math.pow(h, 1.35) : -this.depth * Math.pow(-h, 0.7);
  }

  /** Scene Y of the ground at world (x, y). */
  yAt(field: TerrainField, x: number, y: number): number {
    return this.y(field.heightAt(x, y));
  }
}

// Seabed tints by depth (sRGB, converted to linear). Land colours come from
// the per-map TerrainPalette shared with the 2D view.
const SEABED_STOPS: [number, string][] = [
  [0, '#cdb983'],
  [0.015, '#b8b58e'],
  [0.04, '#6f9488'],
  [0.1, '#2f6074'],
  [0.3, '#1a4459'],
  [1, '#0f2c40'],
];
const ROCK = new THREE.Color().setRGB(ROCK_RGB[0] / 255, ROCK_RGB[1] / 255, ROCK_RGB[2] / 255, THREE.SRGBColorSpace);
/** Rise per run above which bare rock shows through. */
const ROCK_SLOPE_START = 0.55;
const ROCK_SLOPE_FULL = 1.2;

let seabedLut: Float32Array | null = null;

function lut(stops: [number, string][]): Float32Array {
  const out = new Float32Array(256 * 3);
  const cols = stops.map(([t, hex]) => ({ t, c: new THREE.Color(hex) }));
  const c = new THREE.Color();
  for (let k = 0; k < 256; k++) {
    const t = k / 255;
    let s = 0;
    while (s < cols.length - 2 && t > cols[s + 1].t) {
      s++;
    }
    const a = cols[s];
    const b = cols[s + 1];
    c.copy(a.c).lerp(b.c, b.t > a.t ? Math.max(0, Math.min(1, (t - a.t) / (b.t - a.t))) : 0);
    out[k * 3] = c.r;
    out[k * 3 + 1] = c.g;
    out[k * 3 + 2] = c.b;
  }
  return out;
}

// The palette's sRGB (0..255) land table as linear colours for vertex colours.
function linearLand(palette: TerrainPalette): Float32Array {
  const out = new Float32Array(256 * 3);
  const c = new THREE.Color();
  for (let k = 0; k < 256; k++) {
    c.setRGB(palette.land[k * 3] / 255, palette.land[k * 3 + 1] / 255, palette.land[k * 3 + 2] / 255, THREE.SRGBColorSpace);
    out[k * 3] = c.r;
    out[k * 3 + 1] = c.g;
    out[k * 3 + 2] = c.b;
  }
  return out;
}

/**
 * The lake bed and its islands as ONE height-field mesh straight from the
 * server's grid (LARGE: 221 x 125 nodes), vertex-coloured by height and slope:
 * sand → grass → forest → rock → snow, and a seabed that shows through the
 * shallow water. Lit by the scene's sky/sun lights, so weather and time of day
 * will tint it for free. Without a map it falls back to flat island shapes.
 */
export class TerrainMesh {
  private mesh: THREE.Mesh | null = null;
  private readonly material = new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.95, metalness: 0 });
  private readonly fallbackMaterial = new THREE.MeshStandardMaterial({
    color: new THREE.Color('#8fa766'),
    roughness: 1,
    side: THREE.DoubleSide,
  });

  constructor(private readonly scene: THREE.Scene) {}

  build(field: TerrainField, relief: TerrainRelief): void {
    this.clear();
    const landLut = linearLand(TerrainPalette.of(field));
    const seabed = (seabedLut ??= lut(SEABED_STOPS));
    const { cols, rows, cell } = field;
    const count = cols * rows;
    const pos = new Float32Array(count * 3);
    const col = new Float32Array(count * 3);
    const ys = new Float32Array(count);
    for (let j = 0; j < rows; j++) {
      for (let i = 0; i < cols; i++) {
        const k = j * cols + i;
        ys[k] = relief.y(field.node(i, j));
        pos[k * 3] = i * cell;
        pos[k * 3 + 1] = ys[k];
        pos[k * 3 + 2] = j * cell;
      }
    }
    for (let j = 0; j < rows; j++) {
      for (let i = 0; i < cols; i++) {
        const k = j * cols + i;
        const h = field.node(i, j);
        let r: number;
        let g: number;
        let b: number;
        if (h > 0) {
          const li = Math.min(255, (h * 255) | 0) * 3;
          r = landLut[li];
          g = landLut[li + 1];
          b = landLut[li + 2];
          // Slope (rise per run) from the neighbouring nodes: cliffs are rock.
          const sx = (ys[j * cols + Math.min(cols - 1, i + 1)] - ys[j * cols + Math.max(0, i - 1)]) / (2 * cell);
          const sz = (ys[Math.min(rows - 1, j + 1) * cols + i] - ys[Math.max(0, j - 1) * cols + i]) / (2 * cell);
          const slope = Math.hypot(sx, sz);
          const rock = THREE.MathUtils.smoothstep(slope, ROCK_SLOPE_START, ROCK_SLOPE_FULL) * (h > BEACH_TOP ? 0.8 : 0.2);
          r += (ROCK.r - r) * rock;
          g += (ROCK.g - g) * rock;
          b += (ROCK.b - b) * rock;
        } else {
          const si = Math.min(255, (-h * 255) | 0) * 3;
          r = seabed[si];
          g = seabed[si + 1];
          b = seabed[si + 2];
        }
        col[k * 3] = r;
        col[k * 3 + 1] = g;
        col[k * 3 + 2] = b;
      }
    }
    // 16-bit indices when they fit (LARGE: 27 625 nodes), for old WebGL1 GPUs.
    const indexCount = (cols - 1) * (rows - 1) * 6;
    const index = count <= 65535 ? new Uint16Array(indexCount) : new Uint32Array(indexCount);
    let o = 0;
    for (let j = 0; j < rows - 1; j++) {
      for (let i = 0; i < cols - 1; i++) {
        const a = j * cols + i;
        const b = a + cols; // next row (+z)
        const c = a + 1; // next column (+x)
        const d = b + 1;
        // Counter-clockwise seen from above (normals +Y).
        index[o++] = a;
        index[o++] = b;
        index[o++] = c;
        index[o++] = c;
        index[o++] = b;
        index[o++] = d;
      }
    }
    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.BufferAttribute(pos, 3));
    geo.setAttribute('color', new THREE.BufferAttribute(col, 3));
    geo.setIndex(new THREE.BufferAttribute(index, 1));
    geo.computeVertexNormals();
    geo.computeBoundingSphere();
    this.mesh = new THREE.Mesh(geo, this.material);
    this.scene.add(this.mesh);
  }

  /** No height map (older server): flat island shapes from the coastline polygons. */
  buildFallback(islands: readonly Island[]): void {
    this.clear();
    const shapes: THREE.Shape[] = [];
    for (const isl of islands) {
      if (!isl.points || isl.points.length < 3) {
        continue;
      }
      // Mirror y so that, rotated onto the XZ plane, the shape lands at z = world y.
      shapes.push(new THREE.Shape(isl.points.map((p) => new THREE.Vector2(p.x, -p.y))));
    }
    if (!shapes.length) {
      return;
    }
    const geo = new THREE.ShapeGeometry(shapes);
    geo.rotateX(-Math.PI / 2);
    geo.translate(0, 0.06, 0);
    this.mesh = new THREE.Mesh(geo, this.fallbackMaterial);
    this.scene.add(this.mesh);
  }

  clear(): void {
    if (this.mesh) {
      this.scene.remove(this.mesh);
      this.mesh.geometry.dispose();
      this.mesh = null;
    }
  }

  dispose(): void {
    this.clear();
    this.material.dispose();
    this.fallbackMaterial.dispose();
  }
}
