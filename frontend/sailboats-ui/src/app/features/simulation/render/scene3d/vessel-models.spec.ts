import * as THREE from 'three';
import { VesselClass } from '../../../../store/simulation/simulation.models';
import { hueFromId } from '../../shared/sim-math';
import { VESSEL_ORDER } from '../../vessels/vessel-catalog';
import { KITE_LINE_LENGTH, kiteOffset } from '../sim-render-utils';
import { BoatModelFactory, createRigParams } from './boat-model-factory';
import { BoatVisual, RigParams, vesselWorldLength } from './boat-visual';
import { NavLights } from './nav-lights';
import { qualityProfile } from './quality';

function sailing(p: RigParams): RigParams {
  Object.assign(p, {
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
    sailsHidden: false,
    sparsHidden: false,
    heelRad: 0.2,
    windLocal: Math.PI / 2, // wind blowing toward starboard (+Z): a beam reach
    mainDown: false,
    anchored: false,
    capsized: false,
    sunk: false,
    planing: false,
    kiteUp: true,
    dt: 1 / 30,
  });
  return p;
}

/** Runs the rig for `seconds` of frames. */
function run(factory: BoatModelFactory, visual: BoatVisual, p: RigParams, seconds: number): void {
  const frames = Math.round(seconds / p.dt);
  for (let i = 0; i < frames; i++) {
    p.t += p.dt;
    factory.updateRig(visual, p);
  }
}

function assertFinite(root: THREE.Object3D): void {
  root.updateMatrixWorld(true);
  root.traverse((o) => {
    for (const v of o.matrixWorld.elements) {
      expect(Number.isFinite(v)).toBe(true);
    }
    const geo = (o as THREE.Mesh).geometry as THREE.BufferGeometry | undefined;
    const pos = geo?.attributes?.['position'] as THREE.BufferAttribute | undefined;
    if (pos) {
      for (let i = 0; i < pos.array.length; i++) {
        expect(Number.isFinite(pos.array[i])).toBe(true);
      }
    }
  });
}

/** Hull length along the bow axis in world units (body scale applied). */
function hullLength(visual: BoatVisual): number {
  visual.group.updateMatrixWorld(true);
  const box = new THREE.Box3().setFromObject(visual.hull);
  return box.max.x - box.min.x;
}

