import * as THREE from 'three';
import { VesselClass } from '../../../../store/simulation/simulation.models';
import { clamp, hashId, RAD2DEG, smoothingFactor } from '../../shared/sim-math';
import { BoardDesign, DESIGN_CANVAS, KITE_TUBE_LIGHT, boardDesign, kiteBays, paintDesign } from '../board-designs';
import { KITE_LINE_LENGTH, WindowVec, estimateKiteElevationDeg, kiteNoseVector, kiteOffset, parkedKiteHeading } from '../sim-render-utils';
import { DEG, LEG, Rider, RiderKit, TORSO, approach, carryBoard, createWalkJoints, deckDecal, leewardSide, mergeDecals, smooth, walkPose } from './board-models';
import { BoatVisual, RigParams, VesselDriver, vesselModelLength } from './boat-visual';
import { loftBoard } from './hull-loft';
import { ModelResources } from './model-resources';
import { JumpFx, PlaningSpray, SprayKit, SprayLayout } from './planing-spray';
import { SailShaper, profile } from './sail-shaper';
import { BOAT_SCALE } from './scene-types';
import { VesselKit, designMaterial, designTexture, identityMaterial } from './vessel-parts';

/** Kite falls / relaunches at this rate (fraction of the way per second) — as in 2D. */
const KITE_DROP_RATE = 1.4;
/** Kite power (lean) follows the bar at this rate per second — as in 2D. */
const KITE_POWER_RATE = 0.9;
/** Older servers (no angles): elevation of the kite and its figure-eight sweep. */
const KITE_ELEVATION = 0.6;
const KITE_EIGHT_RISE = 0.1;
const KITE_SWEEP_RATE = 0.9;
/**
 * The server's kite position / leading edge / bar tilt are followed at these
 * rates (1/s): they come already interpolated between snapshots, so this only
 * takes the corners off; brisk enough to keep a kiteloop round.
 */
const KITE_TRACK_RATE = 14;
const KITE_HEADING_RATE = 12;
/** The drawn kite never moves faster than this on its window (rad/s): a gap in the snapshots glides. */
const KITE_MAX_GLIDE = (220 * Math.PI) / 180;
const KITE_STEER_RATE = 8;
const KITE_TURN_RATE = 4;
/** The rider's lean and the way he faces follow the pull at these rates (1/s): nothing snaps as the kite passes overhead. */
const KITE_LEAN_RATE = 4;
const KITE_FACE_RATE = 5;
/** Elevation (deg) from which a kite counts as parked at the zenith. */
const KITE_ZENITH_DEG = 80;

// Inflatable (LEI) kite, kite space, world units (5 m each): +X span, +Y along
// the lines away from the rider, +Z the chord from the leading edge back. A
// slightly exaggerated 12-14 m2 kite: ~5.7 m between the wingtips as it flies
// (7 m laid flat), 2.1 m of chord in the middle, on 25 m lines.
export const KITE_SPAN = 1.15;
/** Half the arc seen from the front (120 deg in all, an open C): wingtips angled in toward the rider. */
const KITE_ARC_HALF = 1.05;
const KITE_ARC_R = KITE_SPAN / (2 * Math.sin(KITE_ARC_HALF));
export const KITE_CHORD = 0.42;
/** Chord lost toward the squared-off wingtips, and how far their leading edge is swept back (share of the centre chord). */
const KITE_TIP_TAPER = 0.6;
const KITE_SWEEP = 0.38;
/** Profile depth (share of the local chord), canopy billowing between the struts (world units), scalloped trailing edge (share of the chord). */
const KITE_CAMBER = 0.085;
const KITE_BILLOW = 0.022;
const KITE_SCALLOP = 0.07;
/** Angle of attack: the trailing edge sits toward the rider (the back lines pull it in), share of the chord. */
const KITE_AOA = 0.15;
const KITE_LE_R = 0.034;
const KITE_STRUT_R = 0.015;
const KITE_SPAN_SEG = 32;
const KITE_CHORD_SEG = 8;
/** Span stations of the wingtips and the five struts: the canopy's panels (bays) lie between them. */
const KITE_BAYS: readonly number[] = [0, 4, 10, 16, 22, 28, 32];
const KITE_STRUTS: readonly number[] = KITE_BAYS.slice(1, -1);
/** The same as the designs see them (u across the span): wingtip panels and panel blocks follow the seams. */
const KITE_DESIGN_BAYS = kiteBays(KITE_BAYS, KITE_SPAN_SEG);
const TUBE_SIDES = 8;
/** The modelled kite is the 9 m2 reference one. */
const KITE_REF_AREA = 9;
const FOIL_RIBS = 17;
/** Front bridle per side: two leading-edge points meet at a pulley, joined by a third at the junction the front line ties to. */
const BRIDLE_ATTACH: readonly number[] = [0.19, 0.44, 0.69];
const BRIDLE_JUNCTION = new THREE.Vector3(0.27, -0.6, 0.03);
/** Steering (back) lines tie to the trailing corners of the wingtips. */
const TIP_S = 0.99;
const TIP_C = 0.95;
const LINE_POINTS = 8;
/**
 * Older servers only (no kite angles): a kite in the water lies ahead of the
 * board, a little to leeward (world units). Newer ones say where it fell: it
 * lies there, at the end of its lines.
 */
const KITE_DOWN_AHEAD = 1.0;
const KITE_DOWN_LEE = 0.12;
/** A kite lying in the water floats on its wingtips: its middle this high (world units). */
const KITE_DOWN_LIFT = 0.55;

// Bar (model units): half length, how far a pulled end comes in, tube radius, distance from the harness hook.
const BAR_HALF = 0.15;
const BAR_PULL = 0.075;
const BAR_R = 0.013;
const BAR_REACH = 0.17;

const KB_LENGTH = vesselModelLength('kite');
const KB_HALF = KB_LENGTH / 2;
const KB_DECK = 0.034;
const KB_LABEL_Y = 0.82;
const KB_SPRAY: SprayLayout = {
  x: -0.1 * BOAT_SCALE,
  halfBeam: 0.15 * BOAT_SCALE,
  length: 0.3,
  height: 0.13,
  reach: 0.28,
  tailX: -KB_HALF * BOAT_SCALE,
  tailLength: 0.42,
  tailHeight: 0.15,
};

const UP = new THREE.Vector3(0, 1, 0);

