import * as THREE from 'three';
import { CloudCell, GraphicsQuality } from '../../../../store/simulation/simulation.models';
import { hashId } from '../../shared/sim-math';
import { cloudX, cloudY } from '../weather-visuals';
import { qualityProfile } from './quality';
import { FrameContext, SceneModule, VIEW_RADIUS } from './scene-types';
import { setSrgb } from './three-color';

/** Upper bound on cloud puffs drawn per frame. */
const PUFF_BUDGET: Readonly<Record<GraphicsQuality, number>> = { low: 120, medium: 220, high: 400 };
const PUFFS_PER_CELL: Readonly<Record<GraphicsQuality, Readonly<Record<CloudCell['type'], number>>>> = {
  low: { cumulus: 5, congestus: 7, cumulonimbus: 12 },
  medium: { cumulus: 7, congestus: 11, cumulonimbus: 20 },
  high: { cumulus: 10, congestus: 16, cumulonimbus: 32 },
};
const MAX_PUFFS = 400;
const LAYOUT_PUFFS = 32;
/** Per puff in a layout: dx, dz (× radius), height 0..1 (base..top), size (× radius), vertical squash, shade bias. */
const STRIDE = 6;
/** Cells whose edge is farther than this from the player are not drawn. */
const CLOUD_RANGE = VIEW_RADIUS + 30;
/**
 * Clouds are not fogged like the sea (sea haze is low; clouds tower above it):
 * they fade into the horizon colour from this distance (at least, or from the
 * fog's far end) over {@link CLOUD_FADE_SPAN}, so they show beyond the haze.
 */
const CLOUD_FADE_START = 30;
const CLOUD_FADE_SPAN = 40;
const MAX_CELLS = 256;
/**
 * Brightness of rain-bearing cells relative to the scene's cloud colours: a
 * cumulonimbus is graphite with only its anvil catching the light, a congestus
 * a darker grey than fair-weather cumulus.
 */
const CB_BODY = 0.42;
const CB_ANVIL = 0.78;
const CONGESTUS_DIM = 0.72;

// Cloud layers (heights × the lake's cloud scale, like the server's cells).
/** Lake width (a LARGE lake) beyond which cloud heights stop growing, as on the server. */
export const CLOUD_SCALE_MAX_WIDTH = 280;
const LAYER_SIZE = 260;
const STRATUS_HEIGHT = 7;
const ALTOSTRATUS_HEIGHT = 18;
const CIRRUS_HEIGHT = 30;

interface Layer {
  mesh: THREE.Mesh;
  mat: THREE.MeshBasicMaterial;
  tex: THREE.CanvasTexture;
  repeat: number;
  height: number;
}

/**
 * The clouds of the weather model in 3D.
 *
 * - Convective cells (cumulus, congestus, cumulonimbus) are clusters of soft
 *   billboard puffs — ONE InstancedMesh for the whole sky, rebuilt every frame
 *   from the drifting cells (extrapolated between the ~1 Hz updates), nearest
 *   cells first within a per-quality puff budget. Cumulonimbi get a tall tower,
 *   a wide flat anvil and a dark base. Puff colours come from the frame's
 *   environment (white by day, orange at dusk, grey overcast, dark at night,
 *   lit up by lightning).
 * - Stratus, altostratus and cirrus are textured layers at three heights whose
 *   opacity follows the layer cover; their texture stays fixed in the world and
 *   drifts with the wind aloft (cirrus is skipped on low quality).
 */
export class CloudLayer implements SceneModule {
  private readonly puffGeo = new THREE.PlaneGeometry(1, 1);
  private readonly puffTex: THREE.CanvasTexture;
  private readonly puffMat: THREE.MeshBasicMaterial;
  private readonly puffs: THREE.InstancedMesh;
  private readonly layouts = new Map<string, Float32Array>();
  private layoutsFor: readonly CloudCell[] | null = null;
  private readonly layers: Layer[];
  private driftX = 0;
  private driftY = 0;

