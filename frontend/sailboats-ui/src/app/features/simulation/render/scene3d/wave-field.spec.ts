import { BREAKER_RATIO, Bathymetry, DEEP_WATER, SHOAL_GAIN, WaveField, seaHeightScale } from './wave-field';

/** A beach along x: dry up to x = 10, then the bottom falls away at `slope` per unit. */
function beach(slope = 0.2, cell = 0.25): Bathymetry {
  const cols = 161; // x 0..40
  const rows = 81; // z 0..20
  const depth = new Float32Array(cols * rows);
  for (let j = 0; j < rows; j++) {
    for (let i = 0; i < cols; i++) {
      depth[j * cols + i] = Math.max(0, (i * cell - 10) * slope);
    }
  }
  return { cols, rows, cell, x0: 0, z0: 0, depth };
}

function flat(depth: number): Bathymetry {
  const d = new Float32Array(41 * 41).fill(depth);
  return { cols: 41, rows: 41, cell: 1, x0: 0, z0: 0, depth: d };
}

/** A gale: 16 game knots (40 kn on the HUD) and its 6 m Beaufort sea. */
function storm(waves: WaveField): void {
  waves.setWind(70, 16);
  waves.setSea(6, 6.9);
}

/** Highest crest and deepest trough at a point over a few wave periods. */
function swing(waves: WaveField, x: number, z: number): { crest: number; trough: number } {
  let crest = -Infinity;
  let trough = Infinity;
  for (let t = 0; t < 40; t += 0.07) {
    const h = waves.height(x, z, t);
    crest = Math.max(crest, h);
    trough = Math.min(trough, h);
  }
  return { crest, trough };
}

