import * as THREE from 'three';
import { WorldMap } from '../../../../store/simulation/simulation.models';
import { LocalRider, beachLifeFor } from '../locals/beach-life';
import { OPEN_LAKE, THREE_TOWN_LAKE, THREE_TOWN_PORTS, testMap } from '../locals/beach-test-utils';
import { createEnvironment } from '../weather-visuals';
import { BoatModelFactory } from './boat-model-factory';
import { BoatVisual, RigParams, createRigParams } from './boat-visual';
import { LocalsLayer, MAX_LOCAL_VISUALS } from './locals-layer';
import { FrameContext } from './scene-types';
import { WaveField } from './wave-field';

function frameAt(t: number, focusX: number, focusY: number, windStrength: number): FrameContext {
  return {
    t,
    dt: 1 / 30,
    focusX,
    focusY,
    windDirection: 30,
    windStrength,
    waves: new WaveField(),
    env: createEnvironment(),
    weather: null,
    cloudAge: 0,
    newStrikes: [],
    quality: 'high',
    worldWidth: 60,
    camera: new THREE.PerspectiveCamera(),
  };
}

/** Steps the layer `frames` times at 30 Hz on its injected clock. */
function play(layer: LocalsLayer, clock: { now: number }, frame: FrameContext, map: WorldMap, frames: number, each?: () => void): void {
  for (let i = 0; i < frames; i++) {
    clock.now += 1 / 30;
    frame.t = clock.now;
    layer.update(frame, map, []);
    each?.();
  }
}

/** Every matrix and vertex under `root` is a finite number (each geometry checked once). */
function allFinite(root: THREE.Object3D): boolean {
  root.updateMatrixWorld(true);
  let ok = true;
  const seen = new Set<THREE.BufferGeometry>();
  root.traverse((o) => {
    for (const v of o.matrixWorld.elements) {
      ok &&= Number.isFinite(v);
    }
    const geo = (o as THREE.Mesh).geometry as THREE.BufferGeometry | undefined;
    const pos = geo?.attributes?.['position'] as THREE.BufferAttribute | undefined;
    if (geo && pos && !seen.has(geo)) {
      seen.add(geo);
      for (let i = 0; i < pos.array.length; i++) {
        ok &&= Number.isFinite(pos.array[i]);
      }
    }
  });
  return ok;
}

function assertFinite(root: THREE.Object3D): void {
  expect(allFinite(root)).toBe(true);
}

/** Meshes / lines actually drawn under `root` (every ancestor visible). */
function visibleParts(root: THREE.Object3D): number {
  let n = 0;
  const walk = (o: THREE.Object3D): void => {
    if (!o.visible) {
      return;
    }
    if ((o as THREE.Mesh).isMesh || (o as THREE.Line).isLine) {
      n++;
    }
    o.children.forEach(walk);
  };
  walk(root);
  return n;
}

