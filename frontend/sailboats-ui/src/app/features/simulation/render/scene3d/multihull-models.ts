import * as THREE from 'three';
import { VesselClass } from '../../../../store/simulation/simulation.models';
import { RAD2DEG, clamp01, hashId } from '../../shared/sim-math';
import { VESSELS, hullFlying } from '../../vessels/vessel-catalog';
import { BigSail, BigSailAnchors, BigSailKit } from './big-sail';
import { LEG, Rider, RiderKit } from './board-models';
import { BoatVisual, RigParams, VesselDriver, vesselModelLength } from './boat-visual';
import { LoftedHull, deckGeometry, gunwaleCurve, loftHull, makeHullPaintTexture } from './hull-loft';
import { ModelResources } from './model-resources';
import { makeLampTexture } from './nav-lights';
import { makeSoftDot, makeWashTexture } from './outboard-motor';
import { PlaningSpray, SprayKit, SprayLayout } from './planing-spray';
import { SLOOP_SAIL, SailShaper, SailTextureStyle, createSailShape, makeDynamicLine, makeSailTexture, profile, setLine } from './sail-shaper';
import { BOAT_SCALE } from './scene-types';
import { VesselKit, identityMaterial, makeBurgeeGeometry } from './vessel-parts';

// The sailing multihulls: the beach catamaran, the cruising catamaran and the
// Ultim trimaran. Model units, body frame: +X bow, +Y up, +Z starboard.
//
// A multihull does not heel about its middle: once the windward hull lifts it
// pivots on the leeward one. Hull, rig and lights ride in a `platform` group
// that the driver lifts so the leeward hull stays at the waterline while the
// scene rolls the body by the server heel.

/** Riders on these boats are drawn a little smaller than on the boards (a figure ~1.8 m tall). */
const CREW_SCALE = 0.74;
const Y_AXIS = new THREE.Vector3(0, 1, 0);

/** Lifts the platform so it pivots on the leeward hull `pivotZ` out from the centreline (rolled by `heelRad`). */
function liftPlatform(platform: THREE.Object3D, heelRad: number, pivotZ: number): void {
  const s = Math.sin(heelRad);
  const h = pivotZ * Math.abs(s);
  platform.position.set(0, h * Math.cos(heelRad), -h * s);
}

/** One sailing hull lofted with a deck on top, the paint laid in level bands (white topsides, boot stripe, bottom). */
export function buildHull(res: ModelResources, lines: Parameters<typeof loftHull>[0], bottom: string, boot: string): { lofted: LoftedHull; group: THREE.Group } {
  const min = Math.min(...[0, 0.25, 0.5, 0.75, 1].map((t) => lines.bottomY(t))) - 0.01;
  const max = Math.max(...[0, 0.5, 1].map((t) => lines.deckY(t))) + 0.01;
  const lofted = loftHull(lines, min, max);
  const frac = (y: number) => (y - min) / (max - min);
  const paint = res.tex(makeHullPaintTexture([[0, bottom], [frac(-0.012), boot], [frac(0.02), '#f6f7f8']]));
  const shellMat = res.mat(new THREE.MeshStandardMaterial({ color: 0xffffff, map: paint, roughness: 0.3, side: THREE.DoubleSide }), 0.9);
  const deckMat = res.mat(new THREE.MeshStandardMaterial({ color: new THREE.Color('#eceeee'), roughness: 0.55 }), 0.6);
  const group = new THREE.Group();
  group.add(new THREE.Mesh(res.geo(lofted.shell), shellMat));
  group.add(new THREE.Mesh(res.geo(deckGeometry(lofted.rings, () => false, 0)), deckMat));
  return { lofted, group };
}

/** Dark mesh netting (trampolines, the trimaran's nets). */
export function makeNetTexture(): THREE.CanvasTexture {
  const c = document.createElement('canvas');
  c.width = 64;
  c.height = 64;
  const ctx = c.getContext('2d');
  if (ctx) {
    ctx.fillStyle = '#20262c';
    ctx.fillRect(0, 0, 64, 64);
    ctx.strokeStyle = 'rgba(150, 164, 176, 0.55)';
    ctx.lineWidth = 1;
    for (let k = 0; k <= 64; k += 8) {
      ctx.beginPath();
      ctx.moveTo(k, 0);
      ctx.lineTo(k, 64);
      ctx.moveTo(0, k);
      ctx.lineTo(64, k);
      ctx.stroke();
    }
  }
  const tex = new THREE.CanvasTexture(c);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.wrapS = THREE.RepeatWrapping;
  tex.wrapT = THREE.RepeatWrapping;
  return tex;
}

/** A flat rectangle of netting between x0..x1 and z0..z1 at height y. */
export function netMesh(res: ModelResources, mat: THREE.Material, x0: number, x1: number, z0: number, z1: number, y: number): THREE.Mesh {
  const geo = res.geo(new THREE.PlaneGeometry(x1 - x0, z1 - z0).rotateX(-Math.PI / 2));
  const mesh = new THREE.Mesh(geo, mat);
  mesh.position.set((x0 + x1) / 2, y, (z0 + z1) / 2);
  return mesh;
}

/** A thin bar between two points (beams, posts). */
export function bar(res: ModelResources, mat: THREE.Material, a: THREE.Vector3, b: THREE.Vector3, r: number): THREE.Mesh {
  const dir = b.clone().sub(a);
  const mesh = new THREE.Mesh(res.geo(new THREE.CylinderGeometry(r, r, dir.length(), 8)), mat);
  mesh.position.copy(a).add(b).multiplyScalar(0.5);
  mesh.quaternion.setFromUnitVectors(Y_AXIS, dir.normalize());
  return mesh;
}

export function box(res: ModelResources, mat: THREE.Material, w: number, h: number, d: number, x: number, y: number, z: number): THREE.Mesh {
  const mesh = new THREE.Mesh(res.geo(new THREE.BoxGeometry(w, h, d)), mat);
  mesh.position.set(x, y, z);
  return mesh;
}

// ---- the rig ---------------------------------------------------------------------------

/** Sail plan of one multihull (model units, body frame). */
export interface SailPlan {
  mastX: number;
  mastFoot: number;
  mastTop: number;
  /** Mast section: half chord (fore and aft) and half thickness; a wing mast turns with the boom. */
  mastChord: number;
  mastThick: number;
  rotates: boolean;
  boomY: number;
  boomLength: number;
  boomRadius: number;
  mainRise: number;
  roach: number;
  mainBelly: number;
  jibTack: THREE.Vector3;
  jibHead: THREE.Vector3;
  jibFoot: number;
  jibClewY: number;
  jibBelly: number;
  /** Mainsheet down to the traveller; jib sheet fairlead (z mirrored to the jib's side). */
  sheetTo: THREE.Vector3;
  fairlead: THREE.Vector3;
  mainSegments: [number, number];
  jibSegments: [number, number];
  flagScale: number;
  /** A lazy bag on the boom holds the lowered main (cruising cat). */
  lazyBag: boolean;
  /** Where its big headsails are made fast (classes that carry them). */
  bigSails?: BigSailAnchors;
}

export class RigParts {
  constructor(
    readonly mast: THREE.Mesh,
    readonly boom: THREE.Mesh,
    readonly main: THREE.Mesh,
    readonly jib: THREE.Mesh,
    readonly mainSheet: THREE.Line,
    readonly jibSheet: THREE.Line,
    readonly bag: THREE.Mesh | null,
    readonly flagMat: THREE.Material,
    readonly big: BigSail | null,
  ) {}

  dispose(): void {
    for (const o of [this.main, this.jib, this.mainSheet, this.jibSheet]) {
      o.geometry.dispose();
    }
    this.big?.dispose();
    this.flagMat.dispose();
  }
}

/** Mast, boom, main and jib of one class: shared parts, reshaped per boat every frame. */
export class MultihullRig {
  private readonly mastGeo: THREE.BufferGeometry;
  private readonly boomGeo: THREE.BufferGeometry;
  private readonly bagGeo: THREE.BufferGeometry;
  private readonly flagGeo: THREE.BufferGeometry;
  private readonly sparMat: THREE.Material;
  private readonly bagMat: THREE.Material;
  private readonly mainMat: THREE.Material;
  private readonly jibMat: THREE.Material;
  /** The class's big headsails (genoa, code zero, gennaker), if it carries any. */
  private readonly bigSails: BigSailKit | null;
  private readonly sheetMat: THREE.Material;
  private readonly standing: THREE.Group;
  private readonly mainUv: Float32Array;
  private readonly jibUv: Float32Array;
  private readonly shape = createSailShape();
  private readonly vTack = new THREE.Vector3();
  private readonly vDir = new THREE.Vector3();
  private readonly vEnd = new THREE.Vector3();
  private readonly vClew = new THREE.Vector3();
  private readonly vHead = new THREE.Vector3();
  private readonly vFull = new THREE.Vector3();
  private readonly vLead = new THREE.Vector3();

