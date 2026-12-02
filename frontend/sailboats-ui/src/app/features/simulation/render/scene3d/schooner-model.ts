import * as THREE from 'three';
import { clamp01 } from '../../shared/sim-math';
import { BigSail, BigSailAnchors, BigSailKit } from './big-sail';
import { BoatVisual, RigParams, VesselDriver, vesselModelLength } from './boat-visual';
import { deckGeometry, gunwaleCurve, loftHull, makeHullPaintTexture } from './hull-loft';
import { ModelResources } from './model-resources';
import { OutboardKit, OutboardMotor } from './outboard-motor';
import { SailShaper, SailTextureStyle, createSailShape, makeDynamicLine, makeSailTexture, profile, setLine } from './sail-shaper';
import { VesselKit, buildBroadside, identityMaterial, makeBurgeeGeometry } from './vessel-parts';

// Hull (model units: +X bow, +Y up, +Z starboard); 1.6x the yacht's length.
const LENGTH = vesselModelLength('schooner');
const X_BOW = LENGTH * 0.535;
const X_STERN = X_BOW - LENGTH;
const BULWARK_H = 0.13;

// Rig: foremast forward (lower), mainmast aft (taller), gaff sails on both,
// a jib from the bowsprit to the foremast head.
const FORE_X = 1.05;
const MAIN_X = -0.4;
const BOOM_Y = 0.86;
const FORE_BOOM = 1.2;
const MAIN_BOOM = 1.8;
const FORE_THROAT_Y = 3.05;
const MAIN_THROAT_Y = 3.75;
const FORE_GAFF = 0.95;
const MAIN_GAFF = 1.25;
const GAFF_RISE = 0.62; // rad above horizontal with the sail set
const GAFF_TWIST = 0.12; // rad the gaff sags off further than the boom
const BOWSPRIT_END = new THREE.Vector3(3.02, 0.8, 0);
const JIB_HEAD = new THREE.Vector3(FORE_X + 0.02, 3.62, 0);
/**
 * The schooner's big headsails: the genoa on the inner forestay from the stem,
 * the code zero and the spinnaker from the fore topmast to the bowsprit end.
 */
const SCHOONER_BIG_SAILS: BigSailAnchors = {
  mastHead: new THREE.Vector3(FORE_X, 4.1, 0),
  stayFoot: new THREE.Vector3(2.1, 0.86, 0),
  stayHead: new THREE.Vector3(FORE_X + 0.03, 3.3, 0),
  sprit: BOWSPRIT_END,
  mastFoot: new THREE.Vector3(FORE_X, 0.7, 0),
  quarter: new THREE.Vector3(-2.0, 0.72, 0.62),
  genoaLead: new THREE.Vector3(0.2, 0.7, 0.58),
};
const JIB_FOOT = 1.05;
const JIB_CLEW_Y = 1.02;
const MAIN_TOP_Y = 4.92;
const GAFF_SEGMENTS: [number, number] = [8, 12];
const JIB_SEGMENTS: [number, number] = [6, 12];
const MAIN_TRAVELLER = new THREE.Vector3(-1.82, 0.62, 0);
const FORE_SHEET_DECK = new THREE.Vector3(-0.08, 0.56, 0);
const JIB_FAIRLEAD = new THREE.Vector3(1.3, 0.66, 0.6);

/** Name label height above the waterline (world units): clear of the main topmast. */
const LABEL_Y = 2.56;

const CANVAS: SailTextureStyle = {
  cloth: '#efe4cc',
  seams: 'rgba(120, 96, 60, 0.22)',
  battens: false,
  verticalSeams: true,
  footBand: null,
  leechBand: false,
};

const Y_AXIS = new THREE.Vector3(0, 1, 0);

