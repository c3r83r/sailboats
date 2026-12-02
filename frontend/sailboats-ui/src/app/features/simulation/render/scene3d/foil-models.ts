import * as THREE from 'three';
import { clamp01, hashId } from '../../shared/sim-math';
import { WindsurfKit, RiderKit } from './board-models';
import { BoatVisual, RigParams, VesselDriver, vesselModelLength } from './boat-visual';
import { KiteKit } from './kite-model';
import { ModelResources } from './model-resources';
import {
  CAT_FRONT_BEAM,
  CAT_STERN,
  CAT_Z,
  CatamaranKit,
  Crew,
  FLOAT_L,
  FLOAT_X,
  FLOAT_Z,
  MultihullRig,
  RigParts,
  SailPlan,
  TRI_STERN,
  TrimaranKit,
  bar,
  buildHull,
  makeNetTexture,
  netMesh,
} from './multihull-models';
import { PlaningSpray, SprayKit, SprayLayout } from './planing-spray';
import { SLOOP_SAIL, SailShaper, SailTextureStyle, profile } from './sail-shaper';
import { BOAT_SCALE } from './scene-types';
import { VesselKit } from './vessel-parts';

// The foiling craft (server: Foils): their siblings' boards and hulls with a
// hydrofoil underneath - a mast (strut) down from the board or hull, a
// fuselage and a front wing and a stabiliser on the boards, T-foils on the
// Moth, curved J / L foils and T rudders on the multihulls. The scene lifts
// the whole boat by the server's ride height while it flies; the foils reach
// down far enough to stay in the water at that height and only break the
// surface about where the server breaches. Model units, body frame: +X bow,
// +Y up, +Z starboard.

/** Metres to model units (a world unit is 5 m; a model unit BOAT_SCALE world units). */
const M = 1 / (5 * BOAT_SCALE);

/** One strut of a foil (a board's mast, a daggerboard, a rudder) with the wing at its foot. */
export interface FoilStrut {
  x: number;
  z: number;
  /** Underside of the board / hull where the strut leaves it, and how deep it reaches below. */
  top: number;
  depth: number;
  /** Strut chord (fore and aft). */
  chord: number;
  /** The wing at its foot: span and chord; `reach` sets it off to one side (J / L foils, + = toward +Z). */
  wingSpan: number;
  wingChord: number;
  reach?: number;
  /** Board foils: a fuselage forward / aft of the strut with the stabiliser at its tail. */
  fore?: number;
  aft?: number;
  stabSpan?: number;
  stabChord?: number;
}

/** Carbon foil parts of one class, built once. */
export function buildFoil(res: ModelResources, struts: readonly FoilStrut[]): THREE.Group {
  const mat = res.mat(new THREE.MeshStandardMaterial({ color: new THREE.Color('#1b1f25'), roughness: 0.32, metalness: 0.35 }), 0.6);
  const group = new THREE.Group();
  group.name = 'foil';
  for (const s of struts) {
    const thick = Math.max(0.006, s.chord * 0.16);
    const strut = new THREE.Mesh(res.geo(new THREE.BoxGeometry(s.chord, s.depth, thick)), mat);
    strut.position.set(s.x, s.top - s.depth / 2, s.z);
    group.add(strut);
    const foot = s.top - s.depth;
    // Wings: flattened ellipsoids, the planform of a foil wing.
    const wing = new THREE.Mesh(res.geo(new THREE.SphereGeometry(1, 16, 6).scale(s.wingChord / 2, thick * 0.55, s.wingSpan / 2)), mat);
    wing.position.set(s.x + s.wingChord * 0.15, foot, s.z + (s.reach ?? 0));
    group.add(wing);
    if (s.fore !== undefined && s.aft !== undefined) {
      const length = s.fore + s.aft;
      const body = new THREE.Mesh(res.geo(new THREE.CylinderGeometry(thick * 0.8, thick * 0.5, length, 8).rotateZ(-Math.PI / 2)), mat);
      body.position.set(s.x + (s.fore - s.aft) / 2, foot, s.z);
      group.add(body);
      wing.position.x = s.x + s.fore * 0.6;
      if (s.stabSpan && s.stabChord) {
        const stab = new THREE.Mesh(res.geo(new THREE.SphereGeometry(1, 12, 5).scale(s.stabChord / 2, thick * 0.45, s.stabSpan / 2)), mat);
        stab.position.set(s.x - s.aft + s.stabChord * 0.45, foot, s.z);
        group.add(stab);
      }
    }
  }
  return group;
}

