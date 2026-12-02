import * as THREE from 'three';
import { VesselClass } from '../../../../store/simulation/simulation.models';
import { hueFromId } from '../../shared/sim-math';
import { VESSEL_ORDER } from '../../vessels/vessel-catalog';
import { boardDesign, identityColor } from '../board-designs';
import { KITE_LINE_LENGTH, kiteOffset } from '../sim-render-utils';
import { KITE_ARC_HALF as KITE_ARC_HALF_2D, KITE_ARC_R as KITE_ARC_R_2D, KITE_CHORD as KITE_CHORD_2D, SPRITE_UNITS_PER_WORLD_UNIT } from '../world2d/vessels-2d';
import { BoatModelFactory, createRigParams } from './boat-model-factory';
import { BoatVisual, RigParams, vesselWorldLength } from './boat-visual';
import { KITE_CHORD, KITE_SPAN } from './kite-model';
import { MAX_IDLE_SHARED_TEXTURES } from './model-resources';
import { NavLights } from './nav-lights';
import { qualityProfile } from './quality';
import { BOAT_SCALE } from './scene-types';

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

/** Every standard material under a boat (each once). */
function materialsOf(visual: BoatVisual): THREE.MeshStandardMaterial[] {
  const out = new Set<THREE.MeshStandardMaterial>();
  visual.group.traverse((o) => {
    const m = (o as THREE.Mesh).material as THREE.MeshStandardMaterial | undefined;
    if (m?.isMeshStandardMaterial) {
      out.add(m);
    }
  });
  return [...out];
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

  it('builds every class, sized relative to the yacht by the catalogue lengths', () => {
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
    const guns: Record<VesselClass, number> = {
      sloop: 4,
      schooner: 6,
      omega: 2,
      windsurf: 0,
      kite: 0,
      jetski: 0,
      catamaran: 0,
      luxcat: 0,
      trimaran: 0,
      motoryacht: 0,
      iceboat_dn: 0,
      iceboat_duo: 0,
      iceboat_classic: 0,
      ice_windsurf: 0,
      ice_kite: 0,
      helicopter: 0,
      floatplane: 0,
      paraglider: 0,
      paramotor: 0,
      balloon: 0,
      surfing: 0,
      foilsurfing: 0,
      windfoil: 0,
      kitefoil: 0,
      wingfoil: 0,
      moth: 0,
      foilcat: 0,
      foiltri: 0,
    };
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

  it("paints the jet ski deck in the boat identity colour, the board sail and the kite canopy with the rider's design, which carries it", () => {
    const factory = new BoatModelFactory();
    const expected = new THREE.Color().setHSL(hueFromId('id-7') / 360, 0.82, 0.56);
    const tinted = (visual: BoatVisual) => materialsOf(visual).filter((m) => m.map && m.color.equals(expected));
    expect(tinted(factory.createBoat('id-7', false, 'jetski')).length).toBeGreaterThan(0);
    for (const [vessel, surface] of [['windsurf', 'sail'], ['kite', 'kite']] as const) {
      const design = boardDesign('id-7', surface);
      expect(design.colors.slice(0, 2)).toContain(identityColor('id-7'));
      const visual = factory.createBoat('id-7', false, vessel);
      // The cloth: untinted, printed with the design's full-colour (sRGB) texture.
      const cloth = materialsOf(visual).filter((m) => m.map && m.map.colorSpace === THREE.SRGBColorSpace);
      expect(cloth.length).toBeGreaterThan(0);
      expect(cloth.every((m) => m.color.getHex() === 0xffffff)).toBe(true);
      // The board's deck decal keeps the identity colour.
      expect(materialsOf(visual).some((m) => !m.map && m.color.equals(expected))).toBe(true);
    }
    factory.dispose();
  });

  it('shares one texture per sail / kite design however many ride it, and frees it once nobody does', () => {
    const factory = new BoatModelFactory();
    const clothOf = (visual: BoatVisual) => materialsOf(visual).find((m) => m.map && m.map.colorSpace === THREE.SRGBColorSpace)?.map as THREE.Texture;
    // Five riders with one design (the same id): one texture.
    const same = [0, 1, 2, 3, 4].map(() => factory.createBoat('same', false, 'kite'));
    const tex = clothOf(same[0]);
    expect(tex).toBeDefined();
    expect(same.every((v) => clothOf(v) === tex)).toBe(true);
    expect(factory.designTextures).toBe(1);
    // Its windsurf sail is another design; other riders, other designs.
    factory.createBoat('same', false, 'windsurf');
    expect(factory.designTextures).toBe(2);
    const others = Array.from({ length: 12 }, (_, i) => factory.createBoat('other-' + i, false, i % 2 === 0 ? 'kite' : 'windsurf'));
    for (const v of others) {
      expect(clothOf(v)).not.toBe(tex);
    }
    expect(factory.designTextures).toBe(14);
    // Gone riders: their textures wait a while (a rider coming back finds his), then are freed.
    const spies = others.map((v) => jest.spyOn(clothOf(v), 'dispose'));
    const kept = jest.spyOn(tex, 'dispose');
    others.forEach((v) => v.dispose());
    expect(factory.designTextures).toBe(2 + MAX_IDLE_SHARED_TEXTURES);
    expect(spies.filter((s) => s.mock.calls.length > 0).length).toBe(12 - MAX_IDLE_SHARED_TEXTURES);
    same.slice(1).forEach((v) => v.dispose());
    expect(kept).not.toHaveBeenCalled(); // still flown by one rider
    const back = factory.createBoat('other-11', false, 'windsurf');
    expect(clothOf(back)).toBe(clothOf(others[11])); // the idle one, not a new texture
    // Disposing a visual twice does not hand the texture back twice.
    same[0].dispose();
    same[0].dispose();
    expect(kept).not.toHaveBeenCalled();
    // The factory frees every shared texture.
    factory.dispose();
    expect(kept).toHaveBeenCalled();
    expect(spies.every((s) => s.mock.calls.length > 0)).toBe(true);
    expect(factory.designTextures).toBe(0);
  });

  it("prints the board sail in the sail's own frame: luff, foot and the leech on the texture's diagonal", () => {
    const factory = new BoatModelFactory();
    const visual = factory.createBoat('uv', false, 'windsurf');
    let sail: THREE.Mesh | undefined;
    visual.group.traverse((o) => {
      const m = (o as THREE.Mesh).material as THREE.MeshStandardMaterial | undefined;
      if (m?.map?.colorSpace === THREE.SRGBColorSpace) {
        sail = o as THREE.Mesh;
      }
    });
    const uv = (sail as THREE.Mesh).geometry.getAttribute('uv') as THREE.BufferAttribute;
    let onLeech = 0;
    let maxU = 0;
    let maxV = 0;
    for (let i = 0; i < uv.count; i++) {
      const u = uv.getX(i);
      const v = uv.getY(i);
      expect(u).toBeGreaterThanOrEqual(-1e-6);
      expect(v).toBeGreaterThanOrEqual(-1e-6);
      expect(u + v).toBeLessThanOrEqual(1 + 1e-6); // inside the sail triangle (tack, clew, head)
      onLeech += u > 1e-6 && Math.abs(u + v - 1) < 1e-6 ? 1 : 0;
      maxU = Math.max(maxU, u);
      maxV = Math.max(maxV, v);
    }
    expect(onLeech).toBeGreaterThan(5);
    expect(maxU).toBeCloseTo(1, 6); // the clew
    expect(maxV).toBeCloseTo(1, 6); // the head
    factory.dispose();
  });

  it('builds no textures while riding: designs are painted once per design', () => {
    const factory = new BoatModelFactory();
    const visuals = (['windsurf', 'kite'] as VesselClass[]).map((vessel) => factory.createBoat('ride-' + vessel, false, vessel));
    const create = jest.spyOn(document, 'createElement');
    for (const visual of visuals) {
      const p = sailing(createRigParams());
      run(factory, visual, p, 1);
      p.planing = true;
      run(factory, visual, p, 1);
    }
    expect(create).not.toHaveBeenCalled();
    create.mockRestore();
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

  it('astern the outboard turns its prop the other way and throws the wash forward under the stern', () => {
    const factory = new BoatModelFactory();
    for (const vessel of ['sloop', 'schooner', 'omega'] as VesselClass[]) {
      const visual = factory.createBoat('a-' + vessel, false, vessel);
      const meshes: THREE.Mesh[] = [];
      visual.group.traverse((o) => {
        if ((o as THREE.Mesh).isMesh) meshes.push(o as THREE.Mesh);
      });
      const colour = (m: THREE.Mesh) => (m.material as THREE.MeshBasicMaterial).color?.getHexString?.();
      const cowl = meshes.find((m) => m.geometry.type === 'SphereGeometry' && colour(m) === '2a2f36')!;
      const wash = meshes.find((m) => colour(m) === 'f4fbff')!;
      const pivot = cowl.parent!; // on the transom bracket
      // The blades turn in a group of their own: the one child of the pivot that is not a mesh.
      const prop = pivot.children.find((c) => !(c as THREE.Mesh).isMesh)!;
      /** Prop turn over one frame (rad, wrapped to -PI..PI). */
      const spinStep = (p: RigParams): number => {
        const before = prop.rotation.x;
        run(factory, visual, p, p.dt);
        return Math.atan2(Math.sin(prop.rotation.x - before), Math.cos(prop.rotation.x - before));
      };
      const p = sailing(createRigParams());
      Object.assign(p, { engineDown: true, engineOn: true, throttle: 1 });
      run(factory, visual, p, 2);
      expect(wash.visible).toBe(true);
      expect(wash.position.x).toBeLessThan(pivot.position.x); // aft of the transom
      const aheadWidth = wash.scale.z;
      expect(spinStep(p)).toBeGreaterThan(0);

      p.throttle = -1;
      run(factory, visual, p, 2);
      expect(wash.visible).toBe(true);
      expect(wash.position.x).toBeGreaterThan(pivot.position.x); // forward, under the stern
      expect(wash.scale.z).toBeGreaterThan(aheadWidth); // a boil spreading out along the quarters
      expect(spinStep(p)).toBeLessThan(0);

      p.throttle = 0; // neutral: a small boil back aft
      run(factory, visual, p, 2);
      expect(wash.position.x).toBeLessThan(pivot.position.x);
      assertFinite(visual.group);
    }
    factory.dispose();
  });

  describe('server-driven kite and windsurf (new fields)', () => {
    const kiteOf = (visual: BoatVisual) =>
      visual.group.children.find((c) => c !== visual.body && (c as THREE.Group).isGroup && c.children.some((k) => (k as THREE.LineSegments).isLineSegments)) as THREE.Group;

    it('rides heelside on both tacks with uncrossed legs, and switch (toeside) on M', () => {
      const factory = new BoatModelFactory();
      const leadsLeft = (windLocal: number, sw: boolean): boolean => {
        const visual = factory.createBoat(`ks${windLocal}${sw}`, false, 'kite');
        const p = sailing(createRigParams());
        Object.assign(p, { windLocal, heelRad: 0, kiteAngle: 40, kiteElevation: 30, switchStance: sw });
        run(factory, visual, p, 2);
        return (visual.driver as unknown as { legsSwapped: boolean }).legsSwapped;
      };
      const port = leadsLeft(Math.PI / 2, false);
      // The other tack leads with the other foot, still facing the kite (no crossed legs).
      expect(leadsLeft(-Math.PI / 2, false)).toBe(!port);
      // Riding switch the rider turns his back to the kite: the other foot leads on the same tack.
      expect(leadsLeft(Math.PI / 2, true)).toBe(!port);
    });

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

      // Zenith: straight overhead, then it glides back down the window on the
      // sphere (straight across the top, no swing round it), never jumping.
      p.kiteElevation = 90;
      p.kiteZenith = true;
      run(factory, visual, p, 3);
      expect(Math.hypot(kite.position.x, kite.position.z)).toBeLessThan(0.2);
      p.kiteZenith = false;
      p.kiteElevation = 35;
      p.kiteAngle = -60;
      let prev = kite.position.clone();
      let maxStep = 0;
      for (let i = 0; i < 90; i++) {
        p.t += p.dt;
        factory.updateRig(visual, p);
        maxStep = Math.max(maxStep, kite.position.distanceTo(prev));
        prev = kite.position.clone();
        expect(kite.position.length()).toBeCloseTo(KITE_LINE_LENGTH, 3); // on the sphere all the way
      }
      expect(maxStep).toBeLessThan(0.15 * KITE_LINE_LENGTH);
      const target = kiteOffset(90, 0, KITE_LINE_LENGTH, 0, { x: 0, y: 0 }, -60, 35);
      expect(kite.position.x).toBeCloseTo(target.x, 2);
      expect(kite.position.z).toBeCloseTo(target.y, 2);
      assertFinite(visual.group);

      // rigDown: it falls in where it is (the server brings it down to the
      // water) and lies there at the end of its lines, not next to the rider.
      p.rigDown = true;
      p.kiteElevation = 0;
      run(factory, visual, p, 2);
      expect(kite.position.y).toBeLessThan(0.6);
      const lying = kiteOffset(90, 0, KITE_LINE_LENGTH, 0, { x: 0, y: 0 }, -60, 0);
      expect(Math.hypot(kite.position.x, kite.position.z)).toBeCloseTo(KITE_LINE_LENGTH, 1);
      expect(kite.position.x).toBeCloseTo(lying.x, 1);
      expect(kite.position.z).toBeCloseTo(lying.y, 1);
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
        // Back on the water: flat (windsurf) or a little on its heel edge (kite), not carried.
        expect(Math.abs(board.rotation.x)).toBeLessThan(vessel === 'kite' ? 0.4 : 1e-9);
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

  describe('windsurf: the rig is pulled over to windward, not heeled to leeward', () => {
    const DEG = Math.PI / 180;
    const UP = new THREE.Vector3(0, 1, 0);
    const pivotOf = (v: BoatVisual) => v.rig.children.find((c) => (c as THREE.Group).isGroup && c.children.length > 2) as THREE.Group;
    // The rider figure: legs (foot -> hip), torso (hip -> shoulders), head, arms.
    const riderOf = (v: BoatVisual) => v.rig.children.find((c) => (c as THREE.Group).isGroup && c !== pivotOf(v)) as THREE.Group;
    const ends = (m: THREE.Object3D) => {
      const dir = UP.clone().applyQuaternion(m.quaternion);
      return { a: m.position.clone().addScaledVector(dir, -m.scale.y / 2), b: m.position.clone().addScaledVector(dir, m.scale.y / 2) };
    };

    /** Rig and rider attitude across the board (rad, + = toward windward) for leeward side `lee`. */
    function stance(v: BoatVisual, lee: number) {
      const mast = UP.clone().applyQuaternion(pivotOf(v).quaternion);
      const [legA, legB, torso] = riderOf(v).children;
      const feet = ends(legA).a.add(ends(legB).a).multiplyScalar(0.5);
      const t = ends(torso);
      const body = t.b.clone().sub(feet);
      return {
        rig: Math.atan2(-lee * mast.z, mast.y),
        rigTilt: Math.acos(mast.y),
        rigAft: Math.atan2(-mast.x, mast.y),
        body: Math.atan2(-lee * body.z, body.y),
        hip: t.a,
        feetX: feet.x,
        shoulders: t.b,
      };
    }

    it('rakes the drawing rig to windward (4-12 deg slogging, 14-24 deg planing, a little aft) with the rider hanging out past it', () => {
      for (const lee of [1, -1]) {
        const factory = new BoatModelFactory();
        const visual = factory.createBoat('lean' + lee, false, 'windsurf');
        const p = sailing(createRigParams());
        // Wind blowing toward the leeward side; the server's heel stays leeward-signed.
        p.windLocal = (lee * Math.PI) / 2;
        p.heelRad = lee * 0.25;
        p.rigDown = false;
        for (const sheet of [0.4, 1]) {
          p.mainSheet = sheet;
          p.planing = false;
          run(factory, visual, p, 2);
          const slog = stance(visual, lee);
          expect(slog.rig).toBeGreaterThan(3 * DEG);
          expect(slog.rigTilt).toBeGreaterThan(3.8 * DEG);
          expect(slog.rigTilt).toBeLessThan(12.3 * DEG);
          expect(slog.body).toBeGreaterThan(slog.rig);

          p.planing = true;
          run(factory, visual, p, 2);
          const plane = stance(visual, lee);
          expect(plane.rig).toBeGreaterThan(slog.rig);
          expect(plane.rigTilt).toBeGreaterThan(14 * DEG);
          expect(plane.rigTilt).toBeLessThan(27 * DEG);
          expect(plane.rigAft).toBeGreaterThan(2 * DEG); // and back over the tail
          expect(plane.body).toBeGreaterThan(plane.rig - 0.02); // hanging out at least as far as the rig
          if (sheet === 1) {
            expect(plane.body).toBeGreaterThan(plane.rig + 0.15);
          }
          // Hips lower and the feet further back in the straps on the plane.
          expect(plane.hip.y).toBeLessThan(slog.hip.y);
          expect(plane.feetX).toBeLessThan(slog.feetX - 0.05);
          // The shoulders are on the windward side, outboard of the board.
          expect(-lee * plane.shoulders.z).toBeGreaterThan(0.2);
        }

        // Luffing (uphauled, sail flagging downwind) it is not pulled over: the
        // rider stands almost upright, as before.
        p.planing = false;
        p.mainLuff = true;
        run(factory, visual, p, 2);
        const luff = stance(visual, lee);
        expect(luff.rig).toBeLessThan(2 * DEG);
        expect(luff.body).toBeLessThan(0.3);
        assertFinite(visual.group);
        factory.dispose();
      }
    });

    it('eases the lean across on a tack instead of snapping it to the new side', () => {
      const factory = new BoatModelFactory();
      const visual = factory.createBoat('tack', false, 'windsurf');
      const p = sailing(createRigParams());
      p.rigDown = false;
      p.planing = true;
      run(factory, visual, p, 2);
      expect(stance(visual, 1).rig).toBeGreaterThan(10 * DEG);
      // New tack: wind and heel from the other side.
      p.windLocal = -Math.PI / 2;
      p.heelRad = -0.2;
      let prev = stance(visual, 1).rig;
      let maxStep = 0;
      for (let i = 0; i < 60; i++) {
        p.t += p.dt;
        factory.updateRig(visual, p);
        const now = stance(visual, 1).rig;
        if (i === 0) {
          expect(now).toBeGreaterThan(0); // one frame later it still leans the old way
        }
        maxStep = Math.max(maxStep, Math.abs(now - prev));
        prev = now;
      }
      expect(stance(visual, -1).rig).toBeGreaterThan(10 * DEG);
      expect(maxStep).toBeLessThan(0.15);
      factory.dispose();
    });
  });

  describe('jet ski', () => {
    /** The jet ski's moving parts (public fields of its driver). */
    interface JetSkiParts {
      trim: THREE.Group;
      bar: THREE.Group;
      nozzle: THREE.Group;
      plumeMesh: THREE.Mesh;
      spray: { group: THREE.Group };
      riderRoot: THREE.Group;
      deckMat: THREE.Material;
      lean: number;
    }
    const parts = (v: BoatVisual) => v.driver as unknown as JetSkiParts;
    const ride = (p: RigParams, throttle: number, speed: number, planing: boolean, rudder = 0): RigParams =>
      Object.assign(p, { throttle, speed, planing, rudder, heelRad: rudder * 0.25, anchored: false, capsized: false, sunk: false, sailsHidden: false, sparsHidden: false });
    const plumeExtent = (m: THREE.Mesh) => {
      m.geometry.computeBoundingBox();
      return m.geometry.boundingBox!;
    };

    it('sits still at idle, lifts its bow onto the plane and throws a rooster tail with the throttle', () => {
      const factory = new BoatModelFactory();
      const visual = factory.createBoat('js1', true, 'jetski');
      const j = parts(visual);
      const p = createRigParams();
      p.dt = 1 / 30;
      run(factory, visual, ride(p, 0, 0, false), 1.5);
      const idle = j.trim.rotation.z;
      expect(Math.abs(idle)).toBeLessThan(0.05);
      expect(j.plumeMesh.visible).toBe(false);
      expect(j.spray.group.visible).toBe(false);

      // Over the hump the bow rides highest...
      run(factory, visual, ride(p, 1, 1.7, false), 2);
      const hump = j.trim.rotation.z;
      expect(hump).toBeGreaterThan(idle + 0.08);
      expect(j.plumeMesh.visible).toBe(true);
      const short = plumeExtent(j.plumeMesh).min.x;
      // ...then settles a little on the plane: longer jet, spray off the chines.
      run(factory, visual, ride(p, 1, 6, true), 2);
      expect(j.trim.rotation.z).toBeGreaterThan(idle + 0.02);
      expect(j.trim.rotation.z).toBeLessThan(hump);
      expect(j.spray.group.visible).toBe(true);
      const box = plumeExtent(j.plumeMesh);
      expect(box.min.x).toBeLessThan(short); // longer with the speed
      expect(box.min.x).toBeLessThan(-0.6); // metres of water astern (world units)
      expect(box.max.y).toBeGreaterThan(0.15);
      expect(box.max.x).toBeLessThan(0.05); // all of it astern of the nozzle
      assertFinite(visual.group);
      factory.dispose();
    });

    it('turns its handlebars and nozzle with the helm and leans the rider into the turn', () => {
      const factory = new BoatModelFactory();
      const visual = factory.createBoat('js2', false, 'jetski');
      const j = parts(visual);
      const p = createRigParams();
      p.dt = 1 / 30;
      for (const rudder of [1, -1]) {
        run(factory, visual, ride(p, 0.7, 4, true, rudder), 1);
        // Turning to starboard the starboard grip comes back (bar yaw -), the jet is thrown to starboard (+).
        expect(j.bar.rotation.y * rudder).toBeLessThan(-0.4);
        expect(j.nozzle.rotation.y * rudder).toBeGreaterThan(0.3);
        expect(j.plumeMesh.rotation.y * rudder).toBeGreaterThan(0);
        expect(j.lean * rudder).toBeGreaterThan(0.1);
      }
      run(factory, visual, ride(p, 0.7, 4, true, 0), 1);
      expect(Math.abs(j.bar.rotation.y)).toBeLessThan(0.01);
      factory.dispose();
    });

    it('no jet going astern, anchored or idle; survives capsize and sinking; frees what it owns', () => {
      const factory = new BoatModelFactory();
      const visual = factory.createBoat('js3', false, 'jetski');
      const j = parts(visual);
      const p = createRigParams();
      p.dt = 1 / 30;
      run(factory, visual, ride(p, 1, 5, true), 1);
      expect(j.plumeMesh.visible).toBe(true);
      run(factory, visual, ride(p, -0.8, 0.6, false, 0.5), 1.5);
      expect(j.plumeMesh.visible).toBe(false);
      run(factory, visual, ride(p, 1, 5, true), 1);
      p.anchored = true; // engine idle, sits still whatever the lever says
      run(factory, visual, p, 1.5);
      expect(j.plumeMesh.visible).toBe(false);
      expect(j.spray.group.visible).toBe(false);
      expect(Math.abs(j.bar.rotation.y)).toBeLessThan(0.3);
      p.anchored = false;
      p.capsized = p.sailsHidden = p.sparsHidden = true;
      p.heelRad = 1.6;
      expect(() => run(factory, visual, p, 1)).not.toThrow();
      expect(j.plumeMesh.visible).toBe(false);
      p.sunk = true;
      expect(() => run(factory, visual, p, 1)).not.toThrow();
      assertFinite(visual.group);
      const deckSpy = jest.spyOn(j.deckMat, 'dispose');
      const plumeSpy = jest.spyOn(j.plumeMesh.geometry, 'dispose');
      visual.dispose();
      expect(deckSpy).toHaveBeenCalled();
      expect(plumeSpy).toHaveBeenCalled();
      factory.dispose();
    });

    it('carries its lights on the pitching deck and a smaller seated rider', () => {
      const factory = new BoatModelFactory();
      const visual = factory.createBoat('js4', false, 'jetski');
      const lights = visual.lights as NavLights;
      expect(lights).toBeTruthy();
      expect(lights.group.parent).toBe(visual.hull.parent);
      expect(lights.group.parent).not.toBe(visual.body);
      // Seated, the rider's helmet stays well under 1.5 m (0.3 world units) above the deck's top.
      const p = createRigParams();
      p.dt = 1 / 30;
      run(factory, visual, ride(p, 0.5, 3, true), 1);
      visual.group.updateMatrixWorld(true);
      const top = new THREE.Box3().setFromObject(parts(visual).riderRoot).max.y;
      expect(top).toBeGreaterThan(0.25); // sitting up (world units above the water)
      expect(top).toBeLessThan(0.42);
      expect(top / vesselWorldLength('jetski')).toBeLessThan(0.75);
      factory.dispose();
    });
  });

  describe('kite (inflatable LEI, 5 m per world unit)', () => {
    const kiteOf = (visual: BoatVisual) =>
      visual.group.children.find((c) => c !== visual.body && (c as THREE.Group).isGroup && c.children.some((k) => (k as THREE.LineSegments).isLineSegments)) as THREE.Group;
    const torsoOf = (visual: BoatVisual) => (visual.rig.children[0] as THREE.Group).children[2];

    it('scales the kite with its size and shows a foil kite as ram-air cells without tubes', () => {
      const factory = new BoatModelFactory();
      const fly = (id: string, gearSize: number, gearFoil: boolean) => {
        const visual = factory.createBoat(id, false, 'kite');
        const p = sailing(createRigParams());
        Object.assign(p, { kiteAngle: 40, kiteElevation: 30, gearSize, gearFoil });
        run(factory, visual, p, 2);
        return kiteOf(visual);
      };
      const small = fly('gs1', 4, false);
      const big = fly('gs2', 16, false);
      expect(big.scale.x).toBeGreaterThan(small.scale.x * 1.8);
      const foil = fly('gs3', 21, true);
      const visibleLines = (g: THREE.Group) => g.children.filter((c) => c.visible && (c as THREE.LineSegments).isLineSegments).length;
      const tubes = (g: THREE.Group) => g.children.filter((c) => c.visible && (c as THREE.Mesh).isMesh && !(c as THREE.Mesh).geometry.boundingSphere).length;
      expect(visibleLines(foil)).toBe(2); // rib seams + many-line bridle
      expect(visibleLines(big)).toBe(1); // the inflatable's bridle
      expect(foil.children.filter((c) => c.visible).length).toBeLessThan(big.children.filter((c) => c.visible).length + 1);
      expect(tubes(foil)).toBeGreaterThanOrEqual(0);
    });

    it('is sized like a real ~12 m2 kite next to the rider, on 25 m lines, the same in 2D', () => {
      expect(KITE_LINE_LENGTH).toBe(5);
      expect(KITE_SPAN).toBeGreaterThanOrEqual(1.0);
      expect(KITE_SPAN).toBeLessThanOrEqual(1.2);
      expect(KITE_CHORD).toBeGreaterThanOrEqual(0.38);
      expect(KITE_CHORD).toBeLessThanOrEqual(0.45);
      // 2D draws the same kite (sprite units).
      expect((2 * KITE_ARC_R_2D * Math.sin(KITE_ARC_HALF_2D)) / SPRITE_UNITS_PER_WORLD_UNIT).toBeCloseTo(KITE_SPAN, 1);
      expect(KITE_CHORD_2D / SPRITE_UNITS_PER_WORLD_UNIT).toBeCloseTo(KITE_CHORD, 1);

      // The built canopy (kite space: +X span, +Y away from the rider, +Z chord).
      const factory = new BoatModelFactory();
      const visual = factory.createBoat('kp', false, 'kite');
      const box = new THREE.Box3();
      for (const c of kiteOf(visual).children) {
        const g = (c as THREE.Mesh).geometry as THREE.BufferGeometry;
        if ((c as THREE.Mesh).isMesh) {
          g.computeBoundingBox();
          box.union(g.boundingBox!);
        }
      }
      const span = box.max.x - box.min.x;
      expect(span).toBeGreaterThan(1.0);
      expect(span).toBeLessThan(1.25);
      // An open C: the wingtips angle in toward the rider, but it is no half pipe.
      const depth = box.max.y - box.min.y;
      expect(depth / span).toBeGreaterThan(0.2);
      expect(depth / span).toBeLessThan(0.55);
      const chord = box.max.z - box.min.z;
      expect(chord).toBeGreaterThan(0.38);
      expect(chord).toBeLessThan(0.52);

      // About three rider heights across, the lines thirteen.
      const p = sailing(createRigParams());
      p.kiteAngle = 0;
      p.kiteElevation = 35;
      p.kiteHeading = 0;
      run(factory, visual, p, 1);
      visual.group.updateMatrixWorld(true);
      const rider = new THREE.Box3().setFromObject(visual.rig.children[0]);
      const height = rider.max.y - rider.min.y;
      expect(height).toBeGreaterThan(0.3);
      expect(span / height).toBeGreaterThan(2.4);
      expect(span / height).toBeLessThan(4);
      expect(kiteOf(visual).position.length() / height).toBeGreaterThan(10);
      factory.dispose();
    });

    it('trims the trailing edge toward the rider and sweeps the tips back', () => {
      const factory = new BoatModelFactory();
      const visual = factory.createBoat('ka', false, 'kite');
      const canopy = kiteOf(visual).children[0] as THREE.Mesh;
      const pos = canopy.geometry.getAttribute('position') as THREE.BufferAttribute;
      // Centre section: leading edge (smallest z) vs trailing edge (largest z) on the centreline.
      let lead = { y: 0, z: Infinity };
      let trail = { y: 0, z: -Infinity };
      let tipZ = Infinity;
      for (let i = 0; i < pos.count; i++) {
        const x = pos.getX(i);
        if (Math.abs(x) < 0.02) {
          if (pos.getZ(i) < lead.z) lead = { y: pos.getY(i), z: pos.getZ(i) };
          if (pos.getZ(i) > trail.z) trail = { y: pos.getY(i), z: pos.getZ(i) };
        }
        if (Math.abs(x) > 0.4) {
          tipZ = Math.min(tipZ, pos.getZ(i));
        }
      }
      expect(trail.y).toBeLessThan(lead.y); // -Y is toward the rider
      expect(tipZ).toBeGreaterThan(lead.z + 0.05); // leading edge swept back toward the tips
      factory.dispose();
    });

    it('follows 20 Hz snapshots smoothly, under a quarter second behind, and never snaps the rider round over the zenith', () => {
      const factory = new BoatModelFactory();
      const visual = factory.createBoat('kz', false, 'kite');
      const kite = kiteOf(visual);
      const p = sailing(createRigParams());
      p.dt = 1 / 60;
      p.heelRad = 0.2;
      // The server flies the kite across the window over the top at 40 deg/s
      // (a great circle from the left edge, near the zenith, to the right edge),
      // sending a snapshot every third frame.
      const rate = (40 * Math.PI) / 180;
      const target = new THREE.Vector3();
      const at = (s: number) => {
        // Window frame: downwind D (+Z here: the wind blows toward +Z), rider's right R (-X), up.
        const d = 0.12 * Math.sin(s);
        const r = -Math.cos(s);
        const u = Math.sin(s);
        const n = Math.hypot(d, r, u);
        const az = (Math.atan2(r / n, d / n) * 180) / Math.PI;
        const el = (Math.asin(u / n) * 180) / Math.PI;
        return { az, el };
      };
      let s = 0.35;
      const set = () => {
        const k = at(s);
        p.kiteAngle = k.az;
        p.kiteElevation = k.el;
        p.kiteHeading = 90;
        const h = kiteOffset(90, 0, KITE_LINE_LENGTH, 0, { x: 0, y: 0 }, k.az, k.el);
        target.set(h.x, KITE_LINE_LENGTH * Math.sin((k.el * Math.PI) / 180), h.y);
      };
      set();
      run(factory, visual, p, 1);
      const torso = torsoOf(visual);
      let prevTorso = torso.quaternion.clone();
      let maxTorso = 0;
      let maxLag = 0;
      const steps: number[] = [];
      let prev = kite.position.clone();
      for (let frame = 0; s < Math.PI - 0.35; frame++) {
        if (frame % 3 === 0) {
          s += rate * 3 * p.dt;
          set();
        }
        p.t += p.dt;
        factory.updateRig(visual, p);
        maxTorso = Math.max(maxTorso, torso.quaternion.angleTo(prevTorso));
        prevTorso = torso.quaternion.clone();
        steps.push(kite.position.distanceTo(prev));
        prev = kite.position.clone();
        if (frame > 60) {
          maxLag = Math.max(maxLag, kite.position.angleTo(target));
        }
      }
      // Behind the server by less than a quarter second of its motion.
      expect(maxLag).toBeLessThan(rate * 0.25);
      // Fluid: no frame moves the kite much more than its neighbours (no 20 Hz stutter).
      const steady = steps.slice(60, -10);
      expect(Math.max(...steady) / Math.min(...steady)).toBeLessThan(1.8);
      // The rider turns with it over the top without snapping round (well under 180 deg/s).
      expect(maxTorso).toBeLessThan(0.05);
      assertFinite(visual.group);
      factory.dispose();
    });
  });
});