/** One schooner's moving parts. */
class SchoonerDriver implements VesselDriver {
  constructor(
    private readonly kit: SchoonerKit,
    readonly foreSail: THREE.Mesh,
    readonly mainSail: THREE.Mesh,
    readonly jib: THREE.Mesh,
    readonly foreBoom: THREE.Mesh,
    readonly mainBoom: THREE.Mesh,
    readonly foreGaff: THREE.Mesh,
    readonly mainGaff: THREE.Mesh,
    readonly furl: THREE.Mesh,
    readonly foreSheet: THREE.Line,
    readonly mainSheet: THREE.Line,
    readonly jibSheet: THREE.Line,
    readonly flagMat: THREE.Material,
    readonly motor: OutboardMotor,
    readonly big: BigSail,
  ) {}

  update(p: RigParams): void {
    this.kit.update(this, p);
    this.big.update(p);
    this.motor.update(p);
  }

  dispose(): void {
    for (const o of [this.foreSail, this.mainSail, this.jib, this.foreSheet, this.mainSheet, this.jibSheet]) {
      o.geometry.dispose();
    }
    this.big.dispose();
    this.flagMat.dispose();
  }
}

/**
 * The heavy two-masted schooner: dark hull with a boot stripe and red bottom,
 * bulwarks with a varnished cap rail, teak deck and deckhouses, bowsprit,
 * gaff foresail and mainsail plus a jib, three guns a side.
 */
export class SchoonerKit implements VesselKit {
  readonly hull: THREE.Group;
  readonly hullGlow: THREE.Group;
  private readonly sparGeo: THREE.BufferGeometry;
  private readonly sparMat: THREE.Material;
  private readonly sailMat: THREE.Material;
  /** Genoa, code zero and spinnaker (one per boat from this kit). */
  private readonly bigSails: BigSailKit;
  private readonly wireMat: THREE.Material;
  private readonly sheetMat: THREE.Material;
  private readonly flagGeo: THREE.BufferGeometry;
  private readonly furlGeo: THREE.BufferGeometry;
  private readonly furlPosition = new THREE.Vector3();
  private readonly furlQuaternion = new THREE.Quaternion();
  private readonly rigTemplate: THREE.Group;
  private readonly outboard: OutboardKit;

  private readonly vTack = new THREE.Vector3();
  private readonly vBoomDir = new THREE.Vector3();
  private readonly vBoomEnd = new THREE.Vector3();
  private readonly vThroat = new THREE.Vector3();
  private readonly vGaffDir = new THREE.Vector3();
  private readonly vPeak = new THREE.Vector3();
  private readonly vClew = new THREE.Vector3();
  private readonly vHead = new THREE.Vector3();
  private readonly vFullClew = new THREE.Vector3();
  private readonly vFairlead = new THREE.Vector3();
  private readonly shape = createSailShape();
  private readonly gaffUv: Float32Array;
  private readonly jibUv: Float32Array;

  constructor(
    private readonly res: ModelResources,
    private readonly shaper: SailShaper,
  ) {
    this.sparMat = res.mat(new THREE.MeshStandardMaterial({ color: new THREE.Color('#a87d4a'), roughness: 0.45 }), 0.7);
    this.sailMat = res.mat(
      new THREE.MeshStandardMaterial({ color: new THREE.Color('#ffffff'), roughness: 0.95, side: THREE.DoubleSide, map: res.tex(makeSailTexture(CANVAS)) }),
      0.3,
    );
    this.bigSails = new BigSailKit(res, shaper, SCHOONER_BIG_SAILS, this.sailMat, 0.024);
    this.wireMat = res.mat(new THREE.LineBasicMaterial({ color: 0x1a140a, transparent: true, opacity: 0.55 }));
    this.sheetMat = res.mat(new THREE.LineBasicMaterial({ color: 0x3b2f1e }));
    const sparGeo = new THREE.CylinderGeometry(0.036, 0.036, 1, 6);
    sparGeo.rotateZ(Math.PI / 2);
    this.sparGeo = res.geo(sparGeo);
    this.flagGeo = res.geo(makeBurgeeGeometry());
    const stayDir = JIB_HEAD.clone().sub(BOWSPRIT_END);
    this.furlGeo = res.geo(new THREE.CylinderGeometry(0.28, 1, stayDir.length(), 8));
    this.furlPosition.copy(BOWSPRIT_END).add(JIB_HEAD).multiplyScalar(0.5);
    this.furlQuaternion.setFromUnitVectors(Y_AXIS, stayDir.normalize());

    this.gaffUv = shaper.sailUv(...GAFF_SEGMENTS);
    this.jibUv = shaper.sailUv(...JIB_SEGMENTS);
    this.hull = this.buildHull();
    this.hullGlow = res.glowHull(this.hull);
    this.rigTemplate = this.buildStandingRig();
    // Outboard on the transom beside the barn-door rudder (the steaming light is in nav-lights.ts).
    this.outboard = new OutboardKit(res, { x: X_STERN - 0.02, y: 0.5, z: 0.32, scale: 1.25 });
  }

