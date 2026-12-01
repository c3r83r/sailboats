import {
  BOARD_PATTERNS,
  BoardDesign,
  BoardSurface,
  DESIGN_CANVAS,
  PATTERN_VARIANTS,
  boardDesign,
  contrast,
  designLayers,
  hslHex,
  identityColor,
  kiteBays,
  paintDesign,
  pickBoardDesign,
} from './board-designs';

import { hueFromId } from '../shared/sim-math';

const SURFACES: readonly BoardSurface[] = ['sail', 'kite'];
const ids = (n: number, prefix = 'rider-') => Array.from({ length: n }, (_, i) => prefix + i);
/** The 3D canopy's bays (wingtips and struts at these of 32 span stations). */
const BAYS_3D = kiteBays([0, 4, 10, 16, 22, 28, 32], 32);
const BAYS_2D = kiteBays([0, 2, 4, 6, 8, 10, 12], 12);

/** An id whose design has the given pattern and variant. */
function idWith(surface: BoardSurface, pattern: string, variant: number): string {
  for (let i = 0; i < 20000; i++) {
    const d = boardDesign('find-' + i, surface);
    if (d.pattern === pattern && d.variant === variant) {
      return 'find-' + i;
    }
  }
  throw new Error(`no ${surface} ${pattern} ${variant}`);
}

/** Canvas stand-in recording fills; fails on any non-finite number. */
function fakeContext(bad: string[], fills: string[]): CanvasRenderingContext2D {
  const target: Record<string, unknown> = {};
  return new Proxy(target, {
    get(t, prop: string) {
      if (prop in t) {
        return t[prop];
      }
      if (prop === 'createLinearGradient') {
        return (...args: number[]) => {
          if (args.some((a) => !Number.isFinite(a))) {
            bad.push(`createLinearGradient(${args.join(', ')})`);
          }
          return { addColorStop: () => undefined };
        };
      }
      return (...args: unknown[]) => {
        if (prop === 'fill' || prop === 'fillRect') {
          fills.push(String(t['fillStyle']));
        }
        for (const a of args) {
          if (typeof a === 'number' && !Number.isFinite(a)) {
            bad.push(`${prop}(${args.join(', ')})`);
          }
        }
        return undefined;
      };
    },
    set(t, prop: string, value: unknown) {
      t[prop] = value;
      return true;
    },
  }) as unknown as CanvasRenderingContext2D;
}

