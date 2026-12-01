import * as THREE from 'three';
import { clamp01, hashId } from '../../shared/sim-math';
import { BoatVisual, RigParams, VesselDriver, vesselModelLength } from './boat-visual';
import { deckGeometry, gunwaleCurve, interiorHalfWidth, loftHull, makeHullPaintTexture } from './hull-loft';
import { ModelResources } from './model-resources';
import { OutboardKit, OutboardMotor } from './outboard-motor';
import { PlaningSpray, SprayKit, SprayLayout } from './planing-spray';
import { SLOOP_SAIL, SailShaper, createSailShape, makeDynamicLine, makeSailTexture, profile, setLine } from './sail-shaper';
import { BOAT_SCALE } from './scene-types';
import { VesselKit, buildBroadside, identityMaterial, makeBurgeeGeometry } from './vessel-parts';

// Hull (model units: +X bow, +Y up, +Z port); 2/3 of the yacht's length.
const LENGTH = vesselModelLength('omega');
const X_BOW = LENGTH * 0.55;
const X_STERN = X_BOW - LENGTH;
const FOREDECK_X = 0.42;
const FLOOR_Y = -0.04;

// Fractional sloop rig on a single aluminium mast.
const MAST_X = 0.44;
const MAST_TOP = 2.3;
const BOOM_Y = 0.4;
const BOOM_LENGTH = 1.0;
const MAIN_HEAD_RISE = 1.8;
const JIB_TACK = new THREE.Vector3(X_BOW - 0.06, 0.27, 0);
const JIB_FULL_HEAD = new THREE.Vector3(MAST_X + 0.01, 1.74, 0);
const JIB_FOOT = 0.5;
const JIB_CLEW_Y = 0.36;
const MAINSHEET_TO = new THREE.Vector3(X_STERN + 0.2, 0.18, 0);
const JIB_FAIRLEAD = new THREE.Vector3(0.12, 0.22, 0.3);
const MAIN_SEGMENTS: [number, number] = [7, 12];
const JIB_SEGMENTS: [number, number] = [5, 10];

/** Name label height above the waterline (world units). */
const LABEL_Y = MAST_TOP * BOAT_SCALE + 0.3;

/** Spray thrown from the forward third when planing (world units). */
const SPRAY: SprayLayout = {
  x: 0.25 * BOAT_SCALE,
  halfBeam: 0.37 * BOAT_SCALE,
  length: 0.5,
  height: 0.2,
  reach: 0.38,
  tailX: X_STERN * BOAT_SCALE,
  tailLength: 0.32,
  tailHeight: 0.1,
};

class OmegaDriver implements VesselDriver {
  constructor(
    private readonly kit: OmegaKit,
    readonly main: THREE.Mesh,
    readonly jib: THREE.Mesh,
    readonly boom: THREE.Mesh,
    readonly mainSheet: THREE.Line,
    readonly jibSheet: THREE.Line,
    readonly spray: PlaningSpray,
    readonly flagMat: THREE.Material,
    readonly motor: OutboardMotor,
  ) {}

  update(p: RigParams): void {
    this.kit.update(this, p);
    this.motor.update(p);
  }

  dispose(): void {
    for (const o of [this.main, this.jib, this.mainSheet, this.jibSheet]) {
      o.geometry.dispose();
    }
    this.flagMat.dispose();
  }
}

/**
 * The Omega: a light open centreboard dinghy — varnished clinker hull, small
 * foredeck, floorboards and a thwart, centreboard and tiller, a fractional
 * sloop rig, one light swivel gun a side. Throws spray when planing.
 */
export class OmegaKit implements VesselKit {
  readonly hull: THREE.Group;
  readonly hullGlow: THREE.Group;
  private readonly rigTemplate: THREE.Group;
  private readonly boomGeo: THREE.BufferGeometry;
  private readonly sparMat: THREE.Material;
  private readonly sailMat: THREE.Material;
  private readonly jibMat: THREE.Material;
  private readonly sheetMat: THREE.Material;
  private readonly flagGeo: THREE.BufferGeometry;
  private readonly outboard: OutboardKit;

  private readonly vTack = new THREE.Vector3();
  private readonly vBoomDir = new THREE.Vector3();
  private readonly vBoomEnd = new THREE.Vector3();
  private readonly vClew = new THREE.Vector3();
  private readonly vHead = new THREE.Vector3();
  private readonly vFullClew = new THREE.Vector3();
  private readonly vFairlead = new THREE.Vector3();
  private readonly shape = createSailShape();
  private readonly mainUv: Float32Array;
  private readonly jibUv: Float32Array;

