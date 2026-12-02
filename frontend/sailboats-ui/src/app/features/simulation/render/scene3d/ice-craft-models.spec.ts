import * as THREE from 'three';
import { VesselClass } from '../../../../store/simulation/simulation.models';
import { BoatModelFactory, createRigParams } from './boat-model-factory';
import { BoatVisual, RigParams, vesselWorldLength } from './boat-visual';
import { qualityProfile } from './quality';

const ICEBOATS: VesselClass[] = ['iceboat_dn', 'iceboat_duo', 'iceboat_classic'];
const ICE_BOARDS: VesselClass[] = ['ice_windsurf', 'ice_kite'];
const ICE_CRAFT: VesselClass[] = [...ICEBOATS, ...ICE_BOARDS];
const X_AXIS = new THREE.Vector3(1, 0, 0);
/** Heel the scene gives a capsized hull (deg). */
const CAPSIZED_RAD = (82 * Math.PI) / 180;

/** Under way on a beam reach, sail drawing, a little heel. */
function sailing(p: RigParams): RigParams {
  Object.assign(p, {
    mainDeploy: 1,
    mainSheet: 0.8,
    jibDeploy: 1,
    jibSheet: 0.8,
    mainLuff: false,
    jibLuff: false,
    jibSide: 1,
    lee: 1,
    gust: 0.5,
    camberScale: 0.8,
    sailsHidden: false,
    sparsHidden: false,
    heelRad: 0.1,
    windLocal: Math.PI / 2,
    mainDown: false,
    rigDown: false,
    anchored: false,
    capsized: false,
    sunk: false,
    planing: false,
    kiteUp: true,
    kiteAngle: 40,
    kiteElevation: 35,
    speed: 6,
    dt: 1 / 30,
  });
  return p;
}

/**
 * Runs the rig for `seconds` of frames, posing the body as the scene does
 * (the heel rolls it by the class's share, the sunk list on top).
 */
