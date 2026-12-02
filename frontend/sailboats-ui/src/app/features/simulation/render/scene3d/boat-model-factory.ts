import * as THREE from 'three';
import { VesselClass } from '../../../../store/simulation/simulation.models';
import { clamp01 } from '../../shared/sim-math';
import { AircraftKit } from './aircraft-models';
import { BigSail, BigSailAnchors, BigSailKit } from './big-sail';
import { WindsurfKit } from './board-models';
import { KiteKit } from './kite-model';
import { BoatVisual, RigParams, VesselDriver, castShadows, collectCannonPivots } from './boat-visual';
import { FoilCatKit, FoilTriKit, KitefoilKit, MothKit, WindfoilKit, WingfoilKit } from './foil-models';
import { OmegaKit } from './dinghy-model';
import { IceKiteKit, IceWindsurfKit } from './ice-board-models';
import { IceboatKit } from './iceboat-model';
import { JetSkiKit } from './jetski-model';
import { SurfKit } from './surf-models';
import { ModelResources } from './model-resources';
import { MotorYachtKit } from './motoryacht-model';
import { CatamaranKit, LuxCatKit, TrimaranKit } from './multihull-models';
import { NAV_LIGHT_MOUNTS, NavLightKit } from './nav-lights';
import { OutboardKit, OutboardMotor } from './outboard-motor';
import { SprayKit } from './planing-spray';
import { QualityProfile } from './quality';
import { SLOOP_SAIL, SailShaper, createSailShape, makeDynamicLine, makeSailTexture, profile, setLine } from './sail-shaper';
import { SchoonerKit } from './schooner-model';
import { VesselKit, buildBroadside, identityMaterial, makeBurgeeGeometry } from './vessel-parts';

export { BoatVisual, createRigParams } from './boat-visual';
export type { RigParams } from './boat-visual';

// Hull lines (local units: +X = bow, +Y = up, +Z = starboard).
const STATIONS = 20; // stations along the length
const SECTION_POINTS = 13; // points across each U-shaped section
const X_STERN = -1.2;
const X_BOW = 1.42;
const COCKPIT_AFT = -1.06;
const COCKPIT_FWD = -0.3;
const COCKPIT_HALF_WIDTH = 0.22;

// Rig geometry (rig-local space).
const MAST_X = 0.25;
const BOOM_Y = 0.62;
const BOOM_LENGTH = 1.25;
const MAIN_HEAD_RISE = 2.9;
const JIB_TACK = new THREE.Vector3(1.3, 0.55, 0);
const JIB_FULL_HEAD = new THREE.Vector3(0.28, 3.55, 0);
const JIB_FOOT = 0.72;
const JIB_CLEW_Y = 0.82;
const MAINSHEET_TRAVELLER = new THREE.Vector3(-1.05, 0.42, 0);
const JIB_FAIRLEAD_X = -0.05;
const JIB_FAIRLEAD_Y = 0.46;
const JIB_FAIRLEAD_Z = 0.32;
const MAIN_SEGMENTS: [number, number] = [8, 14];
const JIB_SEGMENTS: [number, number] = [6, 12];
/** Name label height above the waterline (world units) for the yacht. */
const SLOOP_LABEL_Y = 2.03;

const Y_AXIS = new THREE.Vector3(0, 1, 0);

/**
 * Builds the boat models of every vessel class. Each class's static parts are
 * built once (on first use) and shared by all boats of that class, so boats
 * joining/leaving or a lake switch don't leak GPU memory; the player's hull
 * uses a cloned, faintly glowing material set.
 */
export class BoatModelFactory {
  private readonly res = new ModelResources();
  private readonly shaper = new SailShaper();
  private readonly kits = new Map<VesselClass, VesselKit>();
  private spray: SprayKit | null = null;
  private navLights: NavLightKit | null = null;

  constructor() {
    this.kits.set('sloop', new SloopKit(this.res, this.shaper));
  }

  createBoat(boatId: string, highlighted: boolean, vessel: VesselClass = 'sloop'): BoatVisual {
    const visual = this.kit(vessel).create(boatId, highlighted);
    // Navigation lights (and the anchor ball) ride in the body, heeling with the hull.
    const mount = NAV_LIGHT_MOUNTS[vessel];
    if (mount) {
      if (!this.navLights) {
        this.navLights = new NavLightKit(this.res);
      }
      const lights = this.navLights.create(mount);
      (visual.lightMount ?? visual.body).add(lights.group);
      visual.lights = lights;
    }
    // Hull, rig, sails, riders and kites cast shadows (only drawn on medium/high).
    castShadows(visual.group);
    return visual;
  }

