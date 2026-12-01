import * as THREE from 'three';
import { WorldMap } from '../../../../store/simulation/simulation.models';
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
});