/**
 * Hangs a foil under a hull template and its player-glow twin; with
 * `finBelow`, the board's fins (meshes reaching below it) come off first.
 */
export function fitFoil(res: ModelResources, hull: THREE.Group, glow: THREE.Group, struts: readonly FoilStrut[], finBelow: number | null = null): void {
  if (finBelow !== null) {
    const fins = new Set<THREE.BufferGeometry>();
    for (const child of [...hull.children]) {
      const mesh = child as THREE.Mesh;
      if (!mesh.isMesh) {
        continue;
      }
      mesh.geometry.computeBoundingBox();
      const box = mesh.geometry.boundingBox;
      if (box && box.min.y + mesh.position.y < finBelow) {
        fins.add(mesh.geometry);
        hull.remove(mesh);
      }
    }
    for (const child of [...glow.children]) {
      if ((child as THREE.Mesh).isMesh && fins.has((child as THREE.Mesh).geometry)) {
        glow.remove(child);
      }
    }
  }
  const foil = buildFoil(res, struts);
  hull.add(foil);
  glow.add(res.glowHull(foil));
}

// ---- the boards -----------------------------------------------------------------------------

const WS_LENGTH = vesselModelLength('windsurf');
const KB_LENGTH = vesselModelLength('kite');

/** Race windfoil: a 95 cm mast behind the mast foot, a 90 cm front wing. */
const WINDFOIL_STRUTS: readonly FoilStrut[] = [
  { x: -WS_LENGTH * 0.17, z: 0, top: -0.02, depth: 0.95 * M, chord: 0.12 * M, wingSpan: 0.9 * M, wingChord: 0.16 * M, fore: 0.32 * M, aft: 0.62 * M, stabSpan: 0.42 * M, stabChord: 0.09 * M },
];
/** Kite race foil: a long 1 m mast under a small board, a narrow front wing. */
const KITEFOIL_STRUTS: readonly FoilStrut[] = [
  { x: -KB_LENGTH * 0.08, z: 0, top: -0.012, depth: 1.0 * M, chord: 0.11 * M, wingSpan: 0.8 * M, wingChord: 0.13 * M, fore: 0.3 * M, aft: 0.62 * M, stabSpan: 0.38 * M, stabChord: 0.08 * M },
];
/** Wing foil: a shorter mast, a big low-speed front wing. */
const WINGFOIL_STRUTS: readonly FoilStrut[] = [
  { x: -WS_LENGTH * 0.12, z: 0, top: -0.02, depth: 0.85 * M, chord: 0.12 * M, wingSpan: 1.1 * M, wingChord: 0.2 * M, fore: 0.3 * M, aft: 0.58 * M, stabSpan: 0.45 * M, stabChord: 0.1 * M },
];

/** Windsurfing on a foil: the windsurf rig on a board with a foil instead of a fin. */
export class WindfoilKit extends WindsurfKit {
  constructor(res: ModelResources, shaper: SailShaper, sprayKit: SprayKit) {
    super(res, shaper, sprayKit, undefined, 'windfoil');
    fitFoil(res, this.hull, this.hullGlow, WINDFOIL_STRUTS, -0.06);
  }
}

/** Kitesurfing on a foil: the kite, bar and harness of the kiteboard, the board on a long foil. */
export class KitefoilKit extends KiteKit {
  constructor(res: ModelResources, shaper: SailShaper, sprayKit: SprayKit) {
    super(res, shaper, sprayKit, 'kitefoil');
    fitFoil(res, this.hull, this.hullGlow, KITEFOIL_STRUTS, -0.03);
  }
}

// ---- the wingfoil ---------------------------------------------------------------------------

/** The wing in the windsurf rig's frame (+Y up the leading edge, -X aft along the strut). */
const WING_HALF = 0.6;
const WING_ROOT = 0.62;
const WING_Y = 0.68;
const WING_SWEEP = 0.22;
const WING_X = 0.06;
const WING_COLOURS = ['#e8433a', '#2f8fd8', '#f2b632', '#2bb673', '#8e5bd6', '#ff7a2f'];

