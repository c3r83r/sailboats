// Deterministic layout of a port town (houses, plaza, street, pier) generated
// on the client from `Port.seed` and the terrain. Every player decodes the same
// bytes and runs the same arithmetic, so everyone sees the same town. No
// three.js: used by the 2D canvas and the 3D scene.
//
// Scale: one world unit is about five metres (a board rider stands ~0.4 units
// tall, a yacht is ~1.3 long). A cottage is 6-8 m long, 4-5 m wide, with
// ~3 m walls and its ridge about a unit up; some town houses have two floors.
// Both views draw the houses at exactly these sizes.

import { Port, WorldMap } from '../../../store/simulation/simulation.models';
import { deg2rad } from '../shared/sim-math';
import { TerrainField } from './terrain-field';

export interface TownHouse {
  x: number;
  y: number;
  /** Ridge (long axis) direction, radians in the simulation convention (0 = +x, PI/2 = +y). */
  angle: number;
  /** Footprint along the ridge / across it (world units). */
  length: number;
  width: number;
  wallHeight: number;
  roofHeight: number;
  /** Floors under the roof (1 = cottage, 2 = town house). */
  storeys: 1 | 2;
  roofColor: string;
  wallColor: string;
}

export interface TownPier {
  /** Root on land … end at the quay (world units). */
  x0: number;
  y0: number;
  x1: number;
  y1: number;
  width: number;
  /** Length of the T-head across the end of the pier. */
  headLength: number;
}

export interface TownLayout {
  portId: string;
  name: string;
  kind: Port['kind'];
  size: Port['size'];
  plazaX: number;
  plazaY: number;
  plazaRadius: number;
  /** Rough extent of the town around the plaza (for culling / labels). */
  radius: number;
  /** Direction from the town toward the water (radians, simulation convention). */
  facing: number;
  houses: TownHouse[];
  pier: TownPier | null;
}

/** How many houses a port of each size tries to place (fewer where the island has no room). */
export const HOUSES_BY_SIZE: Readonly<Record<Port['size'], number>> = { 1: 4, 2: 7, 3: 11 };
const TOWN_RADIUS: Readonly<Record<Port['size'], number>> = { 1: 2.8, 2: 4.0, 3: 5.4 };
const PLAZA_RADIUS: Readonly<Record<Port['size'], number>> = { 1: 0.5, 2: 0.7, 3: 0.9 };
/** The plaza shrinks to fit the land around the town centre, down to this radius. */
const PLAZA_MIN_RADIUS = 0.3;
/** Share of two-floor town houses by port size. */
const TALL_SHARE: Readonly<Record<Port['size'], number>> = { 1: 0, 2: 0.2, 3: 0.35 };
/** Extra wall height of the second floor (world units, ~2.5 m). */
export const STOREY_HEIGHT = 0.5;
/**
 * House sizes tried in turn: full size first; on an island too small for
 * that, smaller cottages and finally fishing huts, so a harbour is never
 * left without a roof.
 */
const HOUSE_SCALES = [1, 0.82, 0.66] as const;
/** With at least this many houses placed the town keeps that house size. */
const MIN_FULL_SIZE_HOUSES = 3;

/** Houses stand above the beach line … */
export const HOUSE_MIN_HEIGHT = 0.012;
/** … and below the steep, rocky heights. */
export const HOUSE_MAX_HEIGHT = 0.82;
/** Eaves reach this far past the walls (both views draw the roof this much bigger than the footprint). */
export const ROOF_OVERHANG = 0.07;
/**
 * Windows sit at these shares of the house length from its middle, a row per
 * floor on both long walls; the front door (on the +normal wall) takes the
 * middle of the ground floor. The 3D windows and the 2D night lights use them.
 */
export const WINDOW_SPOTS = [-0.3, 0, 0.3] as const;
const SHORE_CLEARANCE = 0.2;
/** Ground checked around the walls: wider than the eaves, so no roof hangs over the beach or the water. */
const FOOTPRINT_MARGIN = 0.08;
const HOUSE_GAP = 0.16;
const STREET_HALF_WIDTH = 0.26;
const PIER_WIDTH = 0.34;
const PIER_HEAD = 0.95;
const PIER_LAND_OVERLAP = 0.25;
const SHORE_SEARCH_STEP = 0.04;
const ATTEMPTS_PER_HOUSE = 40;

