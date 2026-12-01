import * as THREE from 'three';
import { clamp, hashId, RAD2DEG, smoothingFactor } from '../../shared/sim-math';
import { BoatVisual, RigParams, VesselDriver, vesselModelLength } from './boat-visual';
import { loftBoard } from './hull-loft';
import { ModelResources } from './model-resources';
import { JumpFx, PlaningSpray, SprayKit, SprayLayout } from './planing-spray';
import { SailShaper, createSailShape, profile } from './sail-shaper';
import { BOAT_SCALE } from './scene-types';
import { VesselKit, identityMaterial } from './vessel-parts';

export const DEG = Math.PI / 180;

/** Rider figure (model units): leg and torso lengths, limb radii. */
export const LEG = 0.38;
export const TORSO = 0.3;
const HEAD_R = 0.056;
/** On foot: feet this deep when wading in the shallows (model units), walking cadence (rad/s). */
const WADE_DEPTH = 0.2;
const WALK_CADENCE = 6;

// ---- shared rider ---------------------------------------------------------------

/** Shared geometry / materials of the board riders (one set per board class). */
export class RiderKit {
  readonly limbGeo: THREE.BufferGeometry;
  readonly torsoGeo: THREE.BufferGeometry;
  readonly headGeo: THREE.BufferGeometry;
  readonly suitMat: THREE.Material;
  readonly skinMat: THREE.Material;
  readonly harnessMat: THREE.Material;

  constructor(res: ModelResources) {
    this.limbGeo = res.geo(new THREE.CylinderGeometry(1, 1, 1, 7));
    this.torsoGeo = res.geo(new THREE.CylinderGeometry(1.15, 0.85, 1, 8));
    this.headGeo = res.geo(new THREE.SphereGeometry(1, 10, 8));
    this.suitMat = res.mat(new THREE.MeshStandardMaterial({ color: new THREE.Color('#1c2632'), roughness: 0.65 }), 0.5);
    this.skinMat = res.mat(new THREE.MeshStandardMaterial({ color: new THREE.Color('#d6a47a'), roughness: 0.7 }), 0.3);
    this.harnessMat = res.mat(new THREE.MeshStandardMaterial({ color: new THREE.Color('#3b4756'), roughness: 0.55 }), 0.5);
  }
}

/** One rider: legs, torso, head and arms re-aimed every frame between given joints (optionally a harness). */
export class Rider {
  readonly group = new THREE.Group();
  private readonly legA: THREE.Mesh;
  private readonly legB: THREE.Mesh;
  private readonly torso: THREE.Mesh;
  private readonly head: THREE.Mesh;
  private readonly armA: THREE.Mesh;
  private readonly armB: THREE.Mesh;
  private readonly harness: THREE.Mesh | null;
  private readonly vUp = new THREE.Vector3();
  private readonly vA = new THREE.Vector3();
  private readonly vB = new THREE.Vector3();

  constructor(kit: RiderKit, withHarness = false) {
    this.legA = new THREE.Mesh(kit.limbGeo, kit.suitMat);
    this.legB = new THREE.Mesh(kit.limbGeo, kit.suitMat);
    this.torso = new THREE.Mesh(kit.torsoGeo, kit.suitMat);
    this.head = new THREE.Mesh(kit.headGeo, kit.skinMat);
    this.armA = new THREE.Mesh(kit.limbGeo, kit.suitMat);
    this.armB = new THREE.Mesh(kit.limbGeo, kit.suitMat);
    this.group.add(this.legA, this.legB, this.torso, this.head, this.armA, this.armB);
    this.harness = withHarness ? new THREE.Mesh(kit.limbGeo, kit.harnessMat) : null;
    if (this.harness) {
      this.group.add(this.harness);
    }
  }