  // Per-frame scratch (no allocation).
  private readonly visIndex = new Int32Array(MAX_CELLS);
  private readonly visDist = new Float32Array(MAX_CELLS);
  private readonly visCount = new Int32Array(MAX_CELLS);
  private readonly m = new THREE.Matrix4();
  private readonly p = new THREE.Vector3();
  private readonly s = new THREE.Vector3();
  private readonly light = new THREE.Color();
  private readonly shade = new THREE.Color();
  private readonly horizon = new THREE.Color();
  private readonly c = new THREE.Color();

  constructor(private readonly scene: THREE.Scene) {
    this.puffTex = makePuffTexture();
    this.puffMat = new THREE.MeshBasicMaterial({
      // Alpha-only texture (grey levels): no dark fringes from premultiplied
      // canvas pixels; colour comes from the per-puff instance colour.
      alphaMap: this.puffTex,
      transparent: true,
      opacity: 0.85,
      depthWrite: false,
      fog: false, // faded per puff toward the horizon instead (see CLOUD_FADE_START)
    });
    this.puffs = new THREE.InstancedMesh(this.puffGeo, this.puffMat, MAX_PUFFS);
    this.puffs.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    this.puffs.instanceColor = new THREE.InstancedBufferAttribute(new Float32Array(MAX_PUFFS * 3), 3);
    this.puffs.instanceColor.setUsage(THREE.DynamicDrawUsage);
    this.puffs.count = 0;
    this.puffs.frustumCulled = false; // rebuilt every frame around the camera
    this.puffs.renderOrder = 1;
    scene.add(this.puffs);

    this.layers = [
      this.makeLayer(makeLayerTexture(0.32, 1, 1), 5, STRATUS_HEIGHT),
      this.makeLayer(makeLayerTexture(0.46, 1, 2), 4, ALTOSTRATUS_HEIGHT),
      this.makeLayer(makeLayerTexture(0.5, 1, 7), 3, CIRRUS_HEIGHT),
    ];
  }

  update(frame: FrameContext): void {
    this.updateLayers(frame);
    this.updatePuffs(frame);
  }

  dispose(): void {
    this.scene.remove(this.puffs);
    this.puffs.dispose();
    this.puffGeo.dispose();
    this.puffMat.dispose();
    this.puffTex.dispose();
    for (const layer of this.layers) {
      this.scene.remove(layer.mesh);
      layer.mesh.geometry.dispose();
      layer.mat.dispose();
      layer.tex.dispose();
    }
    this.layouts.clear();
  }

  private makeLayer(tex: THREE.CanvasTexture, repeat: number, height: number): Layer {
    tex.wrapS = THREE.RepeatWrapping;
    tex.wrapT = THREE.RepeatWrapping;
    tex.repeat.set(repeat, repeat);
    const geo = new THREE.PlaneGeometry(LAYER_SIZE, LAYER_SIZE);
    geo.rotateX(-Math.PI / 2);
    const mat = new THREE.MeshBasicMaterial({
      alphaMap: tex,
      transparent: true,
      opacity: 0,
      depthWrite: false,
      side: THREE.DoubleSide,
      fog: true,
    });
    const mesh = new THREE.Mesh(geo, mat);
    mesh.frustumCulled = false;
    mesh.visible = false;
    this.scene.add(mesh);
    return { mesh, mat, tex, repeat, height };
  }

