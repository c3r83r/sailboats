// Math through module-level aliases (cheap per-frame loops in any sandbox, see boids.ts).
const { cos, floor, imul, max, min, sin, sqrt } = Math;

// The clouds of the 3D sky as discrete objects, without three.js: how the
// puffs of each kind of cloud are arranged, and how a broken deck (a layer
// cover the server sends) turns into separate clouds that stay put in the
// drifting air. Pure and deterministic: the same seed, cover and drift give
// the same sky.

/** The kinds of cloud drawn as clusters of puffs. */
export type CloudKind =
  | 'cumulus'
  | 'congestus'
  | 'cumulonimbus'
  | 'stratocumulus'
  | 'fractus'
  | 'altocumulus'
  | 'cirrocumulus';

/**
 * Floats per puff in a layout: dx, dz (× the cloud's radius, in its own frame:
 * x along its long axis, or downwind for a cumulonimbus), the height 0..1 of
 * the puff's centre from the cloud's base to its top, the puff's width (× the
 * radius) and height (× the cloud's depth), a tone bias, and the volume it is
 * shaded as part of (VOL_*).
 */
export const PUFF_STRIDE = 7;
/** Shaded as part of the whole cloud (its body). */
export const VOL_BODY = 0;
/** Part of a cumulonimbus' anvil. */
export const VOL_ANVIL = 1;
/** A cloudlet on its own (altocumulus, cirrocumulus). */
export const VOL_SELF = 2;
/** Puffs a layout holds at most. */
export const LAYOUT_PUFFS = 32;

const TAU = Math.PI * 2;
const GOLDEN_ANGLE = Math.PI * (3 - sqrt(5));

// One xorshift32 stream, reseeded per cloud (no allocation per frame).
let state = 1;

function reseed(seed: number): void {
  state = seed | 0 || 0x2545f491;
}

function rand(): number {
  let s = state;
  s ^= s << 13;
  s ^= s >>> 17;
  s ^= s << 5;
  state = s;
  return (s >>> 0) / 4294967296;
}

/**
 * A well-mixed 32-bit hash of the grid cell (i, j) of a deck: chained murmur3
 * finalisers (each a bijection), so no two cells of a row share a hash and the
 * grid has no symmetry (a sum of products would mirror the sky: (-i, -j) and
 * (i, j) can collide).
 */
export function cellHash(i: number, j: number, salt: number): number {
  return fmix(i ^ fmix(j ^ fmix(salt + 0x9e3779b9))) >>> 0;
}

function fmix(v: number): number {
  let h = imul(v ^ (v >>> 16), 0x85ebca6b);
  h = imul(h ^ (h >>> 13), 0xc2b2ae35);
  return h ^ (h >>> 16);
}

function put(o: Float32Array, j: number, dx: number, dz: number, h: number, width: number, height: number, vol: number): void {
  const k = j * PUFF_STRIDE;
  o[k] = dx;
  o[k + 1] = dz;
  o[k + 2] = h;
  o[k + 3] = width;
  o[k + 4] = height;
  o[k + 5] = (rand() - 0.5) * 0.12;
  o[k + 6] = vol;
}

function putPolar(o: Float32Array, j: number, angle: number, u: number, h: number, width: number, height: number, vol: number): void {
  put(o, j, cos(angle) * u, sin(angle) * u, h, width, height, vol);
}

// Fair-weather cumulus: a cauliflower dome on a flat base. A big core, three
// shoulders and a crown first (the low quality's five), then base fillers
// widening the flat bottom, then turrets.
function cumulus(o: Float32Array, j: number, a0: number): void {
  if (j === 0) {
    put(o, j, 0, 0, 0.38, 1.4, 0.8, VOL_BODY);
  } else if (j < 4) {
    putPolar(o, j, a0 + (j * TAU) / 3 + (rand() - 0.5) * 0.7, 0.44 + 0.12 * rand(), 0.26 + 0.08 * rand(), 1.0 + 0.15 * rand(), 0.56, VOL_BODY);
  } else if (j === 4) {
    putPolar(o, j, rand() * TAU, 0.14 * rand(), 0.66 + 0.06 * rand(), 0.95, 0.62, VOL_BODY);
  } else if (j < 7) {
    putPolar(o, j, a0 + TAU / 6 + (j - 5) * Math.PI + (rand() - 0.5) * 0.6, 0.42 + 0.1 * rand(), 0.15, 0.95 + 0.1 * rand(), 0.32, VOL_BODY);
  } else {
    putPolar(o, j, rand() * TAU, 0.22 + 0.24 * rand(), 0.5 + 0.16 * rand(), 0.62 + 0.15 * rand(), 0.44, VOL_BODY);
  }
}

