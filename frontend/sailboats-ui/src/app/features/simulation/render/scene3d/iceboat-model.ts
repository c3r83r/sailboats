import * as THREE from 'three';
import { VesselClass } from '../../../../store/simulation/simulation.models';
import { clamp, clamp01, hashId } from '../../shared/sim-math';
import { BoatVisual, RigParams, VesselDriver, vesselModelLength } from './boat-visual';
import { loftBoard } from './hull-loft';
import { IceDust, IceDustLayout, iceDustKitFor } from './ice-dust';
import { ModelResources } from './model-resources';
import { SailShaper, createSailShape, makeDynamicLine, makeSailTexture, profile, setLine } from './sail-shaper';
import { BOAT_SCALE } from './scene-types';
import { VesselKit, identityMaterial, makeBurgeeGeometry } from './vessel-parts';

export type IceboatClass = Extract<VesselClass, 'iceboat_dn' | 'iceboat_duo' | 'iceboat_classic'>;

/** Steering runner: its full turn at full helm (rad). */
const STEER_MAX = 0.4;
/** A wreck's mast lies over the side this far (rad), its steering runner knocked askew. */
const WRECK_MAST_TILT = 1.15;
const WRECK_RUNNER_SKEW = 0.6;
/** An iceboat sails with its boom nearly on the centreline: this angle sheeted hard, plus this much eased right out (rad). */
const BOOM_MIN = 0.05;
const BOOM_EASE = 0.6;
/** Gaff (classic): peak rise above horizontal with the sail set, and the extra angle it sags off past the boom (rad). */
const GAFF_RISE = 0.6;
const GAFF_TWIST = 0.08;
const MAIN_SEGMENTS: [number, number] = [7, 12];
const JIB_SEGMENTS: [number, number] = [5, 10];
const CREW = 'crew';

/** A crew member: where the hips and shoulders are, and where the legs end (null = inside the hull). */
interface CrewPose {
  hip: [number, number, number];
  shoulders: [number, number, number];
  legs: [number, number, number] | null;
  /** Hands (model units). */
  hands: [[number, number, number], [number, number, number]];
  jacket: string;
}

/** One iceboat class's frame, runners and rig (model units: +X bow, +Y up, +Z starboard; the ice is y = 0). */
interface IceboatSpec {
  vessel: IceboatClass;
  xBow: number;
  xStern: number;
  /** Runner plank: where it crosses, half its span (the side runners' track), its depth and height. */
  plankX: number;
  halfTrack: number;
  plankY: number;
  plankDepth: number;
  /** Side runners: blade length and height, chock height between blade and plank. */
  runnerLength: number;
  runnerHeight: number;
  /** Steering runner: where, and whether it is at the stern (a stern-steerer turns the other way). */
  steerX: number;
  sternSteerer: boolean;
  steerLength: number;
  /** Underside of the frame above the steering runner. */
  steerTop: number;
  /** The frame: a pod fuselage (DN, two-person) or a long timber backbone (classic). */
  frame: 'pod' | 'backbone';
  /** Pod: half width / deck / bottom along the length (t 0 stern .. 1 bow). */
  podWidth: readonly (readonly [number, number])[];
  podTop: readonly (readonly [number, number])[];
  podBottom: readonly (readonly [number, number])[];
  /** Cockpit opening on the deck: x from / to and half width (pod). */
  cockpit: [number, number, number];
  hullColor: string;
  /** Mast: x, foot, masthead; boom height and length, main luff rise (or gaff throat rise), gaff length (0 = Bermuda). */
  mastX: number;
  mastFoot: number;
  mastTop: number;
  mastRadius: number;
  boomY: number;
  boomLength: number;
  headRise: number;
  gaff: number;
  sheetTo: [number, number, number];
  /** Jib (null = una-rig): tack, head on the mast, foot length, clew height, sheet lead (x, y, |z|). */
  jib: {
    tack: [number, number, number];
    head: [number, number, number];
    foot: number;
    clewY: number;
    lead: [number, number, number];
  } | null;
  sailBelly: number;
  crew: readonly CrewPose[];
}

const DN_L = vesselModelLength('iceboat_dn');
const DUO_L = vesselModelLength('iceboat_duo');
const CLASSIC_L = vesselModelLength('iceboat_classic');

