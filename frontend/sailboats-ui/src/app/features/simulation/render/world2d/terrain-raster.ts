import { Lagoon } from '../../../../store/simulation/simulation.models';
import { TerrainField } from '../terrain-field';
import { BEACH_TOP, ROCK_RGB, Rgb, TerrainPalette, hexRgb } from '../terrain-palette';
import { snowTable } from '../winter-palette';

/** Lake ice by depth (sRGB): snowy white-blue along the shore, clearer and bluer over deep water. */
const ICE_SHORE: Rgb = hexRgb('#e6f0f6');
const ICE_DEEP: Rgb = hexRgb('#a9c8da');

/** An ice colour table for `length / 3` depth steps (index 0 = the shoreline). */
export function iceTable(length: number): Uint8ClampedArray {
  const out = new Uint8ClampedArray(length);
  const steps = Math.max(1, length / 3 - 1);
  for (let k = 0; k + 2 < length; k += 3) {
    // Deep within a few percent of the depth range: lake ice is thin snow over clear ice.
    const t = Math.min(1, (k / 3 / steps) * 12);
    out[k] = ICE_SHORE[0] + (ICE_DEEP[0] - ICE_SHORE[0]) * t;
    out[k + 1] = ICE_SHORE[1] + (ICE_DEEP[1] - ICE_SHORE[1]) * t;
    out[k + 2] = ICE_SHORE[2] + (ICE_DEEP[2] - ICE_SHORE[2]) * t;
  }
  return out;
}
import type { WorldView2D } from './world-features-2d';

/** Upper bound on raster pixels per layer (memory + one-off render time). */
export const MAX_PIXELS = 2_500_000;
/**
 * Lowest resolution of the whole-lake image. Every lake up to LARGE lands well
 * above it (LARGE: 7.5 px per unit); the mega / giga lakes keep their whole-lake
 * image within MAX_PIXELS (GIGA: ~0.84 px per unit, about what the screen shows
 * when the whole lake is in view) and add detail tiles for the closer views.
 */
const MIN_PX_PER_UNIT = 0.5;
const MAX_PX_PER_UNIT = 32;
/**
 * Detail levels (mega / giga lakes only): resolution and tile side in world
 * units (~256-300 px a tile). A level is used when its visible tiles fit
 * MAX_VISIBLE_TILE_PIXELS; tiles are built on demand around the view, a slice
 * per frame, and the least recently drawn are dropped beyond MAX_CACHED_TILE_PIXELS.
 */
const DETAIL_LEVELS: readonly { ppu: number; units: number }[] = [
  { ppu: 3, units: 96 },
  { ppu: 8, units: 32 },
];
/** A detail level must be at least this much sharper than the whole-lake image. */
const DETAIL_MIN_GAIN = 1.4;
/** A level is not built finer than this many times the screen's resolution. */
const DETAIL_MAX_OVERSAMPLE = 1.5;
export const MAX_VISIBLE_TILE_PIXELS = 2_400_000;
export const MAX_CACHED_TILE_PIXELS = 3_200_000;
/**
 * Grids this coarse (mega / giga lakes; every lake up to LARGE has cells under
 * 1.3 units) are smoothed before colouring: their gentle beaches and shelves
 * span only a few of the 8-bit height steps, which would show as terraces.
 * The coast itself is the vector outline, so it does not move.
 */
const COARSE_CELL = 1.5;
const COARSE_SMOOTH_PASSES = 2;
/** Steepness (tangent of the shading-normal tilt) where bare rock starts / takes over. */
const ROCK_TILT_START = 1.0;
const ROCK_TILT_FULL = 2.2;
/** Canopy noise tile (wraps) and its size in world units per tile cell. */
const NOISE_SIZE = 64;
const NOISE_CELL = 0.35;
/** Water within this depth (height units) can be in an island's cast shadow. */
const SHADOW_MAX_DEPTH = 0.3;
const SHADOW_NEAR = 0.3;
const SHADOW_FAR = 0.65;
/**
 * Lagoons: water shallower than this (height units) inside a lagoon's circle is
 * drawn as clear turquoise over sand; the tint fades out between
 * LAGOON_FADE_DEPTH and LAGOON_MAX_DEPTH and over the last LAGOON_EDGE of the
 * radius. The server carves the basin from -0.026 at the rim to -0.060 in the
 * middle behind a bar at -0.016 (the same limit as the 3D view's lagoon-zones).
 */