/** Congestus core, base to crown: height, width, puff height. */
const CONGESTUS_CORE: readonly (readonly [number, number, number])[] = [
  [0.17, 1.4, 0.36],
  [0.42, 1.3, 0.34],
  [0.66, 1.15, 0.3],
  [0.86, 0.95, 0.26],
];

// Towering cumulus: a leaning column of big puffs, shoulders round its base,
// bulges up its sides and a cauliflower crown.
function congestus(o: Float32Array, j: number, a0: number): void {
  if (j < 4) {
    const [h, width, height] = CONGESTUS_CORE[j];
    putPolar(o, j, a0, 0.07 * j, h, width, height, VOL_BODY);
  } else if (j < 7) {
    putPolar(o, j, a0 + ((j - 4) * TAU) / 3 + 0.5, 0.52 + 0.1 * rand(), 0.12 + 0.06 * rand(), 0.9, 0.26, VOL_BODY);
  } else if (j < 10) {
    putPolar(o, j, a0 + ((j - 7) * TAU) / 3 + 1.4, 0.4 + 0.08 * rand(), 0.34 + 0.24 * rand(), 0.8, 0.24, VOL_BODY);
  } else if (j < 13) {
    putPolar(o, j, a0 + ((j - 10) * TAU) / 3 + 2.2, 0.3 + 0.1 * rand(), 0.74 + 0.14 * rand(), 0.7, 0.2, VOL_BODY);
  } else {
    putPolar(o, j, rand() * TAU, 0.22 + 0.3 * rand(), 0.2 + 0.65 * rand(), 0.55 + 0.15 * rand(), 0.2, VOL_BODY);
  }
}

/** Cumulonimbus tower, base to anvil: height, width, puff height. */
const CB_TOWER: readonly (readonly [number, number, number])[] = [
  [0.1, 2.6, 0.2],
  [0.28, 2.35, 0.22],
  [0.46, 2.15, 0.22],
  [0.63, 1.95, 0.22],
  [0.79, 1.75, 0.2],
];

// Cumulonimbus: a massive tower on a broad base (wider than the cell's rain),
// its flat anvil spreading far downwind (+x). The tower, the anvil's core and
// the base first (the low quality's twelve), then the anvil's spread, bulges,
// an overshooting top and the anvil's ragged edge.
function cumulonimbus(o: Float32Array, j: number, a0: number): void {
  if (j < 5) {
    const [h, width, height] = CB_TOWER[j];
    putPolar(o, j, a0 + j * 2.1, j === 0 ? 0 : 0.15 * rand(), h, width, height, VOL_BODY);
  } else if (j < 8) {
    put(o, j, 0.5 + 0.5 * (j - 5), (rand() - 0.5) * 0.6, 0.93 + 0.03 * rand(), 2.3, 0.1, VOL_ANVIL);
  } else if (j < 12) {
    putPolar(o, j, a0 + ((j - 8) * TAU) / 4, 0.9 + 0.1 * rand(), 0.09, 1.5, 0.15, VOL_BODY);
  } else if (j < 16) {
    put(o, j, 1.0 + 1.4 * rand(), (rand() - 0.5) * 2.6, 0.9 + 0.06 * rand(), 1.8 + 0.4 * rand(), 0.08, VOL_ANVIL);
  } else if (j < 24) {
    putPolar(o, j, rand() * TAU, 0.65 + 0.25 * rand(), 0.18 + 0.62 * rand(), 1.2 + 0.25 * rand(), 0.16, VOL_BODY);
  } else if (j === 24) {
    put(o, j, 0.1, 0, 0.97, 1.2, 0.1, VOL_ANVIL);
  } else {
    put(o, j, -0.6 + 3.5 * rand(), (rand() - 0.5) * 3.4, 0.89 + 0.09 * rand(), 1.3 + 0.4 * rand(), 0.07, VOL_ANVIL);
  }
}

// Stratocumulus: a wide, flat raft along its long axis, its puffs a little
// deeper than the raft (cut off at its flat base) so its top is lumpy.
function stratocumulus(o: Float32Array, j: number): void {
  if (j === 0) {
    put(o, j, 0, 0, 0.45, 1.15, 1.1, VOL_BODY);
  } else if (j < 3) {
    put(o, j, (j === 1 ? 0.56 : -0.56) + (rand() - 0.5) * 0.1, (rand() - 0.5) * 0.3, 0.4 + 0.1 * rand(), 0.95 + 0.1 * rand(), 0.95, VOL_BODY);
  } else if (j === 3) {
    put(o, j, (rand() - 0.5) * 0.4, rand() < 0.5 ? 0.46 : -0.46, 0.42, 0.9, 0.9, VOL_BODY);
  } else {
    const a = rand() * TAU;
    const u = 0.35 + 0.4 * sqrt(rand());
    put(o, j, cos(a) * u, sin(a) * u * 0.8, 0.45 + 0.2 * rand(), 0.65 + 0.2 * rand(), 0.75 + 0.2 * rand(), VOL_BODY);
  }
}