class KiteDriver implements VesselDriver {
  air: number;
  power = 0;
  /** Smoothed direction to the kite (unit, boat frame) once the server sends its angles. */
  tracked = false;
  readonly dir = new THREE.Vector3(0, 1, 0);
  /** Smoothed leading edge (unit, boat frame): eased as a vector, so it never spins round overhead. */
  readonly nose = new THREE.Vector3(1, 0, 0);
  noseTracked = false;
  steer = 0;
  /** Azimuth seen from above last frame (rad) and the smoothed crossing rate (rad/s). */
  prevPhi = 0;
  turn = 0;
  /** Smoothed lean of the rider toward the kite (rad, along X and Z) and the bar's axis (the rider's right). */
  leanX = 0;
  leanZ = 0;
  readonly right = new THREE.Vector3(0, 0, 1);
  rightSet = false;
  /** The left leg leads (the body's right side points aft): kept until clearly the other way round. */
  legsSwapped = false;

  constructor(
    private readonly kit: KiteKit,
    readonly visual: BoatVisual,
    readonly kite: THREE.Group,
    readonly canopyMat: THREE.Material,
    readonly decalMat: THREE.Material,
    readonly lines: THREE.LineSegments,
    readonly bar: BarParts,
    readonly rider: Rider,
    readonly board: THREE.Group,
    readonly spray: PlaningSpray,
    readonly jump: JumpFx,
    readonly seed: number,
    /** The canopy's design (its texture is shared with every rider flying the same one). */
    readonly design: BoardDesign,
    /** The inflatable kite's tubes and bridle, and the foil kite's cells and bridle (one shows). */
    readonly inflatable: THREE.Object3D[],
    readonly foil: THREE.Object3D[],
  ) {
    this.air = 1;
  }

  update(p: RigParams): void {
    this.kit.update(this, p);
  }

  dispose(): void {
    this.canopyMat.dispose();
    this.decalMat.dispose();
    this.lines.geometry.dispose();
    this.jump.dispose();
    this.kit.releaseDesign(this.design);
  }
}

/** The control bar's meshes (shared geometry, re-aimed every frame). */
interface BarParts {
  left: THREE.Mesh;
  right: THREE.Mesh;
  leftFloat: THREE.Mesh;
  rightFloat: THREE.Mesh;
  centreLine: THREE.Mesh;
  loop: THREE.Mesh;
}

/**
 * Kiteboard: a twin-tip (straps, pads, four small fins) ridden on its heel
 * edge, a rider in a harness hooked into the chicken loop with relaxed arms on
 * the bar (red left end), four thin lines up to an inflatable (LEI) kite sized
 * like a real one next to him: an open-C canopy printed with the rider's
 * design (board-designs: a palette round the identity colour, colour blocking
 * or fades, wingtip panels), a fat swept leading-edge tube, five struts with
 * the canopy billowing between them, a scalloped trailing edge and a pulley
 * bridle. The kite sits on the wind-window sphere where the
 * server puts it and points its leading edge where `kiteHeading` says (see
 * kiteNoseVector: parked at the edge of the window, level into the wind,
 * wingtip over wingtip); the bar tilts with `kiteSteer`. In the water it lies
 * where it fell, at the end of its lines. Everything follows smoothly: a kite
 * crossing the zenith never snaps the rider round. Older servers: course-led
 * position with a figure eight.
 */
export class KiteKit implements VesselKit {
  readonly hull: THREE.Group;
  readonly hullGlow: THREE.Group;
  private readonly rider: RiderKit;
  private readonly canopyGeo: THREE.BufferGeometry;
  private readonly tipGeo: THREE.BufferGeometry;
  private readonly tubeGeo: THREE.BufferGeometry;
  private readonly bridleGeo: THREE.BufferGeometry;
  /** Foil (ram-air) kite: rib seams of the cells and the many-line bridle. */
  private readonly cellGeo: THREE.BufferGeometry;
  private readonly foilBridleGeo: THREE.BufferGeometry;
  private readonly decalGeo: THREE.BufferGeometry;
  private readonly loopGeo: THREE.BufferGeometry;
  /** Inflated tubes: dark, or light on designs that ask for them. */
  private readonly tubeMat: THREE.Material;
  private readonly tubeLightMat: THREE.Material;
  private readonly lineMat: THREE.LineBasicMaterial;
  private readonly redMat: THREE.Material;
  private readonly whiteMat: THREE.Material;
  private readonly darkMat: THREE.Material;
  /** Kite-space attachment points: bridle junctions (front lines) and wingtip corners (back lines). */
  private readonly junctionL = BRIDLE_JUNCTION.clone();
  private readonly junctionR = BRIDLE_JUNCTION.clone().setX(-BRIDLE_JUNCTION.x);
  private readonly tipL = canopyPoint(TIP_S, TIP_C, new THREE.Vector3());
  private readonly tipR = canopyPoint(-TIP_S, TIP_C, new THREE.Vector3());

  // Scratch (no allocation per frame).
  private readonly kOff = { x: 0, y: 0 };
  private readonly vKite = new THREE.Vector3();
  private readonly vDown = new THREE.Vector3();
  private readonly vX = new THREE.Vector3();
  private readonly vY = new THREE.Vector3();
  private readonly vZ = new THREE.Vector3();
  private readonly vNose = new THREE.Vector3();
  private readonly vNoseTarget = new THREE.Vector3();
  private readonly vLie = new THREE.Vector3();
  private readonly vPrevDir = new THREE.Vector3();
  private readonly vAcross = new THREE.Vector3();
  private readonly nv: WindowVec = { d: 0, r: 0, u: 0 };
  private readonly vTmp = new THREE.Vector3();
  private readonly vDir = new THREE.Vector3();
  private readonly vRight = new THREE.Vector3();
  private readonly vBody = new THREE.Vector3();
  private readonly vFace = new THREE.Vector3();
  private readonly vToward = new THREE.Vector3();
  private readonly vHook = new THREE.Vector3();
  private readonly vBarC = new THREE.Vector3();
  private readonly vLeft = new THREE.Vector3();
  private readonly vRightEnd = new THREE.Vector3();
  private readonly vHandA = new THREE.Vector3();
  private readonly vHandB = new THREE.Vector3();
  private readonly vFootA = new THREE.Vector3();
  private readonly vFootB = new THREE.Vector3();
  private readonly vHip = new THREE.Vector3();
  private readonly vShoulders = new THREE.Vector3();
  private readonly vU = new THREE.Vector3();
  private readonly vA = new THREE.Vector3();
  private readonly vB = new THREE.Vector3();
  private readonly qInv = new THREE.Quaternion();
  private readonly basis = new THREE.Matrix4();
  private readonly walk = createWalkJoints();

