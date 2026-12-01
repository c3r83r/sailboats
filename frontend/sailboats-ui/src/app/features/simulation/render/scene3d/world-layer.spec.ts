import * as THREE from 'three';
import { WorldMap } from '../../../../store/simulation/simulation.models';
import { lightIntensity, lightPhase, lighthouseCharacter } from '../light-character';
import { TerrainField } from '../terrain-field';
import { syntheticGrid, syntheticPort } from '../terrain-test-utils';
import { ROOF_OVERHANG, buildTownLayouts } from '../town-layout';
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

  it('draws the houses at the town plan size, with the lighthouse standing well above them', () => {
    const scene = new THREE.Scene();
    const world = new WorldLayer(scene);
    world.sync(map, []);
    const town = buildTownLayouts(map, world.terrain as TerrainField)[0];
    const houses = town.houses;
    expect(houses.length).toBeGreaterThan(3);
    const meshes = scene.children.filter((o) => (o as THREE.InstancedMesh).isInstancedMesh) as THREE.InstancedMesh[];
    const m = new THREE.Matrix4();
    const p = new THREE.Vector3();
    const q = new THREE.Quaternion();
    const s = new THREE.Vector3();
    const scaleOf = (mesh: THREE.InstancedMesh, i: number) => {
      mesh.getMatrixAt(i, m);
      m.decompose(p, q, s);
      return s.clone();
    };
    // One wall box per house at exactly its footprint, the roof over it with the eaves (no hidden 3D scale).
    const perHouse = meshes.filter((mesh) => mesh.count === houses.length);
    const walls = perHouse.find((mesh) => houses.every((h, i) => Math.abs(scaleOf(mesh, i).x - h.length) < 1e-6));
    const roofs = perHouse.find((mesh) => houses.every((h, i) => Math.abs(scaleOf(mesh, i).x - (h.length + 2 * ROOF_OVERHANG)) < 1e-6));
    expect(walls).toBeDefined();
    expect(roofs).toBeDefined();
    houses.forEach((h, i) => {
      expect(scaleOf(walls!, i).z).toBeCloseTo(h.width, 6);
      expect(scaleOf(roofs!, i).y).toBeCloseTo(h.roofHeight, 6);
      expect(scaleOf(roofs!, i).z).toBeCloseTo(h.width + 2 * ROOF_OVERHANG, 6);
    });
    // Height above the ground of the tallest part of an instance.
    const box = new THREE.Box3();
    const rise = (mesh: THREE.InstancedMesh, i: number) => {
      mesh.geometry.computeBoundingBox();
      mesh.getMatrixAt(i, m);
      box.copy(mesh.geometry.boundingBox as THREE.Box3).applyMatrix4(m);
      const c = box.getCenter(new THREE.Vector3());
      return { x: c.x, z: c.z, top: box.max.y - (world.groundY(c.x, c.z) as number) };
    };
    let houseTop = 0;
    for (const mesh of perHouse) {
      for (let i = 0; i < mesh.count; i++) {
        houseTop = Math.max(houseTop, rise(mesh, i).top);
      }
    }
    const lh = map.landmarks[0];
    let towerTop = 0;
    for (const mesh of meshes) {
      if ((mesh.material as THREE.Material).blending === THREE.AdditiveBlending) {
        continue; // the beams
      }
      for (let i = 0; i < mesh.count; i++) {
        const r = rise(mesh, i);
        if (Math.hypot(r.x - lh.x, r.z - lh.y) < 0.5) {
          towerTop = Math.max(towerTop, r.top);
        }
      }
    }
    expect(houseTop).toBeGreaterThan(0.85); // a ridge about a unit (5 m) up, over a 0.4-unit rider
    expect(houseTop).toBeLessThan(2);
    expect(towerTop).toBeGreaterThan(3); // ~16 m to the gallery
    expect(towerTop).toBeGreaterThan(houseTop * 1.8);
    world.dispose();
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