  /** The harness hook (spreader bar) for the chicken loop: just above the hip, in front. */
  hook(out: THREE.Vector3, hip: THREE.Vector3, shoulders: THREE.Vector3, toward: THREE.Vector3): THREE.Vector3 {
    const up = this.vUp.copy(shoulders).sub(hip).normalize();
    return out.copy(hip).addScaledVector(up, 0.06).addScaledVector(toward, 0.08);
  }

  /** Poses the figure: feet, hip, shoulder centre, shoulder axis (unit) and hands. */
  pose(
    sh: SailShaper,
    footA: THREE.Vector3,
    footB: THREE.Vector3,
    hip: THREE.Vector3,
    shoulders: THREE.Vector3,
    axis: THREE.Vector3,
    handA: THREE.Vector3,
    handB: THREE.Vector3,
  ): void {
    sh.alignY(this.legA, footA, this.vA.copy(hip).addScaledVector(axis, 0.04), 0.034);
    sh.alignY(this.legB, footB, this.vA.copy(hip).addScaledVector(axis, -0.04), 0.034);
    sh.alignY(this.torso, hip, shoulders, 0.068);
    const up = this.vUp.copy(shoulders).sub(hip).normalize();
    this.head.position.copy(shoulders).addScaledVector(up, 0.095);
    this.head.scale.setScalar(HEAD_R);
    sh.alignY(this.armA, this.vA.copy(shoulders).addScaledVector(axis, 0.075), handA, 0.024);
    sh.alignY(this.armB, this.vB.copy(shoulders).addScaledVector(axis, -0.075), handB, 0.024);
    if (this.harness) {
      // Seat harness: a wide band round the waist.
      sh.alignY(this.harness, this.vA.copy(hip).addScaledVector(up, 0.01), this.vB.copy(hip).addScaledVector(up, 0.09), 0.082);
    }
  }
}

/** Joints of a rider on foot (model units), written by {@link walkPose}. */
export interface WalkJoints {
  footA: THREE.Vector3;
  footB: THREE.Vector3;
  hip: THREE.Vector3;
  shoulders: THREE.Vector3;
  /** Shoulder axis (unit), across the body. */
  axis: THREE.Vector3;
}

export function createWalkJoints(): WalkJoints {
  return { footA: new THREE.Vector3(), footB: new THREE.Vector3(), hip: new THREE.Vector3(), shoulders: new THREE.Vector3(), axis: new THREE.Vector3(0, 0, 1) };
}

/**
 * Rider on foot, facing the bow (the way the server moves the boat): upright,
 * feet in knee-deep water (or on the sand when ashore), legs swinging while
 * moving. Returns the height of the feet.
 */
export function walkPose(j: WalkJoints, p: RigParams): number {
  const y0 = p.ashore ? 0 : -WADE_DEPTH;
  const moving = p.speed > 0.05;
  const swing = moving ? Math.sin(p.t * WALK_CADENCE) * 0.11 : 0;
  j.footA.set(0.02 + swing, y0, 0.06);
  j.footB.set(0.02 - swing, y0, -0.06);
  j.hip.set(0.02, y0 + LEG, 0);
  j.shoulders.set(0.04, y0 + LEG + TORSO, 0);
  j.axis.set(0, 0, 1);
  return y0;
}

/**
 * Board carried under the rider's arm on the +Z side, deck toward the rider:
 * long axis along the walk, at hip height.
 */
export function carryBoard(board: THREE.Object3D, y0: number, carry: boolean): void {
  if (carry) {
    board.position.set(-0.02, y0 + LEG * 0.92, 0.17);
    board.rotation.set(-Math.PI / 2, 0, 0);
  } else {
    board.position.set(0, 0, 0);
    board.rotation.set(0, 0, 0);
  }
}

// ---- windsurf -----------------------------------------------------------------------