const SPECS: Readonly<Record<IceboatClass, IceboatSpec>> = {
  // DN: a narrow plywood fuselage, the runner plank 40% from the stern, the steering runner
  // under the bow, a tall bendy mast and one battened sail; the skipper lies in the cockpit.
  iceboat_dn: {
    vessel: 'iceboat_dn',
    xBow: DN_L * 0.47,
    xStern: DN_L * 0.47 - DN_L,
    plankX: DN_L * 0.47 - DN_L * 0.6,
    halfTrack: DN_L * 0.32,
    plankY: 0.07,
    plankDepth: 0.028,
    runnerLength: 0.3,
    runnerHeight: 0.026,
    steerX: DN_L * 0.47 - 0.07,
    sternSteerer: false,
    steerLength: 0.22,
    steerTop: 0.11,
    frame: 'pod',
    podWidth: [[0, 0.055], [0.15, 0.08], [0.45, 0.09], [0.75, 0.072], [0.92, 0.042], [1, 0.012]],
    podTop: [[0, 0.2], [0.5, 0.215], [0.85, 0.19], [1, 0.15]],
    podBottom: [[0, 0.09], [0.5, 0.085], [0.8, 0.1], [1, 0.13]],
    cockpit: [DN_L * 0.47 - DN_L * 0.92, DN_L * 0.47 - DN_L * 0.45, 0.055],
    hullColor: '#eef1f4',
    mastX: DN_L * 0.47 - DN_L * 0.3,
    mastFoot: 0.2,
    mastTop: 2.25,
    mastRadius: 0.02,
    // Over the skipper's helmet.
    boomY: 0.5,
    boomLength: 0.95,
    headRise: 1.68,
    gaff: 0,
    sheetTo: [DN_L * 0.47 - DN_L * 0.95, 0.2, 0],
    jib: null,
    sailBelly: 0.17,
    crew: [
      {
        hip: [-0.12, 0.21, 0],
        shoulders: [-0.38, 0.33, 0],
        legs: null,
        hands: [[-0.2, 0.3, 0.09], [-0.2, 0.3, -0.09]],
        jacket: '#c8342d',
      },
    ],
  },
  // Two-person: a wider pod, the crew side by side, a jib on a forestay to the bow.
  iceboat_duo: {
    vessel: 'iceboat_duo',
    xBow: DUO_L * 0.48,
    xStern: DUO_L * 0.48 - DUO_L,
    plankX: DUO_L * 0.48 - DUO_L * 0.62,
    halfTrack: DUO_L * 0.318,
    plankY: 0.085,
    plankDepth: 0.034,
    runnerLength: 0.42,
    runnerHeight: 0.032,
    steerX: DUO_L * 0.48 - 0.09,
    sternSteerer: false,
    steerLength: 0.3,
    steerTop: 0.13,
    frame: 'pod',
    podWidth: [[0, 0.09], [0.15, 0.15], [0.45, 0.165], [0.72, 0.13], [0.9, 0.07], [1, 0.02]],
    podTop: [[0, 0.26], [0.5, 0.28], [0.85, 0.24], [1, 0.19]],
    podBottom: [[0, 0.11], [0.5, 0.104], [0.8, 0.12], [1, 0.155]],
    cockpit: [DUO_L * 0.48 - DUO_L * 0.9, DUO_L * 0.48 - DUO_L * 0.45, 0.12],
    hullColor: '#2f5d8c',
    mastX: DUO_L * 0.48 - DUO_L * 0.27,
    mastFoot: 0.27,
    mastTop: 2.85,
    mastRadius: 0.026,
    boomY: 0.6,
    boomLength: 1.25,
    headRise: 2.1,
    gaff: 0,
    sheetTo: [DUO_L * 0.48 - DUO_L * 0.95, 0.27, 0],
    jib: {
      tack: [DUO_L * 0.48 - 0.05, 0.24, 0],
      head: [DUO_L * 0.48 - DUO_L * 0.27, 2.1, 0],
      foot: 0.48,
      clewY: 0.36,
      lead: [DUO_L * 0.48 - DUO_L * 0.36, 0.28, 0.15],
    },
    sailBelly: 0.2,
    crew: [
      { hip: [-0.14, 0.27, 0.075], shoulders: [-0.44, 0.4, 0.075], legs: null, hands: [[-0.24, 0.37, 0.15], [-0.24, 0.37, 0.02]], jacket: '#24406e' },
      { hip: [-0.14, 0.27, -0.075], shoulders: [-0.44, 0.4, -0.075], legs: null, hands: [[-0.24, 0.37, -0.15], [-0.24, 0.37, -0.02]], jacket: '#e0701f' },
    ],
  },
  // The classic stern-steerer: a long timber backbone, the cross plank well forward with
  // the mast just before it, a gaff main with its boom over the stern and a big jib; the
  // steering runner at the very stern with a long tiller, the crew in the box aft.
  iceboat_classic: {
    vessel: 'iceboat_classic',
    xBow: CLASSIC_L * 0.5,
    xStern: -CLASSIC_L * 0.5,
    plankX: CLASSIC_L * 0.165,
    halfTrack: CLASSIC_L * 0.289,
    plankY: 0.31,
    plankDepth: 0.07,
    runnerLength: 0.62,
    runnerHeight: 0.075,
    steerX: -CLASSIC_L * 0.5 + 0.13,
    sternSteerer: true,
    steerLength: 0.45,
    steerTop: 0.345,
    frame: 'backbone',
    podWidth: [],
    podTop: [],
    podBottom: [],
    cockpit: [-CLASSIC_L * 0.43, -CLASSIC_L * 0.25, 0.27],
    hullColor: '#8a5a32',
    mastX: CLASSIC_L * 0.19,
    mastFoot: 0.495,
    mastTop: 4.3,
    mastRadius: 0.045,
    // High over the crew's box aft.
    boomY: 1.28,
    boomLength: 3.0,
    headRise: 2.6,
    gaff: 1.5,
    sheetTo: [-CLASSIC_L * 0.47, 0.62, 0],
    jib: {
      tack: [CLASSIC_L * 0.49, 0.55, 0],
      head: [CLASSIC_L * 0.19, 3.3, 0],
      foot: 1.05,
      clewY: 0.8,
      lead: [CLASSIC_L * 0.165 + 0.06, 0.35, 0.6],
    },
    sailBelly: 0.22,
    crew: [
      // The helmsman at the tiller, then two pairs on the box, all facing forward.
      { hip: [-1.95, 0.64, 0], shoulders: [-1.97, 0.95, 0], legs: [-1.72, 0.6, 0], hands: [[-1.74, 0.74, 0.06], [-1.76, 0.76, -0.06]], jacket: '#3b3f46' },
      { hip: [-1.62, 0.64, 0.16], shoulders: [-1.64, 0.95, 0.16], legs: [-1.4, 0.6, 0.16], hands: [[-1.52, 0.78, 0.25], [-1.52, 0.78, 0.08]], jacket: '#6a1f24' },
      { hip: [-1.62, 0.64, -0.16], shoulders: [-1.64, 0.95, -0.16], legs: [-1.4, 0.6, -0.16], hands: [[-1.52, 0.78, -0.25], [-1.52, 0.78, -0.08]], jacket: '#2e4a3a' },
      { hip: [-1.3, 0.64, 0.16], shoulders: [-1.32, 0.95, 0.16], legs: [-1.08, 0.6, 0.16], hands: [[-1.2, 0.78, 0.25], [-1.2, 0.78, 0.08]], jacket: '#5b3a29' },
      { hip: [-1.3, 0.64, -0.16], shoulders: [-1.32, 0.95, -0.16], legs: [-1.08, 0.6, -0.16], hands: [[-1.2, 0.78, -0.25], [-1.2, 0.78, -0.08]], jacket: '#2c3346' },
    ],
  },
};