function run(factory: BoatModelFactory, visual: BoatVisual, p: RigParams, seconds: number): void {
  const frames = Math.max(1, Math.round(seconds / p.dt));
  for (let i = 0; i < frames; i++) {
    p.t += p.dt;
    visual.body.quaternion.setFromAxisAngle(X_AXIS, visual.hullRoll * p.heelRad);
    factory.updateRig(visual, p);
  }
  visual.group.updateMatrixWorld(true);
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

function named(root: THREE.Object3D, name: string): THREE.Object3D[] {
  const out: THREE.Object3D[] = [];
  root.traverse((o) => {
    if (o.name === name) {
      out.push(o);
    }
  });
  return out;
}

/** World-space bottom of an object (y), or +Infinity if nothing in it is visible. */
function bottom(o: THREE.Object3D): number {
  o.updateWorldMatrix(true, true);
  return new THREE.Box3().setFromObject(o).min.y;
}

/** The lowest visible mesh of a boat (world y). */
function lowestMesh(visual: BoatVisual): number {
  visual.group.updateMatrixWorld(true);
  let low = Number.POSITIVE_INFINITY;
  const box = new THREE.Box3();
  visual.group.traverseVisible((o) => {
    const mesh = o as THREE.Mesh;
    if (mesh.isMesh) {
      mesh.geometry.computeBoundingBox();
      box.copy(mesh.geometry.boundingBox as THREE.Box3).applyMatrix4(mesh.matrixWorld);
      low = Math.min(low, box.min.y);
    }
  });
  return low;
}

/** Sail cloth: the boat's own segmented planes, reshaped every frame. */
function sails(visual: BoatVisual): THREE.Mesh[] {
  const out: THREE.Mesh[] = [];
  visual.group.traverse((o) => {
    const mesh = o as THREE.Mesh;
    const pos = mesh.isMesh ? (mesh.geometry.attributes['position'] as THREE.BufferAttribute) : null;
    if (pos && pos.usage === THREE.DynamicDrawUsage && mesh.geometry.type === 'PlaneGeometry') {
      out.push(mesh);
    }
  });
  return out;
}

describe('ice craft models', () => {
  beforeAll(() => {
    jest.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue(null);
  });

  afterAll(() => {
    jest.restoreAllMocks();
  });

  it('builds every ice craft as its own class, at its catalogue length', () => {
    const factory = new BoatModelFactory();
    for (const vessel of ICE_CRAFT) {
      const visual = factory.createBoat('b-' + vessel, false, vessel);
      expect(visual.vessel).toBe(vessel);
      visual.group.updateMatrixWorld(true);
      const box = new THREE.Box3().setFromObject(visual.hull);
      const ratio = (box.max.x - box.min.x) / vesselWorldLength(vessel);
      expect(ratio).toBeGreaterThan(0.85);
      expect(ratio).toBeLessThan(1.2);
      visual.dispose();
    }
    factory.dispose();
  });

  it('keeps every ice craft finite: sailing, luffing, lowered, heeled, capsized, a wreck, and an ice kite in the air', () => {
    const factory = new BoatModelFactory();
    factory.setQuality(qualityProfile('high'));
    for (const vessel of ICE_CRAFT) {
      const visual = factory.createBoat('f-' + vessel, true, vessel);
      const p = sailing(createRigParams());
      p.richFx = true;
      run(factory, visual, p, 0.5);
      p.mainLuff = p.jibLuff = true;
      p.mainSheet = 0;
      run(factory, visual, p, 0.3);
      p.mainDeploy = 0;
      p.mainDown = true;
      run(factory, visual, p, 0.3);
      p.heelRad = 0.45;
      run(factory, visual, p, 0.3);
      if (vessel === 'ice_kite') {
        Object.assign(p, { mainDeploy: 1, mainDown: false, mainLuff: false, airborne: true, lift: 1.2, kiteElevation: 85, heelRad: 0 });
        run(factory, visual, p, 0.5);
        Object.assign(p, { airborne: false, lift: 0, landing: 'hard' });
        run(factory, visual, p, 0.5);
      }
      Object.assign(p, { capsized: true, sailsHidden: true, sparsHidden: true, heelRad: CAPSIZED_RAD });
      run(factory, visual, p, 0.3);
      Object.assign(p, { sunk: true, heelRad: 0.3 });
      run(factory, visual, p, 0.3);
      assertFinite(visual.group);
      factory.setHighlighted(visual, false);
      run(factory, visual, p, 0.1);
      assertFinite(visual.group);
      visual.dispose();
    }
    factory.setQuality(qualityProfile('low'));
    factory.dispose();
  });

  it('crews the iceboats in winter gear: one lies in the DN, two sit in the two-seater, five ride the classic', () => {
    const factory = new BoatModelFactory();
    const crews: Record<string, number> = { iceboat_dn: 1, iceboat_duo: 2, iceboat_classic: 5 };
    for (const vessel of ICEBOATS) {
      const visual = factory.createBoat('c', false, vessel);
      expect(named(visual.hull, 'crew').length).toBe(crews[vessel]);
      // Helmets on: every crew member wears one (a dome over the head).
      for (const member of named(visual.hull, 'crew')) {
        expect(member.children.some((m) => ((m as THREE.Mesh).geometry as THREE.SphereGeometry).parameters?.thetaLength < Math.PI)).toBe(true);
      }
    }
    factory.dispose();
  });

  it('swings the boom clear over the crew, sheeted hard nearly amidships and eased out to leeward', () => {
    const factory = new BoatModelFactory();
    for (const vessel of ICEBOATS) {
      const visual = factory.createBoat('b', false, vessel);
      const p = sailing(createRigParams());
      p.heelRad = 0;
      p.mainSheet = 1;
      run(factory, visual, p, 0.1);
      const boom = named(visual.group, 'boom')[0] as THREE.Mesh;
      const helmets = Math.max(...named(visual.hull, 'crew').map((c) => new THREE.Box3().setFromObject(c).max.y));
      expect(new THREE.Box3().setFromObject(boom).min.y).toBeGreaterThan(helmets);
      // Sheeted hard the boom stays near the centreline; let go it swings out to leeward (+Z here).
      const hard = new THREE.Box3().setFromObject(boom).max.z;
      p.mainSheet = 0;
      run(factory, visual, p, 0.1);
      const eased = new THREE.Box3().setFromObject(boom).max.z;
      expect(eased).toBeGreaterThan(hard * 3);
    }
    factory.dispose();
  });

  it('turns the steering runner with the helm: under the bow on the DN and the two-seater, at the stern (the other way) on the classic', () => {
    const factory = new BoatModelFactory();
    for (const vessel of ICEBOATS) {
      const visual = factory.createBoat('s', false, vessel);
      const runner = named(visual.group, 'steerRunner')[0];
      expect(runner).toBeDefined();
      expect(named(runner, 'steerBlade').length).toBe(1);
      const p = sailing(createRigParams());
      p.rudder = 1;
      run(factory, visual, p, 0.1);
      const stern = vessel === 'iceboat_classic';
      expect(runner.position.x > 0).toBe(!stern);
      // To starboard (+Z): a bow runner points its nose there, a stern runner swings the other way.
      expect(Math.sign(runner.rotation.y)).toBe(stern ? 1 : -1);
      expect(Math.abs(runner.rotation.y)).toBeGreaterThan(0.2);
      p.rudder = 0;
      run(factory, visual, p, 0.1);
      expect(runner.rotation.y).toBeCloseTo(0, 6);
    }
    factory.dispose();
  });

  it('hikes on its leeward runner: the windward one comes up, and capsized it lies on the leeward one', () => {
    const factory = new BoatModelFactory();
    for (const vessel of ICEBOATS) {
      const visual = factory.createBoat('h', false, vessel);
      const runners = named(visual.hull, 'runner');
      expect(runners.length).toBe(2);
      const leeward = runners.find((r) => r.position.z > 0) as THREE.Object3D;
      const windward = runners.find((r) => r.position.z < 0) as THREE.Object3D;
      const p = sailing(createRigParams());
      p.heelRad = 0;
      run(factory, visual, p, 0.1);
      expect(bottom(leeward)).toBeCloseTo(0, 2);
      expect(bottom(windward)).toBeCloseTo(0, 2);
      p.heelRad = 0.25; // to starboard: starboard (+Z) is to leeward
      run(factory, visual, p, 0.1);
      expect(Math.abs(bottom(leeward))).toBeLessThan(0.01);
      expect(bottom(windward)).toBeGreaterThan(0.08);
      expect(lowestMesh(visual)).toBeGreaterThan(-0.02);
      Object.assign(p, { capsized: true, sailsHidden: true, sparsHidden: true, heelRad: CAPSIZED_RAD });
      run(factory, visual, p, 0.1);
      expect(Math.abs(bottom(leeward))).toBeLessThan(0.01);
      expect(bottom(windward)).toBeGreaterThan(0.3);
      expect(sails(visual).every((s) => !s.visible)).toBe(true);
    }
    factory.dispose();
  });

  it('lies on the ice as a wreck: no sail, the mast over the side, nothing sunk through the ice', () => {
    const factory = new BoatModelFactory();
    for (const vessel of ICEBOATS) {
      const visual = factory.createBoat('w', false, vessel);
      const p = sailing(createRigParams());
      run(factory, visual, p, 0.2);
      expect(sails(visual).some((s) => s.visible)).toBe(true);
      Object.assign(p, { sunk: true, sailsHidden: true, heelRad: 0.2 });
      run(factory, visual, p, 0.2);
      expect(sails(visual).every((s) => !s.visible)).toBe(true);
      const mast = named(visual.group, 'mast')[0];
      expect(Math.abs(mast.rotation.x)).toBeGreaterThan(0.8);
      expect(lowestMesh(visual)).toBeGreaterThan(-0.02);
    }
    factory.dispose();
  });

  it('stands the boards on two skate blades, nothing below the ice while riding however hard edged', () => {
    const factory = new BoatModelFactory();
    for (const vessel of ICE_BOARDS) {
      const visual = factory.createBoat('k-' + vessel, false, vessel);
      const blades = named(visual.hull, 'blade');
      expect(blades.length).toBe(2);
      const p = sailing(createRigParams());
      p.heelRad = 0.35;
      p.edge = 1;
      run(factory, visual, p, 1.5);
      expect(visual.body.position.y).toBeGreaterThan(0.01); // up on the blades
      expect(lowestMesh(visual)).toBeGreaterThan(-0.01);
      expect(Math.min(...blades.map(bottom))).toBeCloseTo(0, 2);
      // A planing flag (water) throws no spray here.
      p.planing = true;
      run(factory, visual, p, 1);
      let spray = 0;
      visual.group.traverseVisible((o) => {
        const m = (o as THREE.Mesh).material as THREE.MeshLambertMaterial | undefined;
        spray += (o as THREE.Mesh).isMesh && m?.type === 'MeshLambertMaterial' && m.map ? 1 : 0;
      });
      expect(spray).toBe(0);
    }
    factory.dispose();
  });

  it('on the ice the rider walks on it, and thrown off is on his feet beside the board, never in the water', () => {
    const factory = new BoatModelFactory();
    for (const vessel of ICE_BOARDS) {
      const visual = factory.createBoat('r-' + vessel, false, vessel);
      const p = sailing(createRigParams());
      Object.assign(p, { walking: true, ashore: false, rigDown: true, mainDown: true, speed: 0.2, heelRad: 0 });
      run(factory, visual, p, 1);
      expect(visual.body.position.y).toBe(0);
      expect(lowestMesh(visual)).toBeGreaterThan(-0.01); // not wading
      Object.assign(p, { walking: false, capsized: true, sailsHidden: true, sparsHidden: true, heelRad: CAPSIZED_RAD });
      run(factory, visual, p, 1);
      expect(lowestMesh(visual)).toBeGreaterThan(-0.01); // not swimming under the ice
    }
    factory.dispose();
  });

  it('throws up snow dust behind the runners at speed, none at rest or capsized', () => {
    const factory = new BoatModelFactory();
    for (const vessel of ICE_CRAFT) {
      const visual = factory.createBoat('d-' + vessel, false, vessel);
      const dust = named(visual.group, 'iceDust')[0];
      expect(dust).toBeDefined();
      const p = sailing(createRigParams());
      p.speed = 0;
      run(factory, visual, p, 1);
      expect(dust.visible).toBe(false);
      p.speed = 8;
      run(factory, visual, p, 1.5);
      expect(dust.visible).toBe(true);
      // Behind the craft, low over the ice.
      const box = new THREE.Box3().setFromObject(dust);
      expect(box.min.y).toBeGreaterThan(-0.01);
      expect(box.max.y).toBeLessThan(0.5);
      Object.assign(p, { capsized: true, sailsHidden: true, sparsHidden: true, heelRad: CAPSIZED_RAD });
      run(factory, visual, p, 3);
      expect(dust.visible).toBe(false);
    }
    factory.dispose();
  });

  it('frees what each boat owns on dispose and keeps the shared parts', () => {
    const factory = new BoatModelFactory();
    for (const vessel of ICE_CRAFT) {
      const visual = factory.createBoat('o-' + vessel, false, vessel);
      const owned: THREE.BufferGeometry[] = [];
      const shared: THREE.BufferGeometry[] = [];
      visual.group.traverse((o) => {
        const g = (o as THREE.Mesh).geometry as THREE.BufferGeometry | undefined;
        if (g) {
          ((g.attributes['position'] as THREE.BufferAttribute).usage === THREE.DynamicDrawUsage ? owned : shared).push(g);
        }
      });
      expect(owned.length).toBeGreaterThan(0);
      const ownedSpies = owned.map((g) => jest.spyOn(g, 'dispose'));
      const sharedSpies = shared.map((g) => jest.spyOn(g, 'dispose'));
      visual.dispose();
      ownedSpies.forEach((s) => expect(s).toHaveBeenCalled());
      sharedSpies.forEach((s) => expect(s).not.toHaveBeenCalled());
    }
    factory.dispose();
  });
});