const WS_LENGTH = vesselModelLength('windsurf');
const WS_NOSE = WS_LENGTH * 0.525;
const WS_TAIL = WS_NOSE - WS_LENGTH;
const WS_DECK = 0.056;
/** Rig sizes in board lengths, as in 2D: 4.6 m mast, 1.9 m wishbone on a 2.4 m board. */
const WS_MAST = WS_LENGTH * 1.9;
const WS_BOOM = WS_LENGTH * 0.78;
const WS_BOOM_H = WS_MAST * 0.3;
const WS_FOOT_X = 0.07;
const WS_LEAN_MIN = 6 * DEG;
const WS_LEAN_MAX = 45 * DEG;
const WS_WISHBONE_BOW = 0.13;
/** Full rake of the rig along the board (rad) and how fast it follows (1/s). */
const WS_RAKE_MAX = 28 * DEG;
const WS_RAKE_RATE = 6;
const WS_SAIL_SEGMENTS: [number, number] = [6, 12];
const WS_LABEL_Y = (WS_MAST + WS_DECK) * BOAT_SCALE + 0.28;
const WS_SPRAY: SprayLayout = {
  x: -0.13 * BOAT_SCALE,
  halfBeam: 0.165 * BOAT_SCALE,
  length: 0.34,
  height: 0.15,
  reach: 0.3,
  tailX: WS_TAIL * BOAT_SCALE,
  tailLength: 0.5,
  tailHeight: 0.17,
};

class WindsurfDriver implements VesselDriver {
  /** Smoothed rig rake -1..1. */
  rake = 0;

  constructor(
    private readonly kit: WindsurfKit,
    readonly rigPivot: THREE.Group,
    readonly sail: THREE.Mesh,
    readonly sailMat: THREE.Material,
    readonly decalMat: THREE.Material,
    readonly rider: Rider,
    readonly spray: PlaningSpray,
    readonly jump: JumpFx,
    /** Board + deck decal (carried under the arm when the rider walks). */
    readonly board: THREE.Group,
  ) {}

  update(p: RigParams): void {
    this.kit.update(this, p);
  }

  dispose(): void {
    this.sail.geometry.dispose();
    this.sailMat.dispose();
    this.decalMat.dispose();
    this.jump.dispose();
  }
}

/**
 * Windsurf: a white board with an identity-coloured nose, a free-sail rig on a
 * mast foot (identity-coloured film sail with a clear window, wishbone boom)
 * and a rider hanging out to windward the harder the rig pulls. The rig leans
 * with the heel (as in 2D), lies flat on the water when dropped or capsized.
 */
export class WindsurfKit implements VesselKit {
  readonly hull: THREE.Group;
  readonly hullGlow: THREE.Group;
  private readonly rider: RiderKit;
  private readonly mastGeo: THREE.BufferGeometry;
  private readonly tubeGeo: THREE.BufferGeometry[] = [];
  private readonly decalGeo: THREE.BufferGeometry;
  private readonly sparMat: THREE.Material;
  private readonly sailTex: THREE.Texture;
  private readonly shape = createSailShape();
  private readonly sailUv: Float32Array;
  private readonly qYaw = new THREE.Quaternion();
  private readonly qLean = new THREE.Quaternion();
  private readonly qRake = new THREE.Quaternion();
  private readonly vTack = new THREE.Vector3(0, 0.07, 0);
  private readonly vHead = new THREE.Vector3(0, WS_MAST - 0.04, 0);
  private readonly vClew = new THREE.Vector3(-WS_BOOM + 0.02, WS_BOOM_H - 0.01, 0);
  private readonly vFootA = new THREE.Vector3();
  private readonly vFootB = new THREE.Vector3();
  private readonly vHip = new THREE.Vector3();
  private readonly vShoulders = new THREE.Vector3();
  private readonly vHandA = new THREE.Vector3();
  private readonly vHandB = new THREE.Vector3();
  private readonly vAxis = new THREE.Vector3(1, 0, 0);
  private readonly walk = createWalkJoints();

