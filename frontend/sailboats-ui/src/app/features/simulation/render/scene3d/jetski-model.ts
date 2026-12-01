import * as THREE from 'three';
import { clamp, hashId, smoothingFactor } from '../../shared/sim-math';
import { VESSELS } from '../../vessels/vessel-catalog';
import { Rider, RiderKit, TORSO, smooth } from './board-models';
import { BoatVisual, RigParams, VesselDriver, vesselModelLength } from './boat-visual';
import { gunwaleCurve, loftHull, makeHullPaintTexture } from './hull-loft';
import { ModelResources } from './model-resources';
import { PlaningSpray, SprayKit, SprayLayout } from './planing-spray';
import { SailShaper, profile } from './sail-shaper';
import { BOAT_SCALE } from './scene-types';
import { VesselKit, identityMaterial } from './vessel-parts';

// Hull (model units: +X bow, +Y up, +Z starboard), sized from the catalogue.
const LENGTH = vesselModelLength('jetski');
const X_BOW = LENGTH * 0.53;
const X_STERN = X_BOW - LENGTH;
const HALF_BEAM = (LENGTH * VESSELS.jetski.beam) / VESSELS.jetski.length / 2;
const xAt = (t: number) => X_STERN + LENGTH * t;
const tAt = (x: number) => (x - X_STERN) / LENGTH;

/** Half beam along the hull (t = 0 stern .. 1 bow): full aft, a fine pointed bow. */
const halfBeam = (t: number) =>
  HALF_BEAM * profile([[0, 0.86], [0.2, 0.97], [0.45, 1], [0.68, 0.9], [0.84, 0.62], [0.94, 0.3], [1, 0.03]], t);
/** Bond line (rub rail): rising to an upturned bow. */
const railY = (t: number) => 0.1 + 0.02 * t + 0.085 * t * t * t;
/** Keel line of the deep-V bottom: runs flat aft, sweeps up to the stem. */
const keelY = (t: number) => -0.085 + 0.27 * Math.pow(smooth(0.5, 1, t), 1.6);
/** Top deck above the rail on the centreline: boarding platform, saddle, console, hood. */
const humpY = (t: number) =>
  profile([[0, 0], [0.03, 0.012], [0.11, 0.014], [0.16, 0.085], [0.22, 0.137], [0.52, 0.16], [0.6, 0.21], [0.67, 0.205], [0.77, 0.16], [0.89, 0.085], [1, 0.012]], t);
/** How wide the raised part is (share of the half beam): a narrow saddle, a full-width hood. */
const humpWidth = (t: number) => profile([[0, 0.9], [0.11, 0.9], [0.17, 0.5], [0.22, 0.44], [0.52, 0.46], [0.62, 0.74], [0.8, 0.9], [1, 0.95]], t);
/** Foot wells either side of the saddle, a little below the rail. */
const wellY = (t: number) => profile([[0, 0], [0.14, -0.004], [0.24, -0.035], [0.55, -0.035], [0.66, 0], [1, 0]], t);

/** Height of the top deck at station t, `c` = 0 on the centreline .. 1 at the rail. */
function deckHeight(t: number, c: number): number {
  const w = humpWidth(t);
  const well = wellY(t);
  const rel = well + (humpY(t) - well) * (1 - smooth(w * 0.72, w + 0.04, c));
  return railY(t) + rel * (1 - smooth(0.9, 1, c));
}

// Rider and controls (model units).
const HIP_X = -0.13;
const SEAT_Y = deckHeight(tAt(HIP_X), 0);
const BAR_X = 0.24;
const BAR_Y = deckHeight(tAt(BAR_X), 0) + 0.075;
/** Steering column raked back toward the rider (rad), grips half-width and sweep. */
const COLUMN_RAKE = 0.3;
const GRIP_Z = 0.14;
const GRIP_BACK = 0.025;
const BAR_TURN = 0.55; // rad at full lock
const NOZZLE_TURN = 0.4;
/**
 * The shared board rider is sized for standing on a 2.4 m board; seated on the
 * jet ski he is drawn a little smaller, so the craft keeps close to a real
 * PWC's proportions (a hull about three times the rider's seated height).
 */