  /** Swaps the hull between the normal and the player's glowing material set. */
  setHighlighted(visual: BoatVisual, highlighted: boolean): void {
    if (visual.highlighted === highlighted) {
      return;
    }
    const kit = this.kit(visual.vessel);
    const next = (highlighted ? kit.hullGlow : kit.hull).clone();
    castShadows(next);
    // Carry the current cannon elevation over to the new hull.
    const oldPivots = visual.cannonPivots;
    // Boards keep the hull inside a carry group with their deck decal.
    const parent = visual.hull.parent ?? visual.body;
    parent.remove(visual.hull);
    visual.hull = next;
    parent.add(next);
    visual.cannonPivots = collectCannonPivots(next);
    visual.cannonPivots.forEach((p, i) => {
      p.rotation.z = oldPivots[i]?.rotation.z ?? 0;
    });
    visual.highlighted = highlighted;
  }

  /** Reshapes the sails / rig / rider / kite of one boat and sets its lights for this frame. */
  updateRig(visual: BoatVisual, p: RigParams): void {
    visual.driver?.update(p);
    visual.lights?.update(p);
  }

  /** Per-quality material tuning (environment reflections on medium/high). */
  setQuality(profile: QualityProfile): void {
    this.res.setPbr(profile.pbr);
  }

  /** Sail / kite design textures alive (held by boats, or idle for a while): one per design, however many fly it. */
  get designTextures(): number {
    return this.res.sharedTextureCount;
  }

  /** Frees every shared geometry, material and texture of every class. */
  dispose(): void {
    this.res.dispose();
    this.spray?.dispose();
    this.spray = null;
    this.navLights = null; // its materials and textures were registered with `res`
    this.kits.clear();
  }

  private kit(vessel: VesselClass): VesselKit {
    let kit = this.kits.get(vessel);
    if (!kit) {
      switch (vessel) {
        case 'schooner':
          kit = new SchoonerKit(this.res, this.shaper);
          break;
        case 'omega':
          kit = new OmegaKit(this.res, this.shaper, this.sprayKit());
          break;
        case 'windsurf':
          kit = new WindsurfKit(this.res, this.shaper, this.sprayKit());
          break;
        case 'kite':
          kit = new KiteKit(this.res, this.shaper, this.sprayKit());
          break;
        case 'jetski':
          kit = new JetSkiKit(this.res, this.shaper, this.sprayKit());
          break;
        case 'surfing':
        case 'foilsurfing':
          kit = new SurfKit(this.res, this.shaper, vessel);
          break;
        case 'catamaran':
          kit = new CatamaranKit(this.res, this.shaper, this.sprayKit());
          break;
        case 'luxcat':
          kit = new LuxCatKit(this.res, this.shaper);
          break;
        case 'trimaran':
          kit = new TrimaranKit(this.res, this.shaper, this.sprayKit());
          break;
        case 'motoryacht':
          kit = new MotorYachtKit(this.res, this.shaper, this.sprayKit());
          break;
        case 'iceboat_dn':
        case 'iceboat_duo':
        case 'iceboat_classic':
          kit = new IceboatKit(this.res, this.shaper, vessel);
          break;
        case 'ice_windsurf':
          kit = new IceWindsurfKit(this.res, this.shaper, this.sprayKit());
          break;
        case 'ice_kite':
          kit = new IceKiteKit(this.res, this.shaper, this.sprayKit());
          break;
        case 'helicopter':
        case 'floatplane':
        case 'paraglider':
        case 'paramotor':
        case 'balloon':
          kit = new AircraftKit(this.res, vessel);
          break;
        case 'windfoil':
          kit = new WindfoilKit(this.res, this.shaper, this.sprayKit());
          break;
        case 'kitefoil':
          kit = new KitefoilKit(this.res, this.shaper, this.sprayKit());
          break;
        case 'wingfoil':
          kit = new WingfoilKit(this.res, this.shaper, this.sprayKit());
          break;
        case 'moth':
          kit = new MothKit(this.res, this.shaper, this.sprayKit());
          break;
        case 'foilcat':
          kit = new FoilCatKit(this.res, this.shaper, this.sprayKit());
          break;
        case 'foiltri':
          kit = new FoilTriKit(this.res, this.shaper, this.sprayKit());
          break;
        default:
          kit = this.kits.get('sloop') as VesselKit;
      }
      this.kits.set(vessel, kit);
    }
    return kit;
  }

  private sprayKit(): SprayKit {
    if (!this.spray) {
      this.spray = new SprayKit();
    }
    return this.spray;
  }
}

// ---- the yacht (sloop) ------------------------------------------------------

/** The yacht's moving parts: deforming sails, boom, furler, sheets, burgee. */
class SloopDriver implements VesselDriver {
  constructor(
    private readonly kit: SloopKit,
    readonly main: THREE.Mesh,
    readonly mainUv: Float32Array,
    readonly jib: THREE.Mesh,
    readonly jibUv: Float32Array,
    readonly boom: THREE.Mesh,
    readonly furl: THREE.Mesh,
    readonly flagMat: THREE.MeshStandardMaterial,
    readonly mainSheet: THREE.Line,
    readonly mainOuthaul: THREE.Line,
    readonly jibSheet: THREE.Line,
    readonly motor: OutboardMotor,
    readonly big: BigSail,
  ) {}

