// Terrain colours shared by the 2D raster and the 3D mesh (no three.js).
//
// Heights are normalised per lake (the highest peak of every lake is 1) and
// quantised in 1/127 steps, so absolute height bands would make one lake all
// rock and the next all meadow. Above the beach the land is therefore coloured
// by height RANK on this map (percentile): every lake gets the same mix of
// meadow, forest, rock and a little snow on its very highest peaks.

import { TerrainField } from './terrain-field';

export type Rgb = [number, number, number];

/** Land below this height is beach, coloured by absolute height. */
export const BEACH_TOP = 0.022;

const BEACH_STOPS: [number, string][] = [
  [0, '#d6c189'], // wet sand at the waterline
  [0.008, '#e6d39d'], // dry beach
  [BEACH_TOP, '#d2cf94'], // sand giving way to dune grass
];
// Above the beach, by percentile of land height on this map.
const LAND_RANK_STOPS: [number, string][] = [
  [0, '#b9c47c'], // dune grass
  [0.12, '#97b264'], // meadow
  [0.35, '#76a053'], // grass
  [0.6, '#5a8545'], // forest
  [0.8, '#4b733d'], // deep forest
  [0.9, '#66705a'], // scrub
  [0.95, '#8b857c'], // rock
  [0.99, '#a7a39b'], // high rock
  [0.997, '#eef2f6'], // snow, only the very top
  [1, '#fafcfd'],
];
// Water by depth (0 = coastline .. 1 = deepest). Turquoise only in the first
// few steps off the beach; the open lake sits in a narrow blue band so the
// bathymetry reads as gentle shading, not marbling.
const WATER_STOPS: [number, string][] = [
  [0, '#7fd8d0'],
  [0.012, '#4fc0cf'],
  [0.03, '#2fa1cb'],
  [0.06, '#2389c1'],
  [0.15, '#1f80b6'],
  [0.3, '#1c74a8'],
  [0.6, '#17628f'],
  [1, '#114f73'],
];
/** Bare rock shown on steep slopes. */
export const ROCK_RGB: Rgb = hexRgb('#8b857c');

const paletteCache = new WeakMap<TerrainField, TerrainPalette>();

/** Per-map colour tables: index with `Math.min(255, (h * 255) | 0) * 3`. */
export class TerrainPalette {
  /** Palette of a field, shared by the 2D and 3D views (cached per field). */
  static of(field: TerrainField): TerrainPalette {
    let p = paletteCache.get(field);
    if (!p) {
      p = new TerrainPalette(field);
      paletteCache.set(field, p);
    }
    return p;
  }

  /** sRGB (0..255) land colour by height 0..1. */
  readonly land = new Float32Array(256 * 3);
  /** sRGB (0..255) water colour by depth 0..1. */
  readonly water: Float32Array;
  /**
   * Hillshade exaggeration for this map: chosen so typical (85th percentile)
   * slopes tilt the shading normal by ~40 degrees on every lake.
   */
  readonly relief: number;

  constructor(field: TerrainField) {
    const landHeights: number[] = [];
    const slopes: number[] = [];
    const { cols, rows } = field;
    for (let j = 0; j < rows; j++) {
      for (let i = 0; i < cols; i++) {
        const h = field.node(i, j);
        if (h > 0) {
          landHeights.push(h);
          const gx = (field.node(Math.min(cols - 1, i + 1), j) - field.node(Math.max(0, i - 1), j)) / 2;
          const gy = (field.node(i, Math.min(rows - 1, j + 1)) - field.node(i, Math.max(0, j - 1))) / 2;
          slopes.push(Math.hypot(gx, gy));
        }
      }
    }
    landHeights.sort((a, b) => a - b);
    slopes.sort((a, b) => a - b);
    const q85 = slopes.length ? slopes[Math.floor((slopes.length - 1) * 0.85)] : 0.05;
    this.relief = Math.max(2, Math.min(12, 0.85 / Math.max(1e-3, q85)));

    const beach = stopsRgb(BEACH_STOPS);
    const rank = stopsRgb(LAND_RANK_STOPS);
    const tmp: Rgb = [0, 0, 0];
    for (let k = 0; k < 256; k++) {
      const h = k / 255;
      if (h <= BEACH_TOP || !landHeights.length) {
        sample(beach, Math.min(h, BEACH_TOP), tmp);
      } else {
        // Percentile of h among this map's land nodes above the beach.
        sample(rank, percentile(landHeights, h, BEACH_TOP), tmp);
      }
      this.land[k * 3] = tmp[0];
      this.land[k * 3 + 1] = tmp[1];
      this.land[k * 3 + 2] = tmp[2];
    }
    this.water = buildLut(WATER_STOPS);
  }
}

// Fraction of land heights above `floor` that are <= h (binary search).
function percentile(sorted: number[], h: number, floor: number): number {
  const lo = upperBound(sorted, floor);
  const hi = upperBound(sorted, h);
  const n = sorted.length - lo;
  return n > 0 ? Math.max(0, Math.min(1, (hi - lo) / n)) : 0;
}

function upperBound(sorted: number[], v: number): number {
  let lo = 0;
  let hi = sorted.length;
  while (lo < hi) {
    const mid = (lo + hi) >>> 1;
    if (sorted[mid] <= v) {
      lo = mid + 1;
    } else {
      hi = mid;
    }
  }
  return lo;
}

export function hexRgb(hex: string): Rgb {
  const v = parseInt(hex.slice(1), 16);
  return [(v >> 16) & 255, (v >> 8) & 255, v & 255];
}

type RgbStop = [number, number, number, number];

function stopsRgb(stops: [number, string][]): RgbStop[] {
  return stops.map(([t, c]) => [t, ...hexRgb(c)] as RgbStop);
}

function sample(stops: RgbStop[], t: number, out: Rgb): void {
  let s = 0;
  while (s < stops.length - 2 && t > stops[s + 1][0]) {
    s++;
  }
  const [t0, r0, g0, b0] = stops[s];
  const [t1, r1, g1, b1] = stops[s + 1];
  const f = t1 > t0 ? Math.max(0, Math.min(1, (t - t0) / (t1 - t0))) : 0;
  out[0] = r0 + (r1 - r0) * f;
  out[1] = g0 + (g1 - g0) * f;
  out[2] = b0 + (b1 - b0) * f;
}

function buildLut(stops: [number, string][]): Float32Array {
  const rgb = stopsRgb(stops);
  const lut = new Float32Array(256 * 3);
  const tmp: Rgb = [0, 0, 0];
  for (let k = 0; k < 256; k++) {
    sample(rgb, k / 255, tmp);
    lut[k * 3] = tmp[0];
    lut[k * 3 + 1] = tmp[1];
    lut[k * 3 + 2] = tmp[2];
  }
  return lut;
}
