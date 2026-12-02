import * as THREE from 'three';
import { ForesailKind } from '../../../../store/simulation/simulation.models';
import { BoatModelFactory, createRigParams } from './boat-model-factory';
import { BoatVisual, RigParams } from './boat-visual';

function sailing(p: RigParams, kind: ForesailKind | null, sheet: number): RigParams {
  return Object.assign(p, {
    mainDeploy: 1,
    mainSheet: 0.1,
    jibDeploy: 1,
    jibSheet: 0.1,
    mainLuff: false,
    jibLuff: false,
    jibSide: -1,
    lee: 1,
    gust: 0.5,
    camberScale: 1,
    extraKind: kind,
    extraDeploy: kind ? 1 : 0,
    extraSheet: sheet,
    extraLuff: false,
    dt: 1 / 30,
    t: 1,
  });
}

type BigParts = { mesh: THREE.Mesh; pole: THREE.Mesh; guy: THREE.Line; sheet: THREE.Line };

function bigSail(visual: BoatVisual): BigParts {
  // Keelboats keep it on the driver, multihulls on their rig parts.
  const d = visual.driver as unknown as { big?: BigParts; rig?: { big: BigParts } };
  return (d.big ?? d.rig?.big) as BigParts;
}

function box(mesh: THREE.Mesh): THREE.Box3 {
  const pos = (mesh.geometry as THREE.BufferGeometry).attributes['position'] as THREE.BufferAttribute;
  const b = new THREE.Box3();
  const v = new THREE.Vector3();
  for (let i = 0; i < pos.count; i++) {
    v.fromBufferAttribute(pos, i);
    expect(Number.isFinite(v.x + v.y + v.z)).toBe(true);
    b.expandByPoint(v);
  }
  return b;
}

describe('big headsails in 3D', () => {
  beforeAll(() => {
    jest.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue(null);
  });

  afterAll(() => {
    jest.restoreAllMocks();
  });

  it('flies a spinnaker from the masthead, its tack on the pole to windward, blown out ahead of the boat', () => {
    const factory = new BoatModelFactory();
    const visual = factory.createBoat('s', false, 'sloop');
    factory.updateRig(visual, sailing(createRigParams(), 'spinnaker', 0));
    const big = bigSail(visual);
    expect(big.mesh.visible).toBe(true);
    expect(big.pole.visible).toBe(true);
    expect(big.guy.visible).toBe(true);
    const b = box(big.mesh);
    // Leeward is +z: the pole (the tack) goes out to windward, the clew to leeward.
    expect(b.min.z).toBeLessThan(-0.5);
    expect(b.max.z).toBeGreaterThan(0.5);
    // Up to the masthead, and ballooning forward of the bow (the stem is at x 1.3).
    expect(b.max.y).toBeGreaterThan(3.4);
    expect(b.max.x).toBeGreaterThan(1.6);
    // A balloon, not a flat triangle: deep from front to back.
    expect(b.max.x - b.min.x).toBeGreaterThan(1);
  });

  it('flies a gennaker from the bowsprit end with the clew far out to leeward, and a genoa on the forestay', () => {
    const factory = new BoatModelFactory();
    const visual = factory.createBoat('s', false, 'sloop');
    factory.updateRig(visual, sailing(createRigParams(), 'gennaker', 0.2));
    const big = bigSail(visual);
    expect(big.pole.visible).toBe(false);
    const genn = box(big.mesh);
    expect(genn.max.z).toBeGreaterThan(1);
    expect(genn.max.x).toBeGreaterThan(1.5);
    factory.updateRig(visual, sailing(createRigParams(), 'genoa', 0.5));
    const genoa = box(big.mesh);
    // Low and long: its clew overlaps well aft of the mast (x 0.25), near the deck.
    expect(genoa.min.x).toBeLessThan(0);
    expect(genoa.min.y).toBeLessThan(0.9);
    // Nothing set: nothing drawn.
    factory.updateRig(visual, sailing(createRigParams(), null, 0));
    expect(big.mesh.visible).toBe(false);
    expect(big.sheet.visible).toBe(false);
  });

  it('gives the cruising cat and the trimaran their big sails too', () => {
    const factory = new BoatModelFactory();
    for (const vessel of ['luxcat', 'trimaran', 'schooner'] as const) {
      const visual = factory.createBoat(vessel, false, vessel);
      const kind: ForesailKind = vessel === 'schooner' ? 'spinnaker' : 'gennaker';
      factory.updateRig(visual, sailing(createRigParams(), kind, 0.2));
      const big = bigSail(visual);
      expect(big.mesh.visible).toBe(true);
      box(big.mesh);
    }
  });
});
