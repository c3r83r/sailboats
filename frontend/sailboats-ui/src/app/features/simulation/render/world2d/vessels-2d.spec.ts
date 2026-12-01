import { VesselClass } from '../../../../store/simulation/simulation.models';
import { windVector } from '../../shared/sim-math';
import {
  KITE_ELEV_CENTER_DEG,
  KITE_ELEV_EDGE_DEG,
  KITE_ELEV_ZENITH_DEG,
  KITE_LEAD_DEG,
  KITE_SWEEP_DEG,
  KITE_WINDOW_EDGE_DEG,
  estimateKiteElevationDeg,
  kiteOffset,
} from '../sim-render-utils';
import {
  NAV_LIGHT_RGB_2D,
  NavLightState2D,
  VesselFrame2D,
  Vessels2D,
  createRigPose2D,
  KITE_SEGMENTS,
  createJumpLift2D,
  createVesselFrame2D,
  drawLandingSplash,
  drawNavLights2D,
  jumpLift2D,
  kiteCanopyPoints,
  landingSplashRadius,
  pitchForeshorten,
  trackAngleDeg,
  vesselLayout2D,
  windsurfRigPose,
  windsurfWindwardLeanDeg,
} from './vessels-2d';

describe('kiteOffset', () => {
  const out = { x: 0, y: 0 };

  it('puts the kite downwind and ahead on a beam reach', () => {
    // Wind blows toward +y (down the screen), rider heads east (+x).
    kiteOffset(90, 0, 7, 0, out);
    expect(out.y).toBeGreaterThan(0); // downwind
    expect(out.x).toBeGreaterThan(0); // swung toward the course
    expect(Math.hypot(out.x, out.y)).toBeCloseTo(7, 9);
    expect((Math.atan2(out.y, out.x) * 180) / Math.PI).toBeCloseTo(90 - KITE_LEAD_DEG, 6);
  });

  it('flies dead downwind on a dead run', () => {
    kiteOffset(30, 30, 5, 0, out);
    const w = windVector(30);
    expect(out.x).toBeCloseTo(w.x * 5, 9);
    expect(out.y).toBeCloseTo(w.y * 5, 9);
  });

  it('always stays in the downwind half of the wind window', () => {
    for (let wind = 0; wind < 360; wind += 15) {
      const w = windVector(wind);
      for (let heading = 0; heading < 360; heading += 10) {
        for (const sweep of [-1, 0, 1]) {
          kiteOffset(wind, heading, 6, sweep, out);
          expect(out.x * w.x + out.y * w.y).toBeGreaterThan(0);
        }
      }
    }
  });

  it('sweeps symmetrically and clamps the sweep', () => {
    const a = { x: 0, y: 0 };
    const b = { x: 0, y: 0 };
    // Dead run (wind and course both +x): no lead, only the sweep.
    kiteOffset(0, 0, 6, 1, a);
    kiteOffset(0, 0, 6, -1, b);
    expect(a.y).toBeCloseTo(-b.y, 9);
    expect((Math.atan2(a.y, a.x) * 180) / Math.PI).toBeCloseTo(KITE_SWEEP_DEG, 6);
    kiteOffset(0, 0, 6, 5, b);
    expect(b.x).toBeCloseTo(a.x, 9);
    expect(b.y).toBeCloseTo(a.y, 9);
  });

  it('gives the same answer in the boat frame (relative wind, heading 0)', () => {
    const world = { x: 0, y: 0 };
    const local = { x: 0, y: 0 };
    const heading = 237;
    const wind = 64;
    kiteOffset(wind, heading, 7, 0.4, world);
    kiteOffset(wind - heading, 0, 7, 0.4, local);
    const h = (heading * Math.PI) / 180;
    expect(Math.cos(h) * local.x - Math.sin(h) * local.y).toBeCloseTo(world.x, 9);
    expect(Math.sin(h) * local.x + Math.cos(h) * local.y).toBeCloseTo(world.y, 9);
  });
});