export const LAGOON_MAX_DEPTH = 0.085;
const LAGOON_FADE_DEPTH = 0.07;
/** Depth (height units) where the lagoon colour reaches its deepest turquoise: the middle of the basin. */
const LAGOON_FULL_DEPTH = 0.062;
const LAGOON_EDGE = 0.2;
const LAGOON_SHALLOW: Rgb = hexRgb('#a8e6d2'); // sand seen through a hand's depth of water
const LAGOON_DEEP: Rgb = hexRgb('#34b4c0'); // waist-deep turquoise

/**
 * How strongly a water point at `dist` from a lagoon's centre (radius
 * `radius`) and `depth` below sea level takes the lagoon look: 1 inside the
 * shallow basin, fading at the rim and toward deeper water, 0 elsewhere
 * (open water is never touched).
 */
export function lagoonWeight(dist: number, radius: number, depth: number): number {
  if (!(radius > 0) || !(depth > 0) || depth >= LAGOON_MAX_DEPTH || !(dist < radius)) {
    return 0;
  }
  const edge = Math.min(1, (radius - dist) / (radius * LAGOON_EDGE));
  const shallow = 1 - smoothstep(LAGOON_FADE_DEPTH, LAGOON_MAX_DEPTH, depth);
  return edge * shallow;
}

/**
 * Lagoon water colour (sRGB 0..255) for a depth: pale sand-turquoise at the
 * edges, clear turquoise in the middle, with `ripple` (0..1 noise) for sand
 * ripples showing through. Writes into and returns `out`.
 */
export function lagoonWaterRgb(depth: number, ripple: number, out: Rgb): Rgb {
  const t = Math.max(0, Math.min(1, depth / LAGOON_FULL_DEPTH));
  const k = 1 + 0.08 * (ripple - 0.5) * (1 - 0.5 * t);
  out[0] = (LAGOON_SHALLOW[0] + (LAGOON_DEEP[0] - LAGOON_SHALLOW[0]) * t) * k;
  out[1] = (LAGOON_SHALLOW[1] + (LAGOON_DEEP[1] - LAGOON_SHALLOW[1]) * t) * k;
  out[2] = (LAGOON_SHALLOW[2] + (LAGOON_DEEP[2] - LAGOON_SHALLOW[2]) * t) * k;
  return out;
}

/**
 * One rectangle of the terrain (world origin x0, y0) rendered at `ppu` pixels
 * per world unit into a water and a land canvas, a slice of rows at a time.
 * Nothing is allocated before {@link begin}.
 */
class RasterJob {
  water: HTMLCanvasElement | null = null;
  land: HTMLCanvasElement | null = null;
  row = 0;
  waterImg: ImageData | null = null;
  landImg: ImageData | null = null;
  /** Per-column grid lookup (the same for every row). */
  colI: Int32Array | null = null;
  colT: Float32Array | null = null;
  private state: 'idle' | 'building' | 'done' = 'idle';

  constructor(
    private readonly field: TerrainField,
    readonly x0: number,
    readonly y0: number,
    readonly ppu: number,
    readonly pixelWidth: number,
    readonly pixelHeight: number,
  ) {}

  get started(): boolean {
    return this.state !== 'idle';
  }

  get done(): boolean {
    return this.state === 'done';
  }

  get pixels(): number {
    return this.pixelWidth * this.pixelHeight;
  }

  begin(): void {
    if (this.state !== 'idle') {
      return;
    }
    this.state = 'building';
    const { pixelWidth, pixelHeight, field, x0, ppu } = this;
    this.water = makeCanvas(pixelWidth, pixelHeight);
    this.land = makeCanvas(pixelWidth, pixelHeight);
    this.waterImg = new ImageData(pixelWidth, pixelHeight);
    this.landImg = new ImageData(pixelWidth, pixelHeight);
    const cols = field.cols;
    this.colI = new Int32Array(pixelWidth);
    this.colT = new Float32Array(pixelWidth);
    for (let px = 0; px < pixelWidth; px++) {
      const fx = Math.min(cols - 1, (x0 + (px + 0.5) / ppu) / field.cell);
      const i = Math.min(Math.floor(fx), cols - 2);
      this.colI[px] = i;
      this.colT[px] = fx - i;
    }
  }