describe('WaveField', () => {
  it('is the same open sea as before without a lake bed, or over deep water', () => {
    const open = new WaveField();
    open.setWind(35, 6);
    open.setSea(0.6, 3.5);
    const deep = new WaveField();
    deep.setWind(35, 6);
    deep.setSea(0.6, 3.5);
    deep.setBathymetry(flat(30));
    expect(open.shoalDepth(3, 4)).toBe(DEEP_WATER);
    expect(open.amplitudeFactor(DEEP_WATER)).toBe(1);
    for (const [x, z, t] of [[3, 4, 0], [12.5, 7.25, 3.1], [20, 30, 11.7], [33.3, 2.2, 0.4]]) {
      const h = open.height(x, z, t);
      expect(Math.abs(h)).toBeLessThanOrEqual(open.amplitude + 1e-9);
      expect(deep.height(x, z, t)).toBeCloseTo(h, 12);
    }
    // Three sines: the swell alone swings the surface by more than half the amplitude.
    const s = swing(open, 5, 5);
    expect(s.crest).toBeGreaterThan(open.amplitude * 0.6);
    expect(s.trough).toBeLessThan(-open.amplitude * 0.6);
  });

  it('samples a whole grid exactly like single points, with matching normals', () => {
    for (const bed of [null, beach(0.12)]) {
      const waves = new WaveField();
      storm(waves);
      waves.setBathymetry(bed);
      waves.setShoalReach(0.5);
      const cols = 41;
      const rows = 23;
      const step = 0.5;
      const x0 = 6;
      const z0 = 3;
      const t = 4.3;
      const pos = new Float32Array(cols * rows * 3);
      const nrm = new Float32Array(cols * rows * 3);
      let shoal: Float32Array | null = null;
      if (bed) {
        shoal = new Float32Array(cols * rows * 3);
        for (let j = 0, o = 0; j < rows; j++) {
          for (let i = 0; i < cols; i++, o += 3) {
            const x = x0 + i * step;
            const z = z0 + j * step;
            shoal[o] = waves.shoalDepth(x, z);
            shoal[o + 1] = (waves.shoalDepth(x + 0.25, z) - waves.shoalDepth(x - 0.25, z)) / 0.5;
            shoal[o + 2] = (waves.shoalDepth(x, z + 0.25) - waves.shoalDepth(x, z - 0.25)) / 0.5;
          }
        }
      }
      waves.sampleGrid(x0, z0, step, cols, rows, t, pos, nrm, shoal);
      const one = new Float32Array(3);
      const oneN = new Float32Array(3);
      for (let j = 0, o = 0; j < rows; j++) {
        for (let i = 0; i < cols; i++, o += 3) {
          const x = x0 + i * step;
          const z = z0 + j * step;
          expect(pos[o + 1]).toBeCloseTo(waves.height(x, z, t), 5);
          waves.sampleInto(x, z, t, one, oneN, 0);
          expect(pos[o + 1]).toBeCloseTo(one[1], 5);
          expect(nrm[o]).toBeCloseTo(oneN[0], 4);
          expect(nrm[o + 1]).toBeCloseTo(oneN[1], 4);
          expect(nrm[o + 2]).toBeCloseTo(oneN[2], 4);
          expect(Math.hypot(nrm[o], nrm[o + 1], nrm[o + 2])).toBeCloseTo(1, 5);
        }
      }
    }
  });

  it('gives normals that follow the surface, in open water and over the shoals', () => {
    const waves = new WaveField();
    storm(waves);
    waves.setBathymetry(beach(0.1));
    waves.setShoalReach(0.5);
    const pos = new Float32Array(3);
    const nrm = new Float32Array(3);
    const e = 0.01;
    for (const [x, z] of [[14.3, 6.2], [17.1, 9.4], [22.7, 12.9], [36, 5]]) {
      waves.sampleInto(x, z, 2.2, pos, nrm, 0);
      const hx = (waves.height(x + e, z, 2.2) - waves.height(x - e, z, 2.2)) / (2 * e);
      const hz = (waves.height(x, z + e, 2.2) - waves.height(x, z - e, 2.2)) / (2 * e);
      // The normal is (-dh/dx, 1, -dh/dz), normalised.
      expect(-nrm[0] / nrm[1]).toBeCloseTo(hx, 2);
      expect(-nrm[2] / nrm[1]).toBeCloseTo(hz, 2);
    }
  });

  it('never washes over the land and never bares the seabed', () => {
    const waves = new WaveField();
    storm(waves);
    const bed = beach(0.2);
    waves.setBathymetry(bed);
    waves.setShoalReach(1.25);
    // A real storm sea: crests some 3 m (0.6 units) above the mean, 6 m crest to trough.
    expect(waves.amplitude).toBeGreaterThan(0.6);
    for (let x = 0; x <= 40; x += 0.37) {
      const depthHere = Math.max(0, (x - 10) * 0.2);
      const { crest, trough } = swing(waves, x, 10);
      if (x <= 10) {
        // Dry land: the water lies flat under it.
        expect(Math.abs(crest)).toBe(0);
        expect(Math.abs(trough)).toBe(0);
      }
      // A trough always leaves most of the water over the bottom ...
      expect(trough).toBeGreaterThanOrEqual(-BREAKER_RATIO * depthHere - 1e-9);
      // ... and a crest is no taller than the depth allows (a little more where it peaks up).
      expect(crest).toBeLessThanOrEqual(BREAKER_RATIO * depthHere * 1.25 + 1e-9);
    }
    // Within the reach of the shore the water is still: no quad touching land carries a wave.
    expect(Math.abs(swing(waves, 11, 10).crest)).toBe(0);
    expect(waves.shoalDepth(11, 10)).toBe(0);
    expect(waves.shoalDepth(14, 10)).toBeGreaterThan(0);
    // Outside the bathymetry is dry land too.
    expect(Math.abs(waves.height(-5, 10, 1))).toBe(0);
    expect(Math.abs(waves.height(20, 300, 1))).toBe(0);
  });

  it('piles the waves up before they break, then lets them die on the beach', () => {
    const waves = new WaveField();
    waves.setWind(0, 5); // fair-weather sea, blowing along +x
    waves.setBathymetry(beach(0.05));
    waves.setShoalReach(0.5);
    const open = waves.amplitude;
    const breaking = waves.breakingDepth;
    expect(breaking).toBeCloseTo(open / BREAKER_RATIO, 9);
    // Amplitude factor along the depth: 1 in open water, a hump, then down to nothing.
    expect(waves.amplitudeFactor(breaking * 5)).toBe(1);
    const hump = waves.amplitudeFactor(breaking * 1.28);
    expect(hump).toBeGreaterThan(1.2);
    expect(hump).toBeLessThanOrEqual(1 + SHOAL_GAIN);
    expect(waves.amplitudeFactor(breaking * 0.5)).toBeCloseTo(0.5, 9);
    expect(waves.amplitudeFactor(0)).toBe(0);
    let last = -1;
    for (let d = 0; d <= breaking * 1.2; d += breaking / 20) {
      const f = waves.amplitudeFactor(d);
      expect(f).toBeGreaterThanOrEqual(last);
      last = f;
    }
    // On the water: taller, peaked crests in the shoaling band than out in the open, flat at the waterline.
    const far = swing(waves, 38, 10);
    const xPile = 10 + (breaking * 1.3) / 0.05 + 0.5;
    const piled = swing(waves, xPile, 10);
    expect(piled.crest).toBeGreaterThan(far.crest * 1.2);
    expect(piled.crest).toBeGreaterThan(-piled.trough * 1.15); // sharp crests, flat troughs
    const lapping = swing(waves, 11.2, 10);
    expect(lapping.crest).toBeLessThan(far.crest * 0.25);
  });

  it('draws the sea to scale: a gale sea of the Beaufort scale stands metres high, a calm only ripples', () => {
    const METRES_PER_UNIT = 5;
    const crestToTrough = (height: number, knots: number): number => {
      const waves = new WaveField();
      waves.setWind(70, knots / 2.5); // the server's game knots
      waves.setSea(height, 2 + 2 * Math.sqrt(height));
      return 2 * waves.amplitude * METRES_PER_UNIT;
    };
    // Fair breeze (Beaufort 4, ~15 kn, 1.3 m): the sea the base look always drew.
    expect(crestToTrough(1.33, 15)).toBeGreaterThan(1.2);
    expect(crestToTrough(1.33, 15)).toBeLessThan(1.8);
    // Gale (Beaufort 8, 37 kn, 5.5 m) and storm (Beaufort 10, 52 kn, 9 m): to scale, give or take the gusts.
    expect(crestToTrough(5.5, 37)).toBeGreaterThan(5);
    expect(crestToTrough(5.5, 37)).toBeLessThan(8);
    expect(crestToTrough(9, 52)).toBeGreaterThan(8.5);
    expect(crestToTrough(9, 52)).toBeLessThan(13);
    // A calm (Beaufort 2): well under a metre.
    expect(crestToTrough(0.2, 5)).toBeLessThan(1);
    expect(seaHeightScale(0.2)).toBeLessThan(seaHeightScale(1.33));
    expect(seaHeightScale(20)).toBe(seaHeightScale(16)); // capped
  });

  it('recomputes the shoal depths when the bed or the reach changes', () => {
    const waves = new WaveField();
    const r0 = waves.shoalRevision;
    const bed = beach();
    waves.setBathymetry(bed);
    expect(waves.shoalRevision).toBeGreaterThan(r0);
    expect(waves.hasBathymetry).toBe(true);
    const r1 = waves.shoalRevision;
    waves.setBathymetry(bed); // same bed: nothing to do
    waves.setShoalReach(1);
    expect(waves.shoalRevision).toBe(r1);
    const near = waves.shoalDepth(12, 10);
    waves.setShoalReach(0.25);
    expect(waves.shoalRevision).toBeGreaterThan(r1);
    expect(waves.shoalDepth(12, 10)).toBeGreaterThan(near); // a shorter reach sees less of the shore
    waves.setBathymetry(null);
    expect(waves.hasBathymetry).toBe(false);
    expect(waves.shoalDepth(12, 10)).toBe(DEEP_WATER);
  });
});

