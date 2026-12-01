import { TerrainField } from './terrain-field';
import { syntheticGrid, syntheticPort } from './terrain-test-utils';
import {
  HOUSES_BY_SIZE,
  HOUSE_MAX_HEIGHT,
  HOUSE_MIN_HEIGHT,
  buildTownLayout,
  buildTownLayouts,
  houseCorners,
  mulberry32,
  seedToUint32,
} from './town-layout';

describe('town layout', () => {
  const field = TerrainField.fromGrid(syntheticGrid(30, 20, 0.25, [{ cx: 15, cy: 10, radius: 6 }])) as TerrainField;

  it('folds 53-bit seeds into stable 32-bit PRNG seeds', () => {
    expect(seedToUint32(4815162342)).toBe(seedToUint32(4815162342));
    expect(seedToUint32(2 ** 53 - 1)).toBeGreaterThanOrEqual(0);
    expect(seedToUint32(2 ** 53 - 1)).toBeLessThan(2 ** 32);
    expect(seedToUint32(1)).not.toBe(seedToUint32(1 + 2 ** 32));
    const a = mulberry32(42);
    const b = mulberry32(42);
    expect([a(), a(), a()]).toEqual([b(), b(), b()]);
  });

  it('is deterministic for a given port and terrain', () => {
    const port = syntheticPort();
    expect(buildTownLayout(port, field)).toEqual(buildTownLayout({ ...port }, field));
  });

  it('changes with the seed', () => {
    const a = buildTownLayout(syntheticPort({ seed: 1 }), field);
    const b = buildTownLayout(syntheticPort({ seed: 2 }), field);
    expect(a.houses.map((h) => [h.x, h.y])).not.toEqual(b.houses.map((h) => [h.x, h.y]));
  });

  it('builds only on dry, buildable land clear of the shore', () => {
    for (let seed = 1; seed <= 25; seed++) {
      for (const size of [1, 2, 3] as const) {
        const layout = buildTownLayout(syntheticPort({ seed, size }), field);
        for (const house of layout.houses) {
          const corners = houseCorners(house);
          for (let k = 0; k < corners.length; k += 2) {
            const h = field.heightAt(corners[k], corners[k + 1]);
            expect(h).toBeGreaterThan(HOUSE_MIN_HEIGHT);
            expect(h).toBeLessThan(HOUSE_MAX_HEIGHT);
          }
        }
      }
    }
  });

  it('scales the number of houses with the port size', () => {
    for (const size of [1, 2, 3] as const) {
      const layout = buildTownLayout(syntheticPort({ size, seed: 7 }), field);
      expect(layout.houses.length).toBeLessThanOrEqual(HOUSES_BY_SIZE[size]);
      expect(layout.houses.length).toBeGreaterThanOrEqual(Math.ceil(HOUSES_BY_SIZE[size] * 0.75));
    }
  });

  it('keeps houses from overlapping each other', () => {
    const layout = buildTownLayout(syntheticPort({ seed: 99 }), field);
    const hs = layout.houses;
    for (let a = 0; a < hs.length; a++) {
      for (let b = a + 1; b < hs.length; b++) {
        const minCentreGap = (Math.min(hs[a].width, hs[a].length) + Math.min(hs[b].width, hs[b].length)) / 2;
        expect(Math.hypot(hs[a].x - hs[b].x, hs[a].y - hs[b].y)).toBeGreaterThan(minCentreGap * 0.99);
      }
    }
  });

  it('runs a pier from the shore out to the quay', () => {
    const port = syntheticPort();
    const { pier } = buildTownLayout(port, field);
    expect(pier).not.toBeNull();
    expect(pier?.x1).toBe(port.x);
    expect(pier?.y1).toBe(port.y);
    expect(field.heightAt(pier?.x0 ?? 0, pier?.y0 ?? 0)).toBeGreaterThan(0); // rooted on land
    expect(field.heightAt(port.x, port.y)).toBeLessThan(0); // quay in the water
  });

  it('caches layouts per map and survives a port in the water', () => {
    const map = {
      seed: 1,
      grid: { cols: 2, rows: 2, cell: 1, heights: '' },
      ports: [syntheticPort(), syntheticPort({ id: 'wet', landX: 2, landY: 2, x: 3, y: 2 })],
      waterways: [],
      landmarks: [],
    };
    const layouts = buildTownLayouts(map, field);
    expect(buildTownLayouts(map, field)).toBe(layouts);
    expect(layouts[1].houses.length).toBe(0);
    expect(layouts[1].pier).toBeNull();
  });
});
