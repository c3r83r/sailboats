import { VesselClass } from '../../../../store/simulation/simulation.models';
import { VESSELS } from '../../vessels/vessel-catalog';
import {
  ICE_BLADE,
  ICE_CREW_HELMET,
  ICE_DUST,
  ICE_SU,
  IceboatClass,
  iceDustAmount,
  iceboatGeom,
  runnerLift,
  skateFrame,
  steeringRunnerAngle,
} from './ice-vessels-2d';
import { SPRITE_UNITS_PER_WORLD_UNIT, VesselFrame2D, Vessels2D, createVesselFrame2D } from './vessels-2d';

const ICEBOATS: IceboatClass[] = ['iceboat_dn', 'iceboat_duo', 'iceboat_classic'];
const ICE_BOARDS: VesselClass[] = ['ice_windsurf', 'ice_kite'];
const ICE_CRAFT: VesselClass[] = [...ICEBOATS, ...ICE_BOARDS];
/** What only water looks like in vessels-2d: spray, a wet (water-tinted) sail or kite, ripples. */
const SPRAY = 'rgba(250, 253, 255, 0.95)';
const WATER_TINT = 'rgba(26, 88, 118, 0.5)';
const RIPPLE = 'rgba(226, 244, 255, 0.5)';

/** Canvas stand-in that records the NaN / Infinity it is given and any negative arc / ellipse radius. */
function fakeContext(bad: string[]): CanvasRenderingContext2D {
  const gradient = { addColorStop: () => undefined };
  const target: Record<string, unknown> = {};
  return new Proxy(target, {
    get(t, prop: string) {
      if (prop in t) {
        return t[prop];
      }
      if (prop === 'createLinearGradient' || prop === 'createRadialGradient') {
        return () => gradient;
      }
      return (...args: unknown[]) => {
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

/** One paint operation and the style / opacity it used. */
interface Paint {
  op: 'fill' | 'stroke';
  style: string;
  alpha: number;
}

/** Canvas stand-in that tracks fill / stroke style and opacity (with save / restore) and logs every paint. */
function paintingContext(log: Paint[]): CanvasRenderingContext2D {
  type State = { fillStyle: unknown; strokeStyle: unknown; globalAlpha: number };
  let state: State = { fillStyle: '', strokeStyle: '', globalAlpha: 1 };
  const stack: State[] = [];
  const gradient = { addColorStop: () => undefined };
  const target: Record<string, unknown> = {};
  return new Proxy(target, {
    get(t, prop: string) {
      if (prop === 'fillStyle' || prop === 'strokeStyle' || prop === 'globalAlpha') {
        return state[prop];
      }
      if (prop === 'createLinearGradient' || prop === 'createRadialGradient') {
        return () => gradient;
      }
      if (prop === 'save') {
        return () => stack.push({ ...state });
      }
      if (prop === 'restore') {
        return () => {
          state = stack.pop() ?? state;
        };
      }
      if (prop === 'fill' || prop === 'fillRect') {
        return () => log.push({ op: 'fill', style: String(state.fillStyle), alpha: state.globalAlpha });
      }
      if (prop === 'stroke') {
        return () => log.push({ op: 'stroke', style: String(state.strokeStyle), alpha: state.globalAlpha });
      }
      if (prop in t) {
        return t[prop];
      }
      return () => undefined;
    },
    set(t, prop: string, value: unknown) {
      if (prop === 'fillStyle' || prop === 'strokeStyle') {
        state[prop] = value;
      } else if (prop === 'globalAlpha') {
        state.globalAlpha = Number(value);
      } else {
        t[prop] = value;
      }
      return true;
    },
  }) as unknown as CanvasRenderingContext2D;
}

/** A craft sailing on a beam reach (wind toward starboard), sail drawing. */
function sailingFrame(vessel: VesselClass, key: string = vessel): VesselFrame2D {
  const f = createVesselFrame2D();
  f.key = key;
  f.vessel = vessel;
  f.windAngleLocal = Math.PI / 2;
  f.leewardSign = 1;
  f.heel = 0;
  f.speed = 3;
  f.main = { deploy: 1, sheet: 0.9, side: 0 };
  f.jib = { deploy: 0, sheet: 0, side: 0 };
  f.mainState = 'trim';
  f.jibState = 'down';
  f.rigDown = false;
  f.kiteUp = true;
  f.kiteAngle = -40;
  f.kiteElevation = 35;
  f.kiteHeading = 90;
  f.dt = 1 / 30;
  f.phase = 1.3;
  return f;
}

function paints(vessel: VesselClass, setup: (f: VesselFrame2D) => void = () => undefined, frames = 1): Paint[] {
  const log: Paint[] = [];
  const ctx = paintingContext(log);
  const renderer = new Vessels2D();
  const f = sailingFrame(vessel);
  setup(f);
  for (let i = 0; i < frames; i++) {
    f.phase += 0.1;
    renderer.draw(ctx, f);
  }
  return log;
}

const count = (log: Paint[], style: string, op?: Paint['op']) =>
  log.filter((p) => p.style === style && (!op || p.op === op)).length;

describe('ice craft in 2D', () => {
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

  it('lays the iceboats out at their catalogue length and plank span', () => {
    expect(ICE_SU).toBe(SPRITE_UNITS_PER_WORLD_UNIT);
    for (const id of ICEBOATS) {
      const geom = iceboatGeom(id);
      const spec = VESSELS[id];
      expect((geom.bowX - geom.sternX) / (spec.length * ICE_SU)).toBeGreaterThan(0.9);
      expect((geom.bowX - geom.sternX) / (spec.length * ICE_SU)).toBeLessThanOrEqual(1);
      expect((2 * geom.hb) / ICE_SU).toBeCloseTo(spec.beam, 9);
      expect(geom.crew.length).toBe(spec.crew);
      // The plank lies across the boat, the mast stands forward of the stern quarter.
      expect(geom.plankX).toBeGreaterThan(geom.sternX);
      expect(geom.plankX).toBeLessThan(geom.bowX);
      expect(geom.mastX).toBeGreaterThan(geom.plankX - 1e-9);
    }
    // DN and the two-person boat steer with a front runner, the classic with a stern runner.
    expect(iceboatGeom('iceboat_dn').steerX).toBeGreaterThan(0);
    expect(iceboatGeom('iceboat_classic').steerX).toBeLessThan(0);
    expect(iceboatGeom('iceboat_classic').gaff).toBe(true);
    expect(iceboatGeom('iceboat_dn').jib).toBeNull();
    expect(iceboatGeom('iceboat_duo').jib).not.toBeNull();
  });

  it('lifts only the windward runner when she hikes, and steers the front runner with the helm, the stern one against it', () => {
    // Heeled to starboard (+): the port (windward, -1) runner comes up.
    expect(runnerLift(0.5, -1)).toBeGreaterThan(0.5);
    expect(runnerLift(0.5, 1)).toBe(0);
    expect(runnerLift(-0.5, 1)).toBeGreaterThan(0.5);
    expect(runnerLift(0.03, -1)).toBe(0);
    expect(runnerLift(5, -1)).toBe(1);
    expect(runnerLift(NaN, -1)).toBe(0);
    expect(steeringRunnerAngle(iceboatGeom('iceboat_dn'), 1)).toBeGreaterThan(0);
    expect(steeringRunnerAngle(iceboatGeom('iceboat_classic'), 1)).toBeLessThan(0);
    expect(steeringRunnerAngle(iceboatGeom('iceboat_duo'), NaN)).toBe(0);
    expect(iceDustAmount(0)).toBe(0);
    expect(iceDustAmount(1)).toBe(0);
    expect(iceDustAmount(4)).toBeGreaterThan(0);
    expect(iceDustAmount(50)).toBe(1);
    expect(iceDustAmount(NaN)).toBe(0);
  });

  it('draws every ice craft in every state with finite geometry', () => {
    const bad: string[] = [];
    const ctx = fakeContext(bad);
    const renderer = new Vessels2D();
    const modes = [
      'sailing', 'fast', 'heelPort', 'heelStarboard', 'capsized', 'sunk', 'stopped', 'anchored',
      'airborne', 'walking', 'carrying', 'rigDown', 'kiteDown', 'planing', 'broken',
    ] as const;
    let n = 0;
    for (const vessel of ICE_CRAFT) {
      for (const state of ['trim', 'luff', 'stall', 'back', 'down'] as const) {
        for (const mode of modes) {
          for (const wind of [0, 1.2, Math.PI, -2.4]) {
            for (const rudder of [-1, 0, 1]) {
              const f = sailingFrame(vessel, `${vessel}-${n++}`);
              f.windAngleLocal = wind;
              f.leewardSign = Math.sin(wind) < 0 ? -1 : 1;
              f.rudder = rudder;
              f.main = { deploy: state === 'down' ? 0 : 1, sheet: (n % 5) / 4, side: 0 };
              f.mainState = state;
              f.speed = mode === 'fast' ? 9 : mode === 'stopped' || mode === 'anchored' ? 0 : 3;
              f.heel = mode === 'heelPort' ? -0.7 : mode === 'heelStarboard' ? 0.7 : mode === 'capsized' ? 2.4 : 0.1;
              f.capsized = mode === 'capsized';
              f.sunk = mode === 'sunk';
              f.sailsDown = mode === 'anchored' || mode === 'sunk' || mode === 'capsized';
              f.planing = mode === 'planing';
              f.edge = mode === 'planing' ? 1 : 0;
              f.ramp = mode === 'planing' ? 1 : 0;
              f.airborne = mode === 'airborne';
              f.pitch = mode === 'airborne' ? 25 : 0;
              f.walking = mode === 'walking' || mode === 'carrying';
              f.speed = mode === 'carrying' ? 0.3 : f.speed;
              f.stowed = mode === 'carrying' && n % 2 === 0;
              f.rigDown = mode === 'rigDown' || mode === 'walking' ? true : n % 3 === 0 ? null : false;
              f.kiteUp = mode !== 'kiteDown';
              f.kiteAngle = n % 4 === 0 ? NaN : ((n * 37) % 180) - 90;
              f.kiteElevation = n % 5 === 0 ? NaN : (n * 13) % 91;
              f.isPlayer = n % 2 === 0;
              f.phase = n * 0.37;
              f.kiteLineMax = n % 3 === 0 ? 20 : 400;
              if (mode === 'broken' && ICEBOATS.includes(vessel as IceboatClass)) {
                // Garbage in from a bad frame: the iceboats still draw finite geometry.
                f.heel = NaN;
                f.rudder = NaN;
                f.speed = NaN;
              }
              expect(() => renderer.draw(ctx, f)).not.toThrow();
            }
          }
        }
      }
    }
    expect(bad).toEqual([]);
    renderer.forgetMissing(() => false);
  });

  it('draws something for every ice craft: hull or board, runners or blades, sail or kite', () => {
    for (const vessel of ICE_CRAFT) {
      const log = paints(vessel);
      expect(log.filter((p) => p.op === 'fill').length).toBeGreaterThan(5);
      expect(log.filter((p) => p.op === 'stroke').length).toBeGreaterThan(3);
      expect(count(log, ICE_BLADE, 'stroke')).toBeGreaterThanOrEqual(2);
    }
  });

  it('puts one, two and five helmeted sailors aboard the DN, the two-person and the classic iceboat', () => {
    const helmets = (vessel: IceboatClass, setup?: (f: VesselFrame2D) => void) => count(paints(vessel, setup), ICE_CREW_HELMET, 'fill');
    expect(helmets('iceboat_dn')).toBe(1);
    expect(helmets('iceboat_duo')).toBe(2);
    expect(helmets('iceboat_classic')).toBe(5);
    // Knocked over, the crew stand beside her on the ice; a wreck is left empty.
    expect(helmets('iceboat_classic', (f) => (f.capsized = true))).toBe(5);
    expect(helmets('iceboat_dn', (f) => (f.sunk = true))).toBe(0);
    // Boards have none.
    expect(count(paints('ice_kite'), ICE_CREW_HELMET)).toBe(0);
  });

  it('stands the ice boards on skate blades (summer boards have none)', () => {
    for (const vessel of ICE_BOARDS) {
      for (const setup of [
        (f: VesselFrame2D) => (f.speed = 4),
        (f: VesselFrame2D) => ((f.walking = true), (f.rigDown = true), (f.speed = 0.3)),
        (f: VesselFrame2D) => (f.capsized = true),
      ]) {
        expect(count(paints(vessel, setup), ICE_BLADE, 'stroke')).toBeGreaterThanOrEqual(2);
      }
    }
    for (const vessel of ['windsurf', 'kite'] as VesselClass[]) {
      expect(count(paints(vessel), ICE_BLADE)).toBe(0);
    }
  });

  it('never sprays, ripples, swims or wets a sail on the ice, even with the server saying planing', () => {
    const watery = (log: Paint[]) => count(log, SPRAY) + count(log, WATER_TINT) + count(log, RIPPLE);
    const setups: ((f: VesselFrame2D) => void)[] = [
      (f) => ((f.planing = true), (f.edge = 1), (f.ramp = 1), (f.speed = 6)),
      (f) => ((f.capsized = true), (f.heel = 2.4)),
      (f) => (f.sunk = true),
      (f) => ((f.rigDown = true), (f.speed = 0)),
      (f) => ((f.kiteUp = false), (f.rigDown = true)),
      (f) => ((f.walking = true), (f.ashore = false), (f.rigDown = true)),
    ];
    for (const vessel of ICE_CRAFT) {
      for (const setup of setups) {
        expect(watery(paints(vessel, setup, 3))).toBe(0);
      }
    }
    // The same on open water does splash: the check would see it.
    expect(count(paints('windsurf', setups[0], 3), SPRAY)).toBeGreaterThan(0);
    expect(count(paints('kite', setups[1], 3), RIPPLE)).toBeGreaterThan(0);
    expect(count(paints('windsurf', setups[3], 3), WATER_TINT)).toBeGreaterThan(0);
  });

  it('throws ice dust behind the runners only when moving, none from a lifted runner', () => {
    for (const vessel of ICEBOATS) {
      const dust = (setup: (f: VesselFrame2D) => void) => count(paints(vessel, setup), ICE_DUST, 'fill');
      expect(dust((f) => (f.speed = 0))).toBe(0);
      expect(dust((f) => (f.speed = 0.8))).toBe(0);
      const flat = dust((f) => ((f.speed = 6), (f.heel = 0)));
      const hiking = dust((f) => ((f.speed = 6), (f.heel = 0.8)));
      expect(flat).toBeGreaterThan(0);
      expect(hiking).toBeGreaterThan(0);
      expect(hiking).toBeLessThan(flat);
      // A capsized or wrecked iceboat throws none.
      expect(dust((f) => ((f.speed = 6), (f.capsized = true)))).toBe(0);
      expect(dust((f) => ((f.speed = 6), (f.sunk = true)))).toBe(0);
    }
  });

  it('draws the lifted windward runner fainter while she hikes', () => {
    const runners = (heel: number) => paints('iceboat_dn', (f) => (f.heel = heel)).filter((p) => p.op === 'stroke' && p.style === ICE_BLADE);
    expect(runners(0).every((p) => p.alpha === 1)).toBe(true);
    const hiking = runners(0.8);
    expect(hiking.some((p) => p.alpha < 0.8)).toBe(true);
    expect(hiking.filter((p) => p.alpha === 1).length).toBeGreaterThanOrEqual(2); // the leeward and the steering runner
  });

  it('turns a knocked-over or wrecked board rider into someone standing on the ice', () => {
    const out = createVesselFrame2D();
    const f = sailingFrame('ice_kite');
    f.planing = true;
    f.edge = 0.9;
    f.ramp = 0.6;
    f.capsized = true;
    f.speed = 4;
    const g = skateFrame(f, out);
    expect(g).toBe(out);
    expect(g.planing).toBe(false);
    expect(g.edge).toBe(0);
    expect(g.ramp).toBe(0);
    expect(g.capsized).toBe(false);
    expect(g.walking).toBe(true);
    expect(g.ashore).toBe(true);
    expect(g.rigDown).toBe(true);
    expect(g.speed).toBe(0);
    expect(g.key).toBe(f.key);
    // The frame it came from is untouched.
    expect(f.capsized).toBe(true);
    expect(f.planing).toBe(true);
  });
});