describe('board designs', () => {
  it('gives the same design for the same id, worked out afresh or cached', () => {
    for (const surface of SURFACES) {
      for (const id of ['a', 'local:port-3:2', 'b0a7c1e2-9f', '']) {
        const a = pickBoardDesign(id, surface);
        const b = pickBoardDesign(id, surface);
        expect(b).toEqual(a);
        expect(boardDesign(id, surface)).toEqual(a);
        expect(boardDesign(id, surface)).toBe(boardDesign(id, surface)); // cheap every frame
      }
    }
  });

  it('comes in many distinct designs: every pattern and shape, every scheme, few repeats', () => {
    for (const surface of SURFACES) {
      const designs = ids(400).map((id) => boardDesign(id, surface));
      const keys = new Set(designs.map((d) => d.key));
      expect(keys.size).toBeGreaterThan(380);
      const looks = new Set(designs.map((d) => `${d.pattern}:${d.variant}:${d.scheme}`));
      expect(looks.size).toBeGreaterThan(150);
      for (const pattern of BOARD_PATTERNS) {
        for (let v = 0; v < PATTERN_VARIANTS; v++) {
          expect(designs.some((d) => d.pattern === pattern && d.variant === v)).toBe(true);
        }
      }
      expect(new Set(designs.map((d) => d.scheme)).size).toBe(12);
    }
    // Kites also vary their wingtips and tubes.
    const kites = ids(400).map((id) => boardDesign(id, 'kite'));
    expect(new Set(kites.map((d) => d.tips))).toEqual(new Set(['white', 'detail', 'none']));
    expect(new Set(kites.map((d) => d.tube)).size).toBe(2);
  });

  it("always carries the rider's identity colour (the 2D flag's) as its base or its accent", () => {
    expect(hslHex(0, 0.82, 0.56)).toBe('#eb3333'); // CSS hsl(0, 82%, 56%)
    expect(hslHex(120, 0.82, 0.56)).toBe('#33eb33');
    expect(hslHex(240, 0.82, 0.56)).toBe('#3333eb');
    for (const surface of SURFACES) {
      for (const id of [...ids(600), ...ids(60, 'local:port-12:')]) {
        const d = boardDesign(id, surface);
        expect(d.identity).toBe(identityColor(id));
        expect([0, 1]).toContain(d.colors.indexOf(d.identity));
        expect(d.colors.every((c) => /^#[0-9a-f]{6}$/.test(c))).toBe(true);
        // Base and accent stand apart.
        expect(contrast(d.colors[0], d.colors[1])).toBeGreaterThan(1.15);
      }
    }
  });

  it('keeps a rider in his colours and pattern family on either board', () => {
    for (const id of ids(100)) {
      const sail = boardDesign(id, 'sail');
      const kite = boardDesign(id, 'kite');
      expect(kite.colors).toEqual(sail.colors);
      expect(kite.pattern).toBe(sail.pattern);
      expect(sail.tips).toBe('none');
    }
  });

  it("varies a town's riders, though their ids differ in a digit only", () => {
    let distinctBases = 0;
    let distinctPatterns = 0;
    let distinctHues = 0;
    const towns = 30;
    for (let t = 0; t < towns; t++) {
      const town = ids(6, `local:port-${t}:`);
      const riders = town.map((id) => boardDesign(id, 'sail'));
      distinctBases += new Set(riders.map((d) => d.colors[0])).size;
      distinctPatterns += new Set(riders.map((d) => d.pattern)).size;
      // Identity hues all round the wheel, not a degree apart: count them in 12 sectors of 30 deg.
      distinctHues += new Set(town.map((id) => Math.floor(hueFromId(id) / 30))).size;
    }
    expect(distinctBases / towns).toBeGreaterThan(4);
    expect(distinctPatterns / towns).toBeGreaterThan(3.5);
    expect(distinctHues / towns).toBeGreaterThan(4);
  });

  it('lays out every pattern as finite polygons, gradients and dots; kite fades run across the span', () => {
    for (const surface of SURFACES) {
      const { width, height } = DESIGN_CANVAS[surface];
      for (const pattern of BOARD_PATTERNS) {
        for (let v = 0; v < PATTERN_VARIANTS; v++) {
          const d = boardDesign(idWith(surface, pattern, v), surface);
          for (const bays of surface === 'kite' ? [BAYS_3D, BAYS_2D] : [null]) {
            const layers = designLayers(d, bays);
            expect(layers.length).toBeGreaterThan(0);
            expect(designLayers(d, bays)).toBe(layers); // cached
            for (const layer of layers) {
              if (layer.kind === 'dots') {
                expect(layer.dots.length % 6).toBe(0);
                expect(layer.dots.every(Number.isFinite)).toBe(true);
                continue;
              }
              if (layer.kind === 'grad') {
                expect([layer.x0, layer.y0, layer.x1, layer.y1].every(Number.isFinite)).toBe(true);
                expect(layer.stops.length).toBeGreaterThanOrEqual(2);
                expect(d.colors).toContain(layer.color);
                if (surface === 'kite') {
                  expect(layer.y1).toBeCloseTo(layer.y0, 9);
                }
              }
              const pts = layer.pts;
              if (pts) {
                expect(pts.length % 2).toBe(0);
                expect(pts.length).toBeGreaterThanOrEqual(6);
                expect(pts.every(Number.isFinite)).toBe(true);
                // Reaches onto the surface somewhere.
                let inside = false;
                for (let i = 0; i < pts.length; i += 2) {
                  inside ||= pts[i] > -width && pts[i] < 2 * width && pts[i + 1] > -height && pts[i + 1] < 2 * height;
                }
                expect(inside).toBe(true);
              }
            }
          }
        }
      }
    }
  });

  it("puts a kite's wingtip panels on the canopy's own struts", () => {
    const d = boardDesign(idWith('kite', 'fade', 0), 'kite');
    const white = ids(2000)
      .map((id) => boardDesign(id, 'kite'))
      .find((k) => k.tips === 'white') as BoardDesign;
    for (const bays of [BAYS_3D, BAYS_2D]) {
      const tips = designLayers(white, bays).slice(-2);
      expect(tips.every((l) => l.kind === 'poly' && l.color === '#f4f6f8')).toBe(true);
      const right = tips[0].kind === 'poly' ? tips[0].pts : [];
      expect(Math.max(...right.filter((_, i) => i % 2 === 0))).toBeCloseTo(bays[1] * DESIGN_CANVAS.kite.width, 6);
    }
    expect(designLayers(d, BAYS_3D)).not.toBe(designLayers(d, BAYS_2D));
  });

  it('paints every design with finite numbers, with or without Path2D, base first', () => {
    const g = globalThis as unknown as { Path2D?: unknown };
    const had = 'Path2D' in g;
    const original = g.Path2D;
    try {
      for (const withPath2D of [false, true]) {
        if (withPath2D) {
          g.Path2D = class {
            moveTo(): void {}
            lineTo(): void {}
            bezierCurveTo(): void {}
            quadraticCurveTo(): void {}
            closePath(): void {}
          };
        } else {
          delete g.Path2D;
        }
        for (const surface of SURFACES) {
          for (const pattern of BOARD_PATTERNS) {
            for (let v = 0; v < PATTERN_VARIANTS; v++) {
              const d = boardDesign(idWith(surface, pattern, v), surface);
              const bad: string[] = [];
              const fills: string[] = [];
              expect(() => paintDesign(fakeContext(bad, fills), d, surface === 'kite' ? BAYS_3D : null)).not.toThrow();
              expect(bad).toEqual([]);
              expect(fills[0]).toBe(d.colors[0]);
              expect(fills.length).toBe(1 + designLayers(d, surface === 'kite' ? BAYS_3D : null).length);
            }
          }
        }
      }
    } finally {
      if (had) {
        g.Path2D = original;
      } else {
        delete g.Path2D;
      }
    }
  });
});