const ROOF_COLORS = ['#b5523b', '#9c3f2f', '#c46a3c', '#5b6470', '#4f6a80', '#7a4b3a', '#c08a3e', '#6b7d5a'];
const WALL_COLORS = ['#f3ede1', '#ece3cf', '#f6f1e8', '#e5dccb', '#efe6d6', '#dfe3e6'];

/** Folds a (up to 53-bit) server seed into a 32-bit PRNG seed. */
export function seedToUint32(seed: number): number {
  const s = Math.floor(Math.abs(Number.isFinite(seed) ? seed : 0));
  const lo = s % 4294967296;
  const hi = Math.floor(s / 4294967296);
  return (lo ^ Math.imul(hi | 0, 0x9e3779b1)) >>> 0;
}

/** mulberry32: small, fast, deterministic PRNG returning [0, 1). */
export function mulberry32(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a |= 0;
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const layoutCache = new WeakMap<WorldMap, TownLayout[]>();

/** Layouts of every port of the map (cached per map object). */
export function buildTownLayouts(map: WorldMap, field: TerrainField): TownLayout[] {
  const cached = layoutCache.get(map);
  if (cached) {
    return cached;
  }
  const layouts = (map.ports ?? []).map((port) => buildTownLayout(port, field));
  layoutCache.set(map, layouts);
  return layouts;
}

/** The map's layouts if {@link buildTownLayouts} has built them already, else undefined. Never builds. */
export function builtTownLayouts(map: WorldMap): TownLayout[] | undefined {
  return layoutCache.get(map);
}

/**
 * Lays out one town: a plaza at (landX, landY), a street running from it toward
 * the water (along `facing`) lined with houses, a ring of houses around the
 * plaza, then houses scattered within the town radius — all only where the
 * ground is land, not too steep and clear of the shore — plus a pier from the
 * shore out to the quay (x, y).
 */
export function buildTownLayout(port: Port, field: TerrainField): TownLayout {
  const size: Port['size'] = port.size === 1 || port.size === 3 ? port.size : 2;
  const plazaX = port.landX;
  const plazaY = port.landY;
  // The plaza never spills onto the beach or over the water.
  const plazaR = Math.max(
    PLAZA_MIN_RADIUS,
    Math.min(PLAZA_RADIUS[size], landClearance(field, plazaX, plazaY, PLAZA_RADIUS[size] + SHORE_CLEARANCE) - SHORE_CLEARANCE),
  );
  const radius = TOWN_RADIUS[size];

  // Toward the water: from the town centre to the quay (falls back to `facing`).
  let fx = port.x - plazaX;
  let fy = port.y - plazaY;
  const flen = Math.hypot(fx, fy);
  if (flen > 1e-6) {
    fx /= flen;
    fy /= flen;
  } else {
    fx = Math.cos(deg2rad(port.facing));
    fy = Math.sin(deg2rad(port.facing));
  }
  const facing = Math.atan2(fy, fx);

  const pier = buildPier(port, field, fx, fy, flen);
  // The street runs from the plaza edge to where the pier meets the land.
  const streetAX = plazaX + fx * plazaR;
  const streetAY = plazaY + fy * plazaR;
  const streetBX = pier ? pier.x0 : plazaX + fx * radius;
  const streetBY = pier ? pier.y0 : plazaY + fy * radius;
  const streetLen = Math.hypot(streetBX - streetAX, streetBY - streetAY);
  const target = HOUSES_BY_SIZE[size];

  // One pass of the town plan with every house (and its spacing) scaled by `scale`.
  const placeHouses = (scale: number): TownHouse[] => {
    const rand = mulberry32(seedToUint32(port.seed));
    const houses: TownHouse[] = [];
    const propose = (x: number, y: number, angle: number, onStreet: boolean): void => {
      // Dimensions and colours are always drawn, so the sequence of random
      // numbers never depends on which proposals succeed elsewhere.
      const tall = rand() < TALL_SHARE[size];
      const house: TownHouse = {
        x,
        y,
        angle,
        length: (1.2 + rand() * 0.4) * scale,
        width: (0.85 + rand() * 0.2) * scale,
        wallHeight: (0.52 + rand() * 0.14) * scale + (tall ? STOREY_HEIGHT : 0),
        roofHeight: (0.36 + rand() * 0.12) * scale,
        storeys: tall ? 2 : 1,
        roofColor: ROOF_COLORS[Math.floor(rand() * ROOF_COLORS.length)],
        wallColor: WALL_COLORS[Math.floor(rand() * WALL_COLORS.length)],
      };
      if (houses.length >= target) {
        return;
      }
      if (!fitsOnLand(field, house)) {
        return;
      }
      const halfDiag = Math.hypot(house.length, house.width) / 2;
      if (Math.hypot(x - plazaX, y - plazaY) < plazaR + halfDiag * 0.7) {
        return; // keep the plaza open
      }
      if (!onStreet && distanceToSegment(x, y, streetAX, streetAY, streetBX, streetBY) < STREET_HALF_WIDTH + halfDiag * 0.8) {
        return; // keep the street open
      }
      if (pier && distanceToSegment(x, y, pier.x0, pier.y0, pier.x1, pier.y1) < PIER_WIDTH + halfDiag) {
        return;
      }
      for (const other of houses) {
        if (rectsOverlap(house, other, HOUSE_GAP)) {
          return;
        }
      }
      houses.push(house);
    };

    // 1. Row houses along both sides of the street, ridges parallel to it.
    const sideX = -fy;
    const sideY = fx;
    for (let s = 0.95 * scale; s < streetLen - 0.4 * scale && houses.length < Math.ceil(target * 0.5); s += 1.85 * scale) {
      for (const sign of [1, -1]) {
        const off = STREET_HALF_WIDTH + 0.62 * scale;
        propose(streetAX + fx * s + sideX * sign * off, streetAY + fy * s + sideY * sign * off, facing, true);
      }
    }

    // 2. A ring around the plaza, facing it (skipping the street mouth).
    const ringSlots = size === 1 ? 4 : size === 2 ? 5 : 6;
    for (let k = 0; k < ringSlots && houses.length < target; k++) {
      const a = facing + Math.PI / ringSlots + (k * 2 * Math.PI) / ringSlots;
      const r = plazaR + (0.72 + rand() * 0.2) * scale;
      propose(plazaX + Math.cos(a) * r, plazaY + Math.sin(a) * r, a + Math.PI / 2, false);
    }

    // 3. Fill the rest of the town with houses roughly facing the centre.
    for (let attempt = 0; attempt < target * ATTEMPTS_PER_HOUSE && houses.length < target; attempt++) {
      const a = rand() * Math.PI * 2;
      const r = plazaR + 0.7 * scale + Math.sqrt(rand()) * Math.max(0.1, radius - plazaR - 0.7 * scale);
      const turn = (rand() - 0.5) * 0.5;
      propose(plazaX + Math.cos(a) * r, plazaY + Math.sin(a) * r, a + Math.PI / 2 + turn, false);
    }
    return houses;
  };

  // Full-size houses where they fit; on an island too small for a few of
  // them the same plan again with smaller cottages, then with huts.
  let houses: TownHouse[] = [];
  for (const scale of HOUSE_SCALES) {
    const placed = placeHouses(scale);
    if (placed.length > houses.length) {
      houses = placed;
    }
    if (houses.length >= Math.min(target, MIN_FULL_SIZE_HOUSES)) {
      break;
    }
  }

  return {
    portId: port.id,
    name: port.name,
    kind: port.kind,
    size,
    plazaX,
    plazaY,
    plazaRadius: plazaR,
    radius,
    facing,
    houses,
    pier,
  };
}

/**
 * Distance (world units) from a point on land to the nearest water or beach
 * edge, looking in twelve directions, capped at `max` (0 when the point
 * itself is not on dry ground).
 */
function landClearance(field: TerrainField, x: number, y: number, max: number): number {
  if (!(field.heightAt(x, y) > HOUSE_MIN_HEIGHT)) {
    return 0;
  }
  let clear = max;
  for (let k = 0; k < 12; k++) {
    const a = (k * Math.PI) / 6;
    const dx = Math.cos(a);
    const dy = Math.sin(a);
    for (let d = SHORE_SEARCH_STEP * 2; d < clear; d += SHORE_SEARCH_STEP * 2) {
      if (!(field.heightAt(x + dx * d, y + dy * d) > HOUSE_MIN_HEIGHT)) {
        clear = d;
        break;
      }
    }
  }
  return clear;
}

/** Corners of a house footprint grown by `margin` (x0, y0, x1, y1, ...). */
export function houseCorners(h: TownHouse, margin = 0): number[] {
  const ux = Math.cos(h.angle);
  const uy = Math.sin(h.angle);
  const hl = h.length / 2 + margin;
  const hw = h.width / 2 + margin;
  const out: number[] = [];
  for (const [sl, sw] of [[1, 1], [1, -1], [-1, -1], [-1, 1]]) {
    out.push(h.x + ux * hl * sl - uy * hw * sw, h.y + uy * hl * sl + ux * hw * sw);
  }
  return out;
}

// Every corner (with a margin) and the centre must be buildable land, and a
// ring around the house must still be land (no houses on the beach edge).
function fitsOnLand(field: TerrainField, h: TownHouse): boolean {
  // The footprint itself and a margin around it (on a hilltop the inner corners are the higher ones).
  for (const margin of [0, FOOTPRINT_MARGIN]) {
    const corners = houseCorners(h, margin);
    for (let k = 0; k < corners.length; k += 2) {
      const z = field.heightAt(corners[k], corners[k + 1]);
      if (!(z > HOUSE_MIN_HEIGHT && z < HOUSE_MAX_HEIGHT)) {
        return false;
      }
    }
  }
  const zc = field.heightAt(h.x, h.y);
  if (!(zc > HOUSE_MIN_HEIGHT && zc < HOUSE_MAX_HEIGHT)) {
    return false;
  }
  const ring = Math.hypot(h.length, h.width) / 2 + SHORE_CLEARANCE;
  for (let k = 0; k < 8; k++) {
    const a = (k * Math.PI) / 4;
    if (field.heightAt(h.x + Math.cos(a) * ring, h.y + Math.sin(a) * ring) <= 0) {
      return false;
    }
  }
  return true;
}

// Pier along the town→quay line: from just inland of the shoreline out to the quay.
function buildPier(port: Port, field: TerrainField, fx: number, fy: number, flen: number): TownPier | null {
  if (!(flen > 0.2)) {
    return null;
  }
  // March from the quay back toward the town until the ground rises above water.
  for (let t = 0; t <= flen; t += SHORE_SEARCH_STEP) {
    const x = port.x - fx * t;
    const y = port.y - fy * t;
    if (field.heightAt(x, y) > 0) {
      const root = Math.min(flen, t + PIER_LAND_OVERLAP);
      return {
        x0: port.x - fx * root,
        y0: port.y - fy * root,
        x1: port.x,
        y1: port.y,
        width: PIER_WIDTH,
        headLength: PIER_HEAD,
      };
    }
  }
  return null;
}

function distanceToSegment(px: number, py: number, ax: number, ay: number, bx: number, by: number): number {
  const vx = bx - ax;
  const vy = by - ay;
  const len2 = vx * vx + vy * vy;
  const t = len2 > 0 ? Math.max(0, Math.min(1, ((px - ax) * vx + (py - ay) * vy) / len2)) : 0;
  return Math.hypot(px - (ax + vx * t), py - (ay + vy * t));
}

// Separating-axis test for two oriented footprints grown by gap/2 each.
function rectsOverlap(a: TownHouse, b: TownHouse, gap: number): boolean {
  const axes = [a.angle, a.angle + Math.PI / 2, b.angle, b.angle + Math.PI / 2];
  const ca = houseCorners(a, gap / 2);
  const cb = houseCorners(b, gap / 2);
  for (const ang of axes) {
    const ax = Math.cos(ang);
    const ay = Math.sin(ang);
    let minA = Infinity;
    let maxA = -Infinity;
    let minB = Infinity;
    let maxB = -Infinity;
    for (let k = 0; k < 8; k += 2) {
      const pa = ca[k] * ax + ca[k + 1] * ay;
      const pb = cb[k] * ax + cb[k + 1] * ay;
      minA = Math.min(minA, pa);
      maxA = Math.max(maxA, pa);
      minB = Math.min(minB, pb);
      maxB = Math.max(maxB, pb);
    }
    if (maxA < minB || maxB < minA) {
      return false;
    }
  }
  return true;
}