describe('LocalsLayer (3D)', () => {
  beforeAll(() => {
    jest.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue(null);
  });

  afterAll(() => {
    jest.restoreAllMocks();
  });

  it("gives the riders near the view the boards' own models, poses them, and frees them again", () => {
    const scene = new THREE.Scene();
    const factory = new BoatModelFactory();
    const clock = { now: 100 };
    const ground = jest.fn((): number | null => 0.05);
    const layer = new LocalsLayer(scene, factory, ground, () => clock.now);
    const map = testMap(THREE_TOWN_LAKE, THREE_TOWN_PORTS);
    beachLifeFor(map)?.planAll(); // (the app works the lake out over its first frames)
    const frame = frameAt(clock.now, 30, 20, 8);
    const before = scene.children.length;
    const create = jest.spyOn(factory, 'createBoat');
    play(layer, clock, frame, map, 8);
    const life = beachLifeFor(map);
    expect(life).not.toBeNull();
    const riders = (life?.riders ?? []) as readonly LocalRider[];
    expect(riders.length).toBeGreaterThan(5);
    // Joined while windy: everyone is out, all close enough to see.
    expect(layer.modelled).toBe(Math.min(riders.length, MAX_LOCAL_VISUALS));
    expect(scene.children.length).toBe(before + layer.modelled);
    // The scene's factory built them (shared geometry), one per rider, as boards.
    expect(create).toHaveBeenCalledTimes(layer.modelled);
    for (const call of create.mock.calls) {
      expect(call[1]).toBe(false); // nobody's highlighted hull
      expect(['windsurf', 'kite']).toContain(call[2]);
    }
    for (const group of scene.children.slice(before)) {
      assertFinite(group);
    }
    // Placed where the riders are, on the water.
    const groups = scene.children.slice(before);
    for (const r of riders) {
      expect(groups.some((g) => Math.abs(g.position.x - r.x) < 1e-6 && Math.abs(g.position.z - r.y) < 1e-6)).toBe(true);
    }
    const dispose = jest.spyOn(BoatVisual.prototype, 'dispose');
    const modelled = layer.modelled;
    layer.dispose();
    expect(dispose).toHaveBeenCalledTimes(modelled);
    expect(scene.children.length).toBe(before);
    expect(layer.modelled).toBe(0);
    dispose.mockRestore();
    create.mockRestore();
    factory.dispose();
  });

  it('builds nothing for riders far from the view, at home or without a map, and drops those who go home', () => {
    const scene = new THREE.Scene();
    const factory = new BoatModelFactory();
    const clock = { now: 0 };
    const layer = new LocalsLayer(scene, factory, () => null, () => clock.now);
    // No map: nothing at all.
    const frame = frameAt(0, 30, 20, 8);
    layer.update(frame, null, []);
    expect(layer.modelled).toBe(0);
    // Far away (the fog hides them): no models, though they are out.
    const map = testMap(OPEN_LAKE);
    beachLifeFor(map)?.planAll();
    frame.focusX = 2000;
    frame.focusY = 2000;
    play(layer, clock, frame, map, 10);
    expect(beachLifeFor(map)?.riders.every((r) => r.state === 'ride')).toBe(true);
    expect(layer.modelled).toBe(0);
    // Closer in: built; then the wind dies and they come in, pack up and go home: freed.
    frame.focusX = 30;
    frame.focusY = 25;
    play(layer, clock, frame, map, 5);
    const out = layer.modelled;
    expect(out).toBeGreaterThan(0);
    const dispose = jest.spyOn(BoatVisual.prototype, 'dispose');
    frame.windStrength = 1;
    // Fifteen minutes of a calm, at a few frames per second to keep the test quick.
    for (let i = 0; i < 15 * 60 * 4; i++) {
      clock.now += 0.25;
      frame.t = clock.now;
      layer.update(frame, map, []);
    }
    expect(beachLifeFor(map)?.riders.every((r) => r.state === 'home')).toBe(true);
    expect(layer.modelled).toBe(0);
    expect(dispose).toHaveBeenCalledTimes(out);
    expect(scene.children.length).toBe(0);
    dispose.mockRestore();
    layer.dispose();
    factory.dispose();
  });

  it('models only the nearest riders when there are more than it may build', () => {
    const scene = new THREE.Scene();
    const factory = new BoatModelFactory();
    const clock = { now: 0 };
    const layer = new LocalsLayer(scene, factory, () => null, () => clock.now, 3);
    const map = testMap(THREE_TOWN_LAKE, THREE_TOWN_PORTS);
    beachLifeFor(map)?.planAll();
    const frame = frameAt(0, 30, 33, 8); // off the south town's beach
    play(layer, clock, frame, map, 3);
    expect(layer.modelled).toBe(3);
    const riders = beachLifeFor(map)?.riders ?? [];
    const nearest = riders
      .map((r) => Math.hypot(r.x - frame.focusX, r.y - frame.focusY))
      .sort((a, b) => a - b)
      .slice(0, 3);
    for (const g of scene.children) {
      const d = Math.hypot(g.position.x - frame.focusX, g.position.z - frame.focusY);
      expect(d).toBeLessThanOrEqual(nearest[2] + 1e-3);
    }
    layer.dispose();
    factory.dispose();
  });

  it('walking to or from the house, a rider carries only the board (rig and kite packed away)', () => {
    const factory = new BoatModelFactory();
    for (const vessel of ['windsurf', 'kite'] as const) {
      const visual = factory.createBoat(`local:test:${vessel}`, false, vessel);
      const p: RigParams = createRigParams();
      Object.assign(p, { walking: true, ashore: true, speed: 0.26, rigDown: true, mainDown: true, kiteUp: false, kiteAngle: 80, kiteElevation: 10, kiteHeading: 80, windLocal: 1.2, dt: 1 / 30 });
      const parts = (stowed: boolean): number => {
        p.stowed = stowed;
        for (let i = 0; i < 8; i++) {
          p.t += p.dt;
          factory.updateRig(visual, p);
        }
        assertFinite(visual.group);
        return visibleParts(visual.group);
      };
      const withGear = parts(false);
      const packed = parts(true);
      expect(packed).toBeLessThan(withGear);
      expect(parts(false)).toBe(withGear); // unpacked again on the beach
      visual.dispose();
    }
    factory.dispose();
  });

  it('poses every stage of the day without errors: walking, rigging, launching, riding, jumping, coming in', () => {
    const scene = new THREE.Scene();
    const factory = new BoatModelFactory();
    const clock = { now: 0 };
    const layer = new LocalsLayer(scene, factory, () => 0.04, () => clock.now);
    const map = testMap(OPEN_LAKE);
    beachLifeFor(map)?.planAll(); // joining in a calm: everyone at home
    const frame = frameAt(0, 30, 26, 1);
    const posed = new Set<string>();
    play(layer, clock, frame, map, 2);
    const life = beachLifeFor(map);
    const riders = life?.riders ?? [];
    let last = '';
    let posedJump = false;
    // Wind up for twelve minutes, then calm. The life runs at 10 Hz on the shared clock; the
    // models are posed (a frame or two) whenever someone changes what he is doing, every jump
    // and every 20 s - three.js is slow under jest.
    for (let i = 0; i < 18 * 60 * 10; i++) {
      clock.now += 0.1;
      const windStrength = i < 12 * 60 * 10 ? 8 : 1;
      life?.update(clock.now, { windDirection: 30, windStrength }, []);
      const now = riders.map((r) => r.state).join();
      const jump = riders.some((r) => r.airborne && r.jumpHeight > 1);
      if (now !== last || i % 200 === 0 || (jump && !posedJump)) {
        last = now;
        frame.windStrength = windStrength;
        for (let k = 0; k < 2; k++) {
          frame.t = clock.now;
          layer.update(frame, map, []); // the same clock: poses only, the life does not step twice
        }
        for (const r of riders) {
          posed.add(r.state);
        }
        posedJump ||= jump;
        for (const g of scene.children) {
          assertFinite(g);
        }
      }
    }
    for (const s of ['walkOut', 'rig', 'launch', 'ride', 'comeIn', 'wadeIn', 'derig', 'walkHome', 'home']) {
      expect(posed.has(s)).toBe(true);
    }
    expect(posedJump).toBe(true);
    layer.dispose();
    expect(scene.children.length).toBe(0);
    factory.dispose();
  });
});
