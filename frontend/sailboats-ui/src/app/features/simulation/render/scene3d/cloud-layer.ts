import * as THREE from 'three';
import { CloudCell, GraphicsQuality } from '../../../../store/simulation/simulation.models';
import { hashId } from '../../shared/sim-math';
import { cloudX, cloudY, smoothstep } from '../weather-visuals';
import { createCloudNoiseTexture } from './cloud-noise';
import { createDeckMaterial, createPuffMaterial, DeckUniforms, deckDefines, PuffUniforms, puffDefines, setDefines } from './cloud-shaders';
import { qualityProfile, QualityProfile } from './quality';
import { FrameContext, SceneModule, VIEW_RADIUS } from './scene-types';
import { createSkyMood, skyMood } from './sky-mood';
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
/** Storm-dark bases of the convective cells (× SkyMood.storm). */
const STORM_DIM = 0.3;
/** The silver lining is the sun's colour, paler (silver by day, gold at sunset). */
const SILVER = new THREE.Color(1, 1, 1);
const SILVER_SHARE = 0.4;

// Cloud layers (heights × the lake's cloud scale, like the server's cells).
/** Lake width (a LARGE lake) beyond which cloud heights stop growing, as on the server. */
export const CLOUD_SCALE_MAX_WIDTH = 280;
/** Horizontal reach of a deck round the camera (its far edge stays inside the far plane). */
const DECK_RADIUS = 330;
const STRATUS_HEIGHT = 7;
const ALTOSTRATUS_HEIGHT = 18;
const CIRRUS_HEIGHT = 30;
/** A gale's low deck hangs this share lower, closes up to this cover, and its scud races this many times faster. */
const SCUD_DROP = 0.3;
const SCUD_COVER = 0.8;
const SCUD_SPEED = 3;

interface DeckSpec {
  height: number;
  /** World units per noise tile. */
  tile: number;
  opacity: number;
  /** Drift relative to the wind aloft (the wind grows with height). */
  speed: number;
  /** Fixed pattern rotation (rad); cirrus lies along the wind aloft instead. */
  turn: number;
  cirrus: boolean;
  /** Tones (0 = the shaded base colour .. 1 = the sunlit colour) of the deck's lit and shaded parts. */
  top: number;
  base: number;
  renderOrder: number;
}

// Low to high. The low deck is drawn after the puffs (from below it hides the
// cumulus above it, and from above it lies over the sea); the higher decks
// before them (the puffs are below or punch through them).
const DECKS: readonly DeckSpec[] = [
  { height: STRATUS_HEIGHT, tile: 36, opacity: 0.96, speed: 0.8, turn: 0.6, cirrus: false, top: 0.55, base: 0, renderOrder: 1.5 },
  { height: ALTOSTRATUS_HEIGHT, tile: 48, opacity: 0.8, speed: 1, turn: 2.2, cirrus: false, top: 0.85, base: 0.3, renderOrder: -0.5 },
  { height: CIRRUS_HEIGHT, tile: 60, opacity: 0.5, speed: 1.6, turn: 0, cirrus: true, top: 1, base: 0.7, renderOrder: -0.6 },
];

interface Deck {
  spec: DeckSpec;
  mesh: THREE.Mesh;
  mat: THREE.ShaderMaterial;
  u: DeckUniforms;
}

/**
 * The clouds of the weather model in 3D.
 *
 * - Convective cells (cumulus, congestus, cumulonimbus) are clusters of soft
 *   billboard puffs — ONE InstancedMesh for the whole sky, rebuilt every frame
 *   from the drifting cells (extrapolated between the ~1 Hz updates), nearest
 *   cells first within a per-quality puff budget. Cumulonimbi get a tall dark
 *   tower and a wide flat anvil. Puff colours come from the frame's
 *   environment (white by day, orange at dusk, grey overcast, dark at night
 *   and in storms, lit up by lightning); the puffs have flat bases and, on
 *   medium / high, are shaded as sun-lit balls with a silver lining.
 * - Stratus (the overcast deck; low, dense and racing in a gale), altostratus
 *   and cirrus are decks at three heights: flat layers round the camera cut
 *   out of a tiling noise texture by the layer cover, shaded from below and
 *   lit by the sun, fading into the horizon haze, fixed in the world and
 *   drifting with the wind aloft (cirrus is skipped on low quality). They look
 *   right overhead, so the camera can look up. The share of the low / high
 *   deck the server reports as stratocumulus / cirrocumulus breaks into cells.
 *   A deck the server does not send is not drawn: settled weather has a
 *   clear sky.
 */
export class CloudLayer implements SceneModule {
  private readonly puffGeo = new THREE.PlaneGeometry(1, 1);
  private readonly puffTex: THREE.CanvasTexture;
  private readonly noise: THREE.DataTexture;
  private readonly puffMat: THREE.ShaderMaterial;
  private readonly puffU: PuffUniforms;
  private readonly puffs: THREE.InstancedMesh;
  /** Per puff: its cell's base and top height, and how far it has faded into the haze. */
  private readonly puffCloud: THREE.InstancedBufferAttribute;
  private readonly layouts = new Map<string, Float32Array>();
  private layoutsFor: readonly CloudCell[] | null = null;
  private readonly deckGeo: THREE.CircleGeometry;
  private readonly decks: Deck[];
  private readonly mood = createSkyMood();
  private driftX = 0;
  private driftY = 0;
  private scudX = 0;
  private scudY = 0;