  constructor(
    res: ModelResources,
    private readonly shaper: SailShaper,
    readonly plan: SailPlan,
    mainStyle: SailTextureStyle,
    jibStyle: SailTextureStyle,
    spar: string,
    wires: readonly (readonly [THREE.Vector3, THREE.Vector3])[],
  ) {
    const height = plan.mastTop - plan.mastFoot;
    this.mastGeo = res.geo(new THREE.CylinderGeometry(1, 1, height, 12).scale(plan.mastChord, 1, plan.mastThick).translate(-plan.mastChord * 0.3, height / 2, 0));
    this.boomGeo = res.geo(new THREE.CylinderGeometry(plan.boomRadius, plan.boomRadius, 1, 8).rotateZ(Math.PI / 2));
    this.bagGeo = res.geo(new THREE.BoxGeometry(1, plan.boomRadius * 5, plan.boomRadius * 4));
    this.flagGeo = res.geo(makeBurgeeGeometry());
    this.sparMat = res.mat(new THREE.MeshStandardMaterial({ color: new THREE.Color(spar), roughness: 0.4, metalness: 0.45 }), 1);
    this.bagMat = res.mat(new THREE.MeshStandardMaterial({ color: new THREE.Color('#1d2a44'), roughness: 0.85 }), 0.3);
    this.mainMat = res.mat(new THREE.MeshStandardMaterial({ color: 0xffffff, roughness: 0.85, side: THREE.DoubleSide, map: res.tex(makeSailTexture(mainStyle)) }), 0.35);
    this.jibMat = res.mat(new THREE.MeshStandardMaterial({ color: 0xffffff, roughness: 0.85, side: THREE.DoubleSide, map: res.tex(makeSailTexture(jibStyle)) }), 0.35);
    this.bigSails = plan.bigSails ? new BigSailKit(res, shaper, plan.bigSails, this.jibMat, plan.boomRadius * 0.6) : null;
    this.sheetMat = res.mat(new THREE.LineBasicMaterial({ color: 0x23272d }));
    const wireMat = res.mat(new THREE.LineBasicMaterial({ color: 0x1a1d22, transparent: true, opacity: 0.55 }));
    this.standing = new THREE.Group();
    for (const [a, b] of wires) {
      this.standing.add(new THREE.Line(res.geo(new THREE.BufferGeometry().setFromPoints([a, b])), wireMat));
    }
    this.mainUv = shaper.sailUv(...plan.mainSegments);
    this.jibUv = shaper.sailUv(...plan.jibSegments);
  }

  create(visual: BoatVisual, boatId: string): RigParts {
    const plan = this.plan;
    const mast = new THREE.Mesh(this.mastGeo, this.sparMat);
    mast.position.set(plan.mastX, plan.mastFoot, 0);
    const boom = new THREE.Mesh(this.boomGeo, this.sparMat);
    const main = this.shaper.makeSailMesh(this.mainMat, ...plan.mainSegments);
    const jib = this.shaper.makeSailMesh(this.jibMat, ...plan.jibSegments);
    const mainSheet = makeDynamicLine(this.sheetMat);
    const jibSheet = makeDynamicLine(this.sheetMat);
    const bag = plan.lazyBag ? new THREE.Mesh(this.bagGeo, this.bagMat) : null;
    const flagMat = identityMaterial(boatId);
    const flag = new THREE.Mesh(this.flagGeo, flagMat);
    flag.position.set(plan.mastX, plan.mastTop - 0.03 * plan.flagScale, 0);
    flag.scale.setScalar(plan.flagScale);
    visual.rig.add(this.standing.clone(), mast, boom, main, jib, mainSheet, jibSheet, flag);
    if (bag) {
      visual.rig.add(bag);
    }
    visual.flag = flag;
    return new RigParts(mast, boom, main, jib, mainSheet, jibSheet, bag, flagMat, this.bigSails?.create(visual.rig) ?? null);
  }

  update(r: RigParts, p: RigParams): void {
    const plan = this.plan;
    const shape = this.shape;
    r.big?.update(p);
    const showMain = !p.sailsHidden && p.mainDeploy > 0.05;
    const boomAngle = showMain ? 0.12 + (1 - p.mainSheet) * 0.95 : 0.04;
    const tack = this.vTack.set(plan.mastX, plan.boomY, 0);
    const dir = this.vDir.set(-Math.cos(boomAngle), 0, p.lee * Math.sin(boomAngle));
    const end = this.vEnd.copy(tack).addScaledVector(dir, plan.boomLength);
    r.boom.visible = !p.sparsHidden;
    this.shaper.alignX(r.boom, tack, end);
    // A wing mast turns its section to the flow along the main.
    r.mast.rotation.y = plan.rotates && showMain ? p.lee * boomAngle * 0.85 : 0;
    r.main.visible = showMain;
    r.mainSheet.visible = showMain;
    if (showMain) {
      const set = 0.1 + 0.9 * clamp01(p.mainDeploy);
      const clew = this.vClew.copy(tack).addScaledVector(dir, plan.boomLength * set);
      const head = this.vHead.set(plan.mastX, plan.boomY + plan.mainRise * set, 0);
      const power = p.mainDeploy * (0.35 + 0.65 * p.mainSheet);
      shape.leewardSign = p.lee;
      shape.belly = p.mainLuff ? 0.04 * plan.mainBelly / 0.24 : plan.mainBelly * power * p.camberScale;
      shape.flutter = p.mainLuff ? 0.1 * p.gust * plan.mainBelly / 0.24 : 0.015;
      shape.phase = p.t;
      shape.twist = 0.1;
      shape.roach = plan.roach;
      this.shaper.shapeTriangle(r.main, this.mainUv, tack, head, clew, shape);
      setLine(r.mainSheet, end, plan.sheetTo);
    }
    if (r.bag) {
      r.bag.visible = !showMain && !p.sparsHidden;
      if (r.bag.visible) {
        this.shaper.alignX(r.bag, tack, end);
        r.bag.position.y += plan.boomRadius * 2.5;
      }
    }

    const rolled = clamp01(p.jibDeploy);
    const showJib = !p.sailsHidden && rolled > 0.02;
    r.jib.visible = showJib;
    r.jibSheet.visible = showJib;
    if (showJib) {
      const angle = 0.22 + (1 - p.jibSheet) * 0.85;
      const t = plan.jibTack;
      const full = this.vFull.set(t.x - Math.cos(angle) * plan.jibFoot, plan.jibClewY, p.jibSide * Math.sin(angle) * plan.jibFoot);
      const set = 0.1 + 0.9 * rolled;
      const head = this.vHead.copy(t).lerp(plan.jibHead, set);
      const clew = this.vClew.copy(t).lerp(full, set);
      const power = rolled * (0.4 + 0.6 * p.jibSheet);
      shape.leewardSign = p.jibSide;
      shape.belly = p.jibLuff ? 0.05 * plan.jibBelly / 0.3 : plan.jibBelly * power * p.camberScale;
      shape.flutter = p.jibLuff ? 0.12 * p.gust * plan.jibBelly / 0.3 : 0.02;
      shape.phase = p.t + 1.7;
      shape.twist = 0.2;
      shape.roach = 0;
      this.shaper.shapeTriangle(r.jib, this.jibUv, t, head, clew, shape);
      setLine(r.jibSheet, clew, this.vLead.set(plan.fairlead.x, plan.fairlead.y, p.jibSide * plan.fairlead.z));
    }
  }
}

// ---- engines and lights ----------------------------------------------------------------

/** Inboard engines: wash at each transom (thrown forward going astern) and exhaust puffs while they run. */
class InboardKit {
  private readonly washGeo: THREE.BufferGeometry;
  private readonly washMat: THREE.Material;
  private readonly puffMat: THREE.SpriteMaterial;

  constructor(
    res: ModelResources,
    /** Transoms (model units: x, z) and the wash size (world units). */
    private readonly transoms: readonly (readonly [number, number])[],
    private readonly size: number,
  ) {
    this.washGeo = res.geo(new THREE.CircleGeometry(0.5, 20).rotateX(-Math.PI / 2));
    this.washMat = res.mat(new THREE.MeshBasicMaterial({ color: 0xf4fbff, alphaMap: res.tex(makeWashTexture()), transparent: true, opacity: 0.85, depthWrite: false }));
    this.puffMat = res.mat(new THREE.SpriteMaterial({ map: res.tex(makeSoftDot('rgba(120, 124, 130, 1)')), transparent: true, opacity: 0.25, depthWrite: false }));
  }

  /** The engines of one boat; their wash rides in the boat's level frame (world units). */
  create(group: THREE.Group): InboardEngines {
    const washes = this.transoms.map(([x, z]) => {
      const wash = new THREE.Mesh(this.washGeo, this.washMat);
      wash.position.set(x * BOAT_SCALE, 0.02, z * BOAT_SCALE);
      wash.renderOrder = 3;
      wash.userData['noShadow'] = true;
      wash.visible = false;
      group.add(wash);
      return wash;
    });
    const puffs = this.transoms.map(() => {
      const puff = new THREE.Sprite(this.puffMat);
      puff.visible = false;
      group.add(puff);
      return puff;
    });
    return new InboardEngines(washes, puffs, this.transoms, this.size);
  }
}