class IceboatDriver implements VesselDriver {
  constructor(
    private readonly kit: IceboatKit,
    readonly visual: BoatVisual,
    readonly mastPivot: THREE.Group,
    readonly stays: THREE.Group,
    readonly steer: THREE.Group,
    readonly main: THREE.Mesh,
    readonly jib: THREE.Mesh | null,
    readonly boom: THREE.Mesh,
    readonly gaff: THREE.Mesh | null,
    readonly mainSheet: THREE.Line,
    readonly jibSheet: THREE.Line | null,
    readonly flagMat: THREE.Material,
    readonly dust: IceDust,
  ) {}

  update(p: RigParams): void {
    this.kit.update(this, p);
  }

  dispose(): void {
    this.main.geometry.dispose();
    this.jib?.geometry.dispose();
    this.mainSheet.geometry.dispose();
    this.jibSheet?.geometry.dispose();
    this.flagMat.dispose();
  }
}

/**
 * Iceboats (bojery): a frame on three steel runners - two at the ends of the
 * runner plank across the boat, one that steers (under the bow; at the stern
 * on the classic) and turns with the helm - a mast stepped forward and a sail
 * sheeted nearly amidships (iceboats sail in an apparent wind from ahead), and
 * the crew in winter gear and helmets: one skipper lying in the DN, two side by
 * side in the two-seater, five on the classic. Hiking: the body is lifted so
 * the lowest runner stays on the ice and the windward one comes up; capsized it
 * lies on its side, and a wreck lies on the ice with its mast over the side.
 * Snow dust flies from the runners at speed.
 */