  constructor(
    private readonly res: ModelResources,
    private readonly shaper: SailShaper,
    private readonly sprayKit: SprayKit,
    riderKit?: RiderKit,
  ) {
    this.rider = riderKit ?? new RiderKit(res);
    this.sparMat = res.mat(new THREE.MeshStandardMaterial({ color: new THREE.Color('#d4d9de'), roughness: 0.35, metalness: 0.5 }), 1);
    const mastGeo = new THREE.CylinderGeometry(0.016, 0.022, WS_MAST, 8);
    mastGeo.translate(0, WS_MAST / 2, 0);
    this.mastGeo = res.geo(mastGeo);
    for (const s of [1, -1]) {
      const curve = new THREE.QuadraticBezierCurve3(
        new THREE.Vector3(0.02, WS_BOOM_H, 0),
        new THREE.Vector3(-WS_BOOM * 0.45, WS_BOOM_H + 0.01, s * WS_WISHBONE_BOW * 2),
        new THREE.Vector3(-WS_BOOM, WS_BOOM_H - 0.02, 0),
      );
      this.tubeGeo.push(res.geo(new THREE.TubeGeometry(curve, 14, 0.014, 5, false)));
    }
    this.sailTex = res.tex(makeBoardSailTexture());
    this.sailUv = shaper.sailUv(...WS_SAIL_SEGMENTS);
    const hw = (t: number) => profile([[0, 0.1], [0.12, 0.15], [0.42, 0.168], [0.68, 0.152], [0.86, 0.105], [0.96, 0.05], [1, 0.012]], t);
    const rocker = (t: number) => 0.07 * Math.pow(smooth(0.72, 1, t), 2);
    const top = (t: number) => WS_DECK + rocker(t);
    const bottom = (t: number) => -0.02 + rocker(t) * 1.05;
    this.decalGeo = res.geo(deckDecal(WS_TAIL, WS_NOSE, hw, top, 0.74, 0.97));
    this.hull = this.buildBoard(hw, top, bottom);
    this.hullGlow = res.glowHull(this.hull);
  }

  create(boatId: string, highlighted: boolean): BoatVisual {
    const hull = (highlighted ? this.hullGlow : this.hull).clone();
    const visual = new BoatVisual('windsurf', hull, highlighted, WS_LABEL_Y, 0.12);
    const decalMat = this.res.styleOwned(identityMaterial(boatId), 0.6);
    const board = new THREE.Group();
    visual.body.remove(hull);
    board.add(hull, new THREE.Mesh(this.decalGeo, decalMat));
    visual.body.add(board);

    const sailMat = this.res.styleOwned(identityMaterial(boatId), 0.45);
    sailMat.map = this.sailTex;
    sailMat.roughness = 0.45;
    const sail = this.shaper.makeSailMesh(sailMat, ...WS_SAIL_SEGMENTS);
    const rigPivot = new THREE.Group();
    rigPivot.position.set(WS_FOOT_X, WS_DECK, 0);
    rigPivot.add(new THREE.Mesh(this.mastGeo, this.sparMat), sail);
    for (const g of this.tubeGeo) {
      rigPivot.add(new THREE.Mesh(g, this.sparMat));
    }
    const rider = new Rider(this.rider);
    visual.rig.add(rigPivot, rider.group);
    const spray = new PlaningSpray(this.sprayKit, WS_SPRAY, (hashId(boatId) % 100) * 0.37);
    const jump = new JumpFx(this.sprayKit, WS_LENGTH * BOAT_SCALE * 1.1);
    visual.group.add(spray.group, jump.group);
    visual.driver = new WindsurfDriver(this, rigPivot, sail, sailMat, decalMat, rider, spray, jump, board);
    return visual;
  }

