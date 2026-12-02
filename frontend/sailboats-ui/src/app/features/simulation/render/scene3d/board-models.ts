import * as THREE from 'three';
import { VesselClass } from '../../../../store/simulation/simulation.models';
import { clamp, hashId, smoothingFactor } from '../../shared/sim-math';
import { BoardDesign, DESIGN_CANVAS, boardDesign, paintDesign, sailCanvasPoint } from '../board-designs';
import { BoatVisual, RigParams, VesselDriver, vesselModelLength } from './boat-visual';
import { loftBoard } from './hull-loft';
import { ModelResources } from './model-resources';
import { JumpFx, PlaningSpray, SprayKit, SprayLayout } from './planing-spray';
import { SailShaper, createSailShape, profile } from './sail-shaper';
import { BOAT_SCALE } from './scene-types';
import { VesselKit, designMaterial, designTexture, identityMaterial } from './vessel-parts';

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
/** Cam heights up the mast (share of its length) on a cambered sail. */
const WS_CAM_HEIGHTS = [0.38, 0.6, 0.8];
/** The reference sail (5.8 m2) is the rig as modelled; the others scale from it (luff and boom, mildly). */
const WS_REF_SAIL = 5.8;
const WS_CAMBER_FROM = 7.8;
/**
 * A drawing sail is raked to WINDWARD, over the rider (the opposite of a
 * yacht's mast, which heels to leeward): a few degrees while slogging along,
 * well over once planing, more the harder it pulls. On the plane the rig also
 * goes a little aft.
 */
const WS_WINDWARD_SLOG: readonly [number, number] = [4 * DEG, 12 * DEG];
const WS_WINDWARD_PLANING: readonly [number, number] = [14 * DEG, 24 * DEG];
const WS_AFT_PLANING = 6 * DEG;
/** Luffing (uphauled, sail flagging): tipped a little to leeward. */
const WS_LUFF_LEAN = 14 * DEG;
/** Rig lean / planing stance follow at this rate (1/s), so a tack swings the rig across instead of snapping. */
const WS_POSE_RATE = 5;
/**
 * The rider's straight arm, shoulder to hand (model units: a third of his
 * height), and how far behind the middle of his hands the shoulders sit
 * (sub-planing / extra on the plane). With the boom ~0.6 above the deck this
 * puts the body about 0.1-0.35 rad further over than the rig.
 */
const WS_ARM = 0.27;
const WS_SHOULDER_BACK = 0.04;
const WS_SHOULDER_BACK_PLANING = 0.05;
/** Half the width between the shoulders (as the rider figure places the arms). */
const WS_SHOULDER_HALF = 0.075;
/** The least the rider's body leans out beyond the rig across the board, while the sail draws (rad). */
const WS_HANG_OVER_RIG = 0.08;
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
  /** Smoothed sideways lean of the rig (rad, + = toward +Z) and planing stance 0..1. */
  lean = 0;
  plane = 0;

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
    /** The sail's design (its texture is shared with every rider flying the same one). */
    readonly design: BoardDesign,
    /** Luff sleeve and cams of a cambered sail (hidden on the small ones). */
    readonly camRig: THREE.Group,
  ) {}

  update(p: RigParams): void {
    this.kit.update(this, p);
  }

  dispose(): void {
    this.sail.geometry.dispose();
    this.sailMat.dispose();
    this.decalMat.dispose();
    this.jump.dispose();
    this.kit.releaseDesign(this.design);
  }
}

/**
 * Windsurf: a white board with an identity-coloured nose, a free-sail rig on a
 * mast foot (film sail printed with the rider's design, a clear window,
 * wishbone boom) and a rider hanging under it. A drawing sail is pulled over
 * to WINDWARD (the rider's weight on the boom balances it), further the harder
 * it pulls and furthest on the plane, as in 2D; luffing it flags to leeward,
 * and it lies flat on the water when dropped or capsized.
 */
export class WindsurfKit implements VesselKit {
  readonly hull: THREE.Group;
  readonly hullGlow: THREE.Group;
  private readonly rider: RiderKit;
  private readonly mastGeo: THREE.BufferGeometry;
  private readonly tubeGeo: THREE.BufferGeometry[] = [];
  private readonly decalGeo: THREE.BufferGeometry;
  private readonly sparMat: THREE.Material;
  private readonly sleeveGeo: THREE.BufferGeometry;
  private readonly sleeveMat: THREE.Material;
  private readonly camGeo: THREE.BufferGeometry;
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
  private readonly vMast = new THREE.Vector3();
  private readonly vAxis = new THREE.Vector3(1, 0, 0);
  private readonly walk = createWalkJoints();