export class IceboatKit implements VesselKit {
  readonly hull: THREE.Group;
  readonly hullGlow: THREE.Group;
  private readonly spec: IceboatSpec;
  private readonly sparMat: THREE.Material;
  private readonly steelMat: THREE.Material;
  private readonly darkMat: THREE.Material;
  private readonly sailMat: THREE.Material;
  private readonly sheetMat: THREE.Material;
  private readonly wireMat: THREE.Material;
  private readonly mastGeo: THREE.BufferGeometry;
  private readonly boomGeo: THREE.BufferGeometry;
  private readonly flagGeo: THREE.BufferGeometry;
  private readonly postGeo: THREE.BufferGeometry;
  private readonly steerBladeGeo: THREE.BufferGeometry;
  /** Radius 1, height 1 along +Y: limbs and the tiller, aimed with the shaper. */
  private readonly unitCylinder: THREE.BufferGeometry;
  private readonly stayGeos: THREE.BufferGeometry[] = [];
  private readonly mainUv: Float32Array;
  private readonly jibUv: Float32Array;
  private readonly labelY: number;
  private readonly dustLayout: IceDustLayout;
  /** Where the runners touch the ice (model units): the two side runners and the steering one. */
  private readonly contacts: THREE.Vector3[];

  // Scratch (no allocation per frame).
  private readonly shape = createSailShape();
  private readonly vTack = new THREE.Vector3();
  private readonly vBoomDir = new THREE.Vector3();
  private readonly vBoomEnd = new THREE.Vector3();
  private readonly vClew = new THREE.Vector3();
  private readonly vHead = new THREE.Vector3();
  private readonly vPeak = new THREE.Vector3();
  private readonly vGaffDir = new THREE.Vector3();
  private readonly vFullClew = new THREE.Vector3();
  private readonly vJibTack = new THREE.Vector3();
  private readonly vJibHead = new THREE.Vector3();
  private readonly vFairlead = new THREE.Vector3();
  private readonly vSheetTo = new THREE.Vector3();
  private readonly vTmp = new THREE.Vector3();

  constructor(
    private readonly res: ModelResources,
    private readonly shaper: SailShaper,
    vessel: IceboatClass,
  ) {
    const s = SPECS[vessel];
    this.spec = s;
    this.sparMat = res.mat(new THREE.MeshStandardMaterial({ color: new THREE.Color(s.frame === 'backbone' ? '#a5743f' : '#cfd5da'), roughness: 0.45, metalness: s.frame === 'backbone' ? 0.05 : 0.5 }), 0.8);
    this.steelMat = res.mat(new THREE.MeshStandardMaterial({ color: new THREE.Color('#c9d1d8'), roughness: 0.25, metalness: 0.85 }), 1);
    this.darkMat = res.mat(new THREE.MeshStandardMaterial({ color: new THREE.Color('#23272d'), roughness: 0.6 }), 0.4);
    this.sailMat = res.mat(
      new THREE.MeshStandardMaterial({
        color: new THREE.Color('#ffffff'),
        roughness: 0.85,
        side: THREE.DoubleSide,
        map: res.tex(
          makeSailTexture({
            cloth: s.frame === 'backbone' ? '#f4efe2' : '#f7f9fb',
            seams: 'rgba(110, 125, 140, 0.22)',
            battens: s.frame !== 'backbone',
            verticalSeams: s.frame !== 'backbone',
            footBand: s.frame === 'backbone' ? null : '#1d2b4a',
            leechBand: false,
          }),
        ),
      }),
      0.35,
    );
    this.sheetMat = res.mat(new THREE.LineBasicMaterial({ color: 0x2b2317 }));
    this.wireMat = res.mat(new THREE.LineBasicMaterial({ color: 0x1a140a, transparent: true, opacity: 0.55 }));
    const mastGeo = new THREE.CylinderGeometry(s.mastRadius * 0.7, s.mastRadius, s.mastTop - s.mastFoot, 8);
    mastGeo.translate(0, (s.mastTop - s.mastFoot) / 2, 0);
    this.mastGeo = res.geo(mastGeo);
    const boomGeo = new THREE.CylinderGeometry(s.mastRadius * 0.8, s.mastRadius * 0.8, 1, 6);
    boomGeo.rotateZ(Math.PI / 2);
    this.boomGeo = res.geo(boomGeo);
    this.flagGeo = res.geo(makeBurgeeGeometry());
    const big = s.frame === 'backbone';
    const postH = s.steerTop - s.runnerHeight;
    const postGeo = new THREE.BoxGeometry(big ? 0.06 : 0.03, postH, big ? 0.06 : 0.025);
    postGeo.translate(0, s.runnerHeight + postH / 2, 0);
    this.postGeo = res.geo(postGeo);
    const steerBladeGeo = new THREE.BoxGeometry(s.steerLength, s.runnerHeight, big ? 0.02 : 0.01);
    steerBladeGeo.translate(0, s.runnerHeight / 2, 0);
    this.steerBladeGeo = res.geo(steerBladeGeo);
    this.unitCylinder = res.geo(new THREE.CylinderGeometry(1, 1, 1, 7));
    // Standing rigging: forestay from the bow, side stays to the plank ends.
    const hound = new THREE.Vector3(s.mastX, s.mastFoot + (s.mastTop - s.mastFoot) * 0.78, 0);
    const bow = s.jib ? new THREE.Vector3(...s.jib.tack) : new THREE.Vector3(s.xBow - 0.02, s.mastFoot - 0.03, 0);
    this.stayGeos.push(res.geo(new THREE.BufferGeometry().setFromPoints([bow, hound])));
    for (const side of [1, -1]) {
      const end = new THREE.Vector3(s.plankX, s.plankY + s.plankDepth / 2, side * s.halfTrack * 0.97);
      this.stayGeos.push(res.geo(new THREE.BufferGeometry().setFromPoints([end, hound])));
    }
    this.mainUv = shaper.sailUv(...MAIN_SEGMENTS);
    this.jibUv = shaper.sailUv(...JIB_SEGMENTS);
    this.labelY = s.mastTop * BOAT_SCALE + 0.3;
    this.contacts = [
      new THREE.Vector3(s.plankX, 0, s.halfTrack),
      new THREE.Vector3(s.plankX, 0, -s.halfTrack),
      new THREE.Vector3(s.steerX, 0, 0),
    ];
    // Dust from the runners' heels (world units, boat frame).
    const heel = (x: number, len: number) => (x - len * 0.4) * BOAT_SCALE;
    this.dustLayout = {
      points: [
        [heel(s.plankX, s.runnerLength), s.halfTrack * BOAT_SCALE],
        [heel(s.plankX, s.runnerLength), -s.halfTrack * BOAT_SCALE],
        [heel(s.steerX, s.steerLength), 0],
      ],
      size: big ? 0.26 : 0.16,
      reach: big ? 1.4 : 0.9,
    };
    this.hull = this.buildHull();
    this.hullGlow = res.glowHull(this.hull);
  }