  constructor(
    private readonly res: ModelResources,
    private readonly shaper: SailShaper,
    private readonly sprayKit: SprayKit,
  ) {
    this.sparMat = res.mat(new THREE.MeshStandardMaterial({ color: new THREE.Color('#cfd5da'), roughness: 0.4, metalness: 0.5 }), 1);
    const boomGeo = new THREE.CylinderGeometry(0.022, 0.022, 1, 6);
    boomGeo.rotateZ(Math.PI / 2);
    this.boomGeo = res.geo(boomGeo);
    this.sailMat = res.mat(
      new THREE.MeshStandardMaterial({ color: new THREE.Color('#ffffff'), roughness: 0.9, side: THREE.DoubleSide, map: res.tex(makeSailTexture(SLOOP_SAIL)) }),
      0.35,
    );
    this.jibMat = res.mat(
      new THREE.MeshStandardMaterial({
        color: new THREE.Color('#ffffff'),
        roughness: 0.9,
        side: THREE.DoubleSide,
        map: res.tex(makeSailTexture({ ...SLOOP_SAIL, battens: false, leechBand: true })),
      }),
      0.35,
    );
    this.sheetMat = res.mat(new THREE.LineBasicMaterial({ color: 0x2b2317 }));
    this.flagGeo = res.geo(makeBurgeeGeometry());
    this.mainUv = shaper.sailUv(...MAIN_SEGMENTS);
    this.jibUv = shaper.sailUv(...JIB_SEGMENTS);
    this.hull = this.buildHull();
    this.hullGlow = res.glowHull(this.hull);
    this.rigTemplate = this.buildStandingRig();
    // A small outboard on the transom bracket, beside the rudder.
    this.outboard = new OutboardKit(res, { x: X_STERN - 0.02, y: 0.21, z: 0.17, scale: 0.75, light: new THREE.Vector3(MAST_X + 0.03, 1.9, 0) });
  }

  create(boatId: string, highlighted: boolean): BoatVisual {
    const hull = (highlighted ? this.hullGlow : this.hull).clone();
    const visual = new BoatVisual('omega', hull, highlighted, LABEL_Y, 1);
    const main = this.shaper.makeSailMesh(this.sailMat, ...MAIN_SEGMENTS);
    const jib = this.shaper.makeSailMesh(this.jibMat, ...JIB_SEGMENTS);
    const boom = new THREE.Mesh(this.boomGeo, this.sparMat);
    const mainSheet = makeDynamicLine(this.sheetMat);
    const jibSheet = makeDynamicLine(this.sheetMat);
    const flagMat = identityMaterial(boatId);
    const flag = new THREE.Mesh(this.flagGeo, flagMat);
    flag.position.set(MAST_X, MAST_TOP - 0.04, 0);
    flag.scale.setScalar(0.75);
    visual.rig.add(this.rigTemplate.clone(), main, jib, boom, mainSheet, jibSheet, flag);
    visual.flag = flag;
    const spray = new PlaningSpray(this.sprayKit, SPRAY, (hashId(boatId) % 100) * 0.37);
    visual.group.add(spray.group);
    const motor = this.outboard.create();
    visual.body.add(motor.group);
    visual.driver = new OmegaDriver(this, main, jib, boom, mainSheet, jibSheet, spray, flagMat, motor);
    return visual;
  }