const RIDER_SCALE = 0.86;
/** Seated pose (craft space): torso length and forward crouch, thigh reach to the knees, feet in the wells. */
const SEAT_TORSO = TORSO * RIDER_SCALE;
const CROUCH = 0.4; // rad forward of upright
const KNEE_X = HIP_X + 0.17;
const KNEE_Z = 0.11;
const FOOT_X = HIP_X + 0.19;
const FOOT_Z = 0.14;
/** Life vest over the torso (share of the torso from the hip) and the helmet over the head. */
const VEST_FROM = 0.26;
const VEST_TO = 0.98;
const VEST_R = 0.076;
const HELMET_R = 0.064;

/** Trim pivot: the hull rotates bow-up about a point under the saddle's back. */
const TRIM_PIVOT_X = X_STERN * 0.5;
const TRIM_RATE = 3.5; // 1/s
const STEER_RATE = 9;
const LEAN_RATE = 5;
const PLUME_RATE = 4;
/** Speed (world units / s) at which the bow rides highest, climbing onto the plane. */
const HUMP_SPEED = 1.7;
const FAST_SPEED = 6;

/** Rooster tail (world units): stations along the arc, three vertices across. */
const PLUME_STATIONS = 10;
const PLUME_X = X_STERN * BOAT_SCALE - 0.015;

const LABEL_Y = 0.66;
const SPRAY: SprayLayout = {
  x: 0.1 * BOAT_SCALE,
  halfBeam: HALF_BEAM * BOAT_SCALE * 0.92,
  length: 0.44,
  height: 0.15,
  reach: 0.3,
  tailX: 0,
  tailLength: 0,
  tailHeight: 0,
};

class JetSkiDriver implements VesselDriver {
  /** Smoothed bow-up trim (rad), ride height (model units), handlebar lock -1..1, rider lean (rad). */
  pitch = 0;
  heave = 0;
  steer = 0;
  lean = 0;
  /** Smoothed rooster tail 0..1. */
  plume = 0;

  constructor(
    private readonly kit: JetSkiKit,
    readonly visual: BoatVisual,
    readonly trim: THREE.Group,
    readonly craft: THREE.Group,
    readonly bar: THREE.Group,
    readonly nozzle: THREE.Group,
    /** The rider and his kit, scaled by RIDER_SCALE inside the craft. */
    readonly riderRoot: THREE.Group,
    readonly rider: Rider,
    readonly shinA: THREE.Mesh,
    readonly shinB: THREE.Mesh,
    readonly vest: THREE.Mesh,
    readonly helmet: THREE.Mesh,
    readonly deckMat: THREE.Material,
    readonly plumeMesh: THREE.Mesh,
    readonly spray: PlaningSpray,
    readonly seed: number,
  ) {}

  update(p: RigParams): void {
    this.kit.update(this, p);
  }

  dispose(): void {
    this.deckMat.dispose();
    this.plumeMesh.geometry.dispose();
  }
}

/**
 * Jet ski: a sit-down personal watercraft about 3.3 m long. Deep-V planing
 * hull (white topsides over a dark bottom) with a pointed, upturned bow, a
 * rubber rub rail and sponsons; a sculpted top deck in one piece — boarding
 * platform, long saddle with foot wells, console and hood — painted in the
 * boat's identity colour (hood, the rails and a stripe down each side of the
 * hull) with a dark saddle and mats; handlebars on a raked column and the
 * steering nozzle at the stern, both turning with the helm. A seated rider in
 * a life vest and helmet holds the grips, knees bent, and leans into the turn.
 * Under way the bow lifts as the hull climbs onto the plane, a rooster tail
 * grows with the throttle and spray flies off the chines. The navigation
 * lights ride on the deck (they pitch with the hull).
 */
export class JetSkiKit implements VesselKit {
  readonly hull: THREE.Group;
  readonly hullGlow: THREE.Group;
  private readonly riderKit: RiderKit;
  private readonly deckGeo: THREE.BufferGeometry;
  private readonly stripeGeo: THREE.BufferGeometry;
  private readonly deckTex: THREE.Texture;
  private readonly deckRough: THREE.Texture;
  private readonly columnGeo: THREE.BufferGeometry;
  private readonly barGeo: THREE.BufferGeometry;
  private readonly gripGeo: THREE.BufferGeometry;
  private readonly nozzleGeo: THREE.BufferGeometry;
  private readonly darkMat: THREE.Material;
  private readonly metalMat: THREE.Material;
  private readonly vestMat: THREE.Material;
  private readonly helmetMat: THREE.Material;