class InboardEngines {
  private wash = 0;
  private forward = 0;

  constructor(
    private readonly washes: THREE.Mesh[],
    private readonly puffs: THREE.Sprite[],
    private readonly transoms: readonly (readonly [number, number])[],
    private readonly size: number,
  ) {}

  update(p: RigParams): void {
    const running = p.engineOn && !p.sunk && !p.capsized;
    const lever = running && Number.isFinite(p.throttle) ? Math.max(-1, Math.min(1, p.throttle)) : 0;
    const ease = Math.min(1, 3 * p.dt);
    this.wash += ((running ? 0.25 + 0.75 * Math.abs(lever) : 0) - this.wash) * ease;
    this.forward += ((lever < 0 ? 1 : 0) - this.forward) * ease;
    const w = this.wash;
    const flick = 1 + 0.08 * Math.sin(p.t * 23) + 0.05 * Math.sin(p.t * 37);
    for (let i = 0; i < this.washes.length; i++) {
      const mesh = this.washes[i];
      mesh.visible = w > 0.02;
      if (mesh.visible) {
        const k = this.size * (0.4 + 0.6 * w);
        mesh.scale.set(k * (2.2 - 0.6 * this.forward) * flick, 1, k * (1 + 0.4 * this.forward));
        mesh.position.x = this.transoms[i][0] * BOAT_SCALE + this.size * (-(0.35 + 0.5 * w) * (1 - this.forward) + (0.25 + 0.3 * w) * this.forward);
      }
      const puff = this.puffs[i];
      puff.visible = running && p.richFx;
      if (puff.visible) {
        const f = (((p.t * 1.1 + i * 0.5) % 1) + 1) % 1;
        puff.position.set(this.transoms[i][0] * BOAT_SCALE - this.size * (0.1 + 0.3 * f), (0.18 + 0.3 * f) * this.size, this.transoms[i][1] * BOAT_SCALE);
        puff.scale.setScalar(this.size * (0.15 + 0.4 * f) * Math.sin(Math.PI * f));
      }
    }
  }
}

/**
 * Cabin and deck lighting of the cruising cat: the windows glow warm through
 * the night (an additive overlay, so the daytime dark glass stays as it is),
 * deck lamps, and blue underwater lights off the transoms. Shared materials:
 * every boat burns them alike with the dusk.
 */
class CabinLights {
  readonly glowMat: THREE.MeshBasicMaterial;
  readonly lampMat: THREE.SpriteMaterial;
  readonly underwaterMat: THREE.MeshBasicMaterial;
  readonly discGeo: THREE.BufferGeometry;

  constructor(res: ModelResources) {
    this.glowMat = res.mat(new THREE.MeshBasicMaterial({ color: new THREE.Color('#ffcf8a'), transparent: true, opacity: 0, depthWrite: false, blending: THREE.AdditiveBlending }));
    this.lampMat = res.mat(
      new THREE.SpriteMaterial({ map: res.tex(makeLampTexture()), color: new THREE.Color('#ffe2b0'), transparent: true, opacity: 0, depthWrite: false, blending: THREE.AdditiveBlending }),
    );
    this.underwaterMat = res.mat(
      new THREE.MeshBasicMaterial({ color: new THREE.Color('#38b6ff'), alphaMap: res.tex(makeSoftDot('rgba(255, 255, 255, 1)')), transparent: true, opacity: 0, depthWrite: false, blending: THREE.AdditiveBlending }),
    );
    this.discGeo = res.geo(new THREE.CircleGeometry(0.5, 20).rotateX(-Math.PI / 2));
  }

  /** The same for every boat (the dusk); a boat that is down hides its own lights. */
  setLamps(lamps: number): void {
    const k = clamp01((lamps - 0.05) * 1.3);
    this.glowMat.opacity = 0.85 * k;
    this.lampMat.opacity = k;
    this.underwaterMat.opacity = 0.7 * k;
  }
}

function noShadow(o: THREE.Object3D): THREE.Object3D {
  o.userData['noShadow'] = true;
  o.renderOrder = 3;
  return o;
}

// ---- crew ----------------------------------------------------------------------------------

/** Joints of one crew figure (platform frame), posed into a scaled rider root. */
export class Crew {
  readonly root = new THREE.Group();
  readonly rider: Rider;
  readonly footA = new THREE.Vector3();
  readonly footB = new THREE.Vector3();
  readonly hip = new THREE.Vector3();
  readonly shoulders = new THREE.Vector3();
  readonly axis = new THREE.Vector3(1, 0, 0);
  readonly handA = new THREE.Vector3();
  readonly handB = new THREE.Vector3();
  private readonly joints = [this.footA, this.footB, this.hip, this.shoulders, this.handA, this.handB];

  constructor(kit: RiderKit) {
    this.rider = new Rider(kit);
    this.root.scale.setScalar(CREW_SCALE);
    this.root.add(this.rider.group);
  }

  /** Applies the joints (set in the platform frame) to the figure. */
  apply(shaper: SailShaper): void {
    for (const v of this.joints) {
      v.multiplyScalar(1 / CREW_SCALE);
    }
    this.rider.pose(shaper, this.footA, this.footB, this.hip, this.shoulders, this.axis, this.handA, this.handB);
  }

  /** A figure standing upright at (x, y, z), facing the bow. */
  stand(shaper: SailShaper, x: number, y: number, z: number): void {
    const s = CREW_SCALE;
    this.footA.set(x, y, z + 0.05 * s);
    this.footB.set(x, y, z - 0.05 * s);
    this.hip.set(x, y + LEG * s, z);
    this.shoulders.set(x + 0.02, y + (LEG + 0.3) * s, z);
    this.axis.set(0, 0, 1);
    this.handA.set(x + 0.08, y + LEG * s + 0.02, z + 0.12 * s);
    this.handB.set(x + 0.08, y + LEG * s + 0.02, z - 0.12 * s);
    this.apply(shaper);
  }
}

// ---- the beach catamaran ---------------------------------------------------------------

export const CAT_L = vesselModelLength('catamaran');
const CAT_B = (CAT_L * VESSELS.catamaran.beam) / VESSELS.catamaran.length;
const CAT_HW = 0.075;
export const CAT_Z = CAT_B / 2 - CAT_HW;
const CAT_BOW = CAT_L / 2;
export const CAT_STERN = -CAT_L / 2;
const CAT_DECK = 0.15;
export const CAT_FRONT_BEAM = CAT_L * 0.16;
const CAT_REAR_BEAM = -CAT_L * 0.34;
const CAT_HOUND = 2.2;
const CAT_PLAN: SailPlan = {
  mastX: CAT_FRONT_BEAM,
  mastFoot: CAT_DECK + 0.02,
  mastTop: 2.92,
  mastChord: 0.055,
  mastThick: 0.025,
  rotates: true,
  boomY: CAT_DECK + 0.3,
  boomLength: 0.95,
  boomRadius: 0.02,
  mainRise: 2.42,
  roach: 0.32,
  mainBelly: 0.24,
  jibTack: new THREE.Vector3(CAT_BOW - 0.14, CAT_DECK + 0.08, 0),
  jibHead: new THREE.Vector3(CAT_FRONT_BEAM + 0.01, 2.12, 0),
  jibFoot: 0.55,
  jibClewY: CAT_DECK + 0.2,
  jibBelly: 0.3,
  sheetTo: new THREE.Vector3(CAT_REAR_BEAM, CAT_DECK + 0.04, 0),
  fairlead: new THREE.Vector3(CAT_FRONT_BEAM - 0.04, CAT_DECK + 0.04, 0.24),
  mainSegments: [8, 14],
  jibSegments: [5, 10],
  flagScale: 0.7,
  lazyBag: false,
};
/** Fully battened, with the colourful foot of a beach cat's sails. */
const CAT_SAIL: SailTextureStyle = { ...SLOOP_SAIL, footBand: '#e0452f' };
const CAT_LABEL_Y = CAT_PLAN.mastTop * BOAT_SCALE + 0.28;
const CAT_SPRAY: SprayLayout = { x: CAT_L * 0.28 * BOAT_SCALE, halfBeam: CAT_HW * BOAT_SCALE, length: 0.3, height: 0.1, reach: 0.16, tailX: 0, tailLength: 0, tailHeight: 0 };
/** Spray off the bows from this speed (world units / s). */
const CAT_SPRAY_SPEED = 2.4;

class CatamaranDriver implements VesselDriver {
  constructor(
    private readonly kit: CatamaranKit,
    readonly platform: THREE.Group,
    readonly rig: RigParts,
    readonly stripeMat: THREE.Material,
    readonly helm: Crew,
    readonly crew: Crew,
    readonly trapeze: THREE.Line,
    readonly sprays: readonly [PlaningSpray, PlaningSpray],
  ) {}