  create(boatId: string, highlighted: boolean): BoatVisual {
    const hull = (highlighted ? this.hullGlow : this.hull).clone();
    const visual = new BoatVisual('schooner', hull, highlighted, LABEL_Y, 1);
    const sh = this.shaper;
    const foreSail = sh.makeSailMesh(this.sailMat, ...GAFF_SEGMENTS);
    const mainSail = sh.makeSailMesh(this.sailMat, ...GAFF_SEGMENTS);
    const jib = sh.makeSailMesh(this.sailMat, ...JIB_SEGMENTS);
    const foreBoom = new THREE.Mesh(this.sparGeo, this.sparMat);
    const mainBoom = new THREE.Mesh(this.sparGeo, this.sparMat);
    const foreGaff = new THREE.Mesh(this.sparGeo, this.sparMat);
    const mainGaff = new THREE.Mesh(this.sparGeo, this.sparMat);
    const furl = new THREE.Mesh(this.furlGeo, this.sailMat);
    furl.position.copy(this.furlPosition);
    furl.quaternion.copy(this.furlQuaternion);
    const foreSheet = makeDynamicLine(this.sheetMat);
    const mainSheet = makeDynamicLine(this.sheetMat);
    const jibSheet = makeDynamicLine(this.sheetMat);
    const flagMat = identityMaterial(boatId);
    const flag = new THREE.Mesh(this.flagGeo, flagMat);
    flag.position.set(MAIN_X, MAIN_TOP_Y - 0.05, 0);
    flag.scale.setScalar(1.3);
    visual.rig.add(this.rigTemplate.clone(), foreSail, mainSail, jib, foreBoom, mainBoom, foreGaff, mainGaff, furl, foreSheet, mainSheet, jibSheet, flag);
    visual.flag = flag;
    const motor = this.outboard.create();
    visual.body.add(motor.group);
    visual.driver = new SchoonerDriver(this, foreSail, mainSail, jib, foreBoom, mainBoom, foreGaff, mainGaff, furl, foreSheet, mainSheet, jibSheet, flagMat, motor, this.bigSails.create(visual.rig));
    return visual;
  }

