import * as THREE from 'three';
import { CloudCell, GraphicsQuality } from '../../../../store/simulation/simulation.models';
import { hashId } from '../../shared/sim-math';
import { cloudX, cloudY } from '../weather-visuals';
import {
  ALTOCUMULUS_DECK,
  CIRROCUMULUS_DECK,
  CloudKind,
  createDeckCloud,
  DeckCloud,
  DeckCloudSpec,
  fillLayout,
  FRACTUS_DECK,
  LAYOUT_PUFFS,
  placeDeckClouds,
  PUFF_STRIDE,
  STRATOCUMULUS_DECK,
  VOL_ANVIL,
  VOL_SELF,
} from './cloud-field';
import { createCloudNoiseTexture } from './cloud-noise';
import { createDeckMaterial, createPuffMaterial, DeckUniforms, deckDefines, PuffUniforms, puffDefines, setDefines } from './cloud-shaders';
import { QualityProfile } from './quality';
import { FrameContext, SceneModule, VIEW_RADIUS } from './scene-types';
import { createSkyMood, skyMood } from './sky-mood';
import { setSrgb } from './three-color';

// Math through module-level aliases (cheap per-frame loops in any sandbox, see boids.ts).
const { cos, floor, hypot, max, min, pow, round, sin, sqrt } = Math;

/** Upper bound on the convective cells' puffs drawn per frame. */
const PUFF_BUDGET: Readonly<Record<GraphicsQuality, number>> = { low: 120, medium: 220, high: 400 };
const PUFFS_PER_CELL: Readonly<Record<GraphicsQuality, Readonly<Record<CloudCell['type'], number>>>> = {
  low: { cumulus: 5, congestus: 7, cumulonimbus: 12 },
  medium: { cumulus: 7, congestus: 11, cumulonimbus: 20 },
  high: { cumulus: 10, congestus: 16, cumulonimbus: 32 },
};
/** Upper bound on the puffs of the broken decks' clouds drawn per frame. */
export const DECK_PUFF_BUDGET: Readonly<Record<GraphicsQuality, number>> = { low: 64, medium: 128, high: 220 };
const MAX_CELL_PUFFS = 400;
const MAX_DECK_PUFFS = 220;
/** Deck clouds placed round the camera per frame at most (before culling). */
const MAX_DECK_CLOUDS = 512;
const MAX_CELLS = 256;
/** Cells whose edge is farther than this from the player are not drawn. */
const CLOUD_RANGE = VIEW_RADIUS + 30;
/**
 * Clouds are not fogged like the sea (sea haze is low; clouds tower above it):
 * they fade into the horizon colour from this distance (at least, or from the
 * fog's far end) over {@link CLOUD_FADE_SPAN}, so they show beyond the haze.
 * A higher deck's clouds reach and fade farther.
 */
const CLOUD_FADE_START = 30;
const CLOUD_FADE_SPAN = 40;
/**
 * Brightness of rain-bearing cells relative to the scene's cloud colours: a
 * cumulonimbus is graphite with only its anvil catching the light, a congestus
 * a darker grey than fair-weather cumulus (the shading darkens their bases
 * further).
 */
const CB_BODY = 0.74;
const CB_ANVIL = 0.92;
const CONGESTUS_DIM = 0.86;
/** Storm-dark bases of the convective cells (× SkyMood.storm). */
const STORM_DIM = 0.25;
/** The silver lining is the sun's colour, paler (silver by day, gold at sunset). */
const SILVER = new THREE.Color(1, 1, 1);
const SILVER_SHARE = 0.4;
/** Even without direct sun a cloud's lit side is this far toward the sunlit colour (the sky above, the moon). */
const DIRECT_MIN = 0.25;
/** The clouds are never lit from lower than this (rad): at dusk and at night the sky above lights them. */
const LIGHT_MIN_ELEVATION = 0.12;

/**
 * How a kind of cloud is shaded: its volume (× its radius across, × its depth
 * up), brightness, opacity and optical density (thick towers dark away from the
 * sun, thin cloudlets nearly see-through).
 */
interface Look {
  across: number;
  up: number;
  tone: number;
  alpha: number;
  density: number;
}

const LOOK: Readonly<Record<CloudKind, Look>> = {
  cumulus: { across: 0.95, up: 1, tone: 1, alpha: 1, density: 1 },
  congestus: { across: 0.8, up: 1, tone: CONGESTUS_DIM, alpha: 1, density: 1.1 },
  cumulonimbus: { across: 1.3, up: 0.9, tone: CB_BODY, alpha: 1, density: 1.2 },
  stratocumulus: { across: 1, up: 1, tone: 0.93, alpha: 0.95, density: 0.8 },
  fractus: { across: 1, up: 1, tone: 0.8, alpha: 0.8, density: 0.5 },
  altocumulus: { across: 1, up: 1, tone: 0.97, alpha: 0.9, density: 0.45 },
  cirrocumulus: { across: 1, up: 1, tone: 1, alpha: 0.8, density: 0.2 },
};