  update(p: RigParams): void {
    this.kit.update(this, p);
  }

  dispose(): void {
    this.rig.dispose();
    this.stripeMat.dispose();
    this.trapeze.geometry.dispose();
  }
}

/**
 * The beach catamaran (Hobie 16 / F18 class, 5.2 m): two slender white hulls
 * with a stripe in the boat's colour, a mesh trampoline between the aluminium
 * beams, a rotating wing mast, a fully battened main and a jib on the bridle,
 * twin rudders on a tiller bar, a crew of two - the helm on the windward hull,
 * the crew out on the trapeze when the windward hull flies. Spray comes off
 * the bows at speed (off the leeward one alone with a hull up).
 */
export class CatamaranKit implements VesselKit {
  readonly hull: THREE.Group;
  readonly hullGlow: THREE.Group;
  private readonly rig: MultihullRig;
  private readonly riders: RiderKit;
  private readonly stripeGeo: [THREE.BufferGeometry, THREE.BufferGeometry];
  private readonly trapezeMat: THREE.Material;
  private readonly hound = new THREE.Vector3(CAT_PLAN.mastX, CAT_HOUND, 0);

  constructor(
    private readonly res: ModelResources,
    private readonly shaper: SailShaper,
    private readonly sprayKit: SprayKit,
    /** The class the visuals are built for (the same boat on foils is 'foilcat'). */
    private readonly vessel: VesselClass = 'catamaran',
  ) {
    const lines = {
      xStern: CAT_STERN,
      xBow: CAT_BOW,
      stations: 18,
      sectionPoints: 11,
      halfBeam: (t: number) => CAT_HW * profile([[0, 0.7], [0.18, 0.95], [0.5, 1], [0.78, 0.82], [0.93, 0.42], [1, 0.03]], t),
      deckY: (t: number) => CAT_DECK + 0.05 * t * t,
      bottomY: (t: number) => -0.11 * Math.pow(Math.sin(Math.PI * Math.min(1, 0.06 + 0.9 * t)), 0.7),
      fullness: 1.5,
    };
    const { lofted, group } = buildHull(res, lines, '#c9d0d6', '#2a3139');
    this.hull = new THREE.Group();
    const last = lofted.rings[0].length - 1;
    for (const side of [1, -1]) {
      this.hull.add(...group.children.map((c) => c.clone().translateZ(side * CAT_Z)));
    }
    // Stripes in the boat's colour along each hull's outer sheer (per boat).
    this.stripeGeo = [
      res.geo(new THREE.TubeGeometry(gunwaleCurve(lofted.rings, 0, -0.012), 24, 0.012, 5, false).translate(0, 0, CAT_Z + 0.004)),
      res.geo(new THREE.TubeGeometry(gunwaleCurve(lofted.rings, last, -0.012), 24, 0.012, 5, false).translate(0, 0, -CAT_Z - 0.004)),
    ];
    const alu = res.mat(new THREE.MeshStandardMaterial({ color: new THREE.Color('#c3c9cf'), roughness: 0.35, metalness: 0.7 }), 1);
    const dark = res.mat(new THREE.MeshStandardMaterial({ color: new THREE.Color('#22272d'), roughness: 0.5 }), 0.5);
    const net = res.mat(new THREE.MeshStandardMaterial({ color: 0xffffff, map: res.tex(makeNetTexture()), roughness: 0.9, side: THREE.DoubleSide }), 0.2);
    for (const x of [CAT_FRONT_BEAM, CAT_REAR_BEAM]) {
      this.hull.add(bar(res, alu, new THREE.Vector3(x, CAT_DECK + 0.02, -CAT_Z - 0.02), new THREE.Vector3(x, CAT_DECK + 0.02, CAT_Z + 0.02), 0.022));
    }
    this.hull.add(netMesh(res, net, CAT_REAR_BEAM, CAT_FRONT_BEAM, -CAT_Z + CAT_HW * 0.6, CAT_Z - CAT_HW * 0.6, CAT_DECK + 0.015));
    // Kick-up rudders on the transoms, joined by the tiller bar.
    for (const side of [1, -1]) {
      this.hull.add(box(res, dark, 0.08, 0.26, 0.012, CAT_STERN - 0.01, -0.06, side * CAT_Z));
      this.hull.add(box(res, alu, 0.16, 0.012, 0.012, CAT_STERN + 0.07, CAT_DECK + 0.07, side * CAT_Z));
    }
    this.hull.add(bar(res, alu, new THREE.Vector3(CAT_STERN + 0.15, CAT_DECK + 0.07, -CAT_Z), new THREE.Vector3(CAT_STERN + 0.15, CAT_DECK + 0.07, CAT_Z), 0.008));
    this.hullGlow = res.glowHull(this.hull);

    const v = (x: number, y: number, z: number) => new THREE.Vector3(x, y, z);
    const tack = CAT_PLAN.jibTack;
    const wires: [THREE.Vector3, THREE.Vector3][] = [[tack, this.hound]];
    for (const s of [1, -1]) {
      wires.push([v(CAT_BOW - 0.04, CAT_DECK + 0.03, s * CAT_Z), tack], [this.hound, v(CAT_FRONT_BEAM - 0.02, CAT_DECK + 0.02, s * (CAT_Z + 0.05))]);
    }
    this.rig = new MultihullRig(res, shaper, CAT_PLAN, CAT_SAIL, { ...CAT_SAIL, battens: false, leechBand: true }, '#c7cdd3', wires);
    this.riders = new RiderKit(res);
    this.trapezeMat = res.mat(new THREE.LineBasicMaterial({ color: 0x1a1d22 }));
  }

  create(boatId: string, highlighted: boolean): BoatVisual {
    const hull = (highlighted ? this.hullGlow : this.hull).clone();
    const visual = new BoatVisual(this.vessel, hull, highlighted, CAT_LABEL_Y, 1);
    const platform = new THREE.Group();
    visual.body.remove(hull, visual.rig);
    platform.add(hull, visual.rig);
    visual.body.add(platform);
    visual.lightMount = platform;
    const rig = this.rig.create(visual, boatId);
    const stripeMat = this.res.styleOwned(identityMaterial(boatId), 0.8);
    platform.add(new THREE.Mesh(this.stripeGeo[0], stripeMat), new THREE.Mesh(this.stripeGeo[1], stripeMat));
    const helm = new Crew(this.riders);
    const crew = new Crew(this.riders);
    const trapeze = makeDynamicLine(this.trapezeMat);
    platform.add(helm.root, crew.root, trapeze);
    const seed = (hashId(boatId) % 100) * 0.37;
    const sprays: [PlaningSpray, PlaningSpray] = [new PlaningSpray(this.sprayKit, CAT_SPRAY, seed), new PlaningSpray(this.sprayKit, CAT_SPRAY, seed + 1.3)];
    sprays[0].group.position.z = CAT_Z * BOAT_SCALE;
    sprays[1].group.position.z = -CAT_Z * BOAT_SCALE;
    visual.group.add(sprays[0].group, sprays[1].group);
    visual.driver = new CatamaranDriver(this, platform, rig, stripeMat, helm, crew, trapeze, sprays);
    return visual;
  }

  update(d: CatamaranDriver, p: RigParams): void {
    liftPlatform(d.platform, p.heelRad, CAT_Z);
    this.rig.update(d.rig, p);
    const afloat = !p.sunk && !p.capsized;
    const flying = afloat && hullFlying(VESSELS.catamaran, p.heelRad * RAD2DEG);
    // The crew: on the windward side (the side away from the heel).
    const w = -p.lee;
    d.helm.root.visible = afloat;
    d.crew.root.visible = afloat;
    d.trapeze.visible = flying;
    if (afloat) {
      this.sitOnHull(d.helm, CAT_STERN + 0.42, w, 0.45);
      if (flying) {
        const c = d.crew;
        const out = w * (CAT_Z + CAT_HW);
        c.footA.set(0.02, CAT_DECK + 0.01, out);
        c.footB.set(-0.06, CAT_DECK + 0.01, out);
        c.hip.set(-0.02, CAT_DECK + 0.1, out + w * 0.27);
        c.shoulders.set(0, CAT_DECK + 0.17, out + w * 0.49);
        c.axis.set(1, 0, 0);
        c.handA.set(0.04, CAT_DECK + 0.32, out + w * 0.3);
        c.handB.set(-0.02, CAT_DECK + 0.3, out + w * 0.28);
        setLine(d.trapeze, this.hound, c.hip);
        c.apply(this.shaper);
      } else {
        this.sitOnHull(d.crew, CAT_L * 0.02, w, 0.15);
      }
    }
    const fast = afloat && !p.anchored && p.speed > CAT_SPRAY_SPEED;
    const power = clamp01((p.speed - CAT_SPRAY_SPEED) / 2.5);
    // sprays[0] rides the starboard hull: it is the windward one when w > 0.
    d.sprays[0].update(fast && !(flying && w > 0), power, p.t, p.dt);
    d.sprays[1].update(fast && !(flying && w < 0), power, p.t, p.dt);
  }