  /** Drops the CPU-side buffers, keeping only the two canvases. */
  finish(): void {
    this.state = 'done';
    this.waterImg = null;
    this.landImg = null;
    this.colI = null;
    this.colT = null;
  }

  dispose(): void {
    this.waterImg = null;
    this.landImg = null;
    this.colI = null;
    this.colT = null;
    if (this.water && this.land) {
      this.water.width = this.water.height = 0;
      this.land.width = this.land.height = 0;
    }
  }
}

interface Tile {
  job: RasterJob;
  level: number;
  tx: number;
  ty: number;
  /** When it was last drawn (or asked for): least recently drawn tiles go first. */
  used: number;
}

/**
 * Pre-rendered top-down terrain for the 2D view, built once per map from the
 * height field: a WATER layer (colour by depth, faint seabed relief, island
 * cast shadows) and a LAND layer (per-map {@link TerrainPalette} tints, rock
 * on steep slopes,
 * canopy texture, hillshade lit from the same upper-left sun as the 2D
 * shadows). The view clips the land layer to the vector coastline so the shore
 * stays crisp at any zoom.
 *
 * Rendering is time-sliced ({@link step}) so a big lake never blocks a frame.
 * Up to LARGE the whole lake is one image. A mega / giga lake keeps its
 * whole-lake image within the same pixel budget and adds detail tiles, built
 * only around the view and dropped again when it moves on, so memory and build
 * time stay bounded on a 2520-unit lake.
 */
export class TerrainRaster {
  /** The whole-lake image. */
  readonly water: HTMLCanvasElement;
  readonly land: HTMLCanvasElement;
  readonly pxPerUnit: number;
  readonly pixelWidth: number;
  readonly pixelHeight: number;

  private readonly overview: RasterJob;
  /** Detail levels sharper than the whole-lake image (empty up to LARGE). */
  private readonly levels: { ppu: number; units: number }[];
  private readonly tiles = new Map<string, Tile>();
  /** Tiles the last drawn view needs and that are not built yet, nearest first. */
  private wanted: Tile[] = [];
  /** The tile being built (a tile can take more than one frame). */
  private building: Tile | null = null;
  private cachedTilePixels = 0;
  private builtTotal = 0;
  private clock = 0;
  private gradX: Float32Array | null;
  private gradY: Float32Array | null;
  /** Node heights the colours come from (the field's own, smoothed on coarse grids). */
  private readonly heights: Float32Array;
  /** The same heights as a field, for the cast-shadow lookups. */
  private readonly shading: TerrainField;
  private readonly noise: Float32Array;
  private readonly palette: TerrainPalette;
  private readonly light: [number, number, number];
  /** Lagoon circles (x, y, radius) in world units, and the ones crossing the current row. */
  private readonly lagoons: Float32Array;
  private readonly rowLagoons: Int32Array;
  private readonly lagoonRgb: Rgb = [0, 0, 0];
  /** Colour tables by height: the palette's own, or in winter snow and ice. */
  private readonly landLut: ArrayLike<number>;
  private readonly waterLut: ArrayLike<number>;