  // Scratch (no allocation per frame).
  private readonly vFootA = new THREE.Vector3();
  private readonly vFootB = new THREE.Vector3();
  private readonly vKneeA = new THREE.Vector3();
  private readonly vKneeB = new THREE.Vector3();
  private readonly vHip = new THREE.Vector3();
  private readonly vShoulders = new THREE.Vector3();
  private readonly vHandA = new THREE.Vector3();
  private readonly vHandB = new THREE.Vector3();
  /** Every joint above, for the frame changes. */
  private readonly joints = [this.vFootA, this.vFootB, this.vKneeA, this.vKneeB, this.vHip, this.vShoulders, this.vHandA, this.vHandB];
  private readonly vAxis = new THREE.Vector3(0, 0, 1);
  private readonly vUp = new THREE.Vector3();
  private readonly vA = new THREE.Vector3();
  private readonly vB = new THREE.Vector3();
  private readonly qBodyInv = new THREE.Quaternion();
  private readonly qTrimInv = new THREE.Quaternion();

  constructor(
    private readonly res: ModelResources,
    private readonly shaper: SailShaper,
    private readonly sprayKit: SprayKit,
  ) {
    this.riderKit = new RiderKit(res);
    this.darkMat = res.mat(new THREE.MeshStandardMaterial({ color: new THREE.Color('#1b1f24'), roughness: 0.6 }), 0.5);
    this.metalMat = res.mat(new THREE.MeshStandardMaterial({ color: new THREE.Color('#9aa3ab'), roughness: 0.35, metalness: 0.6 }), 0.9);
    this.vestMat = res.mat(new THREE.MeshStandardMaterial({ color: new THREE.Color('#f08a24'), roughness: 0.7 }), 0.3);
    this.helmetMat = res.mat(new THREE.MeshStandardMaterial({ color: new THREE.Color('#eef1f3'), roughness: 0.3 }), 0.8);
    this.deckGeo = res.geo(buildDeck());
    this.stripeGeo = res.geo(buildSideStripes());
    this.deckTex = res.tex(makeDeckTexture(DECK_COLOUR, true));
    this.deckRough = res.tex(makeDeckTexture(DECK_ROUGHNESS, false));
    this.columnGeo = res.geo(new THREE.CylinderGeometry(0.03, 0.04, 0.09, 8).translate(0, -0.045, 0));
    this.barGeo = res.geo(new THREE.CylinderGeometry(0.011, 0.011, GRIP_Z * 2 + 0.05, 6).rotateX(Math.PI / 2));
    this.gripGeo = res.geo(new THREE.CylinderGeometry(0.017, 0.017, 0.075, 7).rotateX(Math.PI / 2));
    // The nozzle reaches aft (-X) from its pivot on the transom.
    this.nozzleGeo = res.geo(new THREE.CylinderGeometry(0.034, 0.046, 0.09, 10).rotateZ(Math.PI / 2).translate(-0.04, 0, 0));
    this.hull = this.buildHull();
    this.hullGlow = res.glowHull(this.hull);
  }

