import * as THREE from 'three';
import { ForesailKind } from '../../../../store/simulation/simulation.models';
import { clamp01 } from '../../shared/sim-math';
import { RigParams } from './boat-visual';
import { ModelResources } from './model-resources';
import { SailShaper, createSailShape, makeDynamicLine, setLine } from './sail-shaper';

/**
 * Where a boat's big headsails are made fast, in its rig frame (+x forward,
 * +y up, +z starboard; z of the side points is their offset to either side).
 */
export interface BigSailAnchors {
  /** Halyard of the code zero, the gennaker and the spinnaker: the masthead. */
  mastHead: THREE.Vector3;
  /** The genoa sets on the forestay, from its foot (the tack) to its top (the head). */
  stayFoot: THREE.Vector3;
  stayHead: THREE.Vector3;
  /** Tack of the code zero and the gennaker: the bowsprit end (or the stem head). */
  sprit: THREE.Vector3;
  /** The mast at deck level: the spinnaker pole's heel. */
  mastFoot: THREE.Vector3;
  /** Sheet block on the quarter (z = how far out). */
  quarter: THREE.Vector3;
  /** Genoa sheet lead on the side deck (z = how far out). */
  genoaLead: THREE.Vector3;
}

const NYLON: Partial<Record<ForesailKind, string>> = {
  code0: '#3b4048',
  gennaker: '#d9473b',
  spinnaker: '#2f6fd1',
};
const SEG_U = 10;
const SEG_V = 14;

/** One class's cloth and spars for its big headsails; one {@link BigSail} per boat. */
export class BigSailKit {
  readonly mats: Partial<Record<ForesailKind, THREE.Material>> = {};
  readonly sheetMat: THREE.Material;
  readonly poleGeo: THREE.BufferGeometry;
  readonly poleMat: THREE.Material;

  constructor(
    res: ModelResources,
    readonly shaper: SailShaper,
    readonly anchors: BigSailAnchors,
    genoaCloth: THREE.Material,
    poleRadius: number,
  ) {
    this.mats.genoa = genoaCloth;
    for (const [kind, colour] of Object.entries(NYLON) as [ForesailKind, string][]) {
      this.mats[kind] = res.mat(new THREE.MeshStandardMaterial({ color: new THREE.Color(colour), roughness: 0.55, side: THREE.DoubleSide }));
    }
    this.sheetMat = res.mat(new THREE.LineBasicMaterial({ color: 0x23272d }));
    this.poleGeo = res.geo(new THREE.CylinderGeometry(poleRadius, poleRadius, 1, 6).rotateZ(Math.PI / 2));
    this.poleMat = res.mat(new THREE.MeshStandardMaterial({ color: new THREE.Color('#c9ced4'), roughness: 0.4, metalness: 0.5 }));
  }

  create(rig: THREE.Object3D): BigSail {
    return new BigSail(this, rig);
  }
}

/**
 * The big headsail of one boat: a genoa on the forestay (sheeted to a car
 * on the side deck), or a nylon sail from the masthead - a code zero or a
 * gennaker tacked at the bowsprit, a spinnaker on its pole to windward -
 * blown out like a balloon ahead of the boat and sheeted to the quarter.
 */
export class BigSail {
  private readonly mesh: THREE.Mesh;
  private readonly uv: Float32Array;
  private readonly sheet: THREE.Line;
  private readonly guy: THREE.Line;
  private readonly pole: THREE.Mesh;
  private readonly shape = createSailShape();
  private readonly tack = new THREE.Vector3();
  private readonly head = new THREE.Vector3();
  private readonly clew = new THREE.Vector3();
  private readonly lead = new THREE.Vector3();
  private readonly heel = new THREE.Vector3();
  private readonly v1 = new THREE.Vector3();
  private readonly v2 = new THREE.Vector3();
  private readonly n = new THREE.Vector3();
  private readonly luff = new THREE.Vector3();
  private readonly leech = new THREE.Vector3();
  private readonly p = new THREE.Vector3();

