import * as THREE from 'three';
import { computeEnvironment, createEnvironment } from '../weather-visuals';
import { syntheticGrid, syntheticPort } from '../terrain-test-utils';
import { TerrainField } from '../terrain-field';
import { QUALITY_PROFILES, qualityProfile } from './quality';
import { FrameContext } from './scene-types';
import { SkyDome } from './sky-dome';
import { WaterSurface } from './water-surface';
import { WaveField } from './wave-field';
import { WorldLayer } from './world-layer';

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

describe('graphics quality levels', () => {
  beforeAll(() => {
    jest.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue(null);
  });

  it('defines distinct low / medium / high profiles', () => {
    expect(QUALITY_PROFILES.low.pbr).toBe(false);
    expect(QUALITY_PROFILES.low.shadows).toBe(false);
    expect(QUALITY_PROFILES.medium.pbr && QUALITY_PROFILES.medium.shadows).toBe(true);
    expect(QUALITY_PROFILES.medium.postprocess).toBe(false);
    expect(QUALITY_PROFILES.high.postprocess).toBe(true);
    expect(QUALITY_PROFILES.high.shadowMapSize).toBeGreaterThan(QUALITY_PROFILES.medium.shadowMapSize);
    expect(qualityProfile(undefined).quality).toBe('high');
  });

  it('switches sky, water and terrain live and back to the original look', () => {
    const scene = new THREE.Scene();
    const sky = new SkyDome(scene);
    const water = new WaterSurface(scene);
    const world = new WorldLayer(scene);
    const map = {
      seed: 1,
      grid: syntheticGrid(30, 20, 0.25, [{ cx: 15, cy: 10, radius: 6 }]),
      ports: [syntheticPort()],
      waterways: [],
      landmarks: [{ id: 'lh', kind: 'lighthouse' as const, x: 15, y: 5 }],
    };
    world.sync(map, []);
    water.setTerrain(TerrainField.fromGrid(map.grid));
    const waves = new WaveField();
    waves.setWind(90, 6);
    const camera = new THREE.PerspectiveCamera();
    const frame: FrameContext = {
      t: 1,
      dt: 1 / 60,
      focusX: 15,
      focusY: 10,
      windDirection: 90,
      windStrength: 6,
      waves,
      env: computeEnvironment(null, createEnvironment()),
      weather: null,
      cloudAge: 0,
      newStrikes: [],
      quality: 'high',
      worldWidth: 30,
      camera,
    };
    const waterMesh = () =>
      scene.children.find((o) => (o as THREE.Mesh).isMesh && (o as THREE.Mesh).geometry.getAttribute('foam')) as THREE.Mesh;
    const basicWater = waterMesh().material;
    const lowVerts = waterMesh().geometry.getAttribute('position').count;

    for (const q of ['high', 'medium', 'low', 'high'] as const) {
      const p = QUALITY_PROFILES[q];
      sky.setQuality(p);
      water.setQuality(p);
      world.setQuality(p);
      frame.quality = q;
      for (const m of [sky, water, world]) {
        m.update(frame);
      }
    }
    // High: glossy PBR water on a denser mesh, receiving shadows; the sun casts them.
    expect(waterMesh().material).not.toBe(basicWater);
    expect(waterMesh().geometry.getAttribute('position').count).toBeGreaterThan(lowVerts);
    expect(waterMesh().receiveShadow).toBe(true);
    const sun = scene.children.find((o) => (o as THREE.DirectionalLight).isDirectionalLight) as THREE.DirectionalLight;
    expect(sun.castShadow).toBe(true);

    // Back to low: exactly the original material, mesh and no shadows.
    sky.setQuality(QUALITY_PROFILES.low);
    water.setQuality(QUALITY_PROFILES.low);
    world.setQuality(QUALITY_PROFILES.low);
    expect(waterMesh().material).toBe(basicWater);
    expect(waterMesh().geometry.getAttribute('position').count).toBe(lowVerts);
    expect(sun.castShadow).toBe(false);
    expect(scene.environment).toBeNull();

    sky.dispose();
    water.dispose();
    world.dispose();
    expect(scene.children.length).toBe(0);
  });
});
