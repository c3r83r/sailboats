import * as THREE from 'three';
import { VesselClass } from '../../../../store/simulation/simulation.models';
import { VESSELS } from '../../vessels/vessel-catalog';
import { BoatModelFactory } from './boat-model-factory';
import { BoatVisual, RigParams, createRigParams } from './boat-visual';
import { BOAT_SCALE } from './scene-types';

const FOILS: VesselClass[] = ['windfoil', 'kitefoil', 'wingfoil', 'moth', 'foilcat', 'foiltri'];

function sailing(): RigParams {
  return Object.assign(createRigParams(), {
    mainDeploy: 1,
    mainSheet: 0.7,
    jibDeploy: 1,
    jibSheet: 0.7,
    jibSide: 1,
    lee: 1,
    gust: 0.5,
    camberScale: 0.8,
    heelRad: 0.1,
    windLocal: Math.PI / 2,
    rigDown: false,
    kiteUp: true,
    kiteAngle: 20,
    kiteElevation: 35,
    dt: 1 / 30,
  });
}

function run(factory: BoatModelFactory, visual: BoatVisual, p: RigParams, seconds: number): void {
  for (let t = 0; t < seconds; t += p.dt) {
    p.t += p.dt;
    factory.updateRig(visual, p);
  }
}

/** The foil hung under the hull (the hull group's child named 'foil'). */
function foilOf(visual: BoatVisual): THREE.Object3D | undefined {
  return visual.hull.children.find((c) => c.name === 'foil');
}

describe('foiling craft in 3D', () => {
  beforeAll(() => {
    jest.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue(null);
  });

  afterAll(() => {
    jest.restoreAllMocks();
  });

  it('hangs a foil under every one deep enough to stay in the water at its ride height, and no deeper than it breaches', () => {
    const factory = new BoatModelFactory();
    for (const vessel of FOILS) {
      for (const highlighted of [false, true]) {
        const visual = factory.createBoat('f-' + vessel, highlighted, vessel);
        expect(visual.vessel).toBe(vessel);
        const foil = foilOf(visual);
        expect(foil).toBeDefined();
        visual.group.updateMatrixWorld(true);
        const low = new THREE.Box3().setFromObject(foil!).min.y;
        const spec = VESSELS[vessel].foil!;
        // World units below the waterline (5 m each): the foil reaches below the ride height.
        expect(-low * 5).toBeGreaterThan(spec.rideHeightM);
        expect(-low * 5).toBeLessThan(spec.breachM * 1.5);
        visual.dispose();
      }
    }
    factory.dispose();
  });

  it('keeps every foil craft finite sailing, flying, pumping, capsized and sunk', () => {
    const factory = new BoatModelFactory();
    for (const vessel of FOILS) {
      const visual = factory.createBoat('g-' + vessel, false, vessel);
      const p = sailing();
      run(factory, visual, p, 0.5);
      p.lift = VESSELS[vessel].foil!.rideHeightM / 5;
      p.pumping = true;
      run(factory, visual, p, 0.5);
      p.pumping = false;
      p.rigDown = true;
      run(factory, visual, p, 0.3);
      p.capsized = p.sailsHidden = p.sparsHidden = true;
      run(factory, visual, p, 0.3);
      p.sunk = true;
      run(factory, visual, p, 0.3);
      visual.group.updateMatrixWorld(true);
      visual.group.traverse((o) => {
        for (const e of o.matrixWorld.elements) {
          expect(Number.isFinite(e)).toBe(true);
        }
      });
      visual.dispose();
    }
    factory.dispose();
  });

  it('gives the windfoil the windsurf rig and the wingfoil a hand-held wing instead of mast, sail and wishbone', () => {
    const factory = new BoatModelFactory();
    const rigOf = (v: BoatVisual) =>
      v.driver as unknown as { inner?: { rigPivot?: THREE.Group }; rigPivot?: THREE.Group; camRig?: THREE.Group };
    const windfoil = factory.createBoat('w', false, 'windfoil');
    const mast = rigOf(windfoil).rigPivot!;
    // Mast, sail and wishbone all shown; only the camber cams wait for a cambered (big) sail.
    const cams = rigOf(windfoil).camRig;
    expect(mast.children.filter((c) => c !== cams).every((c) => c.visible)).toBe(true);
    const wing = factory.createBoat('w', false, 'wingfoil');
    const pivot = rigOf(wing).inner!.rigPivot!;
    const shown = pivot.children.filter((c) => c.visible);
    expect(shown).toHaveLength(1);
    expect(shown[0].children.length).toBe(3); // canopy, leading edge, strut
    // The wing is held about where the windsurfer's boom is: above the deck, below the rider's head.
    wing.group.updateMatrixWorld(true);
    const box = new THREE.Box3().setFromObject(shown[0]);
    expect(box.min.y).toBeGreaterThan(0);
    expect((box.max.y - box.min.y) / BOAT_SCALE).toBeLessThan(1.5);
    // A pump stroke works the wing.
    const p = sailing();
    p.pumping = true;
    p.t = 0.1;
    factory.updateRig(wing, p);
    expect(shown[0].rotation.y).not.toBe(0);
    // Drawn to its size: a 7 m2 wing spans the square root of 7/5 of the 5 m2 one.
    p.wingSize = 7;
    factory.updateRig(wing, p);
    expect(shown[0].scale.x).toBeCloseTo(Math.sqrt(7 / 5), 6);
    p.wingSize = undefined;
    factory.updateRig(wing, p);
    expect(shown[0].scale.x).toBeCloseTo(1, 6);
    windfoil.dispose();
    wing.dispose();
    factory.dispose();
  });

  it('puts the Moth sailor out on the windward rack', () => {
    const factory = new BoatModelFactory();
    const moth = factory.createBoat('m', false, 'moth');
    const p = sailing();
    for (const lee of [1, -1]) {
      p.lee = lee;
      run(factory, moth, p, 0.2);
      const sailor = (moth.driver as unknown as { sailor: { hip: THREE.Vector3 } }).sailor;
      // Scaled joints: windward is the side away from the lee.
      expect(Math.sign(sailor.hip.z)).toBe(-lee);
    }
    moth.dispose();
    factory.dispose();
  });
});