  constructor(
    private readonly res: ModelResources,
    private readonly shaper: SailShaper,
    private readonly sprayKit: SprayKit,
    /** The class the visuals are built for (the same kit on skates is 'ice_kite'). */
    private readonly vessel: VesselClass = 'kite',
  ) {
    this.rider = new RiderKit(res);
    // The body between the outer struts and the wingtip panels (both printed with the design).
    this.canopyGeo = res.geo(buildCanopy([[KITE_BAYS[1], KITE_BAYS[KITE_BAYS.length - 2]]]));
    this.tipGeo = res.geo(buildCanopy([[KITE_BAYS[0], KITE_BAYS[1]], [KITE_BAYS[KITE_BAYS.length - 2], KITE_BAYS[KITE_BAYS.length - 1]]]));
    this.tubeGeo = res.geo(buildTubes());
    this.bridleGeo = res.geo(buildBridle(this.junctionL, this.junctionR));
    this.cellGeo = res.geo(buildCells());
    this.foilBridleGeo = res.geo(buildFoilBridle(this.junctionL, this.junctionR));
    this.loopGeo = res.geo(new THREE.TorusGeometry(1, 0.28, 5, 10));
    this.tubeMat = res.mat(new THREE.MeshStandardMaterial({ color: new THREE.Color('#20262d'), roughness: 0.45 }), 0.7);
    this.tubeLightMat = res.mat(new THREE.MeshStandardMaterial({ color: new THREE.Color(KITE_TUBE_LIGHT), roughness: 0.45 }), 0.7);
    this.lineMat = res.mat(new THREE.LineBasicMaterial({ color: 0x161a20, transparent: true, opacity: 0.7 }));
    this.redMat = res.mat(new THREE.MeshStandardMaterial({ color: new THREE.Color('#e2432a'), roughness: 0.45 }), 0.6);
    this.whiteMat = res.mat(new THREE.MeshStandardMaterial({ color: new THREE.Color('#eef1f3'), roughness: 0.4 }), 0.6);
    this.darkMat = res.mat(new THREE.MeshStandardMaterial({ color: new THREE.Color('#2b3038'), roughness: 0.5 }), 0.6);
    const hw = (t: number) => profile([[0, 0.06], [0.08, 0.12], [0.25, 0.148], [0.5, 0.155], [0.75, 0.148], [0.92, 0.12], [1, 0.06]], t);
    const rocker = (t: number) => 0.04 * Math.pow(2 * t - 1, 4);
    const top = (t: number) => KB_DECK + rocker(t);
    const bottom = (t: number) => -0.012 + rocker(t);
    this.decalGeo = res.geo(mergeDecals(deckDecal(-KB_HALF, KB_HALF, hw, top, 0.8, 0.99), deckDecal(-KB_HALF, KB_HALF, hw, top, 0.01, 0.2)));
    this.hull = this.buildBoard(hw, top, bottom);
    this.hullGlow = res.glowHull(this.hull);
  }

  create(boatId: string, highlighted: boolean): BoatVisual {
    const hull = (highlighted ? this.hullGlow : this.hull).clone();
    const visual = new BoatVisual(this.vessel, hull, highlighted, KB_LABEL_Y, 0.12);
    const decalMat = this.res.styleOwned(identityMaterial(boatId), 0.6);
    const board = new THREE.Group();
    visual.body.remove(hull);
    board.add(hull, new THREE.Mesh(this.decalGeo, decalMat));
    visual.body.add(board);

    // The rider's design: one texture per design, shared by every rider flying it.
    const design = boardDesign(boatId, 'kite');
    const canopyTex = this.res.sharedTexture(design.key, () => makeKiteDesignTexture(design));
    const canopyMat = this.res.styleOwned(designMaterial(canopyTex, 0.55), 0.4);
    const kite = new THREE.Group();
    // An inflatable kite: leading-edge tube, struts and a short bridle. A foil kite
    // (komorowy): a ram-air canopy of cells, no tubes, a bridle of many lines.
    const inflatable = [
      new THREE.Mesh(this.tubeGeo, design.tube === KITE_TUBE_LIGHT ? this.tubeLightMat : this.tubeMat),
      new THREE.LineSegments(this.bridleGeo, this.lineMat),
    ];
    const foil = [new THREE.LineSegments(this.cellGeo, this.lineMat), new THREE.LineSegments(this.foilBridleGeo, this.lineMat)];
    for (const part of foil) {
      part.visible = false;
    }
    kite.add(new THREE.Mesh(this.canopyGeo, canopyMat), new THREE.Mesh(this.tipGeo, canopyMat), ...inflatable, ...foil);
    const lines = makeLines(this.lineMat);
    const rider = new Rider(this.rider, true);
    const bar: BarParts = {
      left: new THREE.Mesh(this.rider.limbGeo, this.redMat),
      right: new THREE.Mesh(this.rider.limbGeo, this.whiteMat),
      leftFloat: new THREE.Mesh(this.rider.limbGeo, this.redMat),
      rightFloat: new THREE.Mesh(this.rider.limbGeo, this.whiteMat),
      centreLine: new THREE.Mesh(this.rider.limbGeo, this.darkMat),
      loop: new THREE.Mesh(this.loopGeo, this.redMat),
    };
    visual.rig.add(rider.group, bar.left, bar.right, bar.leftFloat, bar.rightFloat, bar.centreLine, bar.loop);
    visual.group.add(kite, lines);
    const spray = new PlaningSpray(this.sprayKit, KB_SPRAY, (hashId(boatId) % 100) * 0.37);
    const jump = new JumpFx(this.sprayKit, KB_LENGTH * BOAT_SCALE * 1.2);
    visual.group.add(spray.group, jump.group);
    const seed = (hashId(boatId) % 1000) * 0.00628;
    visual.driver = new KiteDriver(this, visual, kite, canopyMat, decalMat, lines, bar, rider, board, spray, jump, seed, design, inflatable, foil);
    return visual;
  }

  /** A boat no longer flies `design` (its shared texture is freed once nobody does). */
  releaseDesign(design: BoardDesign): void {
    this.res.releaseShared(design.key);
  }