// Cloud layers (heights × the lake's cloud scale, like the server's cells).
/** Lake width (a LARGE lake) beyond which cloud heights stop growing, as on the server. */
export const CLOUD_SCALE_MAX_WIDTH = 280;
/** Horizontal reach of a deck round the camera (its far edge stays inside the far plane). */
const DECK_RADIUS = 330;
/** The low deck at the cumulus' base: high enough over the camera to be seen from below, not edge-on. */
const STRATUS_HEIGHT = 9;
const ALTOSTRATUS_HEIGHT = 18;
const CIRRUS_HEIGHT = 30;
/** A gale's low deck hangs this share lower, closes up to this cover, and its scud races this many times faster. */
const SCUD_DROP = 0.3;
const SCUD_COVER = 0.8;
const SCUD_SPEED = 3;
/** The low deck closes into a smooth ceiling from this cover to full overcast at this one. */
const CEILING_FROM = 0.55;
const CEILING_FULL = 0.95;
/** Share of the low deck's broken clouds a closed ceiling takes in (the rest: dark bases and fractus under it). */
const CEILING_HIDES = 0.8;
/** Altostratus is a smooth veil from this cover to this; its thin and broken part is altocumulus. */
const VEIL_FROM = 0.25;
const VEIL_FULL = 0.9;
const VEIL_HIDES = 0.8;
/** The veil hides this share of what is behind it at its full opacity. */
const VEIL_OCCLUDES = 0.9;

// Draw order (all transparent, no depth writes): cirrus, the altostratus
// veil, the clouds above the low deck, the cells; then the low ceiling and the
// clouds in and under it — those first when the camera is above the ceiling.
const ORDER_CIRRUS = -0.6;
const ORDER_VEIL = -0.5;
const ORDER_UPPER = 0.9;
const ORDER_CELLS = 1;
const ORDER_CEILING_BELOW = 1.5;
const ORDER_LOWER_BELOW = 1.6;
const ORDER_CEILING_ABOVE = 0.5;
const ORDER_LOWER_ABOVE = 0.4;

interface DeckSpec {
  height: number;
  /** World units per noise tile: cirrus streaks, or a smooth sheet's broad mottling. */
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
}

// Low to high: the overcast ceiling, the altostratus veil, cirrus.
const DECKS: readonly DeckSpec[] = [
  { height: STRATUS_HEIGHT, tile: 420, opacity: 0.96, speed: 0.8, turn: 0.6, cirrus: false, top: 0.55, base: 0 },
  { height: ALTOSTRATUS_HEIGHT, tile: 520, opacity: 0.8, speed: 1, turn: 2.2, cirrus: false, top: 0.85, base: 0.3 },
  { height: CIRRUS_HEIGHT, tile: 60, opacity: 0.5, speed: 1.6, turn: 0, cirrus: true, top: 1, base: 0.7 },
];

interface Deck {
  spec: DeckSpec;
  mesh: THREE.Mesh;
  mat: THREE.ShaderMaterial;
  u: DeckUniforms;
}

/** A broken deck drawn as separate clouds. */
interface BrokenDeck {
  spec: DeckCloudSpec;
  /** Horizontal reach round the camera (world units); the clouds fade out toward it. */
  range: number;
  /** Above the low deck (drawn before the cells), or in and under it (drawn round the low ceiling). */
  upper: boolean;
  /** Puffs per cloud: a few big ones. */
  puffs: Readonly<Record<GraphicsQuality, number>>;
}

const SC = 0;
const FRACTUS = 1;
const AC = 2;
const CC = 3;
const BROKEN: readonly BrokenDeck[] = [
  { spec: STRATOCUMULUS_DECK, range: 100, upper: false, puffs: { low: 4, medium: 6, high: 9 } },
  { spec: FRACTUS_DECK, range: 100, upper: false, puffs: { low: 2, medium: 3, high: 4 } },
  { spec: ALTOCUMULUS_DECK, range: 140, upper: true, puffs: { low: 3, medium: 4, high: 5 } },
  { spec: CIRROCUMULUS_DECK, range: 170, upper: true, puffs: { low: 2, medium: 3, high: 4 } },
];

/** Floats staged per puff: centre (3), width and height (2), cloud (4), shape (4), tint (3). */
const STAGE = 16;
/** Sort keys: a rounded distance × KEY + the index. */
const KEY = 65536;

/**
 * One InstancedMesh of camera-facing puffs, rebuilt every frame: puffs are
 * staged in any order, then written far to near so their soft edges blend in
 * order.
 */
class PuffBatch {
  readonly mesh: THREE.InstancedMesh;
  readonly stage: Float32Array;
  private readonly geo = new THREE.PlaneGeometry(1, 1);
  private readonly cloud: THREE.InstancedBufferAttribute;
  private readonly shape: THREE.InstancedBufferAttribute;
  private readonly tint: THREE.InstancedBufferAttribute;
  private readonly keys: Float64Array;
  private n = 0;