describe('kiteOffset with the server kite position', () => {
  const out = { x: 0, y: 0 };
  const deg = (x: number, y: number) => (Math.atan2(y, x) * 180) / Math.PI;

  it('puts kiteAngle 0 dead downwind and ignores the course', () => {
    for (const heading of [0, 90, 200, 333]) {
      kiteOffset(90, heading, 7, 0, out, 0);
      expect(out.x).toBeCloseTo(0, 9);
      expect(out.y).toBeCloseTo(7, 9);
    }
  });

  it('turns + clockwise on screen (server convention)', () => {
    // Wind blows down the screen (90); +30 swings the kite toward the left (120).
    kiteOffset(90, 0, 7, 0, out, 30);
    expect(out.x).toBeLessThan(0);
    expect(out.y).toBeGreaterThan(0);
    expect(deg(out.x, out.y)).toBeCloseTo(120, 6);
    kiteOffset(90, 0, 7, 0, out, -80);
    expect(deg(out.x, out.y)).toBeCloseTo(10, 6);
  });

  it('projects the quarter sphere: r * cos(elevation), closer the higher it flies', () => {
    kiteOffset(0, 0, 7, 0, out, 0, 0);
    expect(Math.hypot(out.x, out.y)).toBeCloseTo(7, 9);
    kiteOffset(0, 0, 7, 0, out, 0, 60);
    expect(Math.hypot(out.x, out.y)).toBeCloseTo(3.5, 9);
    kiteOffset(0, 0, 7, 0, out, 0, 90);
    expect(Math.hypot(out.x, out.y)).toBeCloseTo(0, 9);
    // Matches r * (cos e * cos a, cos e * sin a) for any azimuth / elevation.
    const r = 6;
    for (const a of [-75, -20, 0, 35, 88]) {
      for (const e of [5, 35, 70]) {
        kiteOffset(0, 0, r, 0, out, a, e);
        const ce = Math.cos((e * Math.PI) / 180);
        expect(out.x).toBeCloseTo(r * ce * Math.cos((a * Math.PI) / 180), 9);
        expect(out.y).toBeCloseTo(r * ce * Math.sin((a * Math.PI) / 180), 9);
      }
    }
  });

  it('keeps the old course-based placement when the server sends no angle', () => {
    const legacy = { x: 0, y: 0 };
    kiteOffset(90, 0, 7, 0.3, legacy);
    kiteOffset(90, 0, 7, 0.3, out, undefined, undefined);
    expect(out).toEqual(legacy);
    kiteOffset(90, 0, 7, 0.3, out, NaN, NaN);
    expect(out).toEqual(legacy);
  });

  it('estimates the elevation from the azimuth when none is sent', () => {
    expect(estimateKiteElevationDeg(0)).toBeCloseTo(KITE_ELEV_CENTER_DEG, 9);
    expect(estimateKiteElevationDeg(KITE_WINDOW_EDGE_DEG)).toBeCloseTo(KITE_ELEV_EDGE_DEG, 9);
    expect(estimateKiteElevationDeg(-KITE_WINDOW_EDGE_DEG)).toBeCloseTo(KITE_ELEV_EDGE_DEG, 9);
    expect(estimateKiteElevationDeg(40)).toBeLessThan(estimateKiteElevationDeg(10));
    expect(estimateKiteElevationDeg(60, 1)).toBeCloseTo(KITE_ELEV_ZENITH_DEG, 9);
  });
});

describe('trackAngleDeg', () => {
  it('goes the short way round and stays in range', () => {
    expect(trackAngleDeg(170, -170, 0.5)).toBeCloseTo(180, 9);
    expect(trackAngleDeg(-170, 170, 0.5)).toBeCloseTo(180, 9);
    expect(trackAngleDeg(10, -30, 0.5)).toBeCloseTo(-10, 9);
    expect(trackAngleDeg(-60, 75, 1)).toBeCloseTo(75, 9);
    expect(trackAngleDeg(20, 40, 0)).toBeCloseTo(20, 9);
    const a = trackAngleDeg(179, -179, 0.9);
    expect(a).toBeGreaterThan(-180);
    expect(a).toBeLessThanOrEqual(180);
  });
});

describe('kiteCanopyPoints (LEI kite seen from above)', () => {
  const N = KITE_SEGMENTS;
  const TE = 2 * (N + 1);
  const pts = new Float32Array(4 * (N + 1));
  const R = 34;
  const HALF = 0.95;
  const CHORD = 11;
  // Wind blowing along +x (downwind = +x, rider's right = +y), kite centre at (100, 0).
  const draw = (azimuth: number, elevation: number, heading: number) =>
    kiteCanopyPoints(pts, 100, 0, 0, azimuth, elevation, heading, R, HALF, CHORD);
  const mid = (te: boolean) => ({ x: pts[(te ? TE : 0) + N], y: pts[(te ? TE : 0) + N + 1] });

  it('flying up the window: leading edge toward the rider, tips bowed back to the lines', () => {
    draw(0, 35, 0);
    expect(mid(false).x).toBeCloseTo(100, 6);
    expect(mid(true).x).toBeGreaterThan(mid(false).x); // trailing edge further downwind
    expect(pts[0]).toBeLessThan(100); // tips nearer the rider
    expect(pts[2 * N]).toBeLessThan(100);
    expect(pts[1]).toBeLessThan(-20); // left tip on the rider's left
    expect(pts[2 * N + 1]).toBeGreaterThan(20); // right tip on the rider's right
  });

  it('points the leading edge the way the kite flies across the window', () => {
    draw(0, 35, 90); // flying to the rider's right (+y)
    expect(mid(false).y - mid(true).y).toBeGreaterThan(CHORD * 0.9);
    draw(0, 35, -90); // to the left
    expect(mid(true).y - mid(false).y).toBeGreaterThan(CHORD * 0.9);
    draw(0, 35, 180); // diving to the water: leading edge downwind of the canopy
    expect(mid(false).x).toBeGreaterThan(mid(true).x);
  });

  it('lies flat over the rider at the zenith, edge-on low at the window edge', () => {
    draw(0, 90, 0);
    // Whole chord visible, leading edge toward the rider (upwind), no bow.
    expect(mid(true).x - mid(false).x).toBeCloseTo(CHORD, 6);
    draw(0, 90, 90);
    expect(mid(false).y - mid(true).y).toBeCloseTo(CHORD, 6);
    // Down at the horizon pointing up: the canopy stands vertical, seen edge-on.
    draw(60, 0, 0);
    expect(Math.hypot(mid(true).x - mid(false).x, mid(true).y - mid(false).y)).toBeCloseTo(0, 6);
  });

  it('stays finite for any input', () => {
    for (const a of [-90, -30, 0, 45, 90, NaN]) {
      for (const e of [0, 20, 60, 90, NaN]) {
        for (const h of [-180, -45, 0, 135, 180, NaN]) {
          kiteCanopyPoints(pts, 10, -5, 1.1, a, e, h, R, HALF, CHORD);
          for (const v of pts) {
            expect(Number.isFinite(v)).toBe(true);
          }
        }
      }
    }
  });
});

