// Where the board riders of every town live, walk and ride: the town's riding
// spot (a disc of clear water off a sandy beach, a lagoon when one is near) and
// each rider's walk from their own front door to the beach. Pure and
// deterministic (no three.js, no clock): built from the terrain, the town
// layouts and the port seeds, so every player gets the same plan.
//
// Everything that costs here is a resumable job (a generator that yields after
// every small slice of work), so the beach life works a big lake out a little
// per frame and never stalls one; the plain functions run the same jobs to the end.

import { Lagoon, TerrainGrid, WorldMap } from '../../../../store/simulation/simulation.models';
import { TerrainField, byteToHeight } from '../terrain-field';
import { TownHouse, TownLayout, mulberry32, seedToUint32 } from '../town-layout';

// The loops below run hot: Math is looked up once (in a sandboxed global, as under
// the unit tests, every lookup of a global is a slow property access).
const { abs, min, max, floor, ceil, round, sqrt, cos, sin, PI } = Math;
const SQRT2 = Math.SQRT2;
const INF = Number.POSITIVE_INFINITY;
const isFiniteNumber = Number.isFinite;

export type LocalVessel = 'windsurf' | 'kite';

/** A beach is low land at the waterline: this high at most where the rider stands to rig. */
export const BEACH_MAX_HEIGHT = 0.05;
/** Water shallower than this (normalised height) is shore for the riders. */
export const SHORE_HEIGHT = -0.003;
/** Dry ground a rider walks on. */
export const WALK_MIN_HEIGHT = 0.0008;
/** Smallest radius (world units) of clear water worth riding. */
export const MIN_AREA_RADIUS = 1.4;
/** Nobody walks further than this (world units) to the beach, on any lake: they are home a minute or so after landing. */
export const MAX_WALK = 20;
/** Riders keep this far (world units) from the edge of the lake rectangle. */
const LAKE_EDGE_MARGIN = 1.5;
/** Riders per town by port size: [fewest, most] (never more than the town has houses). */
const GROUP_BY_SIZE: Readonly<Record<1 | 2 | 3, readonly [number, number]>> = { 1: [2, 2], 2: [3, 4], 3: [5, 6] };
/** Cells of the walking grid (world units). */
const WALK_CELL_MIN = 0.25;
const WALK_CELL_MAX = 0.5;
/** Houses are kept clear by this much on the walking grid's nodes, and by this much between them. */
const HOUSE_MARGIN = 0.1;
const HOUSE_EXACT = 0.05;
/** Scene height of the highest land (normalised 1), for slopes: like the 3D relief on a medium lake. */
const RELIEF = 2.6;
/** Extra walking cost per unit climbed or descended (so paths go round hills), and the steepest grade walked. */
const CLIMB_COST = 7;
const MAX_GRADE = 1;
/** A smoothed path never climbs more than this above the higher of the two points it joins. */
const HILL_TOLERANCE = 0.015;
const MAX_SKIP = 48;
/** Lagoons are the board spots: their walking distance counts this much, less a bonus (world units). */
const LAGOON_PREFERENCE = 0.4;
const LAGOON_BONUS = 1.5;
/** Rigging spots of a group spread this far apart along the beach, this many either way at most. */
const RIG_SPACING = 0.55;
const RIG_SLOTS = 6;
/** Choosing the spot: what one more rider is worth (world units of walk), and the room to ride. */
const RIDER_WORTH = 8;
const ROOM_WORTH = 0.15;
const ROOM_CAP = 30;
/** Workable spots compared in full before the best is taken. */
const SPOTS_COMPARED = 3;
/** A rider wades in until the water is this deep (normalised) and this clear of the shore (world units). */
const ENTRY_DEPTH = -0.006;
const ENTRY_CLEARANCE = 0.3;
const CANDIDATE_TRIES = 8;
/** Water routes: grid cell (world units, at least the terrain's), distance from the shore, look-ahead (cells). */
const ROUTE_CELL = 0.5;
const ROUTE_CLEARANCE = 0.25;
const ROUTE_LOOKAHEAD = 4;
/** A rider's straight line to a route node is checked for water this often (world units). */
const WET_STEP = 0.3;
/** Clear water is looked for straight off a beach and this much (rad) to either side. */
const DISC_TURNS: readonly number[] = [0, 0.5, -0.5, 1, -1];
/**
 * A clearance (distance to the shore) changes at most this fast along a line
 * (the chamfer distance read bilinearly, with a margin): marching through open
 * water may step that much further than the clearance it has left.
 */
const CLEARANCE_SLOPE = 1.5;

// Slices of the jobs: what is worked through between two yields.
/** Characters of base64 decoded at once (a multiple of 4). */
const DECODE_CHARS = 4096;
/** Grid cells of the distance transform. */
const SLICE_CELLS = 4096;
/** Grid nodes sampled (walking and water route grids). */
const SLICE_NODES = 512;
/** Nodes settled by a path search. */
const SLICE_POPS = 64;
/** Straight walks checked while smoothing a path. */
const SLICE_SEGMENTS = 2;

/** A resumable piece of work: yields after every slice, returns its result at the end. */
export type Job<T> = Generator<void, T, void>;

/** Runs a job to its end. */
export function finish<T>(job: Job<T>): T {
  for (;;) {
    const r = job.next();
    if (r.done) {
      return r.value;
    }
  }
}

/** A disc of clear water a group rides in (shared by towns that ride at the same lagoon). */
export interface RideArea {
  readonly cx: number;
  readonly cy: number;
  /** No shore within this radius of the centre (world units). */
  readonly r: number;
  readonly lagoon: boolean;
  /** Riders it takes at once. */
  readonly capacity: number;
  /** Port index of the town that opened it (towns sharing water are planned in port order). */
  readonly owner: number;
  /** Riders already planned on it. */
  planned: number;
}

/** Where a town's group rigs: on the sand at the waterline, facing the water. */
export interface TownBeach {
  readonly x: number;
  readonly y: number;
  /** Seaward normal (unit). */
  readonly nx: number;
  readonly ny: number;
}

export interface RiderPlan {
  readonly id: string;
  readonly vessel: LocalVessel;
  readonly house: TownHouse;
  /**
   * The walk from the front door to the rider's rigging spot on the beach
   * (x, y pairs; the first point is the door, the last the rigging spot) and
   * the distance walked at every point.
   */
  readonly path: Float32Array;
  readonly along: Float32Array;
  /** Where the rider wades into (and later out of) the water from the rigging spot. */
  readonly entryX: number;
  readonly entryY: number;
  readonly seed: number;
}

export interface TownPlan {
  readonly townId: string;
  readonly area: RideArea;
  readonly beach: TownBeach;
  readonly riders: readonly RiderPlan[];
}

/** Bilinear height at world (x, y), exactly as `TerrainField.heightAt` (-1, open water, outside the grid). */
export function sampleHeight(f: TerrainField, x: number, y: number): number {
  const fx = x / f.cell;
  const fy = y / f.cell;
  const cols = f.cols;
  if (!(fx >= 0 && fy >= 0 && fx <= cols - 1 && fy <= f.rows - 1)) {
    return -1;
  }
  let i = fx | 0;
  let j = fy | 0;
  if (i > cols - 2) i = cols - 2;
  if (j > f.rows - 2) j = f.rows - 2;
  const tx = fx - i;
  const ty = fy - j;
  const h = f.heights;
  const k = j * cols + i;
  const a = h[k] + (h[k + 1] - h[k]) * tx;
  const b = h[k + cols] + (h[k + cols + 1] - h[k + cols]) * tx;
  return a + (b - a) * ty;
}