/** Point on the wing's leading edge at span position s (-1..1). */
function wingEdge(s: number, out: THREE.Vector3): THREE.Vector3 {
  return out.set(WING_X - WING_SWEEP * s * s, WING_Y + WING_HALF * s, 0);
}

/** The canopy: from the leading edge aft by the (elliptic) chord. */
function wingCanopy(): THREE.BufferGeometry {
  const spans = 16;
  const chords = 4;
  const pos: number[] = [];
  const idx: number[] = [];
  const v = new THREE.Vector3();
  for (let i = 0; i <= spans; i++) {
    const s = -1 + (2 * i) / spans;
    wingEdge(s, v);
    const chord = WING_ROOT * Math.sqrt(Math.max(0.04, 1 - s * s));
    for (let j = 0; j <= chords; j++) {
      const t = j / chords;
      // A little camber across the chord.
      pos.push(v.x - t * chord, v.y, 0.035 * Math.sin(Math.PI * t) * (1 - s * s));
    }
  }
  for (let i = 0; i < spans; i++) {
    for (let j = 0; j < chords; j++) {
      const a = i * (chords + 1) + j;
      const b = a + chords + 1;
      idx.push(a, b, a + 1, b, b + 1, a + 1);
    }
  }
  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  geo.setIndex(idx);
  geo.computeVertexNormals();
  return geo;
}

/** The windsurf driver around the wing: pumps the wing with the stroke. */
class WingDriver implements VesselDriver {
  constructor(
    private readonly inner: VesselDriver,
    private readonly wing: THREE.Group,
  ) {}

  update(p: RigParams): void {
    this.inner.update(p);
    // A pump stroke: the wing is snapped in and out a few times a second.
    this.wing.rotation.y = p.pumping ? Math.sin(p.t * 14) * 0.22 : 0;
    // Its size (3..7 m2): span and chord with the square root of the area.
    const size = Number.isFinite(p.wingSize) ? Math.min(7, Math.max(3, p.wingSize as number)) : 5;
    this.wing.scale.setScalar(Math.sqrt(size / 5));
  }

  dispose(): void {
    this.inner.dispose();
  }
}

/**
 * Wingfoil: a foil board and a hand-held inflatable wing (3..7 m2, drawn to
 * its size) in place of the windsurf rig - no mast, no mast foot. The rider holds the wing's strut where
 * a windsurfer holds the boom, so the windsurf rig's pose carries it: sheeted
 * in and out, raked fore and aft, lying on the water when it is dropped.
 */
export class WingfoilKit extends WindsurfKit {
  private readonly canopyGeo: THREE.BufferGeometry;
  private readonly edgeGeo: THREE.BufferGeometry;
  private readonly strutGeo: THREE.BufferGeometry;
  private readonly canopyMat: THREE.Material;
  private readonly edgeMats: THREE.Material[];

  constructor(
    private readonly wingRes: ModelResources,
    shaper: SailShaper,
    sprayKit: SprayKit,
  ) {
    super(wingRes, shaper, sprayKit, undefined, 'wingfoil');
    fitFoil(wingRes, this.hull, this.hullGlow, WINGFOIL_STRUTS, -0.06);
    // Built about the wing's centre, so that it pumps and scales about it.
    this.canopyGeo = wingRes.geo(wingCanopy().translate(-WING_X, -WING_Y, 0));
    const edge: THREE.Vector3[] = [];
    for (let i = 0; i <= 16; i++) {
      edge.push(wingEdge(-1 + i / 8, new THREE.Vector3()));
    }
    this.edgeGeo = wingRes.geo(new THREE.TubeGeometry(new THREE.CatmullRomCurve3(edge), 24, 0.028, 6, false).translate(-WING_X, -WING_Y, 0));
    this.strutGeo = wingRes.geo(
      new THREE.TubeGeometry(new THREE.LineCurve3(new THREE.Vector3(0, 0, 0), new THREE.Vector3(-WING_ROOT * 0.95, 0, 0)), 4, 0.02, 6, false),
    );
    this.canopyMat = wingRes.mat(new THREE.MeshStandardMaterial({ color: new THREE.Color('#f3f5f2'), roughness: 0.6, side: THREE.DoubleSide, transparent: true, opacity: 0.88 }), 0.35);
    this.edgeMats = WING_COLOURS.map((c) => wingRes.mat(new THREE.MeshStandardMaterial({ color: new THREE.Color(c), roughness: 0.5 }), 0.5));
  }

