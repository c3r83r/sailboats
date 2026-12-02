import * as THREE from 'three';
import { VesselClass } from '../../../../store/simulation/simulation.models';
import { DEG2RAD } from '../../shared/sim-math';
import { BoatModelFactory, createRigParams } from './boat-model-factory';
import { BoatVisual, RigParams, vesselWorldLength } from './boat-visual';
import { HULL_PIVOT_Z } from './multihull-models';
import { NavLights } from './nav-lights';
import { BOAT_SCALE } from './scene-types';

const X_AXIS = new THREE.Vector3(1, 0, 0);

function sailing(p: RigParams): RigParams {
  return Object.assign(p, {
    mainDeploy: 1,
    mainSheet: 0.7,
    jibDeploy: 1,
    jibSheet: 0.7,
    mainLuff: false,
    jibLuff: false,
    jibSide: 1,
    lee: 1,
    gust: 0.5,
    camberScale: 0.8,
    heelRad: 0,
    windLocal: Math.PI / 2,
    mainDown: false,
    dt: 1 / 30,
  });
}

function run(factory: BoatModelFactory, visual: BoatVisual, p: RigParams, seconds: number): void {
  for (let i = 0; i < Math.round(seconds / p.dt); i++) {
    p.t += p.dt;
    factory.updateRig(visual, p);
  }
}

/** Rolls the body as the scene does and returns the world height of a platform point at the waterline. */
function waterlineY(visual: BoatVisual, heelRad: number, z: number): number {
  visual.body.quaternion.setFromAxisAngle(X_AXIS, heelRad);
  visual.group.updateMatrixWorld(true);
  return (visual.hull.parent as THREE.Object3D).localToWorld(new THREE.Vector3(0, 0, z)).y;
}

