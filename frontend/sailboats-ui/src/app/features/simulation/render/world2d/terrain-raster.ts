import { Lagoon } from '../../../../store/simulation/simulation.models';
import { TerrainField } from '../terrain-field';
import { BEACH_TOP, ROCK_RGB, Rgb, TerrainPalette, hexRgb } from '../terrain-palette';

/** Upper bound on raster pixels per layer (memory + one-off render time). */
const MAX_PIXELS = 2_500_000;
const MIN_PX_PER_UNIT = 4;
const MAX_PX_PER_UNIT = 32;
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
 * Pre-rendered top-down terrain for the 2D view, built once per map from the
 * height field: a WATER layer (colour by depth, faint seabed relief, island
 * cast shadows) and a LAND layer (per-map {@link TerrainPalette} tints, rock
 * on steep slopes,
 * canopy texture, hillshade lit from the same upper-left sun as the 2D
 * shadows). The view clips the land layer to the vector coastline so the shore
 * stays crisp at any zoom.
 *
 * Rendering is time-sliced ({@link step}) so a big lake never blocks a frame.
 */
export class TerrainRaster {
  readonly water: HTMLCanvasElement;
  readonly land: HTMLCanvasElement;
  readonly pxPerUnit: number;
  readonly pixelWidth: number;
  readonly pixelHeight: number;

  private row = 0;
  private waterImg: ImageData | null;
  private landImg: ImageData | null;
  private gradX: Float32Array | null;
  private gradY: Float32Array | null;
  private colI: Int32Array | null;
  private colT: Float32Array | null;
  private readonly noise: Float32Array;
  private readonly palette: TerrainPalette;
  private readonly light: [number, number, number];
  /** Lagoon circles (x, y, radius) in world units, and the ones crossing the current row. */
  private readonly lagoons: Float32Array;
  private readonly rowLagoons: Int32Array;
  private readonly lagoonRgb: Rgb = [0, 0, 0];