  constructor(
    private readonly res: ModelResources,
    private readonly shaper: SailShaper,
    private readonly sprayKit: SprayKit,
    riderKit?: RiderKit,
    /** The class the visuals are built for (the same rig on skates is 'ice_windsurf'). */
    private readonly vessel: VesselClass = 'windsurf',
  ) {
    this.rider = riderKit ?? new RiderKit(res);
    this.sparMat = res.mat(new THREE.MeshStandardMaterial({ color: new THREE.Color('#d4d9de'), roughness: 0.35, metalness: 0.5 }), 1);
    const mastGeo = new THREE.CylinderGeometry(0.016, 0.022, WS_MAST, 8);
    mastGeo.translate(0, WS_MAST / 2, 0);
    this.mastGeo = res.geo(mastGeo);
    const sleeve = new THREE.CylinderGeometry(0.03, 0.04, WS_MAST * 0.82, 10);
    sleeve.translate(-0.012, WS_MAST * 0.41, 0);
    this.sleeveGeo = res.geo(sleeve);
    this.sleeveMat = res.mat(new THREE.MeshStandardMaterial({ color: new THREE.Color('#2b3038'), roughness: 0.6 }), 0.7);
    this.camGeo = res.geo(new THREE.CylinderGeometry(0.055, 0.055, 0.03, 10).rotateZ(Math.PI / 2));
    for (const s of [1, -1]) {
      const curve = new THREE.QuadraticBezierCurve3(
        new THREE.Vector3(0.02, WS_BOOM_H, 0),
        new THREE.Vector3(-WS_BOOM * 0.45, WS_BOOM_H + 0.01, s * WS_WISHBONE_BOW * 2),
        new THREE.Vector3(-WS_BOOM, WS_BOOM_H - 0.02, 0),
      );
      this.tubeGeo.push(res.geo(new THREE.TubeGeometry(curve, 14, 0.014, 5, false)));
    }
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
    const visual = new BoatVisual(this.vessel, hull, highlighted, WS_LABEL_Y, 0.12);
    const decalMat = this.res.styleOwned(identityMaterial(boatId), 0.6);
    const board = new THREE.Group();
    visual.body.remove(hull);
    board.add(hull, new THREE.Mesh(this.decalGeo, decalMat));
    visual.body.add(board);

    // The rider's design: one texture per design, shared by every rider flying it.
    const design = boardDesign(boatId, 'sail');
    const sailTex = this.res.sharedTexture(design.key, () => makeSailDesignTexture(design));
    const sailMat = this.res.styleOwned(designMaterial(sailTex, 0.45), 0.45);
    const sail = this.shaper.makeSailMesh(sailMat, ...WS_SAIL_SEGMENTS);
    affineSailUv(sail.geometry);
    const rigPivot = new THREE.Group();
    rigPivot.position.set(WS_FOOT_X, WS_DECK, 0);
    rigPivot.add(new THREE.Mesh(this.mastGeo, this.sparMat), sail);
    // Cambered sails (7.8 m2 and up): a fuller luff sleeve over the mast and cams on it.
    const camRig = new THREE.Group();
    camRig.add(new THREE.Mesh(this.sleeveGeo, this.sleeveMat));
    for (const h of WS_CAM_HEIGHTS) {
      const cam = new THREE.Mesh(this.camGeo, this.sparMat);
      cam.position.set(-0.03, WS_MAST * h, 0);
      camRig.add(cam);
    }
    camRig.visible = false;
    rigPivot.add(camRig);
    for (const g of this.tubeGeo) {
      rigPivot.add(new THREE.Mesh(g, this.sparMat));
    }
    const rider = new Rider(this.rider);
    visual.rig.add(rigPivot, rider.group);
    const spray = new PlaningSpray(this.sprayKit, WS_SPRAY, (hashId(boatId) % 100) * 0.37);
    const jump = new JumpFx(this.sprayKit, WS_LENGTH * BOAT_SCALE * 1.1);
    visual.group.add(spray.group, jump.group);
    visual.driver = new WindsurfDriver(this, rigPivot, sail, sailMat, decalMat, rider, spray, jump, board, design, camRig);
    return visual;
  }

