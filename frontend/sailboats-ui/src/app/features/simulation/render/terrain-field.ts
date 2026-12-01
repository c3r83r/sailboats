// Client-side view of the server's terrain height map (no three.js: shared by
// the 2D canvas, the 3D scene and the town layout generator).

import { TerrainGrid } from '../../../store/simulation/simulation.models';

/** Byte that encodes sea level in `TerrainGrid.heights`. */
export const SEA_LEVEL_BYTE = 128;
const BYTE_SCALE = 127;

/** Decodes standard base64 into bytes. */
export function decodeBase64Bytes(b64: string): Uint8Array {
  const bin = atob(b64);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) {
    out[i] = bin.charCodeAt(i);
  }
  return out;
}

/** Height (-1 deepest .. 0 coastline .. 1 highest peak) of an encoded byte. */
export function byteToHeight(b: number): number {
  const h = (b - SEA_LEVEL_BYTE) / BYTE_SCALE;
  return h < -1 ? -1 : h > 1 ? 1 : h;
}

const cache = new WeakMap<TerrainGrid, TerrainField | null>();

/**
 * The lake's height field: node (i, j) sits at world (i * cell, j * cell);
 * samples between nodes are bilinear and anything outside the grid is open,
 * deep water — exactly like the server's `TerrainGrid.heightAt`, so land on
 * screen is land in the physics. Land is `height > 0`.
 */
export class TerrainField {
  /** World extent covered by the grid (may be a little larger than the lake). */
  readonly width: number;
  readonly height: number;

  constructor(
    readonly cols: number,
    readonly rows: number,
    readonly cell: number,
    /** Row-major node heights, -1..1. */
    readonly heights: Float32Array,
  ) {
    this.width = (cols - 1) * cell;
    this.height = (rows - 1) * cell;
  }

  /**
   * Decodes a grid from the snapshot (cached per grid object, so the 2D and 3D
   * views share one decode). Returns null for a malformed grid.
   */
  static fromGrid(grid: TerrainGrid | null | undefined): TerrainField | null {
    if (!grid) {
      return null;
    }
    if (cache.has(grid)) {
      return cache.get(grid) ?? null;
    }
    let field: TerrainField | null = null;
    const { cols, rows, cell } = grid;
    if (Number.isInteger(cols) && Number.isInteger(rows) && cols >= 2 && rows >= 2 && cell > 0 && typeof grid.heights === 'string') {
      try {
        const bytes = decodeBase64Bytes(grid.heights);
        if (bytes.length === cols * rows) {
          const heights = new Float32Array(bytes.length);
          for (let k = 0; k < bytes.length; k++) {
            heights[k] = byteToHeight(bytes[k]);
          }
          field = new TerrainField(cols, rows, cell, heights);
        }
      } catch {
        field = null; // not valid base64
      }
    }
    cache.set(grid, field);
    return field;
  }

  /** The grid's field if {@link fromGrid} has decoded it already (null: malformed), else undefined. Never decodes. */
  static decoded(grid: TerrainGrid | null | undefined): TerrainField | null | undefined {
    return grid ? cache.get(grid) : undefined;
  }

  node(i: number, j: number): number {
    return this.heights[j * this.cols + i];
  }

  /** Bilinear height at world (x, y); -1 (open water) outside the grid. */
  heightAt(x: number, y: number): number {
    const fx = x / this.cell;
    const fy = y / this.cell;
    if (!(fx >= 0 && fy >= 0 && fx <= this.cols - 1 && fy <= this.rows - 1)) {
      return -1;
    }
    const i = Math.min(fx | 0, this.cols - 2);
    const j = Math.min(fy | 0, this.rows - 2);
    const tx = fx - i;
    const ty = fy - j;
    const h = this.heights;
    const k = j * this.cols + i;
    const a = h[k] + (h[k + 1] - h[k]) * tx;
    const b = h[k + this.cols] + (h[k + this.cols + 1] - h[k + this.cols]) * tx;
    return a + (b - a) * ty;
  }

  isLand(x: number, y: number): boolean {
    return this.heightAt(x, y) > 0;
  }

  /**
   * Distance from (x, y) along the unit direction (dx, dy) to the first land,
   * capped at `maxDistance` (fixed-step march; the client has no distance field).
   */
  distanceToLand(x: number, y: number, dx: number, dy: number, maxDistance: number): number {
    const step = Math.max(this.cell * 0.75, 0.25);
    for (let t = step; t < maxDistance; t += step) {
      if (this.heightAt(x + dx * t, y + dy * t) > 0) {
        return t;
      }
    }
    return maxDistance;
  }
}

// Wind-shadow constants mirrored from the server (LakeWorld.windFieldFactor).
// Temporary: from stage W1 the server sends the local wind per boat and the
// views should read that instead of re-deriving it.
const WIND_BLOCK_FACTOR = 0.12;
const SHADOW_LENGTH = 9;
const SHADOW_SAMPLES = 9;
const SHADOW_STRENGTH = 0.6;
const VENTURI_RANGE = 6;
const VENTURI_MAX = 0.6;

/**
 * Local wind multiplier from the terrain: blocked over land, slowed in the lee
 * of land upwind (taller land shades further), boosted in a gap with land on
 * both sides across the wind. (wx, wy) is the unit vector the wind blows toward.
 */
export function terrainWindFactor(field: TerrainField, x: number, y: number, wx: number, wy: number): number {
  if (field.heightAt(x, y) > 0) {
    return WIND_BLOCK_FACTOR;
  }
  let factor = 1;
  for (let k = 1; k <= SHADOW_SAMPLES; k++) {
    const d = (SHADOW_LENGTH * k) / SHADOW_SAMPLES;
    const h = field.heightAt(x - wx * d, y - wy * d);
    if (h > 0) {
      const reach = SHADOW_LENGTH * (0.6 + 0.8 * Math.min(1, h * 2));
      factor *= 1 - SHADOW_STRENGTH * Math.max(0, 1 - d / reach);
      break;
    }
  }
  const left = field.distanceToLand(x, y, -wy, wx, VENTURI_RANGE);
  if (left < VENTURI_RANGE) {
    const right = field.distanceToLand(x, y, wy, -wx, VENTURI_RANGE);
    if (right < VENTURI_RANGE) {
      const closeness = Math.max(0, 1 - (left + right) / (2 * VENTURI_RANGE));
      factor *= 1 + VENTURI_MAX * closeness;
    }
  }
  return Math.max(0.05, Math.min(1.7, factor));
}