  update(p: RigParams): void {
    this.kit.updateRig(this, p);
    this.big.update(p);
    this.motor.update(p);
  }

  dispose(): void {
    this.main.geometry.dispose();
    this.jib.geometry.dispose();
    this.mainSheet.geometry.dispose();
    this.mainOuthaul.geometry.dispose();
    this.jibSheet.geometry.dispose();
    this.big.dispose();
    this.flagMat.dispose();
  }
}

/** The yacht's big headsails: genoa on the forestay, the nylon ones from the masthead to a short bow prod. */
const SLOOP_BIG_SAILS: BigSailAnchors = {
  mastHead: new THREE.Vector3(MAST_X, 3.68, 0),
  stayFoot: JIB_TACK,
  stayHead: JIB_FULL_HEAD,
  sprit: new THREE.Vector3(1.55, 0.6, 0),
  mastFoot: new THREE.Vector3(MAST_X, 0.5, 0),
  quarter: new THREE.Vector3(-1.15, 0.5, 0.4),
  genoaLead: new THREE.Vector3(-0.45, 0.47, 0.36),
};

/** The original yacht: lofted hull, flush deck, cockpit, rails, four guns, Bermuda sloop rig. */
class SloopKit implements VesselKit {
  readonly hull: THREE.Group;
  readonly hullGlow: THREE.Group;

  // Shared rig parts.
  private readonly mastGeo: THREE.BufferGeometry;
  private readonly boomGeo: THREE.BufferGeometry;
  private readonly flagGeo: THREE.BufferGeometry;
  private readonly spreadGeo: THREE.BufferGeometry;
  private readonly furlGeo: THREE.BufferGeometry;
  private readonly wireGeos: THREE.BufferGeometry[] = [];
  private readonly mastMat: THREE.Material;
  private readonly sailMat: THREE.Material;
  private readonly jibMat: THREE.Material;
  /** Genoa, gennaker and spinnaker (one per boat from this kit). */
  private readonly bigSails: BigSailKit;
  private readonly wireMat: THREE.Material;
  private readonly spreadMat: THREE.Material;
  private readonly sheetMat: THREE.Material;
  private readonly furlPosition = new THREE.Vector3();
  private readonly furlQuaternion = new THREE.Quaternion();
  private readonly outboard: OutboardKit;

  // Scratch for the per-frame rig update (no allocation per frame).
  private readonly vTack = new THREE.Vector3();
  private readonly vBoomDir = new THREE.Vector3();
  private readonly vBoomEnd = new THREE.Vector3();
  private readonly vClew = new THREE.Vector3();
  private readonly vHead = new THREE.Vector3();
  private readonly vFullClew = new THREE.Vector3();
  private readonly vFairlead = new THREE.Vector3();
  private readonly shape = createSailShape();

