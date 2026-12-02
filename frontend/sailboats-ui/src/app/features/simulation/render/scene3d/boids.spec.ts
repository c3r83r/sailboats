import { mulberry32 } from '../town-layout';
import { Boids, GULL_BOIDS, GroundAt } from './boids';

const HZ = 15;

/** One flock of `n` birds scattered round (0, y, 0), each flying its own random way. */
function scattered(n: number, radius: number, y: number, seed: number, tuning = GULL_BOIDS, ground: GroundAt | null = null): Boids {
  const b = new Boids(1, n, ground, tuning);
  const rand = mulberry32(seed);
  b.place(0, n, 0, y, 0, 0, radius, rand);
  for (let i = 0; i < n; i++) {
    const a = rand() * Math.PI * 2;
    b.vx[i] = Math.cos(a) * tuning.cruiseSpeed;
    b.vz[i] = Math.sin(a) * tuning.cruiseSpeed;
  }
  return b;
}

/** |mean of the unit headings|: 1 = all fly the same way, ~0 = every which way. */
function polarisation(b: Boids): number {
  let sx = 0;
  let sz = 0;
  const n = b.size[0];
  for (let i = 0; i < n; i++) {
    const s = Math.hypot(b.vx[i], b.vz[i]);
    sx += b.vx[i] / s;
    sz += b.vz[i] / s;
  }
  return Math.hypot(sx, sz) / n;
}

function spread(b: Boids): number {
  const n = b.size[0];
  let cx = 0;
  let cy = 0;
  let cz = 0;
  for (let i = 0; i < n; i++) {
    cx += b.x[i] / n;
    cy += b.y[i] / n;
    cz += b.z[i] / n;
  }
  let d = 0;
  for (let i = 0; i < n; i++) {
    d += Math.hypot(b.x[i] - cx, b.y[i] - cy, b.z[i] - cz) / n;
  }
  return d;
}

function speed(b: Boids, i: number): number {
  return Math.hypot(b.vx[i], b.vy[i], b.vz[i]);
}