  update(d: WindsurfDriver, p: RigParams): void {
    const L = leewardSide(p);
    // Sunk, capsized, with the sail dropped or the rider on foot: the rig lies flat.
    const walking = p.walking && !p.sunk;
    const fallen = walking || p.sunk || p.capsized || (p.rigDown ?? (!p.anchored && p.mainDown));
    const luffing = !fallen && (p.anchored || p.mainLuff);
    const sheet = clamp(p.mainSheet, 0, 1);
    const power = fallen || luffing ? 0 : 0.4 + 0.6 * sheet;
    const planing = p.planing && !fallen && !p.anchored;

    // Rig pose: yaw about the mast foot (boom direction), then lean about the boom.
    let yaw: number;
    let lean: number;
    if (fallen) {
      yaw = L * 0.25;
      lean = L * Math.PI * 0.5;
    } else if (luffing) {
      // Held up loosely, the sail weathervanes downwind and flags.
      yaw = Math.PI - p.windLocal + Math.sin(p.t * 4.1) * 0.05;
      lean = L * (14 + Math.sin(p.t * 1.9) * 3) * DEG;
    } else {
      yaw = L * (0.12 + (1 - sheet) * 0.95);
      const heelDeg = Math.abs(p.heelRad) * RAD2DEG;
      lean = L * clamp(WS_LEAN_MIN + heelDeg * 0.7 * DEG, WS_LEAN_MIN, WS_LEAN_MAX);
    }
    // Rake (steering): + tilts the mast toward the tail (luff up), - toward the nose.
    d.rake += ((fallen ? 0 : clamp(p.rake, -1, 1)) - d.rake) * smoothingFactor(WS_RAKE_RATE, p.dt);
    const pivot = d.rigPivot;
    // On foot the rig lies in the water (or on the sand) beside the rider.
    pivot.position.set(walking ? WS_FOOT_X - 0.25 : WS_FOOT_X, walking && p.ashore ? 0.02 : fallen ? 0.01 : WS_DECK, walking ? -0.3 : 0);
    this.qRake.setFromAxisAngle(Z_AXIS, d.rake * WS_RAKE_MAX);
    this.qYaw.setFromAxisAngle(Y_AXIS, yaw);
    this.qLean.setFromAxisAngle(X_AXIS, lean);
    pivot.quaternion.copy(this.qRake).multiply(this.qYaw).multiply(this.qLean);

    const shape = this.shape;
    shape.leewardSign = luffing ? 1 : L;
    shape.belly = fallen ? 0 : luffing ? 0.03 : (0.06 + 0.14 * power) * p.camberScale;
    shape.flutter = luffing ? 0.07 * (0.5 + p.gust) : 0.006;
    shape.phase = p.t;
    shape.twist = 0.08;
    shape.roach = 0.17;
    this.shaper.shapeTriangle(d.sail, this.sailUv, this.vTack, this.vHead, this.vClew, shape);

    // Rider: on the windward rail aft of the mast foot, hanging out further
    // (and further back in the straps) the harder the rig pulls; hands on the
    // windward wishbone tube. Swimming next to the board when fallen.
    const fa = this.vFootA;
    const fb = this.vFootB;
    const hip = this.vHip;
    const sc = this.vShoulders;
    let axis = this.vAxis.set(1, 0, 0);
    carryBoard(d.board, walking ? -WADE_DEPTH : 0, false);
    if (walking) {
      // On foot: board under the arm, the other hand free.
      const y0 = walkPose(this.walk, p);
      carryBoard(d.board, y0, true);
      fa.copy(this.walk.footA);
      fb.copy(this.walk.footB);
      hip.copy(this.walk.hip);
      sc.copy(this.walk.shoulders);
      axis = this.walk.axis;
      this.vHandA.set(0.0, y0 + LEG * 0.92 + 0.05, 0.12);
      this.vHandB.set(0.02, y0 + LEG * 0.62, -0.12);
    } else if (fallen) {
      const w = -L;
      fa.set(-0.06, -0.5, w * 0.42);
      fb.set(-0.2, -0.46, w * 0.4);
      hip.set(-0.13, -0.24, w * 0.38);
      sc.set(-0.1, 0.02, w * 0.33);
      this.vHandA.set(-0.02, WS_DECK, w * 0.16);
      this.vHandB.set(-0.22, WS_DECK, w * 0.16);
    } else {
      const back = planing ? 0.1 : 0;
      const w = -L;
      fa.set(-0.04 - back, WS_DECK, w * 0.06);
      fb.set(-0.3 - back, WS_DECK, w * 0.09);
      const hang = (luffing ? 0.12 : 0.18 + 0.55 * power) + (planing ? 0.15 : 0);
      const legTilt = hang * 0.55;
      hip.set((fa.x + fb.x) / 2 - 0.02, WS_DECK + LEG * Math.cos(legTilt), (fa.z + fb.z) / 2 + w * LEG * Math.sin(legTilt));
      sc.set(hip.x - 0.03, hip.y + TORSO * Math.cos(hang), hip.z + w * TORSO * Math.sin(hang));
      this.windwardTube(this.vHandA, 0.16, -L, pivot);
      this.windwardTube(this.vHandB, 0.42, -L, pivot);
    }
    d.rider.pose(this.shaper, fa, fb, hip, sc, axis, this.vHandA, this.vHandB);
    // No spray in the air; a wave face ahead throws a little more off the rail.
    d.spray.update(planing && !p.airborne && !walking, Math.max(power, p.ramp * 0.8), p.t, p.dt);
    d.jump.update(p.lift, p.landing, p.richFx, p.dt);
  }

