import * as THREE from 'three';
import { Lagoon } from '../../../../store/simulation/simulation.models';
import { LAGOON_MAX_DEPTH, lagoonFactor } from './lagoon-zones';
import { Island } from '../../../../store/simulation/simulation.models';
import { TerrainField } from '../terrain-field';
import { BEACH_TOP, ROCK_RGB, TerrainPalette } from '../terrain-palette';
import { snowTable } from '../winter-palette';
import { enhanceAlbedo } from './pbr-albedo';
import { QUALITY_PROFILES, QualityProfile } from './quality';

/**
 * Vertical shape of the terrain in 3D, built once per map: land heights 0..1
 * become rolling hills (a lake district, not the Alps — a gentle curve that
 * keeps lowlands flat, peaks a couple of units tall, a little higher on bigger
 * lakes) smoothed inland so slopes don't turn into spikes; water -1..0 becomes
 * a seabed that is shallow near the shore. Beaches sit just above the water.
 * Every 3D placement (houses, lighthouses, camera clearance) samples the same
 * smoothed grid as the mesh, so nothing floats or sinks.
 */
export class TerrainRelief {
  readonly peak: number;
  readonly depth = 2.4;
  /** Scene Y per grid node (row-major, like the field). */
  private readonly ys: Float32Array;

  constructor(private readonly field: TerrainField) {
    this.peak = Math.max(MIN_PEAK, Math.min(MAX_PEAK, PEAK_AT_MEDIUM * Math.sqrt(field.cell / MEDIUM_CELL)));
    const { cols, rows } = field;
    let ys = new Float32Array(cols * rows);
    for (let j = 0; j < rows; j++) {
      for (let i = 0; i < cols; i++) {
        ys[j * cols + i] = this.y(field.node(i, j));
      }
    }
    // Soften the land: binomial blur of the land nodes (water keeps its seabed),
    // never pushing land below the beach line so the coastline stays put.
    for (let pass = 0; pass < SMOOTH_PASSES; pass++) {
      const out = new Float32Array(ys);
      for (let j = 1; j < rows - 1; j++) {
        for (let i = 1; i < cols - 1; i++) {
          const k = j * cols + i;
          if (field.heights[k] <= 0) {
            continue;
          }
          const sum =
            4 * ys[k] +
            2 * (ys[k - 1] + ys[k + 1] + ys[k - cols] + ys[k + cols]) +
            ys[k - cols - 1] + ys[k - cols + 1] + ys[k + cols - 1] + ys[k + cols + 1];
          out[k] = Math.max(Math.min(ys[k], BEACH_Y), sum / 16);
        }
      }
      ys = out;
    }
    this.ys = ys;
  }

  /**
   * Scene Y of a normalised terrain height (before smoothing). Land gets a low
   * beach berm right at the shore (so sand spits and flat beaches stand just
   * clear of the water instead of being awash), then rises on a gentle curve.
   * Under water the shore shelves gently (beaches, lagoons, bars), then the
   * open water drops away by OPEN_WATER_DROP more (see there).
   */
  y(h: number): number {
    if (h > 0) {
      const t = Math.min(1, h / BERM_SPAN);
      return BERM_Y * t * t * (3 - 2 * t) + this.peak * Math.pow(h, LAND_CURVE);
    }
    const d = -h;
    const u = Math.max(0, Math.min(1, (d - OPEN_WATER_FROM) / (OPEN_WATER_TO - OPEN_WATER_FROM)));
    return -this.depth * Math.pow(d, 0.7) - OPEN_WATER_DROP * u * u * (3 - 2 * u);
  }

  /** Smoothed scene Y of grid node (i, j). */
  nodeY(i: number, j: number): number {
    return this.ys[j * this.field.cols + i];
  }

  /** Scene Y of the ground at world (x, y) — bilinear on the smoothed grid. */
  yAt(x: number, y: number): number {
    const { cols, rows, cell } = this.field;
    const fx = x / cell;
    const fy = y / cell;
    if (!(fx >= 0 && fy >= 0 && fx <= cols - 1 && fy <= rows - 1)) {
      return this.y(-1);
    }
    const i = Math.min(fx | 0, cols - 2);
    const j = Math.min(fy | 0, rows - 2);
    const tx = fx - i;
    const ty = fy - j;
    const ys = this.ys;
    const k = j * cols + i;
    const a = ys[k] + (ys[k + 1] - ys[k]) * tx;
    const b = ys[k + cols] + (ys[k + cols + 1] - ys[k + cols]) * tx;
    return a + (b - a) * ty;
  }
}