describe('WaveField driven by step()', () => {
  const FRAME = 1 / 60;

  /** A sea that has been running for `seconds` of scene time, stepped every frame. */
  function running(seconds: number, focusX: number, focusZ: number): WaveField {
    const waves = new WaveField();
    waves.setWind(70, 9);
    waves.setSea(1.2, 4.2);
    for (let t = 0; t <= seconds; t += FRAME) {
      waves.step(t, focusX, focusZ);
    }
    return waves;
  }

  /** Largest height change between two frames over the area around the focus. */
  function frameJump(waves: WaveField, t: number, fx: number, fz: number, change: () => void): number {
    const before: number[] = [];
    for (let dx = -40; dx <= 40; dx += 4) {
      for (let dz = -40; dz <= 40; dz += 4) {
        before.push(waves.height(fx + dx, fz + dz, t));
      }
    }
    change();
    waves.step(t + FRAME, fx, fz);
    let worst = 0;
    let n = 0;
    for (let dx = -40; dx <= 40; dx += 4) {
      for (let dz = -40; dz <= 40; dz += 4) {
        worst = Math.max(worst, Math.abs(waves.height(fx + dx, fz + dz, t + FRAME) - before[n++]));
      }
    }
    return worst;
  }

  it('does not jump when the weather updates, even after a long session far from the origin', () => {
    const fx = 180;
    const fz = 95;
    const t = 1800; // half an hour into the session
    // Calm frame-to-frame change of the running sea, for reference.
    const calm = frameJump(running(t, fx, fz), t, fx, fz, () => undefined);
    // The server rounds the wave period to 0.01 s and moves the wind a little every second.
    const waves = running(t, fx, fz);
    const update = frameJump(waves, t, fx, fz, () => {
      waves.setSea(1.21, 4.21);
      waves.setWind(70.8, 9.6);
    });
    expect(update).toBeLessThan(calm * 1.3 + 0.002);

    // The stateless sea (no step) re-phases everything on the same update.
    const old = new WaveField();
    old.setWind(70, 9);
    old.setSea(1.2, 4.2);
    const before = old.height(fx + 20, fz, t);
    old.setSea(1.21, 4.21);
    expect(Math.abs(old.height(fx + 20, fz, t) - before)).toBeGreaterThan(update * 3);
  });

  it('still reaches the new sea state, just over a few seconds', () => {
    const waves = running(10, 50, 50);
    const start = waves.amplitude;
    waves.setSea(2.4, 6);
    waves.setWind(70, 9);
    let t = 10;
    waves.step((t += FRAME), 50, 50);
    expect(waves.amplitude).toBeLessThan(start * 1.05); // eased, not snapped
    for (; t < 40; t += FRAME) {
      waves.step(t, 50, 50);
    }
    const target = new WaveField();
    target.setWind(70, 9);
    target.setSea(2.4, 6);
    expect(waves.amplitude).toBeCloseTo(target.amplitude, 2);
  });

  it('keeps moving at the wave speed and survives a stalled frame or a clock reset', () => {
    const waves = running(5, 0, 0);
    const a = waves.height(3, 4, 5);
    waves.step(5.5, 0, 0);
    expect(waves.height(3, 4, 5.5)).not.toBeCloseTo(a, 4); // the sea moves
    waves.step(30, 0, 0); // a tab in the background: one capped step, no blow-up
    waves.step(2, 0, 0); // clock went back: no step backwards in time
    const h = waves.height(3, 4, 2);
    expect(Number.isFinite(h)).toBe(true);
    expect(Math.abs(h)).toBeLessThanOrEqual(waves.amplitude * (1 + SHOAL_GAIN) + 1e-9);
  });

  it('takes over from the stateless clock without a seam', () => {
    const waves = new WaveField();
    waves.setWind(70, 9);
    waves.setSea(1.2, 4.2);
    const before = waves.height(12, -7, 321.5);
    waves.step(321.5, 12, -7);
    expect(waves.height(12, -7, 321.5)).toBeCloseTo(before, 9);
  });
});