  constructor(
    mat: THREE.ShaderMaterial,
    private readonly capacity: number,
    renderOrder: number,
  ) {
    this.cloud = dynamicAttribute(capacity, 4);
    this.shape = dynamicAttribute(capacity, 4);
    this.tint = dynamicAttribute(capacity, 3);
    this.geo.setAttribute('cloud', this.cloud);
    this.geo.setAttribute('shape', this.shape);
    this.geo.setAttribute('tint', this.tint);
    this.mesh = new THREE.InstancedMesh(this.geo, mat, capacity);
    this.mesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    this.mesh.count = 0;
    this.mesh.frustumCulled = false; // rebuilt every frame round the camera
    this.mesh.renderOrder = renderOrder;
    this.stage = new Float32Array(capacity * STAGE);
    this.keys = new Float64Array(capacity);
  }

  begin(): void {
    this.n = 0;
  }

  /** Room for a puff `dist` from the camera: its offset in `stage`, or -1 when the batch is full. */
  slot(dist: number): number {
    if (this.n >= this.capacity) {
      return -1;
    }
    const i = this.n++;
    this.keys[i] = round(dist * 64) * KEY + i;
    return i * STAGE;
  }

  /** Writes the staged puffs far to near, facing the camera (its world right, up and back axes). */
  end(right: THREE.Vector3, up: THREE.Vector3, back: THREE.Vector3): void {
    const n = this.n;
    const keys = this.keys.subarray(0, n);
    keys.sort();
    const st = this.stage;
    const mat = this.mesh.instanceMatrix.array as Float32Array;
    const cl = this.cloud.array as Float32Array;
    const sh = this.shape.array as Float32Array;
    const ti = this.tint.array as Float32Array;
    for (let k = 0; k < n; k++) {
      const s = (keys[n - 1 - k] % KEY) * STAGE;
      const w = st[s + 3];
      const h = st[s + 4];
      const m = k * 16;
      mat[m] = right.x * w;
      mat[m + 1] = right.y * w;
      mat[m + 2] = right.z * w;
      mat[m + 3] = 0;
      mat[m + 4] = up.x * h;
      mat[m + 5] = up.y * h;
      mat[m + 6] = up.z * h;
      mat[m + 7] = 0;
      mat[m + 8] = back.x;
      mat[m + 9] = back.y;
      mat[m + 10] = back.z;
      mat[m + 11] = 0;
      mat[m + 12] = st[s];
      mat[m + 13] = st[s + 1];
      mat[m + 14] = st[s + 2];
      mat[m + 15] = 1;
      const a = k * 4;
      cl[a] = st[s + 5];
      cl[a + 1] = st[s + 6];
      cl[a + 2] = st[s + 7];
      cl[a + 3] = st[s + 8];
      sh[a] = st[s + 9];
      sh[a + 1] = st[s + 10];
      sh[a + 2] = st[s + 11];
      sh[a + 3] = st[s + 12];
      const t = k * 3;
      ti[t] = st[s + 13];
      ti[t + 1] = st[s + 14];
      ti[t + 2] = st[s + 15];
    }
    this.mesh.count = n;
    this.mesh.instanceMatrix.needsUpdate = true;
    this.cloud.needsUpdate = true;
    this.shape.needsUpdate = true;
    this.tint.needsUpdate = true;
  }

  dispose(scene: THREE.Scene): void {
    scene.remove(this.mesh);
    this.mesh.dispose();
    this.geo.dispose();
  }
}

/**
 * The clouds of the weather model in 3D: separate, sun-lit 3D clouds, plus
 * smooth sheets where the sky closes up and fibrous cirrus high above.
 *
 * - Every cloud is a cluster of soft camera-facing puffs shaded as ONE volume
 *   (see createPuffMaterial): sunlit, bright rounded tops on the sun's side,
 *   darker flat bases and shaded sides, darker crevices between the puffs, a
 *   silver lining toward the sun, in the frame's colours (white by day,
 *   orange at dusk, grey overcast, dark at night and in storms, lit up by
 *   lightning). Three InstancedMeshes hold them all, rebuilt every frame and
 *   drawn far to near: the convective cells, and the broken decks' clouds
 *   above and in the low deck. Only clouds in view are built, nearest first
 *   within per-quality puff budgets.
 * - Convective cells (cumulus, congestus, cumulonimbus) come from the server
 *   (drifting, extrapolated between the ~1 Hz updates): cauliflower domes,
 *   towers, and a cumulonimbus' tall dark tower with its anvil spreading
 *   downwind.
 * - The decks the server reports (stratus, altostratus, cirrus, with their
 *   stratocumulus / cirrocumulus shares) are broken into few, big clouds
 *   (see placeDeckClouds): stratocumulus rafts and ragged fractus low,
 *   altocumulus patches in a thin or broken altostratus deck, small
 *   cirrocumulus patches high; their cover sets how many clouds there are and
 *   how big, fixed in the drifting air (a gale's scud racing with the surface
 *   wind).
 * - Toward full cover the low deck closes into a smooth overcast ceiling (a
 *   few dark bases and fractus under it) and a thick altostratus into a
 *   smooth veil; cirrus stays a thin fibrous deck (skipped on low quality
 *   with its cirrocumulus). The sheets lie round the camera, fade into the
 *   horizon haze and drift with the wind. Fog hides the sky; a deck the
 *   server does not send is not drawn: settled weather has a clear sky.
 */
