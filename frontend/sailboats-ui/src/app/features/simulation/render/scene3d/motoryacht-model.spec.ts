import * as THREE from 'three';
import { BoatVisual, RigParams, createRigParams, vesselWorldLength } from './boat-visual';
import { ModelResources, PLAYER_HULL_GLOW } from './model-resources';
import { MOTORYACHT_NAV_MOUNT, MotorYachtKit } from './motoryacht-model';
import { SprayKit } from './planing-spray';
import { SailShaper } from './sail-shaper';
import { BOAT_SCALE } from './scene-types';

/** The motor yacht's moving parts (public fields of its driver). */
interface YachtParts {
  trim: THREE.Group;
  craft: THREE.Group;
  wheel: THREE.Object3D;
  riderRoot: THREE.Group;
  stripeMat: THREE.Material;
  flagMat: THREE.Material;
  plumeMesh: THREE.Mesh;
  washMesh: THREE.Mesh;
  spray: { group: THREE.Group };
  windowGlow: THREE.Mesh;
  courtesy: readonly THREE.Sprite[];
  underwater: readonly THREE.Mesh[];
}

const parts = (v: BoatVisual) => v.driver as unknown as YachtParts;

function kit(): MotorYachtKit {
  return new MotorYachtKit(new ModelResources(), new SailShaper(), new SprayKit());
}

/** Under way at `throttle` and `speed` (world units / s), helm `rudder`. */
function ride(p: RigParams, throttle: number, speed: number, planing: boolean, rudder = 0): RigParams {
  return Object.assign(p, { throttle, speed, planing, rudder, anchored: false, capsized: false, sunk: false, sailsHidden: false, sparsHidden: false });
}

function run(visual: BoatVisual, p: RigParams, seconds: number): void {
  const frames = Math.round(seconds / p.dt);
  for (let i = 0; i < frames; i++) {
    p.t += p.dt;
    visual.driver?.update(p);
  }
}

function fresh(): RigParams {
  const p = createRigParams();
  p.dt = 1 / 30;
  return p;
}

function assertFinite(root: THREE.Object3D): void {
  root.updateMatrixWorld(true);
  root.traverse((o) => {
    for (const v of o.matrixWorld.elements) {
      expect(Number.isFinite(v)).toBe(true);
    }
    const pos = ((o as THREE.Mesh).geometry as THREE.BufferGeometry | undefined)?.attributes?.['position'] as THREE.BufferAttribute | undefined;
    if (pos) {
      for (let i = 0; i < pos.array.length; i++) {
        expect(Number.isFinite(pos.array[i])).toBe(true);
      }
    }
  });
}

/** The mesh geometry's bounds now (a copy: the geometry reuses its box). */
const extent = (m: THREE.Mesh) => {
  m.geometry.computeBoundingBox();
  return (m.geometry.boundingBox as THREE.Box3).clone();
};

