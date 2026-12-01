import * as THREE from 'three';
import { clamp, hashId, RAD2DEG, smoothingFactor } from '../../shared/sim-math';
import { KITE_LINE_LENGTH, estimateKiteElevationDeg, kiteOffset } from '../sim-render-utils';
import { DEG, LEG, Rider, RiderKit, TORSO, approach, carryBoard, createWalkJoints, deckDecal, leewardSide, mergeDecals, shortestDeg, walkPose } from './board-models';
import { BoatVisual, RigParams, VesselDriver, vesselModelLength } from './boat-visual';
import { loftBoard } from './hull-loft';
import { ModelResources } from './model-resources';
import { JumpFx, PlaningSpray, SprayKit, SprayLayout } from './planing-spray';
import { SailShaper, profile } from './sail-shaper';
import { BOAT_SCALE } from './scene-types';
import { VesselKit, identityMaterial } from './vessel-parts';

/** Kite falls / relaunches at this rate (fraction of the way per second) — as in 2D. */
const KITE_DROP_RATE = 1.4;
/** Kite power (lean) follows the bar at this rate per second — as in 2D. */
const KITE_POWER_RATE = 0.9;
/** Older servers (no angles): elevation of the kite and its figure-eight sweep. */
const KITE_ELEVATION = 0.6;
const KITE_EIGHT_RISE = 0.1;
const KITE_SWEEP_RATE = 0.9;
/** Server kite angles / heading / bar tilt are followed at these rates (1/s). */
const KITE_TRACK_RATE = 5;
const KITE_HEADING_RATE = 6;
const KITE_STEER_RATE = 8;
const KITE_TURN_RATE = 4;
/** Elevation (deg) from which a kite counts as parked at the zenith. */
const KITE_ZENITH_DEG = 80;

// Inflatable (LEI / bow) kite, kite space, world units: +X span, +Y along the
// lines away from the rider, +Z the chord from the leading edge back.
const KITE_SPAN = 2.5;
/** Half the arc seen from the front (~150 deg in all): wingtips curve down toward the rider. */
const KITE_ARC_HALF = 1.3;
const KITE_ARC_R = KITE_SPAN / (2 * Math.sin(KITE_ARC_HALF));
const KITE_CHORD = 0.66;
const KITE_BILLOW = 0.075;
/** Trailing edge lifted away from the wind (angle of attack), share of the chord. */
const KITE_AOA = 0.22;
const KITE_LE_R = 0.065;
const KITE_STRUT_R = 0.027;
const KITE_STRUTS: readonly number[] = [-0.72, -0.36, 0, 0.36, 0.72];
const KITE_SPAN_SEG = 30;
const KITE_CHORD_SEG = 6;
const TUBE_SIDES = 8;
/** Bridle: leading-edge attachment points per side and the junction the front line ties to. */
const BRIDLE_ATTACH: readonly number[] = [0.16, 0.4, 0.64];
const BRIDLE_JUNCTION = new THREE.Vector3(0.36, -0.7, -0.1);
/** Steering (back) lines tie to the trailing corners of the wingtips. */
const TIP_S = 0.985;
const TIP_C = 0.8;
const LINE_POINTS = 8;
/** Kite lying in the water, ahead of the board and a little to leeward (world units, as in 2D). */
const KITE_DOWN_AHEAD = 1.3;
const KITE_DOWN_LEE = 0.13;

// Bar (model units): half length, how far a pulled end comes in, tube radius.
const BAR_HALF = 0.15;
const BAR_PULL = 0.075;
const BAR_R = 0.013;
const BAR_REACH = 0.26;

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
  /** Smoothed server azimuth / elevation / heading (deg) once the server sends them. */
  tracked = false;
  azimuth = 0;
  elevation = 0;
  heading = 0;
  headingTracked = false;
  steer = 0;
  /** Azimuth seen from above last frame (rad) and the smoothed crossing rate (rad/s). */
  prevPhi = 0;
  turn = 0;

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
 * Kiteboard: a twin-tip (straps, pads, four small fins), a rider in a harness
 * hooked into the chicken loop, hands on the bar (red left end), four lines up
 * to an inflatable LEI kite — strongly arched canopy in the identity colour
 * with a print, a fat leading-edge tube, five struts and a bridle. The kite sits
 * on the wind-window quarter sphere (the shared kiteOffset), its leading edge
 * pointing where the server's `kiteHeading` says; the bar tilts with
 * `kiteSteer`. Older servers: course-led position with a figure eight.
 */