function dist(dx: number, dy: number): number {
  return sqrt(dx * dx + dy * dy);
}

// ---- the lake's height map ---------------------------------------------------------

/** The grid's shape is sound and its heights are as long as it needs (they are decoded later, a slice at a time). */
export function gridShapeOk(grid: TerrainGrid | null | undefined): grid is TerrainGrid {
  if (!grid) {
    return false;
  }
  const { cols, rows, cell, heights } = grid;
  if (!(Number.isInteger(cols) && Number.isInteger(rows) && cols >= 2 && rows >= 2 && cell > 0 && typeof heights === 'string')) {
    return false;
  }
  const n = heights.length;
  if (n % 4 === 1) {
    return false;
  }
  const pad = heights.endsWith('==') ? 2 : heights.endsWith('=') ? 1 : 0;
  return floor((n * 3) / 4) - pad === cols * rows;
}

/** Decodes a grid's heights a slice at a time; null when they are not valid base64 of the right length. */
export function* decodeField(grid: TerrainGrid): Job<TerrainField | null> {
  const n = grid.cols * grid.rows;
  const heights = new Float32Array(n);
  const b64 = grid.heights;
  let k = 0;
  for (let at = 0; at < b64.length; at += DECODE_CHARS) {
    let bin: string;
    try {
      bin = atob(b64.slice(at, at + DECODE_CHARS));
    } catch {
      return null; // not valid base64
    }
    if (k + bin.length > n) {
      return null;
    }
    for (let i = 0; i < bin.length; i++) {
      heights[k++] = byteToHeight(bin.charCodeAt(i));
    }
    yield;
  }
  return k === n ? new TerrainField(grid.cols, grid.rows, grid.cell, heights) : null;
}

// ---- distance to the shore ---------------------------------------------------------

const shoreCache = new WeakMap<TerrainField, ShoreDistance>();

/**
 * Distance (world units) from every grid node to the nearest shore node (land
 * or water too shallow to ride), chamfer-approximated in two passes over the
 * height grid: cheap clearance checks for the riding areas and the riders.
 */
export class ShoreDistance {
  private readonly d: Float32Array;
  private job: Job<void> | null;

  /** The field's distance map (cached per field), worked out in full. */
  static of(field: TerrainField): ShoreDistance {
    const sd = ShoreDistance.lazy(field);
    sd.finish();
    return sd;
  }

  /** The field's distance map (cached per field), perhaps still to be worked out: see {@link step}. */
  static lazy(field: TerrainField): ShoreDistance {
    let sd = shoreCache.get(field);
    if (!sd) {
      sd = new ShoreDistance(field);
      shoreCache.set(field, sd);
    }
    return sd;
  }

  private constructor(private readonly field: TerrainField) {
    this.d = new Float32Array(field.cols * field.rows);
    this.job = this.passes();
  }

  get ready(): boolean {
    return this.job === null;
  }

  /** Works out one more slice of the map; true once it is ready. */
  step(): boolean {
    if (this.job && this.job.next().done) {
      this.job = null;
    }
    return this.job === null;
  }

  finish(): void {
    while (!this.step()) {
      // next slice
    }
  }

  private *passes(): Job<void> {
    const { cols, rows, cell, heights } = this.field;
    const d = this.d;
    const far = 1e6;
    const a = cell;
    const b = cell * SQRT2;
    const rowsPerSlice = max(1, floor(SLICE_CELLS / cols));
    let c = 0;
    for (let j = 0; j < rows; j++) {
      const row = j * cols;
      for (let i = 0; i < cols; i++) {
        d[row + i] = heights[row + i] > SHORE_HEIGHT ? 0 : far;
      }
      for (let i = 0; i < cols; i++) {
        const k = row + i;
        let v = d[k];
        if (v === 0) {
          continue;
        }
        if (i > 0 && (c = d[k - 1] + a) < v) v = c;
        if (j > 0) {
          if ((c = d[k - cols] + a) < v) v = c;
          if (i > 0 && (c = d[k - cols - 1] + b) < v) v = c;
          if (i < cols - 1 && (c = d[k - cols + 1] + b) < v) v = c;
        }
        d[k] = v;
      }
      if ((j + 1) % rowsPerSlice === 0) {
        yield;
      }
    }
    for (let j = rows - 1; j >= 0; j--) {
      const row = j * cols;
      for (let i = cols - 1; i >= 0; i--) {
        const k = row + i;
        let v = d[k];
        if (v === 0) {
          continue;
        }
        if (i < cols - 1 && (c = d[k + 1] + a) < v) v = c;
        if (j < rows - 1) {
          if ((c = d[k + cols] + a) < v) v = c;
          if (i < cols - 1 && (c = d[k + cols + 1] + b) < v) v = c;
          if (i > 0 && (c = d[k + cols - 1] + b) < v) v = c;
        }
        d[k] = v;
      }
      if ((rows - j) % rowsPerSlice === 0) {
        yield;
      }
    }
  }

  /** Distance to the nearest shore node at world (x, y) (bilinear; 0 on land and outside the grid). */
  at(x: number, y: number): number {
    const f = this.field;
    const fx = x / f.cell;
    const fy = y / f.cell;
    const cols = f.cols;
    if (!(fx >= 0 && fy >= 0 && fx <= cols - 1 && fy <= f.rows - 1)) {
      return 0;
    }
    let i = fx | 0;
    let j = fy | 0;
    if (i > cols - 2) i = cols - 2;
    if (j > f.rows - 2) j = f.rows - 2;
    const tx = fx - i;
    const ty = fy - j;
    const d = this.d;
    const k = j * cols + i;
    const top = d[k] + (d[k + 1] - d[k]) * tx;
    const bottom = d[k + cols] + (d[k + cols + 1] - d[k + cols]) * tx;
    return top + (bottom - top) * ty;
  }

  /**
   * Conservative radius of clear water around (x, y): no shore and no lake
   * edge within it (the chamfer error and the grid cell taken off).
   */
  clearance(x: number, y: number): number {
    const f = this.field;
    let edge = x < y ? x : y;
    const ex = f.width - x;
    const ey = f.height - y;
    if (ex < edge) edge = ex;
    if (ey < edge) edge = ey;
    edge -= LAKE_EDGE_MARGIN;
    const c = this.at(x, y) * 0.92 - f.cell;
    return edge < c ? edge : c;
  }
}

// ---- ways through the water -------------------------------------------------------------

/**
 * The way through the water to an area's centre (or to its beach) from
 * anywhere near it: a flow field, the sailing distance over a grid of water
 * from the targets outward, so a rider pushed round a headland finds his way
 * back instead of sailing straight into the land between. Worked out a slice
 * at a time ({@link step}); no way is known until it is {@link ready}.
 */
