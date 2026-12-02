import { VesselClass } from '../../../../store/simulation/simulation.models';
import { VESSELS, VESSEL_ORDER } from '../../vessels/vessel-catalog';
import {
  HEEL_FULL_SCALE_DEG,
  NAV_LIGHT_RGB_2D,
  NavLightState2D,
  SPRITE_UNITS_PER_WORLD_UNIT,
  VesselFrame2D,
  Vessels2D,
  createVesselFrame2D,
  drawNavLights2D,
  navLightMount2D,
  vesselLayout2D,
} from './vessels-2d';

const NEW_VESSELS: VesselClass[] = ['catamaran', 'luxcat', 'trimaran', 'motoryacht'];
const SU = SPRITE_UNITS_PER_WORLD_UNIT;

/**
 * Records canvas calls and fails on any non-finite number (NaN geometry) or a
 * negative arc / ellipse radius (a real canvas throws on those).
 */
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

/** Canvas stand-in that records every call and property write, in order. */
function recordingContext(log: string[]): CanvasRenderingContext2D {
  const gradient = { addColorStop: () => undefined };
  return new Proxy({} as Record<string, unknown>, {
    get(t, prop: string) {
      if (prop in t) {
        return t[prop];
      }
      if (prop === 'createLinearGradient' || prop === 'createRadialGradient') {
        return (...args: unknown[]) => {
          log.push(`${prop}(${args.map(String).join(',')})`);
          return gradient;
        };
      }
      return (...args: unknown[]) => {
        log.push(`${prop}(${args.map((a) => (typeof a === 'object' ? 'obj' : String(a))).join(',')})`);
        return undefined;
      };
    },
    set(t, prop: string, value: unknown) {
      log.push(`${prop}=${String(value)}`);
      t[prop] = value;
      return true;
    },
  }) as unknown as CanvasRenderingContext2D;
}

/** Numeric arguments of every logged call to `name`. */
function calls(log: string[], name: string): number[][] {
  return log.filter((c) => c.startsWith(name + '(')).map((c) => c.slice(name.length + 1, -1).split(',').map(Number));
}

