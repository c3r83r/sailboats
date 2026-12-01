import { TerrainField } from '../terrain-field';
import { Rgb } from '../terrain-palette';
import { syntheticGrid } from '../terrain-test-utils';
import {
  LAGOON_MAX_DEPTH,
  MAX_CACHED_TILE_PIXELS,
  MAX_PIXELS,
  MAX_VISIBLE_TILE_PIXELS,
  TerrainRaster,
  lagoonWaterRgb,
  lagoonWeight,
} from './terrain-raster';
import { WorldView2D } from './world-features-2d';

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

/**
 * The raster itself, on jsdom: no real canvas, so ImageData is a plain buffer
 * and the 2D context records what is drawn. The pixels are still computed.
 */
describe('TerrainRaster', () => {
  const drawn: { w: number; h: number }[] = [];
  const DPR = 2;

  beforeAll(() => {
    if (typeof (globalThis as { ImageData?: unknown }).ImageData === 'undefined') {
      (globalThis as { ImageData?: unknown }).ImageData = class {
        readonly data: Uint8ClampedArray;
        constructor(
          readonly width: number,
          readonly height: number,
        ) {
          this.data = new Uint8ClampedArray(width * height * 4);
        }
      };
    }
    const ctx = {
      putImageData: () => undefined,
      drawImage: (img: HTMLCanvasElement) => drawn.push({ w: img.width, h: img.height }),
      getTransform: () => ({ a: DPR }),
    };
    jest.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue(ctx as unknown as CanvasRenderingContext2D);
  });

  const ctx = () => document.createElement('canvas').getContext('2d') as CanvasRenderingContext2D;

  /** A 1100 x 620 CSS-pixel view centred on (cx, cy), `ppu` CSS pixels per world unit. */
  const view = (cx: number, cy: number, ppu: number): WorldView2D => ({
    ox: 550 - cx * ppu,
    oy: 310 - cy * ppu,
    ppu,
    width: 1100,
    height: 620,
    zoom: ppu / (1100 / 28),
    time: 0,
    shadowX: 0.62,
    shadowY: 0.78,
  });

  const build = (raster: TerrainRaster) => {
    for (let i = 0; i < 10_000 && !raster.step(50); i++) {
      // time-sliced, as in the render loop
    }
  };

  it('keeps one whole-lake image for a LARGE lake, as before', () => {
    const field = TerrainField.fromGrid(syntheticGrid(280, 157.5, 280 / 220, [{ cx: 140, cy: 80, radius: 30 }])) as TerrainField;
    const raster = new TerrainRaster(field, 0.62, 0.78);
    expect(raster.pxPerUnit).toBeCloseTo(Math.sqrt(MAX_PIXELS / (field.width * field.height)), 9);
    expect(raster.pxPerUnit).toBeGreaterThan(7);
    expect(raster.detailLevels).toHaveLength(0);
    build(raster);
    expect(raster.done).toBe(true);
    drawn.length = 0;
    raster.draw(ctx(), 'water', view(140, 80, 39));
    raster.draw(ctx(), 'land', view(140, 80, 39));
    expect(drawn).toHaveLength(2); // the whole-lake image only, no tiles
    expect(raster.tileCount).toBe(0);
    raster.dispose();
  });

  it('stays within its pixel budgets on a GIGA lake, building detail only around the view', () => {
    const cell = 4.2;
    const field = TerrainField.fromGrid(
      syntheticGrid(2520, 1417.5, cell, [
        { cx: 420, cy: 350, radius: 130 },
        { cx: 1260, cy: 900, radius: 150 },
        { cx: 2100, cy: 400, radius: 120 },
      ]),
    ) as TerrainField;
    expect(field.cols).toBe(601);
    const raster = new TerrainRaster(field, 0.62, 0.78);
    // The whole-lake image stays at the budget of every other lake.
    expect(raster.pixelWidth * raster.pixelHeight).toBeLessThanOrEqual(MAX_PIXELS * 1.01);
    expect(raster.pxPerUnit).toBeLessThan(1);
    expect(raster.detailLevels.length).toBeGreaterThan(0);
    const t0 = performance.now();
    build(raster);
    const ms = performance.now() - t0;
    expect(raster.done).toBe(true);
    expect(ms).toBeLessThan(20_000); // one-off, time-sliced (a few hundred ms in a browser)

    // The whole lake in view: the whole-lake image alone.
    raster.draw(ctx(), 'water', view(1260, 709, 1100 / 2520));
    expect(raster.done).toBe(true);
    expect(raster.tileCount).toBe(0);

    // Zoomed in on the island: a few detail tiles, then nothing more to build.
    raster.draw(ctx(), 'water', view(1260, 900, 39));
    expect(raster.done).toBe(false);
    build(raster);
    drawn.length = 0;
    raster.draw(ctx(), 'water', view(1260, 900, 39));
    expect(drawn.length).toBeGreaterThan(1); // whole-lake image + sharp tiles over it
    expect(raster.done).toBe(true);
    expect(raster.tilePixels).toBeGreaterThan(0);
    expect(raster.tilePixels).toBeLessThanOrEqual(MAX_VISIBLE_TILE_PIXELS);

    // Jumping across the whole lake: tiles come and go, memory stays bounded.
    let peak = 0;
    for (let x = 200; x < 2520; x += 420) {
      const y = 700 + 450 * Math.sin(x / 400);
      raster.draw(ctx(), 'water', view(x, y, 12));
      raster.draw(ctx(), 'land', view(x, y, 12));
      build(raster);
      peak = Math.max(peak, raster.tilePixels);
    }
    expect(raster.tilesBuilt * 256 * 256).toBeGreaterThan(MAX_CACHED_TILE_PIXELS); // more than fit: some were dropped
    expect(peak).toBeLessThanOrEqual(MAX_CACHED_TILE_PIXELS);
    raster.dispose();
    expect(raster.tileCount).toBe(0);
  });
});