  create(boatId: string, highlighted: boolean): BoatVisual {
    const hull = (highlighted ? this.hullGlow : this.hull).clone();
    const visual = new BoatVisual('jetski', hull, highlighted, LABEL_Y, 1);
    // Everything that rides the hull sits in `craft`, inside `trim`, which
    // pitches bow-up about a point aft of the saddle.
    const trim = new THREE.Group();
    trim.position.set(TRIM_PIVOT_X, 0, 0);
    const craft = new THREE.Group();
    craft.position.set(-TRIM_PIVOT_X, 0, 0);
    trim.add(craft);
    visual.body.remove(hull);
    visual.body.add(trim);

    const deckMat = this.res.styleOwned(identityMaterial(boatId), 0.75);
    deckMat.map = this.deckTex;
    deckMat.roughnessMap = this.deckRough;
    deckMat.roughness = 1;
    const deck = new THREE.Mesh(this.deckGeo, deckMat);
    // The side stripes sample a plain (identity-coloured) patch of the deck paint.
    const stripes = new THREE.Mesh(this.stripeGeo, deckMat);

    // Handlebars: a raked column carrying the bar and its grips.
    const column = new THREE.Group();
    column.position.set(BAR_X, BAR_Y, 0);
    column.rotation.z = COLUMN_RAKE;
    const bar = new THREE.Group();
    bar.add(new THREE.Mesh(this.columnGeo, this.darkMat), new THREE.Mesh(this.barGeo, this.metalMat));
    for (const s of [1, -1]) {
      const grip = new THREE.Mesh(this.gripGeo, this.darkMat);
      grip.position.set(-GRIP_BACK, 0, s * GRIP_Z);
      bar.add(grip);
    }
    column.add(bar);

    const nozzle = new THREE.Group();
    nozzle.position.set(X_STERN + 0.01, -0.012, 0);
    nozzle.add(new THREE.Mesh(this.nozzleGeo, this.metalMat));

    const rider = new Rider(this.riderKit);
    const shinA = new THREE.Mesh(this.riderKit.limbGeo, this.riderKit.suitMat);
    const shinB = new THREE.Mesh(this.riderKit.limbGeo, this.riderKit.suitMat);
    const vest = new THREE.Mesh(this.riderKit.torsoGeo, this.vestMat);
    const helmet = new THREE.Mesh(this.riderKit.headGeo, this.helmetMat);
    const riderRoot = new THREE.Group();
    riderRoot.scale.setScalar(RIDER_SCALE);
    riderRoot.add(rider.group, shinA, shinB, vest, helmet);
    craft.add(hull, deck, stripes, column, nozzle, riderRoot);
    // Lights on the deck, pitching with it (the factory adds them here).
    visual.lightMount = craft;

    const plumeMesh = new THREE.Mesh(buildPlume(), this.sprayKit.material);
    plumeMesh.position.set(PLUME_X, 0.01, 0);
    plumeMesh.frustumCulled = false; // reshaped every frame
    plumeMesh.renderOrder = 3;
    plumeMesh.userData['noShadow'] = true;
    plumeMesh.visible = false;
    const seed = (hashId(boatId) % 100) * 0.37;
    const spray = new PlaningSpray(this.sprayKit, SPRAY, seed);
    visual.group.add(spray.group, plumeMesh);
    visual.driver = new JetSkiDriver(this, visual, trim, craft, bar, nozzle, riderRoot, rider, shinA, shinB, vest, helmet, deckMat, plumeMesh, spray, seed);
    return visual;
  }

  update(d: JetSkiDriver, p: RigParams): void {
    const afloat = !p.sunk && !p.capsized;
    const running = afloat && !p.anchored;
    const throttle = running ? clamp(p.throttle, -1, 1) : 0;
    const ahead = Math.max(0, throttle);
    const speed = afloat ? Math.max(0, p.speed) : 0;
    const fast = clamp(speed / FAST_SPEED, 0, 1);

    // Trim: the bow climbs while the hull gets over its hump, settles a little
    // once planing; a short chop slap at speed, the stern lifting when going astern.
    const hump = Math.sin(Math.PI * clamp(speed / (2 * HUMP_SPEED), 0, 1));
    const pitchTarget = afloat
      ? 0.02 + 0.13 * hump * (0.35 + 0.65 * ahead) + (p.planing ? 0.045 : 0) - 0.035 * Math.max(0, -throttle)
      : 0;
    const k = smoothingFactor(TRIM_RATE, p.dt);
    d.pitch += (pitchTarget - d.pitch) * k;
    d.heave += ((p.planing && afloat ? 0.03 : 0) - d.heave) * k;
    const bob = fast * (0.012 * Math.sin(p.t * 9.3 + d.seed) + 0.007 * Math.sin(p.t * 15.1 + d.seed * 2));
    d.trim.rotation.z = d.pitch + bob;
    d.trim.position.y = d.heave + fast * 0.006 * Math.sin(p.t * 11.7 + d.seed);

    // Helm: handlebars (the starboard grip comes back in a turn to starboard) and the nozzle.
    d.steer += ((afloat ? clamp(p.rudder, -1, 1) : 0) - d.steer) * smoothingFactor(STEER_RATE, p.dt);
    d.bar.rotation.y = -d.steer * BAR_TURN;
    d.nozzle.rotation.y = d.steer * NOZZLE_TURN;

    this.poseRider(d, p, afloat, fast);

    // Rooster tail from the nozzle (forward throttle only) and spray off the chines.
    const plumeTarget = ahead > 0.05 ? (0.25 + 0.75 * ahead) * (0.4 + 0.6 * fast) : 0;
    d.plume += (plumeTarget - d.plume) * smoothingFactor(PLUME_RATE, p.dt);
    shapePlume(d.plumeMesh, d.plume, p.t + d.seed);
    d.plumeMesh.rotation.y = d.steer * 0.25;
    d.spray.update(p.planing && running, fast, p.t, p.dt);
  }