/**
 * Open water is deep: past the shelf along the shore (normalised depth
 * OPEN_WATER_FROM, deeper than any lagoon or bar, so the shallows where riders
 * stand keep their depth) the lake bed drops away by up to OPEN_WATER_DROP
 * scene units (15 m at 5 m per unit) by OPEN_WATER_TO. A storm or hurricane
 * sea (up to ~14 m crest to trough) then has the depth to stand up out there
 * instead of breaking over a 3 m bottom, and still piles up and breaks on its
 * way in to a beach. The seabed and water colours follow the normalised
 * depth, so they look as before.
 */
const OPEN_WATER_FROM = 0.09;
const OPEN_WATER_TO = 0.22;
const OPEN_WATER_DROP = 3;

/** Peak height (scene units) on a MEDIUM lake; scales with √cell (bigger islands). */
const PEAK_AT_MEDIUM = 2.6;
const MEDIUM_CELL = 0.42;
const MIN_PEAK = 1.2;
const MAX_PEAK = 4.6;
/**
 * > 1 keeps the lowlands flat and the hills rounded. The map generator
 * already flattens its land (heights^1.7 x 0.72), so a milder curve here and
 * a slightly higher peak keep the hills from turning into a pancake.
 */
const LAND_CURVE = 1.25;
/** Beach berm: land rises this much (scene units) over the first BERM_SPAN of height. */
const BERM_Y = 0.035;
const BERM_SPAN = 0.025;
const SMOOTH_PASSES = 2;
/** Smoothing never lowers land below this (just above the water). */
const BEACH_Y = 0.03;
/**
 * Lagoon floors: clean sand (sRGB), and how far toward the shallow end of the
 * seabed scale they are pulled (the waist-deep middle stays a shade cooler
 * than the rim, so the basin reads as deeper there).
 */
const LAGOON_SAND = new THREE.Color('#dccb94');
const LAGOON_SANDY = 0.72;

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

/**
 * Linear vertex colour (r, g, b per node, row-major) of every grid node: land
 * by height with rock on steep ground (slope from the scene heights `ys`),
 * water by depth with sandy lagoon floors.
 */
function nodeColours(
  field: TerrainField,
  ys: Float32Array,
  lagoons: readonly Lagoon[],
  landLut: Float32Array,
  seabed: Float32Array,
): Float32Array {
  const { cols, rows, cell } = field;
  const col = new Float32Array(cols * rows * 3);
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
        // Lagoon basins keep a clean sandy floor under their knee-deep water.
        const lag = lagoons.length && -h < LAGOON_MAX_DEPTH ? lagoonFactor(lagoons, i * cell, j * cell) : 0;
        const si = Math.min(255, (-h * (1 - LAGOON_SANDY * lag) * 255) | 0) * 3;
        r = seabed[si];
        g = seabed[si + 1];
        b = seabed[si + 2];
        if (lag > 0) {
          const s = 0.55 * lag;
          r += (LAGOON_SAND.r - r) * s;
          g += (LAGOON_SAND.g - g) * s;
          b += (LAGOON_SAND.b - b) * s;
        }
      }
      col[k * 3] = r;
      col[k * 3 + 1] = g;
      col[k * 3 + 2] = b;
    }
  }
  return col;
}

// The palette's sRGB (0..255) land table as linear colours for vertex colours
// (in winter under snow: white ground, snow-dusted forest and rock).
function linearLand(palette: TerrainPalette, winter = false): Float32Array {
  const out = new Float32Array(256 * 3);
  const c = new THREE.Color();
  const land = winter ? snowTable(palette.land) : palette.land;
  for (let k = 0; k < 256; k++) {
    c.setRGB(land[k * 3] / 255, land[k * 3 + 1] / 255, land[k * 3 + 2] / 255, THREE.SRGBColorSpace);
    out[k * 3] = c.r;
    out[k * 3 + 1] = c.g;
    out[k * 3 + 2] = c.b;
  }
  return out;
}

