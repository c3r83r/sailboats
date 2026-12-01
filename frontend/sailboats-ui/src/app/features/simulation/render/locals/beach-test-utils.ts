// Synthetic lakes for the beach-life unit tests (not used by the app).

import { Lagoon, Port, TerrainGrid, WorldMap } from '../../../../store/simulation/simulation.models';

/** Encodes a height function exactly like the server's `TerrainGrid.encodeHeights` (1/127 steps). */
export function gridFrom(width: number, height: number, cell: number, heightAt: (x: number, y: number) => number): TerrainGrid {
  const cols = Math.ceil(width / cell) + 1;
  const rows = Math.ceil(height / cell) + 1;
  let bin = '';
  for (let j = 0; j < rows; j++) {
    for (let i = 0; i < cols; i++) {
      const h = Math.max(-1, Math.min(1, heightAt(i * cell, j * cell)));
      bin += String.fromCharCode(Math.max(0, Math.min(255, Math.round(128 + h * 127))));
    }
  }
  return { cols, rows, cell, heights: btoa(bin) };
}

function smooth(e0: number, e1: number, x: number): number {
  const t = Math.max(0, Math.min(1, (x - e0) / (e1 - e0)));
  return t * t * (3 - 2 * t);
}

export interface TestIsland {
  cx: number;
  cy: number;
  /** Semi-axes of the (elliptic) coast. */
  rx: number;
  ry: number;
  /** Plateau height inland of the beaches. */
  plateau: number;
}

export interface TestHill {
  x: number;
  y: number;
  radius: number;
  height: number;
}

export interface TestLake {
  width: number;
  height: number;
  cell: number;
  islands: TestIsland[];
  hills?: TestHill[];
  /** Shallow basins carved into the shore (also listed as the map's lagoons). */
  lagoons?: Lagoon[];
}

/**
 * Low islands as on the real lakes: a flat sandy beach at every shore rising
 * to a plateau a few units inland, optional round hills, water deepening
 * away from the shore and shallow lagoon basins.
 */
export function testLakeGrid(lake: TestLake): TerrainGrid {
  return gridFrom(lake.width, lake.height, lake.cell, (x, y) => {
    let h = -1;
    for (const isl of lake.islands) {
      // Distance inside the coast, roughly (elliptic coast scaled to the smaller axis).
      const k = Math.hypot((x - isl.cx) / isl.rx, (y - isl.cy) / isl.ry);
      const inside = (1 - k) * Math.min(isl.rx, isl.ry);
      const v = inside > 0 ? 0.012 + isl.plateau * smooth(0.6, 3.2, inside) : -0.012 - 0.05 * Math.min(10, -inside);
      h = Math.max(h, v);
    }
    if (h > 0) {
      for (const hill of lake.hills ?? []) {
        const d = Math.hypot(x - hill.x, y - hill.y);
        if (d < hill.radius) {
          h = Math.max(h, h + hill.height * (1 - smooth(0, hill.radius, d)));
        }
      }
    }
    for (const l of lake.lagoons ?? []) {
      const d = Math.hypot(x - l.x, y - l.y);
      if (d < l.radius) {
        h = Math.min(h, -0.024 - 0.02 * (1 - d / l.radius));
      }
    }
    return h;
  });
}

/** A town on the island's south shore: plaza a few units inland, quay just off the beach. */
export function testPort(overrides: Partial<Port> = {}): Port {
  return {
    id: 'port-test',
    name: 'Plażowo',
    kind: 'town',
    x: 30,
    y: 27.6,
    landX: 30,
    landY: 22.2,
    facing: 90,
    size: 3,
    seed: 20251201,
    ...overrides,
  };
}

/** One island 24 x 16 in a 60 x 40 lake with a town on its south shore. */
export const OPEN_LAKE: TestLake = {
  width: 60,
  height: 40,
  cell: 0.25,
  islands: [{ cx: 30, cy: 18, rx: 12, ry: 8, plateau: 0.22 }],
};

/** The same island with a hill north-west of the town and a lagoon in the shore east of it. */
export const LAGOON_LAKE: TestLake = {
  ...OPEN_LAKE,
  hills: [{ x: 25, y: 19, radius: 3, height: 0.5 }],
  lagoons: [{ id: 'lagoon-1', name: 'Laguna Testowa', x: 39.5, y: 24.5, radius: 4.2 }],
};