describe('board jumps', () => {
  const lift = createJumpLift2D();
  const sunX = -0.62;
  const sunY = -0.78;

  it('leaves a board on the water where it is', () => {
    jumpLift2D(0, sunX, sunY, lift);
    expect(lift.dx).toBe(-0);
    expect(lift.dy).toBe(-0);
    expect(lift.scale).toBe(1);
    expect(lift.shadowScale).toBe(1);
    jumpLift2D(NaN, sunX, sunY, lift);
    expect(Math.hypot(lift.dx, lift.dy)).toBe(0);
  });

  it('lifts the board toward the sun, further and bigger the higher it is', () => {
    let lastOffset = 0;
    let lastScale = 1;
    let lastShadow = 1;
    let lastAlpha = 0;
    for (const h of [1, 4, 8, 14, 22]) {
      jumpLift2D(h, sunX, sunY, lift);
      const off = Math.hypot(lift.dx, lift.dy);
      expect(off).toBeGreaterThan(lastOffset);
      const sunLen = Math.hypot(sunX, sunY);
      expect((lift.dx * sunX + lift.dy * sunY) / sunLen).toBeCloseTo(off, 9); // along the sun direction
      expect(lift.scale).toBeGreaterThan(lastScale);
      expect(lift.shadowScale).toBeLessThan(lastShadow); // shadow shrinks...
      expect(lift.shadowAlpha).toBeGreaterThan(lastAlpha); // ...and darkens
      lastOffset = off;
      lastScale = lift.scale;
      lastShadow = lift.shadowScale;
      lastAlpha = lift.shadowAlpha;
    }
    // 22 m (4.4 world units) up: a clear lift, scale capped.
    expect(lastOffset).toBeGreaterThan(2);
    jumpLift2D(60, sunX, sunY, lift);
    expect(lift.scale).toBe(1.5);
    expect(lift.shadowScale).toBeGreaterThanOrEqual(0.55);
  });

  it('foreshortens a pitched board by cos(pitch)', () => {
    expect(pitchForeshorten(0)).toBe(1);
    expect(pitchForeshorten(60)).toBeCloseTo(0.5, 9);
    expect(pitchForeshorten(-60)).toBeCloseTo(0.5, 9);
    expect(pitchForeshorten(30)).toBeCloseTo(Math.cos(Math.PI / 6), 9);
    expect(pitchForeshorten(90)).toBe(0.25); // never vanishes
    expect(pitchForeshorten(NaN)).toBe(1);
  });

  it('splashes bigger for flat, crash and catapult landings', () => {
    const clean = landingSplashRadius('clean');
    for (const big of ['flat', 'crash', 'catapult']) {
      expect(landingSplashRadius(big)).toBeGreaterThan(landingSplashRadius('hard'));
    }
    expect(landingSplashRadius('hard')).toBeGreaterThan(clean);
    expect(landingSplashRadius('stall')).toBeGreaterThan(clean);
    expect(landingSplashRadius(null)).toBe(clean);
  });
});

describe('vesselLayout2D', () => {
  it('keeps the sloop exactly as before', () => {
    const s = vesselLayout2D('sloop');
    expect(s).toEqual({
      bow: 20,
      highlight: 26,
      overlay: 1,
      shadowLength: 23,
      shadowBeam: 10,
      shadowRadius: 24,
      shadowOffset: 7,
      wake: 1,
    });
    expect(vesselLayout2D(undefined)).toBe(s);
    expect(vesselLayout2D('galleon')).toBe(s);
  });

  it('pushes overlays out for the schooner and in for boards', () => {
    const schooner = vesselLayout2D('schooner');
    expect(schooner.overlay).toBeGreaterThan(1.4);
    expect(schooner.wake).toBeGreaterThan(1.3);
    expect(schooner.bow).toBeGreaterThan(30);
    for (const id of ['windsurf', 'kite', 'omega']) {
      const l = vesselLayout2D(id);
      expect(l.overlay).toBeLessThan(1);
      expect(l.wake).toBeLessThan(1);
      expect(l.wake).toBeGreaterThanOrEqual(0.4);
      expect(l.highlight).toBeLessThan(26);
    }
  });
});

