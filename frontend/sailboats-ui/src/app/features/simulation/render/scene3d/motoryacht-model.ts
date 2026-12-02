import * as THREE from 'three';
import { clamp, clamp01, hashId, smoothingFactor } from '../../shared/sim-math';
import { VESSELS } from '../../vessels/vessel-catalog';
import { Rider, RiderKit, TORSO } from './board-models';
import { BoatVisual, RigParams, VesselDriver, vesselModelLength } from './boat-visual';
import { deckGeometry, gunwaleCurve, interiorHalfWidth, loftHull, makeHullPaintTexture } from './hull-loft';
import { ModelResources } from './model-resources';
import { makeSoftDot, makeWashTexture } from './outboard-motor';
import { PlaningSpray, SprayKit, SprayLayout } from './planing-spray';
import { SailShaper, profile } from './sail-shaper';
import { BOAT_SCALE } from './scene-types';
import { VesselKit, identityMaterial, makeBurgeeGeometry } from './vessel-parts';

// ---- hull lines (model units: +X bow, +Y up, +Z starboard), sized from the catalogue ----------
// About 2.86 m per model unit: a 19 m sport yacht, 5 m in the beam.

const LENGTH = vesselModelLength('motoryacht');
const X_BOW = LENGTH * 0.51;
const X_STERN = X_BOW - LENGTH;
const HALF_BEAM = (LENGTH * VESSELS.motoryacht.beam) / VESSELS.motoryacht.length / 2;
/** Section exponent above 1: a deep-V bottom under near-vertical topsides. */
const FULLNESS = 1.5;
const xAt = (t: number) => X_STERN + LENGTH * t;
const tAt = (x: number) => (x - X_STERN) / LENGTH;

/** Half beam along the hull (t = 0 transom .. 1 stem): the full beam carried well aft, a fine entry. */
const halfBeam = (t: number) =>
  HALF_BEAM * profile([[0, 0.9], [0.12, 0.96], [0.38, 1], [0.58, 0.97], [0.75, 0.84], [0.88, 0.58], [0.96, 0.26], [1, 0.02]], t);
/** Sheer: low and level aft, sweeping up to a high bow. */
const deckY = (t: number) => profile([[0, 0.5], [0.3, 0.5], [0.6, 0.53], [0.82, 0.6], [1, 0.7]], t);
/** Keel: a deep forefoot aft of amidships, then a raked stem curving up from the waterline. */
const keelY = (t: number) =>
  t < 0.88 ? profile([[0, -0.3], [0.3, -0.4], [0.62, -0.38], [0.88, -0.12]], t) : -0.12 + 0.62 * Math.pow((t - 0.88) / 0.12, 1.4);

// ---- layout -------------------------------------------------------------------------------

/** Open cockpit and helm deck aft of this station (teak sole), closed foredeck and cabin top ahead. */
const T_OPEN = 0.5;
const X_OPEN = xAt(T_OPEN);
const SOLE_Y = 0.3;
const SIDE_DECK = 0.1;
/** Hardtop: underside 2 m over the sole, from over the cockpit forward onto the windshield. */
const Y_HT = 1.0;
const HT_THICK = 0.04;
const T_HT_AFT = 0.2;
/** Cabin top (coachroof) forward of the helm, under the sunpads. */
const HOUSE_T1 = 0.88;
const HOUSE_STATIONS = 16;
const ROOF_POINTS = 11;
const HOUSE_CAMBER = 0.03;
const houseHalf = (t: number) => Math.max(0.04, halfBeam(t) - 0.16);
const houseRise = (t: number) => profile([[0.5, 0.13], [0.62, 0.125], [0.88, 0.004]], t);
/** Wraparound windshield: from the cabin top (centre well forward, sides back) up to the hardtop's front edge. */
const WS_BOTTOM_X0 = xAt(0.6);
const WS_BOTTOM_XS = X_OPEN;
const WS_BOTTOM_W = 0.68;
const WS_TOP_X0 = xAt(0.535);
const WS_TOP_XS = xAt(0.47);
const WS_TOP_W = 0.66;
const WINDSHIELD_COLUMNS = 18;
/** Radar mast on the hardtop, raked aft. */
const MAST_FOOT = new THREE.Vector3(xAt(0.28), Y_HT + HT_THICK, 0);
const MAST_HEAD = new THREE.Vector3(xAt(0.26), 1.52, 0);
/** Helm station to starboard: the seats, the wheel on the dash, its tilt (top forward) and turn at full lock (rad). */
const SEAT_X = xAt(0.44);
const SEAT_TOP_Y = SOLE_Y + 0.2;
const HELM_Z = 0.3;
const WHEEL_AT = new THREE.Vector3(X_OPEN - 0.07, 0.6, HELM_Z);
const WHEEL_R = 0.065;
const WHEEL_TILT = -0.45;
const WHEEL_TURN = 1.8;
const WHEEL_RATE = 6;
/** The board rider is sized for a 2.4 m board; at the helm of a 19 m yacht he is drawn three quarters that size. */
const RIDER_SCALE = 0.75;
const SEAT_TORSO = TORSO * RIDER_SCALE;

// ---- motion (world units for speeds) -----------------------------------------------------------

/** The hull pitches bow-up about a point aft, where the stern stays down. */
const TRIM_PIVOT_X = X_STERN * 0.55;
const TRIM_RATE = 2.2;
/** Trim (rad): at rest, the most over the hump, extra once planing, stern up going astern. */
const IDLE_TRIM = 0.006;
const HUMP_TRIM = 0.075;
const PLANE_TRIM = 0.028;
const ASTERN_TRIM = 0.02;
/** Rides a little higher on the plane (model units). */
const PLANE_LIFT = 0.035;
/** The hump (as the server's MotorYacht): hardest to push at this speed, this wide (units/s). */
const HUMP_SPEED = 3.6;
const HUMP_WIDTH = 1.6;
const TOP_SPEED = 13.5;
const PLUME_RATE = 3;
const WASH_RATE = 3;
/** Night lights burn above this lamp level (as the navigation lights). */
const LAMPS_MIN = 0.05;

// ---- effects (world units, in the boat's un-heeled frame) --------------------------------------

const STERN_W = X_STERN * BOAT_SCALE;
/** The two surface drives throw their rooster tails from here, either side of the centreline. */
const PROP_Z = 0.36 * BOAT_SCALE;
const PLUME_STATIONS = 10;
const LABEL_Y = (MAST_HEAD.y + 0.45) * BOAT_SCALE;
/** Spray sheets off the chines of the forward third when planing. */
const SPRAY: SprayLayout = {
  x: LENGTH * 0.12 * BOAT_SCALE,
  halfBeam: HALF_BEAM * 0.92 * BOAT_SCALE,
  length: 1.2,
  height: 0.34,
  reach: 0.7,
  tailX: 0,
  tailLength: 0,
  tailHeight: 0,
};

