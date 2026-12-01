import { Rgb } from '../terrain-palette';
import { LAGOON_MAX_DEPTH, lagoonWaterRgb, lagoonWeight } from './terrain-raster';

describe('lagoon water', () => {
  it('only touches shallow water inside a lagoon', () => {
    expect(lagoonWeight(1, 5, 0.02)).toBe(1); // inside, knee-deep
    expect(lagoonWeight(6, 5, 0.02)).toBe(0); // outside the circle
    expect(lagoonWeight(1, 5, 0)).toBe(0); // land / sea level
    expect(lagoonWeight(1, 5, -0.01)).toBe(0);
    expect(lagoonWeight(1, 5, LAGOON_MAX_DEPTH)).toBe(0); // open water depth
    expect(lagoonWeight(1, 5, 0.3)).toBe(0);
    expect(lagoonWeight(1, 0, 0.02)).toBe(0); // malformed radius
    expect(lagoonWeight(NaN, 5, 0.02)).toBe(0);
  });

  it('fades out at the rim and toward deeper water', () => {
    const atRim = lagoonWeight(4.9, 5, 0.02);
    expect(atRim).toBeGreaterThan(0);
    expect(atRim).toBeLessThan(0.2);
    expect(lagoonWeight(1, 5, 0.06)).toBe(1); // the middle of the basin is still lagoon
    const deeper = lagoonWeight(1, 5, 0.078);
    expect(deeper).toBeGreaterThan(0);
    expect(deeper).toBeLessThan(1);
  });

  it('is pale sand-turquoise at the edge and clear turquoise in the middle', () => {
    const shallow: Rgb = [0, 0, 0];
    const deep: Rgb = [0, 0, 0];
    lagoonWaterRgb(0.008, 0.5, shallow);
    lagoonWaterRgb(0.06, 0.5, deep);
    for (const c of [shallow, deep]) {
      expect(c[1]).toBeGreaterThan(c[0]); // turquoise: green over red
      expect(c[2]).toBeGreaterThan(c[0]);
      for (const v of c) {
        expect(Number.isFinite(v)).toBe(true);
      }
    }
    // Shallower = lighter (sand showing through).
    expect(shallow[0] + shallow[1] + shallow[2]).toBeGreaterThan(deep[0] + deep[1] + deep[2]);
    // Ripples vary the brightness a little, never wildly.
    const a: Rgb = [0, 0, 0];
    const b: Rgb = [0, 0, 0];
    lagoonWaterRgb(0.02, 0, a);
    lagoonWaterRgb(0.02, 1, b);
    expect(b[1]).toBeGreaterThan(a[1]);
    expect(b[1] / a[1]).toBeLessThan(1.1);
  });
});