export class CloudLayer implements SceneModule {
  private readonly puffTex: THREE.CanvasTexture;
  private readonly noise: THREE.DataTexture;
  private readonly puffMat: THREE.ShaderMaterial;
  private readonly puffU: PuffUniforms;
  /** The convective cells; the broken decks' clouds above the low deck, and in and under it. */
  private readonly cells: PuffBatch;
  private readonly upper: PuffBatch;
  private readonly lower: PuffBatch;
  private readonly deckGeo: THREE.CircleGeometry;
  private readonly decks: Deck[];
  private readonly mood = createSkyMood();
  private driftX = 0;
  private driftY = 0;
  private scudX = 0;
  private scudY = 0;

  // This frame's sky.
  private scale = 1;
  private aloft = 0;
  private surface = 0;
  private fogHide = 1;
  private fadeStart = CLOUD_FADE_START;
  /** Height and opacity (0 = not drawn) of the low ceiling and the altostratus veil. */
  private ceilY = 0;
  private ceilOpacity = 0;
  private veilY = 0;
  private veilOpacity = 0;
  /** Per broken deck (SC, FRACTUS, AC, CC): its clouds' cover, height, drift offset and brightness. */
  private readonly brokenCover = new Float64Array(BROKEN.length);
  private readonly brokenLevel = new Float64Array(BROKEN.length);
  private readonly brokenX = new Float64Array(BROKEN.length);
  private readonly brokenZ = new Float64Array(BROKEN.length);
  private readonly brokenTone = new Float64Array(BROKEN.length);
  /** Per sheet (ceiling, veil, cirrus): cover, and how far it has closed into a sheet. */
  private readonly sheetCover = new Float64Array(DECKS.length);
  private readonly sheetShare = new Float64Array(DECKS.length);
  // The volume the next puffs are shaded as part of, their cloud's base and
  // top, and its look (optical density).
  private volX = 0;
  private volY = 0;
  private volZ = 0;
  private volAcross = 1;
  private volUp = 1;
  private puffBase = 0;
  private puffTop = 1;
  private look: Look = LOOK.cumulus;

  // Per-frame scratch (no allocation).
  private readonly layout = new Float32Array(LAYOUT_PUFFS * PUFF_STRIDE);
  private readonly pool: DeckCloud[] = Array.from({ length: MAX_DECK_CLOUDS }, createDeckCloud);
  private readonly poolDeck = new Uint8Array(MAX_DECK_CLOUDS);
  private readonly order = new Float64Array(max(MAX_DECK_CLOUDS, MAX_CELLS));
  private readonly frustum = new THREE.Frustum();
  private readonly projView = new THREE.Matrix4();
  private readonly sphere = new THREE.Sphere();
  private readonly cam = new THREE.Vector3();
  private readonly right = new THREE.Vector3();
  private readonly up = new THREE.Vector3();
  private readonly back = new THREE.Vector3();
  private readonly light = new THREE.Color();
  private readonly shade = new THREE.Color();
  private readonly haze = new THREE.Color();
  private readonly sunDir = new THREE.Vector3();
  private readonly sunTint = new THREE.Color();