describe('WaveField drawing the server sea', () => {
  const E = 1_700_000_000_000;
  const fair = { epoch: E, direction: 90, kScale: 1, swell: 1, ripple: 1 };

  it('draws the server sea exactly: the same surface at the same server time (SeaStateTest golden value)', () => {
    const w = new WaveField();
    expect(w.setServerSea([fair], 10, E + 2500, 0)).toBe(true);
    expect(w.serverDriven).toBe(true);
    expect(w.height(3, 4, 10)).toBeCloseTo(-0.0508027, 6);
    // One scene second later is one server second later.
    const later = new WaveField();
    later.setServerSea([fair], 0, E + 3500, 0);
    expect(w.height(3, 4, 11)).toBeCloseTo(later.height(3, 4, 0), 9);
    expect(w.amplitude).toBeCloseTo(0.133, 9);
  });

  it('samples points and grids of the server sea consistently with its height', () => {
    const w = new WaveField();
    w.setServerSea([fair, { epoch: E + 9000, direction: 150, kScale: 0.8, swell: 0.6, ripple: 0.5 }], 5, E + 20_000, 0);
    const cols = 5;
    const rows = 4;
    const pos = new Float32Array(3 * cols * rows);
    const nrm = new Float32Array(3 * cols * rows);
    w.sampleGrid(2, 3, 0.7, cols, rows, 5, pos, nrm, null);
    const one = new Float32Array(3);
    const oneN = new Float32Array(3);
    for (let j = 0; j < rows; j++) {
      for (let i = 0; i < cols; i++) {
        const o = 3 * (j * cols + i);
        const x = 2 + i * 0.7;
        const z = 3 + j * 0.7;
        expect(pos[o + 1]).toBeCloseTo(w.height(x, z, 5), 5);
        w.sampleInto(x, z, 5, one, oneN, 0);
        expect(one[1]).toBeCloseTo(pos[o + 1], 5);
        // The normal leans away from the uphill side.
        const e = 1e-3;
        const hx = (w.height(x + e, z, 5) - w.height(x - e, z, 5)) / (2 * e);
        expect(nrm[o] / nrm[o + 1]).toBeCloseTo(-hx, 3);
      }
    }
  });

  it('eases the amplitudes toward each snapshot and lets a dead system die away', () => {
    const w = new WaveField();
    w.setServerSea([fair], 0, E + 1000, 0);
    w.setServerSea([{ ...fair, swell: 2, ripple: 2 }], 0.1, E + 1100, 0.1);
    expect(w.amplitude).toBeGreaterThan(0.133);
    expect(w.amplitude).toBeLessThan(0.266);
    // The system is gone from the snapshot: it fades out instead of vanishing.
    w.setServerSea([], 0.2, E + 1200, 0.1);
    expect(w.amplitude).toBeGreaterThan(0);
    for (let i = 0; i < 100; i++) {
      w.setServerSea([], 0.3 + i * 0.1, E + 1300 + i * 100, 0.1);
    }
    expect(w.amplitude).toBe(0);
    expect(w.height(1, 2, 10)).toBe(0);
  });

  it('keeps the local sea until there is a server clock, and on the ice draws nothing', () => {
    const w = new WaveField();
    expect(w.setServerSea([fair], 0, Number.NaN, 0)).toBe(false);
    expect(w.serverDriven).toBe(false);
    w.setServerSea([fair], 0, E, 0);
    w.setFrozen(true);
    expect(w.height(3, 4, 0)).toBe(0);
    w.clearServerSea();
    expect(w.serverDriven).toBe(false);
  });
});

