import { VesselClass } from '../../../../store/simulation/simulation.models';
import { drawFoilUnder2D } from './foils-2d';
import { Vessels2D, createJumpLift2D, createVesselFrame2D, jumpLift2D, vesselLayout2D } from './vessels-2d';

const FOILS: VesselClass[] = ['windfoil', 'kitefoil', 'wingfoil', 'moth', 'foilcat', 'foiltri'];

/** Records canvas calls (name and numbers) and flags non-finite numbers or negative radii. */
function context(log: string[], bad: string[]): CanvasRenderingContext2D {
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
        log.push(prop);
        for (const a of args) {
          if (typeof a === 'number' && !Number.isFinite(a)) {
            bad.push(`${prop}(${args.join(', ')})`);
          }
        }
        const radii = prop === 'arc' ? [args[2]] : prop === 'ellipse' ? [args[2], args[3]] : [];
        if (radii.some((r) => typeof r === 'number' && r < 0)) {
          bad.push(`${prop} negative radius`);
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

describe('foiling craft in 2D', () => {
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

  it('draws every foil craft in every state with finite geometry', () => {
    const log: string[] = [];
    const bad: string[] = [];
    const ctx = context(log, bad);
    const renderer = new Vessels2D();
    const f = createVesselFrame2D();
    f.dt = 0.016;
    let n = 0;
    for (const vessel of FOILS) {
      for (const mode of ['sailing', 'luffing', 'rigDown', 'capsized', 'sunk', 'walking'] as const) {
        for (const wind of [0, 1.2, Math.PI, -2.4]) {
          f.key = `${vessel}-${n++}`;
          f.vessel = vessel;
          f.windAngleLocal = wind;
          f.leewardSign = Math.sin(wind) < 0 ? -1 : 1;
          f.main = { deploy: 1, sheet: (n % 5) / 4, side: 0 };
          f.jib = { deploy: 1, sheet: 0.5, side: 0 };
          f.mainState = mode === 'luffing' ? 'luff' : 'trim';
          f.jibState = f.mainState;
          f.rigDown = mode === 'rigDown';
          f.capsized = mode === 'capsized';
          f.sunk = mode === 'sunk';
          f.walking = mode === 'walking';
          f.sailsDown = f.capsized || f.sunk;
          f.heel = ((n % 5) - 2) * 0.3;
          f.speed = (n * 1.3) % 9;
          f.pumping = n % 2 === 0;
          f.isPlayer = n % 3 === 0;
          f.kiteAngle = 30;
          f.kiteElevation = 35;
          f.phase = n * 0.41;
          expect(() => renderer.draw(ctx, f)).not.toThrow();
        }
      }
      expect(() => drawFoilUnder2D(ctx, vessel, 3, -2)).not.toThrow();
      expect(vesselLayout2D(vessel)).not.toBe(vesselLayout2D('sloop'));
    }
    expect(bad).toEqual([]);
  });

  it('shows the foil through the water under a lifted hull: wings and the struts up to it', () => {
    const log: string[] = [];
    const bad: string[] = [];
    drawFoilUnder2D(context(log, bad), 'windfoil', 2, 1);
    expect(log.filter((c) => c === 'ellipse')).toHaveLength(2); // front wing and stabiliser
    expect(log).toContain('stroke');
    const tri: string[] = [];
    drawFoilUnder2D(context(tri, bad), 'foiltri', 2, 1);
    expect(tri.filter((c) => c === 'ellipse')).toHaveLength(5);
    const none: string[] = [];
    drawFoilUnder2D(context(none, bad), 'windsurf', 2, 1);
    expect(none).toEqual([]);
    expect(bad).toEqual([]);
  });

  it('lifts a craft flying at its ride height toward the sun, a little bigger, its shadow left behind', () => {
    const lift = jumpLift2D(1.0, -0.6, -0.8, createJumpLift2D());
    expect(Math.hypot(lift.dx, lift.dy)).toBeGreaterThan(0.1);
    expect(lift.scale).toBeGreaterThan(1);
    expect(lift.shadowScale).toBeLessThan(1);
  });

  it('draws the wingfoil with a wing instead of the windsurf sail', () => {
    const frame = (vessel: VesselClass) => {
      const f = createVesselFrame2D();
      f.key = 'k-' + vessel;
      f.vessel = vessel;
      f.windAngleLocal = Math.PI / 2;
      f.leewardSign = 1;
      f.main = { deploy: 1, sheet: 0.6, side: 0 };
      f.mainState = 'trim';
      f.rigDown = false;
      f.dt = 0.016;
      return f;
    };
    const wind: string[] = [];
    const wing: string[] = [];
    const bad: string[] = [];
    new Vessels2D().draw(context(wind, bad), frame('windfoil'));
    new Vessels2D().draw(context(wing, bad), frame('wingfoil'));
    // The windsurf sail is printed with the rider's design (clipped); the wing is a plain canopy.
    expect(wind).toContain('clip');
    expect(wing).not.toContain('clip');
    expect(bad).toEqual([]);
  });
});