  override create(boatId: string, highlighted: boolean): BoatVisual {
    const visual = super.create(boatId, highlighted);
    const rig = (visual.driver as unknown as { rigPivot?: THREE.Group }).rigPivot;
    const edgeMat = this.edgeMats[hashId(boatId) % this.edgeMats.length];
    const wing = new THREE.Group();
    wing.add(new THREE.Mesh(this.canopyGeo, this.canopyMat), new THREE.Mesh(this.edgeGeo, edgeMat), new THREE.Mesh(this.strutGeo, edgeMat));
    wing.position.set(WING_X, WING_Y, 0);
    if (rig) {
      // No mast, sail or wishbone: the wing alone, held where the boom was.
      for (const part of rig.children) {
        part.visible = false;
      }
      rig.add(wing);
    }
    visual.driver = new WingDriver(visual.driver as VesselDriver, wing);
    return visual;
  }
}

// ---- the Moth -------------------------------------------------------------------------------

const MOTH_L = vesselModelLength('moth');
const MOTH_HW = 0.07;
const MOTH_BOW = MOTH_L / 2;
const MOTH_STERN = -MOTH_L / 2;
const MOTH_DECK = 0.1;
/** The wing racks: out to the full 2.25 m beam, between these stations. */
const MOTH_RACK = (MOTH_L * 0.45) / 0.68 / 2;
const MOTH_RACK_FWD = MOTH_L * 0.12;
const MOTH_RACK_AFT = -MOTH_L * 0.2;
const MOTH_MAST_X = MOTH_L * 0.1;
const MOTH_PLAN: SailPlan = {
  mastX: MOTH_MAST_X,
  mastFoot: MOTH_DECK + 0.02,
  mastTop: 2.62,
  mastChord: 0.03,
  mastThick: 0.018,
  rotates: false,
  boomY: MOTH_DECK + 0.2,
  boomLength: 0.96,
  boomRadius: 0.016,
  mainRise: 2.2,
  roach: 0.36,
  mainBelly: 0.2,
  jibTack: new THREE.Vector3(MOTH_BOW - 0.04, MOTH_DECK + 0.05, 0),
  jibHead: new THREE.Vector3(MOTH_MAST_X + 0.02, 1.3, 0),
  jibFoot: 0.42,
  jibClewY: MOTH_DECK + 0.16,
  jibBelly: 0.24,
  sheetTo: new THREE.Vector3(MOTH_RACK_AFT, MOTH_DECK + 0.03, 0),
  fairlead: new THREE.Vector3(MOTH_MAST_X - 0.12, MOTH_DECK + 0.03, 0.1),
  mainSegments: [8, 14],
  jibSegments: [5, 10],
  flagScale: 0.6,
  lazyBag: false,
};
/** Film sails with a dark leech band, as the racing Moths carry. */
const MOTH_SAIL: SailTextureStyle = { ...SLOOP_SAIL, cloth: '#d7dde2', footBand: '#1f2a36' };
const MOTH_LABEL_Y = MOTH_PLAN.mastTop * BOAT_SCALE + 0.25;
/** T-foils: under the daggerboard and on the rudder gantry behind the transom; 1.35 m deep. */
const MOTH_STRUTS: readonly FoilStrut[] = [
  { x: MOTH_L * 0.06, z: 0, top: -0.06, depth: 1.35 * M, chord: 0.12 * M, wingSpan: 1.0 * M, wingChord: 0.12 * M },
  { x: MOTH_STERN - 0.05, z: 0, top: -0.02, depth: 1.4 * M, chord: 0.1 * M, wingSpan: 0.7 * M, wingChord: 0.08 * M },
];
const MOTH_SPRAY: SprayLayout = { x: MOTH_L * 0.25 * BOAT_SCALE, halfBeam: MOTH_HW * BOAT_SCALE, length: 0.22, height: 0.08, reach: 0.12, tailX: 0, tailLength: 0, tailHeight: 0 };

class MothDriver implements VesselDriver {
  constructor(
    private readonly kit: MothKit,
    readonly rig: RigParts,
    readonly sailor: Crew,
    readonly spray: PlaningSpray,
  ) {}

  update(p: RigParams): void {
    this.kit.update(this, p);
  }

  dispose(): void {
    this.rig.dispose();
  }
}