export class WaterRoute {
  private readonly x0: number;
  private readonly y0: number;
  private readonly cw: number;
  private readonly w: number;
  private readonly h: number;
  private readonly dist: Float32Array;
  private job: Job<void> | null;

  /** `targets`: x, y pairs the routes lead to; the field covers `reach` round (cx, cy). */
  constructor(
    private readonly field: TerrainField,
    shore: ShoreDistance,
    cx: number,
    cy: number,
    reach: number,
    targets: readonly number[],
  ) {
    const cw = max(ROUTE_CELL, field.cell);
    this.cw = cw;
    this.x0 = max(0, cx - reach);
    this.y0 = max(0, cy - reach);
    this.w = max(2, floor((min(field.width, cx + reach) - this.x0) / cw) + 1);
    this.h = max(2, floor((min(field.height, cy + reach) - this.y0) / cw) + 1);
    this.dist = new Float32Array(this.w * this.h).fill(INF);
    this.job = this.build(field, shore, targets.slice());
  }

  get ready(): boolean {
    return this.job === null;
  }

  /** Works out one more slice; true once the way is known. */
  step(): boolean {
    if (this.job && this.job.next().done) {
      this.job = null;
    }
    return this.job === null;
  }

  finish(): void {
    while (!this.step()) {
      // next slice
    }
  }

  private *build(field: TerrainField, shore: ShoreDistance, targets: readonly number[]): Job<void> {
    const { w, h, cw, x0, y0 } = this;
    const n = w * h;
    const open = new Uint8Array(n);
    let count = 0;
    for (let j = 0; j < h; j++) {
      for (let i = 0; i < w; i++) {
        const x = x0 + i * cw;
        const y = y0 + j * cw;
        open[j * w + i] = shore.at(x, y) >= ROUTE_CLEARANCE && sampleHeight(field, x, y) < SHORE_HEIGHT ? 1 : 0;
      }
      if ((count += w) >= SLICE_NODES) {
        count = 0;
        yield;
      }
    }
    const distance = this.dist;
    const heap = new NodeHeap();
    for (let t = 0; t < targets.length; t += 2) {
      const ti = round((targets[t] - x0) / cw);
      const tj = round((targets[t + 1] - y0) / cw);
      if (ti >= 0 && tj >= 0 && ti < w && tj < h) {
        const start = tj * w + ti;
        open[start] = 1;
        distance[start] = 0;
        heap.push(start, 0);
      }
    }
    const done = new Uint8Array(n);
    const diagonal = cw * SQRT2;
    let pops = 0;
    while (heap.size > 0) {
      const k = heap.pop();
      if (done[k]) {
        continue;
      }
      done[k] = 1;
      const i = k % w;
      const j = (k - i) / w;
      const dk = distance[k];
      for (let q = 0; q < 8; q++) {
        const ii = i + DI[q];
        const jj = j + DJ[q];
        if (ii < 0 || jj < 0 || ii >= w || jj >= h) {
          continue;
        }
        const m = jj * w + ii;
        if (!open[m] || done[m] || (q >= 4 && (!open[j * w + ii] || !open[jj * w + i]))) {
          continue; // (never across the corner of the land)
        }
        const c = dk + (q >= 4 ? diagonal : cw);
        if (c < distance[m]) {
          distance[m] = c;
          heap.push(m, c);
        }
      }
      if (++pops >= SLICE_POPS) {
        pops = 0;
        yield;
      }
    }
  }

  /**
   * Writes into `out` the unit direction from (x, y) along the water toward
   * the centre (aiming a few cells down the field, so the course is smooth).
   * False when (x, y) is not on the field or the way is not worked out yet
   * (then nothing is written).
   */
  toward(x: number, y: number, out: { x: number; y: number }): boolean {
    if (this.job) {
      return false;
    }
    const { w, h, cw } = this;
    const distance = this.dist;
    // The nearest node with a way to the targets that the rider reaches straight through the
    // water (the rider may sit just off the clear water; never one past a spit of land).
    const ci = round((x - this.x0) / cw);
    const cj = round((y - this.y0) / cw);
    let k = -1;
    for (let o = 0; o < NEAR_DI.length && k < 0; o++) {
      const i = ci + NEAR_DI[o];
      const j = cj + NEAR_DJ[o];
      if (i >= 0 && j >= 0 && i < w && j < h && distance[j * w + i] < INF && this.wet(x, y, this.x0 + i * cw, this.y0 + j * cw)) {
        k = j * w + i;
      }
    }
    if (k < 0) {
      return false;
    }
    // Follow the steepest way down for a few cells while the water stays open straight ahead, and aim there.
    for (let step = 0; step < ROUTE_LOOKAHEAD; step++) {
      const i = k % w;
      const j = (k - i) / w;
      let next = k;
      for (let q = 0; q < 8; q++) {
        const ii = i + DI[q];
        const jj = j + DJ[q];
        if (ii >= 0 && jj >= 0 && ii < w && jj < h && distance[jj * w + ii] < distance[next]) {
          next = jj * w + ii;
        }
      }
      if (next === k || !this.wet(x, y, this.x0 + (next % w) * cw, this.y0 + floor(next / w) * cw)) {
        break;
      }
      k = next;
    }
    const tx = this.x0 + (k % w) * cw - x;
    const ty = this.y0 + floor(k / w) * cw - y;
    const len = dist(tx, ty);
    if (len < 1e-6) {
      return false;
    }
    out.x = tx / len;
    out.y = ty / len;
    return true;
  }

  /** The straight line from (ax, ay) to (bx, by) runs through water deep enough to ride. */
  private wet(ax: number, ay: number, bx: number, by: number): boolean {
    const len = dist(bx - ax, by - ay);
    const n = ceil(len / WET_STEP);
    for (let s = 1; s <= n; s++) {
      const t = s / n;
      if (!(sampleHeight(this.field, ax + (bx - ax) * t, ay + (by - ay) * t) < SHORE_HEIGHT)) {
        return false;
      }
    }
    return true;
  }
}

/** Offsets of the nodes round a point, nearest first (for {@link WaterRoute.toward}). */
const NEAR_DI: number[] = [];
const NEAR_DJ: number[] = [];
{
  const near: [number, number][] = [];
  for (let dj = -2; dj <= 2; dj++) {
    for (let di = -2; di <= 2; di++) {
      near.push([di, dj]);
    }
  }
  near.sort((a, b) => a[0] * a[0] + a[1] * a[1] - (b[0] * b[0] + b[1] * b[1]));
  for (const [di, dj] of near) {
    NEAR_DI.push(di);
    NEAR_DJ.push(dj);
  }
}

// ---- walking grid --------------------------------------------------------------------

/** Dry land around one town at walking resolution, houses blocked out. */
export class WalkGrid {
  readonly cw: number;
  readonly x0: number;
  readonly y0: number;
  readonly w: number;
  readonly h: number;
  readonly height: Float32Array;
  /** 1 = walkable. */
  readonly open: Uint8Array;
  /** 1 = a house is close enough that a straight step from here needs the exact footprint test. */
  readonly nearHouse: Uint8Array;
  /** The houses on the grid. */
  private readonly houses: TownHouse[] = [];
  private readonly x1: number;
  private readonly y1: number;