  /**
   * `lightX/Y`: screen direction shadows fall toward (the sun is opposite).
   * `lagoons`: shallow basins drawn as turquoise over sand.
   */
  constructor(
    private readonly field: TerrainField,
    lightX: number,
    lightY: number,
    lagoons: readonly Lagoon[] = [],
    /** A frozen lake: snow over the land, ice (lagoons too) instead of the water. */
    readonly winter = false,
  ) {
    // On ice there are no turquoise lagoons: the whole lake is one frozen sheet.
    const valid = winter ? [] : lagoons.filter((l) => Number.isFinite(l.x) && Number.isFinite(l.y) && l.radius > 0);
    this.lagoons = new Float32Array(valid.length * 3);
    valid.forEach((l, n) => {
      this.lagoons[n * 3] = l.x;
      this.lagoons[n * 3 + 1] = l.y;
      this.lagoons[n * 3 + 2] = l.radius;
    });
    this.rowLagoons = new Int32Array(valid.length);
    this.palette = TerrainPalette.of(field);
    this.landLut = winter ? snowTable(this.palette.land) : this.palette.land;
    this.waterLut = winter ? iceTable(this.palette.water.length) : this.palette.water;
    const area = Math.max(1, field.width * field.height);
    this.pxPerUnit = Math.max(MIN_PX_PER_UNIT, Math.min(MAX_PX_PER_UNIT, Math.sqrt(MAX_PIXELS / area)));
    this.pixelWidth = Math.max(1, Math.ceil(field.width * this.pxPerUnit));
    this.pixelHeight = Math.max(1, Math.ceil(field.height * this.pxPerUnit));
    this.overview = new RasterJob(field, 0, 0, this.pxPerUnit, this.pixelWidth, this.pixelHeight);
    this.overview.begin();
    this.water = this.overview.water as HTMLCanvasElement;
    this.land = this.overview.land as HTMLCanvasElement;
    this.levels = DETAIL_LEVELS.filter((l) => l.ppu > this.pxPerUnit * DETAIL_MIN_GAIN);

    const len = Math.hypot(lightX, lightY, 1.25);
    this.light = [-lightX / len, -lightY / len, 1.25 / len];

    // Node gradients (height units per cell), central differences.
    const { cols, rows } = field;
    const hs = (this.heights = field.cell >= COARSE_CELL ? smoothHeights(field) : field.heights);
    this.shading = hs === field.heights ? field : new TerrainField(cols, rows, field.cell, hs);
    this.gradX = new Float32Array(cols * rows);
    this.gradY = new Float32Array(cols * rows);
    for (let j = 0; j < rows; j++) {
      for (let i = 0; i < cols; i++) {
        const i0 = Math.max(0, i - 1);
        const i1 = Math.min(cols - 1, i + 1);
        const j0 = Math.max(0, j - 1);
        const j1 = Math.min(rows - 1, j + 1);
        this.gradX[j * cols + i] = (hs[j * cols + i1] - hs[j * cols + i0]) / Math.max(1, i1 - i0);
        this.gradY[j * cols + i] = (hs[j1 * cols + i] - hs[j0 * cols + i]) / Math.max(1, j1 - j0);
      }
    }
    // Deterministic canopy noise tile.
    this.noise = new Float32Array(NOISE_SIZE * NOISE_SIZE);
    let s = 0x2545f491;
    for (let k = 0; k < this.noise.length; k++) {
      s ^= s << 13;
      s ^= s >>> 17;
      s ^= s << 5;
      this.noise[k] = ((s >>> 0) % 1000) / 1000;
    }
  }

  /** Nothing left to build: the whole-lake image and every detail tile the view asked for. */
  get done(): boolean {
    return this.overview.done && this.building === null && this.wanted.length === 0;
  }

  /** Fraction of the whole-lake image rendered (0..1). */
  get progress(): number {
    return this.overview.done ? 1 : this.overview.row / this.pixelHeight;
  }

  /** Detail levels of this lake (none up to LARGE): resolution and tile side. */
  get detailLevels(): readonly { ppu: number; units: number }[] {
    return this.levels;
  }

  /** Pixels per layer held by detail tiles (built or being built). */
  get tilePixels(): number {
    return this.cachedTilePixels;
  }

  /** Detail tiles built since the raster was made (including dropped ones). */
  get tilesBuilt(): number {
    return this.builtTotal;
  }

  /** Detail tiles built (or being built) right now. */
  get tileCount(): number {
    let n = 0;
    for (const t of this.tiles.values()) {
      n += t.job.started ? 1 : 0;
    }
    return n;
  }

  /**
   * Renders for at most `budgetMs`: the whole-lake image first, then the
   * detail tiles the last drawn view needs. Returns true once nothing is left.
   */
  step(budgetMs: number): boolean {
    const t0 = performance.now();
    if (!this.overview.done) {
      this.stepJob(this.overview, t0, budgetMs);
      if (!this.overview.done) {
        return false;
      }
      if (!this.levels.length) {
        // No detail tiles on this lake: the gradients are not needed any more.
        this.gradX = null;
        this.gradY = null;
      }
    }
    while (performance.now() - t0 <= budgetMs) {
      if (!this.building) {
        const next = this.wanted.shift();
        if (!next) {
          break;
        }
        if (this.tiles.get(this.key(next.level, next.tx, next.ty)) === next && !next.job.done) {
          if (!next.job.started) {
            this.trim(MAX_CACHED_TILE_PIXELS - next.job.pixels, this.clock);
            next.job.begin();
            this.cachedTilePixels += next.job.pixels;
            this.builtTotal++;
          }
          this.building = next;
        }
        continue;
      }
      this.stepJob(this.building.job, t0, budgetMs);
      if (this.building.job.done) {
        this.building = null;
      }
    }
    return this.done;
  }