  // Point on the windward wishbone tube (rig space -> board space).
  private windwardTube(out: THREE.Vector3, t: number, side: number, pivot: THREE.Group): void {
    const it = 1 - t;
    const x = it * it * 0.02 + 2 * it * t * (-WS_BOOM * 0.45) + t * t * -WS_BOOM;
    const y = it * it * WS_BOOM_H + 2 * it * t * (WS_BOOM_H + 0.01) + t * t * (WS_BOOM_H - 0.02);
    const z = 2 * it * t * side * WS_WISHBONE_BOW * 2;
    out.set(x, y, z).applyQuaternion(pivot.quaternion).add(pivot.position);
  }

  private buildBoard(hw: (t: number) => number, top: (t: number) => number, bottom: (t: number) => number): THREE.Group {
    const res = this.res;
    const grp = new THREE.Group();
    const boardMat = res.mat(new THREE.MeshStandardMaterial({ color: new THREE.Color('#f4f6f7'), roughness: 0.32 }), 0.85);
    grp.add(new THREE.Mesh(res.geo(loftBoard(WS_TAIL, WS_NOSE, hw, top, bottom)), boardMat));
    const padMat = res.mat(new THREE.MeshStandardMaterial({ color: new THREE.Color('#3a4048'), roughness: 0.9 }), 0.2);
    const pad = new THREE.Mesh(res.geo(new THREE.BoxGeometry(0.46, 0.008, 0.22)), padMat);
    pad.position.set(-0.2, WS_DECK + 0.002, 0);
    grp.add(pad);
    // Footstraps: small dark loops on the deck.
    const strapGeo = res.geo(new THREE.TorusGeometry(0.04, 0.01, 4, 8, Math.PI));
    for (const [x, z] of [[-0.1, 0.07], [-0.1, -0.07], [-0.34, 0.09], [-0.34, -0.09]]) {
      const strap = new THREE.Mesh(strapGeo, padMat);
      strap.position.set(x, WS_DECK, z);
      grp.add(strap);
    }
    const finMat = res.mat(new THREE.MeshStandardMaterial({ color: new THREE.Color('#2b3038'), roughness: 0.4 }), 0.6);
    const finGeo = new THREE.BoxGeometry(0.12, 0.2, 0.012);
    finGeo.translate(0, -0.1, 0);
    const fin = new THREE.Mesh(res.geo(finGeo), finMat);
    fin.position.set(WS_TAIL + 0.1, -0.015, 0);
    grp.add(fin);
    const foot = new THREE.Mesh(res.geo(new THREE.CylinderGeometry(0.025, 0.03, 0.03, 8)), finMat);
    foot.position.set(WS_FOOT_X, WS_DECK + 0.015, 0);
    grp.add(foot);
    return grp;
  }
}

