import * as THREE from 'three';
import { GraphicsQuality, WeatherState } from '../../../../store/simulation/simulation.models';
import { computeEnvironment, createEnvironment } from '../weather-visuals';
import { BIRD_BUDGET, BirdLayer, LakeExtent, birdPresence, weatherPresence } from './bird-layer';
import { patchGullShader } from './gull-model';
import { FrameContext } from './scene-types';
import { WaveField } from './wave-field';

const DT = 1 / 60;
const GIGA: LakeExtent = { worldWidth: 2520, worldHeight: 1417 };
const LARGE: LakeExtent = { worldWidth: 280, worldHeight: 157 };
/** Open water everywhere but a hill in one corner. */
const ground = (x: number, z: number): number | null => (x < 60 && z < 60 ? 2 : -1.5);

function weather(over: Partial<WeatherState> = {}): WeatherState {
  return {
    gameMinutes: 600,
    timeOfDay: 12,
    regime: 'fair',
    windDirection: 30,
    windKnots: 10,
    gustKnots: 13,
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
    ...over,
  };
}

/** A frame with the chase camera ~6 units behind the player, looking along +x. */
function frame(w: WeatherState | null, quality: GraphicsQuality = 'high'): FrameContext {
  const f: FrameContext = {
    t: 0,
    dt: DT,
    focusX: 140,
    focusY: 80,
    windDirection: w?.windDirection ?? 90,
    windStrength: w?.windKnots ?? 8,
    waves: new WaveField(),
    env: computeEnvironment(w, createEnvironment(), 66),
    weather: w,
    cloudAge: 0,
    newStrikes: [],
    quality,
    worldWidth: 280,
    camera: new THREE.PerspectiveCamera(52, 16 / 9, 0.2, 400),
  };
  aim(f);
  return f;
}

function aim(f: FrameContext): void {
  f.camera.position.set(f.focusX - 5.5, 2.6, f.focusY);
  f.camera.lookAt(f.focusX, 1.45, f.focusY);
  f.camera.updateMatrixWorld();
}

function setWeather(f: FrameContext, w: WeatherState): void {
  f.weather = w;
  f.windStrength = w.windKnots;
  f.windDirection = w.windDirection;
  computeEnvironment(w, f.env, 66);
}

function flocksOut(layer: BirdLayer): number {
  let n = 0;
  for (let f = 0; f < layer.boids.flockCount; f++) {
    n += layer.boids.size[f] > 0 ? 1 : 0;
  }
  return n;
}

/**
 * Runs the layer for `seconds`, checking that no flock vanishes while it is
 * drawn at full size (a flock may go only out of view, or faded out).
 */
function run(layer: BirdLayer, f: FrameContext, seconds: number, each?: () => void): { popped: number; liveSum: number; frames: number } {
  let popped = 0;
  let liveSum = 0;
  const flocks = layer.boids.flockCount;
  const wasDrawn = new Uint8Array(flocks);
  const wasSize = new Uint8Array(flocks);
  const wasFade = new Float32Array(flocks);
  const frames = Math.round(seconds / DT);
  for (let k = 0; k < frames; k++) {
    f.t += DT;
    each?.();
    aim(f);
    for (let i = 0; i < flocks; i++) {
      wasDrawn[i] = layer.flockDrawn(i) ? 1 : 0;
      wasSize[i] = layer.boids.size[i];
      wasFade[i] = layer.flockFade(i);
    }
    layer.update(f);
    for (let i = 0; i < flocks; i++) {
      if (wasSize[i] > 0 && layer.boids.size[i] === 0 && wasDrawn[i] && wasFade[i] > 0.05) {
        popped++;
      }
    }
    liveSum += layer.boids.live;
  }
  return { popped, liveSum, frames };
}