  create(boatId: string, highlighted: boolean): BoatVisual {
    const s = this.spec;
    const hull = (highlighted ? this.hullGlow : this.hull).clone();
    const visual = new BoatVisual(s.vessel, hull, highlighted, this.labelY, 1);

    // Mast (and its masthead flag) on a pivot at the foot: a wreck's mast lies over the side.
    const mastPivot = new THREE.Group();
    mastPivot.name = 'mast';
    mastPivot.position.set(s.mastX, s.mastFoot, 0);
    mastPivot.add(new THREE.Mesh(this.mastGeo, this.sparMat));
    const flagMat = identityMaterial(boatId);
    const flag = new THREE.Mesh(this.flagGeo, flagMat);
    flag.position.set(0, s.mastTop - s.mastFoot - 0.03, 0);
    flag.scale.setScalar(s.frame === 'backbone' ? 1.2 : 0.75);
    mastPivot.add(flag);
    visual.flag = flag;

    const stays = new THREE.Group();
    for (const g of this.stayGeos) {
      stays.add(new THREE.Line(g, this.wireMat));
    }

    // The steering runner on its post (and the classic's tiller), turned by the helm.
    const steer = new THREE.Group();
    steer.name = 'steerRunner';
    steer.position.set(s.steerX, 0, 0);
    const blade = new THREE.Mesh(this.steerBladeGeo, this.steelMat);
    blade.name = 'steerBlade';
    steer.add(new THREE.Mesh(this.postGeo, this.darkMat), blade);
    if (s.sternSteerer) {
      // A long tiller from the rudder post forward and up to the helmsman's hands.
      const tiller = new THREE.Mesh(this.unitCylinder, this.sparMat);
      this.shaper.alignY(tiller, this.vTmp.set(0, s.steerTop + 0.02, 0), this.vHead.set(0.42, s.steerTop + 0.4, 0), 0.02);
      steer.add(tiller);
    }

    const main = this.shaper.makeSailMesh(this.sailMat, ...MAIN_SEGMENTS);
    const boom = new THREE.Mesh(this.boomGeo, this.sparMat);
    boom.name = 'boom';
    const gaff = s.gaff > 0 ? new THREE.Mesh(this.boomGeo, this.sparMat) : null;
    const mainSheet = makeDynamicLine(this.sheetMat);
    const jib = s.jib ? this.shaper.makeSailMesh(this.sailMat, ...JIB_SEGMENTS) : null;
    const jibSheet = s.jib ? makeDynamicLine(this.sheetMat) : null;
    visual.rig.add(mastPivot, stays, steer, main, boom, mainSheet);
    for (const o of [gaff, jib, jibSheet]) {
      if (o) {
        visual.rig.add(o);
      }
    }
    const dust = new IceDust(iceDustKitFor(this.res), this.dustLayout, (hashId(boatId) % 100) * 0.0137);
    visual.group.add(dust.group);
    visual.driver = new IceboatDriver(this, visual, mastPivot, stays, steer, main, jib, boom, gaff, mainSheet, jibSheet, flagMat, dust);
    return visual;
  }

