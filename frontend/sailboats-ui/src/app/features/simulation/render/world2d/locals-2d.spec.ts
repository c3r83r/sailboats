import { beachLifeFor } from '../locals/beach-life';
import { OPEN_LAKE, THREE_TOWN_LAKE, THREE_TOWN_PORTS, testMap } from '../locals/beach-test-utils';
import { Locals2D } from './locals-2d';
import { Vessels2D, createVesselFrame2D } from './vessels-2d';
import { WorldView2D } from './world-features-2d';

/**
 * Canvas stand-in that counts the calls and fails on any non-finite number
 * (NaN geometry) or a negative arc / ellipse radius (a real canvas throws).
 */
function fakeContext(bad: string[], calls: { n: number }): CanvasRenderingContext2D {
  const gradient = { addColorStop: () => undefined };
  return new Proxy({} as Record<string, unknown>, {
    get(t, prop: string) {
      if (prop in t) {
        return t[prop];
      }
      if (prop === 'createLinearGradient' || prop === 'createRadialGradient') {
        return () => gradient;
      }
      return (...args: unknown[]) => {
        calls.n++;
        for (const a of args) {
          if (typeof a === 'number' && !Number.isFinite(a)) {
            bad.push(`${prop}(${args.join(', ')})`);
          }
        }
        const radii = prop === 'arc' ? [args[2]] : prop === 'ellipse' ? [args[2], args[3]] : [];
        if (radii.some((r) => typeof r === 'number' && r < 0)) {
          bad.push(`${prop}(${args.join(', ')}) negative radius`);
        }
        return undefined;
      };
    },
    set(t, prop: string, value: unknown) {
      if (typeof value === 'number' && !Number.isFinite(value)) {
        bad.push(`${prop} = ${value}`);
      }
      t[prop] = value;
      return true;
    },
  }) as unknown as CanvasRenderingContext2D;
}

/** The whole 60 x 40 test lake on a 1200 x 800 canvas. */
function lakeView(): WorldView2D {
  return { ox: 0, oy: 0, ppu: 20, width: 1200, height: 800, zoom: 1, time: 0, shadowX: 0.62, shadowY: 0.78 };
}

describe('Locals2D', () => {
  const g = globalThis as unknown as { Path2D?: unknown };
  const hadPath2D = 'Path2D' in g;
  const originalPath2D = g.Path2D;

  beforeAll(() => {
    g.Path2D = class {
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

  it('draws the riders out on the water with finite geometry, and nothing without a map', () => {
    const bad: string[] = [];
    const calls = { n: 0 };
    const ctx = fakeContext(bad, calls);
    const clock = { now: 50 };
    const locals = new Locals2D(() => clock.now);
    const view = lakeView();
    locals.draw(ctx, view, null, [], 30, 8, 1, 0.5);
    expect(locals.drawnCount).toBe(0);
    expect(calls.n).toBe(0);
    const map = testMap(THREE_TOWN_LAKE, THREE_TOWN_PORTS);
    beachLifeFor(map)?.planAll(); // (the app works the lake out over its first frames)
    for (let i = 0; i < 40; i++) {
      clock.now += 1 / 30;
      view.time = clock.now;
      locals.draw(ctx, view, map, [{ x: 30, y: 30, heading: 0, speed: 1 }], 30, 8, 1, 0.5);
    }
    const riders = beachLifeFor(map)?.riders ?? [];
    expect(riders.length).toBeGreaterThan(5);
    expect(locals.drawnCount).toBe(riders.length); // joined while windy: all out, all in view
    expect(calls.n).toBeGreaterThan(riders.length * 20);
    expect(bad).toEqual([]);
  });

  it('draws only what is inside the view', () => {
    const bad: string[] = [];
    const calls = { n: 0 };
    const ctx = fakeContext(bad, calls);
    const clock = { now: 0 };
    const locals = new Locals2D(() => clock.now);
    const map = testMap(OPEN_LAKE);
    beachLifeFor(map)?.planAll();
    // Zoomed in on the far corner of the lake, away from the town's riding area.
    const view: WorldView2D = { ...lakeView(), ox: -55 * 40, oy: -2 * 40, ppu: 40, width: 200, height: 120 };
    clock.now += 0.1;
    locals.draw(ctx, view, map, [], 30, 8, 1, 0.5);
    expect(beachLifeFor(map)?.riders.length).toBeGreaterThan(0);
    expect(beachLifeFor(map)?.riders.every((r) => r.visible)).toBe(true);
    expect(locals.drawnCount).toBe(0);
    expect(calls.n).toBe(0);
  });

  it('draws every stage of the day: walkers carrying boards, rigging, riding, jumping, coming in', () => {
    const bad: string[] = [];
    const calls = { n: 0 };
    const ctx = fakeContext(bad, calls);
    const clock = { now: 0 };
    const locals = new Locals2D(() => clock.now);
    const map = testMap(OPEN_LAKE);
    const view = lakeView();
    const seen = new Set<string>();
    let stowedDrawn = false;
    let last = '';
    // Planned up front (the app works it out over its first frames): everyone starts at home in the calm,
    // however fast this machine plans.
    beachLifeFor(map)?.planAll();
    locals.draw(ctx, view, map, [], 30, 1, 1, 0.6);
    const life = beachLifeFor(map);
    const riders = life?.riders ?? [];
    // The life runs at 10 Hz on the shared clock; the view draws whenever someone changes what
    // he is doing and every 10 s (the same clock: drawing does not step the life twice).
    for (let i = 0; i < 18 * 60 * 10; i++) {
      clock.now += 0.1;
      const wind = i < 12 * 60 * 10 ? 8 : 1;
      life?.update(clock.now, { windDirection: 30, windStrength: wind, waveHeight: 0.6 }, []);
      const now = riders.map((r) => r.state).join();
      if (now !== last || i % 100 === 0 || riders.some((r) => r.airborne)) {
        last = now;
        view.time = clock.now;
        locals.draw(ctx, view, map, [], 30, wind, 1, 0.6);
        for (const r of riders) {
          seen.add(r.state);
          stowedDrawn ||= r.stowed && r.visible;
        }
      }
    }
    expect([...seen].sort()).toEqual(
      expect.arrayContaining(['walkOut', 'rig', 'launch', 'ride', 'comeIn', 'wadeIn', 'derig', 'walkHome', 'home']),
    );
    expect(stowedDrawn).toBe(true);
    expect(locals.drawnCount).toBe(0); // all home again: nothing to draw
    expect(bad).toEqual([]);
  });

  it('a board carried to the house is drawn without its rig or kite', () => {
    const count = (vessel: 'windsurf' | 'kite', stowed: boolean): number => {
      const calls = { n: 0 };
      const ctx = fakeContext([], calls);
      const f = createVesselFrame2D();
      Object.assign(f, { key: `${vessel}-${stowed}`, vessel, walking: true, ashore: true, speed: 0.26, rigDown: true, kiteUp: false, stowed, windAngleLocal: 1.2, kiteAngle: 80, kiteElevation: 10 });
      f.main = { deploy: 0, sheet: 0.5, side: 0 };
      f.mainState = 'down';
      new Vessels2D().draw(ctx, f);
      return calls.n;
    };
    for (const vessel of ['windsurf', 'kite'] as const) {
      expect(count(vessel, true)).toBeLessThan(count(vessel, false));
      expect(count(vessel, true)).toBeGreaterThan(5); // the board and the rider are still there
    }
  });
});