/** A longer island with three towns: a big one on the south shore, a hamlet north, a mid-sized one west. */
export const THREE_TOWN_LAKE: TestLake = {
  width: 60,
  height: 40,
  cell: 0.25,
  islands: [{ cx: 30, cy: 18, rx: 14, ry: 8, plateau: 0.22 }],
};

export const THREE_TOWN_PORTS: Port[] = [
  testPort({ id: 'port-south', size: 3, seed: 11 }),
  testPort({ id: 'port-north', size: 1, seed: 22, x: 30, y: 8.4, landX: 30, landY: 13.6, facing: 270, kind: 'village' }),
  testPort({ id: 'port-west', size: 2, seed: 33, x: 14.2, y: 18, landX: 19.6, landY: 18, facing: 180, kind: 'village' }),
];

export function testMap(lake: TestLake, ports: Port[] = [testPort()], seed = 77): WorldMap {
  return {
    seed,
    grid: testLakeGrid(lake),
    ports,
    waterways: [],
    landmarks: [],
    lagoons: lake.lagoons ?? [],
  };
}

// ---- big lakes --------------------------------------------------------------------------

/** The server's big lakes: world size, height grid cell, islands, ports and lagoons (as on real maps of that size). */
export interface ArchipelagoSpec {
  width: number;
  height: number;
  cell: number;
  islands: number;
  /** Island radii (world units): drawn between these, the small ones more often. */
  minRadius: number;
  maxRadius: number;
  /** Port sizes, one per port (3 = town ... 1 = hamlet). */
  ports: readonly (1 | 2 | 3)[];
  /** Lagoon radii, one per lagoon (bays carved into the larger islands). */
  lagoons: readonly number[];
  seed: number;
}

export const LARGE_ARCHIPELAGO: ArchipelagoSpec = {
  width: 280, height: 157.5, cell: 280 / 220, islands: 56, minRadius: 3, maxRadius: 15,
  ports: [3, 3, 3, 3, 3, 3, 3, 2], lagoons: [16], seed: 6946,
};
export const MEGA_ARCHIPELAGO: ArchipelagoSpec = {
  width: 840, height: 472.5, cell: 1.75, islands: 29, minRadius: 8, maxRadius: 40,
  ports: [3, 3, 3, 3, 3, 3, 3, 3, 3, 1, 1], lagoons: [21.5, 21.5, 18, 14.5], seed: 8455,
};
export const GIGA_ARCHIPELAGO: ArchipelagoSpec = {
  width: 2520, height: 1417.5, cell: 4.2, islands: 41, minRadius: 20, maxRadius: 110,
  ports: [...Array.from({ length: 26 }, () => 3 as const), 2, 2, 2, 2], lagoons: [59.6, 51.1, 48, 44.3, 43.4], seed: 8342,
};

/**
 * An archipelago like the server's big lakes: round islands with ragged
 * coasts (a sandy beach, a plateau inland), water deepening offshore, lagoon
 * bays cut into the larger islands and ports on the coasts, each town a few
 * units inland of its quay. Deterministic per spec.
 */