  /** A grid worked out a slice at a time (the constructor works it out at once). */
  static *create(field: TerrainField, cx: number, cy: number, half: number, houses: readonly TownHouse[]): Job<WalkGrid> {
    const grid = new WalkGrid(field, cx, cy, half, houses, false);
    yield* grid.fill(houses);
    return grid;
  }

  constructor(
    readonly field: TerrainField,
    cx: number,
    cy: number,
    half: number,
    houses: readonly TownHouse[],
    /** Internal: false leaves the grid to {@link create}. */
    now = true,
  ) {
    const cw = min(WALK_CELL_MAX, max(WALK_CELL_MIN, field.cell));
    this.cw = cw;
    this.x0 = max(0, cx - half);
    this.y0 = max(0, cy - half);
    this.x1 = min(field.width, cx + half);
    this.y1 = min(field.height, cy + half);
    this.w = max(2, floor((this.x1 - this.x0) / cw) + 1);
    this.h = max(2, floor((this.y1 - this.y0) / cw) + 1);
    const n = this.w * this.h;
    this.height = new Float32Array(n);
    this.open = new Uint8Array(n);
    this.nearHouse = new Uint8Array(n);
    if (now) {
      finish(this.fill(houses));
    }
  }

  private *fill(houses: readonly TownHouse[]): Job<void> {
    const { w, h, cw, x0, y0, field } = this;
    let count = 0;
    for (let j = 0; j < h; j++) {
      for (let i = 0; i < w; i++) {
        const k = j * w + i;
        const z = sampleHeight(field, x0 + i * cw, y0 + j * cw);
        this.height[k] = z;
        this.open[k] = z > WALK_MIN_HEIGHT ? 1 : 0;
      }
      if ((count += w) >= SLICE_NODES) {
        count = 0;
        yield;
      }
    }
    for (const house of houses) {
      if (house.x > x0 - 2 && house.y > y0 - 2 && house.x < this.x1 + 2 && house.y < this.y1 + 2) {
        this.houses.push(house);
        this.blockHouse(house);
      }
    }
  }

  /** Inside (or within a whisker of) a house's walls: exact, between the grid's nodes too. */
  inHouse(x: number, y: number): boolean {
    const k = this.nodeAt(x, y);
    if (k >= 0 && !this.nearHouse[k]) {
      return false;
    }
    for (const hs of this.houses) {
      const dx = x - hs.x;
      const dy = y - hs.y;
      const ux = cos(hs.angle);
      const uy = sin(hs.angle);
      if (abs(dx * ux + dy * uy) <= hs.length / 2 + HOUSE_EXACT && abs(-dx * uy + dy * ux) <= hs.width / 2 + HOUSE_EXACT) {
        return true;
      }
    }
    return false;
  }

  xOf(k: number): number {
    return this.x0 + (k % this.w) * this.cw;
  }

  yOf(k: number): number {
    return this.y0 + floor(k / this.w) * this.cw;
  }

  /** Nearest node to a world point, or -1 outside the grid. */
  nodeAt(x: number, y: number): number {
    const i = round((x - this.x0) / this.cw);
    const j = round((y - this.y0) / this.cw);
    if (i < 0 || j < 0 || i >= this.w || j >= this.h) {
      return -1;
    }
    return j * this.w + i;
  }

  /** Dry ground clear of the houses at a world point. */
  walkableAt(x: number, y: number): boolean {
    const k = this.nodeAt(x, y);
    return k >= 0 && this.open[k] === 1 && sampleHeight(this.field, x, y) > WALK_MIN_HEIGHT && !this.inHouse(x, y);
  }

  /** The walkable node nearest to (x, y) within `reach` (world units), or -1. */
  nearestOpen(x: number, y: number, reach: number): number {
    const ci = round((x - this.x0) / this.cw);
    const cj = round((y - this.y0) / this.cw);
    const steps = ceil(reach / this.cw);
    let best = -1;
    let bestD = INF;
    for (let dj = -steps; dj <= steps; dj++) {
      for (let di = -steps; di <= steps; di++) {
        const i = ci + di;
        const j = cj + dj;
        if (i < 0 || j < 0 || i >= this.w || j >= this.h) {
          continue;
        }
        const k = j * this.w + i;
        if (!this.open[k]) {
          continue;
        }
        const d = dist(this.x0 + i * this.cw - x, this.y0 + j * this.cw - y);
        if (d <= reach && d < bestD) {
          bestD = d;
          best = k;
        }
      }
    }
    return best;
  }

  private blockHouse(hs: TownHouse): void {
    const ux = cos(hs.angle);
    const uy = sin(hs.angle);
    const hl = hs.length / 2 + HOUSE_MARGIN;
    const hw = hs.width / 2 + HOUSE_MARGIN;
    // Nodes this close may take a step (up to a cell diagonal) that clips the walls.
    const reach = dist(hl, hw) + this.cw * 1.5;
    const i0 = max(0, floor((hs.x - reach - this.x0) / this.cw));
    const i1 = min(this.w - 1, ceil((hs.x + reach - this.x0) / this.cw));
    const j0 = max(0, floor((hs.y - reach - this.y0) / this.cw));
    const j1 = min(this.h - 1, ceil((hs.y + reach - this.y0) / this.cw));
    for (let j = j0; j <= j1; j++) {
      for (let i = i0; i <= i1; i++) {
        const k = j * this.w + i;
        const dx = this.x0 + i * this.cw - hs.x;
        const dy = this.y0 + j * this.cw - hs.y;
        this.nearHouse[k] = 1;
        if (abs(dx * ux + dy * uy) <= hl && abs(-dx * uy + dy * ux) <= hw) {
          this.open[k] = 0;
        }
      }
    }
  }
}

/** Binary min-heap of grid nodes keyed by cost (lazy: stale entries are skipped by the caller). */
class NodeHeap {
  private readonly nodes: number[] = [];
  private readonly keys: number[] = [];

  get size(): number {
    return this.nodes.length;
  }

  clear(): void {
    this.nodes.length = 0;
    this.keys.length = 0;
  }

  push(node: number, key: number): void {
    const nodes = this.nodes;
    const keys = this.keys;
    let i = nodes.length;
    nodes.push(node);
    keys.push(key);
    while (i > 0) {
      const p = (i - 1) >> 1;
      if (keys[p] <= key) {
        break;
      }
      nodes[i] = nodes[p];
      keys[i] = keys[p];
      i = p;
    }
    nodes[i] = node;
    keys[i] = key;
  }

  pop(): number {
    const nodes = this.nodes;
    const keys = this.keys;
    const top = nodes[0];
    const lastNode = nodes.pop() as number;
    const lastKey = keys.pop() as number;
    const n = nodes.length;
    if (n > 0) {
      let i = 0;
      for (;;) {
        const l = 2 * i + 1;
        if (l >= n) {
          break;
        }
        const r = l + 1;
        const c = r < n && keys[r] < keys[l] ? r : l;
        if (keys[c] >= lastKey) {
          break;
        }
        nodes[i] = nodes[c];
        keys[i] = keys[c];
        i = c;
      }
      nodes[i] = lastNode;
      keys[i] = lastKey;
    }
    return top;
  }
}