const Y_AXIS = new THREE.Vector3(0, 1, 0);

/**
 * Where the yacht carries its navigation lights, in model units of its
 * pitching deck (`BoatVisual.lightMount`): sidelights on the deck edge abreast
 * the windshield, the stern light on the transom, the steaming light on the
 * front of the radar mast, the all-round anchor light at its top; no rig to
 * hoist an anchor ball in.
 */
export const MOTORYACHT_NAV_MOUNT = {
  side: new THREE.Vector3(xAt(0.72), deckY(0.72) + 0.06, halfBeam(0.72) - 0.03),
  stern: new THREE.Vector3(X_STERN + 0.03, deckY(0) + 0.06, 0),
  masthead: new THREE.Vector3(mastXAt(1.36) + 0.03, 1.36, 0),
  anchor: new THREE.Vector3(MAST_HEAD.x, MAST_HEAD.y + 0.03, 0),
  ball: new THREE.Vector3(MAST_HEAD.x, MAST_HEAD.y, 0),
  ballRadius: 0,
} as const;

/** The radar mast's x at height y (it is raked aft). */
function mastXAt(y: number): number {
  return MAST_FOOT.x + ((MAST_HEAD.x - MAST_FOOT.x) * (y - MAST_FOOT.y)) / (MAST_HEAD.y - MAST_FOOT.y);
}

class MotorYachtDriver implements VesselDriver {
  /** Smoothed bow-up trim (rad), ride height (model units), wheel turn (rad), rooster tails and wash 0..1. */
  pitch = 0;
  heave = 0;
  wheelAngle = 0;
  plume = 0;
  wash = 0;
  /** Where the wash goes: 0 = aft (ahead), 1 = forward under the stern (astern). */
  washForward = 0;

  constructor(
    private readonly kit: MotorYachtKit,
    readonly visual: BoatVisual,
    /** Pitches bow-up about a point aft; `craft` inside it carries the hull and everything aboard. */
    readonly trim: THREE.Group,
    readonly craft: THREE.Group,
    /** The steering wheel (turns with the helm inside its tilted pivot). */
    readonly wheel: THREE.Object3D,
    readonly riderRoot: THREE.Group,
    readonly rider: Rider,
    readonly shinA: THREE.Mesh,
    readonly shinB: THREE.Mesh,
    /** The boat's own: the identity-coloured sheer stripe, the ensign and the rooster tails' geometry. */
    readonly stripeMat: THREE.Material,
    readonly flagMat: THREE.Material,
    readonly plumeMesh: THREE.Mesh,
    readonly washMesh: THREE.Mesh,
    readonly spray: PlaningSpray,
    /** Night: the lit hull windows, courtesy lights aboard, underwater lights at the transom. */
    readonly windowGlow: THREE.Mesh,
    readonly courtesy: readonly THREE.Sprite[],
    readonly underwater: readonly THREE.Mesh[],
    readonly seed: number,
  ) {}

  update(p: RigParams): void {
    this.kit.update(this, p);
  }

  dispose(): void {
    this.stripeMat.dispose();
    this.flagMat.dispose();
    this.plumeMesh.geometry.dispose();
  }
}

/**
 * The luxury sport yacht, about 19 m long: a lofted deep-V planing hull with
 * a fine entry and a raked stem, white topsides over an anthracite boot
 * stripe and bottom, a sheer stripe in the boat's identity colour, long dark
 * hull windows and spray rails; a teak swim platform with the tender garage
 * door and a ladder, an open teak cockpit with a U-sofa and a table, the helm
 * deck under a hardtop with a radar arch, a raked mast with a radar dome and
 * antennas; a glossy dark wraparound windshield on the cabin top, cream sunpads
 * on the foredeck, a stainless bow rail, the anchor in its roller, an ensign
 * astern in the boat's colour, and the skipper seated at the wheel, which
 * turns with the helm.
 *
 * Under way the bow climbs while the hull gets over its hump and settles a
 * little once planing; two rooster tails grow from the surface drives with the
 * throttle and the speed, the props' wash spreads astern (thrown forward under
 * the stern going astern) and spray flies off the chines on the plane. At
 * night the hull windows glow, courtesy lights burn aboard and the transom's
 * underwater lights colour the water. The running lights are the navigation
 * lights, on the pitching deck (`MOTORYACHT_NAV_MOUNT`).
 */
export class MotorYachtKit implements VesselKit {
  readonly hull: THREE.Group;
  readonly hullGlow: THREE.Group;
  private readonly riderKit: RiderKit;
  private readonly stripeGeo: THREE.BufferGeometry;
  private readonly windowGlowGeo: THREE.BufferGeometry;
  private readonly wheelGeo: THREE.BufferGeometry;
  private readonly spokeGeo: THREE.BufferGeometry;
  private readonly flagGeo: THREE.BufferGeometry;
  private readonly discGeo: THREE.BufferGeometry;
  private readonly steelMat: THREE.Material;
  private readonly washMat: THREE.MeshBasicMaterial;
  private readonly glowMat: THREE.MeshBasicMaterial;
  private readonly lampMat: THREE.SpriteMaterial;
  private readonly underwaterMat: THREE.MeshBasicMaterial;

  // Scratch (no allocation per frame).
  private readonly vFootA = new THREE.Vector3();
  private readonly vFootB = new THREE.Vector3();
  private readonly vKneeA = new THREE.Vector3();
  private readonly vKneeB = new THREE.Vector3();
  private readonly vHip = new THREE.Vector3();
  private readonly vShoulders = new THREE.Vector3();
  private readonly vHandA = new THREE.Vector3();
  private readonly vHandB = new THREE.Vector3();
  private readonly joints = [this.vFootA, this.vFootB, this.vKneeA, this.vKneeB, this.vHip, this.vShoulders, this.vHandA, this.vHandB];
  private readonly vAxis = new THREE.Vector3(0, 0, 1);