describe('BirdLayer (gulls)', () => {
  it('knows when gulls are out: by day, in fit weather, whatever the regime is called', () => {
    expect(weatherPresence(weather())).toBe(1);
    expect(weatherPresence(null)).toBe(1);
    expect(weatherPresence(weather({ regime: 'showers', rain: 0.6 }))).toBeLessThan(0.5);
    expect(weatherPresence(weather({ regime: 'fog', fog: 0.8 }))).toBeLessThan(0.5);
    expect(weatherPresence(weather({ regime: 'thunderstorm' }))).toBe(0);
    expect(weatherPresence(weather({ regime: 'gale', windKnots: 36 }))).toBe(0);
    expect(weatherPresence(weather({ regime: 'hurricane' as never }))).toBe(0);
    expect(weatherPresence(weather({ regime: 'drizzle' as never }))).toBeCloseTo(0.5, 5);
    expect(weatherPresence(weather({ regime: 'breezy', windKnots: 31 }))).toBe(0);
    const env = createEnvironment();
    const at = (hour: number) => birdPresence(weather({ timeOfDay: hour }), computeEnvironment(weather({ timeOfDay: hour }), env));
    expect(at(13)).toBe(1);
    expect(at(1)).toBe(0);
    expect(at(21.5)).toBe(0); // after dusk
    expect(at(5.5)).toBeGreaterThan(0.3); // sunrise: coming out
    expect(at(5.5)).toBeLessThan(1);
  });

  it('puts out more gulls the higher the quality, all in one instanced mesh', () => {
    const live: Record<string, number> = {};
    for (const q of ['low', 'medium', 'high'] as const) {
      const scene = new THREE.Scene();
      const layer = new BirdLayer(scene, ground, LARGE, { seed: 4 });
      const f = frame(weather(), q);
      run(layer, f, 30);
      const budget = BIRD_BUDGET[q];
      expect(flocksOut(layer)).toBe(budget.flocks);
      expect(layer.boids.live).toBeLessThanOrEqual(budget.flocks * budget.flockSize);
      expect(layer.drawn).toBeLessThanOrEqual(layer.boids.live);
      const meshes = scene.children.filter((o) => (o as THREE.InstancedMesh).isInstancedMesh);
      expect(meshes.length).toBe(1);
      live[q] = layer.boids.live;
      layer.dispose();
    }
    expect(live['low']).toBeGreaterThan(0);
    expect(live['medium']).toBeGreaterThan(live['low']);
    expect(live['high']).toBeGreaterThan(live['medium']);
  });

  it('shows some of them circling in front of the camera, low over the water', () => {
    const scene = new THREE.Scene();
    const layer = new BirdLayer(scene, ground, LARGE, { seed: 9 });
    const f = frame(weather());
    let drawnFrames = 0;
    const { frames } = run(layer, f, 60, () => {
      drawnFrames += layer.drawn > 0 ? 1 : 0;
    });
    expect(drawnFrames / frames).toBeGreaterThan(0.8);
    const b = layer.boids;
    for (let i = 0; i < b.capacity; i++) {
      if (b.size[Math.floor(i / b.slots)] > i % b.slots) {
        expect(b.y[i]).toBeGreaterThan(1.5);
        expect(b.y[i]).toBeLessThan(21);
      }
    }
    layer.dispose();
  });

  it('has none at night: they leave at dusk out of view, and nothing is uploaded while none are out', () => {
    const scene = new THREE.Scene();
    const night = new BirdLayer(scene, ground, LARGE, { seed: 1 });
    const f = frame(weather({ timeOfDay: 1 }));
    run(night, f, 20);
    expect(night.boids.live).toBe(0);
    const mesh = scene.children[0] as THREE.InstancedMesh;
    expect(mesh.visible).toBe(false);
    expect(mesh.instanceMatrix.version).toBe(0); // never written
    night.dispose();

    const layer = new BirdLayer(scene, ground, LARGE, { seed: 2 });
    const evening = frame(weather({ timeOfDay: 18 }));
    run(layer, evening, 20);
    expect(layer.boids.live).toBeGreaterThan(0);
    setWeather(evening, weather({ timeOfDay: 22.5 }));
    const dusk = run(layer, evening, 120);
    expect(layer.boids.live).toBe(0);
    expect(dusk.popped).toBe(0);
    layer.dispose();
  });

  it('has none in a gale, a thunderstorm or a hurricane, and fewer in rain and fog', () => {
    const fair = run(new BirdLayer(new THREE.Scene(), ground, LARGE, { seed: 3 }), frame(weather()), 60);
    for (const regime of ['gale', 'thunderstorm', 'hurricane']) {
      const layer = new BirdLayer(new THREE.Scene(), ground, LARGE, { seed: 3 });
      const f = frame(weather());
      run(layer, f, 15);
      expect(layer.boids.live).toBeGreaterThan(0);
      setWeather(f, weather({ regime: regime as never, windKnots: regime === 'gale' ? 36 : 22, gustKnots: 40 }));
      const storm = run(layer, f, 120);
      expect(layer.boids.live).toBe(0);
      expect(storm.popped).toBe(0);
    }
    for (const w of [weather({ regime: 'showers', rain: 0.7 }), weather({ regime: 'fog', fog: 0.9, visibility: 8 })]) {
      const wet = run(new BirdLayer(new THREE.Scene(), ground, LARGE, { seed: 3 }), frame(w), 60);
      expect(wet.liveSum).toBeGreaterThan(0);
      expect(wet.liveSum).toBeLessThan(fair.liveSum * 0.7);
    }
  });

  it('brings flocks in from out of view (dawn) and follows a fast boat across a giga lake', () => {
    const layer = new BirdLayer(new THREE.Scene(), ground, GIGA, { seed: 5 });
    const f = frame(weather({ timeOfDay: 4 }));
    run(layer, f, 5);
    expect(layer.boids.live).toBe(0);
    setWeather(f, weather({ timeOfDay: 9 }));
    const frustum = new THREE.Frustum();
    const pv = new THREE.Matrix4();
    const p = new THREE.Vector3();
    const fwd = new THREE.Vector3();
    let arrivals = 0;
    let inView = 0;
    let farthest = 0;
    let drawnFrames = 0;
    const before = new Uint8Array(layer.boids.flockCount);
    const frames = 240 / DT;
    for (let k = 0; k < frames; k++) {
      // A jet ski at full speed, 6.5 units/s.
      f.focusX += 6.5 * DT;
      f.t += DT;
      aim(f);
      before.set(layer.boids.size);
      layer.update(f);
      pv.multiplyMatrices(f.camera.projectionMatrix, f.camera.matrixWorldInverse);
      frustum.setFromProjectionMatrix(pv);
      f.camera.getWorldDirection(fwd);
      const b = layer.boids;
      for (let fl = 0; fl < b.flockCount; fl++) {
        if (before[fl] === 0 && b.size[fl] > 0) {
          arrivals++;
          for (let i = fl * b.slots; i < fl * b.slots + b.size[fl]; i++) {
            p.set(b.x[i], b.y[i], b.z[i]);
            const depth = p.clone().sub(f.camera.position).dot(fwd);
            if (frustum.containsPoint(p) && depth < f.env.fogFar) {
              inView++;
            }
          }
        }
        if (k > 10 / DT) {
          for (let i = fl * b.slots; i < fl * b.slots + b.size[fl]; i++) {
            farthest = Math.max(farthest, Math.hypot(b.x[i] - f.focusX, b.z[i] - f.focusY));
          }
        }
      }
      drawnFrames += layer.drawn > 0 ? 1 : 0;
    }
    expect(arrivals).toBeGreaterThanOrEqual(BIRD_BUDGET.high.flocks);
    expect(inView).toBe(0);
    // ~1.5 km sailed: the flocks are moved along, never left far behind.
    expect(farthest).toBeLessThan(110);
    expect(layer.boids.live).toBeGreaterThan(0);
    expect(drawnFrames / frames).toBeGreaterThan(0.5);
  });

  it('starts the sky afresh around the player after a respawn far away', () => {
    const layer = new BirdLayer(new THREE.Scene(), ground, GIGA, { seed: 6 });
    const f = frame(weather());
    run(layer, f, 10);
    f.focusX += 900;
    f.focusY += 300;
    run(layer, f, DT);
    const b = layer.boids;
    expect(b.live).toBeGreaterThan(0);
    for (let fl = 0; fl < b.flockCount; fl++) {
      for (let i = fl * b.slots; i < fl * b.slots + b.size[fl]; i++) {
        expect(Math.hypot(b.x[i] - f.focusX, b.z[i] - f.focusY)).toBeLessThan(50);
      }
    }
  });

  it('frees its GPU resources on dispose', () => {
    const scene = new THREE.Scene();
    const layer = new BirdLayer(scene, ground, LARGE, { seed: 7 });
    run(layer, frame(weather()), 2);
    const mesh = scene.children[0] as THREE.InstancedMesh;
    const freed: string[] = [];
    mesh.geometry.addEventListener('dispose', () => freed.push('geometry'));
    (mesh.material as THREE.Material).addEventListener('dispose', () => freed.push('material'));
    mesh.addEventListener('dispose', () => freed.push('instances'));
    layer.dispose();
    expect(freed.sort()).toEqual(['geometry', 'instances', 'material']);
    expect(scene.children.length).toBe(0);
  });

  it('folds the wings in the vertex shader (no GPU here: the injected GLSL is checked)', () => {
    const shader = { vertexShader: THREE.ShaderLib.standard.vertexShader };
    patchGullShader(shader);
    const src = shader.vertexShader;
    expect(src).toContain('attribute vec3 aGull;');
    expect(src).toContain('attribute float aWing;');
    // Declared before main, the fold after begin_vertex (before project_vertex), the plumage after color_vertex.
    expect(src.indexOf('vec2 gullTurn(')).toBeLessThan(src.indexOf('void main()'));
    expect(src.indexOf('transformed.yz = gullShoulder')).toBeGreaterThan(src.indexOf('#include <begin_vertex>'));
    expect(src.indexOf('transformed.yz = gullShoulder')).toBeLessThan(src.indexOf('#include <project_vertex>'));
    expect(src.indexOf('vColor.rgb = mix(')).toBeGreaterThan(src.indexOf('#include <color_vertex>'));
    const ours = src.split('\n').filter((l) => /gull|aGull|aWing/.test(l));
    expect(ours.length).toBeGreaterThan(8);
    for (const line of ours) {
      expect(line.trim()).toMatch(/[;{}]$/);
      expect((line.match(/\(/g) ?? []).length).toBe((line.match(/\)/g) ?? []).length);
      expect(line).not.toMatch(/[^.\w]\d+[^.\d\w]/); // float literals only (GLSL ES)
    }
  });
});