/** The eight neighbours of a grid node (straight ones first). */
const DI: readonly number[] = [1, -1, 0, 0, 1, 1, -1, -1];
const DJ: readonly number[] = [0, 0, 1, -1, 1, -1, 1, -1];
/** Where a step between two nodes is checked for a house in the way. */
const STEP_CHECKS: readonly number[] = [0.25, 0.5, 0.75];

/**
 * Walking cost from `source` to every node it reaches (Dijkstra): distance on
 * the flat plus a toll for every unit climbed or descended, nothing steeper
 * than MAX_GRADE, never into the water or through a house. Stops once every
 * target is settled or past `maxCost`.
 */
export function walkCosts(grid: WalkGrid, source: number, maxCost: number, targets: readonly number[]): { cost: Float32Array; prev: Int32Array } {
  return finish(walkCostsJob(grid, source, maxCost, targets));
}

/** The arrays of one grid's path searches, used again search after search (no garbage to collect while planning). */
export class WalkSearch {
  readonly cost: Float32Array;
  readonly prev: Int32Array;
  readonly done: Uint8Array;
  readonly wanted: Uint8Array;
  readonly heap = new NodeHeap();

  constructor(grid: WalkGrid) {
    const n = grid.w * grid.h;
    this.cost = new Float32Array(n);
    this.prev = new Int32Array(n);
    this.done = new Uint8Array(n);
    this.wanted = new Uint8Array(n);
  }
}

/** {@link walkCosts} a slice at a time (the result lives in `search` until its next search). */
export function* walkCostsJob(
  grid: WalkGrid,
  source: number,
  maxCost: number,
  targets: readonly number[],
  search = new WalkSearch(grid),
): Job<{ cost: Float32Array; prev: Int32Array }> {
  const { cost, prev, done, wanted, heap } = search;
  cost.fill(INF);
  prev.fill(-1);
  done.fill(0);
  wanted.fill(0);
  heap.clear();
  let remaining = 0;
  for (const t of targets) {
    if (t >= 0 && !wanted[t]) {
      wanted[t] = 1;
      remaining++;
    }
  }
  cost[source] = 0;
  heap.push(source, 0);
  const { w, h, cw, open, height, nearHouse, field, x0, y0 } = grid;
  const diagonalLen = cw * SQRT2;
  let pops = 0;
  while (heap.size > 0) {
    const k = heap.pop();
    if (done[k]) {
      continue;
    }
    done[k] = 1;
    const ck = cost[k];
    if (ck > maxCost) {
      break;
    }
    if (wanted[k]) {
      wanted[k] = 0;
      if (--remaining === 0) {
        break;
      }
    }
    const i = k % w;
    const j = (k - i) / w;
    const hk = height[k];
    for (let q = 0; q < 8; q++) {
      const di = DI[q];
      const dj = DJ[q];
      const ii = i + di;
      const jj = j + dj;
      if (ii < 0 || jj < 0 || ii >= w || jj >= h) {
        continue;
      }
      const m = jj * w + ii;
      if (!open[m] || done[m]) {
        continue;
      }
      const diagonal = q >= 4;
      if (diagonal && (!open[j * w + ii] || !open[jj * w + i])) {
        continue; // never cut the corner of a house or the waterline
      }
      const len = diagonal ? diagonalLen : cw;
      const hm = height[m];
      const rise = (hm > hk ? hm - hk : hk - hm) * RELIEF;
      if (rise > MAX_GRADE * len) {
        continue;
      }
      if ((hm < hk ? hm : hk) < 0.02) {
        // Near the waterline: the ground between two dry nodes may still dip under water.
        if (!(sampleHeight(field, x0 + (i + di / 2) * cw, y0 + (j + dj / 2) * cw) > WALK_MIN_HEIGHT)) {
          continue;
        }
      }
      if ((nearHouse[k] || nearHouse[m]) && stepClipsHouse(grid, i, j, di, dj)) {
        continue; // the step would cut the corner of a house
      }
      const c = ck + len + CLIMB_COST * rise;
      if (c < cost[m]) {
        cost[m] = c;
        prev[m] = k;
        heap.push(m, c);
      }
    }
    if (++pops >= SLICE_POPS) {
      pops = 0;
      yield;
    }
  }
  return { cost, prev };
}

/** A step from node (i, j) to its neighbour (i + di, j + dj) passes through a house (checked at its quarters). */
function stepClipsHouse(grid: WalkGrid, i: number, j: number, di: number, dj: number): boolean {
  for (const f of STEP_CHECKS) {
    if (grid.inHouse(grid.x0 + (i + di * f) * grid.cw, grid.y0 + (j + dj * f) * grid.cw)) {
      return true;
    }
  }
  return false;
}

/** A straight walk from a to b stays on dry ground, clear of houses, without climbing over a rise. */
export function segmentWalkable(grid: WalkGrid, ax: number, ay: number, bx: number, by: number): boolean {
  const field = grid.field;
  const za = sampleHeight(field, ax, ay);
  const zb = sampleHeight(field, bx, by);
  const top = (za > zb ? za : zb) + HILL_TOLERANCE;
  const len = dist(bx - ax, by - ay);
  const step = min(grid.cw, field.cell) * 0.5;
  const steps = ceil(len / step);
  for (let s = 1; s < steps; s++) {
    const t = s / steps;
    const x = ax + (bx - ax) * t;
    const y = ay + (by - ay) * t;
    if (!grid.walkableAt(x, y) || sampleHeight(field, x, y) > top) {
      return false;
    }
  }
  return true;
}

/** Shortcuts a grid path (x, y pairs) wherever a straight walk is clear. */
export function smoothPath(grid: WalkGrid, pts: readonly number[]): number[] {
  return finish(smoothPathJob(grid, pts));
}

/** {@link smoothPath} a slice at a time. */
export function* smoothPathJob(grid: WalkGrid, pts: readonly number[]): Job<number[]> {
  const m = pts.length / 2;
  if (m <= 2) {
    return pts.slice();
  }
  const out = [pts[0], pts[1]];
  let i = 0;
  let checks = 0;
  while (i < m - 1) {
    let j = min(m - 1, i + MAX_SKIP);
    for (; j > i + 1; j--) {
      const clear = segmentWalkable(grid, pts[2 * i], pts[2 * i + 1], pts[2 * j], pts[2 * j + 1]);
      if (++checks >= SLICE_SEGMENTS) {
        checks = 0;
        yield;
      }
      if (clear) {
        break;
      }
    }
    out.push(pts[2 * j], pts[2 * j + 1]);
    i = j;
  }
  return out;
}

// ---- spots ---------------------------------------------------------------------------

interface Candidate {
  /** Beach (land at the waterline) and the seaward normal there. */
  sx: number;
  sy: number;
  nx: number;
  ny: number;
  cx: number;
  cy: number;
  r: number;
  lagoon: boolean;
  /** What the spot costs besides the walk (cramped water, a lagoon's bonus), and with the straight-line walk (to sort by). */
  rest: number;
  cost: number;
}