  // Sitting on the windward hull at `x`, facing inboard, feet on the trampoline, leaning out by `lean` (rad).
  private sitOnHull(c: Crew, x: number, w: number, lean: number): void {
    c.hip.set(x, CAT_DECK + 0.05, w * (CAT_Z + 0.03));
    c.footA.set(x + 0.2, CAT_DECK + 0.02, w * (CAT_Z - 0.2));
    c.footB.set(x + 0.08, CAT_DECK + 0.02, w * (CAT_Z - 0.22));
    c.shoulders.set(x + 0.05, CAT_DECK + 0.05 + 0.22 * Math.cos(lean), w * (CAT_Z + 0.03 + 0.22 * Math.sin(lean)));
    c.axis.set(1, 0, 0);
    c.handA.set(x + 0.16, CAT_DECK + 0.16, w * (CAT_Z - 0.1));
    c.handB.set(x - 0.06, CAT_DECK + 0.14, w * (CAT_Z - 0.12));
    c.apply(this.shaper);
  }
}

// ---- the cruising catamaran -------------------------------------------------------------

const LUX_L = vesselModelLength('luxcat');
const LUX_B = (LUX_L * VESSELS.luxcat.beam) / VESSELS.luxcat.length;
const LUX_HW = 0.27;
const LUX_Z = LUX_B / 2 - LUX_HW;
const LUX_BOW = LUX_L / 2;
const LUX_STERN = -LUX_L / 2;
const LUX_DECK = 0.5;
const BRIDGE_AFT = -LUX_L * 0.36;
const BRIDGE_FWD = LUX_L * 0.24;
const BRIDGE_TOP = 0.56;
const SALOON_AFT = -LUX_L * 0.2;
const SALOON_FWD = LUX_L * 0.13;
const SALOON_TOP = 1.25;
const SALOON_HALF = 1.05;
const HARDTOP_Y = 1.82;
const LUX_PLAN: SailPlan = {
  mastX: LUX_L * 0.08,
  mastFoot: SALOON_TOP,
  mastTop: 7.9,
  mastChord: 0.09,
  mastThick: 0.06,
  rotates: false,
  boomY: 2.02,
  boomLength: 2.3,
  boomRadius: 0.05,
  mainRise: 5.5,
  roach: 0.45,
  mainBelly: 0.3,
  jibTack: new THREE.Vector3(LUX_L * 0.47, LUX_DECK + 0.12, 0),
  jibHead: new THREE.Vector3(LUX_L * 0.08 + 0.02, 6.3, 0),
  jibFoot: 1.45,
  jibClewY: 0.98,
  jibBelly: 0.36,
  sheetTo: new THREE.Vector3(LUX_L * 0.08 - 2.15, HARDTOP_Y + 0.04, 0),
  fairlead: new THREE.Vector3(LUX_L * 0.08 + 0.55, SALOON_TOP + 0.03, 0),
  mainSegments: [8, 14],
  jibSegments: [6, 12],
  flagScale: 1.6,
  lazyBag: true,
  // Genoa on the forestay to the front beam; code zero and gennaker from the
  // masthead to a short sprit between the bows; sheets to the stern quarters.
  bigSails: {
    mastHead: new THREE.Vector3(LUX_L * 0.08, 7.85, 0),
    stayFoot: new THREE.Vector3(LUX_BOW - 0.1, LUX_DECK + 0.15, 0),
    stayHead: new THREE.Vector3(LUX_L * 0.08 + 0.03, 7.0, 0),
    sprit: new THREE.Vector3(LUX_BOW + 0.4, LUX_DECK + 0.1, 0),
    mastFoot: new THREE.Vector3(LUX_L * 0.08, SALOON_TOP, 0),
    quarter: new THREE.Vector3(LUX_STERN + 0.3, LUX_DECK + 0.12, LUX_Z + 0.2),
    genoaLead: new THREE.Vector3(LUX_L * 0.08 - 1.3, LUX_DECK + 0.12, LUX_Z),
  },
};
const LUX_LABEL_Y = LUX_PLAN.mastTop * BOAT_SCALE + 0.3;

class LuxCatDriver implements VesselDriver {
  constructor(
    private readonly kit: LuxCatKit,
    readonly platform: THREE.Group,
    readonly rig: RigParts,
    readonly stripeMat: THREE.Material,
    readonly engines: InboardEngines,
    /** Cabin glow and deck lamps, and the underwater lights: hidden while capsized or sunk. */
    readonly night: THREE.Object3D,
    readonly underwater: readonly THREE.Object3D[],
  ) {}

  update(p: RigParams): void {
    this.kit.update(this, p);
  }

  dispose(): void {
    this.rig.dispose();
    this.stripeMat.dispose();
  }
}

/**
 * The 15 m cruising catamaran: two white hulls with dark hull windows and a
 * sheer stripe in the boat's colour, a bridge deck carrying a saloon with a
 * raked, dark wraparound glazing, a flybridge under a hardtop with the helm
 * station and its helmsman, sunbeds and a trampoline forward, a dining table
 * and sofa in the aft cockpit, swim steps on both transoms. A fixed mast on
 * the saloon roof, a square-top main that drops into a lazy bag and a
 * self-tacking jib. Twin inboard diesels; at night the saloon glows, deck
 * lamps burn and blue lights shine under the transoms.
 */
export class LuxCatKit implements VesselKit {
  readonly hull: THREE.Group;
  readonly hullGlow: THREE.Group;
  private readonly rig: MultihullRig;
  private readonly inboard: InboardKit;
  private readonly lights: CabinLights;
  private readonly stripeGeo: [THREE.BufferGeometry, THREE.BufferGeometry];
  private readonly nightTemplate: THREE.Group;
  private readonly helmTemplate: THREE.Group;