  constructor(private readonly scene: THREE.Scene) {
    this.puffTex = makePuffTexture();
    this.noise = createCloudNoiseTexture();
    // Alpha-only puff texture (grey levels); colour comes from the shading.
    this.puffMat = createPuffMaterial(this.puffTex, this.noise);
    this.puffU = this.puffMat.uniforms as PuffUniforms;
    this.cells = new PuffBatch(this.puffMat, MAX_CELL_PUFFS, ORDER_CELLS);
    this.upper = new PuffBatch(this.puffMat, MAX_DECK_PUFFS, ORDER_UPPER);
    this.lower = new PuffBatch(this.puffMat, MAX_DECK_PUFFS, ORDER_LOWER_BELOW);
    scene.add(this.cells.mesh, this.upper.mesh, this.lower.mesh);

    this.deckGeo = new THREE.CircleGeometry(DECK_RADIUS, 64);
    this.deckGeo.rotateX(-Math.PI / 2);
    this.decks = DECKS.map((spec, i) => {
      const mat = createDeckMaterial(this.noise, spec.cirrus);
      const mesh = new THREE.Mesh(this.deckGeo, mat);
      mesh.frustumCulled = false;
      mesh.visible = false;
      mesh.renderOrder = i === 0 ? ORDER_CEILING_BELOW : spec.cirrus ? ORDER_CIRRUS : ORDER_VEIL;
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
    this.sunDir.set(cos(az) * cos(el), sin(el), sin(az) * cos(el));
    setSrgb(this.sunTint, env.sunColor).lerp(SILVER, SILVER_SHARE).multiplyScalar(0.9 * env.sunlight);
    // The camera: billboards face it, only clouds in its view are built.
    const camera = frame.camera;
    camera.updateMatrixWorld();
    this.cam.copy(camera.position);
    const e = camera.matrixWorld.elements;
    this.right.set(e[0], e[1], e[2]).normalize();
    this.up.set(e[4], e[5], e[6]).normalize();
    this.back.set(e[8], e[9], e[10]).normalize();
    this.frustum.setFromProjectionMatrix(this.projView.multiplyMatrices(camera.projectionMatrix, camera.matrixWorldInverse));
    this.fadeStart = min(CLOUD_RANGE - CLOUD_FADE_SPAN, max(CLOUD_FADE_START, env.fogFar * 0.8));

    const u = this.puffU;
    u.uSunDir.value.copy(this.sunDir);
    const lift = max(el, LIGHT_MIN_ELEVATION);
    u.uLightDir.value.set(cos(az) * cos(lift), sin(lift), sin(az) * cos(lift));
    u.uSunTint.value.copy(this.sunTint);
    u.uSunAmt.value = env.sunlight;
    // A low or veiled sun still paints the lit sides (gold at dusk): the weight grows fast with the sunlight.
    u.uDirect.value = DIRECT_MIN + (1 - DIRECT_MIN) * sqrt(env.sunlight);
    u.uLight.value.copy(this.light);
    u.uShade.value.copy(this.shade);
    u.uHaze.value.copy(this.haze);

    this.updateDecks(frame);
    this.updateCells(frame);
    this.updateBrokenDecks(frame);
  }

  dispose(): void {
    this.cells.dispose(this.scene);
    this.upper.dispose(this.scene);
    this.lower.dispose(this.scene);
    this.puffMat.dispose();
    this.puffTex.dispose();
    for (const deck of this.decks) {
      this.scene.remove(deck.mesh);
      deck.mat.dispose();
    }
    this.deckGeo.dispose();
    this.noise.dispose();
  }

  private updateDecks(frame: FrameContext): void {
    const w = frame.weather;
    const env = frame.env;
    // Height scale of the server's cells: grows with the lake up to LARGE, then
    // stays (mega / giga clouds would otherwise rise out of the view's haze).
    const scale = pow(min(CLOUD_SCALE_MAX_WIDTH / 28, max(1, frame.worldWidth / 28)), 0.25);
    this.scale = scale;
    // Wind aloft (veered ~20°), at the server's cell drift speed; the scud runs with the surface wind.
    const aloft = ((frame.windDirection + 20) * Math.PI) / 180;
    const surface = (frame.windDirection * Math.PI) / 180;
    this.aloft = aloft;
    this.surface = surface;
    const speed = (0.05 + 0.006 * (w?.windKnots ?? 6)) * sqrt(max(1, frame.worldWidth / 28));
    const dt = frame.dt;
    const scud = this.mood.scud;
    this.driftX += cos(aloft) * speed * dt;
    this.driftY += sin(aloft) * speed * dt;
    this.scudX += cos(surface) * speed * (1 + SCUD_SPEED * scud) * dt;
    this.scudY += sin(surface) * speed * (1 + SCUD_SPEED * scud) * dt;
    const fogAmount = smooth(0.1, 0.8, env.fog);
    // Fog hides the sky, decks, clouds and all.
    this.fogHide = 1 - fogAmount;
    const storm = this.mood.storm;
    const stormDim = 1 - 0.3 * storm;
    // Exactly the decks the server sends (none when it sends none), plus a gale's scud.
    const layers = w?.layers;
    // Low deck: stratus, closed up by a gale's scud. Toward full cover a smooth
    // ceiling; the rest breaks into clouds — stratocumulus rafts (its cellular
    // share) and ragged fractus — of which a closed ceiling keeps a few dark bases.
    const low = clamp01(max(layers?.stratus ?? 0, SCUD_COVER * scud * (w ? 1 : 0)));
    const sc = min(low, clamp01(layers?.stratocumulus ?? 0));
    const ceiling = smooth(CEILING_FROM, CEILING_FULL, low);
    const open = 1 - CEILING_HIDES * ceiling;
    // Mid deck: altostratus, a smooth veil as it thickens; thin or broken, altocumulus.
    const mid = clamp01(layers?.altostratus ?? 0);
    const veil = smooth(VEIL_FROM, VEIL_FULL, mid);
    // High deck: fibrous cirrus stays a deck, its cellular share (cirrocumulus)
    // is clouds; neither on low quality.
    const high = frame.quality === 'low' ? 0 : clamp01(layers?.cirrus ?? 0);
    const cc = min(high, clamp01(layers?.cirrocumulus ?? 0));

    this.ceilY = STRATUS_HEIGHT * scale * (1 - SCUD_DROP * scud);
    const [ceilSpec, veilSpec, cirrusSpec] = DECKS;
    this.setBroken(SC, sc * open, this.ceilY, this.driftX * ceilSpec.speed, this.driftY * ceilSpec.speed, (1 - 0.35 * ceiling) * stormDim);
    this.setBroken(FRACTUS, (low - sc) * open, this.ceilY, this.scudX, this.scudY, (1 - 0.2 * scud) * (1 - 0.3 * ceiling) * stormDim);
    this.setBroken(AC, mid * (1 - VEIL_HIDES * veil), veilSpec.height * scale, this.driftX * veilSpec.speed, this.driftY * veilSpec.speed, (1 - 0.3 * veil) * stormDim);
    this.setBroken(CC, cc, cirrusSpec.height * scale * 0.96, this.driftX * cirrusSpec.speed, this.driftY * cirrusSpec.speed, 1 - 0.15 * storm);
    this.sheetCover[0] = low;
    this.sheetShare[0] = ceiling;
    this.sheetCover[1] = mid;
    this.sheetShare[1] = veil;
    this.sheetCover[2] = high - cc;
    this.sheetShare[2] = 1;

    const cam = this.cam;
    for (let i = 0; i < this.decks.length; i++) {
      const { spec, mesh, u } = this.decks[i];
      const cover = this.sheetCover[i];
      const opacity = spec.opacity * this.sheetShare[i] * (1 - fogAmount);
      const ceilingDeck = i === 0;
      mesh.visible = cover > 0.01 && opacity > 0.01;
      const y = ceilingDeck ? this.ceilY : spec.height * scale;
      if (ceilingDeck) {
        this.ceilOpacity = mesh.visible ? opacity : 0;
      } else if (!spec.cirrus) {
        this.veilY = y;
        this.veilOpacity = mesh.visible ? opacity : 0;
      }
      if (!mesh.visible) {
        continue;
      }
      mesh.position.set(cam.x, y, cam.z);
      u.uCover.value = cover;
      u.uOpacity.value = opacity;
      u.uTopColor.value.copy(this.shade).lerp(this.light, spec.top);
      // Storm and scud: dark, heavy bases.
      const dim = 1 - (spec.cirrus ? 0.15 : 0.45) * storm - (ceilingDeck ? 0.2 * scud : 0);
      u.uBaseColor.value.copy(this.shade).lerp(this.light, spec.base).multiplyScalar(max(0.2, dim));
      u.uHaze.value.copy(this.haze);
      u.uSunDir.value.copy(this.sunDir);
      u.uSunTint.value.copy(this.sunTint);
      u.uFadeEnd.value = DECK_RADIUS;
      // The pattern stays in the world and drifts with the wind: its offset
      // at the camera, in (rotated) tiles, wrapped.
      const k = 1 / spec.tile;
      const turn = spec.cirrus ? aloft : spec.turn;
      const cs = cos(turn);
      const sn = sin(turn);
      u.uScale.value = k;
      u.uRot.value.set(cs, sn, -sn, cs);
      const px = (cam.x - this.driftX * spec.speed) * k;
      const pz = (cam.z - this.driftY * spec.speed) * k;
      u.uOffset.value.set(wrap01(cs * px + sn * pz), wrap01(-sn * px + cs * pz));
    }
    // Under the ceiling its clouds hang in front of it; from above, behind it.
    const below = cam.y < this.ceilY;
    this.decks[0].mesh.renderOrder = below ? ORDER_CEILING_BELOW : ORDER_CEILING_ABOVE;
    this.lower.mesh.renderOrder = below ? ORDER_LOWER_BELOW : ORDER_LOWER_ABOVE;
  }

  private setBroken(i: number, cover: number, level: number, x: number, z: number, tone: number): void {
    this.brokenCover[i] = cover;
    this.brokenLevel[i] = level;
    this.brokenX[i] = x;
    this.brokenZ[i] = z;
    this.brokenTone[i] = tone;
  }

  private updateCells(frame: FrameContext): void {
    const batch = this.cells;
    batch.begin();
    const cells = frame.weather?.clouds;
    if (cells?.length) {
      const age = frame.cloudAge;
      const { focusX, focusY } = frame;
      // Cells within range and in view, nearest first.
      let n = 0;
      for (let i = 0; i < cells.length && n < MAX_CELLS; i++) {
        const cell = cells[i];
        const x = cloudX(cell, age);
        const z = cloudY(cell, age);
        const d = hypot(x - focusX, z - focusY) - cell.r;
        if (d > CLOUD_RANGE) {
          continue;
        }
        const depth = max(0.5, cell.top - cell.base);
        this.sphere.center.set(x, cell.base + 0.5 * depth, z);
        this.sphere.radius = cell.r * (cell.type === 'cumulonimbus' ? 4 : 1.4) + 0.6 * depth;
        if (!this.frustum.intersectsSphere(this.sphere)) {
          continue;
        }
        this.order[n++] = round((max(d, -255) + 256) * 16) * KEY + i;
      }
      const keys = this.order.subarray(0, n);
      keys.sort();
      // Share the puff budget out from the nearest cell outward.
      const quality = frame.quality;
      const perCell = PUFFS_PER_CELL[quality] ?? PUFFS_PER_CELL.medium;
      let budget = PUFF_BUDGET[quality] ?? PUFF_BUDGET.medium;
      for (let v = 0; v < n && budget > 0; v++) {
        const key = keys[v];
        const cell = cells[key % KEY];
        const take = min(perCell[cell.type] ?? 6, budget);
        budget -= take;
        this.stageCell(cell, take, floor(key / KEY) / 16 - 256, age);
      }
    }
    batch.end(this.right, this.up, this.back);
  }

  /** Stages `count` puffs of a convective cell whose edge is `edge` from the player. */
  private stageCell(cell: CloudCell, count: number, edge: number, age: number): void {
    const kind: CloudKind = LOOK[cell.type] ? cell.type : 'cumulus';
    const look = LOOK[kind];
    const n = fillLayout(kind, hashId(cell.id) || 1, count, this.layout);
    const l = this.layout;
    const cx = cloudX(cell, age);
    const cz = cloudY(cell, age);
    const r = cell.r;
    const base = cell.base;
    const depth = max(0.5, cell.top - cell.base);
    const grow = 0.35 + 0.65 * clamp01(cell.life);
    const cb = kind === 'cumulonimbus';
    const congestus = kind === 'congestus';
    // A cumulonimbus' anvil spreads downwind (the wind aloft).
    const cs = cb ? cos(this.aloft) : 1;
    const sn = cb ? sin(this.aloft) : 0;
    const stormDim = 1 - STORM_DIM * this.mood.storm;
    // Far cells fade out before the edge of the range.
    const alpha = look.alpha * (1 - smooth(CLOUD_RANGE - 24, CLOUD_RANGE, edge));
    // Towers stand out of the haze farther than low cumulus.
    const reach = cb ? 1.4 : congestus ? 1.15 : 1;
    this.puffBase = base;
    this.puffTop = base + depth;
    this.look = look;
    for (let j = 0; j < n; j++) {
      const o = j * PUFF_STRIDE;
      const lx = l[o] * r;
      const lz = l[o + 1] * r;
      const h = l[o + 2];
      const anvil = l[o + 6] === VOL_ANVIL;
      if (anvil) {
        this.setVolume(cx + 1.1 * r * cs, base + 0.93 * depth, cz + 1.1 * r * sn, 2.4 * r, 0.1 * depth);
      } else {
        this.setVolume(cx, base, cz, look.across * r, look.up * depth);
      }
      let tone = cb ? (anvil ? CB_ANVIL : CB_BODY * (0.8 + 0.35 * h)) : congestus ? CONGESTUS_DIM * (0.9 + 0.15 * h) : look.tone;
      tone *= 1 + l[o + 5];
      if (h < 0.85) {
        tone *= stormDim;
      }
      const x = cx + lx * cs - lz * sn;
      const z = cz + lx * sn + lz * cs;
      this.stagePuff(this.cells, x, base + h * depth, z, l[o + 3] * r * grow, l[o + 4] * depth * grow, tone, alpha, reach, false);
    }
  }

  private updateBrokenDecks(frame: FrameContext): void {
    this.upper.begin();
    this.lower.begin();
    const cam = this.cam;
    let count = 0;
    for (let i = 0; i < BROKEN.length; i++) {
      if (this.brokenCover[i] < 0.005) {
        continue;
      }
      const deck = BROKEN[i];
      const end = placeDeckClouds(deck.spec, this.brokenCover[i], this.scale, this.brokenX[i], this.brokenZ[i], cam.x, cam.z, deck.range, this.pool, count);
      this.poolDeck.fill(i, count, end);
      count = end;
    }
    // The clouds in view, nearest first, while the budget lasts (the farthest, most faded, go first).
    let v = 0;
    for (let k = 0; k < count; k++) {
      const c = this.pool[k];
      const i = this.poolDeck[k];
      const base = this.brokenLevel[i] - BROKEN[i].spec.hang * c.depth;
      this.sphere.center.set(c.x, base + 0.5 * c.depth, c.z);
      this.sphere.radius = c.r * (c.stretch + 0.5) + c.depth;
      if (!this.frustum.intersectsSphere(this.sphere)) {
        continue;
      }
      this.order[v++] = round(this.sphere.center.distanceTo(cam) * 16) * KEY + k;
    }
    const keys = this.order.subarray(0, v);
    keys.sort();
    const quality = frame.quality;
    let budget = DECK_PUFF_BUDGET[quality] ?? DECK_PUFF_BUDGET.medium;
    for (let j = 0; j < v && budget > 0; j++) {
      const k = keys[j] % KEY;
      const i = this.poolDeck[k];
      const take = min(BROKEN[i].puffs[quality] ?? 5, budget);
      budget -= take;
      this.stageBrokenCloud(this.pool[k], i, take);
    }
    this.upper.end(this.right, this.up, this.back);
    this.lower.end(this.right, this.up, this.back);
  }

  /** Stages `count` puffs of a cloud of broken deck `i`. */
  private stageBrokenCloud(c: DeckCloud, i: number, count: number): void {
    const deck = BROKEN[i];
    const spec = deck.spec;
    const look = LOOK[spec.kind];
    const n = fillLayout(spec.kind, c.seed, count, this.layout);
    const l = this.layout;
    const depth = c.depth;
    const base = this.brokenLevel[i] - spec.hang * depth;
    this.puffBase = base;
    this.puffTop = base + depth;
    this.look = look;
    // Fractus streams along the surface wind; the rest lie as they formed.
    const angle = i === FRACTUS ? this.surface + (c.angle - Math.PI / 2) * 0.4 : c.angle;
    const cs = cos(angle);
    const sn = sin(angle);
    const along = c.r * c.stretch;
    // A forming cloud: smaller puffs, fainter.
    const size = 0.55 + 0.45 * c.grow;
    const cam = this.cam;
    const edge = 1 - smooth(0.72 * deck.range, deck.range, hypot(c.x - cam.x, c.z - cam.z));
    const alpha = look.alpha * (0.3 + 0.7 * c.grow) * edge * this.fogHide;
    const tone = look.tone * this.brokenTone[i];
    const batch = deck.upper ? this.upper : this.lower;
    const reach = deck.range / CLOUD_RANGE;
    this.setVolume(c.x, base, c.z, 0.5 * (along + c.r) * look.across, depth * look.up);
    for (let j = 0; j < n; j++) {
      const o = j * PUFF_STRIDE;
      const lx = l[o] * along;
      const lz = l[o + 1] * c.r;
      const x = c.x + lx * cs - lz * sn;
      const z = c.z + lx * sn + lz * cs;
      const y = base + l[o + 2] * depth;
      const w = l[o + 3] * c.r * size;
      const h = l[o + 4] * depth * size;
      if (l[o + 6] === VOL_SELF) {
        // A cloudlet is a small cloud of its own: lit on top, shaded below, and
        // rounded all round (no flat base cut across it).
        this.setVolume(x, y - 0.45 * h, z, 0.5 * w, 0.95 * h);
        this.puffBase = y - h;
        this.puffTop = y + 0.5 * h;
      }
      this.stagePuff(batch, x, y, z, w, h, tone * (1 + l[o + 5]), alpha, reach, i === AC);
    }
  }

  private setVolume(x: number, y: number, z: number, across: number, up: number): void {
    this.volX = x;
    this.volY = y;
    this.volZ = z;
    this.volAcross = across;
    this.volUp = up;
  }

  /**
   * Stages a puff (centre x y z, width w, height h) of the current cloud and
   * volume. `reach` stretches the haze fade (a higher deck's clouds are seen
   * farther); `inVeil`: part of the altostratus deck, never behind its veil.
   */
  private stagePuff(batch: PuffBatch, x: number, y: number, z: number, w: number, h: number, tone: number, alpha: number, reach: number, inVeil: boolean): void {
    const cam = this.cam;
    const dx = x - cam.x;
    const dy = y - cam.y;
    const dz = z - cam.z;
    const flat = dx * dx + dz * dz;
    const d2 = flat + dy * dy;
    const d = sqrt(d2);
    // A flat puff shows its width seen from below or above, its height from the side.
    const side = d2 > 1e-6 ? flat / d2 : 0;
    const height = sqrt(h * h * side + w * w * (1 - side));
    // The camera inside a puff: fade it out rather than fill the view with grey.
    let a = alpha * smooth(0.45, 1, d / (0.5 * w + 1e-3));
    a *= this.occlusion(y, batch === this.lower, inVeil);
    if (a < 0.01) {
      return;
    }
    const s = batch.slot(d);
    if (s < 0) {
      return;
    }
    const st = batch.stage;
    st[s] = x;
    st[s + 1] = y;
    st[s + 2] = z;
    st[s + 3] = w;
    st[s + 4] = height;
    st[s + 5] = this.puffBase;
    st[s + 6] = this.puffTop;
    st[s + 7] = clamp01((d - this.fadeStart * reach) / (CLOUD_FADE_SPAN * reach)); // melts into the haze in the shader
    st[s + 8] = this.volUp;
    st[s + 9] = this.volX;
    st[s + 10] = this.volY;
    st[s + 11] = this.volZ;
    st[s + 12] = this.volAcross;
    st[s + 13] = tone;
    st[s + 14] = a;
    st[s + 15] = this.look.density;
  }

  /**
   * How much of a puff at height y the smooth sheets between it and the
   * camera let through, beyond what the draw order already does: the veil
   * (drawn first) hides what is on its far side, and seen from above the
   * ceiling hides what is under it. Seen from below, the ceiling (drawn
   * after them) covers the clouds above it; once it has all but closed they
   * are not built at all.
   */
  private occlusion(y: number, lower: boolean, inVeil: boolean): number {
    const camY = this.cam.y;
    let k = 1;
    if (!inVeil && this.veilOpacity > 0 && (camY < this.veilY) !== (y < this.veilY)) {
      k *= 1 - VEIL_OCCLUDES * this.veilOpacity;
    }
    if (!lower && this.ceilOpacity > 0) {
      if (camY > this.ceilY && y < this.ceilY) {
        k *= 1 - this.ceilOpacity;
      } else if (camY < this.ceilY && y > this.ceilY) {
        k *= 1 - smooth(0.75, 0.92, this.ceilOpacity);
      }
    }
    return k;
  }
}

function clamp01(v: number): number {
  return max(0, min(1, v));
}

/** Smoothstep (as weather-visuals', on the aliases: it runs per puff). */
function smooth(e0: number, e1: number, x: number): number {
  const t = clamp01((x - e0) / (e1 - e0));
  return t * t * (3 - 2 * t);
}

function wrap01(v: number): number {
  return v - floor(v);
}

function dynamicAttribute(count: number, size: number): THREE.InstancedBufferAttribute {
  const a = new THREE.InstancedBufferAttribute(new Float32Array(count * size), size);
  a.setUsage(THREE.DynamicDrawUsage);
  return a;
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