describe('the new vessels in 2D', () => {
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

  /** A frame for `vessel` sailing a beam reach (wind blowing toward starboard), sails drawing. */
  function frame(vessel: VesselClass, setup: (f: VesselFrame2D) => void = () => undefined): VesselFrame2D {
    const f = createVesselFrame2D();
    f.key = 'nv-' + vessel;
    f.vessel = vessel;
    f.windAngleLocal = Math.PI / 2;
    f.leewardSign = 1;
    f.main = { deploy: 1, sheet: 0.6, side: 0 };
    f.jib = { deploy: 1, sheet: 0.6, side: 1 };
    f.mainState = 'trim';
    f.jibState = 'trim';
    f.phase = 0.7;
    setup(f);
    return f;
  }

  function drawLog(f: VesselFrame2D, renderer = new Vessels2D()): string[] {
    const log: string[] = [];
    renderer.draw(recordingContext(log), f);
    return log;
  }

  it('draws every new class in every state with finite geometry', () => {
    const bad: string[] = [];
    const ctx = fakeContext(bad);
    const renderer = new Vessels2D();
    const f = createVesselFrame2D();
    const states = ['trim', 'luff', 'stall', 'back', 'down'] as const;
    const modes = ['sailing', 'flying', 'planing', 'anchored', 'sunk', 'capsized'] as const;
    let n = 0;
    f.dt = 0.016;
    for (const vessel of NEW_VESSELS) {
      for (const state of states) {
        for (const mode of modes) {
          for (const wind of [0, 1.2, Math.PI, -2.4]) {
            f.key = `${vessel}-${n++}`;
            f.vessel = vessel;
            f.windAngleLocal = wind;
            f.leewardSign = Math.sin(wind) < 0 ? -1 : 1;
            // Flying: well past the hull-lifting heel, to either side; capsized: laid flat.
            f.heel = mode === 'capsized' ? 2.4 : mode === 'flying' ? (n % 2 === 0 ? 0.7 : -0.9) : wind > 0 ? 0.08 : -0.05;
            f.main = { deploy: state === 'down' ? 0 : 1, sheet: (n % 5) / 4, side: 0 };
            f.jib = { deploy: n % 4 === 0 ? 0 : 1, sheet: 0.5, side: state === 'back' ? -1 : 0 };
            f.mainState = state;
            f.jibState = state;
            f.butterfly = state === 'trim' && wind === Math.PI;
            f.sailsDown = mode === 'anchored' || mode === 'sunk' || mode === 'capsized';
            f.sunk = mode === 'sunk';
            f.capsized = mode === 'capsized';
            f.planing = mode === 'planing' || mode === 'flying';
            f.isPlayer = n % 2 === 0;
            f.phase = n * 0.37;
            f.throttle = ((n % 5) - 2) / 2;
            f.rudder = ((n % 3) - 1) * 0.8;
            f.speed = (n * 1.7) % 14;
            f.engineOn = n % 2 === 1;
            f.engineDown = f.engineOn || n % 3 === 0;
            f.shadowX = Math.cos(n);
            f.shadowY = Math.sin(n);
            expect(() => renderer.draw(ctx, f)).not.toThrow();
          }
        }
      }
    }
    // Odd values from a hostile or broken snapshot never reach the canvas as NaN.
    for (const vessel of NEW_VESSELS) {
      const odd = frame(vessel, (o) => Object.assign(o, { heel: NaN, speed: NaN, throttle: NaN, rudder: NaN }));
      expect(() => renderer.draw(ctx, odd)).not.toThrow();
    }
    expect(bad).toEqual([]);
    renderer.forgetMissing(() => false);
  });

  /**
   * The x offset of every translate() call. Hulls are only ever moved across
   * (x = 0) and rudders hang aft (x < 0): an offset forward is the lifted
   * hull's shadow, which falls toward +x here (the default light).
   */
  const translateX = (log: string[]) => calls(log, 'translate').map((a) => a[0]);
  const hasLiftShadow = (log: string[]) => translateX(log).some((x) => x > 0.5);

  for (const vessel of ['catamaran', 'trimaran'] as const) {
    it(`${vessel}: the windward hull flies - drawn with its rim lit and its shadow on the water beside it`, () => {
      const fly = VESSELS[vessel].flyHeelDeg as number;
      // Heeled to starboard past the lifting heel: the port hull is up.
      const flying = drawLog(frame(vessel, (f) => Object.assign(f, { heel: (fly + 8) / HEEL_FULL_SCALE_DEG, speed: 4 })));
      const flat = drawLog(frame(vessel, (f) => Object.assign(f, { heel: (fly - 1.5) / HEEL_FULL_SCALE_DEG, speed: 4 })));
      // The shadow is offset toward where shadows fall (+x here): a translate with an x offset.
      expect(hasLiftShadow(flying)).toBe(true);
      expect(hasLiftShadow(flat)).toBe(false);
      expect(flying).toContain('strokeStyle=rgba(255, 255, 255, 0.75)');
      expect(flat).not.toContain('strokeStyle=rgba(255, 255, 255, 0.75)');
      // The shadow lies under the port (windward) hull, the higher it flies the further out.
      const shadowAt = (log: string[]) => calls(log, 'translate').find((a) => a[0] > 0.5)!;
      expect(shadowAt(flying)[1]).toBeLessThan(0);
      const higher = drawLog(frame(vessel, (f) => Object.assign(f, { heel: (fly + 16) / HEEL_FULL_SCALE_DEG, speed: 4 })));
      expect(shadowAt(higher)[0]).toBeGreaterThan(shadowAt(flying)[0]);
      // Mirrored on the other tack: the starboard hull flies.
      const port = drawLog(frame(vessel, (f) => Object.assign(f, { heel: -(fly + 8) / HEEL_FULL_SCALE_DEG, leewardSign: -1, windAngleLocal: -Math.PI / 2, speed: 4 })));
      expect(shadowAt(port)[1]).toBeGreaterThan(0);
    });
  }

  it('the cruising cat never lifts a hull, whatever the heel', () => {
    const log = drawLog(frame('luxcat', (f) => Object.assign(f, { heel: 0.3, speed: 2 })));
    expect(hasLiftShadow(log)).toBe(false);
    expect(log).not.toContain('strokeStyle=rgba(255, 255, 255, 0.75)');
  });

  it('the beach cat puts its crew out on the trapeze while the hull flies', () => {
    const fly = VESSELS.catamaran.flyHeelDeg as number;
    // The crew on the wire: a torso ellipse well outboard of the windward (port) hull.
    const torsoY = (log: string[]) => calls(log, 'ellipse').filter((a) => a[2] === 1.05 && a[3] === 2.1).map((a) => a[1]);
    const flying = torsoY(drawLog(frame('catamaran', (f) => Object.assign(f, { heel: (fly + 8) / HEEL_FULL_SCALE_DEG, speed: 4 }))));
    expect(flying.length).toBe(1);
    expect(flying[0]).toBeLessThan(-VESSELS.catamaran.beam * SU * 0.5);
    expect(torsoY(drawLog(frame('catamaran', (f) => Object.assign(f, { speed: 2 }))))).toEqual([]);
  });

  describe('motor yacht', () => {
    const stern = -(VESSELS.motoryacht.length * SU) / 2 * 0.974;
    /** Foam of the wake: ellipses astern of the transom. */
    const washX = (log: string[]) => calls(log, 'ellipse').map((a) => a[0]).filter((x) => x < stern - 1);

    it('throws a wake that reaches far further aft at full speed and throttle than slow; none at anchor or sunk', () => {
      const slow = washX(drawLog(frame('motoryacht', (f) => Object.assign(f, { throttle: 0.3, speed: 1 }))));
      const full = washX(drawLog(frame('motoryacht', (f) => Object.assign(f, { throttle: 1, speed: 13.5, planing: true }))));
      expect(slow.length).toBeGreaterThan(0);
      expect(full.length).toBeGreaterThan(0);
      expect(Math.min(...full)).toBeLessThan(Math.min(...slow) - 40);
      // Over three of its own lengths of white water at 100 km/h.
      expect(Math.min(...full)).toBeLessThan(stern - VESSELS.motoryacht.length * SU * 0.6);
      expect(washX(drawLog(frame('motoryacht', (f) => Object.assign(f, { throttle: 1, speed: 0, sailsDown: true }))))).toEqual([]);
      expect(washX(drawLog(frame('motoryacht', (f) => Object.assign(f, { throttle: 1, speed: 5, sailsDown: true, sunk: true }))))).toEqual([]);
    });

    it('astern the wash boils up forward along the quarters, with no wake trailing aft', () => {
      const log = drawLog(frame('motoryacht', (f) => Object.assign(f, { throttle: -1, speed: 1.2 })));
      expect(washX(log)).toEqual([]);
      const quarter = calls(log, 'ellipse').filter((a) => a[0] > stern && a[0] < stern + 30 && Math.abs(a[1]) > 6);
      expect(quarter.length).toBeGreaterThan(6);
    });

    it('throws spray off the chines only on the plane; no rig and no heel shear', () => {
      const planing = drawLog(frame('motoryacht', (f) => Object.assign(f, { throttle: 1, speed: 10, planing: true, heel: 0.3 })));
      const slow = drawLog(frame('motoryacht', (f) => Object.assign(f, { throttle: 0.3, speed: 2, heel: 0.3 })));
      // drawSpray's droplets: discs of radius 0.42.
      expect(calls(planing, 'arc').some((a) => a[2] === 0.42)).toBe(true);
      expect(calls(slow, 'arc').some((a) => a[2] === 0.42)).toBe(false);
      expect(planing.some((c) => c.startsWith('transform('))).toBe(false);
      // Sunk: awash and nobody at the helm (the helmsman's head is a disc of radius 0.9).
      const sunk = drawLog(frame('motoryacht', (f) => Object.assign(f, { sunk: true, sailsDown: true })));
      expect(calls(sunk, 'arc').some((a) => a[2] === 0.9)).toBe(false);
      expect(calls(slow, 'arc').some((a) => a[2] === 0.9)).toBe(true);
    });
  });

  describe('navigation lights at night', () => {
    type Lamp = { rgb: string; x: number; y: number };

    /**
     * Records each lamp core (a solid-colour fill and the arc it filled) and
     * counts the soft glows: gradient fills beyond the one halo every lamp has.
     */
    function lampCtx() {
      const lamps: Lamp[] = [];
      let gradients = 0;
      let arc = { x: 0, y: 0 };
      const ctx: Record<string, unknown> = {
        fillStyle: '',
        globalCompositeOperation: 'source-over',
        createRadialGradient: () => ({ addColorStop: () => undefined }),
        arc: (x: number, y: number) => {
          arc = { x, y };
        },
        fill: () => {
          const f = ctx['fillStyle'];
          if (typeof f === 'string') {
            const m = /^rgba\((\d+, \d+, \d+),/.exec(f);
            lamps.push({ rgb: m ? m[1] : f, x: arc.x, y: arc.y });
          } else {
            gradients++;
          }
        },
      };
      for (const m of ['save', 'restore', 'beginPath']) {
        ctx[m] = () => undefined;
      }
      return { ctx: ctx as unknown as CanvasRenderingContext2D, lamps, glows: () => gradients - lamps.length };
    }

    const BX = 300;
    const BY = 200;
    const draw = (vessel: VesselClass, state: NavLightState2D, lamps = 1) => {
      const r = lampCtx();
      drawNavLights2D(r.ctx, vessel, state, BX, BY, 0, 1.2, lamps);
      return { lamps: r.lamps, glows: r.glows() };
    };
    const colours = (ls: Lamp[]) => ls.map((l) => l.rgb).sort();
    const { red, green, white } = NAV_LIGHT_RGB_2D;

    it('every new vessel shows red to port, green to starboard and white astern under way', () => {
      for (const vessel of NEW_VESSELS) {
        expect(navLightMount2D(vessel)).not.toBeNull();
        const ls = draw(vessel, {}).lamps;
        const r = ls.find((l) => l.rgb === red)!;
        const g = ls.find((l) => l.rgb === green)!;
        const whites = ls.filter((l) => l.rgb === white);
        expect(r.y).toBeLessThan(BY); // heading east: port is up the screen
        expect(g.y).toBeGreaterThan(BY);
        expect(r.x).toBeGreaterThan(BX); // forward
        expect(Math.min(...whites.map((w) => w.x))).toBeLessThan(BX); // the stern light aft
      }
    });

    it('the motor yacht burns its masthead light whenever under way; the sailing ones only with their engine on', () => {
      expect(colours(draw('motoryacht', {}).lamps)).toEqual([green, red, white, white].sort());
      expect(colours(draw('catamaran', {}).lamps)).toEqual([green, red, white].sort());
      for (const vessel of ['luxcat', 'trimaran'] as const) {
        expect(colours(draw(vessel, {}).lamps)).toEqual([green, red, white].sort());
        expect(colours(draw(vessel, { engineOn: true }).lamps)).toEqual([green, red, white, white].sort());
      }
      // The jet ski stays as it was: no masthead light without an engine flag.
      expect(colours(draw('jetski', {}).lamps)).toEqual([green, red, white].sort());
      for (const vessel of NEW_VESSELS) {
        expect(colours(draw(vessel, { anchored: true }).lamps)).toEqual([white]);
        expect(draw(vessel, { capsized: true }).lamps).toEqual([]);
        expect(draw(vessel, { sunk: true }).lamps).toEqual([]);
      }
    });

    it('the cruising cat and the motor yacht glow from their windows at night, even at anchor; nothing by day', () => {
      for (const vessel of ['luxcat', 'motoryacht'] as const) {
        expect(draw(vessel, {}).glows).toBeGreaterThan(4);
        expect(draw(vessel, { anchored: true }).glows).toBeGreaterThan(4);
        expect(draw(vessel, {}, 0).glows).toBe(0);
        expect(draw(vessel, { sunk: true }).glows).toBe(0);
      }
      expect(draw('catamaran', {}).glows).toBe(0);
    });
  });

  it('lays the new vessels out by their size: the trimaran biggest, the motor yacht with a broad wake', () => {
    const tri = vesselLayout2D('trimaran');
    for (const id of VESSEL_ORDER.filter((v) => v !== 'trimaran')) {
      expect(tri.highlight).toBeGreaterThan(vesselLayout2D(id).highlight);
      expect(tri.overlay).toBeGreaterThan(vesselLayout2D(id).overlay);
      expect(tri.shadowLength).toBeGreaterThan(vesselLayout2D(id).shadowLength);
    }
    expect(vesselLayout2D('motoryacht').wake).toBeGreaterThan(vesselLayout2D('sloop').wake);
    expect(vesselLayout2D('catamaran').overlay).toBeLessThan(1);
    expect(vesselLayout2D('luxcat').bow).toBeCloseTo((VESSELS.luxcat.length * SU) / 2, 6);
  });

  it('loads in either order despite the two modules importing each other', async () => {
    await jest.isolateModulesAsync(async () => {
      const multihulls = await import('./multihulls-2d');
      const vessels = await import('./vessels-2d');
      expect(multihulls.multihullNavMount2D('luxcat')).not.toBeNull();
      expect(vessels.navLightMount2D('trimaran')).not.toBeNull();
      const bad: string[] = [];
      new multihulls.Multihulls2D().draw(fakeContext(bad), frame('catamaran'));
      expect(bad).toEqual([]);
    });
    await jest.isolateModulesAsync(async () => {
      const yacht = await import('./motoryacht-2d');
      expect(yacht.motorYachtNavMount2D('motoryacht')?.powered).toBe(true);
      expect(yacht.motorYachtNavMount2D('jetski')).toBeNull();
    });
  });
});