  update(d: KiteDriver, p: RigParams): void {
    const swimming = p.sunk || p.capsized;
    const walking = p.walking && !swimming;
    // New servers say when the kite lies in the water; older ones only had the
    // anchor and the dropped main.
    const rigDown = p.rigDown ?? (p.anchored || p.mainDown);
    const down = swimming || rigDown || !p.kiteUp;
    const zenith = p.kiteZenith || (p.kiteElevation !== null && p.kiteElevation >= KITE_ZENITH_DEG);
    const powered = !down && !zenith && !p.mainLuff && !walking;
    d.air = approach(d.air, down ? 0 : 1, p.dt * KITE_DROP_RATE);
    d.power = approach(d.power, powered ? clamp(p.mainSheet, 0.35, 1) : 0, p.dt * KITE_POWER_RATE);
    const air = d.air;
    const power = d.power * air;
    const L = leewardSide(p);
    const windDeg = p.windLocal * RAD2DEG;

    // Kite position (boat frame, world units): on the wind window — a quarter
    // sphere downwind of the rider, radius = the lines — at the server's
    // azimuth / elevation. The direction to it is smoothed on the sphere (not
    // the two angles), so it glides straight over the zenith. In the water it
    // lies where it fell, at the end of its lines (the server brings it down
    // to the surface there). Older servers: course-led with a figure eight,
    // down in the water just ahead of the board.
    const up = this.vKite;
    // Azimuth of the kite on the window seen from above (boat frame, rad).
    let phi: number;
    const dx = Math.cos(p.windLocal);
    const dz = Math.sin(p.windLocal);
    let kitePos: THREE.Vector3;
    if (p.kiteAngle !== null) {
      const elev = clamp(p.kiteElevation ?? estimateKiteElevationDeg(p.kiteAngle, zenith ? 1 : 0), 0, 90);
      const off = kiteOffset(windDeg, 0, 1, 0, this.kOff, p.kiteAngle, elev);
      const target = this.vTmp.set(off.x, Math.sin(elev * DEG), off.y);
      if (!d.tracked) {
        d.dir.copy(target);
        d.tracked = true;
      } else {
        const prev = this.vPrevDir.copy(d.dir);
        d.dir.lerp(target, smoothingFactor(KITE_TRACK_RATE, p.dt));
        if (d.dir.lengthSq() < 1e-6) {
          d.dir.copy(target);
        }
        d.dir.normalize();
        // Never faster than a kite flies: over a gap it glides along the sphere.
        const angle = Math.acos(clamp(prev.dot(d.dir), -1, 1));
        const most = KITE_MAX_GLIDE * p.dt;
        if (angle > most && angle > 1e-6) {
          const across = this.vAcross.copy(d.dir).addScaledVector(prev, -prev.dot(d.dir)).normalize();
          d.dir.copy(prev).multiplyScalar(Math.cos(most)).addScaledVector(across, Math.sin(most));
        }
      }
      d.dir.normalize();
      up.copy(d.dir).multiplyScalar(KITE_LINE_LENGTH);
      up.y = Math.max(up.y, KITE_DOWN_LIFT * KITE_ARC_R * (1 - Math.cos(KITE_ARC_HALF)) * (1 - air));
      phi = Math.hypot(d.dir.x, d.dir.z) > 0.02 ? Math.atan2(d.dir.z, d.dir.x) : d.prevPhi;
      kitePos = up;
      // The leading edge where the server says (eased as a vector, see KiteDriver.nose).
      const nv = kiteNoseVector(p.kiteAngle, elev, p.kiteHeading ?? parkedKiteHeading(p.kiteAngle, elev), this.nv);
      const noseTarget = this.vNoseTarget.set(nv.d * dx - nv.r * dz, nv.u, nv.d * dz + nv.r * dx);
      if (!d.noseTracked) {
        d.nose.copy(noseTarget);
        d.noseTracked = true;
      } else {
        d.nose.lerp(noseTarget, smoothingFactor(KITE_HEADING_RATE, p.dt));
        if (d.nose.lengthSq() < 1e-6) {
          d.nose.copy(noseTarget);
        }
      }
      d.nose.normalize();
    } else {
      d.tracked = false;
      const arg = p.t * KITE_SWEEP_RATE + d.seed;
      const sweep = Math.sin(arg) * power;
      const reach = KITE_LINE_LENGTH * (0.88 + 0.12 * power);
      const off = kiteOffset(windDeg, 0, reach, sweep, this.kOff);
      const elev = KITE_ELEVATION + 0.08 * (1 - power) + KITE_EIGHT_RISE * power * Math.sin(2 * arg);
      up.set(off.x, reach * Math.tan(elev), off.y);
      phi = Math.atan2(off.y, off.x);
      const downPos = this.vDown.set(KITE_DOWN_AHEAD, KITE_ARC_R * (1 - Math.cos(KITE_ARC_HALF)) * 0.55, L * KITE_DOWN_LEE);
      kitePos = up.lerp(downPos, 1 - air);
      // No heading from the server: the leading edge leads the way it crosses the window.
      if (p.dt > 0) {
        let dPhi = phi - d.prevPhi;
        dPhi -= Math.round(dPhi / (2 * Math.PI)) * 2 * Math.PI;
        d.turn += (clamp(dPhi / p.dt, -3, 3) - d.turn) * smoothingFactor(KITE_TURN_RATE, p.dt);
      }
      const sideways = clamp(d.turn * 1.2, -1.5, 1.5);
      d.nose.set(-Math.sin(sideways) * dz, Math.cos(sideways), Math.sin(sideways) * dx);
      d.noseTracked = false;
    }
    d.prevPhi = phi;
    d.steer += (clamp(p.kiteSteer, -1, 1) - d.steer) * smoothingFactor(KITE_STEER_RATE, p.dt);

    // Rider, harness and bar (board space), aimed at the kite.
    this.poseRider(d, p, swimming, walking, air, power, phi, kitePos);

    // Canopy basis: +Y radial along the lines (belly toward the rider), the
    // nose (-Z, the leading edge) pointing where the server says. In the water
    // the kite lies like a dome, its leading edge toward the rider.
    const barC = this.toBoatFrame(this.vTmp.copy(this.vBarC), d);
    const y = this.vY.copy(kitePos).sub(barC).normalize().multiplyScalar(air);
    y.y += 1 - air;
    y.normalize();
    const nose = this.vNose.copy(d.nose);
    if (air < 1) {
      const lie = this.vLie.set(-kitePos.x, 0, -kitePos.z);
      if (lie.lengthSq() > 1e-6) {
        nose.lerp(lie.normalize(), 1 - air);
      }
    }
    nose.addScaledVector(y, -nose.dot(y));
    if (nose.lengthSq() < 1e-8) {
      nose.set(-dx, 0, -dz).addScaledVector(y, dx * y.x + dz * y.z); // edge-on: into the wind
    }
    nose.normalize();
    const z = this.vZ.copy(nose).negate();
    const x = this.vX.crossVectors(y, z);
    this.basis.makeBasis(x, y, z);
    d.kite.position.copy(kitePos);
    // The size: the model is the 9 m2 reference kite; the span grows with the square root of the area.
    d.kite.scale.setScalar(clamp(Math.sqrt((p.gearSize > 0 ? p.gearSize : KITE_REF_AREA) / KITE_REF_AREA), 0.5, 1.8));
    for (const part of d.inflatable) {
      part.visible = !p.gearFoil;
    }
    for (const part of d.foil) {
      part.visible = p.gearFoil;
    }
    d.kite.quaternion.setFromRotationMatrix(this.basis);
    d.visual.focus.copy(kitePos);
    d.visual.focusActive = air > 0.5 && !walking;

    // Four lines, straight to the rider in the air, slack when the kite falls:
    // front (power) lines from the bridle to the bar centre, back (steering)
    // lines from the wingtips to the bar ends — the kite's +X tip is the
    // rider's left (red) end.
    const sag = 0.02 + (1 - air) * 0.7;
    const k = d.kite;
    const fa = this.toBoatFrame(this.vA.copy(this.vBarC).addScaledVector(this.vRight, 0.008), d);
    const fb = this.toBoatFrame(this.vB.copy(this.vBarC).addScaledVector(this.vRight, -0.008), d);
    writeLine(d.lines, 0, this.kitePoint(k, this.junctionL, this.vHandA), fb, sag, p.t);
    writeLine(d.lines, 1, this.kitePoint(k, this.junctionR, this.vHandA), fa, sag, p.t + 0.4);
    writeLine(d.lines, 2, this.kitePoint(k, this.tipL, this.vHandA), this.toBoatFrame(this.vA.copy(this.vLeft), d), sag, p.t + 0.9);
    writeLine(d.lines, 3, this.kitePoint(k, this.tipR, this.vHandA), this.toBoatFrame(this.vA.copy(this.vRightEnd), d), sag, p.t + 1.3);
    (d.lines.geometry.attributes['position'] as THREE.BufferAttribute).needsUpdate = true;
    // Walking to or from the beach the kite, lines and bar are packed away: only the board is carried.
    const packed = walking && p.stowed;
    d.kite.visible = !packed;
    d.lines.visible = !packed;
    d.bar.left.visible = !packed;
    d.bar.right.visible = !packed;
    d.bar.leftFloat.visible = !packed;
    d.bar.rightFloat.visible = !packed;
    d.spray.update(p.planing && !down && !swimming && !p.airborne && !walking, Math.max(power, p.edge), p.t, p.dt);
    d.jump.update(p.lift, p.landing, p.richFx, p.dt);
  }