  constructor(
    private readonly res: ModelResources,
    shaper: SailShaper,
  ) {
    const lines = {
      xStern: LUX_STERN,
      xBow: LUX_BOW,
      stations: 20,
      sectionPoints: 13,
      halfBeam: (t: number) => LUX_HW * profile([[0, 0.9], [0.15, 1], [0.62, 1], [0.86, 0.72], [0.97, 0.28], [1, 0.04]], t),
      deckY: (t: number) => LUX_DECK + 0.05 * t,
      bottomY: (t: number) => -0.3 * Math.pow(Math.sin(Math.PI * Math.min(1, 0.04 + 0.93 * t)), 0.45),
      fullness: 1.05,
    };
    const { lofted, group } = buildHull(res, lines, '#39424c', '#20262d');
    const last = lofted.rings[0].length - 1;
    const white = res.mat(new THREE.MeshStandardMaterial({ color: new THREE.Color('#f4f5f3'), roughness: 0.35 }), 0.9);
    const glass = res.mat(new THREE.MeshStandardMaterial({ color: new THREE.Color('#141c25'), roughness: 0.08, metalness: 0.4 }), 1.4);
    const teak = res.mat(new THREE.MeshStandardMaterial({ color: new THREE.Color('#a47447'), roughness: 0.75 }), 0.4);
    const cushion = res.mat(new THREE.MeshStandardMaterial({ color: new THREE.Color('#e9e1cf'), roughness: 0.9 }), 0.3);
    const steel = res.mat(new THREE.MeshStandardMaterial({ color: new THREE.Color('#d2d7dc'), roughness: 0.25, metalness: 0.85 }), 1);
    const dark = res.mat(new THREE.MeshStandardMaterial({ color: new THREE.Color('#262b31'), roughness: 0.5 }), 0.5);
    const net = res.mat(new THREE.MeshStandardMaterial({ color: 0xffffff, map: res.tex(makeNetTexture()), roughness: 0.9, side: THREE.DoubleSide }), 0.2);
    this.hull = new THREE.Group();
    for (const side of [1, -1]) {
      this.hull.add(...group.children.map((c) => c.clone().translateZ(side * LUX_Z)));
    }
    // Bridge deck, saloon (side profile extruded across), glazing.
    this.hull.add(box(res, white, BRIDGE_FWD - BRIDGE_AFT, BRIDGE_TOP - 0.4, 2 * LUX_Z, (BRIDGE_FWD + BRIDGE_AFT) / 2, (BRIDGE_TOP + 0.4) / 2, 0));
    const profileShape = new THREE.Shape();
    profileShape.moveTo(SALOON_AFT, BRIDGE_TOP);
    profileShape.lineTo(SALOON_FWD + 0.28, BRIDGE_TOP);
    profileShape.lineTo(SALOON_FWD, SALOON_TOP - 0.06);
    profileShape.lineTo(SALOON_FWD - 0.3, SALOON_TOP);
    profileShape.lineTo(SALOON_AFT, SALOON_TOP);
    profileShape.closePath();
    const saloonGeo = res.geo(new THREE.ExtrudeGeometry(profileShape, { depth: 2 * SALOON_HALF, bevelEnabled: false }).translate(0, 0, -SALOON_HALF));
    this.hull.add(new THREE.Mesh(saloonGeo, white));
    const windows = this.windowGeometry();
    for (const w of windows) {
      const m = new THREE.Mesh(w.geo, glass);
      m.position.copy(w.at);
      m.rotation.z = w.rz;
      this.hull.add(m);
    }
    // Hull windows (the owners' cabins).
    for (const side of [1, -1]) {
      for (const x of [-LUX_L * 0.2, LUX_L * 0.02, LUX_L * 0.2]) {
        this.hull.add(box(res, glass, 0.46, 0.06, 0.01, x, 0.3, side * (LUX_Z + LUX_HW * 0.98)));
      }
    }
    // Flybridge: hardtop on posts over the helm station.
    const flyX = SALOON_AFT + 0.6;
    this.hull.add(box(res, white, 1.5, 0.05, 1.9, flyX, HARDTOP_Y, 0));
    for (const [px, pz] of [[flyX - 0.68, 0.85], [flyX - 0.68, -0.85], [flyX + 0.62, 0.85], [flyX + 0.62, -0.85]]) {
      this.hull.add(bar(res, steel, new THREE.Vector3(px, SALOON_TOP, pz), new THREE.Vector3(px, HARDTOP_Y, pz), 0.02));
    }
    this.hull.add(box(res, white, 0.28, 0.28, 0.55, flyX + 0.25, SALOON_TOP + 0.14, 0.45));
    const wheel = new THREE.Mesh(res.geo(new THREE.TorusGeometry(0.1, 0.012, 6, 18).rotateY(Math.PI / 2)), steel);
    wheel.position.set(flyX + 0.06, SALOON_TOP + 0.38, 0.45);
    wheel.rotation.z = -0.5;
    this.hull.add(wheel);
    this.hull.add(box(res, cushion, 0.3, 0.12, 0.8, flyX - 0.35, SALOON_TOP + 0.06, 0.3));
    // Forward: sunbeds, a trampoline between the bows, the beam carrying the jib.
    for (const z of [0.42, -0.42]) {
      this.hull.add(box(res, cushion, 0.62, 0.07, 0.62, SALOON_FWD + 0.55, BRIDGE_TOP + 0.035, z));
    }
    this.hull.add(netMesh(res, net, BRIDGE_FWD, LUX_L * 0.46, -LUX_Z + LUX_HW * 0.7, LUX_Z - LUX_HW * 0.7, LUX_DECK + 0.02));
    this.hull.add(bar(res, dark, new THREE.Vector3(LUX_L * 0.46, LUX_DECK + 0.05, -LUX_Z), new THREE.Vector3(LUX_L * 0.46, LUX_DECK + 0.05, LUX_Z), 0.05));
    // Aft cockpit: a table and a U-shaped sofa; swim steps on each transom.
    const tableX = SALOON_AFT - 0.5;
    this.hull.add(bar(res, steel, new THREE.Vector3(tableX, BRIDGE_TOP, 0), new THREE.Vector3(tableX, BRIDGE_TOP + 0.22, 0), 0.03));
    this.hull.add(box(res, teak, 0.42, 0.03, 0.7, tableX, BRIDGE_TOP + 0.23, 0));
    this.hull.add(box(res, cushion, 0.18, 0.12, 1.4, tableX - 0.38, BRIDGE_TOP + 0.06, 0));
    for (const z of [0.62, -0.62]) {
      this.hull.add(box(res, cushion, 0.6, 0.12, 0.18, tableX, BRIDGE_TOP + 0.06, z));
    }
    for (const side of [1, -1]) {
      for (let k = 0; k < 3; k++) {
        this.hull.add(box(res, teak, 0.1, 0.03, LUX_HW * 1.6, LUX_STERN + 0.06 + k * 0.1, 0.12 + k * 0.12, side * LUX_Z));
      }
    }
    this.hullGlow = res.glowHull(this.hull);

    this.stripeGeo = [
      res.geo(new THREE.TubeGeometry(gunwaleCurve(lofted.rings, 0, -0.06), 30, 0.018, 5, false).translate(0, 0, LUX_Z + 0.006)),
      res.geo(new THREE.TubeGeometry(gunwaleCurve(lofted.rings, last, -0.06), 30, 0.018, 5, false).translate(0, 0, -LUX_Z - 0.006)),
    ];
    const plan = LUX_PLAN;
    const v = (x: number, y: number, z: number) => new THREE.Vector3(x, y, z);
    const hound = v(plan.mastX, 6.5, 0);
    const wires: [THREE.Vector3, THREE.Vector3][] = [[plan.jibTack, hound]];
    for (const s of [1, -1]) {
      wires.push([hound, v(plan.mastX - 0.35, BRIDGE_TOP, s * (LUX_Z + 0.1))], [v(plan.mastX, plan.mastTop - 0.1, 0), v(LUX_STERN + 0.1, LUX_DECK + 0.05, s * LUX_Z)]);
    }
    this.rig = new MultihullRig(res, shaper, plan, SLOOP_SAIL, { ...SLOOP_SAIL, battens: false, leechBand: true }, '#d8dde2', wires);
    this.inboard = new InboardKit(res, [[LUX_STERN, LUX_Z], [LUX_STERN, -LUX_Z]], 0.55);
    this.lights = new CabinLights(res);

    // Night: the glazing glows, lamps along the deck (shared, cloned per boat).
    this.nightTemplate = new THREE.Group();
    for (const w of windows) {
      const m = new THREE.Mesh(w.geo, this.lights.glowMat);
      m.position.copy(w.at).add(w.out);
      m.rotation.z = w.rz;
      this.nightTemplate.add(noShadow(m));
    }
    for (const [x, y, z] of [[flyX, HARDTOP_Y - 0.05, 0.6], [flyX, HARDTOP_Y - 0.05, -0.6], [tableX, BRIDGE_TOP + 0.5, 0.75], [tableX, BRIDGE_TOP + 0.5, -0.75], [SALOON_FWD + 0.5, BRIDGE_TOP + 0.12, 0.9], [SALOON_FWD + 0.5, BRIDGE_TOP + 0.12, -0.9]]) {
      const lamp = new THREE.Sprite(this.lights.lampMat);
      lamp.position.set(x, y, z);
      lamp.scale.setScalar(0.12);
      this.nightTemplate.add(noShadow(lamp));
    }
    // The helmsman at the wheel on the flybridge.
    const crew = new Crew(new RiderKit(res));
    const hx = flyX - 0.3;
    crew.hip.set(hx, SALOON_TOP + 0.14, 0.42);
    crew.footA.set(hx + 0.3, SALOON_TOP, 0.48);
    crew.footB.set(hx + 0.3, SALOON_TOP, 0.36);
    crew.shoulders.set(hx + 0.04, SALOON_TOP + 0.36, 0.42);
    crew.axis.set(0, 0, 1);
    crew.handA.set(flyX + 0.04, SALOON_TOP + 0.4, 0.5);
    crew.handB.set(flyX + 0.04, SALOON_TOP + 0.4, 0.38);
    crew.apply(shaper);
    this.helmTemplate = crew.root;
  }

  create(boatId: string, highlighted: boolean): BoatVisual {
    const hull = (highlighted ? this.hullGlow : this.hull).clone();
    const visual = new BoatVisual('luxcat', hull, highlighted, LUX_LABEL_Y, 1);
    const platform = new THREE.Group();
    const night = this.nightTemplate.clone();
    visual.body.remove(hull, visual.rig);
    platform.add(hull, visual.rig, night, this.helmTemplate.clone());
    visual.body.add(platform);
    visual.lightMount = platform;
    const rig = this.rig.create(visual, boatId);
    const stripeMat = this.res.styleOwned(identityMaterial(boatId), 0.8);
    platform.add(new THREE.Mesh(this.stripeGeo[0], stripeMat), new THREE.Mesh(this.stripeGeo[1], stripeMat));
    const underwater = [1, -1].map((side) => {
      const glow = new THREE.Mesh(this.lights.discGeo, this.lights.underwaterMat);
      glow.position.set((LUX_STERN + 0.1) * BOAT_SCALE, 0.03, side * LUX_Z * BOAT_SCALE);
      glow.scale.setScalar(0.9);
      visual.group.add(noShadow(glow));
      return glow;
    });
    const engines = this.inboard.create(visual.group);
    visual.driver = new LuxCatDriver(this, platform, rig, stripeMat, engines, night, underwater);
    return visual;
  }

  update(d: LuxCatDriver, p: RigParams): void {
    liftPlatform(d.platform, p.heelRad, LUX_Z);
    this.rig.update(d.rig, p);
    d.engines.update(p);
    this.lights.setLamps(p.lamps);
    const lit = !p.sunk && !p.capsized && p.lamps > 0.05;
    d.night.visible = lit;
    for (const glow of d.underwater) {
      glow.visible = lit;
    }
  }