  constructor(
    private readonly kit: BigSailKit,
    rig: THREE.Object3D,
  ) {
    this.mesh = kit.shaper.makeSailMesh(kit.mats.code0!, SEG_U, SEG_V);
    this.uv = kit.shaper.sailUv(SEG_U, SEG_V);
    this.sheet = makeDynamicLine(kit.sheetMat);
    this.guy = makeDynamicLine(kit.sheetMat);
    this.pole = new THREE.Mesh(kit.poleGeo, kit.poleMat);
    this.mesh.castShadow = true;
    rig.add(this.mesh, this.sheet, this.guy, this.pole);
    this.hide();
  }

  update(p: RigParams): void {
    const kind = p.extraKind;
    if (!kind || kind === 'jib' || p.sailsHidden || p.extraDeploy < 0.02) {
      this.hide();
      return;
    }
    const a = this.kit.anchors;
    const side = p.lee >= 0 ? 1 : -1;
    const set = 0.12 + 0.88 * clamp01(p.extraDeploy);
    const sheet = clamp01(p.extraSheet);
    const h = a.mastHead.y - a.mastFoot.y;
    const j = Math.max(0.1, a.sprit.x - a.mastFoot.x);
    this.mesh.visible = true;
    this.sheet.visible = true;
    this.mesh.material = this.kit.mats[kind] ?? this.kit.mats.code0!;
    const lead = this.lead;
    if (kind === 'genoa') {
      this.guy.visible = false;
      this.pole.visible = false;
      // A big overlapping jib on the forestay, its clew well aft of the mast near the deck.
      const foot = 1.55 * Math.max(0.1, a.stayFoot.x - a.mastFoot.x);
      const angle = 0.2 + (1 - sheet) * 0.85;
      this.v1.set(a.stayFoot.x - Math.cos(angle) * foot, a.mastFoot.y + 0.05 * h, side * Math.sin(angle) * foot);
      this.head.copy(a.stayFoot).lerp(a.stayHead, set);
      this.clew.copy(a.stayFoot).lerp(this.v1, set);
      const s = this.shape;
      s.leewardSign = side;
      s.belly = p.extraLuff ? 0.05 * foot : 0.17 * foot * (0.4 + 0.6 * sheet) * p.camberScale;
      s.flutter = p.extraLuff ? 0.04 * foot * (0.5 + p.gust) : 0.01;
      s.phase = p.t + 2.3;
      s.twist = 0.22;
      s.roach = 0;
      this.kit.shaper.shapeTriangle(this.mesh, this.uv, a.stayFoot, this.head, this.clew, s);
      setLine(this.sheet, this.clew, lead.set(a.genoaLead.x, a.genoaLead.y, side * Math.abs(a.genoaLead.z)));
      return;
    }
    const stem = this.v2.copy(a.sprit);
    let belly: number;
    let shoulder: number;
    if (kind === 'spinnaker') {
      // Symmetric, on its pole squared to windward: the further off the wind,
      // the more athwartships the pole (eased sheet = deeper run).
      const reach = 0.95 * j;
      const phi = THREE.MathUtils.degToRad(Math.max(38, Math.min(82, 82 - 110 * sheet)));
      this.heel.set(a.mastFoot.x + 0.02, a.mastFoot.y + 0.16 * h, 0);
      const poleEnd = this.tack.set(this.heel.x + Math.cos(phi) * reach, this.heel.y + 0.03 * h, -side * Math.sin(phi) * reach);
      this.head.set(a.mastHead.x + 0.3 * j, a.mastHead.y - 0.02 * h, 0);
      this.clew.set(poleEnd.x - 0.15 * j, poleEnd.y + 0.04 * h, side * (Math.abs(poleEnd.z) + 0.15 * j));
      this.pole.visible = set > 0.6;
      this.kit.shaper.alignX(this.pole, this.heel, poleEnd);
      this.guy.visible = this.pole.visible;
      setLine(this.guy, poleEnd, lead.set(a.quarter.x, a.quarter.y, -side * Math.abs(a.quarter.z)));
      belly = 0.56;
      shoulder = 0.34;
    } else if (kind === 'gennaker') {
      // Asymmetric, tacked at the bowsprit, the clew flown far out to leeward.
      this.guy.visible = false;
      this.pole.visible = false;
      this.tack.copy(a.sprit);
      this.head.set(a.mastHead.x, a.mastHead.y - 0.03 * h, 0);
      this.clew.set(a.mastFoot.x - 0.05 * j, a.mastFoot.y + 0.2 * h, side * (Math.abs(a.quarter.z) + (0.3 + 0.45 * (1 - sheet)) * j));
      belly = 0.38;
      shoulder = 0.22;
    } else {
      // Code zero: a huge, flatter reacher from the masthead to the bowsprit end.
      this.guy.visible = false;
      this.pole.visible = false;
      this.tack.copy(a.sprit);
      this.head.copy(a.mastHead);
      this.clew.set(a.mastFoot.x - 0.3 * j, a.mastFoot.y + 0.13 * h, side * (Math.abs(a.quarter.z) * 0.95 + (1 - sheet) * 0.3 * j));
      belly = 0.14;
      shoulder = 0.06;
    }
    // Hoisting / dousing: the whole sail comes out of (and goes back into) its bag at the bow.
    this.tack.lerpVectors(stem, this.tack, set);
    this.head.lerpVectors(stem, this.head, set);
    this.clew.lerpVectors(stem, this.clew, set);
    const chord = this.tack.distanceTo(this.clew);
    const fill = p.extraLuff ? 0.25 : 0.55 + 0.45 * set;
    this.balloon(this.tack, this.head, this.clew, belly * chord * fill, shoulder * fill, side, p.extraLuff ? 0.035 * chord * (0.5 + p.gust) : 0.006 * chord, p.t);
    setLine(this.sheet, this.clew, lead.set(a.quarter.x, a.quarter.y, side * Math.abs(a.quarter.z)));
  }

