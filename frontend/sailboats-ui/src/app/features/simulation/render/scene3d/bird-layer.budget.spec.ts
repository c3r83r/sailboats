import * as THREE from 'three';
import { WeatherState } from '../../../../store/simulation/simulation.models';
import { computeEnvironment, createEnvironment } from '../weather-visuals';
import { BIRD_BUDGET, BirdLayer } from './bird-layer';
import { FrameContext } from './scene-types';
import { WaveField } from './wave-field';

// The gulls must cost next to nothing: at the high quality's most (every
// flock out at its biggest) a frame's update - flight model at 15 Hz,
// lifecycle, culling and writing the instances - stays far under 0.1 ms on
// average. Measured on the wall clock with room for a slower CI machine and
// the machine's own odd pause; run alone (npm run test:budget).

/** Slower CI machines take this much longer. */
const CI_MARGIN = 1.5;
/** On average a frame costs this little (ms). */
const AVERAGE_MS = 0.05 * CI_MARGIN;
/** 99 frames in 100 within this (ms): the frames with a flight-model step included. */
const P99_MS = 0.2 * CI_MARGIN;
/** No frame ever stalls for longer (ms; the machine's own pauses aside). */
const STALL_MS = 20;
const DT = 1 / 60;
const SECONDS = 120;

const FAIR: WeatherState = {
  gameMinutes: 600,
  timeOfDay: 12,
  regime: 'fair',
  windDirection: 30,
  windKnots: 12,
  gustKnots: 15,
  pressure: 1016,
  pressureTrend: 0,
  temperature: 20,
  cloudCover: 0.2,
  rain: 0,
  fog: 0,
  visibility: 40,
  waveHeight: 0.6,
  wavePeriod: 4,
  layers: { stratus: 0, altostratus: 0, cirrus: 0 },
  clouds: [],
  warnings: [],
};

/**
 * Rolling islands: the ground callback is read by every bird every step (Math
 * aliased: a global lookup in jest's sandbox costs more than the whole lookup
 * of the scene's own height grid).
 */
const { sin, cos } = Math;
const hills = (x: number, z: number): number => sin(x * 0.05) * cos(z * 0.04) * 3 - 1;

function quantile(values: readonly number[], q: number): number {
  const sorted = [...values].sort((a, b) => a - b);
  return sorted[Math.min(sorted.length - 1, Math.floor(sorted.length * q))];
}

/** Sails at 2.4 units/s for `seconds`, the camera chasing or (worstCase) seeing every bird. */
function play(worstCase: boolean, seconds = SECONDS): { frames: number[]; drawn: number; live: number } {
  const layer = new BirdLayer(new THREE.Scene(), hills, { worldWidth: 2520, worldHeight: 1417 }, { seed: 8, fullFlocks: true });
  const camera = new THREE.PerspectiveCamera(worstCase ? 150 : 52, 16 / 9, 0.2, 400);
  const env = computeEnvironment(FAIR, createEnvironment(), 66);
  if (worstCase) {
    env.fogFar = 1000; // nothing hidden in the haze
  }
  const f: FrameContext = {
    t: 0,
    dt: DT,
    focusX: 300,
    focusY: 300,
    windDirection: FAIR.windDirection,
    windStrength: FAIR.windKnots,
    waves: new WaveField(),
    env,
    weather: FAIR,
    cloudAge: 0,
    newStrikes: [],
    quality: 'high',
    worldWidth: 2520,
    camera,
  };
  const frames: number[] = [];
  let drawn = 0;
  const total = (seconds + 10) / DT;
  for (let k = 0; k < total; k++) {
    f.t += DT;
    f.focusX += 2.4 * DT;
    if (worstCase) {
      camera.position.set(f.focusX, 60, f.focusY);
      camera.lookAt(f.focusX, 0, f.focusY + 0.01);
    } else {
      camera.position.set(f.focusX - 5.5, 2.6, f.focusY);
      camera.lookAt(f.focusX, 1.45, f.focusY);
    }
    const t0 = performance.now();
    layer.update(f);
    const ms = performance.now() - t0;
    if (k >= 10 / DT) {
      frames.push(ms); // warmed up: a running scene, not a cold start
      drawn += layer.drawn;
    }
  }
  return { frames, drawn: drawn / frames.length, live: layer.boids.live };
}

describe('gulls frame budget', () => {
  jest.retryTimes(2);

  beforeAll(() => {
    // Warm the code up first: what is measured is a running scene, not the JIT compiling it.
    play(false, 30);
    play(true, 30);
  });

  const max = BIRD_BUDGET.high.flocks * BIRD_BUDGET.high.flockSize;
  for (const worstCase of [false, true]) {
    it(`${worstCase ? 'every bird in view' : 'chase camera'}: ${max} gulls cost far under 0.1 ms a frame`, () => {
      const run = play(worstCase);
      const average = run.frames.reduce((s, ms) => s + ms, 0) / run.frames.length;
      const p99 = quantile(run.frames, 0.99);
      console.log(
        `[gulls budget] ${worstCase ? 'all in view' : 'chase camera'}: ${run.live} gulls, ${run.drawn.toFixed(0)} drawn on average; ` +
          `average ${(average * 1000).toFixed(1)} us, p99 ${(p99 * 1000).toFixed(1)} us, max ${(Math.max(...run.frames) * 1000).toFixed(0)} us per frame`,
      );
      expect(run.live).toBe(max);
      // Chasing a sailing boat, a good share of the gulls is in view all along (flocks left behind come round ahead).
      expect(run.drawn).toBeGreaterThan(max * (worstCase ? 0.8 : 0.25));
      expect(average).toBeLessThan(AVERAGE_MS);
      expect(p99).toBeLessThan(P99_MS);
      expect(Math.max(...run.frames)).toBeLessThan(STALL_MS);
    }, 60_000);
  }
});
