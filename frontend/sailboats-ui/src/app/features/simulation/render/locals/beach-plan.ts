// Where the board riders of every town live, walk and ride: the town's riding
// spot (a disc of clear water off a sandy beach, a lagoon when one is near) and
// each rider's walk from their own front door to the beach. Pure and
// deterministic (no three.js, no clock): built from the terrain, the town
// layouts and the port seeds, so every player gets the same plan.

import { Lagoon, WorldMap } from '../../../../store/simulation/simulation.models';
import { TerrainField } from '../terrain-field';
import { TownHouse, TownLayout, mulberry32, seedToUint32 } from '../town-layout';

export type LocalVessel = 'windsurf' | 'kite';

/** A beach is low land at the waterline: this high at most where the rider stands to rig. */
export const BEACH_MAX_HEIGHT = 0.05;
/** Water shallower than this (normalised height) is shore for the riders. */
export const SHORE_HEIGHT = -0.003;
/** Dry ground a rider walks on. */
export const WALK_MIN_HEIGHT = 0.0008;
/** Smallest radius (world units) of clear water worth riding. */
export const MIN_AREA_RADIUS = 1.4;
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
/** Clear water is looked for straight off a beach and this much (rad) to either side. */
const DISC_TURNS: readonly number[] = [0, 0.5, -0.5, 1, -1];

/** A disc of clear water a group rides in (shared by towns that ride at the same lagoon). */
export interface RideArea {
  readonly cx: number;
  readonly cy: number;
  /** No shore within this radius of the centre (world units). */
  readonly r: number;
  readonly lagoon: boolean;
  /** Riders it takes at once. */
  readonly capacity: number;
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

// ---- distance to the shore ---------------------------------------------------------

const shoreCache = new WeakMap<TerrainField, ShoreDistance>();

/**
 * Distance (world units) from every grid node to the nearest shore node (land
 * or water too shallow to ride), chamfer-approximated in two passes over the
 * height grid: cheap clearance checks for the riding areas and the riders.
 */
export class ShoreDistance {
  private readonly d: Float32Array;

  /** The field's distance map (cached per field). */
  static of(field: TerrainField): ShoreDistance {
    let sd = shoreCache.get(field);
    if (!sd) {
      sd = new ShoreDistance(field);
      shoreCache.set(field, sd);
    }
    return sd;
  }

  constructor(private readonly field: TerrainField) {
    const { cols, rows, cell, heights } = field;
    const far = 1e6;
    const d = new Float32Array(cols * rows);
    for (let k = 0; k < d.length; k++) {
      d[k] = heights[k] > SHORE_HEIGHT ? 0 : far;
    }
    const a = cell;
    const b = cell * Math.SQRT2;
    for (let j = 0; j < rows; j++) {
      for (let i = 0; i < cols; i++) {
        const k = j * cols + i;
        let v = d[k];
        if (v === 0) {
          continue;
        }
        if (i > 0) v = Math.min(v, d[k - 1] + a);
        if (j > 0) {
          v = Math.min(v, d[k - cols] + a);
          if (i > 0) v = Math.min(v, d[k - cols - 1] + b);
          if (i < cols - 1) v = Math.min(v, d[k - cols + 1] + b);
        }
        d[k] = v;
      }
    }
    for (let j = rows - 1; j >= 0; j--) {
      for (let i = cols - 1; i >= 0; i--) {
        const k = j * cols + i;
        let v = d[k];
        if (v === 0) {
          continue;
        }
        if (i < cols - 1) v = Math.min(v, d[k + 1] + a);
        if (j < rows - 1) {
          v = Math.min(v, d[k + cols] + a);
          if (i < cols - 1) v = Math.min(v, d[k + cols + 1] + b);
          if (i > 0) v = Math.min(v, d[k + cols - 1] + b);
        }
        d[k] = v;
      }
    }
    this.d = d;
  }

