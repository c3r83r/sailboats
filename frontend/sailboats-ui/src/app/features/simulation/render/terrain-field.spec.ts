import { TerrainField, byteToHeight, decodeBase64Bytes, terrainWindFactor } from './terrain-field';
import { syntheticGrid } from './terrain-test-utils';

describe('terrain field', () => {
  const grid = syntheticGrid(30, 20, 0.25, [{ cx: 15, cy: 10, radius: 6 }]);

  it('decodes base64 bytes', () => {
    expect(Array.from(decodeBase64Bytes(btoa(String.fromCharCode(0, 128, 255))))).toEqual([0, 128, 255]);
  });

  it('maps bytes to heights around sea level', () => {
    expect(byteToHeight(128)).toBe(0);
    expect(byteToHeight(255)).toBe(1);
    expect(byteToHeight(0)).toBe(-1); // clamped
    expect(byteToHeight(192)).toBeCloseTo(64 / 127, 6);
  });

  it('decodes a grid and samples it bilinearly', () => {
    const field = TerrainField.fromGrid(grid);
    expect(field).not.toBeNull();
    const f = field as TerrainField;
    expect(f.cols).toBe(121);
    expect(f.rows).toBe(81);
    expect(f.width).toBeCloseTo(30, 9);
    expect(f.heightAt(15, 10)).toBeCloseTo(1, 2); // island peak
    expect(f.heightAt(15, 10 - 3)).toBeCloseTo(0.5, 1); // halfway up the slope
    expect(f.heightAt(1, 1)).toBeLessThan(0); // open water
    // Between two nodes the sample is the average of both.
    const mid = f.heightAt(15 + 0.125, 7);
    expect(mid).toBeCloseTo((f.node(60, 28) + f.node(61, 28)) / 2, 6);
  });

  it('treats everything outside the grid as deep water', () => {
    const f = TerrainField.fromGrid(grid) as TerrainField;
    expect(f.heightAt(-1, 5)).toBe(-1);
    expect(f.heightAt(5, 25)).toBe(-1);
    expect(f.heightAt(Number.NaN, 5)).toBe(-1);
    expect(f.isLand(15, 10)).toBe(true);
    expect(f.isLand(2, 2)).toBe(false);
  });

  it('caches the decode per grid object', () => {
    expect(TerrainField.fromGrid(grid)).toBe(TerrainField.fromGrid(grid));
  });

  it('rejects malformed grids', () => {
    expect(TerrainField.fromGrid(null)).toBeNull();
    expect(TerrainField.fromGrid({ cols: 3, rows: 3, cell: 1, heights: btoa('abc') })).toBeNull(); // 3 bytes, 9 expected
    expect(TerrainField.fromGrid({ cols: 2, rows: 2, cell: 0, heights: btoa('abcd') })).toBeNull();
    expect(TerrainField.fromGrid({ cols: 2, rows: 2, cell: 1, heights: '%%%' })).toBeNull();
  });

  it('measures the distance to land along a ray', () => {
    const f = TerrainField.fromGrid(grid) as TerrainField;
    const d = f.distanceToLand(2, 10, 1, 0, 30); // coast at x = 9
    expect(d).toBeGreaterThan(6.5);
    expect(d).toBeLessThan(7.5);
    expect(f.distanceToLand(2, 2, -1, 0, 5)).toBe(5);
  });

  describe('wind factor', () => {
    const f = TerrainField.fromGrid(grid) as TerrainField;

    it('blocks the wind over land', () => {
      expect(terrainWindFactor(f, 15, 10, 1, 0)).toBeCloseTo(0.12, 6);
    });

    it('is undisturbed upwind of the island', () => {
      expect(terrainWindFactor(f, 4, 10, 1, 0)).toBe(1);
    });

    it('is shaded just downwind of the island', () => {
      const lee = terrainWindFactor(f, 22, 10, 1, 0); // wind blows toward +x
      expect(lee).toBeLessThan(0.7);
      const further = terrainWindFactor(f, 27, 10, 1, 0);
      expect(further).toBeGreaterThan(lee);
    });
  });
});