// ---- helpers ------------------------------------------------------------------------

const X_AXIS = new THREE.Vector3(1, 0, 0);
const Y_AXIS = new THREE.Vector3(0, 1, 0);
const Z_AXIS = new THREE.Vector3(0, 0, 1);

/** Leeward side (+1 = +Z): from the heel when the rig pulls, else from the wind itself. */
export function leewardSide(p: RigParams): number {
  if (Math.abs(p.heelRad) > 0.03) {
    return p.heelRad > 0 ? 1 : -1;
  }
  return Math.sin(p.windLocal) >= 0 ? 1 : -1;
}

/** Shortest signed difference between two angles in degrees (-180..180). */
export function shortestDeg(d: number): number {
  return d - Math.round(d / 360) * 360;
}

export function approach(v: number, target: number, step: number): number {
  return v < target ? Math.min(target, v + step) : Math.max(target, v - step);
}

export function smooth(e0: number, e1: number, x: number): number {
  const t = clamp((x - e0) / (e1 - e0), 0, 1);
  return t * t * (3 - 2 * t);
}

// A thin decal on the board's deck between t0 and t1 (tail 0 .. nose 1).
export function deckDecal(xTail: number, xNose: number, hw: (t: number) => number, top: (t: number) => number, t0: number, t1: number): THREE.BufferGeometry {
  const pos: number[] = [];
  const steps = 8;
  for (let k = 0; k < steps; k++) {
    const ta = t0 + ((t1 - t0) * k) / steps;
    const tb = t0 + ((t1 - t0) * (k + 1)) / steps;
    const xa = xTail + (xNose - xTail) * ta;
    const xb = xTail + (xNose - xTail) * tb;
    const wa = hw(ta) * 0.82;
    const wb = hw(tb) * 0.82;
    const ya = top(ta) + 0.003;
    const yb = top(tb) + 0.003;
    pos.push(xa, ya, -wa, xb, yb, wb, xb, yb, -wb);
    pos.push(xa, ya, -wa, xa, ya, wa, xb, yb, wb);
  }
  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  geo.computeVertexNormals();
  return geo;
}

export function mergeDecals(a: THREE.BufferGeometry, b: THREE.BufferGeometry): THREE.BufferGeometry {
  const pa = (a.attributes['position'] as THREE.BufferAttribute).array as Float32Array;
  const pb = (b.attributes['position'] as THREE.BufferAttribute).array as Float32Array;
  const merged = new Float32Array(pa.length + pb.length);
  merged.set(pa, 0);
  merged.set(pb, pa.length);
  a.dispose();
  b.dispose();
  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.BufferAttribute(merged, 3));
  geo.computeVertexNormals();
  return geo;
}

// Board sail film (multiplied by the identity colour): luff sleeve, battens,
// a clear window low in the sail. u = 0 luff .. 1 leech, v = 0 foot .. 1 head.
function makeBoardSailTexture(): THREE.CanvasTexture {
  const c = document.createElement('canvas');
  c.width = 128;
  c.height = 256;
  const ctx = c.getContext('2d');
  if (ctx) {
    ctx.fillStyle = '#ffffff';
    ctx.fillRect(0, 0, 128, 256);
    ctx.fillStyle = '#c9d0d6';
    ctx.fillRect(0, 0, 9, 256); // luff sleeve
    ctx.fillStyle = '#8ea3b3';
    ctx.fillRect(18, 256 * 0.62, 56, 256 * 0.24); // clear window
    ctx.strokeStyle = 'rgba(30, 36, 44, 0.55)';
    ctx.lineWidth = 2;
    for (const v of [0.3, 0.45, 0.6, 0.74, 0.87]) {
      const y = (1 - v) * 256;
      ctx.beginPath();
      ctx.moveTo(10, y);
      ctx.lineTo(128, y - 8);
      ctx.stroke();
    }
  }
  const tex = new THREE.CanvasTexture(c);
  tex.anisotropy = 4;
  return tex;
}
