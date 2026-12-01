import * as THREE from 'three';
import { GraphicsQuality, LightningStrike, WeatherState } from '../../../../store/simulation/simulation.models';
import { computeEnvironment, createEnvironment } from '../weather-visuals';
import { CloudLayer } from './cloud-layer';
import { LightningLayer } from './lightning-layer';
import { RainLayer } from './rain-layer';
import { FrameContext } from './scene-types';
import { SkyDome } from './sky-dome';
import { WaveField } from './wave-field';

// Jest can't load three's ES-module examples; a stand-in with the same uniforms.
jest.mock('three/examples/jsm/objects/Sky.js', () => {
  const T = jest.requireActual('three');
  class Sky extends T.Mesh {
    constructor() {
      super(
        new T.BoxGeometry(1, 1, 1),
        new T.ShaderMaterial({
          uniforms: {
            turbidity: { value: 2 },
            rayleigh: { value: 1 },
            mieCoefficient: { value: 0.005 },
            mieDirectionalG: { value: 0.8 },
            sunPosition: { value: new T.Vector3() },
            up: { value: new T.Vector3(0, 1, 0) },
          },
        }),
      );
    }
  }
  return { Sky };
});

// Smoke test of the 3D weather modules without a GPU: a thunderstorm right
// over the player, a few frames, a lightning strike, then dispose.
describe('3D weather modules', () => {
  beforeAll(() => {
    // jsdom has no 2D canvas; texture generation must cope with a null context.
    jest.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue(null);
  });

  const storm: WeatherState = {
    gameMinutes: 600,
    timeOfDay: 14,
    regime: 'thunderstorm',
    windDirection: 30,
    windKnots: 9,
    gustKnots: 14,
    pressure: 1000,
    pressureTrend: -2,
    temperature: 13,
    cloudCover: 0.85,
    rain: 0.8,
    fog: 0,
    visibility: 24,
    waveHeight: 0.8,
    wavePeriod: 3.8,
    layers: { stratus: 0.3, altostratus: 0.6, cirrus: 0.2 },
    clouds: [
      { id: 'cb-1', type: 'cumulonimbus', x: 15, y: 10, r: 6, base: 6, top: 30, vx: 0.1, vy: 0, rain: 1, life: 0.9 },
      { id: 'cu-1', type: 'cumulus', x: 40, y: 20, r: 3, base: 9, top: 13, vx: 0.1, vy: 0, rain: 0, life: 0.5 },
      { id: 'far', type: 'congestus', x: 900, y: 900, r: 4, base: 8, top: 18, vx: 0, vy: 0, rain: 0.3, life: 1 },
    ],
    warnings: ['thunderstorm'],
  };

  function frame(t: number, quality: GraphicsQuality, strikes: LightningStrike[] = []): FrameContext {
    const waves = new WaveField();
    waves.setWind(storm.windDirection, 9);
    waves.setSea(storm.waveHeight, storm.wavePeriod);
    const camera = new THREE.PerspectiveCamera();
    camera.position.set(15, 3, 16);
    return {
      t,
      dt: 1 / 60,
      focusX: 15,
      focusY: 10,
      windDirection: storm.windDirection,
      windStrength: 9,
      waves,
      env: computeEnvironment(storm, createEnvironment()),
      weather: storm,
      cloudAge: 0.5,
      newStrikes: strikes,
      quality,
      worldWidth: 28,
      camera,
    };
  }

  it('builds clouds, rain and lightning within budget and frees them', () => {
    const scene = new THREE.Scene();
    const sky = new SkyDome(scene);
    const clouds = new CloudLayer(scene);
    const rain = new RainLayer(scene);
    const lightning = new LightningLayer(scene);
    const modules = [sky, clouds, rain, lightning];

    for (let k = 0; k < 120; k++) {
      const strikes = k === 10 ? [{ id: 'lt-1', x: 16, y: 11, strength: 0.9 }] : [];
      modules.forEach((m) => m.update(frame(k / 60, 'high', strikes)));
    }

    const puffs = scene.children.find((o) => (o as THREE.InstancedMesh).isInstancedMesh) as THREE.InstancedMesh;
    expect(puffs.count).toBeGreaterThan(0);
    expect(puffs.count).toBeLessThanOrEqual(400);
    // The cell 900 units away is never drawn: only the storm and the cumulus.
    expect(puffs.count).toBeLessThanOrEqual(32 + 10);

    const rainLines = scene.children.find((o) => (o as THREE.LineSegments).isLineSegments) as THREE.LineSegments;
    expect(rainLines.visible).toBe(true); // pouring under the storm cell
    expect(rainLines.geometry.drawRange.count).toBeGreaterThan(0);
    expect(rainLines.geometry.drawRange.count).toBeLessThanOrEqual(4000 * 2);

    // Strike at frame 10 (t = 0.17 s) has faded by t = 2 s.
    const bolts = scene.children.filter((o) => (o as THREE.Line).isLine && !(o as THREE.LineSegments).isLineSegments);
    expect(bolts.length).toBe(4);
    expect(bolts.every((b) => !b.visible)).toBe(true);
    lightning.update(frame(2.1, 'high', [{ id: 'lt-2', x: 15, y: 10, strength: 1 }]));
    expect(bolts.some((b) => b.visible)).toBe(true);

    // Low quality: fewer puffs.
    clouds.update(frame(3, 'low'));
    expect(puffs.count).toBeLessThanOrEqual(12 + 5);

    modules.forEach((m) => m.dispose());
    expect(scene.children.length).toBe(0);
  });

  it('shows nothing without weather', () => {
    const scene = new THREE.Scene();
    const clouds = new CloudLayer(scene);
    const rain = new RainLayer(scene);
    const f = { ...frame(0, 'high'), weather: null };
    clouds.update(f);
    rain.update(f);
    const puffs = scene.children.find((o) => (o as THREE.InstancedMesh).isInstancedMesh) as THREE.InstancedMesh;
    expect(puffs.count).toBe(0);
    expect(scene.children.filter((o) => o.visible && (o as THREE.Mesh).isMesh && !(o as THREE.InstancedMesh).isInstancedMesh).length).toBe(0);
    clouds.dispose();
    rain.dispose();
  });
});