  constructor(
    private readonly res: ModelResources,
    private readonly shaper: SailShaper,
  ) {
    this.hull = this.buildHull();
    this.hullGlow = res.glowHull(this.hull);

    // Mast: tall and slim (masthead ~1.4x the hull length above the waterline).
    this.mastMat = res.mat(new THREE.MeshStandardMaterial({ color: new THREE.Color('#d8dde2'), roughness: 0.45, metalness: 0.4 }));
    this.mastGeo = res.geo(new THREE.CylinderGeometry(0.026, 0.038, 3.85, 10));
    // Boom: unit-length spar along local X, re-aimed and scaled every frame.
    const boomGeo = new THREE.CylinderGeometry(0.035, 0.035, 1, 6);
    boomGeo.rotateZ(Math.PI / 2);
    this.boomGeo = res.geo(boomGeo);

    // Sails: white canvas with a batten/panel texture; the jib adds a leech tape.
    const sailTex = res.tex(makeSailTexture(SLOOP_SAIL));
    const jibTex = res.tex(makeSailTexture({ ...SLOOP_SAIL, leechBand: true }));
    this.sailMat = res.mat(new THREE.MeshStandardMaterial({ color: new THREE.Color('#ffffff'), roughness: 0.9, side: THREE.DoubleSide, map: sailTex }));
    this.jibMat = res.mat(new THREE.MeshStandardMaterial({ color: new THREE.Color('#ffffff'), roughness: 0.9, side: THREE.DoubleSide, map: jibTex }));
    this.bigSails = new BigSailKit(res, shaper, SLOOP_BIG_SAILS, this.jibMat, 0.018);

    // Masthead burgee: a small triangular pennant (per-boat colour material).
    this.flagGeo = res.geo(makeBurgeeGeometry());

    // Standing rigging (forestay, backstay, cap shrouds over the spreaders):
    // fixed wires that hold the mast up; they heel with the boat.
    const mastHead = new THREE.Vector3(MAST_X, 3.68, 0);
    const bowTack = new THREE.Vector3(1.34, 0.34, 0);
    const sternPlate = new THREE.Vector3(-1.14, 0.42, 0);
    const chainPort = new THREE.Vector3(0.12, 0.34, 0.44);
    const chainStbd = new THREE.Vector3(0.12, 0.34, -0.44);
    const spreadPort = new THREE.Vector3(MAST_X, 2.5, 0.3);
    const spreadStbd = new THREE.Vector3(MAST_X, 2.5, -0.3);
    this.wireMat = res.mat(new THREE.LineBasicMaterial({ color: 0x1a140a, transparent: true, opacity: 0.5 }));
    for (const [a, b] of [
      [bowTack, mastHead], // forestay (jib luff rides this)
      [mastHead, sternPlate], // backstay
      [mastHead, spreadPort],
      [spreadPort, chainPort],
      [mastHead, spreadStbd],
      [spreadStbd, chainStbd],
    ]) {
      this.wireGeos.push(res.geo(new THREE.BufferGeometry().setFromPoints([a, b])));
    }

    // Spreaders: short struts pushing the shrouds outboard.
    this.spreadMat = res.mat(new THREE.MeshStandardMaterial({ color: new THREE.Color('#3a2a12'), roughness: 0.8 }));
    const spreadGeo = new THREE.CylinderGeometry(0.02, 0.02, 0.56, 5);
    spreadGeo.rotateX(Math.PI / 2);
    this.spreadGeo = res.geo(spreadGeo);

    // Roller-furling foil on the forestay: tapered roll (+Y = masthead end)
    // whose radius grows as the jib rolls away.
    const furlDir = mastHead.clone().sub(bowTack);
    this.furlGeo = res.geo(new THREE.CylinderGeometry(0.28, 1, furlDir.length(), 8));
    this.furlPosition.copy(bowTack).add(mastHead).multiplyScalar(0.5);
    this.furlQuaternion.setFromUnitVectors(Y_AXIS, furlDir.normalize());

    this.sheetMat = res.mat(new THREE.LineBasicMaterial({ color: 0x2b2317 }));
    // Small outboard on the transom, to starboard of the centreline (+Z).
    this.outboard = new OutboardKit(res, { x: X_STERN - 0.02, y: 0.3, z: 0.2, scale: 1 });
  }

  create(boatId: string, highlighted: boolean): BoatVisual {
    const hull = (highlighted ? this.hullGlow : this.hull).clone();
    const visual = new BoatVisual('sloop', hull, highlighted, SLOOP_LABEL_Y, 1);
    const motor = this.outboard.create();
    visual.body.add(motor.group);

    const mast = new THREE.Mesh(this.mastGeo, this.mastMat);
    mast.position.set(MAST_X, 1.9, 0);
    const boom = new THREE.Mesh(this.boomGeo, this.mastMat);
    const mainUv = this.shaper.sailUv(...MAIN_SEGMENTS);
    const main = this.shaper.makeSailMesh(this.sailMat, ...MAIN_SEGMENTS);
    const jibUv = this.shaper.sailUv(...JIB_SEGMENTS);
    const jib = this.shaper.makeSailMesh(this.jibMat, ...JIB_SEGMENTS);

    // Per-boat burgee colour (same hue as the 2D flag).
    const flagMat = identityMaterial(boatId);
    const flag = new THREE.Mesh(this.flagGeo, flagMat);
    flag.position.set(MAST_X, 3.74, 0);

    const spreaders = new THREE.Mesh(this.spreadGeo, this.spreadMat);
    spreaders.position.set(MAST_X, 2.5, 0);
    const furl = new THREE.Mesh(this.furlGeo, this.sailMat);
    furl.position.copy(this.furlPosition);
    furl.quaternion.copy(this.furlQuaternion);

    // Running rigging: endpoints re-set every frame from the live clew positions.
    const mainSheet = makeDynamicLine(this.sheetMat);
    const mainOuthaul = makeDynamicLine(this.sheetMat);
    const jibSheet = makeDynamicLine(this.sheetMat);

    visual.rig.add(mast, boom, main, jib, flag, spreaders, furl, mainSheet, mainOuthaul, jibSheet);
    for (const g of this.wireGeos) {
      visual.rig.add(new THREE.Line(g, this.wireMat));
    }
    visual.flag = flag;
    visual.driver = new SloopDriver(this, main, mainUv, jib, jibUv, boom, furl, flagMat, mainSheet, mainOuthaul, jibSheet, motor, this.bigSails.create(visual.rig));
    return visual;
  }