  /** Distance to the nearest shore node at world (x, y) (bilinear; 0 on land and outside the grid). */
  at(x: number, y: number): number {
    const f = this.field;
    const fx = x / f.cell;
    const fy = y / f.cell;
    if (!(fx >= 0 && fy >= 0 && fx <= f.cols - 1 && fy <= f.rows - 1)) {
      return 0;
    }
    const i = Math.min(fx | 0, f.cols - 2);
    const j = Math.min(fy | 0, f.rows - 2);
    const tx = fx - i;
    const ty = fy - j;
    const d = this.d;
    const k = j * f.cols + i;
    const top = d[k] + (d[k + 1] - d[k]) * tx;
    const bottom = d[k + f.cols] + (d[k + f.cols + 1] - d[k + f.cols]) * tx;
    return top + (bottom - top) * ty;
  }

  /**
   * Conservative radius of clear water around (x, y): no shore and no lake
   * edge within it (the chamfer error and the grid cell taken off).
   */
  clearance(x: number, y: number): number {
    const f = this.field;
    const edge = Math.min(x, y, f.width - x, f.height - y) - LAKE_EDGE_MARGIN;
    return Math.min(edge, this.at(x, y) * 0.92 - f.cell);
  }
}

// ---- ways through the water -------------------------------------------------------------

/**
 * The way through the water to an area's centre (or to its beach) from
 * anywhere near it: a flow field, the sailing distance over a grid of water
 * from the targets outward, so a rider pushed round a headland finds his way
 * back instead of sailing straight into the land between.
 */
export class WaterRoute {
  private readonly x0: number;
  private readonly y0: number;
  private readonly cw: number;
  private readonly w: number;
  private readonly h: number;
  private readonly dist: Float32Array;

  /** `targets`: x, y pairs the routes lead to; the field covers `reach` round (cx, cy). */
  constructor(field: TerrainField, shore: ShoreDistance, cx: number, cy: number, reach: number, targets: readonly number[]) {
    const cw = Math.max(ROUTE_CELL, field.cell);
    this.cw = cw;
    this.x0 = Math.max(0, cx - reach);
    this.y0 = Math.max(0, cy - reach);
    this.w = Math.max(2, Math.floor((Math.min(field.width, cx + reach) - this.x0) / cw) + 1);
    this.h = Math.max(2, Math.floor((Math.min(field.height, cy + reach) - this.y0) / cw) + 1);
    const n = this.w * this.h;
    const open = new Uint8Array(n);
    for (let j = 0; j < this.h; j++) {
      for (let i = 0; i < this.w; i++) {
        const x = this.x0 + i * cw;
        const y = this.y0 + j * cw;
        open[j * this.w + i] = shore.at(x, y) >= ROUTE_CLEARANCE && field.heightAt(x, y) < SHORE_HEIGHT ? 1 : 0;
      }
    }
    this.dist = new Float32Array(n).fill(Infinity);
    const heap = new NodeHeap();
    for (let t = 0; t < targets.length; t += 2) {
      const ti = Math.round((targets[t] - this.x0) / cw);
      const tj = Math.round((targets[t + 1] - this.y0) / cw);
      if (ti >= 0 && tj >= 0 && ti < this.w && tj < this.h) {
        const start = tj * this.w + ti;
        open[start] = 1;
        this.dist[start] = 0;
        heap.push(start, 0);
      }
    }
    const done = new Uint8Array(n);
    while (heap.size > 0) {
      const k = heap.pop();
      if (done[k]) {
        continue;
      }
      done[k] = 1;
      const i = k % this.w;
      const j = (k - i) / this.w;
      for (const [di, dj] of NEIGHBOURS) {
        const ii = i + di;
        const jj = j + dj;
        if (ii < 0 || jj < 0 || ii >= this.w || jj >= this.h) {
          continue;
        }
        const m = jj * this.w + ii;
        if (!open[m] || done[m]) {
          continue;
        }
        const c = this.dist[k] + (di !== 0 && dj !== 0 ? cw * Math.SQRT2 : cw);
        if (c < this.dist[m]) {
          this.dist[m] = c;
          heap.push(m, c);
        }
      }
    }
  }