describe('windsurfRigPose', () => {
  const pose = createRigPose2D();

  it('collapses onto the mast foot when upright', () => {
    windsurfRigPose(pose, 1, Math.PI, 1, 0, 34, 14, 10);
    expect(pose.tipX).toBeCloseTo(1, 9);
    expect(pose.tipY).toBeCloseTo(0, 9);
    expect(pose.clewX).toBeCloseTo(1 - 14, 9);
    expect(pose.upright).toBeCloseTo(1, 9);
  });

  it('lays the mast flat at full length on the lean side', () => {
    windsurfRigPose(pose, 0, Math.PI - 0.3, 1, Math.PI / 2, 34, 14, 10);
    expect(Math.hypot(pose.tipX - pose.footX, pose.tipY - pose.footY)).toBeCloseTo(34, 9);
    expect(pose.tipY).toBeGreaterThan(0); // starboard
    windsurfRigPose(pose, 0, Math.PI + 0.3, -1, Math.PI / 2, 34, 14, 10);
    expect(pose.tipY).toBeLessThan(0); // port
  });

  it('slides the sail aft with + rake and forward with - rake', () => {
    const centre = (rake: number) => {
      windsurfRigPose(pose, 1, Math.PI - 0.5, 1, 0.35, 34, 14, 10, (rake * 24 * Math.PI) / 180);
      return (pose.footX + pose.tipX + pose.clewX) / 3;
    };
    const mid = centre(0);
    expect(centre(1)).toBeLessThan(mid - 4); // toward the stern (-x)
    expect(centre(-1)).toBeGreaterThan(mid + 4); // toward the bow
    expect(centre(0.5)).toBeGreaterThan(centre(1)); // smooth in between
    expect(centre(0.5)).toBeLessThan(mid);
  });

  it('ignores the rake once the rig lies flat', () => {
    windsurfRigPose(pose, 0, Math.PI - 0.3, 1, Math.PI / 2, 34, 14, 10, 0);
    const tipX = pose.tipX;
    windsurfRigPose(pose, 0, Math.PI - 0.3, 1, Math.PI / 2, 34, 14, 10, 0.4);
    expect(pose.tipX).toBeCloseTo(tipX, 9);
  });

  it('hangs the clew one boom length from the wishbone front', () => {
    windsurfRigPose(pose, 2, Math.PI - 0.6, 1, 0.5, 34, 14, 10);
    expect(Math.hypot(pose.clewX - pose.boomX, pose.clewY - pose.boomY)).toBeCloseTo(14, 9);
    expect(pose.ny).toBeGreaterThan(0);
    expect(pose.nx * pose.bx + pose.ny * pose.by).toBeCloseTo(0, 9);
  });
});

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

