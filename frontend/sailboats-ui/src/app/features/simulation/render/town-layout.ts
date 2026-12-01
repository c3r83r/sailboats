// Deterministic layout of a port town (houses, plaza, street, pier) generated
// on the client from `Port.seed` and the terrain. Every player decodes the same
// bytes and runs the same arithmetic, so everyone sees the same town. No
// three.js: used by the 2D canvas and the 3D scene.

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

/** How many houses a port of each size tries to place. */
export const HOUSES_BY_SIZE: Readonly<Record<Port['size'], number>> = { 1: 4, 2: 8, 3: 14 };
const TOWN_RADIUS: Readonly<Record<Port['size'], number>> = { 1: 1.3, 2: 1.9, 3: 2.6 };
const PLAZA_RADIUS: Readonly<Record<Port['size'], number>> = { 1: 0.32, 2: 0.42, 3: 0.55 };

/** Houses stand above the beach line … */
export const HOUSE_MIN_HEIGHT = 0.012;
/** … and below the steep, rocky heights. */
export const HOUSE_MAX_HEIGHT = 0.82;
const SHORE_CLEARANCE = 0.12;
const FOOTPRINT_MARGIN = 0.05;
const HOUSE_GAP = 0.06;
const STREET_HALF_WIDTH = 0.14;
const PIER_WIDTH = 0.2;
const PIER_HEAD = 0.55;
const PIER_LAND_OVERLAP = 0.15;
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

/**
 * Lays out one town: a plaza at (landX, landY), a street running from it toward
 * the water (along `facing`) lined with houses, a ring of houses around the
 * plaza, then houses scattered within the town radius — all only where the
 * ground is land, not too steep and clear of the shore — plus a pier from the
 * shore out to the quay (x, y).
 */
export function buildTownLayout(port: Port, field: TerrainField): TownLayout {
  const size: Port['size'] = port.size === 1 || port.size === 3 ? port.size : 2;
  const rand = mulberry32(seedToUint32(port.seed));
  const plazaX = port.landX;
  const plazaY = port.landY;
  const plazaR = PLAZA_RADIUS[size];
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
  const houses: TownHouse[] = [];
  const propose = (x: number, y: number, angle: number, onStreet: boolean): void => {
    // Dimensions and colours are always drawn, so the sequence of random
    // numbers never depends on which proposals succeed elsewhere.
    const house: TownHouse = {
      x,
      y,
      angle,
      length: 0.5 + rand() * 0.3,
      width: 0.36 + rand() * 0.14,
      wallHeight: 0.28 + rand() * 0.14 + (size === 3 && rand() < 0.3 ? 0.14 : 0),
      roofHeight: 0.16 + rand() * 0.08,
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
  for (let s = 0.45; s < streetLen - 0.2 && houses.length < Math.ceil(target * 0.5); s += 0.62) {
    for (const sign of [1, -1]) {
      const off = STREET_HALF_WIDTH + 0.26;
      propose(streetAX + fx * s + sideX * sign * off, streetAY + fy * s + sideY * sign * off, facing, true);
    }
  }

  // 2. A ring around the plaza, facing it (skipping the street mouth).
  const ringSlots = size === 1 ? 4 : size === 2 ? 6 : 8;
  for (let k = 0; k < ringSlots && houses.length < target; k++) {
    const a = facing + Math.PI / ringSlots + (k * 2 * Math.PI) / ringSlots;
    const r = plazaR + 0.42 + rand() * 0.1;
    propose(plazaX + Math.cos(a) * r, plazaY + Math.sin(a) * r, a + Math.PI / 2, false);
  }

  // 3. Fill the rest of the town with houses roughly facing the centre.
  for (let attempt = 0; attempt < target * ATTEMPTS_PER_HOUSE && houses.length < target; attempt++) {
    const a = rand() * Math.PI * 2;
    const r = plazaR + 0.4 + Math.sqrt(rand()) * Math.max(0.1, radius - plazaR - 0.4);
    const turn = (rand() - 0.5) * 0.5;
    propose(plazaX + Math.cos(a) * r, plazaY + Math.sin(a) * r, a + Math.PI / 2 + turn, false);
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
  const corners = houseCorners(h, FOOTPRINT_MARGIN);
  for (let k = 0; k < corners.length; k += 2) {
    const z = field.heightAt(corners[k], corners[k + 1]);
    if (!(z > HOUSE_MIN_HEIGHT && z < HOUSE_MAX_HEIGHT)) {
      return false;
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