/** Fractus: dx, dz, height, width, puff height of its few ragged pieces. */
const FRACTUS: readonly (readonly [number, number, number, number, number])[] = [
  [0, 0, 0.5, 1.0, 1.0],
  [0.6, 0.2, 0.45, 0.8, 0.9],
  [-0.55, -0.15, 0.55, 0.75, 0.9],
  [0.15, 0.42, 0.5, 0.6, 0.8],
];

// Fractus (broken stratus, a gale's scud): a few thin, stretched shreds.
function fractus(o: Float32Array, j: number): void {
  const [dx, dz, h, width, height] = FRACTUS[j % FRACTUS.length];
  put(o, j, dx + (rand() - 0.5) * 0.2, dz + (rand() - 0.5) * 0.2, h, width * (0.85 + 0.3 * rand()), height, VOL_BODY);
}

// Altocumulus: a patch of separate rounded cloudlets ("baranki"), spread
// evenly from its middle outward.
function cloudlets(o: Float32Array, j: number, a0: number, width: number): void {
  const u = j === 0 ? 0.04 : 0.12 + 0.6 * sqrt(j / 7) + 0.06 * (rand() - 0.5);
  putPolar(o, j, a0 + j * GOLDEN_ANGLE + 0.3 * (rand() - 0.5), u, 0.5 + 0.1 * (rand() - 0.5), width * (0.85 + 0.3 * rand()), 0.9, VOL_SELF);
}

/** Cirrocumulus: dx, dz and width of the few thin, flat sheets of a patch. */
const CIRROCUMULUS: readonly (readonly [number, number, number])[] = [
  [0, 0, 0.95],
  [0.55, 0.2, 0.8],
  [-0.5, -0.18, 0.8],
  [0.12, -0.48, 0.65],
  [-0.18, 0.48, 0.65],
];

// Cirrocumulus: a patch of a few thin, flat, soft sheets: a small high puff
// group (a few big puffs rather than a swarm of specks too small to see).
function cirrocumulus(o: Float32Array, j: number): void {
  const [dx, dz, width] = CIRROCUMULUS[j % CIRROCUMULUS.length];
  put(o, j, dx + (rand() - 0.5) * 0.15, dz + (rand() - 0.5) * 0.15, 0.5, width * (0.9 + 0.2 * rand()), 0.9, VOL_SELF);
}

/**
 * Writes the first `count` puffs of a cloud's layout into `out` (see
 * PUFF_STRIDE) and returns how many it wrote. The puffs come most important
 * first, and the first n are the same whatever the count, so a cloud given
 * fewer puffs (a lower quality, a spent budget) keeps its shape.
 */
export function fillLayout(kind: CloudKind, seed: number, count: number, out: Float32Array): number {
  reseed(seed);
  const n = max(0, min(count, LAYOUT_PUFFS, floor(out.length / PUFF_STRIDE)));
  const a0 = rand() * TAU;
  for (let j = 0; j < n; j++) {
    switch (kind) {
      case 'cumulus':
        cumulus(out, j, a0);
        break;
      case 'congestus':
        congestus(out, j, a0);
        break;
      case 'cumulonimbus':
        cumulonimbus(out, j, a0);
        break;
      case 'stratocumulus':
        stratocumulus(out, j);
        break;
      case 'fractus':
        fractus(out, j);
        break;
      case 'altocumulus':
        cloudlets(out, j, a0, 0.5);
        break;
      case 'cirrocumulus':
        cirrocumulus(out, j);
        break;
    }
  }
  return n;
}

/** How one broken deck turns into separate clouds. */
export interface DeckCloudSpec {
  kind: CloudKind;
  /** Grid spacing (× the lake's cloud scale): a cloud at most in each cell, so they never crowd. */
  spacing: number;
  /** Depth, base to top (× the cloud's radius). */
  depth: number;
  /** The base hangs this many depths below the deck's height. */
  hang: number;
  /** The long axis is up to this many times the short one. */
  stretch: number;
  /** Hash salt: every deck has its own clouds. */
  salt: number;
}

/** The low deck's cellular share: wide, flat-ish lumpy rafts. */
export const STRATOCUMULUS_DECK: DeckCloudSpec = { kind: 'stratocumulus', spacing: 16, depth: 0.3, hang: 0.35, stretch: 1.8, salt: 11 };
/** The rest of a broken low deck, a gale's scud, the dark bases under a closed ceiling: thin, ragged, stretched. */
export const FRACTUS_DECK: DeckCloudSpec = { kind: 'fractus', spacing: 14, depth: 0.2, hang: 0.5, stretch: 2.4, salt: 23 };
/** A thin or broken altostratus deck: patches of mid-level cloudlets. */
export const ALTOCUMULUS_DECK: DeckCloudSpec = { kind: 'altocumulus', spacing: 30, depth: 0.2, hang: 0.5, stretch: 1.4, salt: 37 };
/** The high deck's cellular share: patches of small, high cloudlets. */
export const CIRROCUMULUS_DECK: DeckCloudSpec = { kind: 'cirrocumulus', spacing: 26, depth: 0.12, hang: 0.5, stretch: 1.6, salt: 53 };