  // Rider leaning back against the pull of the lines (more with the kite's
  // power and the heel, upright when it is overhead), the board on its heel
  // edge, harness hooked in, relaxed arms on the bar; on foot carrying the
  // board with the bar in one hand; treading water when swimming.
  private poseRider(
    d: KiteDriver,
    p: RigParams,
    swimming: boolean,
    walking: boolean,
    air: number,
    power: number,
    phi: number,
    kitePos: THREE.Vector3,
  ): void {
    const fa = this.vFootA;
    const fb = this.vFootB;
    const hip = this.vHip;
    const sc = this.vShoulders;
    const riding = !walking && !swimming;
    // The pull on the rider: the level part of the direction to the kite, so
    // the lean fades out (instead of flipping round) as the kite goes overhead.
    const dist = kitePos.length();
    const pullX = dist > 1e-3 ? kitePos.x / dist : 0;
    const pullZ = dist > 1e-3 ? kitePos.z / dist : 0;
    const amount = riding ? clamp(0.25 + 0.4 * power + Math.min(0.3, Math.abs(p.heelRad) * 0.6), 0.2, 0.95) * (0.4 + 0.6 * air) : 0;
    const leanK = smoothingFactor(KITE_LEAN_RATE, p.dt);
    d.leanX += (pullX * amount - d.leanX) * leanK;
    d.leanZ += (pullZ * amount - d.leanZ) * leanK;
    const lean = Math.hypot(d.leanX, d.leanZ);
    const ux = lean > 1e-3 ? d.leanX / lean : Math.cos(phi);
    const uz = lean > 1e-3 ? d.leanZ / lean : Math.sin(phi);
    const u = this.vU.set(ux, 0, uz);
    let y0 = 0;
    carryBoard(d.board, 0, false);
    if (walking) {
      y0 = walkPose(this.walk, p);
      carryBoard(d.board, y0, true);
      fa.copy(this.walk.footA);
      fb.copy(this.walk.footB);
      hip.copy(this.walk.hip);
      sc.copy(this.walk.shoulders);
    } else if (swimming) {
      const w = -leewardSide(p);
      fa.set(0.1, -0.5, w * 0.36);
      fb.set(-0.1, -0.5, w * 0.36);
      hip.set(0, -0.26, w * 0.34);
      sc.set(0, 0.02, w * 0.3);
    } else {
      fa.set(KB_HALF * 0.46, KB_DECK, 0);
      fb.set(-KB_HALF * 0.46, KB_DECK, 0);
      const legLean = lean * 0.7;
      const leg = LEG * 0.94; // knees a little bent
      hip.set(-ux * leg * Math.sin(legLean), KB_DECK + leg * Math.cos(legLean), -uz * leg * Math.sin(legLean));
      sc.set(hip.x - ux * TORSO * Math.sin(lean), hip.y + TORSO * Math.cos(lean), hip.z - uz * TORSO * Math.sin(lean));
      // Edging: the rail away from the kite digs in, harder with the pull and the edge tension.
      const edge = (0.1 + 0.16 * clamp(p.edge, 0, 1) + 0.1 * power) * air;
      d.board.rotation.x = -edge * clamp(d.leanZ / 0.25, -1, 1);
    }

    // Line direction (board space) from the bar toward the kite. The harness
    // hook sits in front of the hip, on the side the kite pulls from.
    const toward = this.vToward.copy(u).multiplyScalar(clamp(lean / 0.15, 0.25, 1));
    const hook = d.rider.hook(this.vHook, hip, sc, toward);
    const barC = this.vBarC;
    if (walking) {
      barC.set(0.16, y0 + LEG * 0.95, -0.12);
    } else {
      barC.copy(hook).addScaledVector(u, BAR_REACH).addScaledVector(UP, 0.06);
    }
    const dir = this.vDir.copy(kitePos).sub(this.toBoatFrame(this.vTmp.copy(barC), d));
    this.qInv.copy(d.visual.body.quaternion).invert();
    dir.applyQuaternion(this.qInv).normalize();
    if (riding) {
      barC.copy(hook).addScaledVector(dir, BAR_REACH);
    }
    // The bar's axis (the rider's right): level and square to the lines, so the
    // rider faces the kite; with the kite overhead he faces downwind. Eased, so
    // a kite crossing the zenith turns him round instead of flipping him.
    const face = this.vFace.set(-Math.sin(p.windLocal), 0, Math.cos(p.windLocal)).applyQuaternion(this.qInv);
    const target = this.vRight.crossVectors(dir, UP);
    const level = target.length();
    if (level > 1e-3) {
      target.multiplyScalar(1 / level);
    } else {
      target.copy(face);
    }
    target.lerp(face, smooth(0.75, 0.97, dir.y));
    if (target.lengthSq() < 1e-4) {
      target.copy(face);
    }
    target.normalize();
    const right = d.right;
    if (!d.rightSet) {
      right.copy(target);
      d.rightSet = true;
    } else {
      right.lerp(target, smoothingFactor(KITE_FACE_RATE, p.dt));
      if (right.lengthSq() < 1e-4) {
        right.copy(target);
      }
      right.normalize();
    }
    this.vRight.copy(right);
    const steer = d.steer;
    const left = this.vLeft.copy(barC).addScaledVector(right, -BAR_HALF).addScaledVector(dir, steer * BAR_PULL);
    const rightEnd = this.vRightEnd.copy(barC).addScaledVector(right, BAR_HALF).addScaledVector(dir, -steer * BAR_PULL);
    const sh = this.shaper;
    const bar = d.bar;
    sh.alignY(bar.left, left, barC, BAR_R);
    sh.alignY(bar.right, barC, rightEnd, BAR_R);
    sh.alignY(bar.leftFloat, left, this.vA.copy(left).addScaledVector(dir, 0.07), BAR_R * 1.6);
    sh.alignY(bar.rightFloat, rightEnd, this.vA.copy(rightEnd).addScaledVector(dir, 0.07), BAR_R * 1.6);
    const looped = riding;
    bar.centreLine.visible = looped;
    bar.loop.visible = looped;
    if (looped) {
      // Chicken loop on the harness hook, the depower line running up through the bar.
      sh.alignY(bar.centreLine, hook, this.vA.copy(barC).addScaledVector(dir, 0.09), 0.005);
      bar.loop.position.copy(hook).addScaledVector(dir, 0.025);
      bar.loop.scale.setScalar(0.028);
      bar.loop.quaternion.setFromUnitVectors(UP, dir);
    }

    // Heelside the rider faces the kite, back to the wind; riding switch
    // (toeside, M) he turns his back to it: his right is then the bar's left.
    const sw = riding && p.switchStance;
    const body = this.vBody.copy(right);
    if (sw) {
      body.negate();
    }
    // Hands on the bar (right hand = +axis); on foot one hand carries the board.
    const handR = this.vHandA.copy(barC).lerp(sw ? left : rightEnd, 0.5);
    const handL = this.vHandB.copy(barC).lerp(sw ? rightEnd : left, 0.5);
    if (walking) {
      handL.set(0.0, y0 + LEG * 0.92 + 0.05, 0.12);
      if (p.stowed) {
        handR.set(0.02, y0 + LEG * 0.62, -0.12); // no bar to hold: the free hand hangs
      }
    }
    // The leading foot is on the side the body turns to the nose: right side
    // forward = right foot forward, so the legs never cross on either tack.
    if (riding) {
      if (body.x > 0.2) {
        d.legsSwapped = false;
      } else if (body.x < -0.2) {
        d.legsSwapped = true;
      }
    }
    const swap = riding && d.legsSwapped;
    d.rider.pose(sh, swap ? fb : fa, swap ? fa : fb, hip, sc, walking ? this.walk.axis : body, handR, handL);
  }