  // Seated on the saddle, crouched a little toward the bars, knees bent with
  // the feet in the wells, hands on the grips, leaning into the turn; swimming
  // next to the hull when it has gone over. Joints are worked out in craft
  // space, then handed to the (scaled) rider root.
  private poseRider(d: JetSkiDriver, p: RigParams, afloat: boolean, fast: number): void {
    const fa = this.vFootA;
    const fb = this.vFootB;
    const ka = this.vKneeA;
    const kb = this.vKneeB;
    const hip = this.vHip;
    const sc = this.vShoulders;
    const ha = this.vHandA;
    const hb = this.vHandB;
    const leanTarget = afloat ? clamp(p.heelRad * 0.5 + d.steer * 0.08, -0.35, 0.35) : 0;
    d.lean += (leanTarget - d.lean) * smoothingFactor(LEAN_RATE, p.dt);
    if (afloat) {
      const lean = d.lean;
      hip.set(HIP_X, SEAT_Y + 0.035, lean * 0.12);
      ka.set(KNEE_X, SEAT_Y + 0.04, KNEE_Z + lean * 0.05);
      kb.set(KNEE_X, SEAT_Y + 0.04, -KNEE_Z + lean * 0.05);
      const footY = deckHeight(tAt(FOOT_X), FOOT_Z / halfBeam(tAt(FOOT_X))) + 0.012;
      fa.set(FOOT_X, footY, FOOT_Z);
      fb.set(FOOT_X, footY, -FOOT_Z);
      // Crouched toward the bars, a little further forward at speed; the upper body leans furthest into the turn.
      const crouch = CROUCH + 0.12 * fast;
      const upright = SEAT_TORSO * Math.cos(crouch);
      sc.set(hip.x + SEAT_TORSO * Math.sin(crouch), hip.y + upright * Math.cos(lean), hip.z + upright * Math.sin(lean));
      this.grip(ha, 1, d.bar.rotation.y);
      this.grip(hb, -1, d.bar.rotation.y);
    } else {
      // Boat frame (un-heeled, model units): treading water beside the hull, on the side away from its list.
      const w = p.heelRad >= 0 ? -1 : 1;
      fa.set(0.08, -0.5, w * 0.5);
      fb.set(-0.1, -0.5, w * 0.5);
      hip.set(0, -0.26, w * 0.48);
      sc.set(0, 0.02, w * 0.44);
      ha.set(0.12, -0.02, w * 0.3);
      hb.set(-0.1, -0.02, w * 0.3);
      ka.copy(fa).lerp(hip, 0.5);
      kb.copy(fb).lerp(hip, 0.5);
      this.qBodyInv.copy(d.visual.body.quaternion).invert();
      this.qTrimInv.copy(d.trim.quaternion).invert();
      for (const v of this.joints) {
        v.applyQuaternion(this.qBodyInv).sub(d.trim.position).applyQuaternion(this.qTrimInv).sub(d.craft.position);
      }
    }
    // Craft space -> the rider root's (scaled) space.
    const inv = 1 / RIDER_SCALE;
    for (const v of this.joints) {
      v.multiplyScalar(inv);
    }
    // Thighs via the rider's legs (knee to hip), shins added from foot to knee.
    const sh = this.shaper;
    d.rider.pose(sh, ka, kb, hip, sc, this.vAxis, ha, hb);
    sh.alignY(d.shinA, fa, ka, 0.03);
    sh.alignY(d.shinB, fb, kb, 0.03);
    // Life vest over the torso, helmet over the head (as the rider places it).
    sh.alignY(d.vest, this.vA.copy(hip).lerp(sc, VEST_FROM), this.vB.copy(hip).lerp(sc, VEST_TO), VEST_R);
    const up = this.vUp.copy(sc).sub(hip).normalize();
    d.helmet.position.copy(sc).addScaledVector(up, 0.103);
    d.helmet.scale.setScalar(HELMET_R);
  }