  update(d: SchoonerDriver, p: RigParams): void {
    const showMain = !p.sailsHidden && p.mainDeploy > 0.05;
    const boomAngle = showMain ? 0.12 + (1 - p.mainSheet) * 0.95 : 0.08;
    const power = p.mainDeploy * (0.35 + 0.65 * p.mainSheet);
    const shape = this.shape;
    shape.leewardSign = p.lee;
    shape.belly = p.mainLuff ? 0.06 : 0.34 * power * p.camberScale;
    shape.flutter = p.mainLuff ? 0.16 * p.gust : 0.02;
    shape.twist = 0.1;
    shape.roach = 0;
    // Both gaff sails follow the main controls (G / W / S).
    this.gaffSail(d.foreSail, d.foreBoom, d.foreGaff, d.foreSheet, FORE_X, FORE_BOOM, FORE_THROAT_Y, FORE_GAFF, FORE_SHEET_DECK, boomAngle, showMain, p, p.t + 0.9);
    this.gaffSail(d.mainSail, d.mainBoom, d.mainGaff, d.mainSheet, MAIN_X, MAIN_BOOM, MAIN_THROAT_Y, MAIN_GAFF, MAIN_TRAVELLER, boomAngle, showMain, p, p.t);

    // Jib on the bowsprit (F / E / Q), furling toward the stay like the yacht's.
    const rolled = clamp01(p.jibDeploy);
    const showJib = !p.sailsHidden && rolled > 0.02;
    d.jib.visible = showJib;
    d.jibSheet.visible = showJib;
    if (showJib) {
      const jibAngle = 0.22 + (1 - p.jibSheet) * 0.85;
      const fullClew = this.vFullClew.set(BOWSPRIT_END.x - Math.cos(jibAngle) * JIB_FOOT, JIB_CLEW_Y, p.jibSide * Math.sin(jibAngle) * JIB_FOOT);
      const set = 0.1 + 0.9 * rolled;
      const head = this.vHead.copy(BOWSPRIT_END).lerp(JIB_HEAD, set);
      const clew = this.vClew.copy(BOWSPRIT_END).lerp(fullClew, set);
      const jibPower = rolled * (0.4 + 0.6 * p.jibSheet);
      shape.leewardSign = p.jibSide;
      shape.belly = p.jibLuff ? 0.07 : 0.55 * jibPower * p.camberScale;
      shape.flutter = p.jibLuff ? 0.2 * p.gust : 0.03;
      shape.phase = p.t + 1.7;
      shape.twist = 0.26;
      this.shaper.shapeTriangle(d.jib, this.jibUv, BOWSPRIT_END, head, clew, shape);
      setLine(d.jibSheet, clew, this.vFairlead.set(JIB_FAIRLEAD.x, JIB_FAIRLEAD.y, p.jibSide * JIB_FAIRLEAD.z));
    }
    d.furl.visible = !p.sparsHidden;
    const r = 0.012 + 0.024 * (1 - rolled);
    d.furl.scale.set(r, 1, r);
  }

  // One gaff sail: boom hinged at the mast, gaff hoisted up the mast (lowered
  // onto the boom when the sail is down), cloth between them.
  private gaffSail(
    sail: THREE.Mesh,
    boom: THREE.Mesh,
    gaff: THREE.Mesh,
    sheet: THREE.Line,
    mastX: number,
    boomLen: number,
    throatY: number,
    gaffLen: number,
    sheetTo: THREE.Vector3,
    boomAngle: number,
    show: boolean,
    p: RigParams,
    phase: number,
  ): void {
    const tack = this.vTack.set(mastX, BOOM_Y, 0);
    const boomDir = this.vBoomDir.set(-Math.cos(boomAngle), 0, p.lee * Math.sin(boomAngle));
    const boomEnd = this.vBoomEnd.copy(tack).addScaledVector(boomDir, boomLen);
    boom.visible = !p.sparsHidden;
    gaff.visible = !p.sparsHidden;
    this.shaper.alignX(boom, tack, boomEnd);
    // Hoist: the throat rides up the mast and the gaff peaks up as the sail sets.
    const set = show ? 0.12 + 0.88 * clamp01(p.mainDeploy) : 0;
    const throat = this.vThroat.set(mastX, BOOM_Y + 0.1 + (throatY - BOOM_Y - 0.1) * set, 0);
    const rise = 0.06 + (GAFF_RISE - 0.06) * set;
    const ga = boomAngle + GAFF_TWIST * set;
    const gaffDir = this.vGaffDir.set(-Math.cos(ga) * Math.cos(rise), Math.sin(rise), p.lee * Math.sin(ga) * Math.cos(rise));
    const peak = this.vPeak.copy(throat).addScaledVector(gaffDir, gaffLen);
    this.shaper.alignX(gaff, throat, peak);
    sail.visible = show;
    sheet.visible = show;
    if (show) {
      const clew = this.vClew.copy(tack).addScaledVector(boomDir, boomLen * 0.97);
      this.shape.phase = phase;
      this.shaper.shapeGaff(sail, this.gaffUv, tack, throat, clew, peak, this.shape);
      setLine(sheet, boomEnd, sheetTo);
    }
  }