/**
 * The Moth: a hull hardly a hand wide with wing racks and netting out to the
 * full beam, a tall mast with a main and a small jib, a wand at the bow that
 * keeps the ride height, T-foils under the daggerboard and on a gantry behind
 * the transom, and one sailor hiking from the windward rack.
 */
export class MothKit implements VesselKit {
  readonly hull: THREE.Group;
  readonly hullGlow: THREE.Group;
  private readonly rig: MultihullRig;
  private readonly riders: RiderKit;

  constructor(
    private readonly res: ModelResources,
    private readonly shaper: SailShaper,
    private readonly sprayKit: SprayKit,
  ) {
    const { group } = buildHull(
      res,
      {
        xStern: MOTH_STERN,
        xBow: MOTH_BOW,
        stations: 16,
        sectionPoints: 9,
        halfBeam: (t: number) => MOTH_HW * profile([[0, 0.75], [0.3, 1], [0.6, 0.92], [0.85, 0.5], [1, 0.02]], t),
        deckY: (t: number) => MOTH_DECK + 0.04 * t * t,
        bottomY: (t: number) => -0.06 * Math.pow(Math.sin(Math.PI * Math.min(1, 0.05 + 0.92 * t)), 0.6),
        fullness: 1.2,
      },
      '#2a3440',
      '#c8102e',
    );
    this.hull = new THREE.Group();
    this.hull.add(...group.children);
    const alu = res.mat(new THREE.MeshStandardMaterial({ color: new THREE.Color('#b9c1c9'), roughness: 0.35, metalness: 0.7 }), 1);
    const net = res.mat(new THREE.MeshStandardMaterial({ color: 0xffffff, map: res.tex(makeNetTexture()), roughness: 0.9, side: THREE.DoubleSide }), 0.2);
    const v = (x: number, y: number, z: number) => new THREE.Vector3(x, y, z);
    for (const s of [1, -1]) {
      // Racks: two tubes out to the side and the rail joining their ends, netting between.
      const y = MOTH_DECK + 0.02;
      this.hull.add(bar(res, alu, v(MOTH_RACK_FWD, y, s * MOTH_HW), v(MOTH_RACK_FWD * 0.5, y, s * MOTH_RACK), 0.012));
      this.hull.add(bar(res, alu, v(MOTH_RACK_AFT, y, s * MOTH_HW), v(MOTH_RACK_AFT * 0.8, y, s * MOTH_RACK), 0.012));
      this.hull.add(bar(res, alu, v(MOTH_RACK_FWD * 0.5, y, s * MOTH_RACK), v(MOTH_RACK_AFT * 0.8, y, s * MOTH_RACK), 0.014));
      this.hull.add(netMesh(res, net, MOTH_RACK_AFT * 0.85, MOTH_RACK_FWD * 0.55, s > 0 ? MOTH_HW : -MOTH_RACK, s > 0 ? MOTH_RACK : -MOTH_HW, y - 0.004));
    }
    // Rudder gantry and the wand at the bow.
    this.hull.add(bar(res, alu, v(MOTH_STERN + 0.02, MOTH_DECK, 0), v(MOTH_STERN - 0.05, MOTH_DECK + 0.02, 0), 0.01));
    this.hull.add(bar(res, alu, v(MOTH_BOW - 0.02, MOTH_DECK, 0), v(MOTH_BOW + 0.05, -0.3, 0), 0.005));
    this.hull.add(buildFoil(res, MOTH_STRUTS));
    this.hullGlow = res.glowHull(this.hull);
    const wires: [THREE.Vector3, THREE.Vector3][] = [[MOTH_PLAN.jibTack, v(MOTH_MAST_X, 1.6, 0)]];
    for (const s of [1, -1]) {
      wires.push([v(MOTH_MAST_X, 1.7, 0), v(MOTH_MAST_X - 0.05, MOTH_DECK, s * MOTH_RACK * 0.85)]);
    }
    this.rig = new MultihullRig(res, shaper, MOTH_PLAN, MOTH_SAIL, { ...MOTH_SAIL, battens: false }, '#2b3038', wires);
    this.riders = new RiderKit(res);
  }