  update(d: IceboatDriver, p: RigParams): void {
    const s = this.spec;
    const shape = this.shape;
    const wreck = p.sunk;
    const deploy = clamp01(p.mainDeploy);
    const sheet = clamp01(p.mainSheet);
    const showMain = !p.sailsHidden && !wreck && deploy > 0.05;

    // A wreck lies on the ice with its mast over the side; otherwise it stands.
    d.mastPivot.rotation.x = wreck ? p.lee * WRECK_MAST_TILT : 0;
    d.stays.visible = !wreck;

    // Boom: hinged at the mast, sheeted nearly amidships.
    const boomAngle = BOOM_MIN + BOOM_EASE * (1 - sheet);
    const tack = this.vTack.set(s.mastX, s.boomY, 0);
    const boomDir = this.vBoomDir.set(-Math.cos(boomAngle), 0, p.lee * Math.sin(boomAngle));
    const boomEnd = this.vBoomEnd.copy(tack).addScaledVector(boomDir, s.boomLength);
    d.boom.visible = !p.sparsHidden && !wreck;
    this.shaper.alignX(d.boom, tack, boomEnd);
    d.main.visible = showMain;
    d.mainSheet.visible = showMain;
    if (d.gaff) {
      d.gaff.visible = showMain;
    }
    const power = deploy * (0.35 + 0.65 * sheet);
    if (showMain) {
      const set = 0.1 + 0.9 * deploy;
      const clew = this.vClew.copy(tack).addScaledVector(boomDir, s.boomLength * set);
      shape.leewardSign = p.lee;
      shape.belly = p.mainLuff ? 0.03 : s.sailBelly * power * p.camberScale;
      shape.flutter = p.mainLuff ? 0.09 * (0.5 + p.gust) : 0.01;
      shape.phase = p.t;
      shape.twist = 0.08;
      shape.roach = s.gaff > 0 ? 0 : 0.18;
      if (d.gaff) {
        // Gaff main: the throat rides up the mast and the gaff peaks up as the sail sets.
        const throat = this.vHead.set(s.mastX, s.boomY + s.headRise * set, 0);
        const rise = 0.06 + (GAFF_RISE - 0.06) * set;
        const ga = boomAngle + GAFF_TWIST * set;
        const gaffDir = this.vGaffDir.set(-Math.cos(ga) * Math.cos(rise), Math.sin(rise), p.lee * Math.sin(ga) * Math.cos(rise));
        const peak = this.vPeak.copy(throat).addScaledVector(gaffDir, s.gaff * (0.4 + 0.6 * set));
        this.shaper.alignX(d.gaff, throat, peak);
        this.shaper.shapeGaff(d.main, this.mainUv, tack, throat, clew, peak, shape);
      } else {
        const head = this.vHead.set(s.mastX, s.boomY + s.headRise * set, 0);
        this.shaper.shapeTriangle(d.main, this.mainUv, tack, head, clew, shape);
      }
      setLine(d.mainSheet, boomEnd, this.vSheetTo.set(s.sheetTo[0], s.sheetTo[1], s.sheetTo[2]));
    }

    // Jib (two-seater, classic): set and sheeted with the main, on the leeward side.
    const j = s.jib;
    if (d.jib && d.jibSheet && j) {
      d.jib.visible = showMain;
      d.jibSheet.visible = showMain;
      if (showMain) {
        const jibTack = this.vJibTack.set(j.tack[0], j.tack[1], j.tack[2]);
        const jibAngle = 0.1 + 0.5 * (1 - sheet);
        const fullClew = this.vFullClew.set(jibTack.x - Math.cos(jibAngle) * j.foot, j.clewY, p.lee * Math.sin(jibAngle) * j.foot);
        const set = 0.1 + 0.9 * deploy;
        const head = this.vJibHead.set(j.head[0], j.head[1], j.head[2]).sub(jibTack).multiplyScalar(set).add(jibTack);
        const clew = this.vClew.copy(fullClew).sub(jibTack).multiplyScalar(set).add(jibTack);
        shape.leewardSign = p.lee;
        shape.belly = p.mainLuff ? 0.04 : s.sailBelly * 1.2 * power * p.camberScale;
        shape.flutter = p.mainLuff ? 0.11 * (0.5 + p.gust) : 0.015;
        shape.phase = p.t + 1.7;
        shape.twist = 0.14;
        shape.roach = 0;
        this.shaper.shapeTriangle(d.jib, this.jibUv, jibTack, head, clew, shape);
        setLine(d.jibSheet, clew, this.vFairlead.set(j.lead[0], j.lead[1], p.lee * j.lead[2]));
      }
    }

    // The steering runner turns with the helm: a bow runner toward the turn, a stern one away from it.
    const helm = clamp(p.rudder, -1, 1) * STEER_MAX;
    d.steer.rotation.y = (s.sternSteerer ? helm : -helm) + (wreck ? WRECK_RUNNER_SKEW : 0);

    // Keep the lowest runner on the ice whatever the attitude: hiking lifts the
    // windward runner, a capsized boat rests on its leeward one.
    const body = d.visual.body;
    let low = 0;
    for (let i = 0; i < this.contacts.length; i++) {
      low = Math.min(low, this.vTmp.copy(this.contacts[i]).multiplyScalar(BOAT_SCALE).applyQuaternion(body.quaternion).y);
    }
    body.position.y = -low;

    d.dust.update(!p.capsized && !wreck && !p.anchored, p.speed, p.t, p.dt);
  }