  // Per-frame scratch (no allocation).
  private readonly visIndex = new Int32Array(MAX_CELLS);
  private readonly visDist = new Float32Array(MAX_CELLS);
  private readonly visCount = new Int32Array(MAX_CELLS);
  private readonly m = new THREE.Matrix4();
  private readonly p = new THREE.Vector3();
  private readonly s = new THREE.Vector3();
  private readonly light = new THREE.Color();
  private readonly shade = new THREE.Color();
  private readonly haze = new THREE.Color();
  private readonly c = new THREE.Color();
  private readonly sunDir = new THREE.Vector3();
  private readonly sunTint = new THREE.Color();

  constructor(private readonly scene: THREE.Scene) {
    this.puffTex = makePuffTexture();
    this.noise = createCloudNoiseTexture();
    // Alpha-only puff texture (grey levels); colour comes from the per-puff instance colour.
    this.puffMat = createPuffMaterial(this.puffTex, this.noise);
    this.puffU = this.puffMat.uniforms as PuffUniforms;
    this.puffCloud = new THREE.InstancedBufferAttribute(new Float32Array(MAX_PUFFS * 3), 3);
    this.puffCloud.setUsage(THREE.DynamicDrawUsage);
    this.puffGeo.setAttribute('cloud', this.puffCloud);
    this.puffs = new THREE.InstancedMesh(this.puffGeo, this.puffMat, MAX_PUFFS);
    this.puffs.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    this.puffs.instanceColor = new THREE.InstancedBufferAttribute(new Float32Array(MAX_PUFFS * 3), 3);
    this.puffs.instanceColor.setUsage(THREE.DynamicDrawUsage);
    this.puffs.count = 0;
    this.puffs.frustumCulled = false; // rebuilt every frame around the camera
    this.puffs.renderOrder = 1;
    scene.add(this.puffs);

    this.deckGeo = new THREE.CircleGeometry(DECK_RADIUS, 64);
    this.deckGeo.rotateX(-Math.PI / 2);
    this.decks = DECKS.map((spec) => {
      const mat = createDeckMaterial(this.noise, spec.cirrus);
      const mesh = new THREE.Mesh(this.deckGeo, mat);
      mesh.frustumCulled = false;
      mesh.visible = false;
      mesh.renderOrder = spec.renderOrder;
      scene.add(mesh);
      return { spec, mesh, mat, u: mat.uniforms as DeckUniforms };
    });
  }

  setQuality(profile: QualityProfile): void {
    setDefines(this.puffMat, puffDefines(profile.quality));
    for (const deck of this.decks) {
      setDefines(deck.mat, deckDefines(deck.spec.cirrus, profile.quality));
    }
  }

  update(frame: FrameContext): void {
    skyMood(frame.weather, this.mood);
    const env = frame.env;
    setSrgb(this.light, env.cloudLight);
    setSrgb(this.shade, env.cloudShade);
    // The horizon the clouds melt into: the scene's fog colour (set by the sky), as the sea's.
    const fog = this.scene.fog as THREE.Fog | null;
    if (fog?.color) {
      this.haze.copy(fog.color);
    } else {
      setSrgb(this.haze, env.fogColor);
    }
    const el = env.sun.elevation;
    const az = env.sun.azimuth;
    this.sunDir.set(Math.cos(az) * Math.cos(el), Math.sin(el), Math.sin(az) * Math.cos(el));
    setSrgb(this.sunTint, env.sunColor).lerp(SILVER, SILVER_SHARE).multiplyScalar(0.9 * env.sunlight);
    this.updateDecks(frame);
    this.updatePuffs(frame);
  }

  dispose(): void {
    this.scene.remove(this.puffs);
    this.puffs.dispose();
    this.puffGeo.dispose();
    this.puffMat.dispose();
    this.puffTex.dispose();
    for (const deck of this.decks) {
      this.scene.remove(deck.mesh);
      deck.mat.dispose();
    }
    this.deckGeo.dispose();
    this.noise.dispose();
    this.layouts.clear();
  }

