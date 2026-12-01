import { TerrainField } from './terrain-field';
import { BEACH_TOP, TerrainPalette } from './terrain-palette';
import { syntheticGrid } from './terrain-test-utils';

describe('terrain palette', () => {
  const field = TerrainField.fromGrid(
    syntheticGrid(40, 20, 0.25, [
      { cx: 10, cy: 10, radius: 6 },
      { cx: 30, cy: 10, radius: 3 },
    ]),
  ) as TerrainField;

  const rgbAt = (lut: Float32Array, h: number) => {
    const k = Math.min(255, (h * 255) | 0) * 3;
    return [lut[k], lut[k + 1], lut[k + 2]];
  };

  it('is shared per field', () => {
    expect(TerrainPalette.of(field)).toBe(TerrainPalette.of(field));
  });

  it('paints the beach sandy and the highest peaks snowy', () => {
    const p = TerrainPalette.of(field);
    const [r, g, b] = rgbAt(p.land, BEACH_TOP / 2);
    expect(r).toBeGreaterThan(b + 40); // warm sand
    const [sr, sg, sb] = rgbAt(p.land, 1);
    expect(Math.min(sr, sg, sb)).toBeGreaterThan(220); // snow
    const [mr, mg, mb] = rgbAt(p.land, 0.3);
    expect(mg).toBeGreaterThan(mr);
    expect(mg).toBeGreaterThan(mb); // green below the tops
  });

  it('darkens the water with depth', () => {
    const p = TerrainPalette.of(field);
    const shallow = rgbAt(p.water, 0);
    const deep = rgbAt(p.water, 1);
    expect(shallow[0] + shallow[1] + shallow[2]).toBeGreaterThan(deep[0] + deep[1] + deep[2]);
  });

  it('picks a bounded hillshade relief', () => {
    const p = TerrainPalette.of(field);
    expect(p.relief).toBeGreaterThanOrEqual(2);
    expect(p.relief).toBeLessThanOrEqual(12);
  });
});