  /** Reshapes both sails, aims the boom and sets the running rigging. */
  updateRig(d: SloopDriver, p: RigParams): void {
    const shape = this.shape;
    // ---- Mainsail (grot) ----
    const showMain = !p.sailsHidden && p.mainDeploy > 0.05;
    d.main.visible = showMain;
    // The boom is a fixed-length spar hinged at the gooseneck.
    const boomAngle = showMain ? 0.12 + (1 - p.mainSheet) * 0.95 : 0.1;
    const tack = this.vTack.set(MAST_X, BOOM_Y, 0);
    const boomDir = this.vBoomDir.set(-Math.cos(boomAngle), 0, p.lee * Math.sin(boomAngle));
    const boomEnd = this.vBoomEnd.copy(tack).addScaledVector(boomDir, BOOM_LENGTH);
    d.boom.visible = !p.sparsHidden;
    this.shaper.alignX(d.boom, tack, boomEnd);
    if (showMain) {
      // In-mast furling: the sail shrinks toward the mast along BOTH the boom
      // (clew slides in) and the mast (head comes down) by the same factor, so
      // the triangle stays proportional with no stretching of the cloth.
      const set = 0.1 + 0.9 * p.mainDeploy;
      const clew = this.vClew.copy(tack).addScaledVector(boomDir, BOOM_LENGTH * set);
      const head = this.vHead.set(MAST_X, BOOM_Y + MAIN_HEAD_RISE * set, 0);
      const power = p.mainDeploy * (0.35 + 0.65 * p.mainSheet);
      shape.leewardSign = p.lee;
      shape.belly = p.mainLuff ? 0.05 : 0.36 * power * p.camberScale;
      shape.flutter = p.mainLuff ? 0.14 * p.gust : 0.02;
      shape.phase = p.t;
      shape.twist = 0.12;
      shape.roach = 0.22;
      this.shaper.shapeTriangle(d.main, d.mainUv, tack, head, clew, shape);
      // Outhaul from the clew to the boom end; mainsheet from the boom end down
      // to the traveller near the stern.
      d.mainOuthaul.visible = true;
      setLine(d.mainOuthaul, clew, boomEnd);
      d.mainSheet.visible = true;
      setLine(d.mainSheet, boomEnd, MAINSHEET_TRAVELLER);
    } else {
      d.mainSheet.visible = false;
      d.mainOuthaul.visible = false;
    }

    // ---- Jib (fok) on a roller furler ----
    // The luff is fixed on the forestay; furling rolls the cloth toward the stay,
    // so the clew collapses toward the luff and a fatter roll shows on the foil.
    const rolled = clamp01(p.jibDeploy);
    const showJib = !p.sailsHidden && rolled > 0.02;
    d.jib.visible = showJib;
    if (showJib) {
      const jibAngle = 0.22 + (1 - p.jibSheet) * 0.85;
      const fullClew = this.vFullClew.set(
        JIB_TACK.x - Math.cos(jibAngle) * JIB_FOOT,
        JIB_CLEW_Y,
        p.jibSide * Math.sin(jibAngle) * JIB_FOOT,
      );
      // Furling reduces the whole sail proportionally (head slides down the
      // forestay, clew comes in toward the tack by the same factor).
      const set = 0.1 + 0.9 * rolled;
      const head = this.vHead.copy(JIB_TACK).lerp(JIB_FULL_HEAD, set);
      const clew = this.vClew.copy(JIB_TACK).lerp(fullClew, set);
      const power = rolled * (0.4 + 0.6 * p.jibSheet);
      // A fuller, more convex jib than the main; fuller the deeper the course.
      shape.leewardSign = p.jibSide;
      shape.belly = p.jibLuff ? 0.06 : 0.5 * power * p.camberScale;
      shape.flutter = p.jibLuff ? 0.18 * p.gust : 0.03;
      shape.phase = p.t + 1.7;
      shape.twist = 0.26;
      shape.roach = 0;
      this.shaper.shapeTriangle(d.jib, d.jibUv, JIB_TACK, head, clew, shape);
      d.jibSheet.visible = true;
      setLine(d.jibSheet, clew, this.vFairlead.set(JIB_FAIRLEAD_X, JIB_FAIRLEAD_Y, p.jibSide * JIB_FAIRLEAD_Z));
    } else {
      d.jibSheet.visible = false;
    }
    // Thin foil when unfurled, a slim tapered roll of cloth when furled away.
    d.furl.visible = !p.sparsHidden;
    const r = 0.011 + 0.021 * (1 - rolled);
    d.furl.scale.set(r, 1, r);
  }