  // The frame (pod or backbone), runner plank, side runners and the crew.
  private buildHull(): THREE.Group {
    const s = this.spec;
    const res = this.res;
    const grp = new THREE.Group();
    const hullMat = res.mat(new THREE.MeshStandardMaterial({ color: new THREE.Color(s.hullColor), roughness: s.frame === 'backbone' ? 0.5 : 0.3 }), 0.8);
    const woodMat = res.mat(new THREE.MeshStandardMaterial({ color: new THREE.Color('#b98a52'), roughness: 0.5 }), 0.6);

    if (s.frame === 'pod') {
      const t = (ctrl: readonly (readonly [number, number])[]) => (u: number) => profile(ctrl, u);
      grp.add(new THREE.Mesh(res.geo(loftBoard(s.xStern, s.xBow, t(s.podWidth), t(s.podTop), t(s.podBottom), 24, 14)), hullMat));
      // The cockpit opening on the deck.
      const [x0, x1, hw] = s.cockpit;
      const len = x1 - x0;
      const midT = ((x0 + x1) / 2 - s.xStern) / (s.xBow - s.xStern);
      const cockpit = new THREE.Mesh(res.geo(new THREE.BoxGeometry(len, 0.012, hw * 2)), this.darkMat);
      cockpit.position.set((x0 + x1) / 2, profile(s.podTop, midT) + 0.002, 0);
      grp.add(cockpit);
    } else {
      // A long timber backbone, its nose tapered, and the crew's box aft.
      const backbone = new THREE.Mesh(res.geo(new THREE.BoxGeometry(s.xBow - s.xStern, 0.15, 0.13)), hullMat);
      backbone.position.set((s.xBow + s.xStern) / 2, s.mastFoot - 0.075, 0);
      grp.add(backbone);
      const [x0, x1, hw] = s.cockpit;
      const box = new THREE.Mesh(res.geo(new THREE.BoxGeometry(x1 - x0, 0.12, hw * 2)), woodMat);
      box.position.set((x0 + x1) / 2, s.mastFoot + 0.06, 0);
      grp.add(box);
      // Wire stays from the plank ends to the bow and the stern hold the frame square.
      const wires: number[] = [];
      for (const side of [1, -1]) {
        const end = [s.plankX, s.plankY, side * s.halfTrack * 0.95];
        wires.push(...end, s.xBow - 0.05, s.mastFoot - 0.05, 0, ...end, s.xStern + 0.2, s.mastFoot - 0.05, 0);
      }
      const wireGeo = res.geo(new THREE.BufferGeometry());
      wireGeo.setAttribute('position', new THREE.Float32BufferAttribute(wires, 3));
      grp.add(new THREE.LineSegments(wireGeo, this.wireMat));
    }

    // Runner plank across the boat, a side runner at each end (chock + steel blade).
    const plank = new THREE.Mesh(res.geo(new THREE.BoxGeometry(s.plankDepth * 3, s.plankDepth, s.halfTrack * 2)), woodMat);
    plank.position.set(s.plankX, s.plankY, 0);
    grp.add(plank);
    const chockH = Math.max(0.01, s.plankY - s.plankDepth / 2 - s.runnerHeight);
    const chockGeo = res.geo(new THREE.BoxGeometry(s.runnerLength * 0.35, chockH, s.frame === 'backbone' ? 0.06 : 0.032));
    const bladeGeo = res.geo(new THREE.BoxGeometry(s.runnerLength, s.runnerHeight, s.frame === 'backbone' ? 0.022 : 0.01));
    for (const side of [1, -1]) {
      const chock = new THREE.Mesh(chockGeo, this.darkMat);
      chock.position.set(s.plankX, s.runnerHeight + chockH / 2, side * s.halfTrack);
      const blade = new THREE.Mesh(bladeGeo, this.steelMat);
      blade.name = 'runner';
      blade.position.set(s.plankX, s.runnerHeight / 2, side * s.halfTrack);
      grp.add(chock, blade);
    }
    const parts: CrewParts = {
      head: res.geo(new THREE.SphereGeometry(0.05, 10, 8)),
      helmet: res.geo(new THREE.SphereGeometry(0.06, 10, 6, 0, Math.PI * 2, 0, Math.PI * 0.55)),
      skin: res.mat(new THREE.MeshStandardMaterial({ color: new THREE.Color('#d6a47a'), roughness: 0.7 }), 0.3),
      helmetMat: res.mat(new THREE.MeshStandardMaterial({ color: new THREE.Color('#15181c'), roughness: 0.35 }), 0.6),
      trousers: res.mat(new THREE.MeshStandardMaterial({ color: new THREE.Color('#22262c'), roughness: 0.85 }), 0.3),
      jackets: new Map(),
    };
    for (const pose of s.crew) {
      grp.add(this.crewFigure(pose, parts));
    }
    return grp;
  }