  /**
   * Draws the visible part of one layer: the whole-lake image (a cropped source,
   * so a zoomed-in view never scales the whole image), then the sharper detail
   * tiles that are ready. Missing tiles are queued for {@link step}. `ctx` draws
   * in CSS pixels (its transform carries only the device pixel ratio).
   */
  draw(ctx: CanvasRenderingContext2D, layer: 'water' | 'land', v: WorldView2D): void {
    this.drawJob(ctx, this.overview, layer, v);
    if (!this.levels.length || !this.overview.done) {
      return;
    }
    const scale = typeof ctx.getTransform === 'function' ? ctx.getTransform().a || 1 : 1;
    const level = this.levelFor(v, v.ppu * scale);
    if (level < 0) {
      return;
    }
    const { units } = this.levels[level];
    const r = this.visibleRect(v);
    const cx = (r.x0 + r.x1) / 2;
    const cy = (r.y0 + r.y1) / 2;
    const wanted: Tile[] = [];
    const now = ++this.clock;
    for (let ty = Math.floor(r.y0 / units); ty * units < r.y1; ty++) {
      for (let tx = Math.floor(r.x0 / units); tx * units < r.x1; tx++) {
        const tile = this.tile(level, tx, ty);
        tile.used = now;
        if (tile.job.done) {
          this.drawTile(ctx, tile, layer, v, scale);
        } else if (tile !== this.building) {
          wanted.push(tile);
        }
      }
    }
    const d = (t: Tile) => Math.hypot((t.tx + 0.5) * units - cx, (t.ty + 0.5) * units - cy);
    this.wanted = wanted.sort((a, b) => d(a) - d(b));
    this.evict(now);
  }

  /** Frees every canvas. */
  dispose(): void {
    this.overview.dispose();
    for (const t of this.tiles.values()) {
      t.job.dispose();
    }
    this.tiles.clear();
    this.wanted = [];
    this.building = null;
    this.cachedTilePixels = 0;
    this.gradX = null;
    this.gradY = null;
  }

  // ---- detail tiles -----------------------------------------------------------

  /** The sharpest level whose visible tiles fit the budget, or -1 for the whole-lake image alone. */
  private levelFor(v: WorldView2D, devicePpu: number): number {
    if (!(devicePpu > this.pxPerUnit * DETAIL_MIN_GAIN)) {
      return -1;
    }
    const r = this.visibleRect(v);
    for (let l = this.levels.length - 1; l >= 0; l--) {
      const { ppu, units } = this.levels[l];
      if (ppu > devicePpu * DETAIL_MAX_OVERSAMPLE) {
        continue; // sharper than the screen can show
      }
      const nx = Math.floor((r.x1 - 1e-9) / units) - Math.floor(r.x0 / units) + 1;
      const ny = Math.floor((r.y1 - 1e-9) / units) - Math.floor(r.y0 / units) + 1;
      const side = Math.ceil(units * ppu);
      if (nx > 0 && ny > 0 && nx * ny * side * side <= MAX_VISIBLE_TILE_PIXELS) {
        return l;
      }
    }
    return -1;
  }

  /** The part of the terrain (world units) the view shows. */
  private visibleRect(v: WorldView2D): { x0: number; y0: number; x1: number; y1: number } {
    return {
      x0: Math.max(0, -v.ox / v.ppu),
      y0: Math.max(0, -v.oy / v.ppu),
      x1: Math.min(this.field.width, (v.width - v.ox) / v.ppu),
      y1: Math.min(this.field.height, (v.height - v.oy) / v.ppu),
    };
  }

  private key(level: number, tx: number, ty: number): string {
    return `${level}:${tx}:${ty}`;
  }