/** Grids up to this many nodes are one mesh (every lake up to LARGE: 221 x 125 = 27 625). */
const SINGLE_MESH_NODES = 65_535;
/** Bigger grids (mega / giga lakes) are cut into square chunks of this many cells a side. */
const CHUNK_CELLS = 64;
/** The terrain never has more vertices than this: a bigger grid is sampled every n-th node. */
export const MAX_TERRAIN_VERTICES = 300_000;
/**
 * Chunks farther than this (world units, beyond their own radius) from the
 * player are hidden: past the fog (VIEW_RADIUS) plus the farthest chase-camera
 * distance (24) and some margin nothing of them shows.
 */
export const TERRAIN_CULL_DISTANCE = 100;

/** One mesh of the terrain and the circle (XZ) it covers, for distance culling. */
interface TerrainPiece {
  mesh: THREE.Mesh;
  cx: number;
  cz: number;
  radius: number;
}

/**
 * The lake bed and its islands as a height-field mesh straight from the
 * server's grid (LARGE: 221 x 125 nodes, one mesh), vertex-coloured by height
 * and slope: sand → grass → forest → rock → snow, and a seabed that shows
 * through the shallow water. Lit by the scene's sky/sun lights, so weather and
 * time of day will tint it for free. Without a map it falls back to flat island
 * shapes.
 *
 * The grids of the mega / giga lakes (up to 601 x 339 nodes) are cut into
 * chunks with seamless (analytic) normals; only the chunks around the player
 * are drawn ({@link updateVisibility}), so the GPU only ever sees a few tens of
 * thousands of vertices of a 12 km lake.
 */