  private updateLayers(frame: FrameContext): void {
    const w = frame.weather;
    const env = frame.env;
    // Height scale of the server's cells: grows with the lake up to LARGE, then
    // stays (mega / giga clouds would otherwise rise out of the view's haze).
    const scale = Math.pow(Math.min(CLOUD_SCALE_MAX_WIDTH / 28, Math.max(1, frame.worldWidth / 28)), 0.25);
    // Wind aloft (veered ~20°), at the server's cell drift speed.
    const aloft = ((frame.windDirection + 20) * Math.PI) / 180;
    const speed = (0.05 + 0.006 * (w?.windKnots ?? 6)) * Math.sqrt(Math.max(1, frame.worldWidth / 28));
    this.driftX += Math.cos(aloft) * speed * frame.dt;
    this.driftY += Math.sin(aloft) * speed * frame.dt;
    const covers = [w?.layers?.stratus ?? 0, w?.layers?.altostratus ?? 0, frame.quality === 'low' ? 0 : (w?.layers?.cirrus ?? 0)];
    const opacities = [0.92, 0.6, 0.5];
    const tones = [0.25, 0.6, 1];
    setSrgb(this.light, env.cloudLight);
    setSrgb(this.shade, env.cloudShade);
    this.layers.forEach((layer, i) => {
      const opacity = Math.max(0, Math.min(1, covers[i])) * opacities[i];
      layer.mesh.visible = opacity > 0.01;
      if (!layer.mesh.visible) {
        return;
      }
      layer.mat.opacity = opacity;
      layer.mat.color.copy(this.shade).lerp(this.light, tones[i]);
      layer.mesh.position.set(frame.focusX, layer.height * scale, frame.focusY);
      // Keep the pattern fixed in the world (the plane follows the player) and
      // let it drift with the wind aloft.
      const k = layer.repeat / LAYER_SIZE;
      layer.tex.offset.set(wrap01((frame.focusX - this.driftX) * k), wrap01(-(frame.focusY - this.driftY) * k));
    });
  }

  private updatePuffs(frame: FrameContext): void {
    const w = frame.weather;
    const cells = w?.clouds;
    if (!cells || !cells.length) {
      this.puffs.count = 0;
      return;
    }
    if (cells !== this.layoutsFor) {
      this.layoutsFor = cells;
      this.pruneLayouts(cells);
    }
    const age = frame.cloudAge;
    const { focusX, focusY } = frame;

    // Cells within range, nearest first (insertion sort: a few dozen at most).
    let n = 0;
    for (let i = 0; i < cells.length && n < MAX_CELLS; i++) {
      const cell = cells[i];
      const d = Math.hypot(cloudX(cell, age) - focusX, cloudY(cell, age) - focusY) - cell.r;
      if (d > CLOUD_RANGE) {
        continue;
      }
      let k = n++;
      while (k > 0 && this.visDist[k - 1] > d) {
        this.visDist[k] = this.visDist[k - 1];
        this.visIndex[k] = this.visIndex[k - 1];
        k--;
      }
      this.visDist[k] = d;
      this.visIndex[k] = i;
    }
    // Share the puff budget out from the nearest cell outward.
    const quality = frame.quality;
    let budget = PUFF_BUDGET[quality] ?? PUFF_BUDGET.medium;
    for (let v = 0; v < n; v++) {
      const want = PUFFS_PER_CELL[quality][cells[this.visIndex[v]].type] ?? 6;
      const take = Math.max(0, Math.min(want, budget));
      this.visCount[v] = take;
      budget -= take;
    }

    setSrgb(this.light, frame.env.cloudLight);
    setSrgb(this.shade, frame.env.cloudShade);
    setSrgb(this.horizon, frame.env.fogColor);
    const fadeStart = Math.min(CLOUD_RANGE - CLOUD_FADE_SPAN, Math.max(CLOUD_FADE_START, frame.env.fogFar * 0.8));
    const cam = frame.camera.position;
    const q = frame.camera.quaternion; // billboards face the camera
    // High quality: puffs on the sunward side of a cloud are lit, the far side shaded.
    const lit = qualityProfile(frame.quality).litClouds ? frame.env.sunlight : 0;
    const el = frame.env.sun.elevation;
    const az = frame.env.sun.azimuth;
    const sx = Math.cos(az) * Math.cos(el);
    const sy = Math.sin(el);
    const sz = Math.sin(az) * Math.cos(el);
    let idx = 0;
    // Draw far to near so the soft edges blend roughly in order.
    for (let v = n - 1; v >= 0; v--) {
      const count = this.visCount[v];
      if (count === 0) {
        continue;
      }
      const cell = cells[this.visIndex[v]];
      const layout = this.layout(cell);
      const cx = cloudX(cell, age);
      const cy = cloudY(cell, age);
      const r = cell.r;
      const base = cell.base;
      const height = Math.max(0.5, cell.top - cell.base);
      const grow = 0.35 + 0.65 * Math.max(0, Math.min(1, cell.life));
      const cb = cell.type === 'cumulonimbus';
      const congestus = cell.type === 'congestus';
      for (let j = 0; j < count; j++) {
        const o = j * STRIDE;
        const h = layout[o + 2];
        const size = layout[o + 3] * r * grow;
        this.p.set(cx + layout[o] * r, base + h * height, cy + layout[o + 1] * r);
        const fade = Math.max(0, Math.min(1, (this.p.distanceTo(cam) - fadeStart) / CLOUD_FADE_SPAN));
        this.m.compose(this.p, q, this.s.set(size, size * layout[o + 4], 1));
        this.puffs.setMatrixAt(idx, this.m);
        let tone = h * 0.75 + 0.25 + layout[o + 5];
        if (lit > 0) {
          // Offset of the puff from the cloud's core, against the sun direction.
          const ox = layout[o];
          const oy = ((h - 0.45) * height) / r;
          const oz = layout[o + 1];
          const len = Math.hypot(ox, oy, oz) || 1;
          tone += 0.35 * lit * ((ox * sx + oy * sy + oz * sz) / len);
        }
        tone = Math.max(0, Math.min(1, tone));
        this.c.copy(this.shade).lerp(this.light, tone);
        if (cb) {
          // Graphite tower with a dark base; only the anvil is lighter.
          this.c.multiplyScalar(h > 0.85 ? CB_ANVIL : CB_BODY * (0.75 + 0.5 * h));
        } else if (congestus) {
          this.c.multiplyScalar(CONGESTUS_DIM * (0.85 + 0.3 * h));
        }
        this.c.lerp(this.horizon, fade * fade);
        this.puffs.setColorAt(idx, this.c);
        idx++;
      }
    }
    this.puffs.count = idx;
    this.puffs.instanceMatrix.needsUpdate = true;
    if (this.puffs.instanceColor) {
      this.puffs.instanceColor.needsUpdate = true;
    }
  }