  // A lofted hull: cross-section rings along the length give a pointed bow,
  // rounded bilge, sheer line and a transom, plus deck, cockpit, rails and guns.
  private buildHull(): THREE.Group {
    const res = this.res;
    const grp = new THREE.Group();
    const nSt = STATIONS;
    const nSec = SECTION_POINTS;

    // Fine entry at the bow, generous beam carried aft, low topsides.
    const beamCtrl: [number, number][] = [[0, 0.36], [0.14, 0.43], [0.38, 0.5], [0.56, 0.51], [0.74, 0.48], [0.88, 0.33], [0.97, 0.1], [1, 0.0]];
    const beam = (t: number) => profile(beamCtrl, t);
    const deckY = (t: number) => 0.27 + 0.11 * Math.pow(t, 1.8) + 0.03 * Math.pow(1 - t, 2.2);
    // Shallow, rounded canoe body — the real draught comes from the fin keel.
    const bottomY = (t: number) => -0.15 * Math.sin(Math.PI * Math.min(1, Math.max(0, t * 0.82 + 0.12)));

    const rings: THREE.Vector3[][] = [];
    for (let i = 0; i < nSt; i++) {
      const t = i / (nSt - 1);
      const x = X_STERN + (X_BOW - X_STERN) * t;
      const hb = beam(t);
      const dy = deckY(t);
      const by = bottomY(t);
      const ring: THREE.Vector3[] = [];
      for (let j = 0; j < nSec; j++) {
        const s = j / (nSec - 1); // 0 = starboard deck edge (+Z), 0.5 = keel, 1 = port deck edge
        ring.push(new THREE.Vector3(x, dy - (dy - by) * Math.pow(Math.sin(Math.PI * s), 1.25), hb * Math.cos(Math.PI * s)));
      }
      rings.push(ring);
    }

    // Shell: loft triangles between adjacent station rings.
    const shell: number[] = [];
    const tri = (a: THREE.Vector3, b: THREE.Vector3, c: THREE.Vector3) => shell.push(a.x, a.y, a.z, b.x, b.y, b.z, c.x, c.y, c.z);
    for (let i = 0; i < nSt - 1; i++) {
      for (let j = 0; j < nSec - 1; j++) {
        tri(rings[i][j], rings[i + 1][j], rings[i + 1][j + 1]);
        tri(rings[i][j], rings[i + 1][j + 1], rings[i][j + 1]);
      }
    }
    // Transom cap at the stern (fan from the ring centre), closed across the top.
    const stern = rings[0];
    const sc = new THREE.Vector3(X_STERN, (stern[0].y + stern[(nSec - 1) / 2 | 0].y) * 0.5, 0);
    for (let j = 0; j < nSec - 1; j++) {
      tri(sc, stern[j + 1], stern[j]);
    }
    tri(sc, stern[0], stern[nSec - 1]);
    const shellGeo = res.geo(new THREE.BufferGeometry());
    shellGeo.setAttribute('position', new THREE.Float32BufferAttribute(shell, 3));
    shellGeo.computeVertexNormals();
    const hullMat = res.mat(new THREE.MeshStandardMaterial({ color: new THREE.Color('#f2f1ec'), roughness: 0.35, metalness: 0.05, side: THREE.DoubleSide }));
    grp.add(new THREE.Mesh(shellGeo, hullMat));

    // Fin keel with a ballast bulb and a spade rudder.
    const keelMat = res.mat(new THREE.MeshStandardMaterial({ color: new THREE.Color('#2b313a'), roughness: 0.5, metalness: 0.25 }));
    const finGeo = res.geo(new THREE.BoxGeometry(0.42, 0.64, 0.05));
    finGeo.translate(0, -0.32, 0);
    const fin = new THREE.Mesh(finGeo, keelMat);
    fin.position.set(0.12, -0.1, 0);
    grp.add(fin);
    const bulbGeo = res.geo(new THREE.SphereGeometry(0.075, 10, 8));
    bulbGeo.scale(2.6, 0.8, 1.05);
    const bulb = new THREE.Mesh(bulbGeo, keelMat);
    bulb.position.set(0.12, -0.74, 0);
    grp.add(bulb);
    const rudGeo = res.geo(new THREE.BoxGeometry(0.12, 0.46, 0.035));
    rudGeo.translate(0, -0.23, 0);
    const rudder = new THREE.Mesh(rudGeo, keelMat);
    rudder.position.set(-1.02, -0.05, 0);
    grp.add(rudder);

    // Deck: over the cockpit only the side decks are drawn, leaving the centre
    // open so the recessed cockpit well shows through.
    const cxA = COCKPIT_AFT;
    const cxF = COCKPIT_FWD;
    const zc = COCKPIT_HALF_WIDTH;
    const inCockpit = (x: number) => x > cxA && x < cxF;
    const deck: number[] = [];
    const quad = (a: THREE.Vector3, b: THREE.Vector3, c: THREE.Vector3, d: THREE.Vector3) => {
      deck.push(a.x, a.y, a.z, b.x, b.y, b.z, c.x, c.y, c.z);
      deck.push(a.x, a.y, a.z, c.x, c.y, c.z, d.x, d.y, d.z);
    };
    for (let i = 0; i < nSt - 1; i++) {
      const p0 = rings[i][0];
      const p1 = rings[i + 1][0];
      const s0 = rings[i][nSec - 1];
      const s1 = rings[i + 1][nSec - 1];
      if (inCockpit(p0.x) && inCockpit(p1.x)) {
        quad(p0, p1, new THREE.Vector3(p1.x, p1.y, zc), new THREE.Vector3(p0.x, p0.y, zc));
        quad(new THREE.Vector3(s0.x, s0.y, -zc), new THREE.Vector3(s1.x, s1.y, -zc), s1, s0);
      } else {
        quad(p0, p1, s1, s0);
      }
    }
    const deckGeo = res.geo(new THREE.BufferGeometry());
    deckGeo.setAttribute('position', new THREE.Float32BufferAttribute(deck, 3));
    deckGeo.computeVertexNormals();
    const deckMat = res.mat(new THREE.MeshStandardMaterial({ color: new THREE.Color('#d8d2c4'), roughness: 0.92 }));
    grp.add(new THREE.Mesh(deckGeo, deckMat));

    // Toe rail: a dark tube along each deck edge (the classic sheer stripe).
    const railMat = res.mat(new THREE.MeshStandardMaterial({ color: new THREE.Color('#25303c'), roughness: 0.5 }));
    for (const side of [0, nSec - 1]) {
      const curve = new THREE.CatmullRomCurve3(rings.map((r) => r[side].clone()));
      grp.add(new THREE.Mesh(res.geo(new THREE.TubeGeometry(curve, 24, 0.022, 6, false)), railMat));
    }

    // Sleek flush deck: a low sliding companionway hatch and a small forehatch.
    const hatchMat = res.mat(new THREE.MeshStandardMaterial({ color: new THREE.Color('#1a2028'), roughness: 0.3, metalness: 0.35 }));
    const hatch = new THREE.Mesh(res.geo(new THREE.BoxGeometry(0.42, 0.05, 0.34)), hatchMat);
    hatch.position.set(-0.18, deckY(0.5) + 0.03, 0);
    grp.add(hatch);
    const forehatch = new THREE.Mesh(res.geo(new THREE.BoxGeometry(0.22, 0.04, 0.22)), hatchMat);
    forehatch.position.set(0.6, deckY(0.72) + 0.03, 0);
    grp.add(forehatch);

    // Cockpit well: a lower sole and coaming walls, so the helm sits inside.
    const soleY = deckY(0.18) - 0.17;
    const coamTop = deckY(0.18);
    const cockMat = res.mat(new THREE.MeshStandardMaterial({ color: new THREE.Color('#4a3c26'), roughness: 0.92 }));
    const sole = new THREE.Mesh(res.geo(new THREE.BoxGeometry(cxF - cxA - 0.02, 0.04, zc * 2 - 0.02)), cockMat);
    sole.position.set((cxA + cxF) / 2, soleY, 0);
    grp.add(sole);
    const coamMat = res.mat(new THREE.MeshStandardMaterial({ color: new THREE.Color('#e7e3d9'), roughness: 0.55, side: THREE.DoubleSide }));
    const wallH = coamTop - soleY;
    const sideWallGeo = res.geo(new THREE.BoxGeometry(cxF - cxA, wallH, 0.02));
    for (const z of [zc, -zc]) {
      const w = new THREE.Mesh(sideWallGeo, coamMat);
      w.position.set((cxA + cxF) / 2, (soleY + coamTop) / 2, z);
      grp.add(w);
    }
    const endWallGeo = res.geo(new THREE.BoxGeometry(0.02, wallH, zc * 2));
    for (const x of [cxA, cxF]) {
      const w = new THREE.Mesh(endWallGeo, coamMat);
      w.position.set(x, (soleY + coamTop) / 2, 0);
      grp.add(w);
    }

    // Steering pedestal + wheel (down in the well) and the primary winches.
    const metalMat = res.mat(new THREE.MeshStandardMaterial({ color: new THREE.Color('#c6ccd2'), roughness: 0.3, metalness: 0.8 }));
    const pedGeo = res.geo(new THREE.CylinderGeometry(0.05, 0.06, 0.24, 8));
    pedGeo.translate(0, 0.12, 0);
    const pedestal = new THREE.Mesh(pedGeo, metalMat);
    pedestal.position.set(-0.6, soleY + 0.02, 0);
    grp.add(pedestal);
    const wheelR = 0.16;
    const wheelGeo = res.geo(new THREE.TorusGeometry(wheelR, 0.013, 6, 20));
    wheelGeo.rotateY(Math.PI / 2); // plane across the boat
    const wheel = new THREE.Mesh(wheelGeo, metalMat);
    wheel.position.set(-0.6, soleY + 0.3, 0);
    grp.add(wheel);
    const spokeGeo = res.geo(new THREE.CylinderGeometry(0.006, 0.006, wheelR * 2, 4));
    for (let k = 0; k < 3; k++) {
      const spoke = new THREE.Mesh(spokeGeo, metalMat);
      spoke.position.copy(wheel.position);
      spoke.rotation.x = (k * Math.PI) / 3;
      grp.add(spoke);
    }
    const winchGeo = res.geo(new THREE.CylinderGeometry(0.05, 0.045, 0.07, 10));
    winchGeo.translate(0, 0.035, 0);
    for (const sign of [1, -1]) {
      const winch = new THREE.Mesh(winchGeo, metalMat);
      winch.position.set(-0.42, deckY(0.24), sign * (beam(0.24) - 0.06));
      grp.add(winch);
    }

    grp.add(this.buildRails(beam, deckY));
    grp.add(buildBroadside(res, [0.34, 0.6], (t) => X_STERN + (X_BOW - X_STERN) * t, beam, deckY, 1));
    return grp;
  }

