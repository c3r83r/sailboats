import * as THREE from 'three';
import { CloudCell, GraphicsQuality, WeatherState } from '../../../../store/simulation/simulation.models';
import { computeEnvironment, createEnvironment } from '../weather-visuals';
import { CloudLayer, DECK_PUFF_BUDGET } from './cloud-layer';
import { FrameContext } from './scene-types';
import { WaveField } from './wave-field';

// The clouds must stay cheap with the sky at its fullest: a thunderstorm's
// towers all round a large lake under every broken deck at once (stratocumulus
// and fractus low, altocumulus under a veil, cirrocumulus high). A frame's
// update - placing the decks' clouds, culling, laying out and shading setup,
// sorting and writing every puff - stays far under half a millisecond on
// average. Measured on the wall clock with room for a slower CI machine and
// the machine's own odd pause; run alone (npm run test:budget).

/** Slower CI machines take this much longer. */
const CI_MARGIN = 1.5;
/** On average a frame costs this little (ms). */
const AVERAGE_MS = 0.2 * CI_MARGIN;
/** 99 frames in 100 within this (ms). */
const P99_MS = 0.5 * CI_MARGIN;
/** No frame ever stalls for longer (ms; the machine's own pauses aside). */
const STALL_MS = 20;
const DT = 1 / 60;
const SECONDS = 60;
const WIDTH = 280;

/** A storm's cells round (x, y): cumulonimbus, congestus and cumulus at the server's sizes on a large lake. */
function stormCells(x: number, y: number): CloudCell[] {
  const rs = Math.pow(WIDTH / 28, 0.25);
  const cells: CloudCell[] = [];
  for (let i = 0; i < 48; i++) {
    const a = i * 2.39996;
    const d = 12 + ((i * 37) % 110);
    const type = i % 4 === 0 ? 'cumulonimbus' : i % 4 === 1 ? 'congestus' : 'cumulus';
    const r = (type === 'cumulonimbus' ? 5.5 : type === 'congestus' ? 4 : 3) * rs;
    const base = (type === 'cumulonimbus' ? 6 : type === 'congestus' ? 8 : 9) * rs;
    const top = (type === 'cumulonimbus' ? 31 : type === 'congestus' ? 18 : 13) * rs;
    cells.push({ id: `cl-${i}`, type, x: x + Math.cos(a) * d, y: y + Math.sin(a) * d, r, base, top, vx: 0.2, vy: 0.1, rain: 0.5, life: 0.4 + (i % 5) * 0.12 });
  }
  return cells;
}

const STORM: WeatherState = {
  gameMinutes: 600,
  timeOfDay: 15,
  regime: 'thunderstorm',
  windDirection: 30,
  windKnots: 12,
  gustKnots: 18,
  pressure: 1000,
  pressureTrend: -2,
  temperature: 14,
  cloudCover: 0.8,
  rain: 0.6,
  fog: 0,
  visibility: 40,
  waveHeight: 0.8,
  wavePeriod: 4,
  layers: { stratus: 0.5, altostratus: 0.5, cirrus: 0.35, stratocumulus: 0.3, cirrocumulus: 0.35 },
  clouds: stormCells(140, 80),
  warnings: ['thunderstorm'],
};

function quantile(values: readonly number[], q: number): number {
  const sorted = [...values].sort((a, b) => a - b);
  return sorted[Math.min(sorted.length - 1, Math.floor(sorted.length * q))];
}

/** Sails at 2.4 units/s for `seconds` under the storm, the camera chasing or (lookingUp) gazing up at the sky. */
function play(quality: GraphicsQuality, lookingUp: boolean, seconds = SECONDS): { frames: number[]; puffs: number } {
  const scene = new THREE.Scene();
  const layer = new CloudLayer(scene);
  const meshes = scene.children.filter((o) => (o as THREE.InstancedMesh).isInstancedMesh) as THREE.InstancedMesh[];
  const camera = new THREE.PerspectiveCamera(52, 16 / 9, 0.2, 400);
  const f: FrameContext = {
    t: 0,
    dt: DT,
    focusX: 140,
    focusY: 80,
    windDirection: STORM.windDirection,
    windStrength: STORM.windKnots,
    waves: new WaveField(),
    env: computeEnvironment(STORM, createEnvironment(), 66),
    weather: STORM,
    cloudAge: 0,
    newStrikes: [],
    quality,
    worldWidth: WIDTH,
    camera,
  };
  const frames: number[] = [];
  let puffs = 0;
  const total = (seconds + 5) / DT;
  for (let k = 0; k < total; k++) {
    f.t += DT;
    f.cloudAge = f.t % 1; // a weather update a second
    f.focusX += 2.4 * DT;
    const heading = f.t * 0.2; // turning slowly: the view sweeps round the sky
    camera.position.set(f.focusX - Math.cos(heading) * 5.5, 3, f.focusY - Math.sin(heading) * 5.5);
    camera.lookAt(f.focusX, lookingUp ? 9 : 4, f.focusY);
    const t0 = performance.now();
    layer.update(f);
    const ms = performance.now() - t0;
    if (k >= 5 / DT) {
      frames.push(ms); // warmed up: a running scene, not a cold start
      puffs += meshes.reduce((s, m) => s + m.count, 0);
    }
  }
  layer.dispose();
  return { frames, puffs: puffs / frames.length };
}

describe('clouds frame budget', () => {
  jest.retryTimes(2);

  beforeAll(() => {
    // jsdom has no 2D canvas; texture generation copes with a null context.
    jest.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue(null);
    // Warm the code up first: what is measured is a running scene, not the JIT compiling it.
    play('high', false, 20);
    play('high', true, 20);
  });

  for (const lookingUp of [false, true]) {
    it(`${lookingUp ? 'looking up' : 'chase camera'}: a storm under every deck costs far under half a millisecond a frame`, () => {
      const run = play('high', lookingUp);
      const average = run.frames.reduce((s, ms) => s + ms, 0) / run.frames.length;
      const p99 = quantile(run.frames, 0.99);
      console.log(
        `[clouds budget] ${lookingUp ? 'looking up' : 'chase camera'}: ${run.puffs.toFixed(0)} puffs drawn on average; ` +
          `average ${(average * 1000).toFixed(1)} us, p99 ${(p99 * 1000).toFixed(1)} us, max ${(Math.max(...run.frames) * 1000).toFixed(0)} us per frame`,
      );
      // A full sky: the budgets are used, never exceeded.
      expect(run.puffs).toBeGreaterThan(200);
      expect(run.puffs).toBeLessThanOrEqual(400 + DECK_PUFF_BUDGET.high);
      expect(average).toBeLessThan(AVERAGE_MS);
      expect(p99).toBeLessThan(P99_MS);
      expect(Math.max(...run.frames)).toBeLessThan(STALL_MS);
    }, 60_000);
  }
});