  // Masts, topmasts, bowsprit, standing rigging: one static group cloned per boat.
  private buildStandingRig(): THREE.Group {
    const res = this.res;
    const grp = new THREE.Group();
    const mast = (x: number, base: number, top: number, rBottom: number, rTop: number): void => {
      const geo = res.geo(new THREE.CylinderGeometry(rTop, rBottom, top - base, 10));
      const m = new THREE.Mesh(geo, this.sparMat);
      m.position.set(x, (base + top) / 2, 0);
      grp.add(m);
    };
    mast(FORE_X, 0.3, 3.82, 0.052, 0.036);
    mast(FORE_X, 3.7, 4.36, 0.026, 0.017); // fore topmast
    mast(MAIN_X, 0.3, 4.4, 0.056, 0.038);
    mast(MAIN_X, 4.25, MAIN_TOP_Y, 0.028, 0.018); // main topmast
    // Crosstrees at the lower mastheads.
    const treeGeo = res.geo(new THREE.BoxGeometry(0.05, 0.03, 0.7));
    for (const [x, y] of [[FORE_X, 3.72], [MAIN_X, 4.3]]) {
      const tree = new THREE.Mesh(treeGeo, this.sparMat);
      tree.position.set(x, y, 0);
      grp.add(tree);
    }

    const stem = new THREE.Vector3(X_BOW - 0.18, 0.68, 0);
    const bowsprit = new THREE.Mesh(this.sparGeo, this.sparMat);
    this.shaper.alignX(bowsprit, stem, BOWSPRIT_END);
    bowsprit.scale.y = bowsprit.scale.z = 1.15;
    grp.add(bowsprit);

    const v = (x: number, y: number, z = 0) => new THREE.Vector3(x, y, z);
    const wires: [THREE.Vector3, THREE.Vector3][] = [
      [BOWSPRIT_END, JIB_HEAD], // forestay (the jib rides it)
      [BOWSPRIT_END, v(FORE_X, 4.3)], // fore topmast stay
      [BOWSPRIT_END, v(X_BOW - 0.02, 0.06)], // bobstay
      [v(FORE_X, 3.76), v(MAIN_X, 4.28)], // spring stay
      [v(FORE_X, 4.32), v(MAIN_X, 4.86)], // topmast spring stay
    ];
    for (const s of [1, -1]) {
      wires.push(
        [v(FORE_X, 3.7, 0.33 * s), v(FORE_X - 0.08, 0.62, 0.72 * s)],
        [v(FORE_X, 3.7, 0.33 * s), v(FORE_X + 0.14, 0.62, 0.72 * s)],
        [v(MAIN_X, 4.28, 0.33 * s), v(MAIN_X - 0.1, 0.6, 0.75 * s)],
        [v(MAIN_X, 4.28, 0.33 * s), v(MAIN_X + 0.14, 0.6, 0.75 * s)],
        [v(MAIN_X, 4.4), v(X_STERN + 0.3, 0.64, 0.46 * s)], // running backstays
      );
    }
    for (const [a, b] of wires) {
      grp.add(new THREE.Line(res.geo(new THREE.BufferGeometry().setFromPoints([a, b])), this.wireMat));
    }
    return grp;
  }