export class KiteKit implements VesselKit {
  readonly hull: THREE.Group;
  readonly hullGlow: THREE.Group;
  private readonly rider: RiderKit;
  private readonly canopyGeo: THREE.BufferGeometry;
  private readonly tubeGeo: THREE.BufferGeometry;
  private readonly bridleGeo: THREE.BufferGeometry;
  private readonly decalGeo: THREE.BufferGeometry;
  private readonly loopGeo: THREE.BufferGeometry;
  private readonly tubeMat: THREE.Material;
  private readonly lineMat: THREE.LineBasicMaterial;
  private readonly redMat: THREE.Material;
  private readonly whiteMat: THREE.Material;
  private readonly darkMat: THREE.Material;
  private readonly canopyTex: THREE.Texture;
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
  private readonly vTUp = new THREE.Vector3();
  private readonly vTRight = new THREE.Vector3();
  private readonly vH = new THREE.Vector3();
  private readonly vTmp = new THREE.Vector3();
  private readonly vDir = new THREE.Vector3();
  private readonly vRight = new THREE.Vector3();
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
  ) {
    this.rider = new RiderKit(res);
    this.canopyTex = res.tex(makeCanopyTexture());
    this.canopyGeo = res.geo(buildCanopy());
    this.tubeGeo = res.geo(buildTubes());
    this.bridleGeo = res.geo(buildBridle(this.junctionL, this.junctionR));
    this.loopGeo = res.geo(new THREE.TorusGeometry(1, 0.28, 5, 10));
    this.tubeMat = res.mat(new THREE.MeshStandardMaterial({ color: new THREE.Color('#d9eef0'), roughness: 0.4 }), 0.7);
    this.lineMat = res.mat(new THREE.LineBasicMaterial({ color: 0x161a20, transparent: true, opacity: 0.8 }));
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
    const visual = new BoatVisual('kite', hull, highlighted, KB_LABEL_Y, 0.12);
    const decalMat = this.res.styleOwned(identityMaterial(boatId), 0.6);
    const board = new THREE.Group();
    visual.body.remove(hull);
    board.add(hull, new THREE.Mesh(this.decalGeo, decalMat));
    visual.body.add(board);

    const canopyMat = this.res.styleOwned(identityMaterial(boatId), 0.4);
    canopyMat.map = this.canopyTex;
    canopyMat.roughness = 0.55;
    const kite = new THREE.Group();
    kite.add(new THREE.Mesh(this.canopyGeo, canopyMat), new THREE.Mesh(this.tubeGeo, this.tubeMat), new THREE.LineSegments(this.bridleGeo, this.lineMat));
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
    visual.driver = new KiteDriver(this, visual, kite, canopyMat, decalMat, lines, bar, rider, board, spray, jump, seed);
    return visual;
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
    // azimuth / elevation (smoothed the short way round), horizontal part from
    // the shared 2D kiteOffset. Older servers: course-led with a figure eight.
    // Down: lying in the water just ahead of the board.
    const up = this.vKite;
    let off: { x: number; y: number };
    // Azimuth of the kite on the window seen from above (boat frame, rad).
    let phi: number;
    if (p.kiteAngle !== null) {
      const targetElev = p.kiteElevation ?? estimateKiteElevationDeg(p.kiteAngle, zenith ? 1 : 0);
      if (!d.tracked) {
        d.azimuth = p.kiteAngle;
        d.elevation = targetElev;
        d.tracked = true;
      } else {
        const k = smoothingFactor(KITE_TRACK_RATE, p.dt);
        d.azimuth += shortestDeg(p.kiteAngle - d.azimuth) * k;
        d.elevation += (targetElev - d.elevation) * k;
      }
      const e = clamp(d.elevation, 0, 90);
      off = kiteOffset(windDeg, 0, KITE_LINE_LENGTH, 0, this.kOff, d.azimuth, e);
      up.set(off.x, KITE_LINE_LENGTH * Math.sin(e * DEG), off.y);
      phi = p.windLocal + clamp(d.azimuth, -90, 90) * DEG;
    } else {
      d.tracked = false;
      const arg = p.t * KITE_SWEEP_RATE + d.seed;
      const sweep = Math.sin(arg) * power;
      const reach = KITE_LINE_LENGTH * (0.88 + 0.12 * power);
      off = kiteOffset(windDeg, 0, reach, sweep, this.kOff);
      const elev = KITE_ELEVATION + 0.08 * (1 - power) + KITE_EIGHT_RISE * power * Math.sin(2 * arg);
      up.set(off.x, reach * Math.tan(elev), off.y);
      phi = Math.atan2(off.y, off.x);
    }
    const downPos = this.vDown.set(KITE_DOWN_AHEAD, KITE_ARC_R * (1 - Math.cos(KITE_ARC_HALF)) * 0.55, L * KITE_DOWN_LEE);
    const kitePos = up.lerp(downPos, 1 - air);

    // How fast the kite crosses the window (rad/s seen from above): without a
    // server heading the leading edge turns into its direction of travel.
    if (p.dt > 0) {
      let dPhi = phi - d.prevPhi;
      dPhi -= Math.round(dPhi / (2 * Math.PI)) * 2 * Math.PI;
      d.turn += (clamp(dPhi / p.dt, -3, 3) - d.turn) * smoothingFactor(KITE_TURN_RATE, p.dt);
    }
    d.prevPhi = phi;
    const headingTarget = p.kiteHeading ?? clamp(d.turn * RAD2DEG * 1.2, -90, 90);
    if (!d.headingTracked) {
      d.heading = headingTarget;
      d.headingTracked = true;
    } else {
      d.heading += shortestDeg(headingTarget - d.heading) * smoothingFactor(KITE_HEADING_RATE, p.dt);
    }
    d.steer += (clamp(p.kiteSteer, -1, 1) - d.steer) * smoothingFactor(KITE_STEER_RATE, p.dt);

    // Rider, harness and bar (board space), aimed at the kite.
    this.poseRider(d, p, swimming, walking, air, power, Math.cos(phi), Math.sin(phi), kitePos);

    // Canopy basis: +Y radial along the lines (tangent to the window sphere,
    // belly toward the rider), the nose (-Z, the leading edge) pointing at
    // `heading` on the window: 0 = up the window (over the zenith: upwind),
    // +90 = to the rider's right. In the water the kite lies like a dome.
    const barC = this.toBoatFrame(this.vTmp.copy(this.vBarC), d);
    const y = this.vY.copy(kitePos).sub(barC).normalize().multiplyScalar(air);
    y.y += 1 - air;
    y.normalize();
    // "Up the window" at the kite: toward the zenith, and past it upwind.
    const H = this.vH.set(Math.cos(phi), 0, Math.sin(phi));
    const sinE = clamp(y.y, -1, 1);
    const cosE = Math.sqrt(Math.max(0, 1 - sinE * sinE));
    const tUp = this.vTUp.copy(H).multiplyScalar(-sinE).addScaledVector(UP, cosE).normalize();
    const tRight = this.vTRight.crossVectors(y, tUp);
    const h = (air > 0.5 ? d.heading : d.heading * air) * DEG;
    const z = this.vZ.copy(tUp).multiplyScalar(-Math.cos(h)).addScaledVector(tRight, -Math.sin(h));
    const x = this.vX.crossVectors(y, z);
    this.basis.makeBasis(x, y, z);
    d.kite.position.copy(kitePos);
    d.kite.quaternion.setFromRotationMatrix(this.basis);
    d.visual.focus.copy(kitePos);
    d.visual.focusActive = air > 0.5 && !walking;

    // Four lines, straight to the rider in the air, slack when the kite falls:
    // front (power) lines from the bridle to the bar centre, back (steering)
    // lines from the wingtips to the bar ends — the kite's +X tip is the
    // rider's left (red) end.
    const sag = 0.025 + (1 - air) * 0.9;
    const k = d.kite;
    const fa = this.toBoatFrame(this.vA.copy(this.vBarC).addScaledVector(this.vRight, 0.008), d);
    const fb = this.toBoatFrame(this.vB.copy(this.vBarC).addScaledVector(this.vRight, -0.008), d);
    writeLine(d.lines, 0, this.kitePoint(k, this.junctionL, this.vHandA), fb, sag, p.t);
    writeLine(d.lines, 1, this.kitePoint(k, this.junctionR, this.vHandA), fa, sag, p.t + 0.4);
    writeLine(d.lines, 2, this.kitePoint(k, this.tipL, this.vHandA), this.toBoatFrame(this.vA.copy(this.vLeft), d), sag, p.t + 0.9);
    writeLine(d.lines, 3, this.kitePoint(k, this.tipR, this.vHandA), this.toBoatFrame(this.vA.copy(this.vRightEnd), d), sag, p.t + 1.3);
    (d.lines.geometry.attributes['position'] as THREE.BufferAttribute).needsUpdate = true;
    d.spray.update(p.planing && !down && !swimming && !p.airborne && !walking, Math.max(power, p.edge), p.t, p.dt);
    d.jump.update(p.lift, p.landing, p.richFx, p.dt);
  }

  // Rider leaning back against the kite (more with its pull and the heel),
  // knees bent, harness hooked in, hands on the bar; on foot carrying the board
  // with the bar in one hand; treading water when swimming.
  private poseRider(
    d: KiteDriver,
    p: RigParams,
    swimming: boolean,
    walking: boolean,
    air: number,
    power: number,
    ux: number,
    uz: number,
    kitePos: THREE.Vector3,
  ): void {
    const fa = this.vFootA;
    const fb = this.vFootB;
    const hip = this.vHip;
    const sc = this.vShoulders;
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
      const lean = clamp(0.2 + 0.32 * power + Math.min(0.45, Math.abs(p.heelRad) * 0.8), 0.15, 0.95) * (0.4 + 0.6 * air);
      const legLean = lean * 0.65;
      const leg = LEG * 0.94; // knees a little bent
      hip.set(-ux * leg * Math.sin(legLean), KB_DECK + leg * Math.cos(legLean), -uz * leg * Math.sin(legLean));
      sc.set(hip.x - ux * TORSO * Math.sin(lean), hip.y + TORSO * Math.cos(lean), hip.z - uz * TORSO * Math.sin(lean));
    }

    // Line direction (board space) from the bar toward the kite, and the bar
    // axis across it (the rider's right looking at the kite).
    const hook = d.rider.hook(this.vHook, hip, sc, u);
    const barC = this.vBarC;
    if (walking) {
      barC.set(0.16, y0 + LEG * 0.95, -0.12);
    } else {
      barC.copy(hook).addScaledVector(u, BAR_REACH).addScaledVector(UP, 0.06);
    }
    const dir = this.vDir.copy(kitePos).sub(this.toBoatFrame(this.vTmp.copy(barC), d));
    this.qInv.copy(d.visual.body.quaternion).invert();
    dir.applyQuaternion(this.qInv).normalize();
    if (!walking && !swimming) {
      barC.copy(hook).addScaledVector(dir, BAR_REACH);
    }
    const right = this.vRight.crossVectors(dir, UP);
    if (right.lengthSq() < 0.01) {
      right.set(-uz, 0, ux);
    }
    right.normalize();
    const steer = d.steer;
    const left = this.vLeft.copy(barC).addScaledVector(right, -BAR_HALF).addScaledVector(dir, steer * BAR_PULL);
    const rightEnd = this.vRightEnd.copy(barC).addScaledVector(right, BAR_HALF).addScaledVector(dir, -steer * BAR_PULL);
    const sh = this.shaper;
    const bar = d.bar;
    sh.alignY(bar.left, left, barC, BAR_R);
    sh.alignY(bar.right, barC, rightEnd, BAR_R);
    sh.alignY(bar.leftFloat, left, this.vA.copy(left).addScaledVector(dir, 0.07), BAR_R * 1.6);
    sh.alignY(bar.rightFloat, rightEnd, this.vA.copy(rightEnd).addScaledVector(dir, 0.07), BAR_R * 1.6);
    const looped = !walking && !swimming;
    bar.centreLine.visible = looped;
    bar.loop.visible = looped;
    if (looped) {
      sh.alignY(bar.centreLine, hook, barC, 0.005);
      bar.loop.position.copy(hook).addScaledVector(dir, 0.025);
      bar.loop.scale.setScalar(0.028);
      bar.loop.quaternion.setFromUnitVectors(UP, dir);
    }

    // Hands on the bar (right hand = +axis); on foot one hand carries the board.
    const handR = this.vHandA.copy(barC).lerp(rightEnd, 0.5);
    const handL = this.vHandB.copy(barC).lerp(left, 0.5);
    if (walking) {
      handL.set(0.0, y0 + LEG * 0.92 + 0.05, 0.12);
    }
    d.rider.pose(sh, fa, fb, hip, sc, walking ? this.walk.axis : right, handR, handL);
  }

  // Kite-space point -> boat frame (via the kite group's current pose).
  private kitePoint(kite: THREE.Group, local: THREE.Vector3, out: THREE.Vector3): THREE.Vector3 {
    return out.copy(local).applyQuaternion(kite.quaternion).add(kite.position);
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

function chordAt(s: number): number {
  // Wide in the middle, rounded off toward the wingtips.
  return KITE_CHORD * (1 - 0.45 * s * s) * (0.25 + 0.75 * Math.sqrt(Math.max(0, 1 - Math.pow(Math.abs(s), 6))));
}

/** Point on the canopy (kite space): span s -1..1 along the arc, chord c 0 (leading edge) .. 1 (trailing edge). */
function canopyPoint(s: number, c: number, out: THREE.Vector3): THREE.Vector3 {
  const th = s * KITE_ARC_HALF;
  const nx = Math.sin(th);
  const ny = Math.cos(th);
  const chord = chordAt(s);
  const off = KITE_BILLOW * Math.sin(Math.PI * c) * (1 - 0.4 * s * s) + KITE_AOA * c * chord;
  return out.set(KITE_ARC_R * nx + nx * off, KITE_ARC_R * (ny - 1) + ny * off, c * chord);
}

// The canopy: a strongly arched sheet; UV u across the span, v leading -> trailing edge.
function buildCanopy(): THREE.BufferGeometry {
  const pos: number[] = [];
  const uv: number[] = [];
  const p = new THREE.Vector3();
  for (let i = 0; i <= KITE_SPAN_SEG; i++) {
    const s = (i / KITE_SPAN_SEG) * 2 - 1;
    for (let j = 0; j <= KITE_CHORD_SEG; j++) {
      const c = j / KITE_CHORD_SEG;
      canopyPoint(s, c, p);
      pos.push(p.x, p.y, p.z);
      uv.push((s + 1) / 2, c);
    }
  }
  const idx: number[] = [];
  const w = KITE_CHORD_SEG + 1;
  for (let i = 0; i < KITE_SPAN_SEG; i++) {
    for (let j = 0; j < KITE_CHORD_SEG; j++) {
      const a = i * w + j;
      idx.push(a, a + w, a + 1, a + 1, a + w, a + w + 1);
    }
  }
  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  geo.setAttribute('uv', new THREE.Float32BufferAttribute(uv, 2));
  geo.setIndex(idx);
  geo.computeVertexNormals();
  return geo;
}

// Inflated tubes in one geometry: the fat leading edge along the front and the
// struts running back over the canopy, each tapering toward its end.
function buildTubes(): THREE.BufferGeometry {
  const pos: number[] = [];
  const nrm: number[] = [];
  const idx: number[] = [];
  const pts: THREE.Vector3[] = [];
  const radii: number[] = [];
  const refs: THREE.Vector3[] = [];
  const n = 40;
  for (let i = 0; i <= n; i++) {
    const s = (i / n) * 2 - 1;
    pts.push(canopyPoint(s, 0, new THREE.Vector3()));
    radii.push(KITE_LE_R * (1 - 0.5 * s * s));
    refs.push(new THREE.Vector3(Math.sin(s * KITE_ARC_HALF), Math.cos(s * KITE_ARC_HALF), 0));
  }
  addTube(pts, radii, refs, pos, nrm, idx);
  for (const s of KITE_STRUTS) {
    pts.length = 0;
    radii.length = 0;
    refs.length = 0;
    const ref = new THREE.Vector3(Math.sin(s * KITE_ARC_HALF), Math.cos(s * KITE_ARC_HALF), 0);
    for (let j = 0; j <= 8; j++) {
      const c = 0.04 + (j / 8) * 0.8;
      pts.push(canopyPoint(s, c, new THREE.Vector3()).addScaledVector(ref, KITE_STRUT_R * 0.5));
      radii.push(KITE_STRUT_R * (1 - 0.55 * (c / 0.84)));
      refs.push(ref);
    }
    addTube(pts, radii, refs, pos, nrm, idx);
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

// Bridle: lines from three leading-edge points per side to the junction the
// front line ties to (kite space).
function buildBridle(jl: THREE.Vector3, jr: THREE.Vector3): THREE.BufferGeometry {
  const pos: number[] = [];
  const p = new THREE.Vector3();
  for (const [sign, j] of [[1, jl], [-1, jr]] as const) {
    for (const s of BRIDLE_ATTACH) {
      canopyPoint(sign * s, 0, p);
      pos.push(p.x, p.y, p.z, j.x, j.y, j.z);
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

// Canopy print (multiplied by the identity colour): panel seams across the
// chord, overlapping swirl arcs, a pale trailing edge. u across the span, v
// leading -> trailing edge.
function makeCanopyTexture(): THREE.CanvasTexture {
  const c = document.createElement('canvas');
  c.width = 512;
  c.height = 128;
  const ctx = c.getContext('2d');
  if (ctx) {
    ctx.fillStyle = '#ffffff';
    ctx.fillRect(0, 0, 512, 128);
    // Print: big overlapping arcs in a darker shade.
    ctx.strokeStyle = 'rgba(30, 40, 50, 0.22)';
    ctx.lineWidth = 7;
    for (let k = 0; k < 9; k++) {
      ctx.beginPath();
      ctx.arc(40 + k * 58, 150, 90 + (k % 3) * 18, Math.PI * 1.1, Math.PI * 1.9);
      ctx.stroke();
    }
    ctx.strokeStyle = 'rgba(255, 255, 255, 0.5)';
    ctx.lineWidth = 3;
    for (let k = 0; k < 9; k++) {
      ctx.beginPath();
      ctx.arc(70 + k * 58, -20, 80 + (k % 2) * 20, Math.PI * 0.15, Math.PI * 0.85);
      ctx.stroke();
    }
    // Panel seams parallel to the chord.
    ctx.strokeStyle = 'rgba(20, 26, 34, 0.35)';
    ctx.lineWidth = 2;
    for (let k = 1; k < 12; k++) {
      const x = (k / 12) * 512;
      ctx.beginPath();
      ctx.moveTo(x, 0);
      ctx.lineTo(x, 128);
      ctx.stroke();
    }
    // Pale trailing edge band.
    ctx.fillStyle = 'rgba(240, 244, 248, 0.9)';
    ctx.fillRect(0, 116, 512, 12);
  }
  const tex = new THREE.CanvasTexture(c);
  tex.anisotropy = 4;
  return tex;
}