export class TerrainMesh {
  private mesh: THREE.Mesh | null = null;
  private pieces: TerrainPiece[] = [];
  private readonly material = enhanceAlbedo(new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.95, metalness: 0 }), 'terrain');
  /** Medium / high: the same colours plus per-pixel detail (see makeDetailMaterial). */
  private detailMaterial: THREE.MeshStandardMaterial | null = null;
  private profile: QualityProfile = QUALITY_PROFILES.low;
  private readonly fallbackMaterial = new THREE.MeshStandardMaterial({
    color: new THREE.Color('#8fa766'),
    roughness: 1,
    side: THREE.DoubleSide,
  });

  constructor(private readonly scene: THREE.Scene) {}

  setQuality(profile: QualityProfile): void {
    this.profile = profile;
    if (!profile.pbr && this.detailMaterial) {
      this.detailMaterial.dispose();
      this.detailMaterial = null;
    }
    if (this.mesh && this.mesh.material !== this.fallbackMaterial) {
      this.mesh.material = this.landMaterial();
    }
    if (this.mesh) {
      this.mesh.receiveShadow = profile.shadows;
      this.mesh.castShadow = profile.shadows;
    }
    for (const piece of this.pieces) {
      piece.mesh.material = this.landMaterial();
      piece.mesh.receiveShadow = profile.shadows;
      piece.mesh.castShadow = profile.shadows;
    }
  }

  /** Chunked terrain (mega / giga lakes): shows only the chunks near the player. */
  updateVisibility(focusX: number, focusZ: number): void {
    for (const p of this.pieces) {
      p.mesh.visible = Math.hypot(p.cx - focusX, p.cz - focusZ) - p.radius <= TERRAIN_CULL_DISTANCE;
    }
  }

  /** Meshes of the terrain (one up to LARGE, chunks beyond). */
  get meshes(): readonly THREE.Mesh[] {
    return this.mesh ? [this.mesh] : this.pieces.map((p) => p.mesh);
  }

  build(field: TerrainField, relief: TerrainRelief, lagoons: readonly Lagoon[] = [], winter = false): void {
    this.clear();
    const landLut = linearLand(TerrainPalette.of(field), winter);
    const seabed = (seabedLut ??= lut(SEABED_STOPS));
    if (field.cols * field.rows > SINGLE_MESH_NODES) {
      this.buildChunks(field, relief, lagoons, landLut, seabed);
      return;
    }
    const { cols, rows, cell } = field;
    const count = cols * rows;
    const pos = new Float32Array(count * 3);
    const ys = new Float32Array(count);
    for (let j = 0; j < rows; j++) {
      for (let i = 0; i < cols; i++) {
        const k = j * cols + i;
        ys[k] = relief.nodeY(i, j);
        pos[k * 3] = i * cell;
        pos[k * 3 + 1] = ys[k];
        pos[k * 3 + 2] = j * cell;
      }
    }
    const col = nodeColours(field, ys, lagoons, landLut, seabed);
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
    this.mesh = new THREE.Mesh(geo, this.landMaterial());
    this.mesh.receiveShadow = this.profile.shadows;
    this.mesh.castShadow = this.profile.shadows;
    this.scene.add(this.mesh);
  }

  /**
   * Mega / giga grids: square chunks (16-bit indices each) sharing their border
   * vertices, with normals from the whole grid (central differences), so the
   * light runs on across the seams. A grid beyond MAX_TERRAIN_VERTICES is
   * sampled every `step`-th node.
   */
  private buildChunks(
    field: TerrainField,
    relief: TerrainRelief,
    lagoons: readonly Lagoon[],
    landLut: Float32Array,
    seabed: Float32Array,
  ): void {
    const { cols, rows } = field;
    const ys = new Float32Array(cols * rows);
    for (let j = 0; j < rows; j++) {
      for (let i = 0; i < cols; i++) {
        ys[j * cols + i] = relief.nodeY(i, j);
      }
    }
    const colours = nodeColours(field, ys, lagoons, landLut, seabed);
    const step = Math.max(1, Math.ceil(Math.sqrt((cols * rows) / MAX_TERRAIN_VERTICES)));
    const sc = Math.floor((cols - 1) / step) + 1; // sampled grid
    const sr = Math.floor((rows - 1) / step) + 1;
    const cell = field.cell * step;
    for (let cj = 0; cj < sr - 1; cj += CHUNK_CELLS) {
      for (let ci = 0; ci < sc - 1; ci += CHUNK_CELLS) {
        const cw = Math.min(CHUNK_CELLS, sc - 1 - ci) + 1; // vertices across
        const ch = Math.min(CHUNK_CELLS, sr - 1 - cj) + 1;
        const pos = new Float32Array(cw * ch * 3);
        const col = new Float32Array(cw * ch * 3);
        const nrm = new Float32Array(cw * ch * 3);
        for (let b = 0; b < ch; b++) {
          for (let a = 0; a < cw; a++) {
            const i = (ci + a) * step;
            const j = (cj + b) * step;
            const k = j * cols + i;
            const v = (b * cw + a) * 3;
            pos[v] = i * field.cell;
            pos[v + 1] = ys[k];
            pos[v + 2] = j * field.cell;
            col[v] = colours[k * 3];
            col[v + 1] = colours[k * 3 + 1];
            col[v + 2] = colours[k * 3 + 2];
            const i0 = Math.max(0, i - step);
            const i1 = Math.min(cols - 1, i + step);
            const j0 = Math.max(0, j - step);
            const j1 = Math.min(rows - 1, j + step);
            const dx = (ys[j * cols + i1] - ys[j * cols + i0]) / ((i1 - i0) * field.cell);
            const dz = (ys[j1 * cols + i] - ys[j0 * cols + i]) / ((j1 - j0) * field.cell);
            const inv = 1 / Math.hypot(dx, 1, dz);
            nrm[v] = -dx * inv;
            nrm[v + 1] = inv;
            nrm[v + 2] = -dz * inv;
          }
        }
        const index = new Uint16Array((cw - 1) * (ch - 1) * 6);
        let o = 0;
        for (let b = 0; b < ch - 1; b++) {
          for (let a = 0; a < cw - 1; a++) {
            const p = b * cw + a;
            const q = p + cw; // next row (+z)
            // Counter-clockwise seen from above (normals +Y), as in the single mesh.
            index[o++] = p;
            index[o++] = q;
            index[o++] = p + 1;
            index[o++] = p + 1;
            index[o++] = q;
            index[o++] = q + 1;
          }
        }
        const geo = new THREE.BufferGeometry();
        geo.setAttribute('position', new THREE.BufferAttribute(pos, 3));
        geo.setAttribute('color', new THREE.BufferAttribute(col, 3));
        geo.setAttribute('normal', new THREE.BufferAttribute(nrm, 3));
        geo.setIndex(new THREE.BufferAttribute(index, 1));
        geo.computeBoundingSphere();
        const mesh = new THREE.Mesh(geo, this.landMaterial());
        mesh.receiveShadow = this.profile.shadows;
        mesh.castShadow = this.profile.shadows;
        this.scene.add(mesh);
        const x0 = ci * cell;
        const z0 = cj * cell;
        const x1 = (ci + cw - 1) * cell;
        const z1 = (cj + ch - 1) * cell;
        this.pieces.push({ mesh, cx: (x0 + x1) / 2, cz: (z0 + z1) / 2, radius: Math.hypot(x1 - x0, z1 - z0) / 2 });
      }
    }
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
    for (const piece of this.pieces) {
      this.scene.remove(piece.mesh);
      piece.mesh.geometry.dispose();
    }
    this.pieces = [];
  }

  private landMaterial(): THREE.MeshStandardMaterial {
    if (!this.profile.pbr) {
      return this.material;
    }
    return this.detailMaterial ?? (this.detailMaterial = enhanceAlbedo(makeDetailMaterial(), 'terrain-detail'));
  }

  dispose(): void {
    this.clear();
    this.material.dispose();
    this.detailMaterial?.dispose();
    this.fallbackMaterial.dispose();
  }
}