/** Everything one map's plan needs, shared by its towns. */
export interface PlanContext {
  readonly map: WorldMap;
  readonly field: TerrainField;
  readonly shore: ShoreDistance;
  readonly towns: readonly TownLayout[];
  /** Every house of the map (they all block the walking grids). */
  readonly houses: readonly TownHouse[];
  /** Areas planned so far (towns sharing a lagoon share its area). */
  readonly areas: RideArea[];
}

/** The plan of a lake; `shore` must be worked out (by default it is, here and now). */
export function createPlanContext(map: WorldMap, field: TerrainField, towns: readonly TownLayout[], shore = ShoreDistance.of(field)): PlanContext {
  const houses: TownHouse[] = [];
  for (const t of towns) {
    houses.push(...t.houses);
  }
  return { map, field, shore, towns, houses, areas: [] };
}

/** Lake size relative to the small lake (28 units across). */
export function lakeScale(field: TerrainField): number {
  return max(1, field.width / 28);
}

/** How far riders walk from their house to the beach at most (world units, straight from the town centre). */
export function maxWalk(field: TerrainField): number {
  return min(MAX_WALK, 9 + 5 * sqrt(lakeScale(field)));
}

/** Largest riding area (world units): a few hundred metres across on a big lake. */
export function maxAreaRadius(field: TerrainField): number {
  return 2.5 + 2.2 * sqrt(lakeScale(field));
}

/** Riders an area of radius r takes at once. */
export function areaCapacity(r: number): number {
  return max(3, min(10, round(0.6 * r * r)));
}

/** Folds the lake and port seeds into one 32-bit seed. */
export function townSeed(mapSeed: number, portSeed: number): number {
  return (seedToUint32(portSeed) ^ Math.imul(seedToUint32(mapSeed) | 0, 0x85ebca6b) ^ 0xb0a4d) >>> 0;
}

/**
 * How far from its centre a town's riding area may lie (world units): the
 * furthest beach it walks to and the furthest clear water off it, or the
 * middle of a lagoon within its walk.
 */
export function planReach(ctx: PlanContext, town: TownLayout): number {
  const walkMax = maxWalk(ctx.field);
  let reach = walkMax + maxAreaRadius(ctx.field) + 3;
  for (const lagoon of ctx.map.lagoons ?? []) {
    const d = dist(lagoon.x - town.plazaX, lagoon.y - town.plazaY);
    if (d - lagoon.radius <= walkMax) {
      reach = max(reach, d + lagoon.radius * 0.45 + 0.5);
    }
  }
  return reach;
}

/**
 * Two towns (with their {@link planReach}es) might ride the same water, so
 * the one planned second depends on the first (how full the area is): they
 * are planned in port order. Towns further apart plan in any order.
 */
export function plansMayShare(ctx: PlanContext, a: TownLayout, reachA: number, b: TownLayout, reachB: number): boolean {
  // An area is shared within 0.75 (r1 + r2) of its centre, and its riders come from as far again.
  return dist(a.plazaX - b.plazaX, a.plazaY - b.plazaY) < reachA + reachB + 3 * maxAreaRadius(ctx.field) + 1;
}

/**
 * Plans one town: the best reachable riding spot (a lagoon counts its walk
 * at LAGOON_PREFERENCE) and, for a group sized by the town, each rider's own
 * house, walk to the beach and way into the water. Null when the town has no
 * house or no beach within walking reach. Towns that may share water
 * ({@link plansMayShare}) must be planned in port order.
 */
export function planTown(ctx: PlanContext, town: TownLayout, seed: number): TownPlan | null {
  return finish(planTownJob(ctx, town, seed));
}

/** {@link planTown} a slice at a time. */
export function* planTownJob(ctx: PlanContext, town: TownLayout, seed: number): Job<TownPlan | null> {
  if (!town.houses.length) {
    return null;
  }
  const { field, shore } = ctx;
  const owner = ctx.towns.indexOf(town);
  const rand = mulberry32(seed);
  const walkMax = maxWalk(field);
  const candidates = yield* candidatesJob(ctx, town, walkMax);
  if (!candidates.length) {
    return null;
  }
  const grid = yield* WalkGrid.create(field, town.plazaX, town.plazaY, walkMax + 2, ctx.houses);
  const [lo, hi] = GROUP_BY_SIZE[town.size] ?? GROUP_BY_SIZE[2];
  const wantedGroup = lo + floor(rand() * (hi - lo + 1));
  const kiteShare = 0.35 + 0.3 * rand();
  const order = shuffled(town.houses.length, rand);

  // Doors: the walk starts at the front door (on the +normal wall) and steps out.
  const doors: { dx: number; dy: number; ox: number; oy: number; node: number }[] = [];
  for (const h of town.houses) {
    const nx = -sin(h.angle);
    const ny = cos(h.angle);
    const dx = h.x + nx * (h.width / 2 + 0.06);
    const dy = h.y + ny * (h.width / 2 + 0.06);
    const ox = h.x + nx * (h.width / 2 + 0.4);
    const oy = h.y + ny * (h.width / 2 + 0.4);
    let node = grid.nearestOpen(ox, oy, 1.2);
    if (node >= 0 && !(grid.walkableAt(ox, oy) && segmentWalkable(grid, ox, oy, grid.xOf(node), grid.yOf(node)))) {
      node = -1; // the door opens onto a wall or a slope: nobody comes out of this one
    }
    doors.push({ dx, dy, ox, oy, node });
    if (doors.length % 3 === 0) {
      yield;
    }
  }

  // A few of the cheapest spots are worked out in full and the best kept: more riders
  // first, then the real walk (hills cost extra) and the room to ride.
  let best: { area: RideArea; beach: TownBeach; walks: Walk[]; score: number } | null = null;
  let workable = 0;
  const search = new WalkSearch(grid);
  const doorNodes = doors.map((d) => d.node);
  for (const cand of candidates.slice(0, CANDIDATE_TRIES)) {
    if (workable >= SPOTS_COMPARED) {
      break;
    }
    const area = areaFor(ctx, cand, owner);
    const group = min(wantedGroup, area.capacity - area.planned, town.houses.length);
    if (group < 1) {
      continue; // that spot is full: try another one
    }
    // The beach node: a step inland from the waterline, on dry walkable sand.
    const beachNode = grid.nearestOpen(cand.sx - cand.nx * 0.12, cand.sy - cand.ny * 0.12, 0.8);
    if (beachNode < 0) {
      continue;
    }
    const beach: TownBeach = { x: grid.xOf(beachNode), y: grid.yOf(beachNode), nx: cand.nx, ny: cand.ny };
    const { cost, prev } = yield* walkCostsJob(grid, beachNode, walkMax * 1.6, doorNodes, search);
    // Riders: houses in seed order whose door reaches the beach, each with a rigging spot of his own.
    const walks: Walk[] = [];
    const spots: number[] = [];
    let walked = 0;
    for (const hIdx of order) {
      if (walks.length >= group) {
        break;
      }
      const door = doors[hIdx];
      if (door.node < 0 || !isFiniteNumber(cost[door.node])) {
        continue;
      }
      const raw: number[] = [door.ox, door.oy];
      for (let k = door.node; k >= 0; k = prev[k]) {
        raw.push(grid.xOf(k), grid.yOf(k));
        if (k === beachNode) {
          break;
        }
      }
      const path = [door.dx, door.dy, ...(yield* smoothPathJob(grid, raw))];
      const spot = rigSpot(grid, beach, walks.length, group, spots);
      if (spot.x !== beach.x || spot.y !== beach.y) {
        path.push(spot.x, spot.y);
      }
      const entry = entryPoint(field, shore, spot.x, spot.y, beach, area);
      yield;
      if (!isFiniteNumber(entry.x)) {
        continue;
      }
      spots.push(spot.x, spot.y);
      walks.push({ house: hIdx, path, entryX: entry.x, entryY: entry.y });
      walked += cost[door.node];
    }
    if (!walks.length) {
      continue;
    }
    workable++;
    const score = cand.rest + (walked / walks.length) * (cand.lagoon ? LAGOON_PREFERENCE : 1) - RIDER_WORTH * walks.length;
    if (!best || score < best.score) {
      best = { area, beach, walks, score };
    }
  }
  if (!best) {
    return null;
  }
  const { area, beach, walks } = best;
  const n = walks.length;
  const kites = n < 2 ? (rand() < kiteShare ? 1 : 0) : max(1, min(n - 1, round(n * kiteShare)));
  const vesselOrder = shuffled(n, rand);
  const riders: RiderPlan[] = walks.map((w, k) => ({
    id: `local:${town.portId}:${k}`,
    vessel: vesselOrder[k] < kites ? 'kite' : 'windsurf',
    house: town.houses[w.house],
    path: Float32Array.from(w.path),
    along: cumulative(w.path),
    entryX: w.entryX,
    entryY: w.entryY,
    seed: (seed + Math.imul(k + 1, 0x9e3779b9)) >>> 0,
  }));
  if (!ctx.areas.includes(area)) {
    ctx.areas.push(area);
  }
  area.planned += n;
  return { townId: town.portId, area, beach, riders };
}

