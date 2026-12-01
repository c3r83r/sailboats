import { ROOF_OVERHANG, TownHouse, TownLayout, WINDOW_SPOTS } from '../town-layout';
import { createEnvironment } from '../weather-visuals';
import { Weather2D } from './weather-2d';
import { WorldView2D } from './world-features-2d';

const PPU = 40;
const view: WorldView2D = { ox: 0, oy: 0, ppu: PPU, width: 1200, height: 800, zoom: 1, time: 0, shadowX: 0.6, shadowY: 0.8 };

/** Five houses in a row (one of them is always dark: "nobody home"). */
function town(storeys: 1 | 2): TownLayout {
  const houses: TownHouse[] = [0, 1, 2, 3, 4].map((k) => ({
    x: 4 + k * 2,
    y: 6,
    angle: 0.4,
    length: 1.4,
    width: 0.95,
    wallHeight: storeys === 1 ? 0.6 : 1.1,
    roofHeight: 0.42,
    storeys,
    roofColor: '#b5553c',
    wallColor: '#efe6d2',
  }));
  return { portId: 'p-1', name: 'Testowo', kind: 'town', size: 3, plazaX: 8, plazaY: 8, plazaRadius: 0.9, radius: 5.4, facing: 0, houses, pier: null };
}

/** Draws the windows and returns every arc (screen x, y, radius). */
function windowArcs(layout: TownLayout, lampsOn: number): number[][] {
  const arcs: number[][] = [];
  const ctx: Record<string, unknown> = { fillStyle: '', globalCompositeOperation: 'source-over' };
  for (const m of ['save', 'restore', 'beginPath', 'fill']) {
    ctx[m] = () => undefined;
  }
  ctx['arc'] = (x: number, y: number, r: number) => arcs.push([x, y, r]);
  const env = createEnvironment();
  env.lampsOn = lampsOn;
  new Weather2D().drawWindows(ctx as unknown as CanvasRenderingContext2D, view, [layout], env);
  return arcs;
}

describe('2D lit windows', () => {
  it('stay dark by day', () => {
    expect(windowArcs(town(1), 0).length).toBe(0);
  });

  it('light every window spot of both long walls, as in 3D (no window over a cottage door)', () => {
    // Four lit houses, a glow and a bright core per window.
    expect(windowArcs(town(1), 1).length).toBe(4 * (2 * WINDOW_SPOTS.length - 1) * 2);
    expect(windowArcs(town(2), 1).length).toBe(4 * 2 * WINDOW_SPOTS.length * 2);
  });

  it('sit along the walls under the eaves, spread over the length of the house', () => {
    const layout = town(1);
    const spots = new Set<number>();
    for (const [sx, sy] of windowArcs(layout, 1)) {
      const x = sx / PPU;
      const y = sy / PPU;
      // The house this light belongs to: the nearest one.
      const h = layout.houses.reduce((a, b) => (Math.hypot(a.x - x, a.y - y) < Math.hypot(b.x - x, b.y - y) ? a : b));
      const along = (x - h.x) * Math.cos(h.angle) + (y - h.y) * Math.sin(h.angle);
      const across = -(x - h.x) * Math.sin(h.angle) + (y - h.y) * Math.cos(h.angle);
      expect(Math.abs(across)).toBeGreaterThan(h.width / 2);
      expect(Math.abs(across)).toBeLessThan(h.width / 2 + ROOF_OVERHANG);
      expect(Math.abs(along)).toBeLessThan(h.length / 2);
      spots.add(Math.round((along / h.length) * 100) / 100 + 0); // + 0: no -0
    }
    expect([...spots].sort((a, b) => a - b)).toEqual([...WINDOW_SPOTS].sort((a, b) => a - b));
  });
});