describe('Boids (flocking gulls)', () => {
  it('pulls a scattered flock together and lines up its headings', () => {
    // Pure flocking: no home to circle, just the three rules (scattered within sight of each other).
    const b = scattered(12, 3.5, 8, 3, { ...GULL_BOIDS, goal: 0 });
    b.low[0] = 4;
    b.high[0] = 12;
    const before = { pol: polarisation(b), spread: spread(b) };
    for (let k = 0; k < 40 * HZ; k++) {
      b.step(1 / HZ);
    }
    expect(before.pol).toBeLessThan(0.5);
    expect(polarisation(b)).toBeGreaterThan(0.95);
    expect(spread(b)).toBeLessThan(before.spread);
    expect(spread(b)).toBeLessThan(3);
  });

  it('keeps the birds apart: none stays closer than the separation distance for long', () => {
    const n = 14;
    const b = scattered(n, 0.6, 6, 7);
    b.orbit[0] = 5;
    b.low[0] = 4;
    b.high[0] = 9;
    const rs = GULL_BOIDS.separationRadius;
    const close = new Float32Array(n * n);
    let longest = 0;
    let samples = 0;
    let tooClose = 0;
    for (let k = 0; k < 90 * HZ; k++) {
      b.step(1 / HZ);
      if (k < 5 * HZ) {
        continue; // the bunch they started in breaks up first
      }
      for (let i = 0; i < n; i++) {
        for (let j = i + 1; j < n; j++) {
          const d = Math.hypot(b.x[i] - b.x[j], b.y[i] - b.y[j], b.z[i] - b.z[j]);
          samples++;
          if (d < rs * 0.5) {
            tooClose++;
            close[i * n + j] += 1 / HZ;
            longest = Math.max(longest, close[i * n + j]);
          } else {
            close[i * n + j] = 0;
          }
        }
      }
    }
    expect(longest).toBeLessThan(1);
    expect(tooClose / samples).toBeLessThan(0.01);
  });

  it('circles home the chosen way round, banking into the turn, at a gull’s speed', () => {
    for (const sense of [1, -1]) {
      const b = scattered(8, 3, 6, 11);
      b.homeX[0] = 20;
      b.homeZ[0] = -10;
      b.orbit[0] = 6;
      b.sense[0] = sense;
      let turn = 0;
      let bank = 0;
      for (let k = 0; k < 60 * HZ; k++) {
        b.step(1 / HZ);
        for (let i = 0; i < 8; i++) {
          const s = speed(b, i);
          expect(s).toBeGreaterThanOrEqual(GULL_BOIDS.minSpeed - 1e-3);
          expect(s).toBeLessThanOrEqual(GULL_BOIDS.maxSpeed + 1e-3);
          expect(Math.abs(b.bank[i])).toBeLessThanOrEqual(GULL_BOIDS.maxBank + 1e-6);
          if (k > 20 * HZ) {
            // Angular momentum round home and the bank have the sense's sign.
            turn += (b.x[i] - b.homeX[0]) * b.vz[i] - (b.z[i] - b.homeZ[0]) * b.vx[i];
            bank += b.bank[i];
            expect(Math.hypot(b.x[i] - 20, b.z[i] + 10)).toBeLessThan(14);
          }
        }
      }
      expect(Math.sign(turn)).toBe(sense);
      expect(Math.sign(bank)).toBe(sense);
    }
  });

  it('keeps to the altitude band, climbing or sinking into it', () => {
    const b = new Boids(2, 6);
    const rand = mulberry32(5);
    b.place(0, 6, 0, 25, 0, 0, 2, rand); // above the band
    b.place(1, 6, 10, 1, 10, 1, 2, rand); // just over the water
    for (const f of [0, 1]) {
      b.low[f] = 5;
      b.high[f] = 9;
      b.homeX[f] = f * 10;
      b.homeZ[f] = f * 10;
    }
    for (let k = 0; k < 60 * HZ; k++) {
      b.step(1 / HZ);
      for (let i = 0; i < 12; i++) {
        expect(b.y[i]).toBeGreaterThanOrEqual(GULL_BOIDS.floor - 1e-3); // never in the water
        if (k > 25 * HZ) {
          expect(b.y[i]).toBeGreaterThan(5 - 0.75);
          expect(b.y[i]).toBeLessThan(9 + 0.75);
        }
      }
    }
  });

  it('flies over a hill instead of into it (terrain callback)', () => {
    // A 6-unit hill (30 m) under the flock's home, higher than its band.
    const hill: GroundAt = (x, z) => 6 * Math.exp(-(x * x + z * z) / 120) - 1;
    const b = scattered(10, 3, 5, 13, GULL_BOIDS, hill);
    b.place(0, 10, -40, 3, 0, 0, 3, mulberry32(2)); // coming in low from the side
    b.homeX[0] = 0;
    b.homeZ[0] = 0;
    b.low[0] = 3;
    b.high[0] = 5;
    let clearance = 0;
    let samples = 0;
    for (let k = 0; k < 60 * HZ; k++) {
      b.step(1 / HZ);
      for (let i = 0; i < 10; i++) {
        const g = Math.max(0, hill(b.x[i], b.z[i]) as number);
        expect(b.y[i]).toBeGreaterThanOrEqual(g + GULL_BOIDS.floor - 1e-3);
        if (k > 20 * HZ) {
          clearance += (b.y[i] - g) / 10;
          samples++;
        }
      }
    }
    expect(clearance / (samples / 10)).toBeGreaterThan(GULL_BOIDS.clearance * 0.8);
  });

  it('hangs in a fresh breeze facing the wind, and circles when it is too light', () => {
    const hold = (wind: number) => {
      const b = new Boids(1, 1);
      b.place(0, 1, 0, 6, 0, 0, 0, mulberry32(1));
      b.orbit[0] = 0; // hold station over home
      b.low[0] = 5;
      b.high[0] = 7;
      b.setWind(wind, 0);
      let drift = 0;
      let upwind = 0;
      let turn = 0;
      for (let k = 0; k < 60 * HZ; k++) {
        b.step(1 / HZ);
        if (k > 20 * HZ) {
          drift = Math.max(drift, Math.hypot(b.x[0], b.z[0]));
          upwind += b.vx[0] < 0 ? 1 : 0;
          turn += Math.sign(b.x[0] * b.vz[0] - b.z[0] * b.vx[0]);
        }
      }
      const n = 40 * HZ;
      return { drift, upwind: upwind / n, turn: Math.abs(turn) / n, groundSpeed: Math.hypot(b.vx[0] + wind, b.vz[0]) };
    };
    const breeze = hold(2.2); // ~21 kn
    expect(breeze.drift).toBeLessThan(1.5);
    expect(breeze.upwind).toBeGreaterThan(0.95); // head to wind
    expect(breeze.groundSpeed).toBeLessThan(0.3);
    const light = hold(0.5);
    expect(light.drift).toBeGreaterThan(1); // circling round the spot instead, steadily one way
    expect(light.drift).toBeLessThan(15);
    expect(light.turn).toBeGreaterThan(0.9);
  });

  it('keeps clear of the keep-out sphere (the camera)', () => {
    const b = scattered(10, 2, 3, 17);
    b.orbit[0] = 3;
    b.low[0] = 2.5;
    b.high[0] = 3.5;
    let nearest = Infinity;
    for (let k = 0; k < 40 * HZ; k++) {
      b.setAvoid(3, 3, 0, 2.5); // right on the birds' circle
      b.step(1 / HZ);
      if (k > 5 * HZ) {
        for (let i = 0; i < 10; i++) {
          nearest = Math.min(nearest, Math.hypot(b.x[i] - 3, b.y[i] - 3, b.z[i]));
        }
      }
    }
    expect(nearest).toBeGreaterThan(1.2);
  });

  it('stays finite and within its limits through long runs with dt spikes and junk input', () => {
    const b = new Boids(3, 8, (x, z) => (Math.abs(x) < 5 && Math.abs(z) < 5 ? Number.NaN : Math.sin(x * 0.1) * 3));
    const rand = mulberry32(23);
    for (let f = 0; f < 3; f++) {
      b.place(f, 8, f * 4, 6, 0, f, 3, rand);
      b.orbit[f] = f === 2 ? 0 : 4;
    }
    const dts = [1 / 60, 1 / 15, 0, -1, Number.NaN, 5, 1e-7, 0.3, Number.POSITIVE_INFINITY, 1e3];
    for (let k = 0; k < 20_000; k++) {
      b.awake[k % 3] = k % 4 === 0 ? 0 : 1;
      b.setWind(k % 97 === 0 ? Number.NaN : (rand() - 0.5) * 5, (rand() - 0.5) * 5);
      b.setAvoid(rand() * 10, 5, rand() * 10, k % 50 === 0 ? Number.NaN : 2);
      b.step(dts[k % dts.length]);
    }
    for (let i = 0; i < b.capacity; i++) {
      for (const v of [b.x[i], b.y[i], b.z[i], b.vx[i], b.vy[i], b.vz[i], b.bank[i]]) {
        expect(Number.isFinite(v)).toBe(true);
      }
      expect(speed(b, i)).toBeLessThanOrEqual(GULL_BOIDS.maxSpeed + 1e-3);
      expect(speed(b, i)).toBeGreaterThanOrEqual(GULL_BOIDS.minSpeed - 1e-3);
    }
  });
});
