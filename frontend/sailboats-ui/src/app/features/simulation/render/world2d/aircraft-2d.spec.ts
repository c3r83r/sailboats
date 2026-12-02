import { Airfield } from '../../../../store/simulation/simulation.models';
import { AircraftKind, VESSELS, VESSEL_ORDER } from '../../vessels/vessel-catalog';
import { AircraftFrame2D, aircraftExtent2D, airLift2D, createAircraftFrame2D, drawAircraft2D, drawAircraftShadow2D } from './aircraft-2d';
import { drawAirfields } from './airfields-2d';
import { SPRITE_UNITS_PER_WORLD_UNIT, createJumpLift2D, jumpLift2D, vesselLayout2D } from './vessels-2d';
import { WorldView2D } from './world-features-2d';

const KINDS = VESSEL_ORDER.filter((id) => !!VESSELS[id].air) as AircraftKind[];

/** A canvas that records every call and flags non-finite numbers and negative radii. */
function fakeContext(calls: string[], bad: string[]): CanvasRenderingContext2D {
  const target: Record<string, unknown> = { globalAlpha: 1 };
  return new Proxy(target, {
    get(t, prop: string) {
      if (prop in t) {
        return t[prop];
      }
      if (prop === 'createLinearGradient' || prop === 'createRadialGradient') {
        return () => ({ addColorStop: () => undefined });
      }
      return (...args: unknown[]) => {
        calls.push(prop);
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

function view(ppu = 20): WorldView2D {
  return { ox: 0, oy: 0, ppu, width: 800, height: 600, zoom: 1, time: 1.5, shadowX: 0.6, shadowY: 0.8 };
}

describe('aircraft in 2D', () => {
  it('draws every aircraft in every state with finite numbers', () => {
    for (const kind of KINDS) {
      const states: Partial<AircraftFrame2D>[] = [
        { flying: true, power: 1, wing: 1 },
        { flying: false, power: 0, wing: 0, afloat: true },
        { flying: false, power: 0.4, wing: 0.5 },
        { flying: false, sunk: true },
        { flying: true, power: Number.NaN, wing: Number.NaN, bank: Number.NaN },
      ];
      for (const state of states) {
        const calls: string[] = [];
        const bad: string[] = [];
        const f: AircraftFrame2D = { ...createAircraftFrame2D(), kind, time: 2.3, bank: 25, ...state };
        f.power = Number.isFinite(f.power) ? f.power : 0;
        f.wing = Number.isFinite(f.wing) ? f.wing : 0;
        f.bank = Number.isFinite(f.bank) ? f.bank : 0;
        drawAircraft2D(fakeContext(calls, bad), f);
        drawAircraftShadow2D(fakeContext(calls, bad), kind, 0.25);
        expect(bad).toEqual([]);
        expect(calls.length).toBeGreaterThan(5);
      }
    }
  });

  it('lifts a craft toward the sun and leaves a smaller, fainter shadow the higher it flies', () => {
    const low = airLift2D(5, -0.6, -0.8, createJumpLift2D());
    const high = airLift2D(120, -0.6, -0.8, createJumpLift2D());
    expect(Math.hypot(high.dx, high.dy)).toBeGreaterThan(Math.hypot(low.dx, low.dy) * 10);
    expect(high.dx).toBeLessThan(0);
    expect(high.dy).toBeLessThan(0);
    expect(high.scale).toBeGreaterThan(low.scale);
    expect(high.shadowScale).toBeLessThan(low.shadowScale);
    expect(high.shadowAlpha).toBeLessThan(low.shadowAlpha);
    // Capped: a balloon at its ceiling is still drawn near its shadow.
    const top = airLift2D(1e6, -0.6, -0.8, createJumpLift2D());
    expect(Math.hypot(top.dx, top.dy)).toBeLessThan(12);
    expect(top.scale).toBeLessThanOrEqual(1.6);
    const broken = airLift2D(Number.NaN, 0, 0, createJumpLift2D());
    expect([broken.dx, broken.dy, broken.scale].every(Number.isFinite)).toBe(true);
    // Boards keep their own (stronger) jump lift.
    expect(jumpLift2D(10, -0.6, -0.8, createJumpLift2D()).scale).toBeGreaterThan(airLift2D(10, -0.6, -0.8, createJumpLift2D()).scale);
  });

  it('sizes each craft by its outline: the balloon widest, the paraglider a wing over a tiny pilot', () => {
    const balloon = aircraftExtent2D('balloon');
    const glider = aircraftExtent2D('paraglider');
    expect(balloon.halfSpan).toBeCloseTo((VESSELS.balloon.span! * SPRITE_UNITS_PER_WORLD_UNIT) / 2, 6);
    expect(glider.halfSpan).toBeGreaterThan(glider.half * 4);
    expect(vesselLayout2D('balloon').highlight).toBeGreaterThan(vesselLayout2D('sloop').highlight);
    expect(vesselLayout2D('helicopter').overlay).toBeGreaterThan(0.6);
  });
});

describe('landing sites in 2D', () => {
  const sites: Airfield[] = [
    { id: 'heli-1', kind: 'helipad', x: 10, y: 10, heading: 0, size: 1.6 },
    { id: 'field-1', kind: 'field', x: 20, y: 12, heading: 0, size: 3 },
    { id: 'launch-1', kind: 'launch', x: 14, y: 20, heading: 135, size: 2 },
    { id: 'sea-1', kind: 'seaplane', x: 30, y: 8, heading: 270, size: 1.3 },
  ];

  it('draws a pad, a field, a launch and a slipway, each with its windsock', () => {
    const calls: string[] = [];
    const bad: string[] = [];
    drawAirfields(fakeContext(calls, bad), sites, view(), 90);
    expect(bad).toEqual([]);
    // Windsocks are strokes from their pole: one per site, the slipway's included in its own drawing.
    expect(calls.filter((c) => c === 'stroke').length).toBeGreaterThan(8);
    expect(calls).toContain('fillRect');
  });

  it('skips sites off screen and only dots them far out', () => {
    const off: string[] = [];
    drawAirfields(fakeContext(off, []), [{ ...sites[0], x: 500 }], view(), 90);
    expect(off).toEqual([]);
    const far: string[] = [];
    drawAirfields(fakeContext(far, []), sites, view(2), 90);
    expect(far.filter((c) => c === 'arc').length).toBe(sites.length);
  });
});