  /** A boat no longer flies `design` (its shared texture is freed once nobody does). */
  releaseDesign(design: BoardDesign): void {
    this.res.releaseShared(design.key);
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
    const poseK = smoothingFactor(WS_POSE_RATE, p.dt);
    d.plane += ((planing ? 1 : 0) - d.plane) * poseK;
    const drawing = !fallen && !luffing;
    let yaw: number;
    let lean: number;
    if (fallen) {
      yaw = L * 0.25;
      lean = L * Math.PI * 0.5;
    } else if (luffing) {
      // Held up loosely, the sail weathervanes downwind and flags.
      yaw = Math.PI - p.windLocal + Math.sin(p.t * 4.1) * 0.05;
      lean = L * (WS_LUFF_LEAN + Math.sin(p.t * 1.9) * 3 * DEG);
    } else {
      yaw = L * (0.12 + (1 - sheet) * 0.95);
      // Powered up: raked to windward over the rider, well over on the plane.
      const slog = WS_WINDWARD_SLOG[0] + (WS_WINDWARD_SLOG[1] - WS_WINDWARD_SLOG[0]) * sheet;
      const plane = WS_WINDWARD_PLANING[0] + (WS_WINDWARD_PLANING[1] - WS_WINDWARD_PLANING[0]) * sheet;
      lean = -L * (slog + (plane - slog) * d.plane);
    }
    d.lean += (lean - d.lean) * poseK;
    // Rake (steering): + tilts the mast toward the tail (luff up), - toward the nose.
    d.rake += ((fallen ? 0 : clamp(p.rake, -1, 1)) - d.rake) * smoothingFactor(WS_RAKE_RATE, p.dt);
    const pivot = d.rigPivot;
    const rigSize = p.gearSize > 0 ? p.gearSize : WS_REF_SAIL;
    pivot.scale.setScalar(clamp(Math.sqrt(rigSize / WS_REF_SAIL), 0.75, 1.3));
    const cambered = rigSize >= WS_CAMBER_FROM;
    d.camRig.visible = cambered;
    // On foot the rig lies in the water (or on the sand) beside the rider - unless it is packed away.
    pivot.visible = !(walking && p.stowed);
    pivot.position.set(walking ? WS_FOOT_X - 0.25 : WS_FOOT_X, walking && p.ashore ? 0.02 : fallen ? 0.01 : WS_DECK, walking ? -0.3 : 0);
    this.qRake.setFromAxisAngle(Z_AXIS, d.rake * WS_RAKE_MAX + (drawing ? WS_AFT_PLANING * d.plane : 0));
    this.qYaw.setFromAxisAngle(Y_AXIS, yaw);
    this.qLean.setFromAxisAngle(X_AXIS, d.lean);
    pivot.quaternion.copy(this.qRake).multiply(this.qYaw).multiply(this.qLean);

    const shape = this.shape;
    shape.leewardSign = luffing ? 1 : L;
    shape.belly = fallen ? 0 : luffing ? 0.03 : (0.06 + 0.14 * power) * p.camberScale * (cambered ? 1.2 : 1);
    shape.flutter = luffing ? 0.07 * (0.5 + p.gust) : 0.006;
    shape.phase = p.t;
    shape.twist = 0.08;
    shape.roach = 0.17;
    this.shaper.shapeTriangle(d.sail, this.sailUv, this.vTack, this.vHead, this.vClew, shape);

    // Rider: to windward aft of the mast foot, hanging under the rig with
    // straight arms on the windward wishbone tube, so the body leans out past
    // the rig: lower and further back in the straps on the plane. Luffing he
    // stands almost upright; fallen he swims next to the board.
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
      const w = -L;
      const back = drawing ? 0.1 * d.plane : 0;
      const rail = drawing ? 0.05 * d.plane : 0;
      fa.set(-0.04 - back, WS_DECK, w * (0.06 + rail));
      fb.set(-0.3 - back, WS_DECK, w * (0.09 + rail));
      // With the sail eased the back hand slides forward along the tube.
      this.windwardTube(this.vHandA, 0.16, -L, pivot);
      this.windwardTube(this.vHandB, drawing ? 0.42 - 0.12 * (1 - sheet) : 0.42, -L, pivot);
      const footZ = (fa.z + fb.z) / 2;
      const hipX = (fa.x + fb.x) / 2 - 0.02;
      let hang = 0.12;
      let shoulderX = hipX - 0.03;
      if (drawing) {
        // The shoulders sit on the circle the straight body sweeps about the
        // feet, a straight arm's length outboard of the boom: the further the
        // rig comes over to windward, the further out and lower the rider
        // hangs. Fore and aft they stay a little behind the middle of the
        // hands, so the arm's reach across the board is what the fore-and-aft
        // offsets leave of it.
        const ha = this.vHandA;
        const hb = this.vHandB;
        shoulderX = (ha.x + hb.x) / 2 - WS_SHOULDER_BACK - WS_SHOULDER_BACK_PLANING * d.plane;
        const dxA = ha.x - (shoulderX + WS_SHOULDER_HALF);
        const dxB = hb.x - (shoulderX - WS_SHOULDER_HALF);
        const arm = Math.sqrt(Math.max(0.0144, WS_ARM * WS_ARM - (dxA * dxA + dxB * dxB) / 2));
        const reachY = (ha.y + hb.y) / 2 - WS_DECK;
        const reachZ = ((ha.z + hb.z) / 2 - footZ) * w;
        const body = LEG + TORSO;
        const dist = Math.max(1e-3, Math.hypot(reachY, reachZ));
        const cosA = clamp((body * body + dist * dist - arm * arm) / (2 * body * dist), -1, 1);
        // He always hangs out past the rig he is pulling over himself.
        const mast = this.vMast.set(0, 1, 0).applyQuaternion(pivot.quaternion);
        const rigAcross = Math.atan2(w * mast.z, mast.y);
        hang = clamp(Math.max(Math.atan2(reachZ, reachY) + Math.acos(cosA), rigAcross + WS_HANG_OVER_RIG), 0.1, 1.2);
      }
      const legTilt = drawing ? hang : hang * 0.55;
      hip.set(hipX, WS_DECK + LEG * Math.cos(legTilt), footZ + w * LEG * Math.sin(legTilt));
      sc.set(shoulderX, hip.y + TORSO * Math.cos(hang), hip.z + w * TORSO * Math.sin(hang));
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
    out.set(x, y, z).multiply(pivot.scale).applyQuaternion(pivot.quaternion).add(pivot.position);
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

/** Clear film window low by the mast, in the sail's shape (X aft along the boom, Y up the mast, luff = 1). */
const SAIL_WINDOW: readonly (readonly [number, number])[] = [
  [0.05, 0.17],
  [0.2, 0.29],
  [0.15, 0.49],
  [0.04, 0.41],
];
/** Batten heights up the mast (level, as the boom). */
const SAIL_BATTENS: readonly number[] = [0.38, 0.51, 0.64, 0.77, 0.89];

/**
 * Board sail film: the rider's design (board-designs) in the sail's own frame
 * (see affineSailUv), then the film's details over it: the luff sleeve, a
 * clear window low by the mast and battens running level to the leech. Shared
 * by every rider flying the design.
 */
function makeSailDesignTexture(design: BoardDesign): THREE.CanvasTexture {
  const { width, height } = DESIGN_CANVAS.sail;
  return designTexture(width, height, (ctx) => {
    paintDesign(ctx, design);
    ctx.fillStyle = 'rgba(22, 28, 36, 0.3)';
    ctx.fillRect(0, 0, 9, height); // luff sleeve
    ctx.fillStyle = 'rgba(150, 172, 190, 0.82)';
    ctx.beginPath();
    SAIL_WINDOW.forEach(([x, y], i) => {
      const [px, py] = sailCanvasPoint(x, y);
      if (i === 0) {
        ctx.moveTo(px, py);
      } else {
        ctx.lineTo(px, py);
      }
    });
    ctx.closePath();
    ctx.fill();
    ctx.strokeStyle = 'rgba(30, 36, 44, 0.5)';
    ctx.lineWidth = 2;
    for (const y of SAIL_BATTENS) {
      // Past the leech the texture is never seen.
      const [x0, y0] = sailCanvasPoint(0.025, y);
      const [x1, y1] = sailCanvasPoint(0.5, y);
      ctx.beginPath();
      ctx.moveTo(x0, y0);
      ctx.lineTo(x1, y1);
      ctx.stroke();
    }
  });
}

/**
 * Texture coordinates of a sail plane in the sail's own (affine) frame: the
 * shaper puts a vertex at tack + v (head - tack) + u (1 - v) (clew - tack),
 * so (u (1 - v), v) is where it lies along the foot and up the luff. Straight
 * lines of the design stay straight on the triangle, as in 2D.
 */
function affineSailUv(geo: THREE.BufferGeometry): void {
  const uv = geo.attributes['uv'] as THREE.BufferAttribute;
  for (let i = 0; i < uv.count; i++) {
    const v = uv.getY(i);
    uv.setXY(i, uv.getX(i) * (1 - v), v);
  }
  uv.needsUpdate = true;
}