  // A grip in craft space: bar-local point turned by the bar, then by the raked column.
  private grip(out: THREE.Vector3, side: number, barYaw: number): void {
    const gx = -GRIP_BACK;
    const gz = side * GRIP_Z;
    const x1 = gx * Math.cos(barYaw) + gz * Math.sin(barYaw);
    const z1 = -gx * Math.sin(barYaw) + gz * Math.cos(barYaw);
    out.set(BAR_X + x1 * Math.cos(COLUMN_RAKE), BAR_Y + x1 * Math.sin(COLUMN_RAKE), z1);
  }

  private buildHull(): THREE.Group {
    const res = this.res;
    const grp = new THREE.Group();
    const paintMin = -0.09;
    const paintMax = 0.21;
    const lofted = loftHull(
      { xStern: X_STERN, xBow: X_BOW, stations: 22, sectionPoints: 13, halfBeam, deckY: railY, bottomY: keelY, fullness: 1.35 },
      paintMin,
      paintMax,
    );
    const frac = (y: number) => (y - paintMin) / (paintMax - paintMin);
    // Dark anti-fouling bottom up to the chine, a thin boot stripe, white topsides.
    const paint = res.tex(makeHullPaintTexture([[0, '#262b31'], [frac(0.012), '#0e1114'], [frac(0.03), '#f3f5f6']]));
    const hullMat = res.mat(new THREE.MeshStandardMaterial({ color: 0xffffff, map: paint, roughness: 0.28, side: THREE.DoubleSide }), 0.9);
    grp.add(new THREE.Mesh(res.geo(lofted.shell), hullMat));

    // Rub rail round the bond line.
    const rubber = res.mat(new THREE.MeshStandardMaterial({ color: new THREE.Color('#14171a'), roughness: 0.8 }), 0.3);
    const last = lofted.rings[0].length - 1;
    for (const side of [0, last]) {
      grp.add(new THREE.Mesh(res.geo(new THREE.TubeGeometry(gunwaleCurve(lofted.rings, side, 0), 30, 0.012, 5, false)), rubber));
    }
    // Sponsons low on the quarters and the ride plate under the nozzle.
    const sponsonGeo = res.geo(new THREE.BoxGeometry(0.2, 0.026, 0.03));
    for (const s of [1, -1]) {
      const sponson = new THREE.Mesh(sponsonGeo, this.darkMat);
      sponson.position.set(X_STERN + 0.14, 0.02, s * halfBeam(0.12) * 0.97);
      grp.add(sponson);
    }
    const plate = new THREE.Mesh(res.geo(new THREE.BoxGeometry(0.12, 0.008, 0.16)), this.metalMat);
    plate.position.set(X_STERN + 0.04, -0.07, 0);
    grp.add(plate);
    // Low smoked visor on the console, ahead of the bars, raked back over the dash.
    const screen = new THREE.Mesh(res.geo(new THREE.BoxGeometry(0.008, 0.05, 0.16)), this.darkMat);
    screen.position.set(BAR_X + 0.07, deckHeight(tAt(BAR_X + 0.07), 0) + 0.012, 0);
    screen.rotation.z = 0.95;
    grp.add(screen);
    return grp;
  }
}

// ---- geometry -------------------------------------------------------------------------

const DECK_STATIONS = 30;
const DECK_ACROSS = 23;

// The top deck as one sheet from rail to rail: u along the hull (stern 0 .. bow 1), v across (starboard 0 .. port 1).
function buildDeck(): THREE.BufferGeometry {
  const pos: number[] = [];
  const uv: number[] = [];
  for (let i = 0; i < DECK_STATIONS; i++) {
    const t = i / (DECK_STATIONS - 1);
    const hb = halfBeam(t);
    for (let j = 0; j < DECK_ACROSS; j++) {
      const s = j / (DECK_ACROSS - 1);
      const cz = Math.cos(Math.PI * s);
      pos.push(xAt(t), deckHeight(t, Math.abs(cz)), hb * cz);
      uv.push(t, s);
    }
  }
  const idx: number[] = [];
  for (let i = 0; i < DECK_STATIONS - 1; i++) {
    for (let j = 0; j < DECK_ACROSS - 1; j++) {
      const a = i * DECK_ACROSS + j;
      const b = a + DECK_ACROSS;
      idx.push(a, b, a + 1, a + 1, b, b + 1);
    }
  }
  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  geo.setAttribute('uv', new THREE.Float32BufferAttribute(uv, 2));
  geo.setIndex(idx);
  geo.computeVertexNormals();
  return geo;
}