  constructor(
    private readonly res: ModelResources,
    private readonly shaper: SailShaper,
    private readonly sprayKit: SprayKit,
  ) {
    this.riderKit = new RiderKit(res);
    this.steelMat = res.mat(new THREE.MeshStandardMaterial({ color: new THREE.Color('#c9ced3'), roughness: 0.25, metalness: 0.85 }), 1);
    this.stripeGeo = res.geo(hullBands([{ t0: 0.04, t1: 0.93, steps: 36, s: (f) => [0.016, 0.016 + 0.03 * (1 - Math.pow(f, 2.5))] }], 1.006));
    this.windowGlowGeo = res.geo(hullBands(HULL_WINDOWS, 1.016));
    // The wheel lies across the boat (its axle fore and aft), three spokes.
    this.wheelGeo = res.geo(new THREE.TorusGeometry(WHEEL_R, 0.008, 6, 18).rotateY(Math.PI / 2));
    this.spokeGeo = res.geo(new THREE.CylinderGeometry(0.005, 0.005, WHEEL_R * 2, 4));
    this.flagGeo = res.geo(makeBurgeeGeometry());
    this.discGeo = res.geo(new THREE.CircleGeometry(0.5, 24).rotateX(-Math.PI / 2));
    this.washMat = res.mat(
      new THREE.MeshBasicMaterial({ color: 0xf4fbff, alphaMap: res.tex(makeWashTexture()), transparent: true, opacity: 0.85, depthWrite: false }),
    );
    // Night: warm cabin light through the hull windows, courtesy lamps, blue underwater lights.
    this.glowMat = res.mat(
      new THREE.MeshBasicMaterial({
        color: new THREE.Color('#ffcf8a'),
        transparent: true,
        opacity: 0,
        depthWrite: false,
        blending: THREE.AdditiveBlending,
        side: THREE.DoubleSide,
      }),
    );
    this.lampMat = res.mat(
      new THREE.SpriteMaterial({
        map: res.tex(makeSoftDot('rgba(255, 214, 160, 1)')),
        color: new THREE.Color('#ffe2b0'),
        transparent: true,
        opacity: 0,
        depthWrite: false,
        blending: THREE.AdditiveBlending,
      }),
    );
    this.underwaterMat = res.mat(
      new THREE.MeshBasicMaterial({
        map: res.tex(makeSoftDot('rgba(255, 255, 255, 1)')),
        color: new THREE.Color('#46b4ff'),
        transparent: true,
        opacity: 0,
        depthWrite: false,
        blending: THREE.AdditiveBlending,
      }),
    );
    this.hull = this.buildHull();
    this.hullGlow = res.glowHull(this.hull);
  }

  create(boatId: string, highlighted: boolean): BoatVisual {
    const hull = (highlighted ? this.hullGlow : this.hull).clone();
    const visual = new BoatVisual('motoryacht', hull, highlighted, LABEL_Y, 1);
    // Everything aboard rides in `craft`, inside `trim`, which pitches about a point aft.
    const trim = new THREE.Group();
    trim.position.set(TRIM_PIVOT_X, 0, 0);
    const craft = new THREE.Group();
    craft.position.set(-TRIM_PIVOT_X, 0, 0);
    trim.add(craft);
    visual.body.remove(hull);
    visual.body.add(trim);

    // The boat's own colour: a sheer stripe down both sides and the ensign astern.
    const stripeMat = this.res.styleOwned(identityMaterial(boatId), 0.8);
    const stripe = new THREE.Mesh(this.stripeGeo, stripeMat);
    const flagMat = identityMaterial(boatId);
    const flag = new THREE.Mesh(this.flagGeo, flagMat);
    flag.position.set(X_STERN + 0.06, deckY(0.01) + 0.34, 0.56);
    flag.scale.setScalar(0.65);

    // The wheel: a tilted pivot on the dash, the wheel turning inside it.
    const wheelPivot = new THREE.Group();
    wheelPivot.position.copy(WHEEL_AT);
    wheelPivot.rotation.z = WHEEL_TILT;
    const wheel = new THREE.Group();
    wheel.add(new THREE.Mesh(this.wheelGeo, this.steelMat));
    for (let k = 0; k < 3; k++) {
      const spoke = new THREE.Mesh(this.spokeGeo, this.steelMat);
      spoke.rotation.x = (k * Math.PI) / 3;
      wheel.add(spoke);
    }
    wheelPivot.add(wheel);

    // The skipper, seated at the helm (his shins are added to the rider's figure).
    const rider = new Rider(this.riderKit);
    const shinA = new THREE.Mesh(this.riderKit.limbGeo, this.riderKit.suitMat);
    const shinB = new THREE.Mesh(this.riderKit.limbGeo, this.riderKit.suitMat);
    const riderRoot = new THREE.Group();
    riderRoot.scale.setScalar(RIDER_SCALE);
    riderRoot.add(rider.group, shinA, shinB);

    // Night lights aboard (shared materials: every yacht lights up together at dusk).
    const windowGlow = new THREE.Mesh(this.windowGlowGeo, this.glowMat);
    windowGlow.userData['noShadow'] = true;
    windowGlow.renderOrder = 3;
    windowGlow.visible = false;
    const courtesy: THREE.Sprite[] = [];
    for (const [x, y, z] of COURTESY_LIGHTS) {
      const lamp = new THREE.Sprite(this.lampMat);
      lamp.position.set(x, y, z);
      lamp.scale.setScalar(0.09);
      lamp.visible = false;
      courtesy.push(lamp);
    }

    craft.add(hull, stripe, flag, wheelPivot, riderRoot, windowGlow, ...courtesy);
    // Navigation lights on the pitching deck (the factory adds them here).
    visual.lightMount = craft;
    visual.flag = flag;

    // On the water (world units, the un-heeled frame): rooster tails, the props' wash, spray, underwater lights.
    const plumeMesh = new THREE.Mesh(buildPlume(), this.sprayKit.material);
    plumeMesh.position.set(STERN_W - 0.02, 0.012, 0);
    plumeMesh.frustumCulled = false; // reshaped every frame
    plumeMesh.renderOrder = 3;
    plumeMesh.userData['noShadow'] = true;
    plumeMesh.visible = false;
    const washMesh = new THREE.Mesh(this.discGeo, this.washMat);
    washMesh.position.set(STERN_W - 0.3, 0.012, 0);
    washMesh.renderOrder = 3;
    washMesh.userData['noShadow'] = true;
    washMesh.visible = false;
    const underwater: THREE.Mesh[] = [];
    for (const side of [1, -1]) {
      const light = new THREE.Mesh(this.discGeo, this.underwaterMat);
      light.position.set(STERN_W + 0.1, 0.008, side * 0.2);
      light.scale.set(0.55, 1, 0.55);
      light.renderOrder = 2;
      light.userData['noShadow'] = true;
      light.visible = false;
      underwater.push(light);
    }
    const seed = (hashId(boatId) % 100) * 0.37;
    const spray = new PlaningSpray(this.sprayKit, SPRAY, seed);
    visual.group.add(spray.group, plumeMesh, washMesh, ...underwater);

    const driver = new MotorYachtDriver(
      this, visual, trim, craft, wheel, riderRoot, rider, shinA, shinB, stripeMat, flagMat,
      plumeMesh, washMesh, spray, windowGlow, courtesy, underwater, seed,
    );
    visual.driver = driver;
    this.poseSkipper(driver);
    return visual;
  }