  // Stainless guard rails: stanchions carrying a lifeline wire, closed by a bow
  // pulpit and a stern pushpit.
  private buildRails(beam: (t: number) => number, deckY: (t: number) => number): THREE.Group {
    const res = this.res;
    const grp = new THREE.Group();
    const metal = res.mat(new THREE.MeshStandardMaterial({ color: new THREE.Color('#c6ccd2'), roughness: 0.3, metalness: 0.75 }));
    const wireMat = res.mat(new THREE.LineBasicMaterial({ color: 0xaab2ba, transparent: true, opacity: 0.85 }));
    const stanchionH = 0.22;
    const ts = [0.24, 0.42, 0.6, 0.78];
    const stanchGeo = res.geo(new THREE.CylinderGeometry(0.014, 0.016, stanchionH, 6));
    const xAt = (t: number) => X_STERN + (X_BOW - X_STERN) * t;

    for (const sign of [1, -1]) {
      const tops: THREE.Vector3[] = [];
      for (const t of ts) {
        const x = xAt(t);
        const z = sign * (beam(t) - 0.02);
        const dy = deckY(t);
        const post = new THREE.Mesh(stanchGeo, metal);
        post.position.set(x, dy + stanchionH / 2, z);
        grp.add(post);
        tops.push(new THREE.Vector3(x, dy + stanchionH, z));
      }
      // Lifeline through the stanchion tops, forward to the stem, aft to the transom.
      const bowTop = new THREE.Vector3(X_BOW - 0.02, deckY(0.98) + stanchionH, sign * 0.06);
      const sternTop = new THREE.Vector3(X_STERN + 0.02, deckY(0.02) + stanchionH, sign * (beam(0.02) - 0.03));
      const lineGeo = res.geo(new THREE.BufferGeometry().setFromPoints([sternTop, ...tops, bowTop]));
      grp.add(new THREE.Line(lineGeo, wireMat));
    }

    const bowRail = new THREE.CatmullRomCurve3([
      new THREE.Vector3(xAt(ts[3]), deckY(ts[3]) + stanchionH, beam(ts[3]) - 0.02),
      new THREE.Vector3(X_BOW - 0.02, deckY(0.98) + stanchionH, 0.09),
      new THREE.Vector3(X_BOW + 0.06, deckY(1) + stanchionH * 0.9, 0),
      new THREE.Vector3(X_BOW - 0.02, deckY(0.98) + stanchionH, -0.09),
      new THREE.Vector3(xAt(ts[3]), deckY(ts[3]) + stanchionH, -(beam(ts[3]) - 0.02)),
    ]);
    grp.add(new THREE.Mesh(res.geo(new THREE.TubeGeometry(bowRail, 20, 0.018, 6, false)), metal));

    const sternRail = new THREE.CatmullRomCurve3([
      new THREE.Vector3(xAt(ts[0]), deckY(ts[0]) + stanchionH, beam(ts[0]) - 0.02),
      new THREE.Vector3(X_STERN + 0.04, deckY(0.02) + stanchionH, beam(0.02) - 0.04),
      new THREE.Vector3(X_STERN - 0.02, deckY(0) + stanchionH * 0.9, 0),
      new THREE.Vector3(X_STERN + 0.04, deckY(0.02) + stanchionH, -(beam(0.02) - 0.04)),
      new THREE.Vector3(xAt(ts[0]), deckY(ts[0]) + stanchionH, -(beam(ts[0]) - 0.02)),
    ]);
    grp.add(new THREE.Mesh(res.geo(new THREE.TubeGeometry(sternRail, 20, 0.018, 6, false)), metal));
    return grp;
  }
}