describe('luxury motor yacht model', () => {
  beforeAll(() => {
    jest.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue(null);
  });

  afterAll(() => {
    jest.restoreAllMocks();
  });

  it('builds a 19 m yacht at the catalogue size, its shell first in the shared hull', () => {
    const visual = kit().create('my-1', false);
    expect(visual.vessel).toBe('motoryacht');
    visual.group.updateMatrixWorld(true);
    const box = new THREE.Box3().setFromObject(visual.hull);
    const length = box.max.x - box.min.x;
    expect(length / vesselWorldLength('motoryacht')).toBeGreaterThan(0.95);
    expect(length / vesselWorldLength('motoryacht')).toBeLessThan(1.1);
    // About 5 m in the beam, the radar mast some 4.5 m above the waterline.
    expect((box.max.z - box.min.z) / BOAT_SCALE).toBeGreaterThan(1.6);
    expect((box.max.z - box.min.z) / BOAT_SCALE).toBeLessThan(1.9);
    expect(box.max.y / BOAT_SCALE).toBeGreaterThan(1.45);
    expect((visual.hull.children[0] as THREE.Mesh).isMesh).toBe(true);
    expect(visual.labelY).toBeGreaterThan(box.max.y);
    // Navigation lights ride the pitching deck; the ensign is its flag.
    expect(visual.lightMount).toBe(parts(visual).craft);
    expect(parts(visual).craft.parent).toBe(parts(visual).trim);
    expect(visual.flag).not.toBeNull();
    expect(visual.cannonPivots.length).toBe(0);
  });

  it('places the light mounts on the hull: red / green forward of the stern light, the anchor light on top', () => {
    const m = MOTORYACHT_NAV_MOUNT;
    expect(m.side.x).toBeGreaterThan(m.stern.x);
    expect(m.side.z).toBeGreaterThan(0.5);
    expect(m.anchor.y).toBeGreaterThan(m.masthead.y);
    expect(m.masthead.y).toBeGreaterThan(m.side.y);
    expect(m.ballRadius).toBe(0);
  });

  it('stays finite idle, under way, planing, astern, anchored, capsized and sunk', () => {
    const visual = kit().create('my-2', true);
    const p = fresh();
    run(visual, p, 0.5);
    run(visual, ride(p, 0.5, 3, false, 0.4), 0.5);
    run(visual, ride(p, 1, 13, true, -1), 0.5);
    run(visual, ride(p, -1, 1, false, 1), 0.5);
    p.anchored = true;
    run(visual, p, 0.5);
    Object.assign(p, { anchored: false, capsized: true, heelRad: 1.4 });
    run(visual, p, 0.5);
    p.sunk = true;
    run(visual, p, 0.5);
    Object.assign(p, { throttle: Number.NaN, speed: Number.NaN, rudder: Number.NaN, lamps: Number.NaN, capsized: false, sunk: false });
    expect(() => run(visual, p, 0.5)).not.toThrow();
    assertFinite(visual.group);
  });

  it('lifts its bow over the hump and settles a little on the plane', () => {
    const visual = kit().create('my-3', false);
    const y = parts(visual);
    const p = fresh();
    run(visual, ride(p, 0, 0, false), 2);
    const idle = y.trim.rotation.z;
    expect(Math.abs(idle)).toBeLessThan(0.02);
    run(visual, ride(p, 1, 3.6, false), 3);
    const hump = y.trim.rotation.z;
    expect(hump).toBeGreaterThan(idle + 0.05);
    run(visual, ride(p, 1, 12, true), 3);
    const plane = y.trim.rotation.z;
    expect(plane).toBeLessThan(hump - 0.02);
    expect(plane).toBeGreaterThan(idle + 0.01);
    // It rides higher on the plane, and sits level at anchor.
    expect(y.trim.position.y).toBeGreaterThan(0.015);
    p.anchored = true;
    run(visual, p, 4);
    expect(Math.abs(y.trim.rotation.z - idle)).toBeLessThan(0.01);
  });

  it('throws rooster tails with the throttle and the speed, none astern, anchored or sunk', () => {
    const visual = kit().create('my-4', false);
    const y = parts(visual);
    const p = fresh();
    run(visual, ride(p, 0, 0, false), 1.5);
    expect(y.plumeMesh.visible).toBe(false);
    run(visual, ride(p, 0.5, 4, false), 2);
    expect(y.plumeMesh.visible).toBe(true);
    const slow = extent(y.plumeMesh);
    run(visual, ride(p, 1, 13, true), 2);
    const fast = extent(y.plumeMesh);
    expect(fast.min.x).toBeLessThan(slow.min.x - 0.5); // longer
    expect(fast.max.y).toBeGreaterThan(slow.max.y + 0.1); // higher
    expect(fast.min.x).toBeLessThan(-1.8); // metres of water astern (world units)
    expect(fast.max.x).toBeLessThan(0.05); // all of it astern of the transom
    // Two of them, one off each drive.
    expect(fast.max.z).toBeGreaterThan(0.1);
    expect(fast.min.z).toBeLessThan(-0.1);
    expect(y.plumeMesh.position.x).toBeLessThan(-1.5);
    expect((y.plumeMesh.geometry.attributes['position'] as THREE.BufferAttribute).usage).toBe(THREE.DynamicDrawUsage);
    expect(y.plumeMesh.userData['noShadow']).toBe(true);

    run(visual, ride(p, -1, 1, false), 2);
    expect(y.plumeMesh.visible).toBe(false);
    run(visual, ride(p, 1, 13, true), 2);
    expect(y.plumeMesh.visible).toBe(true);
    p.anchored = true;
    run(visual, p, 2);
    expect(y.plumeMesh.visible).toBe(false);
    Object.assign(p, { anchored: false, sunk: true });
    run(visual, p, 2);
    expect(y.plumeMesh.visible).toBe(false);
  });

  it('spreads its wash astern going ahead and throws it forward under the stern going astern', () => {
    const visual = kit().create('my-5', false);
    const y = parts(visual);
    const p = fresh();
    run(visual, ride(p, 1, 10, true), 2);
    const stern = visual.hull.children[0] as THREE.Mesh;
    stern.geometry.computeBoundingBox();
    const transom = (stern.geometry.boundingBox as THREE.Box3).min.x * BOAT_SCALE;
    expect(y.washMesh.visible).toBe(true);
    const ahead = y.washMesh.position.x;
    const aheadWidth = y.washMesh.scale.z;
    expect(ahead).toBeLessThan(transom);
    run(visual, ride(p, -1, 1, false), 2.5);
    expect(y.washMesh.position.x).toBeGreaterThan(transom);
    expect(y.washMesh.position.x).toBeGreaterThan(ahead + 0.8);
    expect(y.washMesh.scale.z).toBeGreaterThan(aheadWidth);
    p.anchored = true;
    run(visual, p, 3);
    expect(y.washMesh.visible).toBe(false);
  });

  it('throws spray off the chines only on the plane', () => {
    const visual = kit().create('my-6', false);
    const y = parts(visual);
    const p = fresh();
    run(visual, ride(p, 1, 4, false), 1.5);
    expect(y.spray.group.visible).toBe(false);
    run(visual, ride(p, 1, 12, true), 1.5);
    expect(y.spray.group.visible).toBe(true);
    p.anchored = true;
    run(visual, p, 2);
    expect(y.spray.group.visible).toBe(false);
  });

  it('turns its wheel with the helm, the skipper\'s hands on it', () => {
    const visual = kit().create('my-7', false);
    const y = parts(visual);
    const p = fresh();
    run(visual, ride(p, 0.6, 6, true, 1), 1);
    expect(y.wheel.rotation.x).toBeGreaterThan(1.2);
    run(visual, ride(p, 0.6, 6, true, -1), 1);
    expect(y.wheel.rotation.x).toBeLessThan(-1.2);
    run(visual, ride(p, 0.6, 6, true, 0), 1);
    expect(Math.abs(y.wheel.rotation.x)).toBeLessThan(0.05);
    // Seated under the hardtop: the skipper's head stays below it.
    visual.group.updateMatrixWorld(true);
    const skipper = new THREE.Box3().setFromObject(y.riderRoot);
    const hull = new THREE.Box3().setFromObject(visual.hull);
    expect(skipper.max.y).toBeLessThan(1.0 * BOAT_SCALE);
    expect(skipper.min.y).toBeGreaterThan(0.25 * BOAT_SCALE);
    expect(skipper.max.z).toBeLessThan(hull.max.z);
    assertFinite(visual.group);
  });

  it('lights its hull windows, the decks and the water at the stern only at night', () => {
    const visual = kit().create('my-8', false);
    const y = parts(visual);
    const p = fresh();
    p.lamps = 0;
    run(visual, ride(p, 0.3, 3, false), 0.5);
    expect(y.windowGlow.visible).toBe(false);
    expect(y.courtesy.every((s) => !s.visible)).toBe(true);
    expect(y.underwater.every((m) => !m.visible)).toBe(true);
    p.lamps = 1;
    run(visual, p, 0.2);
    expect(y.windowGlow.visible).toBe(true);
    expect((y.windowGlow.material as THREE.MeshBasicMaterial).opacity).toBeGreaterThan(0.5);
    expect((y.windowGlow.material as THREE.MeshBasicMaterial).blending).toBe(THREE.AdditiveBlending);
    expect(y.courtesy.length).toBeGreaterThan(3);
    expect(y.courtesy.every((s) => s.visible)).toBe(true);
    expect(y.underwater.every((m) => m.visible)).toBe(true);
    // The glow sits over the windows, not in the shared hull (whose standard materials the player's copy clones).
    let inHull = false;
    visual.hull.traverse((o) => {
      inHull = inHull || o === y.windowGlow;
    });
    expect(inHull).toBe(false);
    expect(y.windowGlow.userData['noShadow']).toBe(true);
    p.sunk = true;
    run(visual, p, 0.2);
    expect(y.windowGlow.visible).toBe(false);
  });

  it('frees what it owns and keeps the shared hull; the player\'s hull glows', () => {
    const k = kit();
    const visual = k.create('my-9', false);
    const y = parts(visual);
    const shared = (visual.hull.children[0] as THREE.Mesh).geometry;
    const sharedSpy = jest.spyOn(shared, 'dispose');
    const spies = [jest.spyOn(y.stripeMat, 'dispose'), jest.spyOn(y.flagMat, 'dispose'), jest.spyOn(y.plumeMesh.geometry, 'dispose')];
    visual.dispose();
    spies.forEach((s) => expect(s).toHaveBeenCalled());
    expect(sharedSpy).not.toHaveBeenCalled();

    // The player's copy: the same geometry under emissive-tinted clones of the hull's materials.
    const mine = k.create('my-10', true);
    const plain = k.create('my-11', false);
    const glowShell = mine.hull.children[0] as THREE.Mesh;
    const plainShell = plain.hull.children[0] as THREE.Mesh;
    expect(glowShell.geometry).toBe(plainShell.geometry);
    expect((glowShell.material as THREE.MeshStandardMaterial).emissive.getHexString()).toBe(PLAYER_HULL_GLOW.slice(1));
    expect((plainShell.material as THREE.MeshStandardMaterial).emissive.getHex()).toBe(0);
    expect(mine.highlighted).toBe(true);
    // Its own identity colour on the sheer stripe, whichever hull it wears.
    expect(parts(mine).stripeMat).not.toBe(parts(plain).stripeMat);
  });
});