  update(d: MotorYachtDriver, p: RigParams): void {
    const afloat = !p.sunk && !p.capsized;
    const running = afloat && !p.anchored;
    const lever = running && Number.isFinite(p.throttle) ? clamp(p.throttle, -1, 1) : 0;
    const ahead = Math.max(0, lever);
    const astern = Math.max(0, -lever);
    const speed = running && Number.isFinite(p.speed) ? Math.max(0, p.speed) : 0;
    const fast = clamp(speed / TOP_SPEED, 0, 1);
    const planing = p.planing && running;

    // Trim: the bow climbs over the hump, settles a little on the plane; a chop slap at speed.
    const h = (speed - HUMP_SPEED) / HUMP_WIDTH;
    const hump = Math.exp(-h * h);
    const pitchTarget = afloat
      ? IDLE_TRIM + HUMP_TRIM * hump * (0.4 + 0.6 * ahead) + (planing ? PLANE_TRIM : 0) - ASTERN_TRIM * astern
      : 0;
    const k = smoothingFactor(TRIM_RATE, p.dt);
    d.pitch += (pitchTarget - d.pitch) * k;
    d.heave += ((planing ? PLANE_LIFT : 0) - d.heave) * k;
    const bob = fast * (0.006 * Math.sin(p.t * 6.1 + d.seed) + 0.004 * Math.sin(p.t * 10.7 + d.seed * 2));
    d.trim.rotation.z = d.pitch + bob;
    d.trim.position.y = d.heave + fast * 0.008 * Math.sin(p.t * 7.9 + d.seed);

    // The wheel follows the helm (clockwise, seen from the helm seat, turning to starboard).
    const helm = afloat && Number.isFinite(p.rudder) ? clamp(p.rudder, -1, 1) : 0;
    d.wheelAngle += (helm * WHEEL_TURN - d.wheelAngle) * smoothingFactor(WHEEL_RATE, p.dt);
    d.wheel.rotation.x = d.wheelAngle;
    this.poseSkipper(d);

    // Rooster tails from the surface drives: forward throttle only, growing with the speed.
    const plumeTarget = ahead > 0.05 ? (0.2 + 0.8 * ahead) * (0.12 + 0.88 * fast) : 0;
    d.plume += (plumeTarget - d.plume) * smoothingFactor(PLUME_RATE, p.dt);
    shapePlume(d.plumeMesh, d.plume, p.t + d.seed);

    // The props' wash: a long boil astern; going astern it is thrown forward under the stern.
    const ease = smoothingFactor(WASH_RATE, p.dt);
    d.wash += ((running ? 0.2 + 0.8 * Math.max(ahead, astern) : 0) - d.wash) * ease;
    d.washForward += ((lever < -0.05 ? 1 : 0) - d.washForward) * ease;
    placeWash(d.washMesh, d.wash, d.washForward, p.t);

    d.spray.update(planing, fast, p.t, p.dt);

    // Night: the shared lamp materials follow the light; each boat shows them while afloat.
    const night = Number.isFinite(p.lamps) ? clamp01(p.lamps) : 0;
    const glow = clamp01(night * 1.25);
    this.glowMat.opacity = 0.85 * glow;
    this.lampMat.opacity = glow;
    this.underwaterMat.opacity = 0.75 * glow;
    const lit = afloat && night > LAMPS_MIN;
    d.windowGlow.visible = lit;
    for (const lamp of d.courtesy) {
      lamp.visible = lit;
    }
    for (const light of d.underwater) {
      light.visible = lit;
    }
  }

  // Seated at the starboard helm: knees bent over the footrest, back upright,
  // hands on the wheel at ten to two (they go round with it). Joints are
  // worked out in craft space, then handed to the scaled rider root.
  private poseSkipper(d: MotorYachtDriver): void {
    const hip = this.vHip.set(SEAT_X + 0.02, SEAT_TOP_Y + 0.03, HELM_Z);
    this.vKneeA.set(SEAT_X + 0.15, SEAT_TOP_Y + 0.05, HELM_Z + 0.055);
    this.vKneeB.set(SEAT_X + 0.15, SEAT_TOP_Y + 0.05, HELM_Z - 0.055);
    this.vFootA.set(SEAT_X + 0.19, SOLE_Y + 0.015, HELM_Z + 0.06);
    this.vFootB.set(SEAT_X + 0.19, SOLE_Y + 0.015, HELM_Z - 0.06);
    this.vShoulders.set(hip.x + 0.05, hip.y + SEAT_TORSO, HELM_Z);
    grip(this.vHandA, Math.PI / 3, d.wheelAngle);
    grip(this.vHandB, -Math.PI / 3, d.wheelAngle);
    const inv = 1 / RIDER_SCALE;
    for (const v of this.joints) {
      v.multiplyScalar(inv);
    }
    // Thighs via the rider's legs (knee to hip), the shins from the feet to the knees.
    const sh = this.shaper;
    d.rider.pose(sh, this.vKneeA, this.vKneeB, hip, this.vShoulders, this.vAxis, this.vHandA, this.vHandB);
    sh.alignY(d.shinA, this.vFootA, this.vKneeA, 0.03);
    sh.alignY(d.shinB, this.vFootB, this.vKneeB, 0.03);
  }