  // Kite-space point -> boat frame (via the kite group's current pose).
  private kitePoint(kite: THREE.Group, local: THREE.Vector3, out: THREE.Vector3): THREE.Vector3 {
    return out.copy(local).multiply(kite.scale).applyQuaternion(kite.quaternion).add(kite.position);
  }

  // Board space (model units, heeled body) -> the boat's un-heeled frame (world units).
  private toBoatFrame(v: THREE.Vector3, d: KiteDriver): THREE.Vector3 {
    return v.multiplyScalar(BOAT_SCALE).applyQuaternion(d.visual.body.quaternion).add(d.visual.body.position);
  }

  private buildBoard(hw: (t: number) => number, top: (t: number) => number, bottom: (t: number) => number): THREE.Group {
    const res = this.res;
    const grp = new THREE.Group();
    const boardMat = res.mat(new THREE.MeshStandardMaterial({ color: new THREE.Color('#f2f4f5'), roughness: 0.35 }), 0.8);
    grp.add(new THREE.Mesh(res.geo(loftBoard(-KB_HALF, KB_HALF, hw, top, bottom, 22, 14)), boardMat));
    const padMat = res.mat(new THREE.MeshStandardMaterial({ color: new THREE.Color('#2f343b'), roughness: 0.9 }), 0.2);
    const padGeo = res.geo(new THREE.BoxGeometry(0.15, 0.012, 0.2));
    const strapGeo = res.geo(new THREE.TorusGeometry(0.05, 0.012, 4, 8, Math.PI).rotateY(Math.PI / 2));
    for (const s of [1, -1]) {
      const pad = new THREE.Mesh(padGeo, padMat);
      pad.position.set(s * KB_HALF * 0.46, KB_DECK + 0.004, 0);
      grp.add(pad);
      const strap = new THREE.Mesh(strapGeo, padMat);
      strap.position.set(s * KB_HALF * 0.46, KB_DECK + 0.006, 0);
      grp.add(strap);
    }
    const finMat = res.mat(new THREE.MeshStandardMaterial({ color: new THREE.Color('#2b3038'), roughness: 0.4 }), 0.6);
    const finGeo = new THREE.BoxGeometry(0.06, 0.05, 0.01);
    finGeo.translate(0, -0.025, 0);
    const fg = res.geo(finGeo);
    for (const sx of [1, -1]) {
      for (const sz of [1, -1]) {
        const fin = new THREE.Mesh(fg, finMat);
        fin.position.set(sx * (KB_HALF - 0.06), -0.01, sz * 0.1);
        grp.add(fin);
      }
    }
    return grp;
  }
}