  private tile(level: number, tx: number, ty: number): Tile {
    const key = this.key(level, tx, ty);
    let tile = this.tiles.get(key);
    if (!tile) {
      const { ppu, units } = this.levels[level];
      const x0 = tx * units;
      const y0 = ty * units;
      const w = Math.max(1, Math.ceil(Math.min(units, this.field.width - x0) * ppu));
      const h = Math.max(1, Math.ceil(Math.min(units, this.field.height - y0) * ppu));
      tile = { job: new RasterJob(this.field, x0, y0, ppu, w, h), level, tx, ty, used: 0 };
      this.tiles.set(key, tile);
    }
    return tile;
  }

  /** Forgets tiles not built yet that the view no longer needs, and trims the cache to its budget. */
  private evict(now: number): void {
    for (const [key, tile] of this.tiles) {
      if (!tile.job.started && tile.used < now) {
        this.tiles.delete(key);
      }
    }
    this.trim(MAX_CACHED_TILE_PIXELS, now);
  }

  /** Drops the least recently drawn built tiles (never the ones drawn at `now`) down to `budget` pixels. */
  private trim(budget: number, now: number): void {
    if (this.cachedTilePixels <= budget) {
      return;
    }
    const old = [...this.tiles.entries()]
      .filter(([, t]) => t.job.started && t.used < now)
      .sort((a, b) => a[1].used - b[1].used);
    for (const [key, tile] of old) {
      if (this.cachedTilePixels <= budget) {
        break;
      }
      if (tile === this.building) {
        this.building = null;
      }
      tile.job.dispose();
      this.tiles.delete(key);
      this.cachedTilePixels -= tile.job.pixels;
    }
  }

  private drawTile(ctx: CanvasRenderingContext2D, tile: Tile, layer: 'water' | 'land', v: WorldView2D, scale: number): void {
    const job = tile.job;
    const image = layer === 'water' ? job.water : job.land;
    if (!image) {
      return;
    }
    // Edges snapped to device pixels: neighbouring tiles meet without a seam.
    const snap = (css: number) => Math.round(css * scale) / scale;
    const x0 = snap(v.ox + job.x0 * v.ppu);
    const y0 = snap(v.oy + job.y0 * v.ppu);
    const x1 = snap(v.ox + (job.x0 + job.pixelWidth / job.ppu) * v.ppu);
    const y1 = snap(v.oy + (job.y0 + job.pixelHeight / job.ppu) * v.ppu);
    if (x1 <= 0 || y1 <= 0 || x0 >= v.width || y0 >= v.height) {
      return;
    }
    ctx.drawImage(image, 0, 0, job.pixelWidth, job.pixelHeight, x0, y0, x1 - x0, y1 - y0);
  }

  // ---- rendering --------------------------------------------------------------

  private drawJob(ctx: CanvasRenderingContext2D, job: RasterJob, layer: 'water' | 'land', v: WorldView2D): void {
    const image = layer === 'water' ? job.water : job.land;
    if (!image) {
      return;
    }
    const t = job.ppu;
    const rw = job.pixelWidth / t;
    const rh = job.pixelHeight / t;
    const x0 = Math.max(0, -v.ox / v.ppu - job.x0);
    const y0 = Math.max(0, -v.oy / v.ppu - job.y0);
    const x1 = Math.min(rw, (v.width - v.ox) / v.ppu - job.x0);
    const y1 = Math.min(rh, (v.height - v.oy) / v.ppu - job.y0);
    if (!(x1 > x0 && y1 > y0)) {
      return;
    }
    ctx.drawImage(
      image,
      x0 * t,
      y0 * t,
      (x1 - x0) * t,
      (y1 - y0) * t,
      v.ox + (job.x0 + x0) * v.ppu,
      v.oy + (job.y0 + y0) * v.ppu,
      (x1 - x0) * v.ppu,
      (y1 - y0) * v.ppu,
    );
  }

  /** Renders rows of `job` until the budget (since `t0`) runs out, and uploads them. */
  private stepJob(job: RasterJob, t0: number, budgetMs: number): void {
    const waterImg = job.waterImg;
    const landImg = job.landImg;
    if (!waterImg || !landImg) {
      return;
    }
    const start = job.row;
    while (job.row < job.pixelHeight) {
      this.renderRow(job, job.row, waterImg.data, landImg.data);
      job.row++;
      if ((job.row & 7) === 0 && performance.now() - t0 > budgetMs) {
        break;
      }
    }
    const rowsDone = job.row - start;
    if (rowsDone > 0) {
      job.water?.getContext('2d')?.putImageData(waterImg, 0, 0, 0, start, job.pixelWidth, rowsDone);
      job.land?.getContext('2d')?.putImageData(landImg, 0, 0, 0, start, job.pixelWidth, rowsDone);
    }
    if (job.row >= job.pixelHeight) {
      job.finish();
    }
  }