  private buildHull(): THREE.Group {
    const res = this.res;
    const grp = new THREE.Group();
    const paintMin = -0.45;
    const paintMax = 0.75;
    const lofted = loftHull(
      { xStern: X_STERN, xBow: X_BOW, stations: 26, sectionPoints: 15, halfBeam, deckY, bottomY: keelY, fullness: FULLNESS },
      paintMin,
      paintMax,
    );
    const frac = (y: number) => (y - paintMin) / (paintMax - paintMin);
    // Anthracite bottom, a fine light line, an anthracite boot stripe at the waterline, white topsides.
    const paint = res.tex(
      makeHullPaintTexture([[0, '#363c43'], [frac(-0.03), '#c9ced2'], [frac(-0.015), '#1d2228'], [frac(0.065), '#f4f5f4']]),
    );
    const hullMat = res.mat(new THREE.MeshStandardMaterial({ color: 0xffffff, map: paint, roughness: 0.22, metalness: 0.05, side: THREE.DoubleSide }), 0.9);
    grp.add(new THREE.Mesh(res.geo(lofted.shell), hullMat));
    const rings = lofted.rings;
    const last = rings[0].length - 1;

    const whiteMat = res.mat(new THREE.MeshStandardMaterial({ color: new THREE.Color('#f6f6f4'), roughness: 0.32, side: THREE.DoubleSide }), 0.9);
    const deckMat = res.mat(new THREE.MeshStandardMaterial({ color: new THREE.Color('#e9e8e2'), roughness: 0.72 }), 0.5);
    const teakMat = res.mat(new THREE.MeshStandardMaterial({ color: 0xffffff, map: res.tex(makeTeakTexture()), roughness: 0.85 }), 0.3);
    const glassMat = res.mat(
      new THREE.MeshStandardMaterial({ color: new THREE.Color('#0e161e'), roughness: 0.06, metalness: 0.55, side: THREE.DoubleSide }),
      1.4,
    );
    const darkMat = res.mat(new THREE.MeshStandardMaterial({ color: new THREE.Color('#252a30'), roughness: 0.5 }), 0.5);
    const cushionMat = res.mat(new THREE.MeshStandardMaterial({ color: new THREE.Color('#ece5d3'), roughness: 0.9 }), 0.2);
    const rubMat = res.mat(new THREE.MeshStandardMaterial({ color: new THREE.Color('#3a4046'), roughness: 0.5, metalness: 0.3 }), 0.7);
    const steel = this.steelMat;
    const unitBox = res.geo(new THREE.BoxGeometry(1, 1, 1));
    const box = (mat: THREE.Material, w: number, h: number, d: number, x: number, y: number, z: number, rz = 0): THREE.Mesh => {
      const m = new THREE.Mesh(unitBox, mat);
      m.scale.set(w, h, d);
      m.position.set(x, y, z);
      m.rotation.z = rz;
      grp.add(m);
      return m;
    };
    const strut = (mat: THREE.Material, geo: THREE.BufferGeometry, a: THREE.Vector3, b: THREE.Vector3, sx: number, sz: number): void => {
      const dir = b.clone().sub(a);
      const m = new THREE.Mesh(geo, mat);
      m.position.copy(a).add(b).multiplyScalar(0.5);
      m.quaternion.setFromUnitVectors(Y_AXIS, dir.clone().normalize());
      m.scale.set(sx, dir.length(), sz);
      grp.add(m);
    };

    // Decks: the foredeck closed, side decks along the open cockpit and helm deck.
    grp.add(new THREE.Mesh(res.geo(deckGeometry(rings, (x) => x < X_OPEN, SIDE_DECK)), deckMat));
    grp.add(new THREE.Mesh(res.geo(buildSole(rings)), teakMat));
    // Rub rail round the sheer, spray rails low on the bow.
    for (const side of [0, last]) {
      grp.add(new THREE.Mesh(res.geo(new THREE.TubeGeometry(gunwaleCurve(rings, side, 0.004), 40, 0.014, 6, false)), rubMat));
    }
    for (const side of [1, -1]) {
      const pts: THREE.Vector3[] = [];
      const tmp: number[] = [];
      for (let i = 0; i <= 12; i++) {
        tmp.length = 0;
        sectionPoint(0.28 + (0.62 * i) / 12, 0.2, side, 1.004, tmp);
        pts.push(new THREE.Vector3(tmp[0], tmp[1], tmp[2]));
      }
      grp.add(new THREE.Mesh(res.geo(new THREE.TubeGeometry(new THREE.CatmullRomCurve3(pts), 24, 0.009, 5, false)), whiteMat));
    }
    // Long dark hull windows of the cabins below.
    grp.add(new THREE.Mesh(res.geo(hullBands(HULL_WINDOWS, 1.01)), glassMat));

    // Cabin top forward of the helm, the wraparound windshield on it, the hardtop over the helm and cockpit.
    grp.add(new THREE.Mesh(res.geo(buildCoachroof()), whiteMat));
    grp.add(new THREE.Mesh(res.geo(buildWindshield()), glassMat));
    const frame: THREE.Vector3[] = [];
    for (let j = 0; j <= WINDSHIELD_COLUMNS; j++) {
      const phi = -Math.PI / 2 + (Math.PI * j) / WINDSHIELD_COLUMNS;
      frame.push(windshieldBottom(phi, new THREE.Vector3()));
    }
    grp.add(new THREE.Mesh(res.geo(new THREE.TubeGeometry(new THREE.CatmullRomCurve3(frame), 24, 0.008, 5, false)), darkMat));
    grp.add(new THREE.Mesh(res.geo(buildHardtop()), whiteMat));
    // Radar arch: two raked legs from the side decks up to the hardtop's aft corners.
    for (const s of [1, -1]) {
      strut(
        whiteMat,
        unitBox,
        new THREE.Vector3(xAt(0.18), deckY(0.18), s * (halfBeam(0.18) - 0.06)),
        new THREE.Vector3(xAt(0.235), Y_HT + 0.01, s * 0.68),
        0.13,
        0.045,
      );
    }
    // The mast with its radar dome, the masthead platform and two whip antennas raked aft.
    strut(steel, res.geo(new THREE.CylinderGeometry(0.016, 0.024, 1, 8)), MAST_FOOT, MAST_HEAD, 1, 1);
    const domeY = 1.27;
    box(steel, 0.12, 0.012, 0.05, mastXAt(domeY) + 0.05, domeY - 0.03, 0);
    const dome = new THREE.Mesh(res.geo(new THREE.SphereGeometry(1, 14, 8)), whiteMat);
    dome.scale.set(0.09, 0.04, 0.09);
    dome.position.set(mastXAt(domeY) + 0.1, domeY, 0);
    grp.add(dome);
    const whipGeo = res.geo(new THREE.CylinderGeometry(0.004, 0.007, 1, 5));
    for (const s of [1, -1]) {
      strut(steel, whipGeo, new THREE.Vector3(xAt(0.215), Y_HT + 0.05, s * 0.6), new THREE.Vector3(xAt(0.2) - 0.12, Y_HT + 0.46, s * 0.62), 1, 1);
    }

    // Helm deck: the bulkhead and dash under the windshield, two helm seats.
    const bulkW = interiorHalfWidth(rings[Math.round(T_OPEN * (rings.length - 1))], SOLE_Y) - 0.02;
    box(whiteMat, 0.03, deckY(T_OPEN) - SOLE_Y, bulkW * 2, X_OPEN, (SOLE_Y + deckY(T_OPEN)) / 2, 0);
    box(darkMat, 0.025, 0.22, houseHalf(T_OPEN) * 2, X_OPEN - 0.01, deckY(T_OPEN) + 0.07, 0);
    for (const s of [1, -1]) {
      box(whiteMat, 0.16, 0.16, 0.2, SEAT_X, SOLE_Y + 0.08, s * HELM_Z);
      box(cushionMat, 0.18, 0.04, 0.22, SEAT_X, SEAT_TOP_Y - 0.02, s * HELM_Z);
      box(cushionMat, 0.045, 0.2, 0.22, SEAT_X - 0.1, SEAT_TOP_Y + 0.09, s * HELM_Z, 0.18);
    }

    // Cockpit: a U-sofa round the transom and the quarters, a teak table.
    const xA = xAt(0.03);
    const xB = xAt(0.075);
    const xC = xAt(0.19);
    box(whiteMat, xB - xA, 0.14, 1.32, (xA + xB) / 2, SOLE_Y + 0.07, 0);
    box(cushionMat, xB - xA, 0.045, 1.32, (xA + xB) / 2, SOLE_Y + 0.16, 0);
    box(cushionMat, 0.06, 0.18, 1.32, xA + 0.02, SOLE_Y + 0.26, 0, 0.16);
    for (const s of [1, -1]) {
      box(whiteMat, xC - xB, 0.14, 0.2, (xB + xC) / 2, SOLE_Y + 0.07, s * 0.6);
      box(cushionMat, xC - xB, 0.045, 0.2, (xB + xC) / 2, SOLE_Y + 0.16, s * 0.6);
    }
    const pedestal = new THREE.Mesh(res.geo(new THREE.CylinderGeometry(0.022, 0.03, 0.2, 8)), steel);
    pedestal.position.set(xAt(0.13), SOLE_Y + 0.1, 0);
    grp.add(pedestal);
    box(teakMat, 0.42, 0.025, 0.52, xAt(0.13), SOLE_Y + 0.21, 0);

    // Swim platform, the tender garage door in the transom, a boarding ladder, the ensign staff.
    box(teakMat, 0.27, 0.04, 1.56, X_STERN - 0.12, 0.12, 0);
    box(darkMat, 0.012, 0.18, 0.92, X_STERN - 0.004, 0.3, 0);
    const railGeo = res.geo(new THREE.CylinderGeometry(0.008, 0.008, 1, 5));
    for (const s of [1, -1]) {
      strut(steel, railGeo, new THREE.Vector3(X_STERN - 0.25, -0.12, s * 0.12), new THREE.Vector3(X_STERN - 0.23, 0.14, s * 0.12), 1, 1);
    }
    strut(steel, railGeo, new THREE.Vector3(X_STERN + 0.06, deckY(0.01), 0.56), new THREE.Vector3(X_STERN + 0.06, deckY(0.01) + 0.37, 0.56), 1, 1);

    // Foredeck: a flush hatch and two sunpads on the cabin top, the bow rail, the anchor in its roller.
    const hatchT = 0.615;
    box(glassMat, 0.16, 0.012, 0.44, xAt(hatchT), roofY(hatchT, 0) + 0.004, 0);
    const padT0 = 0.645;
    const padT1 = 0.83;
    const y0 = roofY(padT0, 0.45);
    const y1 = roofY(padT1, 0.45);
    const padLen = xAt(padT1) - xAt(padT0);
    const padTilt = Math.atan2(y1 - y0, padLen);
    for (const s of [1, -1]) {
      box(cushionMat, padLen, 0.065, 0.44, (xAt(padT0) + xAt(padT1)) / 2, (y0 + y1) / 2 + 0.034, s * 0.245, padTilt);
      // Headrest wedge at the aft end, by the windshield (the sunbathers face forward).
      box(cushionMat, 0.12, 0.05, 0.4, xAt(padT0) + 0.08, y0 + 0.085, s * 0.245, padTilt - 0.35);
    }
    grp.add(this.buildBowRail(steel));
    box(darkMat, 0.1, 0.05, 0.06, X_BOW - 0.08, deckY(0.99) - 0.04, 0);
    const roller = new THREE.Mesh(res.geo(new THREE.CylinderGeometry(0.02, 0.02, 0.07, 8).rotateX(Math.PI / 2)), steel);
    roller.position.set(X_BOW - 0.02, deckY(0.995) - 0.015, 0);
    grp.add(roller);

    // Twin rudders under the transom.
    for (const s of [1, -1]) {
      box(darkMat, 0.18, 0.2, 0.02, X_STERN + 0.24, -0.34, s * 0.36);
    }
    return grp;
  }

