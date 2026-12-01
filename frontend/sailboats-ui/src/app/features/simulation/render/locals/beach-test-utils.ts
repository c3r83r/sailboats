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
