import { WindowVec, kiteHeadingOf, kiteNoseVector, parkedKiteHeading } from './sim-render-utils';

// Window axes: d = downwind, r = to the right (seen from behind looking downwind), u = up.
describe('kite leading edge (kiteHeading in the kite frame)', () => {
  const v: WindowVec = { d: 0, r: 0, u: 0 };

  it('points up toward the zenith at 0, to a larger azimuth at +90, at the water at 180', () => {
    kiteNoseVector(0, 0, 0, v); // low in the middle of the window
    expect(v.u).toBeCloseTo(1, 9);
    kiteNoseVector(0, 0, 90, v);
    expect(v.r).toBeCloseTo(1, 9);
    kiteNoseVector(0, 0, 180, v);
    expect(v.u).toBeCloseTo(-1, 9);
  });

  it('is square to the lines and of unit length anywhere on the window', () => {
    for (const a of [-80, -30, 0, 45, 88]) {
      for (const e of [0, 20, 60, 89, 90]) {
        for (const h of [-170, -90, 0, 35, 120]) {
          kiteNoseVector(a, e, h, v);
          const ar = (a * Math.PI) / 180;
          const er = (e * Math.PI) / 180;
          const p = { d: Math.cos(er) * Math.cos(ar), r: Math.cos(er) * Math.sin(ar), u: Math.sin(er) };
          expect(Math.hypot(v.d, v.r, v.u)).toBeCloseTo(1, 9);
          expect(v.d * p.d + v.r * p.r + v.u * p.u).toBeCloseTo(0, 9);
          expect(kiteHeadingOf(v, a, e)).toBeCloseTo(h, 6); // and back
        }
      }
    }
  });

  it('parks level into the wind at the edge (wingtip over wingtip), wings level overhead', () => {
    // At the right edge of the window, low: level and pointing out of the window - upwind.
    expect(parkedKiteHeading(85, 20)).toBeCloseTo(90, 9);
    kiteNoseVector(90, 20, parkedKiteHeading(90, 20), v);
    expect(v.u).toBeCloseTo(0, 9);
    expect(v.d).toBeCloseTo(-1, 9);
    expect(parkedKiteHeading(-60, 35)).toBeCloseTo(-90, 9);
    // Overhead: leading edge straight into the (apparent) wind.
    kiteNoseVector(0, 90, parkedKiteHeading(0, 90), v);
    expect(v.d).toBeCloseTo(-1, 9);
    const shift = 30; // the apparent wind turned the window 30 deg to the right
    kiteNoseVector(10, 90, parkedKiteHeading(10, 90, shift), v);
    expect(v.d).toBeCloseTo(-Math.cos((shift * Math.PI) / 180), 6);
    expect(v.r).toBeCloseTo(-Math.sin((shift * Math.PI) / 180), 6);
  });
});