  // Stainless bow rail on short stanchions, both sides meeting in a pulpit at the stem.
  private buildBowRail(steel: THREE.Material): THREE.Group {
    const res = this.res;
    const grp = new THREE.Group();
    const H = 0.11;
    const ts = [0.6, 0.7, 0.8, 0.9];
    const stanchGeo = res.geo(new THREE.CylinderGeometry(0.008, 0.009, H, 5));
    const port: THREE.Vector3[] = [];
    const stbd: THREE.Vector3[] = [];
    for (const t of ts) {
      const z = halfBeam(t) - 0.035;
      for (const s of [1, -1]) {
        const post = new THREE.Mesh(stanchGeo, steel);
        post.position.set(xAt(t), deckY(t) + H / 2, s * z);
        grp.add(post);
      }
      port.push(new THREE.Vector3(xAt(t), deckY(t) + H, -z));
      stbd.push(new THREE.Vector3(xAt(t), deckY(t) + H, z));
    }
    const tip = new THREE.Vector3(X_BOW - 0.1, deckY(0.985) + H, 0);
    const curve = new THREE.CatmullRomCurve3([...port, tip, ...stbd.reverse()]);
    grp.add(new THREE.Mesh(res.geo(new THREE.TubeGeometry(curve, 48, 0.011, 6, false)), steel));
    return grp;
  }
}

// ---- geometry -------------------------------------------------------------------------------------

/** Hull side windows (two a side, rounded ends): stations and the section height they sit at. */
const HULL_WINDOWS: readonly HullBand[] = [
  { t0: 0.36, t1: 0.5, steps: 14, s: (f) => roundedBand(0.1, 0.022, f) },
  { t0: 0.525, t1: 0.645, steps: 12, s: (f) => roundedBand(0.098, 0.019, f) },
];

/** Courtesy lights aboard (model units): under the hardtop, in the cockpit, along the side decks. */
const COURTESY_LIGHTS: readonly (readonly [number, number, number])[] = [
  [xAt(0.3), Y_HT - 0.015, 0.45],
  [xAt(0.3), Y_HT - 0.015, -0.45],
  [xAt(0.45), Y_HT - 0.015, 0.45],
  [xAt(0.45), Y_HT - 0.015, -0.45],
  [xAt(0.1), SOLE_Y + 0.05, 0.69],
  [xAt(0.1), SOLE_Y + 0.05, -0.69],
  [xAt(0.62), deckY(0.62) + 0.03, halfBeam(0.62) - 0.07],
  [xAt(0.62), deckY(0.62) + 0.03, -(halfBeam(0.62) - 0.07)],
];

/** A band on the hull's topsides between stations t0..t1; `s(f)` gives its top and bottom section parameter along it. */
interface HullBand {
  t0: number;
  t1: number;
  steps: number;
  s: (f: number) => readonly [number, number];
}

function roundedBand(mid: number, half: number, f: number): [number, number] {
  const h = half * Math.sqrt(Math.max(0, 1 - Math.pow(2 * f - 1, 8)));
  return [mid - h, mid + h];
}