  private buildHull(): THREE.Group {
    const res = this.res;
    const grp = new THREE.Group();
    const beamCtrl: [number, number][] = [[0, 0.46], [0.1, 0.6], [0.3, 0.73], [0.5, 0.75], [0.68, 0.7], [0.83, 0.55], [0.94, 0.3], [1, 0.02]];
    const beam = (t: number) => profile(beamCtrl, t);
    // Traditional sheer: low amidships, sweeping up to a high bow.
    const deckY = (t: number) => 0.44 + 0.2 * Math.pow(t, 2.4) + 0.1 * Math.pow(1 - t, 2.6);
    const bottomY = (t: number) => -0.4 * Math.pow(Math.sin(Math.PI * Math.min(1, Math.max(0, t * 0.88 + 0.08))), 0.7);
    const paintMin = -0.45;
    const paintMax = 0.7;
    const lofted = loftHull(
      { xStern: X_STERN, xBow: X_BOW, stations: 26, sectionPoints: 15, halfBeam: beam, deckY, bottomY, fullness: 1.05 },
      paintMin,
      paintMax,
    );
    const frac = (y: number) => (y - paintMin) / (paintMax - paintMin);
    // Red bottom, cream boot stripe at the waterline, deep navy topsides.
    const paint = res.tex(makeHullPaintTexture([[0, '#7d2b20'], [frac(-0.02), '#efe9da'], [frac(0.05), '#1d2b38']]));
    const hullMat = res.mat(new THREE.MeshStandardMaterial({ color: 0xffffff, map: paint, roughness: 0.38, metalness: 0.05, side: THREE.DoubleSide }), 0.9);
    grp.add(new THREE.Mesh(res.geo(lofted.shell), hullMat));

    const rings = lofted.rings;
    const last = rings[0].length - 1;
    const deckMat = res.mat(new THREE.MeshStandardMaterial({ color: new THREE.Color('#b48a58'), roughness: 0.85 }), 0.35);
    grp.add(new THREE.Mesh(res.geo(deckGeometry(rings, () => false, 0)), deckMat));

    // Bulwarks: the topsides carried up past the deck (outside in the hull's
    // paint, inside cream), a varnished cap rail on top and a gilt cove stripe.
    const navyMat = res.mat(new THREE.MeshStandardMaterial({ color: new THREE.Color('#1d2b38'), roughness: 0.38, side: THREE.DoubleSide }), 0.9);
    const creamMat = res.mat(new THREE.MeshStandardMaterial({ color: new THREE.Color('#e9e2cf'), roughness: 0.7, side: THREE.DoubleSide }), 0.4);
    grp.add(new THREE.Mesh(res.geo(bulwarkStrip(rings, 0)), navyMat));
    grp.add(new THREE.Mesh(res.geo(bulwarkStrip(rings, 0.025)), creamMat));
    const capMat = res.mat(new THREE.MeshStandardMaterial({ color: new THREE.Color('#7a5230'), roughness: 0.4 }), 0.8);
    const giltMat = res.mat(new THREE.MeshStandardMaterial({ color: new THREE.Color('#c9a24a'), roughness: 0.35, metalness: 0.6 }), 1);
    for (const side of [0, last]) {
      grp.add(new THREE.Mesh(res.geo(new THREE.TubeGeometry(gunwaleCurve(rings, side, BULWARK_H), 40, 0.03, 6, false)), capMat));
      grp.add(new THREE.Mesh(res.geo(new THREE.TubeGeometry(gunwaleCurve(rings, side, -0.06), 40, 0.012, 5, false)), giltMat));
    }

    // Long keel and a barn-door rudder, in the bottom paint.
    const bottomMat = res.mat(new THREE.MeshStandardMaterial({ color: new THREE.Color('#7d2b20'), roughness: 0.6 }), 0.4);
    const keel = new THREE.Mesh(res.geo(new THREE.BoxGeometry(2.9, 0.34, 0.08)), bottomMat);
    keel.position.set(0.1, -0.5, 0);
    grp.add(keel);
    const rudder = new THREE.Mesh(res.geo(new THREE.BoxGeometry(0.24, 0.66, 0.06)), bottomMat);
    rudder.position.set(X_STERN + 0.12, -0.12, 0);
    grp.add(rudder);

    // Deckhouses: cream sides, teak tops, dark portlights; a skylight.
    const xAt = lofted.xAt;
    const tOf = (x: number) => (x - X_STERN) / (X_BOW - X_STERN);
    const houseSide = res.mat(new THREE.MeshStandardMaterial({ color: new THREE.Color('#e8dcc0'), roughness: 0.6 }), 0.45);
    const glassMat = res.mat(new THREE.MeshStandardMaterial({ color: new THREE.Color('#1a2430'), roughness: 0.15, metalness: 0.3 }), 1.2);
    const house = (x: number, len: number, h: number, w: number) => {
      const y0 = deckY(tOf(x)) - 0.02;
      const body = new THREE.Mesh(res.geo(new THREE.BoxGeometry(len, h, w)), houseSide);
      body.position.set(x, y0 + h / 2, 0);
      grp.add(body);
      const roof = new THREE.Mesh(res.geo(new THREE.BoxGeometry(len + 0.06, 0.035, w + 0.06)), deckMat);
      roof.position.set(x, y0 + h + 0.017, 0);
      grp.add(roof);
      const portGeo = res.geo(new THREE.BoxGeometry(0.1, 0.06, 0.012));
      const n = Math.max(1, Math.round(len / 0.32));
      for (let k = 0; k < n; k++) {
        for (const s of [1, -1]) {
          const port = new THREE.Mesh(portGeo, glassMat);
          port.position.set(x - len / 2 + (len * (k + 0.5)) / n, y0 + h * 0.6, s * (w / 2 + 0.004));
          grp.add(port);
        }
      }
    };
    house(0.18, 1.05, 0.2, 0.62);
    house(-1.05, 0.56, 0.22, 0.5);
    const sky = new THREE.Mesh(res.geo(new THREE.BoxGeometry(0.26, 0.08, 0.26)), glassMat);
    sky.position.set(0.18, deckY(tOf(0.18)) + 0.25, 0);
    grp.add(sky);

    // Classic spoked wheel on a box binnacle aft.
    const wheelX = X_STERN + 0.42;
    const wheelY = deckY(tOf(wheelX));
    const woodMat = res.mat(new THREE.MeshStandardMaterial({ color: new THREE.Color('#6b4423'), roughness: 0.5 }), 0.7);
    const box = new THREE.Mesh(res.geo(new THREE.BoxGeometry(0.12, 0.26, 0.14)), woodMat);
    box.position.set(wheelX, wheelY + 0.13, 0);
    grp.add(box);
    const wheel = new THREE.Mesh(res.geo(new THREE.TorusGeometry(0.17, 0.014, 6, 20).rotateY(Math.PI / 2)), woodMat);
    wheel.position.set(wheelX + 0.08, wheelY + 0.34, 0);
    grp.add(wheel);
    const spokeGeo = res.geo(new THREE.CylinderGeometry(0.008, 0.008, 0.46, 4));
    for (let k = 0; k < 4; k++) {
      const spoke = new THREE.Mesh(spokeGeo, woodMat);
      spoke.position.copy(wheel.position);
      spoke.rotation.x = (k * Math.PI) / 4;
      grp.add(spoke);
    }

    // Three heavy guns a side, their muzzles through the bulwarks.
    grp.add(buildBroadside(res, [0.33, 0.5, 0.67], xAt, beam, deckY, 1.15));
    return grp;
  }
}

/** Bulwark band along both sides: from the deck edge up BULWARK_H, inset by `inset`. */
function bulwarkStrip(rings: THREE.Vector3[][], inset: number): THREE.BufferGeometry {
  const last = rings[0].length - 1;
  const pos: number[] = [];
  for (const side of [0, last]) {
    for (let i = 0; i < rings.length - 1; i++) {
      const a = rings[i][side];
      const b = rings[i + 1][side];
      const za = Math.sign(a.z) * Math.max(0, Math.abs(a.z) - inset);
      const zb = Math.sign(b.z) * Math.max(0, Math.abs(b.z) - inset);
      const ta = a.y + BULWARK_H;
      const tb = b.y + BULWARK_H;
      pos.push(a.x, a.y, za, b.x, b.y, zb, b.x, tb, zb * 0.99);
      pos.push(a.x, a.y, za, b.x, tb, zb * 0.99, a.x, ta, za * 0.99);
    }
  }
  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  geo.computeVertexNormals();
  return geo;
}