/**
 * Terrain material of the PBR levels: the per-vertex palette colours, plus
 * per-pixel detail — two octaves of value noise breaking up the colour, bare
 * rock on steep slopes, darker wet sand at the waterline (glossier too) — all
 * procedural, no texture files.
 */
function makeDetailMaterial(): THREE.MeshStandardMaterial {
  // The sun should dominate on a clear day: less sky reflection on matte ground.
  const mat = new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.92, metalness: 0, envMapIntensity: 0.55 });
  mat.onBeforeCompile = (shader) => {
    shader.vertexShader = shader.vertexShader
      .replace('#include <common>', `#include <common>
varying vec3 vTerrainPos;
varying vec3 vTerrainNormal;`)
      .replace(
        '#include <begin_vertex>',
        `#include <begin_vertex>
vTerrainPos = (modelMatrix * vec4(transformed, 1.0)).xyz;
vTerrainNormal = normalize(mat3(modelMatrix) * objectNormal);`,
      );
    shader.fragmentShader = shader.fragmentShader
      .replace(
        '#include <common>',
        `#include <common>
varying vec3 vTerrainPos;
varying vec3 vTerrainNormal;
float stHash(vec2 p) { return fract(sin(dot(p, vec2(127.1, 311.7))) * 43758.5453); }
float stNoise(vec2 p) {
  vec2 i = floor(p);
  vec2 f = fract(p);
  vec2 w = f * f * (3.0 - 2.0 * f);
  return mix(mix(stHash(i), stHash(i + vec2(1.0, 0.0)), w.x), mix(stHash(i + vec2(0.0, 1.0)), stHash(i + vec2(1.0, 1.0)), w.x), w.y);
}`,
      )
      .replace(
        '#include <color_fragment>',
        `#include <color_fragment>
float stN = 0.55 * stNoise(vTerrainPos.xz * 2.7) + 0.45 * stNoise(vTerrainPos.xz * 9.0);
diffuseColor.rgb *= 0.86 + 0.28 * stN;
float stSlope = 1.0 - clamp(vTerrainNormal.y, 0.0, 1.0);
float stRock = smoothstep(0.32, 0.6, stSlope) * smoothstep(0.05, 0.25, vTerrainPos.y);
diffuseColor.rgb = mix(diffuseColor.rgb, vec3(0.25, 0.235, 0.215) * (0.8 + 0.4 * stN), stRock * 0.7);
float stWet = (1.0 - smoothstep(0.0, 0.08, vTerrainPos.y)) * smoothstep(-0.55, -0.12, vTerrainPos.y);
diffuseColor.rgb *= 1.0 - 0.3 * stWet;`,
      )
      .replace('#include <roughnessmap_fragment>', `#include <roughnessmap_fragment>
roughnessFactor = mix(roughnessFactor, 0.4, stWet);`);
  };
  mat.customProgramCacheKey = () => 'sailboats-terrain-detail';
  return mat;
}