  /**
   * `lightX/Y`: screen direction shadows fall toward (the sun is opposite).
   * `lagoons`: shallow basins drawn as turquoise over sand.
   */
  constructor(
    private readonly field: TerrainField,
    lightX: number,
    lightY: number,
    lagoons: readonly Lagoon[] = [],
  ) {
    const valid = lagoons.filter((l) => Number.isFinite(l.x) && Number.isFinite(l.y) && l.radius > 0);
    this.lagoons = new Float32Array(valid.length * 3);
    valid.forEach((l, n) => {
      this.lagoons[n * 3] = l.x;
      this.lagoons[n * 3 + 1] = l.y;
      this.lagoons[n * 3 + 2] = l.radius;
    });
    this.rowLagoons = new Int32Array(valid.length);
    this.palette = TerrainPalette.of(field);
    const area = Math.max(1, field.width * field.height);
    this.pxPerUnit = Math.max(MIN_PX_PER_UNIT, Math.min(MAX_PX_PER_UNIT, Math.sqrt(MAX_PIXELS / area)));
    this.pixelWidth = Math.max(1, Math.ceil(field.width * this.pxPerUnit));
    this.pixelHeight = Math.max(1, Math.ceil(field.height * this.pxPerUnit));
    this.water = makeCanvas(this.pixelWidth, this.pixelHeight);
    this.land = makeCanvas(this.pixelWidth, this.pixelHeight);
    this.waterImg = new ImageData(this.pixelWidth, this.pixelHeight);
    this.landImg = new ImageData(this.pixelWidth, this.pixelHeight);

    const len = Math.hypot(lightX, lightY, 1.25);
    this.light = [-lightX / len, -lightY / len, 1.25 / len];

    // Node gradients (height units per cell), central differences.
    const { cols, rows } = field;
    this.gradX = new Float32Array(cols * rows);
    this.gradY = new Float32Array(cols * rows);
    for (let j = 0; j < rows; j++) {
      for (let i = 0; i < cols; i++) {
        const i0 = Math.max(0, i - 1);
        const i1 = Math.min(cols - 1, i + 1);
        const j0 = Math.max(0, j - 1);
        const j1 = Math.min(rows - 1, j + 1);
        this.gradX[j * cols + i] = (field.node(i1, j) - field.node(i0, j)) / Math.max(1, i1 - i0);
        this.gradY[j * cols + i] = (field.node(i, j1) - field.node(i, j0)) / Math.max(1, j1 - j0);
      }
    }
    // Per-column grid lookup (the same for every row).
    this.colI = new Int32Array(this.pixelWidth);
    this.colT = new Float32Array(this.pixelWidth);
    for (let px = 0; px < this.pixelWidth; px++) {
      const fx = Math.min(cols - 1, ((px + 0.5) / this.pxPerUnit) / field.cell);
      const i = Math.min(Math.floor(fx), cols - 2);
      this.colI[px] = i;
      this.colT[px] = fx - i;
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

  get done(): boolean {
    return this.waterImg === null;
  }

  /** Fraction of rows rendered (0..1). */
  get progress(): number {
    return this.done ? 1 : this.row / this.pixelHeight;
  }

  /**
   * Renders rows for at most `budgetMs` and uploads them. Returns true once the
   * whole raster is finished.
   */
  step(budgetMs: number): boolean {
    const waterImg = this.waterImg;
    const landImg = this.landImg;
    if (!waterImg || !landImg) {
      return true;
    }
    const start = this.row;
    const t0 = performance.now();
    while (this.row < this.pixelHeight) {
      this.renderRow(this.row, waterImg.data, landImg.data);
      this.row++;
      if ((this.row & 7) === 0 && performance.now() - t0 > budgetMs) {
        break;
      }
    }
    const rowsDone = this.row - start;
    if (rowsDone > 0) {
      this.water.getContext('2d')?.putImageData(waterImg, 0, 0, 0, start, this.pixelWidth, rowsDone);
      this.land.getContext('2d')?.putImageData(landImg, 0, 0, 0, start, this.pixelWidth, rowsDone);
    }
    if (this.row >= this.pixelHeight) {
      // Finished: drop the CPU-side buffers, keep only the two canvases.
      this.waterImg = null;
      this.landImg = null;
      this.gradX = null;
      this.gradY = null;
      this.colI = null;
      this.colT = null;
      return true;
    }
    return false;
  }

  /** Frees the canvases' backing stores. */
  dispose(): void {
    this.waterImg = null;
    this.landImg = null;
    this.water.width = this.water.height = 0;
    this.land.width = this.land.height = 0;
  }

  private renderRow(py: number, water: Uint8ClampedArray, land: Uint8ClampedArray): void {
    const field = this.field;
    const gradX = this.gradX as Float32Array;
    const gradY = this.gradY as Float32Array;
    const colI = this.colI as Int32Array;
    const colT = this.colT as Float32Array;
    const h = field.heights;
    const cols = field.cols;
    const ppu = this.pxPerUnit;
    const wy = (py + 0.5) / ppu;
    const fy = Math.min(field.rows - 1, wy / field.cell);
    const j = Math.min(Math.floor(fy), field.rows - 2);
    const ty = fy - j;
    const [lx, ly, lz] = this.light;
    const landLut = this.palette.land;
    const waterLut = this.palette.water;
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
    let o = py * this.pixelWidth * 4;

    for (let px = 0; px < this.pixelWidth; px++, o += 4) {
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
        const nx0 = ((px + 0.5) / ppu) / NOISE_CELL;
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
        const sx = (px + 0.5) / ppu;
        if (field.heightAt(sx + lx * SHADOW_NEAR * 1.6, wy + ly * SHADOW_NEAR * 1.6) > 0) {
          ws *= 0.8;
        } else if (field.heightAt(sx + lx * SHADOW_FAR * 1.6, wy + ly * SHADOW_FAR * 1.6) > 0.25) {
          ws *= 0.9;
        }
      }
      let wr = waterLut[wi];
      let wg = waterLut[wi + 1];
      let wb = waterLut[wi + 2];
      if (lagCount > 0 && depth > 0 && depth < LAGOON_MAX_DEPTH) {
        // Knee-deep lagoon: turquoise over sand with ripples, blended in by
        // the strongest lagoon covering this point.
        const wx = (px + 0.5) / ppu;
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