describe('multihull models', () => {
  beforeAll(() => {
    jest.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue(null);
  });

  afterAll(() => {
    jest.restoreAllMocks();
  });

  it('pivot on the leeward hull: it stays at the waterline while the windward one lifts clear', () => {
    const factory = new BoatModelFactory();
    for (const vessel of ['catamaran', 'luxcat', 'trimaran'] as const) {
      const visual = factory.createBoat('p-' + vessel, false, vessel);
      const z = HULL_PIVOT_Z[vessel];
      const p = sailing(createRigParams());
      for (const heel of [12 * DEG2RAD, -12 * DEG2RAD]) {
        Object.assign(p, { heelRad: heel, lee: heel >= 0 ? 1 : -1 });
        run(factory, visual, p, 0.1);
        const s = Math.sign(heel);
        expect(Math.abs(waterlineY(visual, heel, s * z))).toBeLessThan(1e-6);
        expect(waterlineY(visual, heel, -s * z)).toBeCloseTo(2 * z * Math.sin(Math.abs(heel)) * BOAT_SCALE, 5);
      }
      // Upright: both hulls in the water.
      p.heelRad = 0;
      run(factory, visual, p, 0.1);
      expect(Math.abs(waterlineY(visual, 0, z))).toBeLessThan(1e-9);
    }
    factory.dispose();
  });

  it('beach cat: the crew goes out on the trapeze with a hull up, and spray flies off the leeward bow only', () => {
    const factory = new BoatModelFactory();
    const visual = factory.createBoat('cat', false, 'catamaran');
    const d = visual.driver as unknown as { trapeze: THREE.Line; sprays: { group: THREE.Group }[]; crew: { root: THREE.Group } };
    const p = sailing(createRigParams());
    Object.assign(p, { heelRad: 12 * DEG2RAD, lee: 1, speed: 4.5 });
    run(factory, visual, p, 1);
    expect(d.trapeze.visible).toBe(true);
    // Leeward = starboard: sprays[0] rides the starboard hull, sprays[1] the flying port one.
    expect(d.sprays[0].group.visible).toBe(true);
    expect(d.sprays[1].group.visible).toBe(false);
    // The crew hangs out to windward (port, -Z), beyond the hull.
    visual.group.updateMatrixWorld(true);
    const crew = new THREE.Box3().setFromObject(d.crew.root);
    expect(crew.min.z).toBeLessThan(-HULL_PIVOT_Z.catamaran * BOAT_SCALE - 0.1);

    Object.assign(p, { heelRad: 2 * DEG2RAD });
    run(factory, visual, p, 1);
    expect(d.trapeze.visible).toBe(false);
    expect(d.sprays[1].group.visible).toBe(true);
    Object.assign(p, { speed: 1 });
    run(factory, visual, p, 2);
    expect(d.sprays[0].group.visible).toBe(false);
    Object.assign(p, { capsized: true, sailsHidden: true, sparsHidden: true, heelRad: 1.4 });
    run(factory, visual, p, 0.5);
    expect(d.crew.root.visible).toBe(false);
    factory.dispose();
  });

  it('the cruising cat and the trimaran: inboard wash while the engines run, thrown forward going astern', () => {
    const factory = new BoatModelFactory();
    for (const vessel of ['luxcat', 'trimaran'] as const) {
      const visual = factory.createBoat('e-' + vessel, false, vessel);
      const washes = visual.group.children.filter((c) => ((c as THREE.Mesh).material as THREE.MeshBasicMaterial)?.color?.getHexString?.() === 'f4fbff');
      expect(washes.length).toBe(vessel === 'luxcat' ? 2 : 1);
      const p = sailing(createRigParams());
      run(factory, visual, p, 1);
      expect(washes.every((w) => !w.visible)).toBe(true);
      Object.assign(p, { engineDown: true, engineOn: true, throttle: 1 });
      run(factory, visual, p, 2);
      expect(washes.every((w) => w.visible)).toBe(true);
      const ahead = washes[0].position.x;
      p.throttle = -1;
      run(factory, visual, p, 3);
      expect(washes[0].position.x).toBeGreaterThan(ahead);
      p.engineOn = false;
      run(factory, visual, p, 3);
      expect(washes.every((w) => !w.visible)).toBe(true);
    }
    factory.dispose();
  });

  it('the cruising cat glows at night: saloon windows, deck lamps and lights under the transoms', () => {
    const factory = new BoatModelFactory();
    const visual = factory.createBoat('lux', false, 'luxcat');
    const d = visual.driver as unknown as { night: THREE.Object3D; underwater: THREE.Object3D[] };
    const p = sailing(createRigParams());
    run(factory, visual, p, 0.2);
    expect(d.night.visible).toBe(false);
    p.lamps = 1;
    run(factory, visual, p, 0.2);
    expect(d.night.visible).toBe(true);
    expect(d.underwater.every((u) => u.visible)).toBe(true);
    p.sunk = true;
    run(factory, visual, p, 0.2);
    expect(d.night.visible).toBe(false);
    factory.dispose();
  });

  it('the trimaran towers over the yacht: a 35 m mast on a 32 m hull', () => {
    const factory = new BoatModelFactory();
    const tri = factory.createBoat('t', false, 'trimaran');
    const sloop = factory.createBoat('s', false, 'sloop');
    const p = sailing(createRigParams());
    run(factory, tri, p, 0.2);
    run(factory, sloop, p, 0.2);
    tri.group.updateMatrixWorld(true);
    sloop.group.updateMatrixWorld(true);
    const triBox = new THREE.Box3().setFromObject(tri.group);
    const sloopBox = new THREE.Box3().setFromObject(sloop.group);
    expect(triBox.max.y).toBeGreaterThan(sloopBox.max.y * 3);
    expect(triBox.max.y / vesselWorldLength('trimaran')).toBeGreaterThan(1.05);
    expect(triBox.max.z - triBox.min.z).toBeGreaterThan(vesselWorldLength('trimaran') * 0.65);
    expect(tri.labelY).toBeGreaterThan(triBox.max.y - 0.5);
    factory.dispose();
  });

  it('carries navigation lights on every new class; the motor yacht shows its steaming light whenever under way', () => {
    const factory = new BoatModelFactory();
    for (const vessel of ['catamaran', 'luxcat', 'trimaran', 'motoryacht'] as VesselClass[]) {
      const lights = factory.createBoat('n-' + vessel, false, vessel).lights as NavLights;
      expect(lights).toBeTruthy();
      expect(lights.port.position.z).toBeLessThan(0);
      expect(lights.starboard.position.z).toBeGreaterThan(0);
      expect(lights.port.position.x).toBeGreaterThan(lights.stern.position.x);
      expect(lights.anchor.position.y).toBeGreaterThan(lights.masthead.position.y);
    }
    const night = (p: RigParams) => Object.assign(p, { lamps: 1, viewBearing: 0, anchored: false, engineOn: false });
    const yacht = factory.createBoat('y', false, 'motoryacht');
    factory.updateRig(yacht, night(createRigParams()));
    expect((yacht.lights as NavLights).masthead.visible).toBe(true);
    const cat = factory.createBoat('c', false, 'luxcat');
    const p = night(createRigParams());
    factory.updateRig(cat, p);
    expect((cat.lights as NavLights).masthead.visible).toBe(false);
    p.engineOn = true;
    factory.updateRig(cat, p);
    expect((cat.lights as NavLights).masthead.visible).toBe(true);
    factory.dispose();
  });
});