  // The saloon glazing: wraparound side bands, the raked front, the aft doors.
  // `out`: offset of the night glow over each pane.
  private windowGeometry(): { geo: THREE.BufferGeometry; at: THREE.Vector3; rz: number; out: THREE.Vector3 }[] {
    const res = this.res;
    const out: { geo: THREE.BufferGeometry; at: THREE.Vector3; rz: number; out: THREE.Vector3 }[] = [];
    const sideGeo = res.geo(new THREE.BoxGeometry(SALOON_FWD - SALOON_AFT - 0.35, 0.3, 0.012));
    for (const s of [1, -1]) {
      out.push({ geo: sideGeo, at: new THREE.Vector3((SALOON_FWD + SALOON_AFT) / 2 - 0.12, 0.98, s * (SALOON_HALF + 0.004)), rz: 0, out: new THREE.Vector3(0, 0, s * 0.012) });
    }
    // Front: along the raked face, from the bridge deck line up to the roof.
    const ax = SALOON_FWD + 0.22;
    const ay = BRIDGE_TOP + 0.08;
    const bx = SALOON_FWD - 0.02;
    const by = SALOON_TOP - 0.1;
    const rake = Math.atan2(by - ay, bx - ax);
    const frontGeo = res.geo(new THREE.BoxGeometry(Math.hypot(bx - ax, by - ay), 0.012, 2 * SALOON_HALF - 0.2));
    const nx = Math.sin(rake);
    const ny = -Math.cos(rake);
    out.push({ geo: frontGeo, at: new THREE.Vector3((ax + bx) / 2 - nx * 0.006, (ay + by) / 2 - ny * 0.006, 0), rz: rake, out: new THREE.Vector3(-nx * 0.012, -ny * 0.012, 0) });
    out.push({ geo: res.geo(new THREE.BoxGeometry(0.012, 0.5, 1.5)), at: new THREE.Vector3(SALOON_AFT - 0.004, 0.86, 0), rz: 0, out: new THREE.Vector3(-0.012, 0, 0) });
    return out;
  }
}

// ---- the trimaran ------------------------------------------------------------------------

export const TRI_L = vesselModelLength('trimaran');
const TRI_B = (TRI_L * VESSELS.trimaran.beam) / VESSELS.trimaran.length;
const TRI_HW = 0.6;
const FLOAT_HW = 0.32;
export const FLOAT_Z = TRI_B / 2 - FLOAT_HW;
export const FLOAT_L = TRI_L * 0.84;
export const FLOAT_X = -TRI_L * 0.04;
const TRI_BOW = TRI_L / 2;
export const TRI_STERN = -TRI_L / 2;
const TRI_DECK = 0.62;
const ARM_FWD_X = TRI_L * 0.1;
const ARM_AFT_X = -TRI_L * 0.2;
const TRI_MAST_X = TRI_L * 0.07;
const TRI_PLAN: SailPlan = {
  mastX: TRI_MAST_X,
  mastFoot: TRI_DECK + 0.12,
  mastTop: 12.9,
  mastChord: 0.3,
  mastThick: 0.12,
  rotates: true,
  boomY: 1.75,
  boomLength: 4.4,
  boomRadius: 0.09,
  mainRise: 10.6,
  roach: 1.1,
  mainBelly: 0.55,
  jibTack: new THREE.Vector3(TRI_BOW + 1.05, 1.0, 0),
  jibHead: new THREE.Vector3(TRI_MAST_X + 0.05, 10.2, 0),
  jibFoot: 3.0,
  jibClewY: 1.45,
  jibBelly: 0.7,
  sheetTo: new THREE.Vector3(TRI_MAST_X - 4.5, TRI_DECK + 0.35, 0),
  fairlead: new THREE.Vector3(TRI_MAST_X - 0.8, TRI_DECK + 0.4, 1.7),
  mainSegments: [9, 16],
  jibSegments: [6, 14],
  flagScale: 2.4,
  lazyBag: false,
  // Code zero and gennaker from the masthead to the end of the long bowsprit,
  // sheeted to the floats' sterns.
  bigSails: {
    mastHead: new THREE.Vector3(TRI_MAST_X, 12.8, 0),
    stayFoot: new THREE.Vector3(TRI_BOW + 0.3, 0.95, 0),
    stayHead: new THREE.Vector3(TRI_MAST_X + 0.05, 11.0, 0),
    sprit: new THREE.Vector3(TRI_BOW + 1.65, 1.0, 0),
    mastFoot: new THREE.Vector3(TRI_MAST_X, TRI_DECK + 0.12, 0),
    quarter: new THREE.Vector3(TRI_STERN + 0.8, TRI_DECK + 0.35, FLOAT_Z * 0.92),
    genoaLead: new THREE.Vector3(TRI_MAST_X - 2.2, TRI_DECK + 0.3, FLOAT_Z * 0.55),
  },
};
/** Racing sails: dark grey laminate. */
const TRI_SAIL: SailTextureStyle = { cloth: '#3a3f47', seams: 'rgba(200, 210, 220, 0.18)', battens: true, verticalSeams: false, footBand: '#20242a', leechBand: false };
const TRI_LABEL_Y = TRI_PLAN.mastTop * BOAT_SCALE + 0.45;
const TRI_SPRAY: SprayLayout = { x: TRI_L * 0.32 * BOAT_SCALE, halfBeam: FLOAT_HW * BOAT_SCALE, length: 1.3, height: 0.42, reach: 0.6, tailX: 0, tailLength: 0, tailHeight: 0 };
const TRI_MAIN_SPRAY: SprayLayout = { x: TRI_L * 0.34 * BOAT_SCALE, halfBeam: TRI_HW * BOAT_SCALE * 0.8, length: 1.5, height: 0.5, reach: 0.7, tailX: 0, tailLength: 0, tailHeight: 0 };
const TRI_SPRAY_SPEED = 3;

/** How far out the hull a multihull pivots on lies (model units): its leeward hull / float. */
export const HULL_PIVOT_Z = { catamaran: CAT_Z, luxcat: LUX_Z, trimaran: FLOAT_Z } as const;

class TrimaranDriver implements VesselDriver {
  constructor(
    private readonly kit: TrimaranKit,
    readonly platform: THREE.Group,
    readonly rig: RigParts,
    readonly liveryMat: THREE.Material,
    readonly engines: InboardEngines,
    readonly sprays: readonly [PlaningSpray, PlaningSpray, PlaningSpray],
  ) {}

  update(p: RigParams): void {
    this.kit.update(this, p);
  }

  dispose(): void {
    this.rig.dispose();
    this.liveryMat.dispose();
  }
}

/**
 * The Ultim-class ocean racing trimaran: 32 m long, 23 m wide, its wing mast
 * 35 m tall. A slender main hull with a cockpit pod, two floats on arched
 * carbon crossarms, nets between them, foils and T-rudders, a livery in the
 * boat's colour, a square-top main and a solent on the bowsprit in dark
 * laminate, and a crew that looks tiny beside it all. It flies its windward
 * float in a breeze (the platform pivots on the leeward one); spray comes off
 * the leeward float and the main bow at speed.
 */
export class TrimaranKit implements VesselKit {
  readonly hull: THREE.Group;
  readonly hullGlow: THREE.Group;
  private readonly rig: MultihullRig;
  private readonly inboard: InboardKit;
  private readonly liveryGeos: THREE.BufferGeometry[] = [];
  private readonly crewTemplate: THREE.Group;