  /**
   * Writes into `out` the unit direction from (x, y) along the water toward
   * the centre (aiming a few cells down the field, so the course is smooth).
   * False when (x, y) is not on the field (then nothing is written).
   */
  toward(x: number, y: number, out: { x: number; y: number }): boolean {
    let k = -1;
    let best = Infinity;
    // The nearest node with a way to the centre (the rider may sit just off the clear water).
    const ci = Math.round((x - this.x0) / this.cw);
    const cj = Math.round((y - this.y0) / this.cw);
    for (let dj = -2; dj <= 2; dj++) {
      for (let di = -2; di <= 2; di++) {
        const i = ci + di;
        const j = cj + dj;
        if (i < 0 || j < 0 || i >= this.w || j >= this.h) {
          continue;
        }
        const m = j * this.w + i;
        const d = this.dist[m] + Math.hypot(di, dj) * this.cw;
        if (d < best) {
          best = d;
          k = m;
        }
      }
    }
    if (k < 0 || !Number.isFinite(best)) {
      return false;
    }
    // Follow the steepest way down for a few cells and aim there.
    for (let step = 0; step < ROUTE_LOOKAHEAD; step++) {
      const i = k % this.w;
      const j = (k - i) / this.w;
      let next = k;
      for (const [di, dj] of NEIGHBOURS) {
        const ii = i + di;
        const jj = j + dj;
        if (ii >= 0 && jj >= 0 && ii < this.w && jj < this.h && this.dist[jj * this.w + ii] < this.dist[next]) {
          next = jj * this.w + ii;
        }
      }
      if (next === k) {
        break;
      }
      k = next;
    }
    const tx = this.x0 + (k % this.w) * this.cw - x;
    const ty = this.y0 + Math.floor(k / this.w) * this.cw - y;
    const len = Math.hypot(tx, ty);
    if (len < 1e-6) {
      return false;
    }
    out.x = tx / len;
    out.y = ty / len;
    return true;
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

  constructor(
    readonly field: TerrainField,
    cx: number,
    cy: number,
    half: number,
    houses: readonly TownHouse[],
  ) {
    const cw = Math.min(WALK_CELL_MAX, Math.max(WALK_CELL_MIN, field.cell));
    this.cw = cw;
    this.x0 = Math.max(0, cx - half);
    this.y0 = Math.max(0, cy - half);
    const x1 = Math.min(field.width, cx + half);
    const y1 = Math.min(field.height, cy + half);
    this.w = Math.max(2, Math.floor((x1 - this.x0) / cw) + 1);
    this.h = Math.max(2, Math.floor((y1 - this.y0) / cw) + 1);
    const n = this.w * this.h;
    this.height = new Float32Array(n);
    this.open = new Uint8Array(n);
    this.nearHouse = new Uint8Array(n);
    for (let j = 0; j < this.h; j++) {
      for (let i = 0; i < this.w; i++) {
        const k = j * this.w + i;
        const z = field.heightAt(this.x0 + i * cw, this.y0 + j * cw);
        this.height[k] = z;
        this.open[k] = z > WALK_MIN_HEIGHT ? 1 : 0;
      }
    }
    for (const house of houses) {
      if (house.x > this.x0 - 2 && house.y > this.y0 - 2 && house.x < x1 + 2 && house.y < y1 + 2) {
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
      const ux = Math.cos(hs.angle);
      const uy = Math.sin(hs.angle);
      if (Math.abs(dx * ux + dy * uy) <= hs.length / 2 + HOUSE_EXACT && Math.abs(-dx * uy + dy * ux) <= hs.width / 2 + HOUSE_EXACT) {
        return true;
      }
    }
    return false;
  }

  xOf(k: number): number {
    return this.x0 + (k % this.w) * this.cw;
  }

  yOf(k: number): number {
    return this.y0 + Math.floor(k / this.w) * this.cw;
  }

  /** Nearest node to a world point, or -1 outside the grid. */
  nodeAt(x: number, y: number): number {
    const i = Math.round((x - this.x0) / this.cw);
    const j = Math.round((y - this.y0) / this.cw);
    if (i < 0 || j < 0 || i >= this.w || j >= this.h) {
      return -1;
    }
    return j * this.w + i;
  }

  /** Dry ground clear of the houses at a world point. */
  walkableAt(x: number, y: number): boolean {
    const k = this.nodeAt(x, y);
    return k >= 0 && this.open[k] === 1 && this.field.heightAt(x, y) > WALK_MIN_HEIGHT && !this.inHouse(x, y);
  }

  /** The walkable node nearest to (x, y) within `reach` (world units), or -1. */
  nearestOpen(x: number, y: number, reach: number): number {
    const ci = Math.round((x - this.x0) / this.cw);
    const cj = Math.round((y - this.y0) / this.cw);
    const steps = Math.ceil(reach / this.cw);
    let best = -1;
    let bestD = Infinity;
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
        const d = Math.hypot(this.x0 + i * this.cw - x, this.y0 + j * this.cw - y);
        if (d <= reach && d < bestD) {
          bestD = d;
          best = k;
        }
      }
    }
    return best;
  }