  update(d: OmegaDriver, p: RigParams): void {
    const shape = this.shape;
    const showMain = !p.sailsHidden && p.mainDeploy > 0.05;
    d.main.visible = showMain;
    d.mainSheet.visible = showMain;
    const boomAngle = showMain ? 0.12 + (1 - p.mainSheet) * 0.95 : 0.1;
    const tack = this.vTack.set(MAST_X, BOOM_Y, 0);
    const boomDir = this.vBoomDir.set(-Math.cos(boomAngle), 0, p.lee * Math.sin(boomAngle));
    const boomEnd = this.vBoomEnd.copy(tack).addScaledVector(boomDir, BOOM_LENGTH);
    d.boom.visible = !p.sparsHidden;
    this.shaper.alignX(d.boom, tack, boomEnd);
    const power = p.mainDeploy * (0.35 + 0.65 * p.mainSheet);
    if (showMain) {
      const set = 0.1 + 0.9 * p.mainDeploy;
      const clew = this.vClew.copy(tack).addScaledVector(boomDir, BOOM_LENGTH * set);
      const head = this.vHead.set(MAST_X, BOOM_Y + MAIN_HEAD_RISE * set, 0);
      shape.leewardSign = p.lee;
      shape.belly = p.mainLuff ? 0.04 : 0.24 * power * p.camberScale;
      shape.flutter = p.mainLuff ? 0.1 * p.gust : 0.015;
      shape.phase = p.t;
      shape.twist = 0.1;
      shape.roach = 0.16;
      this.shaper.shapeTriangle(d.main, this.mainUv, tack, head, clew, shape);
      setLine(d.mainSheet, boomEnd, MAINSHEET_TO);
    }

    const rolled = clamp01(p.jibDeploy);
    const showJib = !p.sailsHidden && rolled > 0.02;
    d.jib.visible = showJib;
    d.jibSheet.visible = showJib;
    if (showJib) {
      const jibAngle = 0.22 + (1 - p.jibSheet) * 0.85;
      const fullClew = this.vFullClew.set(JIB_TACK.x - Math.cos(jibAngle) * JIB_FOOT, JIB_CLEW_Y, p.jibSide * Math.sin(jibAngle) * JIB_FOOT);
      const set = 0.1 + 0.9 * rolled;
      const head = this.vHead.copy(JIB_TACK).lerp(JIB_FULL_HEAD, set);
      const clew = this.vClew.copy(JIB_TACK).lerp(fullClew, set);
      const jibPower = rolled * (0.4 + 0.6 * p.jibSheet);
      shape.leewardSign = p.jibSide;
      shape.belly = p.jibLuff ? 0.05 : 0.3 * jibPower * p.camberScale;
      shape.flutter = p.jibLuff ? 0.12 * p.gust : 0.02;
      shape.phase = p.t + 1.7;
      shape.twist = 0.18;
      shape.roach = 0;
      this.shaper.shapeTriangle(d.jib, this.jibUv, JIB_TACK, head, clew, shape);
      setLine(d.jibSheet, clew, this.vFairlead.set(JIB_FAIRLEAD.x, JIB_FAIRLEAD.y, p.jibSide * JIB_FAIRLEAD.z));
    }
    d.spray.update(p.planing && showMain && !p.anchored && !p.capsized, power, p.t, p.dt);
  }

  private buildStandingRig(): THREE.Group {
    const res = this.res;
    const grp = new THREE.Group();
    const mast = new THREE.Mesh(res.geo(new THREE.CylinderGeometry(0.018, 0.026, MAST_TOP - FLOOR_Y, 10)), this.sparMat);
    mast.position.set(MAST_X, (MAST_TOP + FLOOR_Y) / 2, 0);
    grp.add(mast);
    const wireMat = res.mat(new THREE.LineBasicMaterial({ color: 0x1a140a, transparent: true, opacity: 0.5 }));
    const hound = new THREE.Vector3(MAST_X, 1.78, 0);
    const wires: [THREE.Vector3, THREE.Vector3][] = [[new THREE.Vector3(JIB_TACK.x + 0.02, JIB_TACK.y, 0), hound]];
    for (const s of [1, -1]) {
      wires.push([hound, new THREE.Vector3(MAST_X - 0.12, 0.22, 0.36 * s)]);
    }
    for (const [a, b] of wires) {
      grp.add(new THREE.Line(res.geo(new THREE.BufferGeometry().setFromPoints([a, b])), wireMat));
    }
    return grp;
  }