/** One cloud of a broken deck. */
export interface DeckCloud {
  /** Centre (world x, z). */
  x: number;
  z: number;
  /** Radius across its short axis (world units). */
  r: number;
  /** Base to top (world units). */
  depth: number;
  /** Long axis ÷ short axis, at least 1. */
  stretch: number;
  /** Direction of the long axis (rad, from world x toward z). */
  angle: number;
  /** 0..1: how far it has formed (a cover just reaching its cell makes it small and faint). */
  grow: number;
  /** Seed of its puff layout. */
  seed: number;
}

export function createDeckCloud(): DeckCloud {
  return { x: 0, z: 0, r: 0, depth: 0, stretch: 1, angle: 0, grow: 0, seed: 1 };
}

/** A cloud forms over this much of the rank range as the cover passes its cell's rank. */
const GROW_SPAN = 0.12;
/** How far a cloud may sit off its cell's centre (× spacing). */
const JITTER = 0.7;

/** Radius (× grid spacing) of a deck's clouds at this cover: they grow as the deck closes. */
export function deckCloudRadius(cover: number): number {
  return 0.25 + 0.3 * sqrt(max(0, min(1, cover)));
}

/**
 * Share of the grid's cells holding a cloud at this cover, so that together
 * they cover about that much of the sky (clouds stretched up to `stretch`
 * times as long as wide cover more each).
 */
export function deckCloudShare(cover: number, stretch = 1): number {
  const c = max(0, min(1, cover));
  const k = deckCloudRadius(c);
  return min(1, c / (Math.PI * k * k * (1 + stretch) * 0.5));
}

/**
 * The clouds of a broken deck within `range` of (cx, cz), written into
 * out[start..] (as far as it reaches); returns the index after the last one.
 * The deck is a world grid of `spec.spacing × scale` carried along by the
 * deck's drift (driftX, driftZ), at most one cloud per cell, each with a
 * fixed rank, place and shape from the cell's hash: a cell holds its cloud
 * once the cover's share passes its rank, so a growing cover adds clouds (and
 * makes them all bigger) and never moves or reshuffles the others, and the
 * camera moving on only brings new cells in at the edge of the range.
 */
export function placeDeckClouds(
  spec: DeckCloudSpec,
  cover: number,
  scale: number,
  driftX: number,
  driftZ: number,
  cx: number,
  cz: number,
  range: number,
  out: DeckCloud[],
  start = 0,
): number {
  const share = deckCloudShare(cover, spec.stretch);
  if (share <= 0) {
    return start;
  }
  // The whole rank range forms by share 1, the last of it just then.
  const threshold = share * (1 + GROW_SPAN);
  const g = spec.spacing * scale;
  const size = deckCloudRadius(cover) * g;
  // The camera in the deck's drifting frame.
  const ox = cx - driftX;
  const oz = cz - driftZ;
  const reach = range + g * spec.stretch;
  const i0 = floor((ox - reach) / g);
  const i1 = floor((ox + reach) / g);
  const j0 = floor((oz - reach) / g);
  const j1 = floor((oz + reach) / g);
  let n = start;
  for (let i = i0; i <= i1; i++) {
    for (let j = j0; j <= j1; j++) {
      const hash = cellHash(i, j, spec.salt);
      reseed(hash);
      const rank = rand();
      if (rank >= threshold) {
        continue;
      }
      const px = (i + 0.5 + (rand() - 0.5) * JITTER) * g;
      const pz = (j + 0.5 + (rand() - 0.5) * JITTER) * g;
      const t = (threshold - rank) / GROW_SPAN;
      const grow = t >= 1 ? 1 : t * t * (3 - 2 * t);
      const r = size * (0.8 + 0.4 * rand()) * (0.6 + 0.4 * grow);
      const dx = px - ox;
      const dz = pz - oz;
      const edge = range + r * spec.stretch;
      if (dx * dx + dz * dz > edge * edge) {
        continue;
      }
      if (n >= out.length) {
        return n;
      }
      const c = out[n++];
      c.x = px + driftX;
      c.z = pz + driftZ;
      c.r = r;
      c.depth = r * spec.depth * (0.8 + 0.4 * rand());
      c.stretch = 1 + (spec.stretch - 1) * rand();
      c.angle = rand() * Math.PI;
      c.grow = grow;
      c.seed = (hash ^ 0x68e31da4) >>> 0 || 1;
    }
  }
  return n;
}