/** A point of the hull section at station t: s = 0 at the sheer .. 0.5 at the keel; `inflate` pushes it out. */
function sectionPoint(t: number, s: number, side: number, inflate: number, out: number[]): void {
  const dy = deckY(t);
  const by = keelY(t);
  out.push(xAt(t), dy - (dy - by) * Math.pow(Math.sin(Math.PI * s), FULLNESS), side * halfBeam(t) * Math.cos(Math.PI * s) * inflate);
}

/**
 * Ribbons on both sides of the hull shell, on the same section curve as the
 * lofted hull, pushed out by `inflate` so they never z-fight with it.
 */
function hullBands(bands: readonly HullBand[], inflate: number): THREE.BufferGeometry {
  const pos: number[] = [];
  const uv: number[] = [];
  const idx: number[] = [];
  for (const band of bands) {
    for (const side of [1, -1]) {
      const base = pos.length / 3;
      for (let i = 0; i <= band.steps; i++) {
        const f = i / band.steps;
        const t = band.t0 + (band.t1 - band.t0) * f;
        const [top, bottom] = band.s(f);
        sectionPoint(t, top, side, inflate, pos);
        sectionPoint(t, bottom, side, inflate, pos);
        uv.push(f, 1, f, 0);
      }
      for (let i = 0; i < band.steps; i++) {
        const a = base + i * 2;
        if (side > 0) {
          idx.push(a, a + 1, a + 2, a + 2, a + 1, a + 3);
        } else {
          idx.push(a, a + 2, a + 1, a + 2, a + 3, a + 1);
        }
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

/** Teak sole of the cockpit and helm deck, inside the hull from the transom to the bulkhead at X_OPEN. */
function buildSole(rings: THREE.Vector3[][]): THREE.BufferGeometry {
  const pos: number[] = [];
  const uv: number[] = [];
  const v = (z: number) => (z + HALF_BEAM) / (2 * HALF_BEAM);
  const push = (x: number, z: number) => {
    pos.push(x, SOLE_Y, z);
    uv.push(x * 0.6, v(z));
  };
  for (let i = 0; i < rings.length - 1; i++) {
    const xa = rings[i][0].x;
    if (xa >= X_OPEN) {
      break;
    }
    const wa = Math.max(0, interiorHalfWidth(rings[i], SOLE_Y) - 0.005);
    let xb = rings[i + 1][0].x;
    let wb = Math.max(0, interiorHalfWidth(rings[i + 1], SOLE_Y) - 0.005);
    if (xb > X_OPEN) {
      wb = wa + ((wb - wa) * (X_OPEN - xa)) / (xb - xa);
      xb = X_OPEN;
    }
    push(xa, -wa);
    push(xa, wa);
    push(xb, wb);
    push(xa, -wa);
    push(xb, wb);
    push(xb, -wb);
  }
  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  geo.setAttribute('uv', new THREE.Float32BufferAttribute(uv, 2));
  geo.computeVertexNormals();
  return geo;
}

/** Height of the cabin top at station t, `c` = 0 on the centreline .. 1 at its edge. */
function roofY(t: number, c: number): number {
  const rise = houseRise(t);
  return deckY(t) + rise + HOUSE_CAMBER * (1 - c * c) * Math.min(1, rise / 0.05);
}

// Cabin top: low walls inset from the sheer by the side decks, a cambered roof
// between them; rising out of the foredeck forward, full height at the helm.
function buildCoachroof(): THREE.BufferGeometry {
  const cross = ROOF_POINTS + 2;
  const pos: number[] = [];
  for (let i = 0; i <= HOUSE_STATIONS; i++) {
    const t = T_OPEN + ((HOUSE_T1 - T_OPEN) * i) / HOUSE_STATIONS;
    const x = xAt(t);
    const w = houseHalf(t);
    const top = w * 0.97;
    pos.push(x, deckY(t) - 0.005, -w);
    for (let k = 0; k < ROOF_POINTS; k++) {
      const z = -top + (2 * top * k) / (ROOF_POINTS - 1);
      pos.push(x, roofY(t, Math.abs(z) / top), z);
    }
    pos.push(x, deckY(t) - 0.005, w);
  }
  const idx: number[] = [];
  for (let i = 0; i < HOUSE_STATIONS; i++) {
    for (let j = 0; j < cross - 1; j++) {
      const a = i * cross + j;
      idx.push(a, a + 1, a + cross + 1, a, a + cross + 1, a + cross);
    }
  }
  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  geo.setIndex(idx);
  geo.computeVertexNormals();
  return geo;
}

/** A point of the windshield's lower edge on the cabin top (phi -PI/2 port .. 0 ahead .. PI/2 starboard). */
function windshieldBottom(phi: number, out: THREE.Vector3): THREE.Vector3 {
  const x = WS_BOTTOM_XS + (WS_BOTTOM_X0 - WS_BOTTOM_XS) * Math.cos(phi);
  const z = WS_BOTTOM_W * Math.sin(phi);
  const t = tAt(x);
  return out.set(x, roofY(t, Math.min(1, Math.abs(z) / (houseHalf(t) * 0.97))) - 0.004, z);
}

// The windshield: a ruled surface wrapping round from the cabin top (well forward
// on the centreline, back at the sides) up to the hardtop's front edge.
function buildWindshield(): THREE.BufferGeometry {
  const pos: number[] = [];
  const p = new THREE.Vector3();
  for (let j = 0; j <= WINDSHIELD_COLUMNS; j++) {
    const phi = -Math.PI / 2 + (Math.PI * j) / WINDSHIELD_COLUMNS;
    windshieldBottom(phi, p);
    pos.push(p.x, p.y, p.z);
    pos.push(WS_TOP_XS + (WS_TOP_X0 - WS_TOP_XS) * Math.cos(phi), Y_HT, WS_TOP_W * Math.sin(phi));
  }
  const idx: number[] = [];
  for (let j = 0; j < WINDSHIELD_COLUMNS; j++) {
    const a = j * 2; // bottom j (a + 1: top j)
    const b = a + 2; // bottom j + 1 (b + 1: top j + 1)
    idx.push(a, b + 1, b, a, a + 1, b + 1);
  }
  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  geo.setIndex(idx);
  geo.computeVertexNormals();
  return geo;
}

// The hardtop seen from above: its front edge follows the windshield round,
// rounded aft corners over the cockpit; a slab with softened edges.
function buildHardtop(): THREE.BufferGeometry {
  const xAft = xAt(T_HT_AFT);
  const wAft = 0.74;
  const wFront = WS_TOP_W + 0.04;
  const x0 = WS_TOP_X0 + 0.05;
  const shape = new THREE.Shape();
  shape.moveTo(xAft + 0.12, -wAft);
  shape.lineTo(WS_TOP_XS, -wFront);
  const n = 14;
  for (let j = 1; j <= n; j++) {
    const phi = -Math.PI / 2 + (Math.PI * j) / n;
    shape.lineTo(WS_TOP_XS + (x0 - WS_TOP_XS) * Math.cos(phi), wFront * Math.sin(phi));
  }
  shape.lineTo(xAft + 0.12, wAft);
  shape.quadraticCurveTo(xAft, wAft, xAft, wAft - 0.12);
  shape.lineTo(xAft, -wAft + 0.12);
  shape.quadraticCurveTo(xAft, -wAft, xAft + 0.12, -wAft);
  const geo = new THREE.ExtrudeGeometry(shape, {
    depth: HT_THICK,
    bevelEnabled: true,
    bevelThickness: 0.01,
    bevelSize: 0.014,
    bevelSegments: 2,
    curveSegments: 4,
  });
  // Extruded upward (the shape's y becomes -z: it is symmetric).
  geo.rotateX(-Math.PI / 2);
  geo.translate(0, Y_HT + 0.01, 0);
  return geo;
}

// Two rooster tails, three vertices (edge, crest, edge) per station each, reshaped every frame.
function buildPlume(): THREE.BufferGeometry {
  const n = PLUME_STATIONS + 1;
  const geo = new THREE.BufferGeometry();
  const posAttr = new THREE.BufferAttribute(new Float32Array(2 * n * 3 * 3), 3);
  posAttr.setUsage(THREE.DynamicDrawUsage);
  geo.setAttribute('position', posAttr);
  const uv = new Float32Array(2 * n * 3 * 2);
  const nrm = new Float32Array(2 * n * 3 * 3);
  const idx: number[] = [];
  for (let p = 0; p < 2; p++) {
    for (let i = 0; i < n; i++) {
      // Dense along the crest (v = 0), breaking into droplets toward the edges; the texture fades at both ends.
      const u = 0.16 + 0.8 * (i / PLUME_STATIONS);
      for (let k = 0; k < 3; k++) {
        const vtx = (p * n + i) * 3 + k;
        uv[vtx * 2] = u;
        uv[vtx * 2 + 1] = k === 1 ? 0.02 : 0.78;
        nrm[vtx * 3 + 1] = 1; // lit from above like the other spray
      }
    }
    for (let i = 0; i < PLUME_STATIONS; i++) {
      const a = (p * n + i) * 3;
      const b = a + 3;
      idx.push(a, b, a + 1, a + 1, b, b + 1, a + 1, b + 1, a + 2, a + 2, b + 1, b + 2);
    }
  }
  geo.setAttribute('uv', new THREE.BufferAttribute(uv, 2));
  geo.setAttribute('normal', new THREE.BufferAttribute(nrm, 3));
  geo.setIndex(idx);
  return geo;
}

// Two arcs of water thrown up and aft (-X) from the surface drives: longer,
// higher and wider with `amount` (0..1), flickering, drifting apart as they fall.
function shapePlume(mesh: THREE.Mesh, amount: number, t: number): void {
  mesh.visible = amount > 0.03;
  if (!mesh.visible) {
    return;
  }
  const attr = mesh.geometry.attributes['position'] as THREE.BufferAttribute;
  const arr = attr.array as Float32Array;
  const n = PLUME_STATIONS + 1;
  // At full speed some 12 m long and 2.5 m high (world units: 5 m each).
  const length = 0.3 + 2.4 * amount;
  const spread = 0.04 + 0.3 * amount;
  for (let p = 0; p < 2; p++) {
    const side = p === 0 ? -1 : 1;
    const flick = 1 + 0.1 * Math.sin(t * 17 + p * 2.1) + 0.05 * Math.sin(t * 29 + p);
    const height = (0.03 + 0.45 * amount) * flick;
    for (let i = 0; i < n; i++) {
      const s = i / PLUME_STATIONS;
      const crest = height * Math.sin(Math.PI * Math.pow(s, 0.7));
      const half = 0.03 + spread * s;
      const zc = side * (PROP_Z + 0.18 * spread * s);
      const x = -s * length;
      const o = (p * n + i) * 9;
      arr[o] = x;
      arr[o + 1] = crest * 0.4;
      arr[o + 2] = zc - half;
      arr[o + 3] = x;
      arr[o + 4] = crest;
      arr[o + 5] = zc;
      arr[o + 6] = x;
      arr[o + 7] = crest * 0.4;
      arr[o + 8] = zc + half;
    }
  }
  attr.needsUpdate = true;
}

// The props' wash on the water: ahead a long boil streaming aft of the transom;
// astern the props throw it forward, a rounder boil under the stern.
function placeWash(mesh: THREE.Mesh, amount: number, forward: number, t: number): void {
  mesh.visible = amount > 0.02;
  if (!mesh.visible) {
    return;
  }
  const flick = 1 + 0.08 * Math.sin(t * 23) + 0.05 * Math.sin(t * 37);
  const size = 0.45 + 0.55 * amount;
  mesh.scale.set(size * (3.4 - 1.6 * forward) * flick, 1, size * (1.5 + 0.9 * forward));
  mesh.position.x = STERN_W + (-(0.35 + 0.9 * amount) * (1 - forward) + (0.2 + 0.35 * amount) * forward);
}

/** A hand on the wheel rim at angle `a` from the top (+ toward starboard), the wheel turned by `spin`. */
function grip(out: THREE.Vector3, a: number, spin: number): void {
  const y = WHEEL_R * Math.cos(a + spin);
  const z = WHEEL_R * Math.sin(a + spin);
  out.set(WHEEL_AT.x - y * Math.sin(WHEEL_TILT), WHEEL_AT.y + y * Math.cos(WHEEL_TILT), WHEEL_AT.z + z);
}

// Laid teak: honey planks with dark caulking seams running fore and aft (v across).
function makeTeakTexture(): THREE.CanvasTexture {
  const c = document.createElement('canvas');
  c.width = 64;
  c.height = 64;
  const ctx = c.getContext('2d');
  if (ctx) {
    ctx.fillStyle = '#b37b45';
    ctx.fillRect(0, 0, 64, 64);
    ctx.fillStyle = 'rgba(120, 72, 30, 0.35)';
    for (let x = 0; x < 64; x += 9) {
      ctx.fillRect(x, 12, 4, 1);
      ctx.fillRect(x + 4, 40, 3, 1);
    }
    ctx.fillStyle = '#2f2216';
    ctx.fillRect(0, 0, 64, 4);
  }
  const tex = new THREE.CanvasTexture(c);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.wrapS = THREE.RepeatWrapping;
  tex.wrapT = THREE.RepeatWrapping;
  tex.repeat.set(2, 14);
  tex.anisotropy = 4;
  return tex;
}
