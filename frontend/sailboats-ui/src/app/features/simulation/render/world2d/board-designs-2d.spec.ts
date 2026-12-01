import { BOARD_PATTERNS, BoardSurface, PATTERN_VARIANTS, boardDesign } from '../board-designs';
import { drawSailDesign } from './board-designs-2d';
import { VesselFrame2D, Vessels2D, createVesselFrame2D } from './vessels-2d';

/** An id whose design has the given pattern and variant. */
function idWith(surface: BoardSurface, pattern: string, variant: number): string {
  for (let i = 0; i < 20000; i++) {
    const d = boardDesign('d2-' + i, surface);
    if (d.pattern === pattern && d.variant === variant) {
      return 'd2-' + i;
    }
  }
  throw new Error(`no ${surface} ${pattern} ${variant}`);
}

interface Log {
  calls: string[];
  bad: string[];
  gradients: number;
}

/**
 * Canvas stand-in: logs every call and property write, counts gradients and
 * fails on any non-finite number or negative arc / ellipse radius (a real
 * canvas throws on those).
 */
function fakeContext(log: Log): CanvasRenderingContext2D {
  const gradient = { addColorStop: () => undefined };
  const target: Record<string, unknown> = {};
  return new Proxy(target, {
    get(t, prop: string) {
      if (prop in t) {
        return t[prop];
      }
      if (prop === 'createLinearGradient' || prop === 'createRadialGradient') {
        return (...args: number[]) => {
          log.gradients++;
          if (args.some((a) => !Number.isFinite(a))) {
            log.bad.push(`${prop}(${args.join(', ')})`);
          }
          return gradient;
        };
      }
      return (...args: unknown[]) => {
        log.calls.push(`${prop}(${args.map((a) => (typeof a === 'object' ? 'obj' : String(a))).join(',')})`);
        for (const a of args) {
          if (typeof a === 'number' && !Number.isFinite(a)) {
            log.bad.push(`${prop}(${args.join(', ')})`);
          }
        }
        const radii = prop === 'arc' ? [args[2]] : prop === 'ellipse' ? [args[2], args[3]] : [];
        if (radii.some((r) => typeof r === 'number' && r < 0)) {
          log.bad.push(`${prop}(${args.join(', ')}) negative radius`);
        }
        return undefined;
      };
    },
    set(t, prop: string, value: unknown) {
      log.calls.push(`${prop}=${typeof value === 'object' ? 'obj' : String(value)}`);
      if (typeof value === 'number' && !Number.isFinite(value)) {
        log.bad.push(`${prop} = ${value}`);
      }
      t[prop] = value;
      return true;
    },
  }) as unknown as CanvasRenderingContext2D;
}

const newLog = (): Log => ({ calls: [], bad: [], gradients: 0 });

/** A board riding along: planing on a beam reach, the kite placed by the server. */
function riding(f: VesselFrame2D, vessel: 'windsurf' | 'kite', key: string): VesselFrame2D {
  Object.assign(f, {
    key,
    vessel,
    windAngleLocal: Math.PI / 2,
    leewardSign: 1,
    heel: 0.4,
    main: { deploy: 1, sheet: 0.8, side: 0 },
    mainState: 'trim',
    rigDown: false,
    kiteUp: true,
    planing: true,
    speed: 5,
    kiteAngle: 20,
    kiteElevation: 30,
    kiteHeading: 60,
    scale: 2,
    dt: 1 / 60,
  });
  return f;
}