  private blockHouse(hs: TownHouse): void {
    const ux = Math.cos(hs.angle);
    const uy = Math.sin(hs.angle);
    const hl = hs.length / 2 + HOUSE_MARGIN;
    const hw = hs.width / 2 + HOUSE_MARGIN;
    // Nodes this close may take a step (up to a cell diagonal) that clips the walls.
    const reach = Math.hypot(hl, hw) + this.cw * 1.5;
    const i0 = Math.max(0, Math.floor((hs.x - reach - this.x0) / this.cw));
    const i1 = Math.min(this.w - 1, Math.ceil((hs.x + reach - this.x0) / this.cw));
    const j0 = Math.max(0, Math.floor((hs.y - reach - this.y0) / this.cw));
    const j1 = Math.min(this.h - 1, Math.ceil((hs.y + reach - this.y0) / this.cw));
    for (let j = j0; j <= j1; j++) {
      for (let i = i0; i <= i1; i++) {
        const k = j * this.w + i;
        const dx = this.x0 + i * this.cw - hs.x;
        const dy = this.y0 + j * this.cw - hs.y;
        this.nearHouse[k] = 1;
        if (Math.abs(dx * ux + dy * uy) <= hl && Math.abs(-dx * uy + dy * ux) <= hw) {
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

const NEIGHBOURS: readonly (readonly [number, number])[] = [
  [1, 0], [-1, 0], [0, 1], [0, -1], [1, 1], [1, -1], [-1, 1], [-1, -1],
];

/**
 * Walking cost from `source` to every node it reaches (Dijkstra): distance on
 * the flat plus a toll for every unit climbed or descended, nothing steeper
 * than MAX_GRADE, never into the water or through a house. Stops once every
 * target is settled or past `maxCost`.
 */
export function walkCosts(grid: WalkGrid, source: number, maxCost: number, targets: readonly number[]): { cost: Float32Array; prev: Int32Array } {
  const n = grid.w * grid.h;
  const cost = new Float32Array(n).fill(Infinity);
  const prev = new Int32Array(n).fill(-1);
  const done = new Uint8Array(n);
  const wanted = new Uint8Array(n);
  let remaining = 0;
  for (const t of targets) {
    if (t >= 0 && !wanted[t]) {
      wanted[t] = 1;
      remaining++;
    }
  }
  const heap = new NodeHeap();
  cost[source] = 0;
  heap.push(source, 0);
  const { w, h, cw, open, height } = grid;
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
    for (const [di, dj] of NEIGHBOURS) {
      const ii = i + di;
      const jj = j + dj;
      if (ii < 0 || jj < 0 || ii >= w || jj >= h) {
        continue;
      }
      const m = jj * w + ii;
      if (!open[m] || done[m]) {
        continue;
      }
      const diagonal = di !== 0 && dj !== 0;
      if (diagonal && (!open[j * w + ii] || !open[jj * w + i])) {
        continue; // never cut the corner of a house or the waterline
      }
      const len = diagonal ? cw * Math.SQRT2 : cw;
      const rise = Math.abs(height[m] - height[k]) * RELIEF;
      if (rise > MAX_GRADE * len) {
        continue;
      }
      if (Math.min(height[m], height[k]) < 0.02) {
        // Near the waterline: the ground between two dry nodes may still dip under water.
        const mx = grid.x0 + (i + di / 2) * cw;
        const my = grid.y0 + (j + dj / 2) * cw;
        if (!(grid.field.heightAt(mx, my) > WALK_MIN_HEIGHT)) {
          continue;
        }
      }
      if ((grid.nearHouse[k] || grid.nearHouse[m]) && stepClipsHouse(grid, i, j, di, dj)) {
        continue; // the step would cut the corner of a house
      }
      const c = ck + len + CLIMB_COST * rise;
      if (c < cost[m]) {
        cost[m] = c;
        prev[m] = k;
        heap.push(m, c);
      }
    }
  }
  return { cost, prev };
}

/** A step from node (i, j) to its neighbour (i + di, j + dj) passes through a house (checked at its quarters). */
function stepClipsHouse(grid: WalkGrid, i: number, j: number, di: number, dj: number): boolean {
  for (const f of [0.25, 0.5, 0.75]) {
    if (grid.inHouse(grid.x0 + (i + di * f) * grid.cw, grid.y0 + (j + dj * f) * grid.cw)) {
      return true;
    }
  }
  return false;
}

/** A straight walk from a to b stays on dry ground, clear of houses, without climbing over a rise. */
export function segmentWalkable(grid: WalkGrid, ax: number, ay: number, bx: number, by: number): boolean {
  const field = grid.field;
  const top = Math.max(field.heightAt(ax, ay), field.heightAt(bx, by)) + HILL_TOLERANCE;
  const len = Math.hypot(bx - ax, by - ay);
  const step = Math.min(grid.cw, field.cell) * 0.5;
  const steps = Math.ceil(len / step);
  for (let s = 1; s < steps; s++) {
    const t = s / steps;
    const x = ax + (bx - ax) * t;
    const y = ay + (by - ay) * t;
    if (!grid.walkableAt(x, y) || field.heightAt(x, y) > top) {
      return false;
    }
  }
  return true;
}

/** Shortcuts a grid path (x, y pairs) wherever a straight walk is clear. */
export function smoothPath(grid: WalkGrid, pts: readonly number[]): number[] {
  const m = pts.length / 2;
  if (m <= 2) {
    return pts.slice();
  }
  const out = [pts[0], pts[1]];
  let i = 0;
  while (i < m - 1) {
    let j = Math.min(m - 1, i + MAX_SKIP);
    for (; j > i + 1; j--) {
      if (segmentWalkable(grid, pts[2 * i], pts[2 * i + 1], pts[2 * j], pts[2 * j + 1])) {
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
  /** Areas planned so far (towns sharing a lagoon share its area). */
  readonly areas: RideArea[];
}

export function createPlanContext(map: WorldMap, field: TerrainField, towns: readonly TownLayout[]): PlanContext {
  return { map, field, shore: ShoreDistance.of(field), towns, areas: [] };
}

/** Lake size relative to the small lake (28 units across). */
export function lakeScale(field: TerrainField): number {
  return Math.max(1, field.width / 28);
}

/** How far riders walk from their house to the beach at most (world units). */
export function maxWalk(field: TerrainField): number {
  return 9 + 5 * Math.sqrt(lakeScale(field));
}

/** Largest riding area (world units): a few hundred metres across on a big lake. */
export function maxAreaRadius(field: TerrainField): number {
  return 2.5 + 2.2 * Math.sqrt(lakeScale(field));
}

/** Riders an area of radius r takes at once. */
export function areaCapacity(r: number): number {
  return Math.max(3, Math.min(10, Math.round(0.6 * r * r)));
}

/** Folds the lake and port seeds into one 32-bit seed. */
export function townSeed(mapSeed: number, portSeed: number): number {
  return (seedToUint32(portSeed) ^ Math.imul(seedToUint32(mapSeed) | 0, 0x85ebca6b) ^ 0xb0a4d) >>> 0;
}

/**
 * Plans one town: the best reachable riding spot (a lagoon counts its walk
 * at LAGOON_PREFERENCE) and, for a group sized by the town, each rider's own
 * house, walk to the beach and way into the water. Null when the town has no
 * house or no beach within walking reach.
 */
export function planTown(ctx: PlanContext, town: TownLayout, seed: number): TownPlan | null {
  if (!town.houses.length) {
    return null;
  }
  const { field, shore } = ctx;
  const rand = mulberry32(seed);
  const walkMax = maxWalk(field);
  const candidates = findCandidates(ctx, town, walkMax);
  if (!candidates.length) {
    return null;
  }
  const grid = new WalkGrid(field, town.plazaX, town.plazaY, walkMax + 2, allHouses(ctx.towns));
  const [lo, hi] = GROUP_BY_SIZE[town.size] ?? GROUP_BY_SIZE[2];
  const wantedGroup = lo + Math.floor(rand() * (hi - lo + 1));
  const kiteShare = 0.35 + 0.3 * rand();
  const order = shuffled(town.houses.length, rand);

  // Doors: the walk starts at the front door (on the +normal wall) and steps out.
  const doors = town.houses.map((h) => {
    const nx = -Math.sin(h.angle);
    const ny = Math.cos(h.angle);
    const dx = h.x + nx * (h.width / 2 + 0.06);
    const dy = h.y + ny * (h.width / 2 + 0.06);
    const ox = h.x + nx * (h.width / 2 + 0.4);
    const oy = h.y + ny * (h.width / 2 + 0.4);
    let node = grid.nearestOpen(ox, oy, 1.2);
    if (node >= 0 && !(grid.walkableAt(ox, oy) && segmentWalkable(grid, ox, oy, grid.xOf(node), grid.yOf(node)))) {
      node = -1; // the door opens onto a wall or a slope: nobody comes out of this one
    }
    return { dx, dy, ox, oy, node };
  });

  // A few of the cheapest spots are worked out in full and the best kept: more riders
  // first, then the real walk (hills cost extra) and the room to ride.
  let best: { area: RideArea; beach: TownBeach; walks: Walk[]; score: number } | null = null;
  let workable = 0;
  for (const cand of candidates.slice(0, CANDIDATE_TRIES)) {
    if (workable >= SPOTS_COMPARED) {
      break;
    }
    const area = areaFor(ctx, cand);
    const group = Math.min(wantedGroup, area.capacity - area.planned, town.houses.length);
    if (group < 1) {
      continue; // that spot is full: try another one
    }
    // The beach node: a step inland from the waterline, on dry walkable sand.
    const beachNode = grid.nearestOpen(cand.sx - cand.nx * 0.12, cand.sy - cand.ny * 0.12, 0.8);
    if (beachNode < 0) {
      continue;
    }
    const beach: TownBeach = { x: grid.xOf(beachNode), y: grid.yOf(beachNode), nx: cand.nx, ny: cand.ny };
    const { cost, prev } = walkCosts(grid, beachNode, walkMax * 1.6, doors.map((d) => d.node));
    // Riders: houses in seed order whose door reaches the beach, each with a rigging spot of his own.
    const walks: Walk[] = [];
    const spots: number[] = [];
    let walked = 0;
    for (const hIdx of order) {
      if (walks.length >= group) {
        break;
      }
      const door = doors[hIdx];
      if (door.node < 0 || !Number.isFinite(cost[door.node])) {
        continue;
      }
      const raw: number[] = [door.ox, door.oy];
      for (let k = door.node; k >= 0; k = prev[k]) {
        raw.push(grid.xOf(k), grid.yOf(k));
        if (k === beachNode) {
          break;
        }
      }
      const path = [door.dx, door.dy, ...smoothPath(grid, raw)];
      const spot = rigSpot(grid, beach, walks.length, group, spots);
      if (spot.x !== beach.x || spot.y !== beach.y) {
        path.push(spot.x, spot.y);
      }
      const entry = entryPoint(field, shore, spot.x, spot.y, beach, area);
      if (!Number.isFinite(entry.x)) {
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
  const kites = n < 2 ? (rand() < kiteShare ? 1 : 0) : Math.max(1, Math.min(n - 1, Math.round(n * kiteShare)));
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

/** Every house of the map (they all block the walking grid). */
function allHouses(towns: readonly TownLayout[]): TownHouse[] {
  const out: TownHouse[] = [];
  for (const t of towns) {
    out.push(...t.houses);
  }
  return out;
}

/**
 * Beaches within walking reach, cheapest first: lagoon shores (with the
 * lagoon's clear water as the area) and the open shore all round the town
 * (with the best disc of clear water just off it).
 */
function findCandidates(ctx: PlanContext, town: TownLayout, walkMax: number): Candidate[] {
  const { field, shore } = ctx;
  const out: Candidate[] = [];
  const rMax = maxAreaRadius(field);
  const good = Math.min(rMax, 3.5);
  const px = town.plazaX;
  const py = town.plazaY;
  const step = Math.min(0.2, field.cell * 0.5);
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
    (lagoon ? 0.5 : 1.5) * (good - Math.min(r, good)) - ROOM_WORTH * Math.min(room, ROOM_CAP) - (lagoon ? LAGOON_BONUS : 0);

  for (const lagoon of ctx.map.lagoons ?? []) {
    if (Math.hypot(lagoon.x - px, lagoon.y - py) - lagoon.radius > walkMax) {
      continue;
    }
    const disc = lagoonDisc(shore, lagoon, rMax);
    if (!disc) {
      continue;
    }
    const rest = restOf(disc.r, roomOf(disc.cx, disc.cy, disc.r), true);
    // Shore points round the lagoon: march out from its clear centre to the first land.
    for (let k = 0; k < 24; k++) {
      const a = (k * Math.PI) / 12;
      const dx = Math.cos(a);
      const dy = Math.sin(a);
      for (let d = disc.r; d < lagoon.radius * 2.2; d += step) {
        const x = disc.cx + dx * d;
        const y = disc.cy + dy * d;
        if (field.heightAt(x, y) > 0) {
          if (isSandy(field, x, y, dx, dy)) {
            const walk = Math.hypot(x - px, y - py);
            if (walk <= walkMax) {
              out.push({ sx: x, sy: y, nx: -dx, ny: -dy, cx: disc.cx, cy: disc.cy, r: disc.r, lagoon: true, rest, cost: rest + walk * LAGOON_PREFERENCE });
            }
          }
          break;
        }
      }
    }
  }

  // The open shore: from the town centre outward to the first water in every direction.
  for (let k = 0; k < 32; k++) {
    const a = (k * Math.PI) / 16;
    const dx = Math.cos(a);
    const dy = Math.sin(a);
    let lx = px;
    let ly = py;
    for (let d = step; d <= walkMax; d += step) {
      const x = px + dx * d;
      const y = py + dy * d;
      if (!(field.heightAt(x, y) > 0)) {
        if (isSandy(field, lx, ly, -dx, -dy)) {
          const c = discOffBeach(field, shore, lx, ly, dx, dy, rMax);
          if (c) {
            const rest = restOf(c.r, roomOf(c.cx, c.cy, c.r), false);
            out.push({ sx: lx, sy: ly, nx: c.nx, ny: c.ny, cx: c.cx, cy: c.cy, r: c.r, lagoon: false, rest, cost: rest + Math.hypot(lx - px, ly - py) });
          }
        }
        break;
      }
      lx = x;
      ly = y;
    }
  }
  return out.sort((a, b) => a.cost - b.cost);
}

/**
 * Room to ride round an area centre: how far a lane across the wind would
 * run on average (world units, both ways together) over eight wind
 * directions, with clear water for the reach and the gybes.
 */
function roomAround(shore: ShoreDistance, cx: number, cy: number, r: number): number {
  const zone = Math.min(2.4 * r + 3, 3 * r + 6);
  let total = 0;
  for (let k = 0; k < 8; k++) {
    const a = (k * Math.PI) / 8;
    for (const dir of [1, -1]) {
      const dx = Math.cos(a) * dir;
      const dy = Math.sin(a) * dir;
      let s = 0;
      while (s + 0.5 <= zone && shore.clearance(cx + dx * (s + 0.5), cy + dy * (s + 0.5)) >= 1) {
        s += 0.5;
      }
      total += s;
    }
  }
  return total / 8;
}

/**
 * The beach at (x, y) on the waterline is sand: low land here and a little
 * inland (`inX`, `inY` points away from the water), not a cliff.
 */
function isSandy(field: TerrainField, x: number, y: number, inX: number, inY: number): boolean {
  return field.heightAt(x, y) <= BEACH_MAX_HEIGHT && field.heightAt(x + inX * 0.4, y + inY * 0.4) <= BEACH_MAX_HEIGHT * 1.6;
}

/** The clearest disc of water in a lagoon (its centre tried and nudged round it). */
function lagoonDisc(shore: ShoreDistance, lagoon: Lagoon, rMax: number): { cx: number; cy: number; r: number } | null {
  let best: { cx: number; cy: number; r: number } | null = null;
  const cap = Math.min(rMax, lagoon.radius * 0.9);
  for (const f of [0, 0.25, 0.45]) {
    const n = f === 0 ? 1 : 8;
    for (let k = 0; k < n; k++) {
      const a = (k * Math.PI * 2) / n;
      const x = lagoon.x + Math.cos(a) * lagoon.radius * f;
      const y = lagoon.y + Math.sin(a) * lagoon.radius * f;
      const r = Math.min(cap, shore.clearance(x, y));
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
  let nx = field.heightAt(x - g, y) - field.heightAt(x + g, y);
  let ny = field.heightAt(x, y - g) - field.heightAt(x, y + g);
  const len = Math.hypot(nx, ny);
  if (len > 1e-6 && (nx * dx + ny * dy) / len > 0.2) {
    nx /= len;
    ny /= len;
  } else {
    nx = dx;
    ny = dy;
  }
  let best: { cx: number; cy: number; r: number } | null = null;
  let bestScore = -Infinity;
  for (const turn of DISC_TURNS) {
    const ox = nx * Math.cos(turn) - ny * Math.sin(turn);
    const oy = nx * Math.sin(turn) + ny * Math.cos(turn);
    for (let d = 1; d <= rMax + 2.5; d += 0.4) {
      const cx = x + ox * d;
      const cy = y + oy * d;
      const r = Math.min(rMax, shore.clearance(cx, cy));
      if (r < MIN_AREA_RADIUS) {
        continue;
      }
      // Bigger is better, then nearer the beach and straighter out from it.
      const score = r - 0.35 * Math.max(0, d - r - 0.8) - 0.6 * Math.abs(turn);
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
    const z = field.heightAt(x + ox * d, y + oy * d);
    if (z >= 0 || (d > 1.4 && z > SHORE_HEIGHT)) {
      return false;
    }
  }
  return true;
}

/** The area for a candidate: an overlapping area already planned is shared, else a new one (registered once used). */
function areaFor(ctx: PlanContext, cand: Candidate): RideArea {
  for (const a of ctx.areas) {
    if (Math.hypot(a.cx - cand.cx, a.cy - cand.cy) < (a.r + cand.r) * 0.75) {
      return a;
    }
  }
  return { cx: cand.cx, cy: cand.cy, r: cand.r, lagoon: cand.lagoon, capacity: areaCapacity(cand.r), planned: 0 };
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
      if (Math.hypot(taken[i] - x, taken[i + 1] - y) < RIG_SPACING * 0.8) {
        return false;
      }
    }
    return true;
  };
  for (let m = 0; m <= 2 * RIG_SLOTS; m++) {
    // own, own - step, own + step, own - 2 step, ...
    const off = own + (m % 2 === 0 ? 1 : -1) * Math.ceil(m / 2) * RIG_SPACING;
    const x = beach.x + tx * off;
    const y = beach.y + ty * off;
    const z = grid.field.heightAt(x, y);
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
  const toArea = Math.hypot(area.cx - x, area.cy - y) || 1;
  const dirs: [number, number][] = [
    [beach.nx, beach.ny],
    [(area.cx - x) / toArea, (area.cy - y) / toArea],
  ];
  for (const [dx, dy] of dirs) {
    for (let d = 0.1; d <= 3; d += 0.1) {
      const ex = x + dx * d;
      const ey = y + dy * d;
      if (field.heightAt(ex, ey) < ENTRY_DEPTH && shore.at(ex, ey) >= ENTRY_CLEARANCE) {
        return { x: ex, y: ey };
      }
    }
  }
  return { x: NaN, y: NaN };
}

/** Distance walked at every point of a polyline (x, y pairs). */
function cumulative(path: readonly number[]): Float32Array {
  const n = path.length / 2;
  const out = new Float32Array(n);
  for (let k = 1; k < n; k++) {
    out[k] = out[k - 1] + Math.hypot(path[2 * k] - path[2 * k - 2], path[2 * k + 1] - path[2 * k - 1]);
  }
  return out;
}

/** 0..n-1 in a seeded random order. */
function shuffled(n: number, rand: () => number): number[] {
  const out = Array.from({ length: n }, (_, k) => k);
  for (let k = n - 1; k > 0; k--) {
    const j = Math.floor(rand() * (k + 1));
    const t = out[k];
    out[k] = out[j];
    out[j] = t;
  }
  return out;
}
