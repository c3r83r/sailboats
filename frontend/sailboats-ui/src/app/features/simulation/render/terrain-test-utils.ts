// Synthetic terrain for unit tests (not used by the app).

import { Port, TerrainGrid } from '../../../store/simulation/simulation.models';

export interface IslandSpec {
  cx: number;
  cy: number;
  radius: number;
}

/**
 * A lake `width` x `height` with round islands: height rises linearly from the
 * coast (0) to 1 at the centre, water deepens away from the coast. Encoded
 * exactly like the server's `TerrainGrid.encodeHeights`.
 */
export function syntheticGrid(width: number, height: number, cell: number, islands: IslandSpec[]): TerrainGrid {
  const cols = Math.ceil(width / cell) + 1;
  const rows = Math.ceil(height / cell) + 1;
  let bin = '';
  for (let j = 0; j < rows; j++) {
    for (let i = 0; i < cols; i++) {
      const x = i * cell;
      const y = j * cell;
      let h = -1;
      for (const isl of islands) {
        const d = Math.hypot(x - isl.cx, y - isl.cy);
        const v = d < isl.radius ? (isl.radius - d) / isl.radius : -Math.min(1, (d - isl.radius) / 10);
        h = Math.max(h, v);
      }
      const b = Math.max(0, Math.min(255, Math.round(128 + h * 127)));
      bin += String.fromCharCode(b);
    }
  }
  return { cols, rows, cell, heights: btoa(bin) };
}

export function syntheticPort(overrides: Partial<Port> = {}): Port {
  return {
    id: 'port-1',
    name: 'Testowa Przystań',
    kind: 'town',
    x: 22.2,
    y: 10,
    landX: 18.6,
    landY: 10,
    facing: 0,
    size: 3,
    seed: 4815162342,
    ...overrides,
  };
}