export function testArchipelago(spec: ArchipelagoSpec): WorldMap {
  const rand = lcg(spec.seed);
  const { width, height, cell } = spec;
  interface Isle {
    x: number;
    y: number;
    r: number;
    a3: number;
    p3: number;
    a5: number;
    p5: number;
  }
  const isles: Isle[] = [];
  for (let tries = 0; isles.length < spec.islands && tries < spec.islands * 200; tries++) {
    const r = spec.minRadius + (spec.maxRadius - spec.minRadius) * rand() * rand();
    const x = r + 8 + rand() * (width - 2 * r - 16);
    const y = r + 8 + rand() * (height - 2 * r - 16);
    if (isles.every((o) => Math.hypot(o.x - x, o.y - y) > (o.r + r) * 1.15 + 10)) {
      isles.push({ x, y, r, a3: 0.06 + 0.08 * rand(), p3: rand() * 6.28, a5: 0.03 + 0.05 * rand(), p5: rand() * 6.28 });
    }
  }
  const coast = (o: Isle, a: number): number => o.r * (1 + o.a3 * Math.sin(3 * a + o.p3) + o.a5 * Math.sin(5 * a + o.p5));
  // Lagoon bays on the coasts of the largest islands, ports round the islands (bigger ones first).
  const bySize = isles.slice().sort((a, b) => b.r - a.r);
  const lagoons: Lagoon[] = spec.lagoons.map((radius, k) => {
    const o = bySize[k % bySize.length];
    const a = rand() * 6.28;
    const d = coast(o, a) - radius * 0.35;
    return { id: `lagoon-${k + 1}`, name: `Laguna ${k + 1}`, x: o.x + Math.cos(a) * d, y: o.y + Math.sin(a) * d, radius };
  });
  const ports: Port[] = spec.ports.map((size, k) => {
    const o = bySize[k % max1(bySize.length)];
    const a = rand() * 6.28;
    const c = coast(o, a);
    const ux = Math.cos(a);
    const uy = Math.sin(a);
    const inland = Math.min(4.5, c * 0.45);
    return {
      id: `port-${k + 1}`,
      name: `Port ${k + 1}`,
      kind: size === 3 ? 'town' : 'village',
      x: o.x + ux * (c + 3),
      y: o.y + uy * (c + 3),
      landX: o.x + ux * (c - inland),
      landY: o.y + uy * (c - inland),
      facing: (a * 180) / Math.PI,
      size,
      seed: Math.floor(rand() * 1e15),
    };
  });
  // Heights: deep water everywhere, then every island (and lagoon) over the nodes near it.
  const cols = Math.ceil(width / cell) + 1;
  const rows = Math.ceil(height / cell) + 1;
  const h = new Float32Array(cols * rows).fill(-0.512);
  for (const o of isles) {
    const reach = o.r * 1.3 + 10;
    const i0 = Math.max(0, Math.floor((o.x - reach) / cell));
    const i1 = Math.min(cols - 1, Math.ceil((o.x + reach) / cell));
    const j0 = Math.max(0, Math.floor((o.y - reach) / cell));
    const j1 = Math.min(rows - 1, Math.ceil((o.y + reach) / cell));
    for (let j = j0; j <= j1; j++) {
      for (let i = i0; i <= i1; i++) {
        const dx = i * cell - o.x;
        const dy = j * cell - o.y;
        const inside = coast(o, Math.atan2(dy, dx)) - Math.hypot(dx, dy);
        const v = inside > 0 ? 0.012 + 0.24 * smooth(0.6, 3.2, inside) + 0.25 * smooth(o.r * 0.3, o.r, inside) : -0.012 - 0.05 * Math.min(10, -inside);
        const k = j * cols + i;
        if (v > h[k]) h[k] = v;
      }
    }
  }
  for (const l of lagoons) {
    const i0 = Math.max(0, Math.floor((l.x - l.radius) / cell));
    const i1 = Math.min(cols - 1, Math.ceil((l.x + l.radius) / cell));
    const j0 = Math.max(0, Math.floor((l.y - l.radius) / cell));
    const j1 = Math.min(rows - 1, Math.ceil((l.y + l.radius) / cell));
    for (let j = j0; j <= j1; j++) {
      for (let i = i0; i <= i1; i++) {
        const d = Math.hypot(i * cell - l.x, j * cell - l.y);
        const k = j * cols + i;
        if (d < l.radius) h[k] = Math.min(h[k], -0.024 - 0.02 * (1 - d / l.radius));
      }
    }
  }
  const bytes: string[] = [];
  for (let k = 0; k < h.length; k += 8192) {
    const chunk = Array.from(h.subarray(k, k + 8192), (v) => Math.max(0, Math.min(255, Math.round(128 + Math.max(-1, Math.min(1, v)) * 127))));
    bytes.push(String.fromCharCode(...chunk));
  }
  return {
    seed: spec.seed,
    grid: { cols, rows, cell, heights: btoa(bytes.join('')) },
    ports,
    waterways: [],
    landmarks: [],
    lagoons,
  };
}

function max1(n: number): number {
  return Math.max(1, n);
}

/** Small seeded generator for the test lakes (Park-Miller). */
function lcg(seed: number): () => number {
  let s = (seed % 2147483646) + 1;
  return () => {
    s = (s * 48271) % 2147483647;
    return (s - 1) / 2147483646;
  };
}