describe('board designs in 2D', () => {
  const g = globalThis as unknown as { Path2D?: unknown };
  const hadPath2D = 'Path2D' in g;
  const originalPath2D = g.Path2D;
  let paths = 0;

  beforeAll(() => {
    g.Path2D = class {
      constructor() {
        paths++;
      }
      moveTo(): void {}
      lineTo(): void {}
      bezierCurveTo(): void {}
      quadraticCurveTo(): void {}
      closePath(): void {}
    };
  });

  afterAll(() => {
    if (hadPath2D) {
      g.Path2D = originalPath2D;
    } else {
      delete g.Path2D;
    }
  });

  it('draws every pattern on the sail and the kite, in every state, with finite numbers', () => {
    const renderer = new Vessels2D();
    const log = newLog();
    const ctx = fakeContext(log);
    for (const vessel of ['windsurf', 'kite'] as const) {
      const surface: BoardSurface = vessel === 'windsurf' ? 'sail' : 'kite';
      for (const pattern of BOARD_PATTERNS) {
        for (let v = 0; v < PATTERN_VARIANTS; v++) {
          const f = riding(createVesselFrame2D(), vessel, idWith(surface, pattern, v));
          const states: ((f: VesselFrame2D) => void)[] = [
            () => undefined,
            (s) => Object.assign(s, { planing: false, heel: 0.1 }),
            (s) => Object.assign(s, { mainState: 'luff', heel: 0 }),
            (s) => Object.assign(s, { rigDown: true, kiteUp: false, planing: false }),
            (s) => Object.assign(s, { capsized: true, sailsDown: true, heel: 2.4 }),
            (s) => Object.assign(s, { capsized: false, sailsDown: false, walking: true, ashore: true, rigDown: true, kiteUp: false }),
            (s) => Object.assign(s, { walking: false, ashore: false, rigDown: false, kiteUp: true, kiteElevation: 90, kiteHeading: 0 }),
            (s) => Object.assign(s, { kiteElevation: 0, kiteAngle: 80, kiteHeading: 180, scale: 0.05 }),
            (s) => Object.assign(s, { kiteAngle: NaN, kiteElevation: NaN, kiteHeading: NaN, scale: 8 }),
          ];
          for (const state of states) {
            state(f);
            for (let i = 0; i < 4; i++) {
              f.phase = i * 0.3;
              expect(() => renderer.draw(ctx, f)).not.toThrow();
            }
          }
        }
      }
    }
    expect(log.bad).toEqual([]);
  });

  it("paints the rider's design: its base colour and its identity colour, the sail in the sail's own frame", () => {
    for (const vessel of ['windsurf', 'kite'] as const) {
      const surface: BoardSurface = vessel === 'windsurf' ? 'sail' : 'kite';
      for (const pattern of BOARD_PATTERNS) {
        const id = idWith(surface, pattern, 1);
        const design = boardDesign(id, surface);
        const log = newLog();
        const renderer = new Vessels2D();
        const f = riding(createVesselFrame2D(), vessel, id);
        for (let i = 0; i < 3; i++) {
          renderer.draw(fakeContext(log), f);
        }
        expect(log.calls).toContain(`fillStyle=${design.colors[0]}`);
        // The identity colour is the base or the accent: on the cloth either way (gradients aside).
        const painted = log.calls.includes(`fillStyle=${design.identity}`) || log.gradients > 0;
        expect(painted).toBe(true);
        if (vessel === 'windsurf') {
          expect(log.calls.some((c) => c.startsWith('transform('))).toBe(true);
        }
        expect(log.bad).toEqual([]);
      }
    }
  });

  it('leaves the design out on a sail seen edge-on and on a kite too small to show it', () => {
    const log = newLog();
    const ctx = fakeContext(log);
    const design = boardDesign(idWith('sail', 'stripes', 0), 'sail');
    // Mast straight up: from above the sail is a line (foot = tip).
    expect(drawSailDesign(ctx, design, 1, 0, -12, 2, 1, 0, 2)).toBe(false);
    // A few pixels on screen.
    expect(drawSailDesign(ctx, design, 1, 0, -12, 2, 1, 8, 0.1)).toBe(false);
    expect(log.calls).toEqual([]);
    expect(drawSailDesign(ctx, design, 1, 0, -12, 2, 1, 8, 2)).toBe(true);
    expect(log.calls).toContain('clip()');
    expect(log.calls.filter((c) => c.startsWith('transform(')).length).toBe(1);

    const k = riding(createVesselFrame2D(), 'kite', idWith('kite', 'stripes', 0));
    const fills = (scale: number) => {
      const l = newLog();
      k.scale = scale;
      new Vessels2D().draw(fakeContext(l), k);
      expect(l.bad).toEqual([]);
      return l.calls.filter((c) => c === 'fill()').length;
    };
    expect(fills(0.02)).toBeLessThan(fills(3));
  });

  it("builds a design's paths and gradients once: nothing new per frame", () => {
    const fade = idWith('kite', 'fade', 1);
    const sailFade = idWith('sail', 'fade', 1);
    const dots = idWith('sail', 'dots', 0);
    const renderer = new Vessels2D();
    const log = newLog();
    const ctx = fakeContext(log);
    const frames: VesselFrame2D[] = [
      riding(createVesselFrame2D(), 'kite', fade),
      riding(createVesselFrame2D(), 'windsurf', sailFade),
      riding(createVesselFrame2D(), 'windsurf', dots),
    ];
    for (const f of frames) {
      renderer.draw(ctx, f);
    }
    const gradients = log.gradients;
    const built = paths;
    expect(gradients).toBeGreaterThan(0);
    for (let i = 0; i < 30; i++) {
      for (const f of frames) {
        f.phase = i * 0.1;
        renderer.draw(ctx, f);
      }
    }
    expect(log.gradients).toBe(gradients);
    expect(paths).toBe(built);
    expect(log.bad).toEqual([]);
  });
});