  // A crew member in winter gear: a padded jacket, dark trousers and a helmet.
  private crewFigure(pose: CrewPose, parts: CrewParts): THREE.Group {
    const sh = this.shaper;
    const grp = new THREE.Group();
    grp.name = CREW;
    let jacket = parts.jackets.get(pose.jacket);
    if (!jacket) {
      jacket = this.res.mat(new THREE.MeshStandardMaterial({ color: new THREE.Color(pose.jacket), roughness: 0.8 }), 0.3);
      parts.jackets.set(pose.jacket, jacket);
    }
    const hip = new THREE.Vector3(...pose.hip);
    const shoulders = new THREE.Vector3(...pose.shoulders);
    const torso = new THREE.Mesh(this.unitCylinder, jacket);
    sh.alignY(torso, hip, shoulders, 0.07);
    const up = shoulders.clone().sub(hip).normalize();
    const headPos = shoulders.clone().addScaledVector(up, 0.09);
    const head = new THREE.Mesh(parts.head, parts.skin);
    head.position.copy(headPos);
    const helmet = new THREE.Mesh(parts.helmet, parts.helmetMat);
    helmet.position.copy(headPos).addScaledVector(up, 0.005);
    helmet.quaternion.setFromUnitVectors(new THREE.Vector3(0, 1, 0), up);
    grp.add(torso, head, helmet);
    for (const hand of pose.hands) {
      const arm = new THREE.Mesh(this.unitCylinder, jacket);
      const from = shoulders.clone().add(new THREE.Vector3(0, 0, Math.sign(hand[2] - shoulders.z) * 0.06));
      sh.alignY(arm, from, new THREE.Vector3(...hand), 0.026);
      grp.add(arm);
    }
    if (pose.legs) {
      for (const dz of [0.045, -0.045]) {
        const leg = new THREE.Mesh(this.unitCylinder, parts.trousers);
        sh.alignY(leg, hip.clone().setZ(hip.z + dz), new THREE.Vector3(pose.legs[0], pose.legs[1], pose.legs[2] + dz), 0.035);
        grp.add(leg);
      }
    }
    return grp;
  }
}

/** The crews' shared geometry and materials (one set per class). */
interface CrewParts {
  head: THREE.BufferGeometry;
  helmet: THREE.BufferGeometry;
  skin: THREE.Material;
  helmetMat: THREE.Material;
  trousers: THREE.Material;
  jackets: Map<string, THREE.Material>;
}