describe('Vessels2D.draw', () => {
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

  it('draws every class in every state with finite geometry', () => {
    const bad: string[] = [];
    const ctx = fakeContext(bad);
    const renderer = new Vessels2D();
    const f: VesselFrame2D = createVesselFrame2D();
    const classes: VesselClass[] = ['sloop', 'schooner', 'omega', 'windsurf', 'kite', 'jetski'];
    const states = ['trim', 'luff', 'stall', 'back', 'down'] as const;
    let n = 0;
    f.dt = 0.016;
    for (const vessel of classes) {
      for (const state of states) {
        for (const mode of ['sailing', 'planing', 'anchored', 'sunk', 'capsized', 'kiteDown'] as const) {
          for (const wind of [0, 1.2, Math.PI, -2.4]) {
            f.key = `${vessel}-${n++}`;
            f.vessel = vessel;
            f.windAngleLocal = wind;
            f.leewardSign = Math.sin(wind) < 0 ? -1 : 1;
            f.heel = mode === 'capsized' ? 2.4 : wind > 0 ? 0.6 : -0.3;
            f.main = { deploy: state === 'down' ? 0 : 1, sheet: 0.7, side: 0 };
            f.jib = { deploy: 1, sheet: 0.5, side: state === 'back' ? -1 : 0 };
            f.mainState = state;
            f.jibState = state;
            f.butterfly = state === 'trim' && wind === Math.PI;
            f.sailsDown = mode === 'anchored' || mode === 'sunk' || mode === 'capsized';
            f.sunk = mode === 'sunk';
            f.capsized = mode === 'capsized';
            f.planing = mode === 'planing';
            f.kiteUp = mode !== 'kiteDown';
            f.isPlayer = n % 2 === 0;
            f.phase = n * 0.37;
            f.kiteLineMax = n % 3 === 0 ? 20 : 400;
            // Newer servers: kite azimuth / elevation, rig in the water, rake.
            f.kiteAngle = n % 4 === 0 ? NaN : ((n * 37) % 180) - 90;
            f.kiteElevation = n % 5 === 0 ? NaN : (n * 13) % 91;
            f.kiteZenith = n % 7 === 0;
            f.rigDown = n % 3 === 0 ? null : n % 3 === 1;
            f.rake = ((n % 5) - 2) / 2;
            // Jet ski: throttle astern / idle / ahead, the helm and the speed.
            f.throttle = (n % 3) - 1;
            f.rudder = ((n % 5) - 2) / 2;
            f.speed = n % 7;
            expect(() => renderer.draw(ctx, f)).not.toThrow();
          }
        }
      }
    }
    // Same boards over many frames: tracked kite azimuth (across the window
    // and back), elevation up to the zenith, rake swinging, rig dropped and lifted.
    for (const vessel of ['kite', 'windsurf'] as const) {
      f.vessel = vessel;
      f.key = `tracked-${vessel}`;
      f.sunk = false;
      f.capsized = false;
      f.sailsDown = false;
      f.kiteUp = true;
      f.mainState = 'trim';
      f.main = { deploy: 1, sheet: 0.8, side: 0 };
      for (let i = 0; i < 120; i++) {
        f.windAngleLocal = 1.5;
        f.kiteAngle = Math.sin(i * 0.2) * 85;
        f.kiteElevation = i < 60 ? i * 1.5 : NaN;
        f.kiteZenith = i > 90;
        f.rigDown = i > 100 && i < 110;
        f.rake = Math.sin(i * 0.3);
        // A jump in the middle: pitched in the air, then edge / wave-face cues.
        f.airborne = i >= 30 && i < 60;
        f.pitch = f.airborne ? 40 * Math.sin((i - 30) * 0.2) : 0;
        f.edge = (i % 10) / 9;
        f.ramp = ((i * 7) % 10) / 9;
        // Rate-steered kite (heading round the window, bar tilt), then on foot.
        f.kiteHeading = ((i * 23) % 360) - 180;
        f.kiteSteer = Math.sin(i * 0.15);
        f.walking = i >= 110;
        f.ashore = i >= 115;
        f.speed = i % 2 === 0 ? 0 : 0.3;
        f.engineDown = i % 3 !== 0;
        f.engineOn = i % 2 === 0;
        f.throttle = (i % 3) / 2;
        f.phase = i * 0.04;
        expect(() => renderer.draw(ctx, f)).not.toThrow();
      }
    }
    for (const kind of ['clean', 'flat', 'catapult']) {
      for (const age of [0, 0.3, 0.99, 1, 2, NaN]) {
        drawLandingSplash(ctx, 50, 40, landingSplashRadius(kind) * 40, age);
      }
    }
    drawLandingSplash(ctx, 50, 40, 0, 0.5);
    expect(bad).toEqual([]);
    renderer.forgetMissing(() => false);
  });
});