  // Deterministic puff arrangement of one cell (from its id), cached.
  private layout(cell: CloudCell): Float32Array {
    let l = this.layouts.get(cell.id);
    if (l) {
      return l;
    }
    l = new Float32Array(LAYOUT_PUFFS * STRIDE);
    let seed = hashId(cell.id) || 1;
    const rand = () => {
      seed ^= seed << 13;
      seed ^= seed >>> 17;
      seed ^= seed << 5;
      return ((seed >>> 0) % 100000) / 100000;
    };
    for (let j = 0; j < LAYOUT_PUFFS; j++) {
      const a = rand() * Math.PI * 2;
      let u: number;
      let h: number;
      let size: number;
      let squash: number;
      if (cell.type === 'cumulonimbus') {
        if (j % 5 < 3) {
          // Tower: many smaller, overlapping puffs.
          u = Math.sqrt(rand()) * 0.5;
          h = rand() * 0.84;
          size = 0.32 + rand() * 0.2;
          squash = 0.95;
        } else {
          // Anvil: wide and flat at the top.
          u = 0.3 + rand() * 1.1;
          h = 0.86 + rand() * 0.14;
          size = 0.55 + rand() * 0.3;
          squash = 0.4;
        }
      } else if (cell.type === 'congestus') {
        u = Math.sqrt(rand()) * 0.65;
        h = rand() * (1 - 0.35 * u);
        size = 0.38 + rand() * 0.25;
        squash = 0.9;
      } else {
        u = Math.sqrt(rand()) * 0.75;
        h = (0.1 + 0.9 * rand()) * (1 - 0.55 * u);
        size = (0.55 + 0.3 * rand()) * (1 - 0.25 * u);
        squash = 0.85;
      }
      const o = j * STRIDE;
      l[o] = Math.cos(a) * u;
      l[o + 1] = Math.sin(a) * u;
      l[o + 2] = h;
      l[o + 3] = size;
      l[o + 4] = squash;
      l[o + 5] = (rand() - 0.5) * 0.2;
    }
    this.layouts.set(cell.id, l);
    return l;
  }