  private renderRow(job: RasterJob, py: number, water: Uint8ClampedArray, land: Uint8ClampedArray): void {
    const field = this.field;
    const gradX = this.gradX as Float32Array;
    const gradY = this.gradY as Float32Array;
    const colI = job.colI as Int32Array;
    const colT = job.colT as Float32Array;
    const h = this.heights;
    const cols = field.cols;
    const ppu = job.ppu;
    const ox = job.x0;
    const wy = job.y0 + (py + 0.5) / ppu;
    const fy = Math.min(field.rows - 1, wy / field.cell);
    const j = Math.min(Math.floor(fy), field.rows - 2);
    const ty = fy - j;
    const [lx, ly, lz] = this.light;
    const landLut = this.landLut;
    const waterLut = this.waterLut;
    const relief = this.palette.relief;
    const noise = this.noise;
    const ny0 = wy / NOISE_CELL;
    const nj = Math.floor(ny0);
    const nty = ny0 - nj;
    const nRow0 = (((nj % NOISE_SIZE) + NOISE_SIZE) % NOISE_SIZE) * NOISE_SIZE;
    const nRow1 = ((((nj + 1) % NOISE_SIZE) + NOISE_SIZE) % NOISE_SIZE) * NOISE_SIZE;
    // Lagoons this row passes through (usually none).
    const lag = this.lagoons;
    let lagCount = 0;
    for (let n = 0; n < lag.length; n += 3) {
      if (Math.abs(wy - lag[n + 1]) < lag[n + 2]) {
        this.rowLagoons[lagCount++] = n;
      }
    }
    let o = py * job.pixelWidth * 4;

    for (let px = 0; px < job.pixelWidth; px++, o += 4) {
      const i = colI[px];
      const tx = colT[px];
      const k = j * cols + i;
      const w00 = (1 - tx) * (1 - ty);
      const w10 = tx * (1 - ty);
      const w01 = (1 - tx) * ty;
      const w11 = tx * ty;
      const height = h[k] * w00 + h[k + 1] * w10 + h[k + cols] * w01 + h[k + cols + 1] * w11;
      const gx = gradX[k] * w00 + gradX[k + 1] * w10 + gradX[k + cols] * w01 + gradX[k + cols + 1] * w11;
      const gy = gradY[k] * w00 + gradY[k + 1] * w10 + gradY[k + cols] * w01 + gradY[k + cols + 1] * w11;

      // Hillshade: Lambert against the sun, relative to flat ground (= 1).
      const nx = -gx * relief;
      const nyv = -gy * relief;
      const inv = 1 / Math.sqrt(nx * nx + nyv * nyv + 1);
      const rel = Math.max(0, (nx * lx + nyv * ly + lz) * inv) / lz;

      // ---- land layer ----
      const hl = height > 0 ? height : 0;
      const li = Math.min(255, (hl * 255) | 0) * 3;
      let r = landLut[li];
      let g = landLut[li + 1];
      let b = landLut[li + 2];
      if (hl > BEACH_TOP) {
        // Steep ground shows bare rock.
        const tilt = Math.sqrt(nx * nx + nyv * nyv);
        const rock = smoothstep(ROCK_TILT_START, ROCK_TILT_FULL, tilt) * 0.7;
        if (rock > 0) {
          r += (ROCK_RGB[0] - r) * rock;
          g += (ROCK_RGB[1] - g) * rock;
          b += (ROCK_RGB[2] - b) * rock;
        }
        // Canopy / meadow texture: smooth value noise at ~0.35 world units,
        // faded in just above the beach.
        const nx0 = (ox + (px + 0.5) / ppu) / NOISE_CELL;
        const ni = Math.floor(nx0);
        const ntx = nx0 - ni;
        const c0 = ((ni % NOISE_SIZE) + NOISE_SIZE) % NOISE_SIZE;
        const c1 = (c0 + 1) % NOISE_SIZE;
        const n0 = noise[nRow0 + c0] + (noise[nRow0 + c1] - noise[nRow0 + c0]) * ntx;
        const n1 = noise[nRow1 + c0] + (noise[nRow1 + c1] - noise[nRow1 + c0]) * ntx;
        const tex = 1 + 0.2 * (n0 + (n1 - n0) * nty - 0.5) * Math.min(1, (hl - BEACH_TOP) * 25);
        r *= tex;
        g *= tex;
        b *= tex;
      }
      const shade = Math.max(0.5, Math.min(1.28, 0.3 + 0.7 * rel));
      land[o] = r * shade;
      land[o + 1] = g * shade;
      land[o + 2] = b * shade;
      land[o + 3] = 255;

      // ---- water layer ----
      const depth = height < 0 ? -height : 0;
      const wi = Math.min(255, (depth * 255) | 0) * 3;
      // The seabed relief shows faintly through shallow water.
      let ws = 1 + (Math.min(1.25, Math.max(0.75, 0.3 + 0.7 * rel)) - 1) * 0.35 * (1 - Math.min(1, depth * 12));
      if (depth > 0 && depth < SHADOW_MAX_DEPTH) {
        // Cast shadow of nearby land toward the lower right.
        const sx = ox + (px + 0.5) / ppu;
        if (this.shading.heightAt(sx + lx * SHADOW_NEAR * 1.6, wy + ly * SHADOW_NEAR * 1.6) > 0) {
          ws *= 0.8;
        } else if (this.shading.heightAt(sx + lx * SHADOW_FAR * 1.6, wy + ly * SHADOW_FAR * 1.6) > 0.25) {
          ws *= 0.9;
        }
      }
      let wr = waterLut[wi];
      let wg = waterLut[wi + 1];
      let wb = waterLut[wi + 2];
      if (lagCount > 0 && depth > 0 && depth < LAGOON_MAX_DEPTH) {
        // Knee-deep lagoon: turquoise over sand with ripples, blended in by
        // the strongest lagoon covering this point.
        const wx = ox + (px + 0.5) / ppu;
        let wgt = 0;
        for (let m = 0; m < lagCount; m++) {
          const n = this.rowLagoons[m];
          wgt = Math.max(wgt, lagoonWeight(Math.hypot(wx - lag[n], wy - lag[n + 1]), lag[n + 2], depth));
        }
        if (wgt > 0) {
          // Sand ripples: the canopy noise at twice the frequency across the row.
          const ripple = noise[nRow0 + (((wx / NOISE_CELL) * 2) | 0) % NOISE_SIZE];
          const c = lagoonWaterRgb(depth, ripple, this.lagoonRgb);
          wr += (c[0] - wr) * wgt;
          wg += (c[1] - wg) * wgt;
          wb += (c[2] - wb) * wgt;
        }
      }
      water[o] = wr * ws;
      water[o + 1] = wg * ws;
      water[o + 2] = wb * ws;
      water[o + 3] = 255;
    }
  }
}