  private updateDecks(frame: FrameContext): void {
    const w = frame.weather;
    const env = frame.env;
    // Height scale of the server's cells: grows with the lake up to LARGE, then
    // stays (mega / giga clouds would otherwise rise out of the view's haze).
    const scale = Math.pow(Math.min(CLOUD_SCALE_MAX_WIDTH / 28, Math.max(1, frame.worldWidth / 28)), 0.25);
    // Wind aloft (veered ~20°), at the server's cell drift speed; the scud runs with the surface wind.
    const aloft = ((frame.windDirection + 20) * Math.PI) / 180;
    const surface = (frame.windDirection * Math.PI) / 180;
    const speed = (0.05 + 0.006 * (w?.windKnots ?? 6)) * Math.sqrt(Math.max(1, frame.worldWidth / 28));
    const dt = frame.dt;
    const scud = this.mood.scud;
    this.driftX += Math.cos(aloft) * speed * dt;
    this.driftY += Math.sin(aloft) * speed * dt;
    this.scudX += Math.cos(surface) * speed * (1 + SCUD_SPEED * scud) * dt;
    this.scudY += Math.sin(surface) * speed * (1 + SCUD_SPEED * scud) * dt;
    const fogAmount = smoothstep(0.1, 0.8, env.fog);
    const storm = this.mood.storm;
    // Exactly the decks the server sends (none when it sends none), plus a gale's scud.
    const layers = w?.layers;
    const covers = [
      Math.max(layers?.stratus ?? 0, SCUD_COVER * scud * (w ? 1 : 0)),
      layers?.altostratus ?? 0,
      frame.quality === 'low' ? 0 : (layers?.cirrus ?? 0),
    ];
    // The parts of the low and the high deck broken into cells: stratocumulus, cirrocumulus.
    const cellular = [layers?.stratocumulus ?? 0, 0, layers?.cirrocumulus ?? 0];
    const cam = frame.camera.position;
    this.decks.forEach((deck, i) => {
      const { spec, mesh, u } = deck;
      const cover = Math.max(0, Math.min(1, covers[i]));
      // Fog hides the sky, decks and all.
      const opacity = spec.opacity * (1 - fogAmount);
      mesh.visible = cover > 0.01 && opacity > 0.01;
      if (!mesh.visible) {
        return;
      }
      const low = i === 0;
      mesh.position.set(cam.x, spec.height * scale * (low ? 1 - SCUD_DROP * scud : 1), cam.z);
      u.uCover.value = cover;
      u.uCells.value = Math.max(0, Math.min(1, cellular[i] / cover));
      u.uOpacity.value = opacity;
      u.uScud.value = low ? scud : 0;
      u.uTopColor.value.copy(this.shade).lerp(this.light, spec.top);
      // Storm and scud: dark, heavy bases.
      const dim = 1 - (spec.cirrus ? 0.15 : 0.45) * storm - (low ? 0.2 * scud : 0);
      u.uBaseColor.value.copy(this.shade).lerp(this.light, spec.base).multiplyScalar(Math.max(0.2, dim));
      u.uHaze.value.copy(this.haze);
      u.uSunDir.value.copy(this.sunDir);
      u.uSunTint.value.copy(this.sunTint);
      u.uFadeEnd.value = DECK_RADIUS;
      // The pattern stays in the world and drifts with the wind: its offset
      // at the camera, in (rotated) tiles, wrapped.
      const k = 1 / spec.tile;
      const turn = spec.cirrus ? aloft : spec.turn;
      const cs = Math.cos(turn);
      const sn = Math.sin(turn);
      u.uScale.value = k;
      u.uRot.value.set(cs, sn, -sn, cs);
      const px = (cam.x - this.driftX * spec.speed) * k;
      const pz = (cam.z - this.driftY * spec.speed) * k;
      u.uOffset.value.set(wrap01(cs * px + sn * pz), wrap01(-sn * px + cs * pz));
      u.uScudOffset.value.set(wrap01((cam.x - this.scudX) * k * 1.9), wrap01((cam.z - this.scudY) * k * 1.9));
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

    const env = frame.env;
    const u = this.puffU;
    u.uSunDir.value.copy(this.sunDir);
    u.uSunTint.value.copy(this.sunTint);
    u.uSunAmt.value = env.sunlight;
    u.uHaze.value.copy(this.haze);
    const fadeStart = Math.min(CLOUD_RANGE - CLOUD_FADE_SPAN, Math.max(CLOUD_FADE_START, env.fogFar * 0.8));
    const cam = frame.camera.position;
    const q = frame.camera.quaternion; // billboards face the camera
    // High quality: puffs on the sunward side of a cloud are lit, the far side shaded.
    const lit = qualityProfile(frame.quality).litClouds ? env.sunlight : 0;
    const sx = this.sunDir.x;
    const sy = this.sunDir.y;
    const sz = this.sunDir.z;
    const stormDim = 1 - STORM_DIM * this.mood.storm;
    const cloud = this.puffCloud.array as Float32Array;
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
        if (h < 0.85) {
          this.c.multiplyScalar(stormDim);
        }
        this.puffs.setColorAt(idx, this.c);
        cloud[idx * 3] = base;
        cloud[idx * 3 + 1] = base + height;
        cloud[idx * 3 + 2] = fade; // melts into the haze in the shader
        idx++;
      }
    }
    this.puffs.count = idx;
    this.puffs.instanceMatrix.needsUpdate = true;
    if (this.puffs.instanceColor) {
      this.puffs.instanceColor.needsUpdate = true;
    }
    this.puffCloud.needsUpdate = true;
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
