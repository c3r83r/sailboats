import { TerrainField } from '../terrain-field';
import { LAGOON_MAX_DEPTH } from './lagoon-zones';
import { TerrainRelief } from './terrain-mesh';
import { WaveField } from './wave-field';

const METRES_PER_UNIT = 5;

/** The relief of a tiny map: only its depth profile `y(h)` is asked about. */
function relief(): TerrainRelief {
  const grid = { cols: 2, rows: 2, cell: 1, heights: btoa(String.fromCharCode(64, 64, 64, 64)) };
  return new TerrainRelief(TerrainField.fromGrid(grid) as TerrainField);
}

/** A hurricane sea: 26 game knots (65 kn on the HUD) and its 13.4 m Beaufort sea of 9.3 s. */
function hurricane(): WaveField {
  const waves = new WaveField();
  waves.setWind(90, 26);
  waves.setSea(13.4, 9.3);
  return waves;
}

describe('TerrainRelief under water', () => {
  it('keeps the shallows where the riders stand and lets the open water drop away', () => {
    const r = relief();
    // Beaches, bars and lagoon floors as they always were (a lagoon is chest-deep).
    for (const d of [0.004, 0.016, 0.06, LAGOON_MAX_DEPTH]) {
      expect(r.y(-d)).toBeCloseTo(-2.4 * Math.pow(d, 0.7), 9);
    }
    // Deeper with every step out, without a ledge or a hump.
    let prev = r.y(0);
    for (let d = 0.002; d <= 1; d += 0.002) {
      const y = r.y(-d);
      expect(y).toBeLessThan(prev);
      expect(prev - y).toBeLessThan(0.1); // no cliff between two steps
      prev = y;
    }
    // The median depth of a large lake (~0.16) is some 12 m now (it was 3.3 m),
    // the open sea of a mega / giga lake 27 m (was 12 m).
    expect(-r.y(-0.16) * METRES_PER_UNIT).toBeGreaterThan(10);
    expect(-r.y(-1) * METRES_PER_UNIT).toBeGreaterThan(25);
  });

  it('gives a hurricane sea room to stand up in open water and still breaks it near the beach', () => {
    const r = relief();
    const waves = hurricane();
    const crestToTrough = (d: number): number =>
      2 * waves.amplitude * waves.amplitudeFactor(-r.y(-d)) * METRES_PER_UNIT;
    const open = 2 * waves.amplitude * METRES_PER_UNIT;
    expect(open).toBeGreaterThan(12);
    // A large lake's typical water: huge waves (they broke at ~2.7 m over the old 3.3 m bottom).
    expect(crestToTrough(0.16)).toBeGreaterThan(8);
    // Deeper water carries the whole sea.
    expect(crestToTrough(0.3)).toBeGreaterThanOrEqual(open * 0.99);
    expect(crestToTrough(1)).toBeGreaterThanOrEqual(open * 0.99);
    // Close in to a beach the depth still takes them down.
    expect(crestToTrough(0.03)).toBeLessThan(1.5);
    expect(crestToTrough(0.01)).toBeLessThan(0.6);
  });
});