/** Side stripes: from the quarter to the bow flare, just under the rub rail, broad aft and sweeping up to a point. */
const STRIPE_FROM = 0.05;
const STRIPE_TO = 0.84;
const STRIPE_STATIONS = 18;
/** A plain patch of the deck paint (identity colour, no artwork) the stripes sample. */
const STRIPE_UV: readonly [number, number] = [0.97, 0.5];

// A ribbon along each side of the hull shell, on the same section curve as the
// lofted hull (section parameter s: 0 at the rail, 0.5 at the keel), pushed
// out a hair so it never z-fights with the topsides.
function buildSideStripes(): THREE.BufferGeometry {
  const pos: number[] = [];
  const uv: number[] = [];
  const idx: number[] = [];
  const section = (t: number, s: number, side: number, out: number[]) => {
    const dy = railY(t);
    const by = keelY(t);
    out.push(xAt(t), dy - (dy - by) * Math.pow(Math.sin(Math.PI * s), 1.35), side * halfBeam(t) * Math.cos(Math.PI * s) * 1.012);
  };
  for (const side of [1, -1]) {
    const base = pos.length / 3;
    for (let i = 0; i <= STRIPE_STATIONS; i++) {
      const f = i / STRIPE_STATIONS;
      const t = STRIPE_FROM + (STRIPE_TO - STRIPE_FROM) * f;
      // Top edge just under the rail; the lower edge rises toward the bow and meets it.
      const top = 0.045;
      const bottom = top + 0.085 * (1 - Math.pow(f, 2.2)) + 0.004;
      section(t, top, side, pos);
      section(t, bottom, side, pos);
      uv.push(STRIPE_UV[0], STRIPE_UV[1], STRIPE_UV[0], STRIPE_UV[1]);
    }
    for (let i = 0; i < STRIPE_STATIONS; i++) {
      const a = base + i * 2;
      if (side > 0) {
        idx.push(a, a + 1, a + 2, a + 2, a + 1, a + 3);
      } else {
        idx.push(a, a + 2, a + 1, a + 2, a + 3, a + 1);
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

// Rooster tail: three vertices (port edge, crest, starboard edge) per station, reshaped every frame.
function buildPlume(): THREE.BufferGeometry {
  const n = PLUME_STATIONS + 1;
  const geo = new THREE.BufferGeometry();
  const posAttr = new THREE.BufferAttribute(new Float32Array(n * 3 * 3), 3);
  posAttr.setUsage(THREE.DynamicDrawUsage);
  geo.setAttribute('position', posAttr);
  const uv = new Float32Array(n * 3 * 2);
  const nrm = new Float32Array(n * 3 * 3);
  for (let i = 0; i < n; i++) {
    // Dense along the crest (v = 0), breaking into droplets toward the edges; the texture fades at both ends.
    const u = 0.16 + 0.8 * (i / PLUME_STATIONS);
    for (let k = 0; k < 3; k++) {
      uv[(i * 3 + k) * 2] = u;
      uv[(i * 3 + k) * 2 + 1] = k === 1 ? 0.02 : 0.78;
      nrm[(i * 3 + k) * 3 + 1] = 1; // lit from above like the other spray
    }
  }
  geo.setAttribute('uv', new THREE.BufferAttribute(uv, 2));
  geo.setAttribute('normal', new THREE.BufferAttribute(nrm, 3));
  const idx: number[] = [];
  for (let i = 0; i < PLUME_STATIONS; i++) {
    const a = i * 3;
    const b = a + 3;
    idx.push(a, b, a + 1, a + 1, b, b + 1, a + 1, b + 1, a + 2, a + 2, b + 1, b + 2);
  }
  geo.setIndex(idx);
  return geo;
}

// An arc of water thrown up and aft (-X) from the nozzle: longer and higher with `amount` (0..1), flickering.
function shapePlume(mesh: THREE.Mesh, amount: number, t: number): void {
  mesh.visible = amount > 0.03;
  if (!mesh.visible) {
    return;
  }
  const attr = mesh.geometry.attributes['position'] as THREE.BufferAttribute;
  const arr = attr.array as Float32Array;
  const flick = 1 + 0.1 * Math.sin(t * 19) + 0.05 * Math.sin(t * 31);
  // At full throttle about 5 m long, 1.5 m high and a metre or so wide where it falls back.
  const length = 0.3 + 0.75 * amount;
  const height = (0.05 + 0.27 * amount) * flick;
  const spread = 0.03 + 0.08 * amount;
  for (let i = 0; i <= PLUME_STATIONS; i++) {
    const s = i / PLUME_STATIONS;
    const crest = height * Math.sin(Math.PI * Math.pow(s, 0.72));
    const half = 0.02 + spread * s;
    const x = -s * length;
    const o = i * 9;
    arr[o] = x;
    arr[o + 1] = crest * 0.45;
    arr[o + 2] = -half;
    arr[o + 3] = x;
    arr[o + 4] = crest;
    arr[o + 5] = 0;
    arr[o + 6] = x;
    arr[o + 7] = crest * 0.45;
    arr[o + 8] = half;
  }
  attr.needsUpdate = true;
}

/** Deck regions in one palette: paint (multiplied by the identity colour) and roughness (grey = 0..1). */
interface DeckPalette {
  paint: string;
  platform: string;
  wells: string;
  saddle: string;
  stitch: string;
  dash: string;
  trim: string;
}

const DECK_COLOUR: DeckPalette = {
  paint: '#ffffff',
  platform: '#3a4047',
  wells: '#30353b',
  saddle: '#1d2024',
  stitch: 'rgba(255, 255, 255, 0.12)',
  dash: '#1d2126',
  trim: '#14171b',
};
/** Glossy gelcoat on the hood and rails, matt vinyl saddle, rough grip mats. */
const DECK_ROUGHNESS: DeckPalette = {
  paint: '#4d4d4d',
  platform: '#f2f2f2',
  wells: '#f2f2f2',
  saddle: '#c4c4c4',
  stitch: 'rgba(255, 255, 255, 0.2)',
  dash: '#a0a0a0',
  trim: '#5a5a5a',
};

// Top-deck paint, multiplied by the identity colour: the hood and a stripe
// along each rail stay in that colour (white here); saddle, foot-well mats and
// the boarding platform are dark. The same layout in grey makes the roughness
// map. u = stern -> bow (canvas left -> right), v across.
function makeDeckTexture(pal: DeckPalette, srgb: boolean): THREE.CanvasTexture {
  const W = 256;
  const H = 128;
  const c = document.createElement('canvas');
  c.width = W;
  c.height = H;
  const ctx = c.getContext('2d');
  if (ctx) {
    ctx.fillStyle = pal.paint;
    ctx.fillRect(0, 0, W, H);
    const band = (u0: number, u1: number, v0: number, v1: number, colour: string) => {
      ctx.fillStyle = colour;
      ctx.fillRect(u0 * W, v0 * H, (u1 - u0) * W, (v1 - v0) * H);
    };
    // Boarding platform and foot wells: grip mats inside the coloured rails.
    band(0, 0.15, 0.08, 0.92, pal.platform);
    band(0.14, 0.63, 0.08, 0.31, pal.wells);
    band(0.14, 0.63, 0.69, 0.92, pal.wells);
    // Saddle, stitched across.
    band(0.16, 0.58, 0.31, 0.69, pal.saddle);
    ctx.strokeStyle = pal.stitch;
    ctx.lineWidth = 1;
    for (let u = 0.2; u < 0.57; u += 0.045) {
      ctx.beginPath();
      ctx.moveTo(u * W, 0.33 * H);
      ctx.lineTo(u * W, 0.67 * H);
      ctx.stroke();
    }
    // Console: dark dash behind the bars.
    band(0.58, 0.66, 0.36, 0.64, pal.dash);
    // Hood: two dark sweeps and a centre vent on the coloured cowl.
    ctx.fillStyle = pal.trim;
    for (const side of [0.24, 0.76]) {
      ctx.beginPath();
      ctx.moveTo(0.66 * W, (side - 0.035) * H);
      ctx.lineTo(0.9 * W, (0.5 + (side - 0.5) * 0.5 - 0.012) * H);
      ctx.lineTo(0.9 * W, (0.5 + (side - 0.5) * 0.5 + 0.012) * H);
      ctx.lineTo(0.66 * W, (side + 0.035) * H);
      ctx.closePath();
      ctx.fill();
    }
    band(0.72, 0.84, 0.475, 0.525, pal.trim);
  }
  const tex = new THREE.CanvasTexture(c);
  if (srgb) {
    tex.colorSpace = THREE.SRGBColorSpace;
  }
  tex.anisotropy = 4;
  return tex;
}
