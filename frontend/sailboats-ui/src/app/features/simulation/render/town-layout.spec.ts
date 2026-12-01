import { TerrainField } from './terrain-field';
import { syntheticGrid, syntheticPort } from './terrain-test-utils';
import {
  HOUSES_BY_SIZE,
  HOUSE_MAX_HEIGHT,
  HOUSE_MIN_HEIGHT,
  ROOF_OVERHANG,
  STOREY_HEIGHT,
  TownLayout,
  buildTownLayout,
  buildTownLayouts,
  houseCorners,
  mulberry32,
  seedToUint32,
} from './town-layout';

/** A board rider stands this tall (world units; one unit is about 5 m). */
const RIDER_HEIGHT = 0.39;

/** Separating-axis test of two convex quads given as corner lists (x0, y0, x1, y1, ...). */
function quadsOverlap(a: number[], b: number[]): boolean {
  for (const poly of [a, b]) {
    for (let k = 0; k < 8; k += 2) {
      const nx = -(poly[(k + 3) % 8] - poly[k + 1]);
      const ny = poly[(k + 2) % 8] - poly[k];
      const pa = [0, 2, 4, 6].map((m) => a[m] * nx + a[m + 1] * ny);
      const pb = [0, 2, 4, 6].map((m) => b[m] * nx + b[m + 1] * ny);
      if (Math.max(...pa) < Math.min(...pb) || Math.max(...pb) < Math.min(...pa)) {
        return false;
      }
    }
  }
  return true;
}

/** Points along the outline of a quad (corner list), `perEdge` per side. */
function outline(corners: number[], perEdge = 6): [number, number][] {
  const pts: [number, number][] = [];
  for (let k = 0; k < 8; k += 2) {
    const x1 = corners[(k + 2) % 8];
    const y1 = corners[(k + 3) % 8];
    for (let s = 0; s < perEdge; s++) {
      pts.push([corners[k] + ((x1 - corners[k]) * s) / perEdge, corners[k + 1] + ((y1 - corners[k + 1]) * s) / perEdge]);
    }
  }
  return pts;
}

/** Every roof (eaves included) and the plaza stand on dry land, and no two roofs touch. */
function expectBuiltOnDryLand(layout: TownLayout, field: TerrainField): void {
  const eaves = layout.houses.map((h) => houseCorners(h, ROOF_OVERHANG));
  for (let a = 0; a < eaves.length; a++) {
    for (const [x, y] of outline(eaves[a])) {
      expect(field.heightAt(x, y)).toBeGreaterThan(HOUSE_MIN_HEIGHT);
    }
    for (let b = a + 1; b < eaves.length; b++) {
      expect(quadsOverlap(eaves[a], eaves[b])).toBe(false);
    }
  }
  for (let k = 0; k < 16; k++) {
    const ang = (k * Math.PI) / 8;
    const x = layout.plazaX + Math.cos(ang) * layout.plazaRadius;
    const y = layout.plazaY + Math.sin(ang) * layout.plazaRadius;
    expect(field.heightAt(x, y)).toBeGreaterThan(HOUSE_MIN_HEIGHT);
  }
}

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

  it('builds to the world scale: cottages tower over a board rider, town houses have a second floor', () => {
    let cottages = 0;
    let townHouses = 0;
    for (let seed = 1; seed <= 25; seed++) {
      for (const size of [1, 2, 3] as const) {
        const layout = buildTownLayout(syntheticPort({ seed, size }), field);
        for (const h of layout.houses) {
          // 6-8 m long, 4-5 m wide (there is room for full-size houses on this island).
          expect(h.length).toBeGreaterThanOrEqual(1.2);
          expect(h.length).toBeLessThanOrEqual(1.6);
          expect(h.width).toBeGreaterThanOrEqual(0.85);
          expect(h.width).toBeLessThanOrEqual(1.05);
          const ridge = h.wallHeight + h.roofHeight;
          if (h.storeys === 1) {
            cottages++;
            expect(ridge).toBeGreaterThanOrEqual(0.85); // the ridge about a unit up
            expect(ridge).toBeLessThanOrEqual(1.15);
          } else {
            townHouses++;
            expect(size).toBeGreaterThan(1); // hamlets are all cottages
            expect(h.wallHeight).toBeGreaterThanOrEqual(0.52 + STOREY_HEIGHT);
            expect(ridge).toBeGreaterThanOrEqual(1.35);
          }
          expect(ridge).toBeGreaterThan(RIDER_HEIGHT * 2);
          expect(Math.min(h.length, h.width)).toBeGreaterThan(RIDER_HEIGHT * 2);
        }
      }
    }
    expect(cottages).toBeGreaterThan(100);
    expect(townHouses).toBeGreaterThan(5);
  });

  it('keeps every roof over dry land and clear of the other roofs', () => {
    for (let seed = 1; seed <= 25; seed++) {
      for (const size of [1, 2, 3] as const) {
        expectBuiltOnDryLand(buildTownLayout(syntheticPort({ seed, size }), field), field);
      }
    }
  });

  it('gives a small islet smaller cottages rather than no houses at all', () => {
    const islet = TerrainField.fromGrid(syntheticGrid(30, 20, 0.25, [{ cx: 15, cy: 10, radius: 2 }])) as TerrainField;
    let smaller = 0;
    for (let seed = 1; seed <= 8; seed++) {
      for (const size of [1, 2, 3] as const) {
        const layout = buildTownLayout(syntheticPort({ seed, size, landX: 16.1, landY: 10, x: 18.2, y: 10 }), islet);
        expect(layout.houses.length).toBeGreaterThanOrEqual(1);
        expect(layout.plazaRadius).toBeLessThanOrEqual(0.7);
        expectBuiltOnDryLand(layout, islet);
        for (const h of layout.houses) {
          expect(h.length).toBeGreaterThanOrEqual(1.2 * 0.66 - 1e-9); // a fishing hut at the smallest
          if (h.length < 1.2) {
            smaller++;
          }
        }
      }
    }
    expect(smaller).toBeGreaterThan(0);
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