  create(boatId: string, highlighted: boolean): BoatVisual {
    const hull = (highlighted ? this.hullGlow : this.hull).clone();
    const visual = new BoatVisual('moth', hull, highlighted, MOTH_LABEL_Y, 1);
    const rig = this.rig.create(visual, boatId);
    const sailor = new Crew(this.riders);
    visual.rig.add(sailor.root);
    const spray = new PlaningSpray(this.sprayKit, MOTH_SPRAY, (hashId(boatId) % 100) * 0.37);
    visual.group.add(spray.group);
    visual.driver = new MothDriver(this, rig, sailor, spray);
    return visual;
  }

  update(d: MothDriver, p: RigParams): void {
    this.rig.update(d.rig, p);
    const afloat = !p.sunk && !p.capsized;
    d.sailor.root.visible = afloat;
    if (afloat) {
      // Hiking from the windward rack: further out the harder the main is sheeted.
      const w = -p.lee;
      const out = 0.25 + 0.25 * clamp01(p.mainSheet);
      const c = d.sailor;
      const rail = w * MOTH_RACK;
      c.footA.set(-0.02, MOTH_DECK + 0.02, w * (MOTH_RACK - 0.12));
      c.footB.set(-0.12, MOTH_DECK + 0.02, w * (MOTH_RACK - 0.1));
      c.hip.set(-0.08, MOTH_DECK + 0.08, rail + w * 0.04);
      c.shoulders.set(-0.04, MOTH_DECK + 0.08 + 0.22 * Math.cos(out * 2), rail + w * (0.04 + 0.22 * Math.sin(out * 2)));
      c.axis.set(1, 0, 0);
      c.handA.set(0.04, MOTH_DECK + 0.22, rail - w * 0.05);
      c.handB.set(-0.16, MOTH_DECK + 0.2, rail - w * 0.08);
      c.apply(this.shaper);
    }
    // Spray off the bow only while it ploughs along in the water.
    d.spray.update(afloat && !p.anchored && p.lift <= 0.01 && p.speed > 1, clamp01(p.speed / 2), p.t, p.dt);
  }
}

// ---- the foiling multihulls ------------------------------------------------------------------

/** Nacra 17 style: curved J-boards through the hulls, tips turned in toward the centreline, and T rudders. */
const FOILCAT_STRUTS: readonly FoilStrut[] = [1, -1].flatMap((s) => [
  { x: CAT_FRONT_BEAM - 0.06, z: s * CAT_Z, top: -0.08, depth: 1.6 * M, chord: 0.16 * M, wingSpan: 0.9 * M, wingChord: 0.16 * M, reach: -s * 0.42 * M },
  { x: CAT_STERN - 0.03, z: s * CAT_Z, top: -0.06, depth: 1.45 * M, chord: 0.12 * M, wingSpan: 0.62 * M, wingChord: 0.1 * M },
]);

/** The foiling catamaran: the beach cat's hulls and rig on J-foils and T rudders. */
export class FoilCatKit extends CatamaranKit {
  constructor(res: ModelResources, shaper: SailShaper, sprayKit: SprayKit) {
    super(res, shaper, sprayKit, 'foilcat');
    fitFoil(res, this.hull, this.hullGlow, FOILCAT_STRUTS);
  }
}

/** Ultim style: L-foils from the floats (their tips turned inboard), a T rudder on the main hull and on each float. */
const FOILTRI_STRUTS: readonly FoilStrut[] = [
  { x: TRI_STERN + 0.15, z: 0, top: -0.4, depth: 4.0 * M, chord: 0.45 * M, wingSpan: 2.6 * M, wingChord: 0.4 * M },
  ...[1, -1].flatMap((s) => [
    { x: FLOAT_X + FLOAT_L * 0.05, z: s * FLOAT_Z, top: -0.25, depth: 4.5 * M, chord: 0.6 * M, wingSpan: 3.4 * M, wingChord: 0.55 * M, reach: -s * 1.5 * M },
    { x: FLOAT_X - FLOAT_L / 2 + 0.25, z: s * FLOAT_Z, top: -0.22, depth: 4.2 * M, chord: 0.4 * M, wingSpan: 1.8 * M, wingChord: 0.3 * M },
  ]),
];

/** The foiling Ultim: the ocean trimaran's hulls and rig on L-foils and T rudders. */
export class FoilTriKit extends TrimaranKit {
  constructor(res: ModelResources, shaper: SailShaper, sprayKit: SprayKit) {
    super(res, shaper, sprayKit, 'foiltri');
    fitFoil(res, this.hull, this.hullGlow, FOILTRI_STRUTS);
  }
}
