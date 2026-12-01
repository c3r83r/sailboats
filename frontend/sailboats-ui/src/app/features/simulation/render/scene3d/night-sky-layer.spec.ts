import * as THREE from 'three';
import { GraphicsQuality, WeatherState } from '../../../../store/simulation/simulation.models';
import { MOON_CYCLE_DAYS, moonPhase } from '../moon';
import { applyNightSky } from '../night-sky';
import { CLEAR_VISIBILITY, computeEnvironment, createEnvironment } from '../weather-visuals';
import { QUALITY_PROFILES } from './quality';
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

const SEED = 5;

function weather(timeOfDay: number, phase: number, over: Partial<WeatherState> = {}): WeatherState {
  const cycle = MOON_CYCLE_DAYS * 24 * 60;
  return {
    gameMinutes: ((((phase - moonPhase(0, SEED)) % 1) + 1) % 1) * cycle,
    timeOfDay,
    regime: 'fair',
    windDirection: 90,
    windKnots: 6,
    gustKnots: 7,
    pressure: 1018,
    pressureTrend: 0,
    temperature: 16,
    cloudCover: 0.2,
    rain: 0,
    fog: 0,
    visibility: CLEAR_VISIBILITY,
    waveHeight: 0.3,
    wavePeriod: 3,
    layers: { stratus: 0, altostratus: 0, cirrus: 0.1 },
    clouds: [],
    warnings: [],
    ...over,
  };
}

function frame(w: WeatherState, quality: GraphicsQuality): FrameContext {
  const env = applyNightSky(computeEnvironment(w, createEnvironment()), w, SEED);
  const camera = new THREE.PerspectiveCamera(52, 16 / 9, 0.2, 400);
  camera.position.set(10, 2, 14);
  camera.lookAt(10, 2, 30); // looking south
  return {
    t: 1,
    dt: 1 / 60,
    focusX: 10,
    focusY: 10,
    windDirection: 90,
    windStrength: 6,
    waves: new WaveField(),
    env,
    weather: w,
    cloudAge: 0,
    newStrikes: [],
    quality,
    worldWidth: 28,
    camera,
  };
}

describe('3D night sky', () => {
  beforeAll(() => {
    jest.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue(null);
  });

  function build(quality: GraphicsQuality) {
    const scene = new THREE.Scene();
    const sky = new SkyDome(scene);
    sky.setQuality(QUALITY_PROFILES[quality]);
    const moon = scene.children.find(
      (o) => (o as THREE.Mesh).isMesh && !!((o as THREE.Mesh).material as THREE.ShaderMaterial).uniforms?.['uLight'],
    ) as THREE.Mesh;
    const stars = scene.children.find((o) => (o as THREE.Points).isPoints) as THREE.Points;
    const lights = scene.children.filter((o) => (o as THREE.DirectionalLight).isDirectionalLight) as THREE.DirectionalLight[];
    const hemi = scene.children.find((o) => (o as THREE.HemisphereLight).isHemisphereLight) as THREE.HemisphereLight;
    return { scene, sky, moon, stars, lights, hemi };
  }

  const keyLight = (lights: THREE.DirectionalLight[]) => lights.reduce((s, l) => s + l.intensity, 0);

  it('shows a full moon and dimmer stars at night, and lights the scene with it', () => {
    const { scene, sky, moon, stars, lights, hemi } = build('high');
    expect(lights.length).toBe(2); // sun + moon, always present (no recompiles)

    sky.update(frame(weather(1, 0.5), 'high'));
    expect(moon.visible).toBe(true);
    expect(moon.position.y).toBeGreaterThan(100); // high in the sky
    const light = (moon.material as THREE.ShaderMaterial).uniforms['uLight'].value as THREE.Vector3;
    expect(light.z).toBeCloseTo(1, 3); // full: lit from the viewer's side
    expect(stars.visible).toBe(true);
    expect(stars.geometry.drawRange.count).toBe(1500);
    const fullStars = (stars.material as THREE.ShaderMaterial).uniforms['uStars'].value;
    const fullLight = keyLight(lights);
    const fullAmbient = hemi.intensity;
    expect(fullLight).toBeGreaterThan(0.3);
    // Deep night: the shadow-casting key light carries the moonlight.
    const shadowLight = lights.find((l) => l.castShadow)!;
    expect(shadowLight.intensity).toBeCloseTo(fullLight, 6);
    expect(shadowLight.position.y).toBeGreaterThan(50);

    // New moon: no moon in the night sky, more stars, darker.
    sky.update(frame(weather(1, 0), 'high'));
    expect(moon.visible).toBe(false);
    expect((stars.material as THREE.ShaderMaterial).uniforms['uStars'].value).toBeGreaterThan(fullStars);
    expect(keyLight(lights)).toBe(0);
    expect(hemi.intensity).toBeLessThan(fullAmbient);

    sky.dispose();
    expect(scene.children.length).toBe(0);
  });

  it('keeps a pale moon by day, without stars or moonlight', () => {
    const { sky, moon, stars, lights } = build('medium');
    // First quarter in the afternoon: up in the east-south-east.
    sky.update(frame(weather(16, 0.25), 'medium'));
    expect(moon.visible).toBe(true);
    const lit = (moon.material as THREE.ShaderMaterial).uniforms['uLit'].value;
    expect(lit).toBeLessThan(0.3);
    expect(stars.visible).toBe(false);
    const moonLight = lights.find((l) => !l.castShadow)!;
    expect(moonLight.intensity).toBe(0);
    sky.dispose();
  });

  it('hides the sky under thick cloud and draws fewer stars on low', () => {
    const { sky, moon, stars } = build('low');
    sky.update(frame(weather(1, 0.5), 'low'));
    expect(stars.geometry.drawRange.count).toBe(600);
    expect(stars.visible).toBe(true);
    sky.update(frame(weather(1, 0.5, { cloudCover: 1, layers: { stratus: 1, altostratus: 1, cirrus: 0 } }), 'low'));
    expect(stars.visible).toBe(false);
    expect(moon.visible).toBe(false);
    sky.dispose();
  });
});