  private pruneLayouts(cells: readonly CloudCell[]): void {
    if (this.layouts.size <= cells.length) {
      return;
    }
    const alive = new Set(cells.map((c) => c.id));
    for (const id of this.layouts.keys()) {
      if (!alive.has(id)) {
        this.layouts.delete(id);
      }
    }
  }
}

function wrap01(v: number): number {
  return v - Math.floor(v);
}

// A soft, lumpy puff as an ALPHA map (grey = opacity on an opaque black
// canvas): a gaussian-like falloff with a few lumps, no hard rim.
function makePuffTexture(): THREE.CanvasTexture {
  const size = 128;
  const c = document.createElement('canvas');
  c.width = size;
  c.height = size;
  const ctx = c.getContext('2d');
  if (ctx) {
    ctx.fillStyle = '#000';
    ctx.fillRect(0, 0, size, size);
    ctx.globalCompositeOperation = 'lighter';
    const blobs: [number, number, number][] = [
      [0.5, 0.52, 0.46],
      [0.36, 0.52, 0.28],
      [0.64, 0.5, 0.28],
      [0.5, 0.38, 0.3],
      [0.42, 0.64, 0.24],
      [0.6, 0.64, 0.24],
    ];
    for (const [bx, by, br] of blobs) {
      const g = ctx.createRadialGradient(bx * size, by * size, 0, bx * size, by * size, br * size);
      g.addColorStop(0, 'rgb(70, 70, 70)');
      g.addColorStop(0.35, 'rgb(52, 52, 52)');
      g.addColorStop(0.7, 'rgb(18, 18, 18)');
      g.addColorStop(1, 'rgb(0, 0, 0)');
      ctx.fillStyle = g;
      ctx.fillRect(0, 0, size, size);
    }
  }
  return new THREE.CanvasTexture(c);
}

/**
 * Tileable cloud-layer alpha map: opacity (grey level) from a periodic
 * value-noise fbm, thresholded at `cover`. `stretchY` > 1 draws long streaks (cirrus).
 */
function makeLayerTexture(cover: number, stretchX: number, stretchY: number): THREE.CanvasTexture {
  const size = 256;
  const c = document.createElement('canvas');
  c.width = size;
  c.height = size;
  const ctx = c.getContext('2d');
  if (ctx) {
    const img = ctx.createImageData(size, size);
    const lattices = [4, 8, 16, 32].map((p) => {
      const g = new Float32Array(p * p);
      for (let i = 0; i < g.length; i++) {
        g[i] = Math.random();
      }
      return { p, g };
    });
    for (let y = 0; y < size; y++) {
      for (let x = 0; x < size; x++) {
        let n = 0;
        let amp = 0.5;
        let norm = 0;
        for (const { p, g } of lattices) {
          // Periodic bilinear value noise; streaks stretch one axis.
          const px = Math.max(1, Math.round(p / stretchX));
          const py = Math.max(1, Math.round(p / stretchY));
          const fx = (x / size) * px;
          const fy = (y / size) * py;
          const ix = Math.floor(fx) % px;
          const iy = Math.floor(fy) % py;
          const tx = fx - Math.floor(fx);
          const ty = fy - Math.floor(fy);
          const ix1 = (ix + 1) % px;
          const iy1 = (iy + 1) % py;
          const s = (t: number) => t * t * (3 - 2 * t);
          const a = g[iy * p + ix] + (g[iy * p + ix1] - g[iy * p + ix]) * s(tx);
          const b = g[iy1 * p + ix] + (g[iy1 * p + ix1] - g[iy1 * p + ix]) * s(tx);
          n += (a + (b - a) * s(ty)) * amp;
          norm += amp;
          amp *= 0.5;
        }
        n /= norm;
        const alpha = Math.max(0, Math.min(1, (n - (1 - cover) * 0.75) / 0.35));
        const o = (y * size + x) * 4;
        // Alpha map: opacity in the grey level, the pixel itself opaque.
        const v = Math.round(alpha * 255);
        img.data[o] = v;
        img.data[o + 1] = v;
        img.data[o + 2] = v;
        img.data[o + 3] = 255;
      }
    }
    ctx.putImageData(img, 0, 0);
  }
  return new THREE.CanvasTexture(c);
}