// ---- kite geometry --------------------------------------------------------------------

/** Span coordinate (-1 left tip .. 1 right tip) of span station i. */
function spanAt(i: number): number {
  return (i / KITE_SPAN_SEG) * 2 - 1;
}

/** 0 at a strut or a wingtip, 1 half way between them: where the canopy billows and the trailing edge is cut back. */
function bayBulge(s: number): number {
  const f = clamp(((s + 1) / 2) * KITE_SPAN_SEG, 0, KITE_SPAN_SEG);
  for (let b = 0; b < KITE_BAYS.length - 1; b++) {
    if (f <= KITE_BAYS[b + 1]) {
      return Math.max(0, Math.sin((Math.PI * (f - KITE_BAYS[b])) / (KITE_BAYS[b + 1] - KITE_BAYS[b])));
    }
  }
  return 0;
}

/** Chord at span s: widest in the middle, tapering to squared-off wingtips. */
function chordAt(s: number): number {
  return KITE_CHORD * (1 - KITE_TIP_TAPER * Math.pow(Math.abs(s), 1.7));
}

/**
 * Point on the canopy (kite space): span s -1..1 along the arc, chord c 0
 * (leading edge) .. 1 (trailing edge). The leading edge is swept back toward
 * the tips; the profile is cambered away from the rider, billows between the
 * struts and is trimmed with its trailing edge toward him.
 */
function canopyPoint(s: number, c: number, out: THREE.Vector3): THREE.Vector3 {
  const th = s * KITE_ARC_HALF;
  const nx = Math.sin(th);
  const ny = Math.cos(th);
  const chord = chordAt(s);
  const bay = bayBulge(s);
  const z = KITE_SWEEP * KITE_CHORD * s * s + c * chord * (1 - KITE_SCALLOP * bay * c * c);
  const off = KITE_CAMBER * chord * Math.sin(Math.PI * Math.pow(c, 0.7)) + KITE_BILLOW * bay * Math.sin(Math.PI * c) - KITE_AOA * c * chord;
  return out.set(KITE_ARC_R * nx + nx * off, KITE_ARC_R * (ny - 1) + ny * off, z);
}

// Canopy panels over the given span-station ranges; UV u across the whole span, v leading -> trailing edge.
function buildCanopy(ranges: readonly (readonly [number, number])[]): THREE.BufferGeometry {
  const pos: number[] = [];
  const uv: number[] = [];
  const idx: number[] = [];
  const p = new THREE.Vector3();
  const w = KITE_CHORD_SEG + 1;
  for (const [from, to] of ranges) {
    const base = pos.length / 3;
    for (let i = from; i <= to; i++) {
      const s = spanAt(i);
      for (let j = 0; j <= KITE_CHORD_SEG; j++) {
        const c = j / KITE_CHORD_SEG;
        canopyPoint(s, c, p);
        pos.push(p.x, p.y, p.z);
        uv.push((s + 1) / 2, c);
      }
    }
    for (let i = 0; i < to - from; i++) {
      for (let j = 0; j < KITE_CHORD_SEG; j++) {
        const a = base + i * w + j;
        idx.push(a, a + w, a + 1, a + 1, a + w, a + w + 1);
      }
    }
  }
  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  geo.setAttribute('uv', new THREE.Float32BufferAttribute(uv, 2));
  geo.setIndex(idx);
  geo.computeVertexNormals();
  return geo;
}

// Inflated tubes in one geometry: the fat leading edge (thickest in the
// middle), the five struts running back over the canopy and a thin batten
// closing each squared-off wingtip, each tapering toward its end.
function buildTubes(): THREE.BufferGeometry {
  const pos: number[] = [];
  const nrm: number[] = [];
  const idx: number[] = [];
  const pts: THREE.Vector3[] = [];
  const radii: number[] = [];
  const refs: THREE.Vector3[] = [];
  const radial = (s: number) => new THREE.Vector3(Math.sin(s * KITE_ARC_HALF), Math.cos(s * KITE_ARC_HALF), 0);
  const n = 40;
  for (let i = 0; i <= n; i++) {
    const s = (i / n) * 2 - 1;
    pts.push(canopyPoint(s, 0, new THREE.Vector3()));
    radii.push(KITE_LE_R * (1 - 0.66 * Math.pow(Math.abs(s), 1.6)));
    refs.push(radial(s));
  }
  addTube(pts, radii, refs, pos, nrm, idx);
  const chordwise = (s: number, c0: number, c1: number, r0: number, r1: number, lift: number) => {
    pts.length = 0;
    radii.length = 0;
    refs.length = 0;
    const ref = radial(s);
    for (let j = 0; j <= 8; j++) {
      const f = j / 8;
      pts.push(canopyPoint(s, c0 + (c1 - c0) * f, new THREE.Vector3()).addScaledVector(ref, lift));
      radii.push(r0 + (r1 - r0) * f);
      refs.push(ref);
    }
    addTube(pts, radii, refs, pos, nrm, idx);
  };
  for (const i of KITE_STRUTS) {
    chordwise(spanAt(i), 0.03, 0.94, KITE_STRUT_R, KITE_STRUT_R * 0.4, KITE_STRUT_R * 0.6);
  }
  for (const s of [-1, 1]) {
    chordwise(s, 0, 1, 0.008, 0.006, 0);
  }
  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  geo.setAttribute('normal', new THREE.Float32BufferAttribute(nrm, 3));
  geo.setIndex(idx);
  return geo;
}