describe('WaveField over a surf spot', () => {
  const E = 1_700_000_000_000;
  const fair = { epoch: E, direction: 90, kScale: 1, swell: 1, ripple: 1 };
  const spot = [{ id: 's', name: 'Rafa', kind: 'reef' as const, x: 20, y: 20, radius: 6 }];

  it('draws bigger waves over the spot, the open sea unchanged far from it, and normals that follow the height', () => {
    const plain = new WaveField();
    plain.setServerSea([fair], 10, E + 2500, 0);
    const reef = new WaveField();
    reef.setServerSea([fair], 10, E + 2500, 0);
    reef.setSurfSpots(spot);
    // Deep water everywhere: the bed does not shoal anything, so only the spot's boost counts.
    plain.setBathymetry(flat(100));
    reef.setBathymetry(flat(100));
    expect(reef.height(2, 3, 10)).toBe(plain.height(2, 3, 10));
    // The boost scales the whole surface where the bed is deep (the reef's own depth is baked into the bathymetry, see buildBathymetry).
    let maxPlain = 0;
    let maxReef = 0;
    for (let z = 14; z <= 26; z += 0.1) {
      maxPlain = Math.max(maxPlain, Math.abs(plain.height(20, z, 10)));
      maxReef = Math.max(maxReef, Math.abs(reef.height(20, z, 10)));
    }
    expect(maxReef).toBeGreaterThan(2.5 * maxPlain);
    // sampleInto agrees with height at a point on the reef's flank.
    const pos = new Float32Array(3);
    const nrm = new Float32Array(3);
    reef.sampleInto(20, 17.3, 10, pos, nrm, 0);
    expect(pos[1]).toBeCloseTo(reef.height(20, 17.3, 10), 5);
    expect(Math.hypot(nrm[0], nrm[1], nrm[2])).toBeCloseTo(1, 5);
  });
});