describe('vessel models', () => {
  beforeAll(() => {
    jest.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue(null);
  });

  afterAll(() => {
    jest.restoreAllMocks();
  });

  it('builds all five classes, sized relative to the yacht by the catalogue lengths', () => {
    const factory = new BoatModelFactory();
    const sloop = hullLength(factory.createBoat('a', false, 'sloop'));
    for (const vessel of VESSEL_ORDER) {
      const visual = factory.createBoat('b-' + vessel, false, vessel);
      expect(visual.vessel).toBe(vessel);
      const len = hullLength(visual);
      // Hull geometry (not counting bowsprits / rudders) within 15% of the target.
      expect(len / vesselWorldLength(vessel)).toBeGreaterThan(0.85);
      expect(len / vesselWorldLength(vessel)).toBeLessThan(1.2);
      expect(len / sloop).toBeCloseTo(vesselWorldLength(vessel) / vesselWorldLength('sloop'), 0);
      visual.dispose();
    }
    factory.dispose();
  });

  it('keeps every vessel finite through sailing, luffing, dropped, planing, capsized and sunk', () => {
    const factory = new BoatModelFactory();
    factory.setQuality(qualityProfile('high'));
    for (const vessel of VESSEL_ORDER) {
      const visual = factory.createBoat('boat-' + vessel, true, vessel);
      const p = sailing(createRigParams());
      run(factory, visual, p, 1);
      p.planing = true;
      run(factory, visual, p, 1);
      p.mainLuff = p.jibLuff = true;
      run(factory, visual, p, 0.5);
      p.mainDown = true;
      p.mainDeploy = 0;
      run(factory, visual, p, 0.5);
      p.capsized = p.sailsHidden = p.sparsHidden = true;
      run(factory, visual, p, 0.5);
      p.sunk = true;
      run(factory, visual, p, 0.5);
      assertFinite(visual.group);
      factory.setHighlighted(visual, false);
      expect(visual.highlighted).toBe(false);
      visual.dispose();
    }
    factory.setQuality(qualityProfile('low'));
    factory.dispose();
  });

  it('gives guns per side as in the catalogue', () => {
    const factory = new BoatModelFactory();
    const guns: Record<VesselClass, number> = { sloop: 4, schooner: 6, omega: 2, windsurf: 0, kite: 0 };
    for (const vessel of VESSEL_ORDER) {
      expect(factory.createBoat('g', false, vessel).cannonPivots.length).toBe(guns[vessel]);
    }
    factory.dispose();
  });

  it('flies the kite downwind on the shared 2D offset, ~35 degrees up', () => {
    const factory = new BoatModelFactory();
    const visual = factory.createBoat('kiter', false, 'kite');
    const p = sailing(createRigParams());
    p.mainLuff = true; // unpowered: no sweep, so the offset is exact
    p.heelRad = 0;
    run(factory, visual, p, 3);
    const kite = visual.group.children.find((c) => c !== visual.body && (c as THREE.Group).isGroup && c.children.some((k) => (k as THREE.LineSegments).isLineSegments)) as THREE.Group;
    expect(kite).toBeDefined();
    const expected = kiteOffset(90, 0, KITE_LINE_LENGTH * 0.88, 0, { x: 0, y: 0 });
    expect(kite.position.x).toBeCloseTo(expected.x, 3);
    expect(kite.position.z).toBeCloseTo(expected.y, 3);
    // Downwind (the wind blows toward +Z here) and well up in the air.
    expect(kite.position.z).toBeGreaterThan(0);
    const elev = Math.atan2(kite.position.y, Math.hypot(kite.position.x, kite.position.z));
    expect(elev).toBeGreaterThan(0.5);
    expect(elev).toBeLessThan(0.8);

    // No wind for the kite: it falls into the water ahead of the board.
    p.kiteUp = false;
    run(factory, visual, p, 2);
    expect(kite.position.y).toBeLessThan(0.6);
    expect(kite.position.x).toBeGreaterThan(0.5);
    expect(Math.hypot(kite.position.x, kite.position.z)).toBeLessThan(2);
    factory.dispose();
  });

  it('paints the board sail and the kite canopy in the boat identity colour', () => {
    const factory = new BoatModelFactory();
    const expected = new THREE.Color().setHSL(hueFromId('id-7') / 360, 0.82, 0.56);
    for (const vessel of ['windsurf', 'kite'] as VesselClass[]) {
      const visual = factory.createBoat('id-7', false, vessel);
      let found = 0;
      visual.group.traverse((o) => {
        const m = (o as THREE.Mesh).material as THREE.MeshStandardMaterial | undefined;
        if (m?.isMeshStandardMaterial && m.map && m.color.equals(expected)) {
          found++;
        }
      });
      expect(found).toBeGreaterThan(0);
    }
    factory.dispose();
  });

  it('frees a boat-owned geometry on dispose but keeps the shared hull', () => {
    const factory = new BoatModelFactory();
    for (const vessel of VESSEL_ORDER) {
      const visual = factory.createBoat('d', false, vessel);
      const owned: THREE.BufferGeometry[] = [];
      const shared = (visual.hull.children[0] as THREE.Mesh).geometry as THREE.BufferGeometry;
      visual.group.traverse((o) => {
        const g = (o as THREE.Mesh).geometry as THREE.BufferGeometry | undefined;
        if (g && (g.attributes['position'] as THREE.BufferAttribute).usage === THREE.DynamicDrawUsage) {
          owned.push(g);
        }
      });
      expect(owned.length).toBeGreaterThan(0);
      const spies = owned.map((g) => jest.spyOn(g, 'dispose'));
      const sharedSpy = jest.spyOn(shared, 'dispose');
      visual.dispose();
      spies.forEach((s) => expect(s).toHaveBeenCalled());
      expect(sharedSpy).not.toHaveBeenCalled();
    }
    factory.dispose();
  });

  it('gives the keelboats an outboard: tilts down, wash with throttle, masthead light at night', () => {
    const factory = new BoatModelFactory();
    for (const vessel of ['sloop', 'schooner', 'omega'] as VesselClass[]) {
      const visual = factory.createBoat('o-' + vessel, false, vessel);
      const meshes: THREE.Mesh[] = [];
      visual.group.traverse((o) => {
        if ((o as THREE.Mesh).isMesh) meshes.push(o as THREE.Mesh);
      });
      const colour = (m: THREE.Mesh) => (m.material as THREE.MeshBasicMaterial).color?.getHexString?.();
      const cowl = meshes.find((m) => m.geometry.type === 'SphereGeometry' && colour(m) === '2a2f36')!;
      const wash = meshes.find((m) => colour(m) === 'f4fbff')!;
      // The steaming light is one of the navigation lights (seen here from ahead: viewBearing 0).
      const lamp = (visual.lights as NavLights).masthead;
      expect(cowl && wash && lamp).toBeTruthy();
      expect(wash.castShadow).toBe(false);
      const pivot = cowl.parent!;
      const p = sailing(createRigParams());
      run(factory, visual, p, 0.5);
      expect(pivot.rotation.z).toBeLessThan(-1); // tilted up
      expect(wash.visible).toBe(false);
      p.engineDown = true;
      p.engineOn = true;
      p.throttle = 1;
      run(factory, visual, p, 1.5);
      expect(pivot.rotation.z).toBeCloseTo(0, 5); // leg in the water
      expect(wash.visible).toBe(true);
      expect(lamp.visible).toBe(false); // daytime
      p.lamps = 1;
      run(factory, visual, p, 0.1);
      expect(lamp.visible).toBe(true);
      p.engineOn = false;
      run(factory, visual, p, 2);
      expect(lamp.visible).toBe(false);
      expect(wash.visible).toBe(false);
      assertFinite(visual.group);
    }
    factory.dispose();
  });

  describe('server-driven kite and windsurf (new fields)', () => {
    const kiteOf = (visual: BoatVisual) =>
      visual.group.children.find((c) => c !== visual.body && (c as THREE.Group).isGroup && c.children.some((k) => (k as THREE.LineSegments).isLineSegments)) as THREE.Group;

    it('puts the kite on the wind-window sphere at the server azimuth / elevation', () => {
      const factory = new BoatModelFactory();
      const visual = factory.createBoat('k1', false, 'kite');
      const p = sailing(createRigParams());
      p.heelRad = 0;
      p.kiteAngle = 30;
      p.kiteElevation = 35;
      run(factory, visual, p, 2);
      const kite = kiteOf(visual);
      const horiz = kiteOffset(90, 0, KITE_LINE_LENGTH, 0, { x: 0, y: 0 }, 30, 35);
      expect(kite.position.x).toBeCloseTo(horiz.x, 3);
      expect(kite.position.z).toBeCloseTo(horiz.y, 3);
      expect(kite.position.y).toBeCloseTo(KITE_LINE_LENGTH * Math.sin((35 * Math.PI) / 180), 3);
      // Radius = the lines (the board is at the origin of the boat frame).
      expect(kite.position.length()).toBeCloseTo(KITE_LINE_LENGTH, 3);

      // Zenith: straight overhead, then the azimuth swings smoothly, never jumping.
      p.kiteElevation = 90;
      p.kiteZenith = true;
      run(factory, visual, p, 3);
      expect(Math.hypot(kite.position.x, kite.position.z)).toBeLessThan(0.2);
      p.kiteZenith = false;
      p.kiteElevation = 35;
      p.kiteAngle = -60;
      p.t += p.dt;
      factory.updateRig(visual, p);
      const firstStep = Math.atan2(kite.position.z, kite.position.x);
      run(factory, visual, p, 3);
      const settled = Math.atan2(kite.position.z, kite.position.x);
      expect(Math.abs(settled - firstStep)).toBeGreaterThan(0.3);
      const target = kiteOffset(90, 0, KITE_LINE_LENGTH, 0, { x: 0, y: 0 }, -60, 35);
      expect(kite.position.x).toBeCloseTo(target.x, 2);
      expect(kite.position.z).toBeCloseTo(target.y, 2);
      assertFinite(visual.group);

      // rigDown: the kite drops into the water ahead of the board.
      p.rigDown = true;
      run(factory, visual, p, 2);
      expect(kite.position.y).toBeLessThan(0.6);
      expect(kite.position.x).toBeGreaterThan(0.5);
      factory.dispose();
    });

    it('shows a blob shadow in the air and a landing splash on touchdown (medium/high only)', () => {
      const factory = new BoatModelFactory();
      for (const vessel of ['windsurf', 'kite'] as VesselClass[]) {
        const visual = factory.createBoat('j-' + vessel, false, vessel);
        const meshes: THREE.Mesh[] = [];
        visual.group.traverse((o) => {
          if ((o as THREE.Mesh).isMesh) meshes.push(o as THREE.Mesh);
        });
        const shadow = meshes.find((m) => (m.material as THREE.MeshBasicMaterial).alphaMap)!;
        const splash = meshes.find((m) => (m.geometry as THREE.CylinderGeometry).type === 'CylinderGeometry' && (m.material as THREE.Material).type === 'MeshLambertMaterial')!;
        expect(shadow).toBeDefined();
        expect(splash).toBeDefined();
        const p = sailing(createRigParams());
        p.airborne = true;
        p.lift = 1.5;
        run(factory, visual, p, 0.2);
        expect(shadow.visible).toBe(true);
        expect(shadow.position.y).toBeCloseTo(-1.5 + 0.025, 5); // on the water below the lifted board
        // Low: touchdown without a splash.
        p.airborne = false;
        p.lift = 0;
        p.landing = 'clean';
        run(factory, visual, p, 0.1);
        expect(shadow.visible).toBe(false);
        expect(splash.visible).toBe(false);
        // Medium/high: a new verdict throws the splash, which dies away.
        p.landing = null;
        run(factory, visual, p, 0.1);
        p.richFx = true;
        p.landing = 'crash';
        run(factory, visual, p, 0.2);
        expect(splash.visible).toBe(true);
        run(factory, visual, p, 1.2);
        expect(splash.visible).toBe(false);
        assertFinite(visual.group);
        visual.dispose();
      }
      factory.dispose();
    });

    it('points the LEI kite by kiteHeading, four lines, bar tilting with kiteSteer', () => {
      const factory = new BoatModelFactory();
      const visual = factory.createBoat('k2', false, 'kite');
      const kite = kiteOf(visual);
      const p = sailing(createRigParams());
      p.heelRad = 0;
      p.kiteAngle = 0;
      p.kiteElevation = 35;
      p.kiteHeading = 0;
      run(factory, visual, p, 2);
      const nose = () => new THREE.Vector3(0, 0, -1).applyQuaternion(kite.quaternion);
      // Heading 0: leading edge up the window.
      expect(nose().y).toBeGreaterThan(0.7);
      // +90: to the rider's right looking downwind (wind blows toward +Z here,
      // so the rider's right is -X).
      p.kiteHeading = 90;
      run(factory, visual, p, 2);
      expect(nose().x).toBeLessThan(-0.7);
      // Belly toward the rider: the kite's +Y points away from the board.
      const outward = new THREE.Vector3(0, 1, 0).applyQuaternion(kite.quaternion);
      expect(outward.dot(kite.position.clone().normalize())).toBeGreaterThan(0.9);
      // Zenith: flat overhead, the leading edge facing upwind.
      p.kiteElevation = 90;
      p.kiteHeading = 0;
      run(factory, visual, p, 3);
      expect(outward.copy(new THREE.Vector3(0, 1, 0)).applyQuaternion(kite.quaternion).y).toBeGreaterThan(0.95);
      expect(nose().z).toBeLessThan(-0.9);

      // Four lines in one LineSegments.
      const lines = visual.group.children.find((c) => (c as THREE.LineSegments).isLineSegments) as THREE.LineSegments;
      expect(lines.geometry.getAttribute('position').count).toBe(4 * 7 * 2);

      // kiteSteer -1: the red (left) end is pulled in toward the rider.
      p.kiteElevation = 35;
      p.kiteSteer = -1;
      run(factory, visual, p, 1);
      const reds = visual.rig.children.filter((c) => ((c as THREE.Mesh).material as THREE.MeshStandardMaterial)?.color?.getHexString?.() === 'e2432a');
      const whites = visual.rig.children.filter((c) => ((c as THREE.Mesh).material as THREE.MeshStandardMaterial)?.color?.getHexString?.() === 'eef1f3');
      expect(reds.length).toBeGreaterThan(0);
      const toKite = kite.position.clone().normalize();
      const redReach = reds[0].position.clone().multiplyScalar(0.47).dot(toKite);
      const whiteReach = whites[0].position.clone().multiplyScalar(0.47).dot(toKite);
      expect(redReach).toBeLessThan(whiteReach);
      assertFinite(visual.group);
      factory.dispose();
    });

    it('puts a walking rider on foot carrying the board (kite and windsurf)', () => {
      const factory = new BoatModelFactory();
      for (const vessel of ['kite', 'windsurf'] as VesselClass[]) {
        const visual = factory.createBoat('w-' + vessel, false, vessel);
        const p = sailing(createRigParams());
        p.walking = true;
        p.rigDown = true;
        p.kiteUp = false;
        p.speed = 0.5;
        run(factory, visual, p, 1);
        const board = visual.hull.parent as THREE.Object3D;
        expect(board).not.toBe(visual.body);
        expect(Math.abs(board.rotation.x)).toBeGreaterThan(1.4); // carried on edge
        p.walking = false;
        p.rigDown = false;
        p.kiteUp = true;
        run(factory, visual, p, 1);
        expect(board.rotation.x).toBe(0);
        // A highlight swap keeps the hull in the carry group.
        factory.setHighlighted(visual, true);
        expect(visual.hull.parent).toBe(board);
        assertFinite(visual.group);
      }
      factory.dispose();
    });

    it('rakes the windsurf rig along the board and lays it flat when rigDown', () => {
      const factory = new BoatModelFactory();
      const visual = factory.createBoat('w1', false, 'windsurf');
      const pivot = visual.rig.children.find((c) => (c as THREE.Group).isGroup) as THREE.Group;
      const mastUp = () => new THREE.Vector3(0, 1, 0).applyQuaternion(pivot.quaternion);
      const p = sailing(createRigParams());
      p.rigDown = false;
      p.rake = 1; // luff up: mast toward the tail
      run(factory, visual, p, 2);
      expect(mastUp().x).toBeLessThan(-0.3);
      p.rake = -1; // bear away: mast toward the nose
      run(factory, visual, p, 2);
      expect(mastUp().x).toBeGreaterThan(0.3);
      p.rigDown = true;
      run(factory, visual, p, 1);
      expect(Math.abs(mastUp().y)).toBeLessThan(0.1);
      assertFinite(visual.group);
      factory.dispose();
    });
  });
});