function addTube(pts: THREE.Vector3[], radii: number[], refs: THREE.Vector3[], pos: number[], nrm: number[], idx: number[]): void {
  const base = pos.length / 3;
  const t = new THREE.Vector3();
  const nv = new THREE.Vector3();
  const bv = new THREE.Vector3();
  const dir = new THREE.Vector3();
  for (let i = 0; i < pts.length; i++) {
    t.copy(pts[Math.min(pts.length - 1, i + 1)]).sub(pts[Math.max(0, i - 1)]).normalize();
    nv.copy(refs[i]).addScaledVector(t, -refs[i].dot(t)).normalize();
    bv.crossVectors(t, nv);
    for (let k = 0; k < TUBE_SIDES; k++) {
      const a = (k / TUBE_SIDES) * Math.PI * 2;
      dir.copy(nv).multiplyScalar(Math.cos(a)).addScaledVector(bv, Math.sin(a));
      pos.push(pts[i].x + dir.x * radii[i], pts[i].y + dir.y * radii[i], pts[i].z + dir.z * radii[i]);
      nrm.push(dir.x, dir.y, dir.z);
    }
  }
  for (let i = 0; i < pts.length - 1; i++) {
    for (let k = 0; k < TUBE_SIDES; k++) {
      const a = base + i * TUBE_SIDES + k;
      const b = base + i * TUBE_SIDES + ((k + 1) % TUBE_SIDES);
      idx.push(a, a + TUBE_SIDES, b, b, a + TUBE_SIDES, b + TUBE_SIDES);
    }
  }
}

// Front bridle (kite space), per side: the two inner leading-edge points meet
// at a pulley, which joins the outer one at the junction the front line ties to.
function buildBridle(jl: THREE.Vector3, jr: THREE.Vector3): THREE.BufferGeometry {
  const pos: number[] = [];
  const a = new THREE.Vector3();
  const b = new THREE.Vector3();
  const c = new THREE.Vector3();
  const pulley = new THREE.Vector3();
  const seg = (p: THREE.Vector3, q: THREE.Vector3) => pos.push(p.x, p.y, p.z, q.x, q.y, q.z);
  for (const [sign, j] of [[1, jl], [-1, jr]] as const) {
    canopyPoint(sign * BRIDLE_ATTACH[0], 0, a);
    canopyPoint(sign * BRIDLE_ATTACH[1], 0, b);
    canopyPoint(sign * BRIDLE_ATTACH[2], 0, c);
    pulley.copy(a).add(b).multiplyScalar(0.5).lerp(j, 0.5);
    seg(a, pulley);
    seg(b, pulley);
    seg(pulley, j);
    seg(c, j);
  }
  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  return geo;
}

// Foil kite: the seams between its cells, rib after rib from the open front to the trailing edge.
function buildCells(): THREE.BufferGeometry {
  const pos: number[] = [];
  const a = new THREE.Vector3();
  const b = new THREE.Vector3();
  for (let i = 0; i < FOIL_RIBS; i++) {
    const s = -0.96 + (1.92 * i) / (FOIL_RIBS - 1);
    for (let k = 0; k < 6; k++) {
      canopyPoint(s, 0.02 + 0.16 * k, a);
      canopyPoint(s, 0.02 + 0.16 * (k + 1), b);
      pos.push(a.x, a.y, a.z, b.x, b.y, b.z);
    }
  }
  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  return geo;
}

// Foil kite bridle: many lines from the ribs (front and mid-chord) to the two junctions the front lines tie to.
function buildFoilBridle(jl: THREE.Vector3, jr: THREE.Vector3): THREE.BufferGeometry {
  const pos: number[] = [];
  const p = new THREE.Vector3();
  for (const [sign, j] of [[1, jl], [-1, jr]] as const) {
    for (let i = 0; i < 7; i++) {
      for (const c of [0.05, 0.5]) {
        canopyPoint(sign * (0.08 + 0.13 * i), c, p);
        pos.push(p.x, p.y, p.z, j.x, j.y, j.z);
      }
    }
  }
  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  return geo;
}

// Four lines as one LineSegments (LINE_POINTS points each), rewritten per frame.
function makeLines(mat: THREE.Material): THREE.LineSegments {
  const geo = new THREE.BufferGeometry();
  const attr = new THREE.BufferAttribute(new Float32Array(4 * (LINE_POINTS - 1) * 2 * 3), 3);
  attr.setUsage(THREE.DynamicDrawUsage);
  geo.setAttribute('position', attr);
  const lines = new THREE.LineSegments(geo, mat);
  lines.frustumCulled = false;
  return lines;
}

// Line `n` from a to b, sagging by `sag` mid-span (never below the water).
function writeLine(lines: THREE.LineSegments, n: number, a: THREE.Vector3, b: THREE.Vector3, sag: number, t: number): void {
  const arr = (lines.geometry.attributes['position'] as THREE.BufferAttribute).array as Float32Array;
  const wob = 1 + 0.15 * Math.sin(t * 0.8);
  let o = n * (LINE_POINTS - 1) * 6;
  let px = a.x;
  let py = Math.max(-0.02, a.y);
  let pz = a.z;
  for (let k = 1; k < LINE_POINTS; k++) {
    const f = k / (LINE_POINTS - 1);
    const x = a.x + (b.x - a.x) * f;
    const y = Math.max(-0.02, a.y + (b.y - a.y) * f - sag * wob * Math.sin(Math.PI * f));
    const z = a.z + (b.z - a.z) * f;
    arr[o++] = px;
    arr[o++] = py;
    arr[o++] = pz;
    arr[o++] = x;
    arr[o++] = y;
    arr[o++] = z;
    px = x;
    py = y;
    pz = z;
  }
}

// Canopy print: the rider's design (board-designs: palette round the identity
// colour, colour blocking or fades, wingtip panels on this canopy's own
// seams), then the cloth's construction over it: seams along the struts and
// half way down the chord, a reinforced trailing edge. u across the span
// (canvas left -> right), v leading -> trailing edge (canvas bottom -> top).
// Shared by every rider flying the design.
function makeKiteDesignTexture(design: BoardDesign): THREE.CanvasTexture {
  const { width: W, height: H } = DESIGN_CANVAS.kite;
  return designTexture(W, H, (ctx) => {
    const X = (u: number) => u * W;
    const Y = (v: number) => (1 - v) * H;
    paintDesign(ctx, design, KITE_DESIGN_BAYS);
    ctx.strokeStyle = 'rgba(14, 18, 24, 0.4)';
    ctx.lineWidth = 1.5;
    for (const i of KITE_STRUTS) {
      const x = X(i / KITE_SPAN_SEG);
      ctx.beginPath();
      ctx.moveTo(x, 0);
      ctx.lineTo(x, H);
      ctx.stroke();
    }
    ctx.strokeStyle = 'rgba(14, 18, 24, 0.16)';
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.moveTo(0, Y(0.52));
    ctx.lineTo(W, Y(0.52));
    ctx.stroke();
    ctx.fillStyle = 'rgba(14, 18, 24, 0.5)';
    ctx.fillRect(0, Y(1), W, Y(0.94) - Y(1));
  });
}