/** One rider's way from his door to the water, while the plan is being worked out. */
interface Walk {
  house: number;
  path: number[];
  entryX: number;
  entryY: number;
}

/**
 * Beaches within walking reach, cheapest first: lagoon shores (with the
 * lagoon's clear water as the area) and the open shore all round the town
 * (with the best disc of clear water just off it).
 */
function* candidatesJob(ctx: PlanContext, town: TownLayout, walkMax: number): Job<Candidate[]> {
  const { field, shore } = ctx;
  const out: Candidate[] = [];
  const rMax = maxAreaRadius(field);
  const good = min(rMax, 3.5);
  const px = town.plazaX;
  const py = town.plazaY;
  const step = min(0.2, field.cell * 0.5);
  // Room to ride, measured once per area centre (shared by the beaches round a lagoon).
  const rooms = new Map<string, number>();
  const roomOf = (cx: number, cy: number, r: number): number => {
    const key = `${cx.toFixed(2)},${cy.toFixed(2)}`;
    let room = rooms.get(key);
    if (room === undefined) {
      room = roomAround(shore, cx, cy, r);
      rooms.set(key, room);
    }
    return room;
  };
  const restOf = (r: number, room: number, lagoon: boolean): number =>
    (lagoon ? 0.5 : 1.5) * (good - min(r, good)) - ROOM_WORTH * min(room, ROOM_CAP) - (lagoon ? LAGOON_BONUS : 0);

  for (const lagoon of ctx.map.lagoons ?? []) {
    if (dist(lagoon.x - px, lagoon.y - py) - lagoon.radius > walkMax) {
      continue;
    }
    const disc = lagoonDisc(shore, lagoon, rMax);
    if (!disc) {
      continue;
    }
    const rest = restOf(disc.r, roomOf(disc.cx, disc.cy, disc.r), true);
    // Shore points round the lagoon: march out from its clear centre to the first land.
    for (let k = 0; k < 24; k++) {
      const a = (k * PI) / 12;
      const dx = cos(a);
      const dy = sin(a);
      for (let d = disc.r; d < lagoon.radius * 2.2; d += step) {
        const x = disc.cx + dx * d;
        const y = disc.cy + dy * d;
        if (sampleHeight(field, x, y) > 0) {
          if (isSandy(field, x, y, dx, dy)) {
            const walk = dist(x - px, y - py);
            if (walk <= walkMax) {
              out.push({ sx: x, sy: y, nx: -dx, ny: -dy, cx: disc.cx, cy: disc.cy, r: disc.r, lagoon: true, rest, cost: rest + walk * LAGOON_PREFERENCE });
            }
          }
          break;
        }
      }
      if (k % 2 === 1) {
        yield;
      }
    }
  }

  // The open shore: from the town centre outward to the first water in every direction.
  for (let k = 0; k < 32; k++) {
    const a = (k * PI) / 16;
    const dx = cos(a);
    const dy = sin(a);
    let lx = px;
    let ly = py;
    for (let d = step; d <= walkMax; d += step) {
      const x = px + dx * d;
      const y = py + dy * d;
      if (!(sampleHeight(field, x, y) > 0)) {
        if (isSandy(field, lx, ly, -dx, -dy)) {
          const c = discOffBeach(field, shore, lx, ly, dx, dy, rMax);
          if (c) {
            const rest = restOf(c.r, roomOf(c.cx, c.cy, c.r), false);
            out.push({ sx: lx, sy: ly, nx: c.nx, ny: c.ny, cx: c.cx, cy: c.cy, r: c.r, lagoon: false, rest, cost: rest + dist(lx - px, ly - py) });
          }
        }
        break;
      }
      lx = x;
      ly = y;
    }
    yield;
  }
  return out.sort((a, b) => a.cost - b.cost);
}

/**
 * Room to ride round an area centre: how far a lane across the wind would
 * run on average (world units, both ways together) over eight wind
 * directions, with clear water for the reach and the gybes.
 */
function roomAround(shore: ShoreDistance, cx: number, cy: number, r: number): number {
  const zone = min(2.4 * r + 3, 3 * r + 6);
  let total = 0;
  for (let k = 0; k < 8; k++) {
    const a = (k * PI) / 8;
    for (let dir = 1; dir >= -1; dir -= 2) {
      const dx = cos(a) * dir;
      const dy = sin(a) * dir;
      // March out in half-unit steps while the water is clear (skipping ahead where it is wide open).
      let s = 0;
      while (s + 0.5 <= zone) {
        const spare = shore.clearance(cx + dx * (s + 0.5), cy + dy * (s + 0.5)) - 1;
        if (spare < 0) {
          break;
        }
        s += 0.5 * max(1, floor(spare / CLEARANCE_SLOPE / 0.5));
      }
      total += min(s, floor(zone / 0.5) * 0.5);
    }
  }
  return total / 8;
}

/**
 * The beach at (x, y) on the waterline is sand: low land here and a little
 * inland (`inX`, `inY` points away from the water), not a cliff.
 */
function isSandy(field: TerrainField, x: number, y: number, inX: number, inY: number): boolean {
  return sampleHeight(field, x, y) <= BEACH_MAX_HEIGHT && sampleHeight(field, x + inX * 0.4, y + inY * 0.4) <= BEACH_MAX_HEIGHT * 1.6;
}