  constructor(
    private readonly res: ModelResources,
    shaper: SailShaper,
    private readonly sprayKit: SprayKit,
    /** The class the visuals are built for (the same boat on foils is 'foiltri'). */
    private readonly vessel: VesselClass = 'trimaran',
  ) {
    const main = buildHull(
      res,
      {
        xStern: TRI_STERN,
        xBow: TRI_BOW,
        stations: 24,
        sectionPoints: 13,
        halfBeam: (t: number) => TRI_HW * profile([[0, 0.72], [0.15, 0.95], [0.45, 1], [0.75, 0.78], [0.92, 0.38], [1, 0.03]], t),
        deckY: (t: number) => TRI_DECK + 0.3 * t * t,
        bottomY: (t: number) => -0.48 * Math.pow(Math.sin(Math.PI * Math.min(1, 0.05 + 0.92 * t)), 0.6),
        fullness: 1.25,
      },
      '#2a2f36',
      '#111418',
    );
    const float = buildHull(
      res,
      {
        xStern: FLOAT_X - FLOAT_L / 2,
        xBow: FLOAT_X + FLOAT_L / 2,
        stations: 22,
        sectionPoints: 11,
        halfBeam: (t: number) => FLOAT_HW * profile([[0, 0.6], [0.2, 0.95], [0.5, 1], [0.8, 0.75], [0.95, 0.3], [1, 0.03]], t),
        deckY: (t: number) => 0.5 + 0.25 * t * t,
        bottomY: (t: number) => -0.36 * Math.pow(Math.sin(Math.PI * Math.min(1, 0.05 + 0.92 * t)), 0.6),
        fullness: 1.35,
      },
      '#2a2f36',
      '#111418',
    );
    this.hull = new THREE.Group();
    this.hull.add(...main.group.children);
    for (const side of [1, -1]) {
      this.hull.add(...float.group.children.map((c) => c.clone().translateZ(side * FLOAT_Z)));
    }
    const carbon = res.mat(new THREE.MeshStandardMaterial({ color: new THREE.Color('#2b2f35'), roughness: 0.35, metalness: 0.3 }), 1);
    const white = res.mat(new THREE.MeshStandardMaterial({ color: new THREE.Color('#f2f3f4'), roughness: 0.3 }), 0.9);
    const glass = res.mat(new THREE.MeshStandardMaterial({ color: new THREE.Color('#131a22'), roughness: 0.08, metalness: 0.4 }), 1.4);
    const net = res.mat(new THREE.MeshStandardMaterial({ color: 0xffffff, map: res.tex(makeNetTexture()), roughness: 0.9, side: THREE.DoubleSide }), 0.2);
    // Arched crossarms from the main hull out to the floats.
    for (const [x, r] of [[ARM_FWD_X, 0.21], [ARM_AFT_X, 0.18]]) {
      for (const s of [1, -1]) {
        const curve = new THREE.CatmullRomCurve3([
          new THREE.Vector3(x, TRI_DECK + 0.12, s * 0.3),
          new THREE.Vector3(x, 1.55, s * 1.6),
          new THREE.Vector3(x - 0.05, 1.45, s * (FLOAT_Z - 1.2)),
          new THREE.Vector3(x - 0.1, 0.62, s * (FLOAT_Z - 0.1)),
        ]);
        this.hull.add(new THREE.Mesh(res.geo(new THREE.TubeGeometry(curve, 20, r, 8, false)), carbon));
      }
    }
    for (const s of [1, -1]) {
      this.hull.add(netMesh(res, net, ARM_AFT_X + 0.25, ARM_FWD_X - 0.25, s > 0 ? TRI_HW : -(FLOAT_Z - FLOAT_HW), s > 0 ? FLOAT_Z - FLOAT_HW : -TRI_HW, 1.05));
    }
    // Cockpit pod aft of the mast, its windscreen dark.
    const pod = new THREE.Mesh(res.geo(new THREE.SphereGeometry(1, 18, 10).scale(1.25, 0.42, 0.52)), white);
    pod.position.set(TRI_MAST_X - 1.7, TRI_DECK + 0.22, 0);
    this.hull.add(pod);
    const screen = new THREE.Mesh(res.geo(new THREE.SphereGeometry(1, 14, 8).scale(0.55, 0.25, 0.47)), glass);
    screen.position.set(TRI_MAST_X - 1.0, TRI_DECK + 0.36, 0);
    this.hull.add(screen);
    // Foils under the floats (the curved L) and T-rudders aft.
    for (const s of [1, -1]) {
      this.hull.add(box(res, carbon, 0.3, 1.3, 0.06, ARM_FWD_X, -0.75, s * (FLOAT_Z - 0.25)));
      this.hull.add(box(res, carbon, 0.3, 0.06, 0.7, ARM_FWD_X, -1.4, s * (FLOAT_Z - 0.55)));
      this.hull.add(box(res, carbon, 0.32, 0.9, 0.05, FLOAT_X - FLOAT_L / 2 + 0.25, -0.62, s * FLOAT_Z));
    }
    this.hull.add(box(res, carbon, 0.34, 1.0, 0.06, TRI_STERN + 0.3, -0.75, 0));
    this.hull.add(box(res, carbon, 0.3, 0.05, 0.9, TRI_STERN + 0.3, -1.25, 0));
    this.hullGlow = res.glowHull(this.hull);

    // Livery in the boat's colour: bands along the main hull and each float's outer side.
    const ml = main.lofted.rings[0].length - 1;
    const fl = float.lofted.rings[0].length - 1;
    this.liveryGeos.push(
      res.geo(new THREE.TubeGeometry(gunwaleCurve(main.lofted.rings, 0, -0.12), 40, 0.05, 6, false)),
      res.geo(new THREE.TubeGeometry(gunwaleCurve(main.lofted.rings, ml, -0.12), 40, 0.05, 6, false)),
      res.geo(new THREE.TubeGeometry(gunwaleCurve(float.lofted.rings, 0, -0.1), 36, 0.04, 6, false).translate(0, 0, FLOAT_Z + 0.01)),
      res.geo(new THREE.TubeGeometry(gunwaleCurve(float.lofted.rings, fl, -0.1), 36, 0.04, 6, false).translate(0, 0, -FLOAT_Z - 0.01)),
    );

    const plan = TRI_PLAN;
    const v = (x: number, y: number, z: number) => new THREE.Vector3(x, y, z);
    const hound = v(plan.mastX, 10.4, 0);
    const wires: [THREE.Vector3, THREE.Vector3][] = [[plan.jibTack, hound], [v(plan.mastX, 12.6, 0), v(TRI_BOW + 1.05, 1.0, 0)], [v(TRI_BOW - 0.3, TRI_DECK + 0.2, 0), plan.jibTack]];
    for (const s of [1, -1]) {
      wires.push([hound, v(ARM_FWD_X - 0.2, 0.75, s * (FLOAT_Z - 0.1))], [v(plan.mastX, 9.0, 0), v(ARM_AFT_X, 0.75, s * (FLOAT_Z - 0.1))]);
    }
    this.rig = new MultihullRig(res, shaper, plan, TRI_SAIL, { ...TRI_SAIL, battens: false }, '#30353c', wires);
    this.inboard = new InboardKit(res, [[TRI_STERN, 0]], 0.7);

    // A crew of three for scale: at the mast foot, by the pod and aft.
    const kit = new RiderKit(res);
    this.crewTemplate = new THREE.Group();
    for (const [x, z] of [[TRI_MAST_X - 0.35, 0.18], [TRI_MAST_X - 2.6, -0.15], [TRI_STERN + 1.4, 0.1]]) {
      const c = new Crew(kit);
      c.stand(shaper, x, TRI_DECK + 0.3 * Math.pow((x - TRI_STERN) / TRI_L, 2) + 0.01, z);
      this.crewTemplate.add(c.root);
    }
  }

  create(boatId: string, highlighted: boolean): BoatVisual {
    const hull = (highlighted ? this.hullGlow : this.hull).clone();
    const visual = new BoatVisual(this.vessel, hull, highlighted, TRI_LABEL_Y, 1);
    const platform = new THREE.Group();
    visual.body.remove(hull, visual.rig);
    platform.add(hull, visual.rig, this.crewTemplate.clone());
    visual.body.add(platform);
    visual.lightMount = platform;
    const rig = this.rig.create(visual, boatId);
    // Racing livery: the identity colour, glossy.
    const liveryMat = this.res.styleOwned(identityMaterial(boatId), 0.9);
    for (const g of this.liveryGeos) {
      platform.add(new THREE.Mesh(g, liveryMat));
    }
    const engines = this.inboard.create(visual.group);
    const seed = (hashId(boatId) % 100) * 0.37;
    const sprays: [PlaningSpray, PlaningSpray, PlaningSpray] = [
      new PlaningSpray(this.sprayKit, TRI_SPRAY, seed),
      new PlaningSpray(this.sprayKit, TRI_SPRAY, seed + 1.1),
      new PlaningSpray(this.sprayKit, TRI_MAIN_SPRAY, seed + 2.3),
    ];
    sprays[0].group.position.set(FLOAT_X * BOAT_SCALE, 0, FLOAT_Z * BOAT_SCALE);
    sprays[1].group.position.set(FLOAT_X * BOAT_SCALE, 0, -FLOAT_Z * BOAT_SCALE);
    visual.group.add(sprays[0].group, sprays[1].group, sprays[2].group);
    visual.driver = new TrimaranDriver(this, platform, rig, liveryMat, engines, sprays);
    return visual;
  }

  update(d: TrimaranDriver, p: RigParams): void {
    liftPlatform(d.platform, p.heelRad, FLOAT_Z);
    this.rig.update(d.rig, p);
    d.engines.update(p);
    const afloat = !p.sunk && !p.capsized;
    const flying = afloat && hullFlying(VESSELS.trimaran, p.heelRad * RAD2DEG);
    const fast = afloat && !p.anchored && p.speed > TRI_SPRAY_SPEED;
    const power = clamp01((p.speed - TRI_SPRAY_SPEED) / 6);
    const w = -p.lee;
    // sprays[0] rides the starboard float, the windward one when w > 0 (dry while it flies).
    d.sprays[0].update(fast && !(flying && w > 0), power, p.t, p.dt);
    d.sprays[1].update(fast && !(flying && w < 0), power, p.t, p.dt);
    d.sprays[2].update(fast && !flying, power, p.t, p.dt);
  }
}