  /**
   * A three-cornered sail blown out like a balloon: the cloth bulges along
   * the sail's own normal (turned forward and to leeward, where the wind
   * pushes it), deepest mid-chord just below half height, the foot curved
   * too; its shoulders spread wider than the straight triangle. Corners stay
   * on their fittings.
   */
  private balloon(tack: THREE.Vector3, head: THREE.Vector3, clew: THREE.Vector3, depth: number, shoulder: number, side: number, flutter: number, t: number): void {
    const n = this.n.subVectors(head, tack).cross(this.v1.subVectors(clew, tack)).normalize();
    // Turn the bulge forward and to leeward.
    if (n.x + 0.8 * side * n.z < 0) {
      n.negate();
    }
    const geo = this.mesh.geometry as THREE.BufferGeometry;
    const pos = geo.attributes['position'] as THREE.BufferAttribute;
    const uv = this.uv;
    const luff = this.luff;
    const leech = this.leech;
    const p = this.p;
    for (let i = 0; i < pos.count; i++) {
      const u = uv[i * 2];
      const v = uv[i * 2 + 1];
      luff.copy(tack).lerp(head, v);
      leech.copy(clew).lerp(head, v);
      p.copy(luff).lerp(leech, u);
      // Shoulders: the cloth spreads wider than the triangle mid-height.
      const spread = shoulder * Math.pow(Math.sin(Math.PI * v), 0.7) * (u - 0.5);
      p.x += (leech.x - luff.x) * spread;
      p.y += (leech.y - luff.y) * spread;
      p.z += (leech.z - luff.z) * spread;
      // The bulge: zero on the luff, the leech and the head; the foot curves too.
      const dome = Math.sin(Math.PI * u) * Math.sin(Math.PI * Math.pow(0.12 + 0.88 * v, 0.85));
      const flap = flutter * Math.sin(u * 6.5 + v * 3.1 + t * 9) * (0.2 + 0.8 * u);
      const k = depth * dome + flap;
      pos.setXYZ(i, p.x + n.x * k, p.y + n.y * k, p.z + n.z * k);
    }
    pos.needsUpdate = true;
    geo.computeVertexNormals();
  }

  private hide(): void {
    this.mesh.visible = false;
    this.sheet.visible = false;
    this.guy.visible = false;
    this.pole.visible = false;
  }

  dispose(): void {
    this.mesh.geometry.dispose();
    this.sheet.geometry.dispose();
    this.guy.geometry.dispose();
  }
}