/** Canvas stand-in that records every call and property write, in order. */
function recordingContext(log: string[]): CanvasRenderingContext2D {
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

describe('keelboat outboard', () => {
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

  const drawLog = (vessel: VesselClass, engineDown: boolean, engineOn: boolean, throttle: number): string[] => {
    const log: string[] = [];
    const f = createVesselFrame2D();
    f.key = 'engine';
    f.vessel = vessel;
    f.windAngleLocal = 1.2;
    f.main = { deploy: 1, sheet: 0.6, side: 0 };
    f.jib = { deploy: 1, sheet: 0.6, side: 0 };
    f.mainState = 'trim';
    f.jibState = 'trim';
    f.phase = 0.7;
    f.engineDown = engineDown;
    f.engineOn = engineOn;
    f.throttle = throttle;
    new Vessels2D().draw(recordingContext(log), f);
    return log;
  };

  it('draws nothing extra while the motor is tilted up and off (sloop unchanged)', () => {
    for (const vessel of ['sloop', 'schooner', 'omega'] as const) {
      const base = drawLog(vessel, false, false, 0);
      expect(drawLog(vessel, false, false, 1)).toEqual(base);
      // Lowered, then running at full throttle: more drawing each time.
      const lowered = drawLog(vessel, true, false, 0);
      const running = drawLog(vessel, true, true, 1);
      expect(lowered.length).toBeGreaterThan(base.length);
      expect(running.length).toBeGreaterThan(lowered.length);
    }
  });

  it('only shows prop wash when lowered and running, longer with the throttle', () => {
    const wash = (log: string[]) => log.filter((c) => c.startsWith('ellipse(')).map((c) => Number(c.slice(8).split(',')[0]));
    const idle = wash(drawLog('sloop', true, true, 0));
    const full = wash(drawLog('sloop', true, true, 1));
    // The sloop draws one ellipse of its own (cockpit at x = -7); wash bubbles are aft of the transom.
    const aft = (xs: number[]) => Math.min(...xs.filter((x) => x < -17));
    expect(aft(full)).toBeLessThan(aft(idle));
    expect(wash(drawLog('sloop', false, true, 1)).filter((x) => x < -17)).toEqual([]);
  });

  it('going astern throws the prop wash forward along the quarter on the motor side', () => {
    const ellipses = (log: string[]) => log.filter((c) => c.startsWith('ellipse(')).map((c) => c.slice(8, -1).split(',').map(Number));
    const mean = (v: number[]) => v.reduce((s, x) => s + x, 0) / v.length;
    for (const vessel of ['sloop', 'schooner', 'omega'] as const) {
      // The hull draws the same ellipses of its own with the motor stopped: the rest is the wash.
      const hull = new Set(drawLog(vessel, true, false, 0).filter((c) => c.startsWith('ellipse(')));
      const wash = (throttle: number) => ellipses(drawLog(vessel, true, true, throttle).filter((c) => !hull.has(c)));
      const ahead = wash(1);
      const astern = wash(-1);
      expect(ahead.length).toBe(6);
      expect(astern.length).toBe(6);
      const xs = astern.map((e) => e[0]);
      // Every bubble forward of where the wash runs ahead, spread up along the hull...
      expect(Math.min(...xs)).toBeGreaterThan(Math.max(...ahead.map((e) => e[0])));
      expect(Math.max(...xs) - Math.min(...xs)).toBeGreaterThan(5);
      // ...and out to the motor's side (starboard, + y).
      expect(mean(astern.map((e) => e[1]))).toBeGreaterThan(mean(ahead.map((e) => e[1])) + 1);
    }
  });
});

describe('jet ski and windsurf in 2D', () => {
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

  /** Numeric arguments of every logged call to `name`. */
  const calls = (log: string[], name: string) =>
    log.filter((c) => c.startsWith(name + '(')).map((c) => c.slice(name.length + 1, -1).split(',').map(Number));

  const jetSki = (setup: (f: VesselFrame2D) => void, frames = 1): string[] => {
    const renderer = new Vessels2D();
    const f = createVesselFrame2D();
    f.key = 'js';
    f.vessel = 'jetski';
    f.windAngleLocal = 1.2;
    f.phase = 0.7;
    setup(f);
    let log: string[] = [];
    for (let i = 0; i < frames; i++) {
      log = [];
      renderer.draw(recordingContext(log), f);
    }
    return log;
  };
  /** Foam of the jet wash: ellipses astern of the transom (sprite x < -9.6). */
  const washX = (log: string[]) => calls(log, 'ellipse').map((a) => a[0]).filter((x) => x < -9.6);

  it('lays out the jet ski between the boards and the dinghy', () => {
    const js = vesselLayout2D('jetski');
    expect(js).not.toBe(vesselLayout2D('sloop'));
    expect(js.overlay).toBeLessThan(1);
    expect(js.bow).toBeGreaterThan(vesselLayout2D('windsurf').bow);
    expect(js.bow).toBeLessThan(vesselLayout2D('omega').bow);
    expect(js.wake).toBeGreaterThanOrEqual(0.4);
    expect(js.wake).toBeLessThan(1);
  });

  it('throws a white jet wash astern with forward throttle, longer at speed; none idle, astern, anchored or sunk', () => {
    const slow = washX(jetSki((f) => Object.assign(f, { throttle: 0.4, speed: 1 })));
    const fast = washX(jetSki((f) => Object.assign(f, { throttle: 1, speed: 6, planing: true })));
    expect(slow.length).toBeGreaterThan(0);
    expect(fast.length).toBeGreaterThan(0);
    expect(Math.min(...fast)).toBeLessThan(Math.min(...slow) - 5);
    expect(washX(jetSki((f) => Object.assign(f, { throttle: 0, speed: 0 })))).toEqual([]);
    expect(washX(jetSki((f) => Object.assign(f, { throttle: -1, speed: 1 })))).toEqual([]);
    expect(washX(jetSki((f) => Object.assign(f, { throttle: 1, speed: 0, sailsDown: true })))).toEqual([]);
    expect(washX(jetSki((f) => Object.assign(f, { throttle: 1, speed: 0, sailsDown: true, sunk: true })))).toEqual([]);
  });

  it('no sail and no heel wedge: the rider (helmet) leans into the turn, gone when sunk, swimming when capsized', () => {
    const helmetY = (log: string[]) => calls(log, 'arc').filter((a) => a[2] === 1).map((a) => a[1]);
    const right = helmetY(jetSki((f) => Object.assign(f, { throttle: 0.7, speed: 4, rudder: 1, heel: 0.6 })));
    const left = helmetY(jetSki((f) => Object.assign(f, { throttle: 0.7, speed: 4, rudder: -1, heel: -0.6 })));
    expect(right.length).toBe(1);
    expect(right[0]).toBeGreaterThan(0.5); // to starboard (+y)
    expect(left[0]).toBeLessThan(-0.5);
    const sunk = jetSki((f) => Object.assign(f, { sunk: true, sailsDown: true }));
    expect(helmetY(sunk)).toEqual([]);
    // Capsized: the hull on its side and the rider swimming beside it (his head, radius 0.9).
    const capsized = jetSki((f) => Object.assign(f, { capsized: true, sailsDown: true, heel: 1.2 }));
    expect(calls(capsized, 'arc').some((a) => a[2] === 0.9)).toBe(true);
    // No rig: heeled hard it still draws no sheared (heeled) sail rig, as the sail boats do.
    const heeled = jetSki((f) => Object.assign(f, { throttle: 1, speed: 6, heel: 1 }));
    expect(heeled.some((c) => c.startsWith('transform('))).toBe(false);
    expect(jetSki((f) => Object.assign(f, { vessel: 'omega', heel: 1 })).some((c) => c.startsWith('transform('))).toBe(true);
  });

  describe('windsurf rig', () => {
    it('is raked to windward: a few degrees slogging, well over on the plane', () => {
      expect(windsurfWindwardLeanDeg(0, 0)).toBeCloseTo(4, 9);
      expect(windsurfWindwardLeanDeg(1, 0)).toBeCloseTo(12, 9);
      expect(windsurfWindwardLeanDeg(0, 1)).toBeCloseTo(14, 9);
      expect(windsurfWindwardLeanDeg(1, 1)).toBeCloseTo(24, 9);
      expect(windsurfWindwardLeanDeg(0.5, 0.5)).toBeGreaterThan(windsurfWindwardLeanDeg(0.5, 0));
      expect(windsurfWindwardLeanDeg(0.8, 1)).toBeGreaterThan(windsurfWindwardLeanDeg(0.4, 1));
      expect(windsurfWindwardLeanDeg(NaN, NaN)).toBe(4);
      expect(windsurfWindwardLeanDeg(5, -1)).toBe(12);
    });

    /** Draws a windsurfer for a second of frames: mast tip (y) and rider (y) seen from above. */
    const windsurf = (setup: (f: VesselFrame2D) => void) => {
      const renderer = new Vessels2D();
      const f = createVesselFrame2D();
      f.key = 'ws';
      f.vessel = 'windsurf';
      f.windAngleLocal = Math.PI / 2; // blowing toward starboard (+y): windward is -y
      f.leewardSign = 1;
      f.heel = 0.4; // server heel is leeward-signed
      f.main = { deploy: 1, sheet: 0.8, side: 0 };
      f.mainState = 'trim';
      f.rigDown = false;
      setup(f);
      let log: string[] = [];
      for (let i = 0; i < 90; i++) {
        log = [];
        f.phase = i * 0.04;
        renderer.draw(recordingContext(log), f);
      }
      // The mast: the light stroke over its dark outline, foot -> tip.
      const at = log.indexOf('strokeStyle=#f2f4f6');
      const tip = log.slice(at).find((c) => c.startsWith('lineTo('))!;
      const tipY = Number(tip.slice(7, -1).split(',')[1]);
      const rider = calls(log, 'ellipse').find((a) => a[2] === 1.85 && a[3] === 1.05)!;
      return { tipY, riderY: rider[1] };
    };

    it('puts the mast tip and the rider on the windward side while the sail draws, further out on the plane', () => {
      const slog = windsurf(() => undefined);
      const plane = windsurf((f) => {
        f.planing = true;
        f.speed = 5;
      });
      expect(slog.tipY).toBeLessThan(0);
      expect(plane.tipY).toBeLessThan(slog.tipY);
      expect(slog.riderY).toBeLessThan(0);
      expect(plane.riderY).toBeLessThan(slog.riderY);
      // The rider hangs out beyond the boom (the rig leans over him, he leans further).
      expect(plane.riderY).toBeLessThan(-4);
      // Mirrored on the other tack.
      const port = windsurf((f) => {
        f.windAngleLocal = -Math.PI / 2;
        f.leewardSign = -1;
        f.heel = -0.4;
        f.planing = true;
      });
      expect(port.tipY).toBeCloseTo(-plane.tipY, 1);
      expect(port.riderY).toBeGreaterThan(4);
      // Luffing (uphauled) the rig still flags to leeward.
      const luff = windsurf((f) => {
        f.mainState = 'luff';
        f.heel = 0;
      });
      expect(luff.tipY).toBeGreaterThan(0);
    });
  });
});

describe('2D navigation lights at night (handbook pp. 81-85)', () => {
  type Lamp = { rgb: string; x: number; y: number };

  /** Records each lamp core: a solid-colour fill and the arc it filled. */
  function lampCtx() {
    const lamps: Lamp[] = [];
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
        }
      },
    };
    for (const m of ['save', 'restore', 'beginPath']) {
      ctx[m] = () => undefined;
    }
    return { ctx: ctx as unknown as CanvasRenderingContext2D, lamps };
  }

  const BX = 300;
  const BY = 200;
  const draw = (vessel: VesselClass | string, state: NavLightState2D, lamps = 1, heading = 0) => {
    const r = lampCtx();
    drawNavLights2D(r.ctx, vessel, state, BX, BY, heading, 1.2, lamps);
    return r.lamps;
  };
  const colours = (ls: Lamp[]) => ls.map((l) => l.rgb).sort();
  const { red, green, white } = NAV_LIGHT_RGB_2D;

  it('shows nothing by day, so the daytime look is unchanged', () => {
    for (const vessel of ['sloop', 'schooner', 'omega'] as const) {
      for (const lamps of [0, 0.03, Number.NaN]) {
        expect(draw(vessel, {}, lamps)).toEqual([]);
        expect(draw(vessel, { anchored: true, engineOn: true }, lamps)).toEqual([]);
      }
    }
  });

  it('under way: red to port and green to starboard at the bow, white astern', () => {
    for (const vessel of ['sloop', 'schooner', 'omega'] as const) {
      // Heading east (0): port is up the screen (-y), starboard down (+y).
      const ls = draw(vessel, {});
      expect(colours(ls)).toEqual([green, red, white].sort());
      const r = ls.find((l) => l.rgb === red)!;
      const g = ls.find((l) => l.rgb === green)!;
      const w = ls.find((l) => l.rgb === white)!;
      expect(r.y).toBeLessThan(BY);
      expect(g.y).toBeGreaterThan(BY);
      expect(r.x).toBeCloseTo(g.x, 9);
      expect(r.x).toBeGreaterThan(BX); // forward
      expect(w.x).toBeLessThan(BX); // stern
      expect(w.y).toBeCloseTo(BY, 9);

      // Heading south (+90 deg on screen): port is now to the east (+x).
      const south = draw(vessel, {}, 1, Math.PI / 2);
      expect(south.find((l) => l.rgb === red)!.x).toBeGreaterThan(BX);
      expect(south.find((l) => l.rgb === green)!.x).toBeLessThan(BX);
      expect(south.find((l) => l.rgb === white)!.y).toBeLessThan(BY);
    }
  });

  it('adds the white masthead light only with the engine running', () => {
    for (const vessel of ['sloop', 'schooner', 'omega'] as const) {
      const ls = draw(vessel, { engineOn: true });
      expect(colours(ls)).toEqual([green, red, white, white].sort());
      const whites = ls.filter((l) => l.rgb === white);
      // Masthead on the mast (forward of the stern light, on the centreline).
      expect(Math.max(...whites.map((l) => l.x))).toBeGreaterThan(Math.min(...whites.map((l) => l.x)));
      expect(whites.every((l) => Math.abs(l.y - BY) < 1e-9)).toBe(true);
    }
  });

  it('shows one white all-round light at anchor, nothing capsized or sunk, nothing on boards', () => {
    for (const vessel of ['sloop', 'schooner', 'omega'] as const) {
      expect(colours(draw(vessel, { anchored: true }))).toEqual([white]);
      expect(colours(draw(vessel, { anchored: true, engineOn: true }))).toEqual([white]);
      expect(draw(vessel, { capsized: true })).toEqual([]);
      expect(draw(vessel, { sunk: true, anchored: true })).toEqual([]);
    }
    for (const vessel of ['windsurf', 'kite', 'unknown']) {
      expect(draw(vessel, {})).toEqual([]);
      expect(draw(vessel, { anchored: true })).toEqual([]);
    }
  });

  it('lights the jet ski like a small power boat: sidelights and stern light, one white light at anchor', () => {
    const ls = draw('jetski', {});
    expect(colours(ls)).toEqual([green, red, white].sort());
    const r = ls.find((l) => l.rgb === red)!;
    const w = ls.find((l) => l.rgb === white)!;
    expect(r.y).toBeLessThan(BY);
    expect(r.x).toBeGreaterThan(w.x);
    expect(colours(draw('jetski', { anchored: true }))).toEqual([white]);
    expect(draw('jetski', { capsized: true })).toEqual([]);
    expect(draw('jetski', { sunk: true })).toEqual([]);
  });

  it('dims with the dusk and keeps the lamps a few pixels wide at any zoom', () => {
    const alpha = (lamps: number) => {
      const r = lampCtx();
      const fills: string[] = [];
      const ctx = r.ctx as unknown as Record<string, unknown>;
      const fill = ctx['fill'] as () => void;
      ctx['fill'] = () => {
        if (typeof ctx['fillStyle'] === 'string') fills.push(ctx['fillStyle'] as string);
        fill();
      };
      drawNavLights2D(r.ctx, 'sloop', {}, BX, BY, 0, 1.2, lamps);
      return Number(/, ([\d.]+)\)$/.exec(fills[0])![1]);
    };
    expect(alpha(0.3)).toBeLessThan(alpha(1));
    expect(alpha(1)).toBeLessThanOrEqual(1);

    const radii: number[] = [];
    for (const scale of [0.1, 1, 20]) {
      const ctx: Record<string, unknown> = {
        createRadialGradient: () => ({ addColorStop: () => undefined }),
        arc: (_x: number, _y: number, rad: number) => radii.push(rad),
      };
      for (const m of ['save', 'restore', 'beginPath', 'fill']) ctx[m] = () => undefined;
      drawNavLights2D(ctx as unknown as CanvasRenderingContext2D, 'sloop', {}, BX, BY, 0, scale, 1);
    }
    expect(Math.min(...radii)).toBeGreaterThanOrEqual(1.3);
    expect(Math.max(...radii)).toBeLessThan(12);
  });
});