/** The field's node heights after COARSE_SMOOTH_PASSES of a 3 x 3 binomial blur (edges clamped). */
function smoothHeights(field: TerrainField): Float32Array {
  const { cols, rows } = field;
  const a = new Float32Array(field.heights);
  const b = new Float32Array(a.length);
  for (let pass = 0; pass < COARSE_SMOOTH_PASSES; pass++) {
    for (let j = 0; j < rows; j++) {
      const row = j * cols;
      for (let i = 0; i < cols; i++) {
        b[row + i] = (a[row + Math.max(0, i - 1)] + 2 * a[row + i] + a[row + Math.min(cols - 1, i + 1)]) / 4;
      }
    }
    for (let j = 0; j < rows; j++) {
      const up = Math.max(0, j - 1) * cols;
      const down = Math.min(rows - 1, j + 1) * cols;
      for (let i = 0; i < cols; i++) {
        a[j * cols + i] = (b[up + i] + 2 * b[j * cols + i] + b[down + i]) / 4;
      }
    }
  }
  return a;
}

function makeCanvas(w: number, h: number): HTMLCanvasElement {
  const c = document.createElement('canvas');
  c.width = w;
  c.height = h;
  return c;
}

function smoothstep(e0: number, e1: number, x: number): number {
  const t = Math.max(0, Math.min(1, (x - e0) / (e1 - e0)));
  return t * t * (3 - 2 * t);
}