  private buildHull(): THREE.Group {
    const res = this.res;
    const grp = new THREE.Group();
    const beamCtrl: [number, number][] = [[0, 0.3], [0.15, 0.355], [0.4, 0.39], [0.6, 0.385], [0.8, 0.31], [0.93, 0.15], [1, 0.01]];
    const beam = (t: number) => profile(beamCtrl, t);
    const deckY = (t: number) => 0.2 + 0.08 * t * t + 0.015 * (1 - t) * (1 - t);
    const bottomY = (t: number) => -0.1 * Math.pow(Math.sin(Math.PI * Math.min(1, Math.max(0, t * 0.85 + 0.1))), 0.6);
    const paintMin = -0.11;
    const paintMax = 0.3;
    const lofted = loftHull(
      { xStern: X_STERN, xBow: X_BOW, stations: 20, sectionPoints: 13, halfBeam: beam, deckY, bottomY, fullness: 0.75 },
      paintMin,
      paintMax,
    );
    const rings = lofted.rings;
    const last = rings[0].length - 1;
    // Varnished mahogany clinker planking above a pale bottom.
    const frac = (y: number) => (y - paintMin) / (paintMax - paintMin);
    const paint = res.tex(makeHullPaintTexture([[0, '#d9dcd6'], [frac(-0.015), '#b8743f']], 18, 'rgba(50, 24, 6, 0.4)'));
    const hullMat = res.mat(new THREE.MeshStandardMaterial({ color: 0xffffff, map: paint, roughness: 0.32, side: THREE.DoubleSide }), 0.9);
    grp.add(new THREE.Mesh(res.geo(lofted.shell), hullMat));

    // Small foredeck and narrow side decks; open boat aft of the mast.
    const deckMat = res.mat(new THREE.MeshStandardMaterial({ color: new THREE.Color('#d2b07a'), roughness: 0.45 }), 0.7);
    grp.add(new THREE.Mesh(res.geo(deckGeometry(rings, (x) => x < FOREDECK_X, 0.045)), deckMat));
    const gunwaleMat = res.mat(new THREE.MeshStandardMaterial({ color: new THREE.Color('#7a4a25'), roughness: 0.4 }), 0.8);
    for (const side of [0, last]) {
      grp.add(new THREE.Mesh(res.geo(new THREE.TubeGeometry(gunwaleCurve(rings, side, 0.004), 28, 0.017, 5, false)), gunwaleMat));
    }

    // Floorboards following the hull's inside at FLOOR_Y.
    const floor: number[] = [];
    for (let i = 0; i < rings.length - 1; i++) {
      const xa = rings[i][0].x;
      const xb = rings[i + 1][0].x;
      if (xb > FOREDECK_X) {
        break;
      }
      const wa = Math.max(0, interiorHalfWidth(rings[i], FLOOR_Y) - 0.01);
      const wb = Math.max(0, interiorHalfWidth(rings[i + 1], FLOOR_Y) - 0.01);
      floor.push(xa, FLOOR_Y, wa, xb, FLOOR_Y, -wb, xb, FLOOR_Y, wb);
      floor.push(xa, FLOOR_Y, wa, xa, FLOOR_Y, -wa, xb, FLOOR_Y, -wb);
    }
    const floorGeo = res.geo(new THREE.BufferGeometry());
    floorGeo.setAttribute('position', new THREE.Float32BufferAttribute(floor, 3));
    floorGeo.computeVertexNormals();
    const boardMat = res.mat(new THREE.MeshStandardMaterial({ color: new THREE.Color('#c9a46e'), roughness: 0.75, side: THREE.DoubleSide }), 0.4);
    grp.add(new THREE.Mesh(floorGeo, boardMat));

    // Thwart across the boat just aft of the mast, and the centreboard case.
    const tOf = (x: number) => (x - X_STERN) / (X_BOW - X_STERN);
    const ringAt = (x: number) => rings[Math.round(tOf(x) * (rings.length - 1))];
    const thwartY = 0.12;
    const thwartW = 2 * interiorHalfWidth(ringAt(0.22), thwartY);
    const thwart = new THREE.Mesh(res.geo(new THREE.BoxGeometry(0.12, 0.025, Math.max(0.1, thwartW))), boardMat);
    thwart.position.set(0.22, thwartY, 0);
    grp.add(thwart);
    const aftThwartW = 2 * interiorHalfWidth(ringAt(X_STERN + 0.3), thwartY);
    const aftThwart = new THREE.Mesh(res.geo(new THREE.BoxGeometry(0.16, 0.025, Math.max(0.1, aftThwartW))), boardMat);
    aftThwart.position.set(X_STERN + 0.3, thwartY, 0);
    grp.add(aftThwart);
    const caseMesh = new THREE.Mesh(res.geo(new THREE.BoxGeometry(0.36, 0.13, 0.035)), gunwaleMat);
    caseMesh.position.set(0.02, FLOOR_Y + 0.065, 0);
    grp.add(caseMesh);

    // Centreboard and a transom-hung rudder with its tiller.
    const bladeMat = res.mat(new THREE.MeshStandardMaterial({ color: new THREE.Color('#3a3f45'), roughness: 0.5 }), 0.6);
    const board = new THREE.Mesh(res.geo(new THREE.BoxGeometry(0.26, 0.56, 0.02)), bladeMat);
    board.position.set(0.02, -0.37, 0);
    grp.add(board);
    const blade = new THREE.Mesh(res.geo(new THREE.BoxGeometry(0.15, 0.44, 0.022)), bladeMat);
    blade.position.set(X_STERN - 0.04, -0.08, 0);
    grp.add(blade);
    const head = new THREE.Mesh(res.geo(new THREE.BoxGeometry(0.07, 0.15, 0.04)), gunwaleMat);
    head.position.set(X_STERN - 0.04, 0.2, 0);
    grp.add(head);
    const tiller = new THREE.Mesh(res.geo(new THREE.BoxGeometry(0.52, 0.025, 0.025)), gunwaleMat);
    tiller.position.set(X_STERN + 0.22, 0.25, 0);
    tiller.rotation.z = -0.08;
    grp.add(tiller);

    // One light swivel gun a side, on the side deck aft.
    grp.add(buildBroadside(res, [0.3], lofted.xAt, beam, deckY, 0.72));
    return grp;
  }
}