/** The clearest disc of water in a lagoon (its centre tried and nudged round it). */
function lagoonDisc(shore: ShoreDistance, lagoon: Lagoon, rMax: number): { cx: number; cy: number; r: number } | null {
  let best: { cx: number; cy: number; r: number } | null = null;
  const cap = min(rMax, lagoon.radius * 0.9);
  for (const f of [0, 0.25, 0.45]) {
    const n = f === 0 ? 1 : 8;
    for (let k = 0; k < n; k++) {
      const a = (k * PI * 2) / n;
      const x = lagoon.x + cos(a) * lagoon.radius * f;
      const y = lagoon.y + sin(a) * lagoon.radius * f;
      const r = min(cap, shore.clearance(x, y));
      if (!best || r > best.r + 0.05) {
        best = { cx: x, cy: y, r };
      }
    }
  }
  return best && best.r >= MIN_AREA_RADIUS ? best : null;
}

/**
 * Best disc of clear water just off a beach (x, y) facing the water along
 * (dx, dy): biggest, then closest; straight out from the beach or a little
 * to either side. The line from the beach out to the centre must be water.
 */
function discOffBeach(
  field: TerrainField,
  shore: ShoreDistance,
  x: number,
  y: number,
  dx: number,
  dy: number,
  rMax: number,
): { cx: number; cy: number; r: number; nx: number; ny: number } | null {
  // Seaward normal from the slope of the beach (falls back to the march direction).
  const g = 0.3;
  let nx = sampleHeight(field, x - g, y) - sampleHeight(field, x + g, y);
  let ny = sampleHeight(field, x, y - g) - sampleHeight(field, x, y + g);
  const len = dist(nx, ny);
  if (len > 1e-6 && (nx * dx + ny * dy) / len > 0.2) {
    nx /= len;
    ny /= len;
  } else {
    nx = dx;
    ny = dy;
  }
  let best: { cx: number; cy: number; r: number } | null = null;
  let bestScore = -INF;
  for (const turn of DISC_TURNS) {
    const ox = nx * cos(turn) - ny * sin(turn);
    const oy = nx * sin(turn) + ny * cos(turn);
    for (let d = 1; d <= rMax + 2.5; d += 0.4) {
      const cx = x + ox * d;
      const cy = y + oy * d;
      const r = min(rMax, shore.clearance(cx, cy));
      if (r < MIN_AREA_RADIUS) {
        continue;
      }
      // Bigger is better, then nearer the beach and straighter out from it.
      const score = r - 0.35 * max(0, d - r - 0.8) - 0.6 * abs(turn);
      if (score > bestScore && waterOut(field, x, y, ox, oy, d)) {
        bestScore = score;
        best = { cx, cy, r };
      }
    }
  }
  return best ? { ...best, nx, ny } : null;
}

/** From just off the beach (x, y) out along (ox, oy) for `reach`: water all the way, deep enough past the shallows. */
function waterOut(field: TerrainField, x: number, y: number, ox: number, oy: number, reach: number): boolean {
  for (let d = 0.6; d < reach; d += 0.2) {
    const z = sampleHeight(field, x + ox * d, y + oy * d);
    if (z >= 0 || (d > 1.4 && z > SHORE_HEIGHT)) {
      return false;
    }
  }
  return true;
}

/**
 * The area for a candidate: an overlapping area already planned is shared
 * (the one opened first in port order), else a new one (registered once used).
 */
function areaFor(ctx: PlanContext, cand: Candidate, owner: number): RideArea {
  let shared: RideArea | null = null;
  for (const a of ctx.areas) {
    if (dist(a.cx - cand.cx, a.cy - cand.cy) < (a.r + cand.r) * 0.75 && (!shared || a.owner < shared.owner)) {
      shared = a;
    }
  }
  return shared ?? { cx: cand.cx, cy: cand.cy, r: cand.r, lagoon: cand.lagoon, capacity: areaCapacity(cand.r), owner, planned: 0 };
}

/**
 * Rider k's rigging spot (of a group of n): spread along the beach, on
 * walkable sand reached straight from the beach point, and clear of the
 * spots already taken (`taken`: x, y pairs) - the nearest free one along the
 * beach when his own does not do.
 */
function rigSpot(grid: WalkGrid, beach: TownBeach, k: number, n: number, taken: readonly number[]): { x: number; y: number } {
  const tx = -beach.ny;
  const ty = beach.nx;
  const own = (k - (n - 1) / 2) * RIG_SPACING;
  const free = (x: number, y: number): boolean => {
    for (let i = 0; i < taken.length; i += 2) {
      if (dist(taken[i] - x, taken[i + 1] - y) < RIG_SPACING * 0.8) {
        return false;
      }
    }
    return true;
  };
  for (let m = 0; m <= 2 * RIG_SLOTS; m++) {
    // own, own - step, own + step, own - 2 step, ...
    const off = own + (m % 2 === 0 ? 1 : -1) * ceil(m / 2) * RIG_SPACING;
    const x = beach.x + tx * off;
    const y = beach.y + ty * off;
    const z = sampleHeight(grid.field, x, y);
    if (
      free(x, y) &&
      (off === 0 || (z <= BEACH_MAX_HEIGHT * 1.5 && grid.walkableAt(x, y) && segmentWalkable(grid, beach.x, beach.y, x, y)))
    ) {
      return { x, y };
    }
  }
  return { x: beach.x, y: beach.y };
}

/**
 * Where a rider standing at (x, y) wades in: straight out along the beach
 * normal (or toward the area) to water deep and clear enough to ride.
 */
function entryPoint(field: TerrainField, shore: ShoreDistance, x: number, y: number, beach: TownBeach, area: RideArea): { x: number; y: number } {
  const toArea = dist(area.cx - x, area.cy - y) || 1;
  const dirs: [number, number][] = [
    [beach.nx, beach.ny],
    [(area.cx - x) / toArea, (area.cy - y) / toArea],
  ];
  for (const [dx, dy] of dirs) {
    for (let d = 0.1; d <= 3; d += 0.1) {
      const ex = x + dx * d;
      const ey = y + dy * d;
      if (sampleHeight(field, ex, ey) < ENTRY_DEPTH && shore.at(ex, ey) >= ENTRY_CLEARANCE) {
        return { x: ex, y: ey };
      }
    }
  }
  return { x: Number.NaN, y: Number.NaN };
}

/** Distance walked at every point of a polyline (x, y pairs). */
function cumulative(path: readonly number[]): Float32Array {
  const n = path.length / 2;
  const out = new Float32Array(n);
  for (let k = 1; k < n; k++) {
    out[k] = out[k - 1] + dist(path[2 * k] - path[2 * k - 2], path[2 * k + 1] - path[2 * k - 1]);
  }
  return out;
}

/** 0..n-1 in a seeded random order. */
function shuffled(n: number, rand: () => number): number[] {
  const out = Array.from({ length: n }, (_, k) => k);
  for (let k = n - 1; k > 0; k--) {
    const j = floor(rand() * (k + 1));
    const t = out[k];
    out[k] = out[j];
    out[j] = t;
  }
  return out;
}
