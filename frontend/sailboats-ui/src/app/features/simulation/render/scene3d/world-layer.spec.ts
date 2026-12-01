import * as THREE from 'three';
import { WorldMap } from '../../../../store/simulation/simulation.models';
import { lightIntensity, lightPhase, lighthouseCharacter } from '../light-character';
import { syntheticGrid, syntheticPort } from '../terrain-test-utils';
import { computeEnvironment, createEnvironment } from '../weather-visuals';
import { FrameContext } from './scene-types';
import { WaveField } from './wave-field';
import { WorldLayer } from './world-layer';

// Smoke test of the 3D world modules without a GPU: builds every mesh from a
// synthetic map, animates a frame, swaps the map and disposes.
describe('WorldLayer (3D geography)', () => {
  beforeAll(() => {
    // jsdom has no 2D canvas; the modules must cope with a null context.
    jest.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue(null);
  });

  const map: WorldMap = {
    seed: 7,
    grid: syntheticGrid(30, 20, 0.25, [{ cx: 15, cy: 10, radius: 6 }]),
    ports: [syntheticPort()],
    waterways: [
      {
        id: 'w1',
        from: 'port-1',
        to: 'port-2',
        points: [
          { x: 22.5, y: 10 },
          { x: 27, y: 4 },
        ],
        marks: [
          { x: 23, y: 9.3, side: 'port' },
          { x: 23, y: 10.7, side: 'starboard' },
        ],
      },
    ],
    landmarks: [{ id: 'lh-1', kind: 'lighthouse', x: 15, y: 4.6 }],
  };

  const frame = (t: number): FrameContext => {
    const waves = new WaveField();
    waves.setWind(90, 5);
    return {
      t,
      dt: 1 / 60,
      focusX: 15,
      focusY: 10,
      windDirection: 90,
      windStrength: 5,
      waves,
      env: computeEnvironment(null, createEnvironment()),
      weather: null,
      cloudAge: 0,
      newStrikes: [],
      quality: 'high',
      worldWidth: 30,
      camera: new THREE.PerspectiveCamera(),
    };
  };

  it('builds terrain, towns, lighthouses and marks, then frees them', () => {
    const scene = new THREE.Scene();
    const world = new WorldLayer(scene);
    expect(world.sync(map, [])).toBe(true);
    expect(world.sync(map, [])).toBe(false); // same map: no rebuild
    expect(world.terrain).not.toBeNull();
    expect(world.groundY(15, 10)).toBeGreaterThan(1); // island top
    expect(world.groundY(2, 2)).toBeLessThan(0); // seabed

    const instanced = scene.children.filter((o) => (o as THREE.InstancedMesh).isInstancedMesh) as THREE.InstancedMesh[];
    expect(instanced.length).toBeGreaterThanOrEqual(8); // walls, roofs, plazas, decks, posts, tower parts, beams, marks
    expect(scene.children.some((o) => (o as THREE.Sprite).isSprite)).toBe(true); // lighthouse glow

    world.update(frame(0));
    world.update(frame(1.5));

    // A new map replaces everything; no map falls back to flat island shapes.
    expect(world.sync({ ...map, ports: [] }, [])).toBe(true);
    expect(
      world.sync(null, [{ id: 'i', points: [{ x: 1, y: 1 }, { x: 3, y: 1 }, { x: 2, y: 3 }] }]),
    ).toBe(true);
    expect(world.terrain).toBeNull();

    world.dispose();
    expect(scene.children.length).toBe(0);
  });

  it('lights the lighthouse only at night, flashing its character', () => {
    const scene = new THREE.Scene();
    const world = new WorldLayer(scene);
    world.sync(map, []);
    const glow = scene.children.find((o) => (o as THREE.Sprite).isSprite) as THREE.Sprite;
    const beams = scene.children.find(
      (o) => (o as THREE.InstancedMesh).isInstancedMesh && ((o as THREE.InstancedMesh).material as THREE.Material).blending === THREE.AdditiveBlending,
    ) as THREE.InstancedMesh;
    expect(glow && beams).toBeTruthy();

    // By day: plain glass, no glow, no beams.
    for (const t of [0, 0.4, 2, 5]) {
      const day = frame(t);
      day.env.lampsOn = 0;
      world.update(day);
      expect(glow.visible).toBe(false);
      expect(beams.visible).toBe(false);
    }

    // At night the glow follows the character (seeded from the lake seed).
    const c = lighthouseCharacter(map.seed, 'lh-1');
    const phase = lightPhase(map.seed, 'lh-1', c);
    let lit = 0;
    let dark = 0;
    for (let t = 0; t < c.period; t += 0.1) {
      const night = frame(t);
      night.env.lampsOn = 1;
      world.update(night);
      expect(beams.visible).toBe(true);
      const on = lightIntensity(c, t, phase) > 0.02;
      expect(glow.visible).toBe(on);
      if (on) lit++;
      else dark++;
    }
    expect(lit).toBeGreaterThan(0);
    expect(dark).toBeGreaterThan(0);
    world.dispose();
  });
});
