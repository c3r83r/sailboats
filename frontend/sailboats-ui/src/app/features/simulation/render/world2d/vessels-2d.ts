// Top-down 2D drawing of every vessel class: the sloop, the two-masted
// schooner, the Omega dinghy, the windsurf board, the kiteboard and the jet
// ski here; the catamarans and the trimaran (multihulls-2d) and the motor
// yacht (motoryacht-2d) reuse the sail and water primitives exported from
// here. Hulls and boards with their deck details and guns, rigs that follow the
// sail state and the heel, planing spray, the kite on its lines, the jet wash,
// and the knocked-down / sunk looks. Pure canvas helpers (no Angular, no three.js). The water canvas calls
// `Vessels2D.draw` per boat with the context already in the boat's local sprite
// frame: +x = bow, +y = starboard, SPRITE_UNITS_PER_WORLD_UNIT units per world
// unit, so every hull comes out at its catalogue length and beam.

import { ForesailKind, SailControl, SurfState, VesselClass } from '../../../../store/simulation/simulation.models';
import type { SailVisualState } from '../../helm/helm-model';
import { RAD2DEG, approach, clamp, deg2rad, hashId, signedAngleDelta, smoothingFactor } from '../../shared/sim-math';
import { VESSELS, VesselSpec } from '../../vessels/vessel-catalog';
import { BoardDesign, boardDesign } from '../board-designs';
import { canopyBays, drawCanopyDesign, drawSailDesign } from './board-designs-2d';
// These two import helpers from this module back: neither side may use the other at load time.
import { MotorYacht2D, motorYachtNavMount2D } from './motoryacht-2d';
import { Multihulls2D, multihullNavMount2D } from './multihulls-2d';
import { Moth2D, drawWing2D } from './foils-2d';
import { Iceboats2D, drawSkateBlades, skateFrame } from './ice-vessels-2d';
import {
  KITE_LINE_LENGTH,
  WindowVec,
  estimateKiteElevationDeg,
  kiteNoseVector,
  kiteOffset,
  parkedKiteHeading,
  roundRectPath,
} from '../sim-render-utils';

/** Boat sprites are drawn in local units: this many per world unit. */
export const SPRITE_UNITS_PER_WORLD_UNIT = 30;
/** Heel (degrees) drawn as a "full" lean (normalised heel 1) of the 2D rig. */
export const HEEL_FULL_SCALE_DEG = 35;

const SU = SPRITE_UNITS_PER_WORLD_UNIT;
const TAU = Math.PI * 2;
/** Rig shear per unit of normalised heel: the 2D lean of masts and sails. */
export const RIG_SHEAR = 0.18;
export const MAST_WOOD = '#3a2a12';
export const SPAR_WOOD = 'rgba(58, 42, 18, 0.9)';
export const WATER_TINT = 'rgba(26, 88, 118, 0.5)';
export const SPRAY = 'rgba(250, 253, 255, 0.95)';
export const RIPPLE = 'rgba(226, 244, 255, 0.5)';
export const RIDER_SUIT = '#1c2632';
export const RIDER_HEAD = '#d6a47a';
const PLAYER_MARK = '#ffd166';
const PLAYER_MARK_EDGE = 'rgba(40, 26, 6, 0.85)';
/** Kite falls / relaunches at this rate (fraction of the way per second). */
const KITE_DROP_RATE = 1.4;
/** Kite power (sweep, lean) follows the sheet at this rate per second. */
const KITE_POWER_RATE = 0.9;
/** Smoothing rate (1/s) of the windsurf rake and the board pitch between snapshots. */
const BOARD_TRACK_RATE = 9;
/**
 * The server's kite position / leading edge are followed at these rates (1/s):
 * they come already interpolated between snapshots, so this only takes the
 * corners off; brisk enough to keep a kiteloop round (as in 3D).
 */
const KITE_TRACK_RATE = 14;
const KITE_NOSE_RATE = 12;
/** Scratch for a leading edge worked out from a heading (kiteCanopyPoints). */
const NOSE_SCRATCH: WindowVec = { d: 0, r: 0, u: 1 };
/** Windsurf rig lean / planing stance follow at this rate (1/s): a tack swings the rig across instead of snapping. */
const WS_POSE_RATE = 5;
/** Small side-to-side wobble (fraction of KITE_SWEEP_DEG) of a powered kite placed by the server. */
const KITE_JITTER = 0.25;
/** Elevation (deg) from which a kite counts as parked overhead (no pull). */
const KITE_PARK_ELEV_DEG = 80;

/** Hull / identity colours of one boat (the water canvas caches them per boat id). */
export interface VesselColors {
  light: string;
  dark: string;
  edge: string;
  flag: string;
}

/** Per-frame inputs for drawing one vessel (the caller reuses one object). */
export interface VesselFrame2D {
  /** Per-boat state key (boat id). */
  key: string;
  vessel: VesselClass;
  isPlayer: boolean;
  color: VesselColors;
  /** Direction the wind blows TOWARD in the boat's local frame (rad). */
  windAngleLocal: number;
  /** Leeward side in the local frame: +1 starboard, -1 port (with hysteresis). */
  leewardSign: number;
  /** Normalised heel -1.2..1.2 (1 = HEEL_FULL_SCALE_DEG); + = to starboard. */
  heel: number;
  /** Speed for sail flutter (0 with the sails down). */
  speed: number;
  /** Rudder -1..1 (0 with the sails down). */
  rudder: number;
  /** Render-ready sails: furled when down, jib already winged / blanketed. */
  main: SailControl;
  jib: SailControl;
  mainState: SailVisualState;
  jibState: SailVisualState;
  /** The big headsail set beside the jib (its `kind` says which), null = none. */
  extra: SailControl | null;
  extraState: SailVisualState;
  /** Jib goose-winged on the whisker pole. */
  butterfly: boolean;
  /** Anchored, sunk or capsized. */
  sailsDown: boolean;
  sunk: boolean;
  capsized: boolean;
  planing: boolean;
  /** Kite flying (false = kite down in the water). */
  kiteUp: boolean;
  /** Windfoil / wingfoil: a pump stroke in progress (optional: older callers leave it out). */
  pumping?: boolean;
  /** Wingfoil: the wing's size (m2, 3..7; missing = the 5 m2 one). */
  wingSize?: number;
  /** Server kite azimuth: deg off dead downwind, + = clockwise on screen (NaN = not sent). */
  kiteAngle: number;
  /** Server kite elevation 0..90 deg, 90 = zenith (NaN = not sent). */
  kiteElevation: number;
  /** Kite parked at the zenith (overhead, minimum pull). */
  kiteZenith: boolean;
  /** Windsurf rig / kite lying in the water (null = not sent: older servers, use the sail state). */
  rigDown: boolean | null;
  /** Windsurf rig rake -1..1: + = mast tilted aft (luffing up), - = forward (bearing away). */
  rake: number;
  /** Board in the air (jump): no spray. */
  airborne: boolean;
  /** Board pitch in the air (deg, + = nose up): foreshortens the board seen from above. */
  pitch: number;
  /** Kite edge tension 0..1 (spray at the rail when hard on the edge). */
  edge: number;
  /** Windsurf: wave face ahead 0..1 (a foam crest in front of the board). */
  ramp: number;
  /** Board rider on foot (rig / kite down), wading or on the beach; `ashore` = on the sand. */
  walking: boolean;
  ashore: boolean;
  /** On foot with only the board, the rig / kite packed away (walking to or from the beach). */
  stowed: boolean;
  /**
   * Kite flight direction on the window seen from behind the rider (deg: 0 = up
   * to the zenith, +90 = rider's right, +-180 = down; NaN = not sent).
   */
  kiteHeading: number;
  /** Bar tilt -1 (left end pulled) .. +1 (right end pulled). */
  kiteSteer: number;
  /** Kite / sail size in m2 (0 = the reference rig) and a ram-air foil kite. */
  gearSize: number;
  gearFoil: boolean;
  /** Keelboat outboard: lowered into the water / running, throttle -1 (astern) .. 1 (ahead), as the jet ski's. */
  engineDown: boolean;
  engineOn: boolean;
  throttle: number;
  /** Surfers: paddling, riding or wiped out (null for the others) and the foil's lift 0..1. */
  surf: SurfState | null;
  foilLift: number;
  /** Animation phase (rad, ~2.4 per second). */
  phase: number;
  /** Frame time (s). */
  dt: number;
  /** Screen pixels per sprite unit (keeps hairlines visible). */
  scale: number;
  /** Direction cast shadows fall toward, in the local frame (unit). */
  shadowX: number;
  shadowY: number;
  /** Longest kite line (sprite units) that still keeps the kite on screen. */
  kiteLineMax: number;
}

export function createVesselFrame2D(): VesselFrame2D {
  const furled: SailControl = { deploy: 0, sheet: 0, side: 0 };
  return {
    key: '',
    vessel: 'sloop',
    isPlayer: false,
    color: { light: '#d8b98a', dark: '#a07e52', edge: '#6b4b26', flag: '#e04848' },
    windAngleLocal: 0,
    leewardSign: 1,
    heel: 0,
    speed: 0,
    rudder: 0,
    main: furled,
    jib: furled,
    mainState: 'down',
    jibState: 'down',
    extra: null,
    extraState: 'down',
    butterfly: false,
    sailsDown: false,
    sunk: false,
    capsized: false,
    planing: false,
    kiteUp: true,
    kiteAngle: NaN,
    kiteElevation: NaN,
    kiteZenith: false,
    rigDown: null,
    rake: 0,
    airborne: false,
    pitch: 0,
    edge: 0,
    ramp: 0,
    walking: false,
    ashore: false,
    stowed: false,
    kiteHeading: NaN,
    kiteSteer: 0,
    gearSize: 0,
    gearFoil: false,
    engineDown: false,
    engineOn: false,
    throttle: 0,
    surf: null,
    foilLift: 0,
    phase: 0,
    dt: 0.016,
    scale: 1,
    shadowX: 0.62,
    shadowY: 0.78,
    kiteLineMax: KITE_LINE_LENGTH * SU,
  };
}

/** Size-dependent placement of the per-boat overlays (sprite units). */
export interface VesselLayout2D {
  /** Bow tip ahead of the pivot (anchor badge). */
  bow: number;
  /** Radius of the player's highlight disc. */
  highlight: number;
  /** Overlay distance factor, 1 = sloop: name label, health bar, status text. */
  overlay: number;
  /** Cast-shadow ellipse half axes, gradient radius and offset. */
  shadowLength: number;
  shadowBeam: number;
  shadowRadius: number;
  shadowOffset: number;
  /** Wake width factor (beam relative to the sloop). */
  wake: number;
}

export function halfLength(spec: VesselSpec): number {
  return (spec.length * SU) / 2;
}

export function halfBeam(spec: VesselSpec): number {
  return (spec.beam * SU) / 2;
}

// ---- geometry ---------------------------------------------------------------
// The sloop keeps its hand-tuned sprite (hull 37 + rudder 8 units = 1.5 world
// units); every other class is laid out from its catalogue length and beam.

export interface Pt {
  x: number;
  y: number;
}

export interface MainGeom {
  mastX: number;
  footBase: number;
  footGain: number;
}

export interface JibGeom {
  tackX: number;
  luffBase: number;
  luffGain: number;
  /** Where the forestay meets the mast (and the whisker pole starts). */
  mastX: number;
}

export interface SailPalette {
  trim: string;
  luffMain: string;
  luffJib: string;
  stall: string;
  back: string;
  /** Outline of a drawing sail (default: same as the fill). */
  edge?: string;
}

export const WHITE_SAILS: SailPalette = {
  trim: '#ffffff',
  luffMain: 'rgba(255, 255, 255, 0.97)',
  luffJib: 'rgba(255, 255, 255, 0.95)',
  stall: 'rgba(255, 232, 196, 0.97)',
  back: 'rgba(255, 198, 198, 0.97)',
};

/** Traditional off-white canvas for the schooner, seamed so it reads over the deck. */
export const CANVAS_SAILS: SailPalette = {
  trim: '#fbf6e9',
  luffMain: 'rgba(251, 246, 233, 0.97)',
  luffJib: 'rgba(251, 246, 233, 0.95)',
  stall: 'rgba(255, 224, 182, 0.97)',
  back: 'rgba(255, 194, 186, 0.97)',
  edge: 'rgba(132, 108, 72, 0.8)',
};

/** Dinghy sails: white, with a thin seam so they read over the white hull. */
export const DINGHY_SAILS: SailPalette = { ...WHITE_SAILS, edge: 'rgba(110, 124, 138, 0.75)' };

const SLOOP_MAIN: MainGeom = { mastX: 5, footBase: 5, footGain: 14 };
const SLOOP_JIB: JibGeom = { tackX: 15, luffBase: 4, luffGain: 10, mastX: 5 };
/** Two guns per broadside (x, y pairs); no bow/stern chasers. */
const SLOOP_GUNS: readonly number[] = [4, -5, -6, -5, 4, 5, -6, 5];
const SLOOP_PLANKS: readonly number[] = [-4, -1.5, 1.5, 4];

/** Where an outboard hangs: transom bracket (x, y beside the rudder) and its size factor. */
export interface OutboardMount {
  x: number;
  y: number;
  size: number;
}

const SLOOP_OUTBOARD: OutboardMount = { x: -15.6, y: 3.4, size: 1 };

const SCH_L = halfLength(VESSELS.schooner);
const SCH_B = halfBeam(VESSELS.schooner);
const SCH_BOW = SCH_L * 0.88;
const SCH_STERN = -SCH_L * 0.86;
const SCH_BOWSPRIT = SCH_L * 1.14;
const SCH_FORE_X = SCH_L * 0.38;
const SCH_MAIN_X = -SCH_L * 0.12;
const SCH_GUN_X: readonly number[] = [SCH_L * 0.3, 0, -SCH_L * 0.3];
const SCH_OUTBOARD: OutboardMount = { x: SCH_STERN, y: SCH_B * 0.42, size: 1.3 };
const SCH_FORESAIL = { mastX: SCH_FORE_X, footBase: 4, footGain: 12 };
const SCH_MAINSAIL = { mastX: SCH_MAIN_X, footBase: 6, footGain: 18 };
const SCH_JIB: JibGeom = { tackX: SCH_BOWSPRIT, luffBase: 6, luffGain: 16, mastX: SCH_FORE_X };
/** Mast heights (sprite units) when they lie on the water after a knockdown. */
const SCH_FORE_MAST_LEN = SCH_L * 1.35;
const SCH_MAIN_MAST_LEN = SCH_L * 1.55;
/** Gaff length as a fraction of the boom. */
const GAFF_RATIO = 0.7;

const OM_L = halfLength(VESSELS.omega);
const OM_B = halfBeam(VESSELS.omega);
const OM_BOW = OM_L * 0.93;
const OM_STERN = -OM_L * 0.83;
const OM_MAST_X = OM_L * 0.4;
const OM_GUN_X = -OM_L * 0.3;
const OM_MAIN: MainGeom = { mastX: OM_MAST_X, footBase: 3, footGain: 10 };
const OM_JIB: JibGeom = { tackX: OM_BOW - 1, luffBase: 2, luffGain: 5.5, mastX: OM_MAST_X };
const OM_MAST_LEN = VESSELS.omega.length * SU * 1.2;
const OM_OUTBOARD: OutboardMount = { x: OM_STERN, y: OM_B * 0.5, size: 0.75 };

const WS_L = halfLength(VESSELS.windsurf);
const WS_B = halfBeam(VESSELS.windsurf);
const WS_FOOT_X = WS_L * 0.12;
/** Rig sizes in board lengths: 4.6 m mast, 1.9 m wishbone on a 2.4 m board. */
const WS_REF_SAIL = 5.8;
const WS_CAMBER_FROM = 7.8;
const WS_MAST_LEN = VESSELS.windsurf.length * SU * 1.9;
const WS_BOOM_LEN = VESSELS.windsurf.length * SU * 0.78;
const WS_BOOM_HEIGHT = 0.3; // fraction of the mast
/** Luffing (uphauled, sail flagging): the rig tipped a little to leeward (deg). */
const WS_LUFF_LEAN_DEG = 14;
/** Rake of the mast (deg, fore and aft) at rake = +/-1, and the extra aft rake on the plane. */
const WS_RAKE_MAX_DEG = 24;
const WS_AFT_PLANING_DEG = 6;
/** How far outboard of the boom the rider's shoulders hang (an arm's length seen from above). */
const WS_ARM = 3;
/** Control-point offset of each wishbone tube (gives a ~1.6 unit half-width). */
const WISHBONE_CTRL = 3.2;

const SURF_L = halfLength(VESSELS.surfing);
const SURF_B = halfBeam(VESSELS.surfing);
const FOIL_L = halfLength(VESSELS.foilsurfing);
const FOIL_B = halfBeam(VESSELS.foilsurfing);

const KB_L = halfLength(VESSELS.kite);
const KB_B = halfBeam(VESSELS.kite);

const JS_L = halfLength(VESSELS.jetski);
const JS_B = halfBeam(VESSELS.jetski);
const JS_STERN = -JS_L * 0.94;
/** Handlebars on the console, the rider's seat on the saddle. */
const JS_BAR_X = JS_L * 0.3;
const JS_SEAT_X = -JS_L * 0.16;
/** Speed (world units / s) at which the wash and the spray are at their fullest. */
const JS_FAST_SPEED = 6;
/** Half the handlebar's width, and how far it turns at full lock (rad). */
const JS_GRIP = JS_B * 0.72;
const JS_BAR_TURN = 0.5;
const JS_HULL_WHITE = '#f4f6f7';
const JS_BOTTOM = '#262b31';
const JS_HELMET = '#eef1f3';
/** The rider's life vest (as in 3D): reads against the dark saddle. */
const JS_VEST = '#f08a24';
/**
 * Kite size (sprite units) on full lines: arc radius, half arc (rad) and centre
 * chord, as in 3D: about 1.15 world units (5.7 m) between the wingtips of an
 * open-C arc and 0.42 (2.1 m) of chord, on 5-unit (25 m) lines. The whole kite
 * shrinks with its lines when they are shortened to stay on screen.
 */
export const KITE_ARC_R = 20;
export const KITE_ARC_HALF = 1.05;
export const KITE_CHORD = 12.5;
const KITE_MIN_SCALE = 0.35;
/** Leading-edge samples from wingtip to wingtip; struts sit on every other sample. */
export const KITE_SEGMENTS = 12;
const KITE_STRUTS: readonly number[] = [2, 4, 6, 8, 10];
/** Samples where the two front lines meet the bridle under the leading edge. */
const KITE_FRONT_LINES: readonly number[] = [4, 8];
const KITE_FOIL_FRONT_LINES: readonly number[] = [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11];
/** How far the trailing edge is cut back between struts (share of the chord there). */
const KITE_SCALLOP = 0.2;
/** The canopy's wingtips and struts as the rider's design sees them (its wingtip panels and panel blocks sit between them). */
const KITE_DESIGN_BAYS = canopyBays(KITE_SEGMENTS, KITE_STRUTS);
/** LEI shape: how far the tips bow toward the lines, and how far they are swept back. */
const KITE_BOW = 1;
const KITE_SWEEP = 0.45;
/** Elevation assumed for the kite's orientation when the server sends none. */
const KITE_DEFAULT_ELEV_DEG = 35;

function layoutFor(spec: VesselSpec, bow: number): VesselLayout2D {
  const lengthK = spec.length / VESSELS.sloop.length;
  const beamK = spec.beam / VESSELS.sloop.beam;
  return {
    bow,
    highlight: 26 * Math.max(0.55, lengthK),
    overlay: clamp(lengthK, 0.62, 1.7),
    shadowLength: 23 * lengthK,
    shadowBeam: 10 * beamK,
    shadowRadius: 24 * lengthK,
    shadowOffset: 7 * clamp(lengthK, 0.5, 1.3),
    wake: clamp(beamK, 0.4, 1.6),
  };
}

const LAYOUTS: Readonly<Record<VesselClass, VesselLayout2D>> = {
  sloop: layoutFor(VESSELS.sloop, 20),
  schooner: layoutFor(VESSELS.schooner, SCH_BOW + 4),
  omega: layoutFor(VESSELS.omega, OM_BOW),
  windsurf: layoutFor(VESSELS.windsurf, WS_L),
  kite: layoutFor(VESSELS.kite, KB_L),
  surfing: layoutFor(VESSELS.surfing, SURF_L),
  foilsurfing: layoutFor(VESSELS.foilsurfing, FOIL_L),
  // A powered deep-V: a wake like a boat half again its size (as in 3D).
  jetski: { ...layoutFor(VESSELS.jetski, JS_L), wake: clamp((1.5 * VESSELS.jetski.beam) / VESSELS.sloop.beam, 0.4, 1.6) },
  catamaran: layoutFor(VESSELS.catamaran, halfLength(VESSELS.catamaran)),
  luxcat: layoutFor(VESSELS.luxcat, halfLength(VESSELS.luxcat)),
  // The giant: name, status and health clear its floats; a wake as wide as its hulls spread.
  trimaran: { ...layoutFor(VESSELS.trimaran, halfLength(VESSELS.trimaran)), overlay: 3.6, wake: 2.8 },
  // A big planing hull throws a broad wake.
  motoryacht: { ...layoutFor(VESSELS.motoryacht, halfLength(VESSELS.motoryacht)), wake: 2.2 },
  // Ice craft: laid out from their own lengths (the bow is the steering runner / the board's nose).
  iceboat_dn: layoutFor(VESSELS.iceboat_dn, halfLength(VESSELS.iceboat_dn)),
  iceboat_duo: layoutFor(VESSELS.iceboat_duo, halfLength(VESSELS.iceboat_duo)),
  iceboat_classic: layoutFor(VESSELS.iceboat_classic, halfLength(VESSELS.iceboat_classic)),
  ice_windsurf: layoutFor(VESSELS.ice_windsurf, WS_L),
  ice_kite: layoutFor(VESSELS.ice_kite, KB_L),
  // Aircraft (drawn by aircraft-2d): laid out by their whole outline - rotor, wingspan, envelope.
  helicopter: airLayout(VESSELS.helicopter),
  floatplane: airLayout(VESSELS.floatplane),
  paraglider: airLayout(VESSELS.paraglider),
  paramotor: airLayout(VESSELS.paramotor),
  balloon: airLayout(VESSELS.balloon),
  // Foiling craft: their siblings' outlines (the Moth its own narrow one).
  windfoil: layoutFor(VESSELS.windfoil, WS_L),
  kitefoil: layoutFor(VESSELS.kitefoil, KB_L),
  wingfoil: layoutFor(VESSELS.wingfoil, WS_L),
  moth: layoutFor(VESSELS.moth, halfLength(VESSELS.moth)),
  foilcat: layoutFor(VESSELS.foilcat, halfLength(VESSELS.foilcat)),
  // The trimaran's hull on foils: its overlay and shadow a hair inside the trimaran's (the
  // classic keeps the biggest outline on the chart), its wake as wide.
  foiltri: (() => {
    const tri = layoutFor(VESSELS.foiltri, halfLength(VESSELS.foiltri));
    return { ...tri, highlight: tri.highlight * 0.99, overlay: 3.55, shadowLength: tri.shadowLength * 0.99, wake: 2.8 };
  })(),
};

function airLayout(spec: VesselSpec): VesselLayout2D {
  const size = Math.max(spec.length, spec.span ?? spec.beam);
  return layoutFor({ ...spec, length: size, beam: Math.max(spec.beam, size * 0.4) }, (size * SU) / 2);
}

/** Overlay / shadow / wake sizes for a vessel class (unknown or missing = sloop). */
export function vesselLayout2D(id: string | null | undefined): VesselLayout2D {
  return (id && (LAYOUTS as Record<string, VesselLayout2D>)[id]) || LAYOUTS.sloop;
}

// ---- navigation lights (night) ---------------------------------------------------

/**
 * Where a keelboat carries its navigation lights in the sprite frame (+x bow,
 * +y starboard, sprite units), seen from above: the sidelights at the bow
 * (green at +y, red mirrored to port), the stern light on the transom, and the
 * mast that carries the masthead (engine) light and the all-round anchor light.
 */
export interface NavLightMount2D {
  sideX: number;
  sideY: number;
  sternX: number;
  mastX: number;
  /**
   * A power-driven vessel (the motor yacht): its white masthead light burns
   * whenever it is under way, not only with an auxiliary engine running.
   */
  powered?: boolean;
  /** Cabin, deck and underwater lights that glow at night, afloat, under way or at anchor. */
  glows?: readonly NavGlow2D[];
}

/** One cabin / deck / underwater light (sprite frame), its radius (sprite units) and colour ("r, g, b"). */
export interface NavGlow2D {
  x: number;
  y: number;
  r: number;
  rgb: string;
}

/** Keelboats, the dinghy and the jet ski carry lights; boards carry none (as in 3D). */
const NAV_LIGHT_MOUNTS_2D: Readonly<Partial<Record<VesselClass, NavLightMount2D>>> = {
  sloop: { sideX: 11, sideY: 4, sternX: -16.2, mastX: SLOOP_MAIN.mastX },
  schooner: { sideX: SCH_L * 0.45, sideY: SCH_B * 0.72, sternX: SCH_STERN + 1, mastX: SCH_FORE_X },
  omega: { sideX: OM_L * 0.45, sideY: OM_B * 0.7, sternX: OM_STERN + 0.8, mastX: OM_MAST_X },
  jetski: { sideX: JS_L * 0.6, sideY: JS_B * 0.5, sternX: JS_STERN + 0.6, mastX: JS_BAR_X },
};

/**
 * Light positions of a vessel class, or null for one without lights (boards,
 * unknown). The multihulls and the motor yacht keep theirs with their drawings
 * (asked for here, never at load time: those modules import this one).
 */
export function navLightMount2D(id: string | null | undefined): NavLightMount2D | null {
  if (!id) {
    return null;
  }
  return (NAV_LIGHT_MOUNTS_2D as Record<string, NavLightMount2D | undefined>)[id] ?? multihullNavMount2D(id) ?? motorYachtNavMount2D(id);
}

/** Boat state the lights depend on (a `BoatState` fits as is). */
export interface NavLightState2D {
  anchored?: boolean;
  capsized?: boolean;
  sunk?: boolean;
  engineOn?: boolean;
}

/** Lamp colours (r, g, b), close to the 3D lamps. */
export const NAV_LIGHT_RGB_2D = {
  red: '255, 64, 48',
  green: '64, 255, 128',
  white: '255, 247, 228',
} as const;

/** Lights burn above this `lampsOn` (the same threshold as in 3D). */
const NAV_LAMPS_MIN = 0.05;
/** Lamp core radius: per sprite unit, clamped to a readable pixel range; glow radius as a multiple of it. */
const NAV_CORE_UNITS = 1;
const NAV_CORE_MIN_PX = 1.3;
const NAV_CORE_MAX_PX = 3;
const NAV_GLOW = 3.2;

/**
 * Navigation lights of one keelboat (or jet ski) at night, seen from above (handbook pp.
 * 81–85, as in 3D). Under way: red to port and green to starboard at the bow,
 * the white stern light, and with the engine running the white masthead light;
 * at anchor one white all-round light; capsized or sunk, and on the boards,
 * nothing. Drawn additively in screen space after the night tint, so a boat
 * out on a dark lake still shows as points of light: (`x`, `y`) is the boat's
 * pivot on screen, `headingRad` its heading on screen, `scale` screen pixels
 * per sprite unit, `lamps` the environment's `lampsOn` (by day nothing is drawn).
 */
export function drawNavLights2D(
  ctx: CanvasRenderingContext2D,
  vessel: string | null | undefined,
  state: NavLightState2D,
  x: number,
  y: number,
  headingRad: number,
  scale: number,
  lamps: number,
): void {
  const mount = navLightMount2D(vessel);
  const night = Number.isFinite(lamps) ? lamps : 0;
  if (!mount || night <= NAV_LAMPS_MIN || state.capsized || state.sunk || !Number.isFinite(headingRad)) {
    return;
  }
  const k = Math.min(1, night * 1.25);
  const sc = Number.isFinite(scale) && scale > 0 ? scale : 1;
  const core = clamp(NAV_CORE_UNITS * sc, NAV_CORE_MIN_PX, NAV_CORE_MAX_PX);
  const cos = Math.cos(headingRad) * sc;
  const sin = Math.sin(headingRad) * sc;
  ctx.save();
  ctx.globalCompositeOperation = 'lighter';
  // Cabin, deck and underwater lights first, under the navigation lights.
  for (const g of mount.glows ?? []) {
    navGlow(ctx, x + g.x * cos - g.y * sin, y + g.x * sin + g.y * cos, g.rgb, k, Math.max(core * 1.5, g.r * sc));
  }
  if (state.anchored) {
    navLamp(ctx, x + mount.mastX * cos, y + mount.mastX * sin, NAV_LIGHT_RGB_2D.white, k, core);
  } else {
    // Local (lx, ly) -> screen: rotate by the heading, scale to pixels.
    navLamp(ctx, x + mount.sideX * cos + mount.sideY * sin, y + mount.sideX * sin - mount.sideY * cos, NAV_LIGHT_RGB_2D.red, k, core);
    navLamp(ctx, x + mount.sideX * cos - mount.sideY * sin, y + mount.sideX * sin + mount.sideY * cos, NAV_LIGHT_RGB_2D.green, k, core);
    navLamp(ctx, x + mount.sternX * cos, y + mount.sternX * sin, NAV_LIGHT_RGB_2D.white, k, core);
    if (state.engineOn || mount.powered) {
      navLamp(ctx, x + mount.mastX * cos, y + mount.mastX * sin, NAV_LIGHT_RGB_2D.white, k, core);
    }
  }
  ctx.restore();
}

// A soft pool of cabin / deck light: a gradient only (no hard core), additive.
function navGlow(ctx: CanvasRenderingContext2D, x: number, y: number, rgb: string, k: number, r: number): void {
  const g = ctx.createRadialGradient(x, y, 0, x, y, r);
  g.addColorStop(0, `rgba(${rgb}, ${0.55 * k})`);
  g.addColorStop(1, `rgba(${rgb}, 0)`);
  ctx.fillStyle = g;
  ctx.beginPath();
  ctx.arc(x, y, r, 0, TAU);
  ctx.fill();
}

// One lamp: a soft halo and a solid core, additive.
function navLamp(ctx: CanvasRenderingContext2D, x: number, y: number, rgb: string, k: number, core: number): void {
  const glowR = core * NAV_GLOW;
  const g = ctx.createRadialGradient(x, y, 0, x, y, glowR);
  g.addColorStop(0, `rgba(${rgb}, ${0.6 * k})`);
  g.addColorStop(1, `rgba(${rgb}, 0)`);
  ctx.fillStyle = g;
  ctx.beginPath();
  ctx.arc(x, y, glowR, 0, TAU);
  ctx.fill();
  ctx.fillStyle = `rgba(${rgb}, ${k})`;
  ctx.beginPath();
  ctx.arc(x, y, core, 0, TAU);
  ctx.fill();
}

// ---- jumps (pure) ---------------------------------------------------------------

/** Server jump heights are in metres; one world unit is about this many. */
export const JUMP_METRES_PER_WORLD_UNIT = 5;
/** Screen offset (world units) of a jumping board per world unit of height. */
const JUMP_LIFT_PER_UNIT = 0.7;
const JUMP_SCALE_PER_METRE = 0.03;
const JUMP_SCALE_MAX = 1.5;
/** Seconds a landing splash ring takes to spread and fade. */
export const LANDING_SPLASH_S = 1.3;

/** How a board in the air is drawn: lifted toward the sun, a bit bigger, its shadow left on the water. */
export interface JumpLift2D {
  /** Offset of the board from its water position (world units). */
  dx: number;
  dy: number;
  /** Sprite scale factor (1 = on the water). */
  scale: number;
  /** Shadow size factor and opacity (smaller and darker as the board rises). */
  shadowScale: number;
  shadowAlpha: number;
}

export function createJumpLift2D(): JumpLift2D {
  return { dx: 0, dy: 0, scale: 1, shadowScale: 1, shadowAlpha: 0.3 };
}

/**
 * Top-down look of a jump `heightM` metres up: the board is drawn displaced
 * toward the sun (`sunX, sunY`: screen direction, the opposite of where
 * shadows fall) and scaled up a little (capped at 1.5), while its shadow stays
 * on the water, shrinking and darkening. Writes into and returns `out`.
 */
export function jumpLift2D(heightM: number, sunX: number, sunY: number, out: JumpLift2D): JumpLift2D {
  const h = clamp(Number.isFinite(heightM) ? heightM : 0, 0, 40);
  const lift = (h / JUMP_METRES_PER_WORLD_UNIT) * JUMP_LIFT_PER_UNIT;
  const len = Math.hypot(sunX, sunY) || 1;
  out.dx = (sunX / len) * lift;
  out.dy = (sunY / len) * lift;
  out.scale = Math.min(JUMP_SCALE_MAX, 1 + JUMP_SCALE_PER_METRE * h);
  out.shadowScale = Math.max(0.55, 1 / (1 + 0.035 * h));
  out.shadowAlpha = 0.3 + Math.min(0.2, 0.012 * h);
  return out;
}

/** Length factor of a board pitched `pitchDeg` nose up / down, seen from above. */
export function pitchForeshorten(pitchDeg: number): number {
  const p = Number.isFinite(pitchDeg) ? pitchDeg : 0;
  return Math.max(0.25, Math.abs(Math.cos(deg2rad(p))));
}

/** Largest radius (world units) of the splash ring for a landing kind. */
export function landingSplashRadius(kind: string | null | undefined): number {
  switch (kind) {
    case 'flat':
    case 'crash':
    case 'catapult':
      return 2.0;
    case 'hard':
      return 1.4;
    case 'stall':
      return 1.1;
    default:
      return 0.8;
  }
}

/**
 * Landing splash at a screen point: a foam disc and two rings spreading out
 * with droplets thrown round them, fading over `age` 0..1. `radiusPx` is the
 * final ring radius in screen pixels.
 */
export function drawLandingSplash(ctx: CanvasRenderingContext2D, sx: number, sy: number, radiusPx: number, age: number): void {
  const t = Number.isFinite(age) ? clamp(age, 0, 1) : 1;
  if (t >= 1 || !(radiusPx > 0)) {
    return;
  }
  const grow = 1 - (1 - t) * (1 - t); // ease out
  const fade = Math.pow(1 - t, 1.5);
  const r1 = radiusPx * (0.25 + 0.75 * grow);
  ctx.save();
  ctx.fillStyle = SPRAY;
  ctx.strokeStyle = SPRAY;
  ctx.globalAlpha = 0.3 * fade;
  disc(ctx, sx, sy, r1 * 0.55);
  ctx.globalAlpha = 0.8 * fade;
  ctx.lineWidth = Math.max(1, radiusPx * 0.08 * (1 - t));
  ctx.beginPath();
  ctx.arc(sx, sy, r1, 0, TAU);
  ctx.stroke();
  ctx.globalAlpha = 0.5 * fade;
  ctx.lineWidth = Math.max(0.8, radiusPx * 0.05 * (1 - t));
  ctx.beginPath();
  ctx.arc(sx, sy, r1 * 0.62, 0, TAU);
  ctx.stroke();
  ctx.globalAlpha = 0.7 * fade;
  const drop = Math.max(0.8, radiusPx * 0.035);
  for (let i = 0; i < 12; i++) {
    const a = i * 0.5236 + 0.3 * Math.sin(i * 2.7);
    const d = r1 * (1.08 + 0.12 * Math.sin(i * 1.9));
    disc(ctx, sx + Math.cos(a) * d, sy + Math.sin(a) * d, drop);
  }
  ctx.restore();
}

// ---- LEI kite canopy projection (pure) ------------------------------------------

/**
 * An LEI kite seen from above. The kite sits on the wind-window sphere at
 * azimuth `azimuthDeg` (off dead downwind, + = rider's right = clockwise on
 * screen) and `elevationDeg`, its leading edge pointing toward `headingDeg` on
 * the window as the rider sees it from behind, looking downwind (0 = up, +90 =
 * right, +-180 = down). Laid back onto the sphere that is "up the window" in
 * its middle, while near the window's edge a heading that points out of the
 * window is a kite facing into the wind (leading edge upwind), as when it is
 * parked at 11 o'clock or at the zenith. In the kite's tangent plane the
 * leading edge spans the wings, the canopy trails one chord behind it (against
 * the heading), the tips bow toward the lines (the rider) and are swept back;
 * every point is projected to the top view, so the arc visibly points the way
 * the kite faces, lies flat over the rider at the zenith and shows only its
 * bow edge-on low at the window edge.
 *
 * (kx, ky): plan position of the leading edge's middle; `windAngleLocal`: wind
 * direction (blowing toward) in the frame the points are written in. Writes
 * the leading edge from the left tip (i = 0) to the right tip (i =
 * KITE_SEGMENTS) as x, y pairs, then the trailing edge in the same order, into
 * `out` (length >= 4 * (KITE_SEGMENTS + 1)), and returns it.
 */
export function kiteCanopyPoints(
  out: Float32Array,
  kx: number,
  ky: number,
  windAngleLocal: number,
  azimuthDeg: number,
  elevationDeg: number,
  headingDeg: number,
  radius: number,
  arcHalf: number,
  chord: number,
  nose?: WindowVec,
): Float32Array {
  const azimuth = Number.isFinite(azimuthDeg) ? azimuthDeg : 0;
  const elevation = clamp(Number.isFinite(elevationDeg) ? elevationDeg : KITE_DEFAULT_ELEV_DEG, 0, 90);
  const a = deg2rad(azimuth);
  const e = deg2rad(elevation);
  const ca = Math.cos(a);
  const sa = Math.sin(a);
  const ce = Math.cos(e);
  const se = Math.sin(e);
  // Position on the window (downwind, right, up).
  const pD = ce * ca;
  const pR = ce * sa;
  const pU = se;
  // The leading edge: given (eased), or from the heading in the kite's own
  // frame (see kiteNoseVector); kept square to the lines.
  const f = nose ?? kiteNoseVector(azimuth, elevation, Number.isFinite(headingDeg) ? headingDeg : 0, NOSE_SCRATCH);
  const dot = f.d * pD + f.r * pR + f.u * pU;
  let fD = f.d - dot * pD;
  let fR = f.r - dot * pR;
  let fU = f.u - dot * pU;
  let fLen = Math.hypot(fD, fR, fU);
  if (fLen < 1e-6) {
    // Edge-on to the lines: into the wind.
    fD = -1 + pD * pD;
    fR = pD * pR;
    fU = pD * pU;
    fLen = Math.hypot(fD, fR, fU);
    if (fLen < 1e-6) {
      fD = 0;
      fR = 0;
      fU = 1;
      fLen = 1;
    }
  }
  fD /= fLen;
  fR /= fLen;
  fU /= fLen;
  // Span (right wing) = inward normal x heading; only the horizontal parts
  // (D, R) survive the top view.
  const sD = pU * fR - pR * fU;
  const sR = pD * fU - pU * fD;
  const nD = -pD;
  const nR = -pR;
  const dx = Math.cos(windAngleLocal);
  const dy = Math.sin(windAngleLocal);
  const rx = -dy;
  const ry = dx;
  const te = 2 * (KITE_SEGMENTS + 1);
  for (let i = 0; i <= KITE_SEGMENTS; i++) {
    const t = -1 + (2 * i) / KITE_SEGMENTS;
    const phi = t * arcHalf;
    const span = radius * Math.sin(phi);
    const bend = radius * (1 - Math.cos(phi));
    // Leading edge: along the span, bowed toward the lines, swept back.
    const ld = span * sD + bend * (KITE_BOW * nD - KITE_SWEEP * fD);
    const lr = span * sR + bend * (KITE_BOW * nR - KITE_SWEEP * fR);
    // Trailing edge: one (tapering) chord behind, against the heading.
    const c = chord * (1 - 0.6 * t * t);
    const td = ld - c * fD;
    const tr = lr - c * fR;
    out[2 * i] = kx + ld * dx + lr * rx;
    out[2 * i + 1] = ky + ld * dy + lr * ry;
    out[te + 2 * i] = kx + td * dx + tr * rx;
    out[te + 2 * i + 1] = ky + td * dy + tr * ry;
  }
  return out;
}

// ---- windsurf rig projection (pure) ------------------------------------------

/** Top-down projection of a windsurf rig, in the board's local frame. */
export interface RigPose2D {
  footX: number;
  footY: number;
  /** Mast tip. */
  tipX: number;
  tipY: number;
  /** Wishbone front end, on the mast. */
  boomX: number;
  boomY: number;
  clewX: number;
  clewY: number;
  /** Boom direction (unit). */
  bx: number;
  by: number;
  /** Starboard-pointing normal of the boom (unit). */
  nx: number;
  ny: number;
  /** Sine of the lean: 0 = upright, 1 = lying flat on the water. */
  lean: number;
  /** Cosine of the lean (how much of the sail's camber shows from above). */
  upright: number;
}

export function createRigPose2D(): RigPose2D {
  return { footX: 0, footY: 0, tipX: 0, tipY: 0, boomX: 0, boomY: 0, clewX: 0, clewY: 0, bx: -1, by: 0, nx: 0, ny: 1, lean: 0, upright: 1 };
}

/**
 * Projects a windsurf rig seen from above. The rig pivots on its mast foot:
 * leaning it by `leanRad` toward `leanSide` (+1 starboard, -1 port) swings the
 * mast tip and the wishbone out across the water, so a heeled rig shows its
 * sail area and a fallen one (PI / 2) lies flat at full size. `boomDir` is the
 * wishbone's direction from the mast (rad, local frame, 0 = toward the bow).
 * `rakeRad` tilts the mast fore and aft (+ = toward the stern), sliding the sail
 * along the board; it fades out as the rig is laid over (none when flat).
 */
export function windsurfRigPose(
  out: RigPose2D,
  footX: number,
  boomDir: number,
  leanSide: number,
  leanRad: number,
  mastLen: number,
  boomLen: number,
  boomHeight: number,
  rakeRad = 0,
): RigPose2D {
  const bx = Math.cos(boomDir);
  const by = Math.sin(boomDir);
  let nx = by;
  let ny = -bx;
  if (ny < 0) {
    nx = -nx;
    ny = -ny;
  }
  const side = leanSide < 0 ? -1 : 1;
  const sl = Math.sin(leanRad);
  // Horizontal part of the mast direction: sideways lean plus fore-aft rake.
  const mx = nx * side * sl - Math.sin(rakeRad) * Math.cos(leanRad);
  const my = ny * side * sl;
  out.footX = footX;
  out.footY = 0;
  out.tipX = footX + mx * mastLen;
  out.tipY = my * mastLen;
  out.boomX = footX + mx * boomHeight;
  out.boomY = my * boomHeight;
  out.clewX = out.boomX + bx * boomLen;
  out.clewY = out.boomY + by * boomLen;
  out.bx = bx;
  out.by = by;
  out.nx = nx;
  out.ny = ny;
  out.lean = sl;
  out.upright = Math.cos(leanRad);
  return out;
}

/**
 * How far a drawing windsurf rig is raked to WINDWARD, over the rider (deg):
 * the opposite of a yacht's mast, which heels to leeward. A few degrees while
 * slogging along (4..12 with the sheet), well over on the plane (14..24).
 * `plane` 0..1 blends the two.
 */
export function windsurfWindwardLeanDeg(sheet: number, plane: number): number {
  const s = clamp(Number.isFinite(sheet) ? sheet : 0, 0, 1);
  const k = clamp(Number.isFinite(plane) ? plane : 0, 0, 1);
  const slog = 4 + 8 * s;
  return slog + (14 + 10 * s - slog) * k;
}

/**
 * Moves an angle (deg) a fraction `k` of the way toward `target` along the
 * shorter way round; the result stays in (-180, 180].
 */
export function trackAngleDeg(current: number, target: number, k: number): number {
  return signedAngleDelta(0, current + signedAngleDelta(current, target) * clamp(k, 0, 1));
}

// ---- shared sail primitives (the sloop's original look) -----------------------

// Scratch points reused by the sail primitives (no per-frame allocations).
const P_MAST: Pt = { x: 0, y: 0 };
const P_TACK: Pt = { x: 0, y: 0 };
const P_CLEW: Pt = { x: 0, y: 0 };
const P_PEAK: Pt = { x: 0, y: 0 };

function setPt(p: Pt, x: number, y: number): Pt {
  p.x = x;
  p.y = y;
  return p;
}

export function line(ctx: CanvasRenderingContext2D, x0: number, y0: number, x1: number, y1: number): void {
  ctx.beginPath();
  ctx.moveTo(x0, y0);
  ctx.lineTo(x1, y1);
  ctx.stroke();
}

export function disc(ctx: CanvasRenderingContext2D, x: number, y: number, r: number): void {
  ctx.beginPath();
  ctx.arc(x, y, r, 0, TAU);
  ctx.fill();
}

/** Side a knocked-down / fallen boat lies to: the heel side, else leeward. */
export function lieSide(f: VesselFrame2D): number {
  if (Math.abs(f.heel) > 0.02) {
    return f.heel > 0 ? 1 : -1;
  }
  return f.leewardSign < 0 ? -1 : 1;
}

/**
 * Direction (local frame) a luffing sail trails so it lines up with the wind.
 * windAngleLocal points the way the wind blows TO; the sail streams that way,
 * but is confined to the aft arc (dead astern +/- 60 deg) so it can never point
 * ahead of its attachment and poke past the bow.
 */
export function luffTrailAngle(windAngleLocal: number, phase: number): number {
  const SPREAD = (60 * Math.PI) / 180;
  const aft = Math.PI; // dead astern in the local frame
  let d = windAngleLocal - aft;
  while (d > Math.PI) d -= 2 * Math.PI;
  while (d < -Math.PI) d += 2 * Math.PI;
  d = Math.max(-SPREAD, Math.min(SPREAD, d));
  const wobble = Math.sin(phase * 1.4) * 0.06;
  return aft + d + wobble;
}

// Draws a sail as a thin cambered crescent (an airfoil seen from above)
// bulging toward the requested leeward side between two attachment points.
// draftPosition (0..1) shifts the peak of the bulge along the chord; 0.5 =
// centre, 0.6 = biased aft toward the clew (most depth near the boom).
function drawCamberedSail(
  ctx: CanvasRenderingContext2D,
  a: Pt,
  b: Pt,
  belly: number,
  leewardSign: number,
  fill: string,
  stroke: string,
  draftPosition: number = 0.5,
): void {
  const dx = b.x - a.x;
  const dy = b.y - a.y;
  const len = Math.hypot(dx, dy) || 1;

  // Perpendicular to the chord, flipped so the belly bulges to leeward.
  let px = -dy / len;
  let py = dx / len;
  if ((py >= 0 ? 1 : -1) !== leewardSign) {
    px = -px;
    py = -py;
  }

  const peak = clamp(draftPosition, 0.15, 0.85);
  const sigma = 0.22;
  const outerAmp = Math.abs(belly);
  const innerAmp = outerAmp * 0.5;
  const segments = 16;
  const innerSigma = sigma * 1.15;

  // A stable cambered ribbon sampled along the chord (avoids bezier
  // self-intersections that could throw the belly ahead of the bow).
  ctx.beginPath();
  for (let i = 0; i <= segments; i++) {
    const t = i / segments;
    const g = Math.exp(-Math.pow(t - peak, 2) / (2 * sigma * sigma));
    const x = a.x + dx * t + px * outerAmp * g;
    const y = a.y + dy * t + py * outerAmp * g;
    if (i === 0) {
      ctx.moveTo(x, y);
    } else {
      ctx.lineTo(x, y);
    }
  }
  for (let i = segments; i >= 0; i--) {
    const t = i / segments;
    const gInner = Math.exp(-Math.pow(t - (peak - 0.03), 2) / (2 * innerSigma * innerSigma));
    ctx.lineTo(a.x + dx * t + px * innerAmp * gInner, a.y + dy * t + py * innerAmp * gInner);
  }
  ctx.closePath();

  ctx.fillStyle = fill;
  ctx.fill();
  ctx.strokeStyle = stroke;
  ctx.lineWidth = 0.6;
  ctx.stroke();
}

// Renders a sail that has lost its trim: a wavy, fluttering ribbon with no
// consistent belly side. Used for both luffing and dumped sheets.
function drawLuffingSail(
  ctx: CanvasRenderingContext2D,
  a: Pt,
  b: Pt,
  deploy: number,
  waves: number,
  fill: string,
  stroke: string,
  phase: number,
): void {
  const dx = b.x - a.x;
  const dy = b.y - a.y;
  const len = Math.hypot(dx, dy);
  if (len < 0.5) {
    return;
  }
  const px = -dy / len;
  const py = dx / len;

  const amplitude = len * 0.18 * deploy;
  const segments = 24;
  const speedPhase = phase * 7;

  // Front edge out, back edge returning: one closed ribbon path.
  ctx.beginPath();
  for (let i = 0; i <= segments; i++) {
    const t = i / segments;
    const taper = Math.sin(t * Math.PI); // flutter tapers to zero at both attachments
    const w1 = Math.sin(t * Math.PI * waves + speedPhase) * amplitude * taper;
    const x = a.x + dx * t + px * w1;
    const y = a.y + dy * t + py * w1;
    if (i === 0) {
      ctx.moveTo(x, y);
    } else {
      ctx.lineTo(x, y);
    }
  }
  for (let i = segments; i >= 0; i--) {
    const t = i / segments;
    const taper = Math.sin(t * Math.PI);
    const w2 = Math.cos(t * Math.PI * waves * 0.85 + speedPhase + 1.7) * amplitude * 0.55 * taper;
    ctx.lineTo(a.x + dx * t - px * w2, a.y + dy * t - py * w2);
  }
  ctx.closePath();

  ctx.fillStyle = fill;
  ctx.fill();
  ctx.strokeStyle = stroke;
  ctx.lineWidth = 0.6;
  ctx.stroke();
}

export function drawBoom(ctx: CanvasRenderingContext2D, mast: Pt, clew: Pt): void {
  ctx.strokeStyle = SPAR_WOOD;
  ctx.lineWidth = 1.4;
  ctx.beginPath();
  ctx.moveTo(mast.x, mast.y);
  ctx.lineTo(clew.x, clew.y);
  ctx.stroke();
}

/** Bermuda mainsail on a boom (sloop, Omega). */
export function drawMainSail(
  ctx: CanvasRenderingContext2D,
  sail: SailControl,
  speed: number,
  leewardSign: number,
  state: SailVisualState,
  windAngleLocal: number,
  phase: number,
  g: MainGeom,
  pal: SailPalette,
): void {
  const deploy = clamp(sail.deploy, 0, 1);
  if (deploy < 0.05 || state === 'down') {
    return;
  }
  const mast = setPt(P_MAST, g.mastX, 0);
  // The boom must stay inside the hull: the foot grows with the hoist.
  const footLen = g.footBase + g.footGain * deploy;

  if (state === 'luff') {
    // Luffing: the sail has no wind pressure and streams downwind, aligning
    // with the wind line, confined to the aft arc so it never pokes ahead of the mast.
    const trail = luffTrailAngle(windAngleLocal, phase);
    const clew = setPt(P_CLEW, mast.x + Math.cos(trail) * footLen, mast.y + Math.sin(trail) * footLen);
    drawBoom(ctx, mast, clew);
    drawLuffingSail(ctx, mast, clew, deploy, 7, pal.luffMain, pal.luffMain, phase);
    return;
  }

  // Eased sheet => boom swings wide to leeward; sheeted in => boom near centreline.
  const boomAngle = 0.12 + (1 - sail.sheet) * 0.95;
  const clew = setPt(P_CLEW, mast.x - Math.cos(boomAngle) * footLen, leewardSign * Math.sin(boomAngle) * footLen);
  drawBoom(ctx, mast, clew);

  const stalled = state === 'stall';
  const fillPower = stalled ? 0.35 : clamp(sail.sheet, 0, 1);
  const belly = footLen * 0.22 * (0.4 + 0.6 * deploy) * (0.45 + 0.55 * fillPower);
  const flutter = stalled ? 0 : Math.sin(phase * 3 + speed * 2) * footLen * 0.03 * (1 - fillPower);
  const fill = stalled ? pal.stall : pal.trim;
  // Draft biased aft (toward the clew / boom end).
  drawCamberedSail(ctx, mast, clew, belly + Math.abs(flutter), leewardSign, fill, pal.edge ?? fill, 0.62);
}

/**
 * The bigger headsails seen from above, x the jib (`sail.kind`, helm/foresails.ts):
 * a longer luff and foot, a fuller belly, nylon colours, and the spinnaker's
 * tack out to windward on its pole.
 */
const HEADSAILS_2D: Record<ForesailKind, { len: number; belly: number; pole: number; fill?: string }> = {
  jib: { len: 1, belly: 1, pole: 0 },
  genoa: { len: 1.5, belly: 1.15, pole: 0 },
  code0: { len: 1.65, belly: 1.1, pole: 0, fill: 'rgba(59, 64, 72, 0.92)' },
  gennaker: { len: 1.95, belly: 2.5, pole: 0, fill: 'rgba(217, 71, 59, 0.92)' },
  spinnaker: { len: 1.85, belly: 3, pole: 0.45, fill: 'rgba(47, 111, 209, 0.92)' },
};

/** The big headsail beside the jib (f.extra, its kind decides the cut), drawn over it. */
export function drawBigSail(ctx: CanvasRenderingContext2D, f: VesselFrame2D, g: JibGeom, pal: SailPalette): void {
  if (f.extra && f.extra.kind && !f.sailsDown) {
    drawJibSail(ctx, f.extra, f.speed, f.leewardSign, f.extraState, f.windAngleLocal, false, f.phase, g, pal);
  }
}

/** Jib / foresail from the tack at the bow (or bowsprit) to the mast. */
export function drawJibSail(
  ctx: CanvasRenderingContext2D,
  sail: SailControl,
  speed: number,
  leewardSign: number,
  state: SailVisualState,
  windAngleLocal: number,
  goosewing: boolean,
  phase: number,
  g: JibGeom,
  pal: SailPalette,
): void {
  const deploy = clamp(sail.deploy, 0, 1);
  if (deploy < 0.02 || state === 'down') {
    return; // furled on the roller
  }

  // Tack at the bow; the luff is long enough that a sheeted-in clew lands next
  // to the mast and an eased one swings out abeam near the rail. A bigger
  // headsail reaches further; a spinnaker's tack is out on its pole to windward.
  const cut = HEADSAILS_2D[sail.kind ?? 'jib'] ?? HEADSAILS_2D.jib;
  const luffLen = (g.luffBase + g.luffGain * deploy) * cut.len;
  const poleSide = sail.side !== 0 ? sail.side : leewardSign;
  const tack = setPt(P_TACK, g.tackX, -poleSide * cut.pole * luffLen);

  // Forestay from the bow to the mast (always drawn with the jib set).
  ctx.strokeStyle = 'rgba(40, 40, 40, 0.35)';
  ctx.lineWidth = 0.8;
  ctx.beginPath();
  ctx.moveTo(tack.x, tack.y);
  ctx.lineTo(g.mastX, 0);
  ctx.stroke();

  if (state === 'luff') {
    // Luffing jib streams downwind from the tack, aligned with the wind line.
    const trail = luffTrailAngle(windAngleLocal, phase);
    const clew = setPt(P_CLEW, tack.x + Math.cos(trail) * luffLen, tack.y + Math.sin(trail) * luffLen);
    drawLuffingSail(ctx, tack, clew, deploy, 6, pal.luffJib, pal.luffJib, phase);
    return;
  }

  const backwinded = state === 'back';
  const stalled = state === 'stall';
  // Draw the jib on the side it is actually sheeted (sail.side), so a
  // goose-winged (butterfly) jib appears on the opposite side to the main.
  const sideSign = sail.side !== 0 ? sail.side : leewardSign;
  const bellySign = backwinded ? -sideSign : sideSign;
  // Sheeted hard (1) => small angle, clew near the centreline, flat sail.
  // Eased (0) => wide angle, the clew swings out over the rail (~70 deg).
  const sheetAngle = 0.18 + (1 - sail.sheet) * 1.0;
  const clew = setPt(P_CLEW, tack.x - Math.cos(sheetAngle) * luffLen, sideSign * Math.sin(sheetAngle) * luffLen);

  const power = stalled ? 0.35 : clamp(sail.sheet, 0, 1);
  const belly = luffLen * 0.26 * (0.4 + 0.6 * deploy) * (0.4 + 0.6 * power) * cut.belly;
  const flutter = stalled ? 0 : Math.cos(phase * 3.4 + speed * 2.4) * luffLen * 0.04 * (1 - power);
  const fill = cut.fill ?? (backwinded ? pal.back : stalled ? pal.stall : pal.trim);

  if (goosewing) {
    // Whisker pole bracing the goose-winged jib out to windward (butterfly).
    ctx.strokeStyle = 'rgba(58, 42, 18, 0.95)';
    ctx.lineWidth = 1.3;
    ctx.beginPath();
    ctx.moveTo(g.mastX, 0);
    ctx.lineTo(clew.x, clew.y);
    ctx.stroke();
  }

  drawCamberedSail(ctx, tack, clew, belly + Math.abs(flutter), bellySign, fill, pal.edge ?? fill, 0.6);
}

/**
 * Gaff sail (schooner): boom at the foot, a shorter gaff at the head twisted a
 * little further off, and the canvas between them seen from above.
 */
export function drawGaffSail(
  ctx: CanvasRenderingContext2D,
  sail: SailControl,
  speed: number,
  leewardSign: number,
  state: SailVisualState,
  windAngleLocal: number,
  phase: number,
  g: MainGeom,
  pal: SailPalette,
): void {
  const deploy = clamp(sail.deploy, 0, 1);
  const fullFoot = g.footBase + g.footGain;
  if (deploy < 0.05 || state === 'down') {
    drawFurledBoom(ctx, g.mastX, fullFoot);
    return;
  }
  const mast = setPt(P_MAST, g.mastX, 0);
  const footLen = g.footBase + g.footGain * deploy;
  const gaffLen = footLen * GAFF_RATIO;

  let boomDir: number;
  let gaffDir: number;
  const luffing = state === 'luff';
  if (luffing) {
    boomDir = luffTrailAngle(windAngleLocal, phase);
    const side = Math.sin(boomDir) >= 0 ? 1 : -1;
    gaffDir = boomDir + side * (0.1 + Math.sin(phase * 2.1 + g.mastX) * 0.05);
  } else {
    // The gaff sags off further than the boom (twist), more so when eased.
    const boomAngle = 0.12 + (1 - sail.sheet) * 0.95;
    const twist = 0.24 + 0.16 * (1 - clamp(sail.sheet, 0, 1));
    boomDir = Math.PI - leewardSign * boomAngle;
    gaffDir = Math.PI - leewardSign * (boomAngle + twist);
  }
  const clew = setPt(P_CLEW, mast.x + Math.cos(boomDir) * footLen, Math.sin(boomDir) * footLen);
  const peak = setPt(P_PEAK, mast.x + Math.cos(gaffDir) * gaffLen, Math.sin(gaffDir) * gaffLen);

  // Canvas between boom and gaff: the sail's upper part seen from above.
  ctx.beginPath();
  ctx.moveTo(mast.x, mast.y);
  ctx.lineTo(clew.x, clew.y);
  ctx.lineTo(peak.x, peak.y);
  ctx.closePath();
  ctx.fillStyle = luffing ? 'rgba(246, 240, 224, 0.55)' : 'rgba(240, 233, 214, 0.95)';
  ctx.fill();
  ctx.strokeStyle = 'rgba(132, 108, 72, 0.7)';
  ctx.lineWidth = 0.5;
  ctx.stroke();

  if (luffing) {
    drawLuffingSail(ctx, mast, clew, deploy, 7, pal.luffMain, pal.luffMain, phase);
  } else {
    const stalled = state === 'stall';
    const fillPower = stalled ? 0.35 : clamp(sail.sheet, 0, 1);
    // Gaff sails are cut fuller than a Bermuda main.
    const belly = footLen * 0.28 * (0.4 + 0.6 * deploy) * (0.45 + 0.55 * fillPower);
    const flutter = stalled ? 0 : Math.sin(phase * 3 + speed * 2 + g.mastX) * footLen * 0.03 * (1 - fillPower);
    const fill = stalled ? pal.stall : pal.trim;
    drawCamberedSail(ctx, mast, clew, belly + Math.abs(flutter), leewardSign, fill, pal.edge ?? fill, 0.55);
  }
  drawBoom(ctx, mast, clew);
  ctx.strokeStyle = 'rgba(74, 52, 24, 0.95)';
  ctx.lineWidth = 1.1;
  line(ctx, mast.x, mast.y, peak.x, peak.y);
}

/** Lowered gaff sail: canvas furled and lashed along the boom on the centreline. */
export function drawFurledBoom(ctx: CanvasRenderingContext2D, mastX: number, len: number): void {
  ctx.save();
  ctx.lineCap = 'round';
  ctx.strokeStyle = SPAR_WOOD;
  ctx.lineWidth = 1.4;
  line(ctx, mastX, 0, mastX - len, 0);
  ctx.strokeStyle = '#e6dbc0';
  ctx.lineWidth = 2.6;
  line(ctx, mastX - 1.5, 0, mastX - len * 0.9, 0);
  ctx.strokeStyle = 'rgba(90, 66, 34, 0.75)';
  ctx.lineWidth = 0.5;
  for (let k = 1; k <= 3; k++) {
    const x = mastX - 1.5 - (len * 0.9 - 1.5) * (k / 4);
    line(ctx, x, -1.4, x, 1.4);
  }
  ctx.restore();
}

/** Mast step: a ring on the deck where the mast stands. */
export function drawMastStep(ctx: CanvasRenderingContext2D, x: number, r: number): void {
  ctx.fillStyle = MAST_WOOD;
  ctx.strokeStyle = '#1a1208';
  ctx.lineWidth = 0.5;
  ctx.beginPath();
  ctx.arc(x, 0, r, 0, Math.PI * 2);
  ctx.fill();
  ctx.stroke();
}

/** Colourful burgee at the masthead, streaming downwind for boat identity. */
export function drawFlag(ctx: CanvasRenderingContext2D, windAngleLocal: number, flag: string, phase: number, mx: number, size: number): void {
  const my = 0;
  const len = 8 * size;
  const wob = Math.sin(phase * 3) * 0.2;
  const ang = windAngleLocal + wob;
  const dx = Math.cos(ang);
  const dy = Math.sin(ang);
  const px = Math.cos(ang + Math.PI / 2);
  const py = Math.sin(ang + Math.PI / 2);
  const w = 2.8 * size;

  ctx.beginPath();
  ctx.moveTo(mx + px * w * 0.5, my + py * w * 0.5);
  ctx.quadraticCurveTo(
    mx + dx * len * 0.5 + px * (w * 0.5 + wob * 2.5 * size),
    my + dy * len * 0.5 + py * (w * 0.5 + wob * 2.5 * size),
    mx + dx * len,
    my + dy * len,
  );
  ctx.lineTo(mx - px * w * 0.5, my - py * w * 0.5);
  ctx.closePath();
  ctx.fillStyle = flag;
  ctx.fill();
  ctx.strokeStyle = 'rgba(0, 0, 0, 0.3)';
  ctx.lineWidth = 0.35;
  ctx.stroke();

  // Masthead cap.
  ctx.beginPath();
  ctx.arc(mx, my, 1.0 * size, 0, Math.PI * 2);
  ctx.fillStyle = '#2a1c0c';
  ctx.fill();
}

/**
 * Rudder blade hung on the transom at `x`. Key A (rudder < 0) swings the blade
 * to port (-y in the local frame) so the boat turns left, hence the inverted
 * sign. With `tiller` > 0 a tiller runs forward from the rudder head.
 */
export function drawRudderBlade(ctx: CanvasRenderingContext2D, rudder: number, x: number, len: number, width: number, tiller = 0): void {
  const angle = -rudder * 0.85;
  ctx.save();
  ctx.translate(x, 0);
  ctx.rotate(angle);
  ctx.strokeStyle = '#241803';
  ctx.lineWidth = width;
  ctx.lineCap = 'round';
  ctx.beginPath();
  ctx.moveTo(0, 0);
  ctx.lineTo(-len, 0);
  ctx.stroke();
  if (tiller > 0) {
    ctx.strokeStyle = '#8a6236';
    ctx.lineWidth = width * 0.6;
    line(ctx, 0, 0, tiller, 0);
  }
  ctx.restore();
}

export function drawPlayerMark(ctx: CanvasRenderingContext2D, x: number, r: number): void {
  ctx.beginPath();
  ctx.arc(x, 0, r, 0, TAU);
  ctx.fillStyle = PLAYER_MARK;
  ctx.fill();
  ctx.strokeStyle = PLAYER_MARK_EDGE;
  ctx.lineWidth = r * 0.35;
  ctx.stroke();
}

/** Thin ring of disturbed water around a boat lying in the water. */
export function drawRipple(ctx: CanvasRenderingContext2D, x: number, y: number, rx: number, ry: number, phase: number, rotation = 0): void {
  ctx.save();
  ctx.globalAlpha = 0.45 + 0.25 * Math.sin(phase * 1.7);
  ctx.strokeStyle = RIPPLE;
  ctx.lineWidth = 0.7;
  ctx.beginPath();
  ctx.ellipse(x, y, rx, ry, rotation, 0, TAU);
  ctx.stroke();
  ctx.restore();
}

/**
 * Planing spray: crisp white jets thrown out and aft from both rails at `x0`
 * (bigger to leeward), each ending in a droplet, flickering with the phase.
 */
export function drawSpray(
  ctx: CanvasRenderingContext2D,
  x0: number,
  halfBeam: number,
  len: number,
  leewardSign: number,
  phase: number,
  strength: number,
): void {
  ctx.save();
  ctx.lineCap = 'round';
  ctx.strokeStyle = SPRAY;
  ctx.fillStyle = SPRAY;
  for (let side = -1; side <= 1; side += 2) {
    const k = side === leewardSign ? 1 : 0.6;
    // Soft sheet of spray under the jets.
    const a0 = 1.75;
    const a1 = 2.55;
    ctx.globalAlpha = 0.22 * strength * k;
    ctx.beginPath();
    ctx.moveTo(x0, side * halfBeam * 0.9);
    ctx.lineTo(x0 + Math.cos(a0) * len * k, side * (halfBeam * 0.9 + Math.sin(a0) * len * k));
    ctx.lineTo(x0 - 2.2 + Math.cos(a1) * len * k * 0.9, side * (halfBeam * 0.9 + Math.sin(a1) * len * k * 0.9));
    ctx.closePath();
    ctx.fill();
    ctx.lineWidth = 0.55;
    for (let i = 0; i < 6; i++) {
      const flick = 0.5 + 0.5 * Math.sin(phase * 9.5 + i * 2.39 + side * 1.3);
      const a = a0 + i * 0.16; // ~100..146 deg off the bow: out and aft
      const ca = Math.cos(a);
      const sa = Math.sin(a) * side;
      const l = len * k * (0.55 + 0.45 * flick);
      const sx = x0 - i * 0.45;
      const sy = side * halfBeam * 0.9;
      ctx.globalAlpha = strength * (0.4 + 0.5 * flick) * k;
      line(ctx, sx + ca * l * 0.25, sy + sa * l * 0.25, sx + ca * l, sy + sa * l);
      disc(ctx, sx + ca * l * 1.14, sy + sa * l * 1.14, 0.42);
    }
  }
  ctx.restore();
}

/** A sail lying flat on the water (knockdown): canvas, waterlogged tint, outline. */
export function drawSailOnWater(
  ctx: CanvasRenderingContext2D,
  ax: number,
  ay: number,
  bx: number,
  by: number,
  cx: number,
  cy: number,
  dx: number,
  dy: number,
  fill: string,
): void {
  ctx.beginPath();
  ctx.moveTo(ax, ay);
  ctx.lineTo(bx, by);
  ctx.lineTo(cx, cy);
  ctx.lineTo(dx, dy);
  ctx.closePath();
  ctx.save();
  ctx.globalAlpha = 0.78;
  ctx.fillStyle = fill;
  ctx.fill();
  ctx.globalAlpha = 0.4;
  ctx.fillStyle = WATER_TINT;
  ctx.fill();
  ctx.restore();
  ctx.strokeStyle = 'rgba(70, 80, 88, 0.55)';
  ctx.lineWidth = 0.5;
  ctx.stroke();
}

/** A rider's head and shoulders above the water next to the board. */
export function drawSwimmer(ctx: CanvasRenderingContext2D, x: number, y: number, phase: number): void {
  drawRipple(ctx, x, y, 2.6, 2.6, phase);
  ctx.fillStyle = 'rgba(28, 38, 50, 0.55)';
  ctx.beginPath();
  ctx.ellipse(x, y, 1.7, 1.1, 0, 0, TAU);
  ctx.fill();
  ctx.fillStyle = RIDER_HEAD;
  disc(ctx, x, y, 0.9);
}

/** Rider seen from above: shoulders along the board, head on top. */
export function drawRider(ctx: CanvasRenderingContext2D, x: number, y: number): void {
  ctx.fillStyle = RIDER_SUIT;
  ctx.beginPath();
  ctx.ellipse(x, y, 1.85, 1.05, 0, 0, TAU);
  ctx.fill();
  ctx.fillStyle = RIDER_HEAD;
  disc(ctx, x + 0.1, y, 0.95);
  ctx.strokeStyle = 'rgba(20, 14, 8, 0.55)';
  ctx.lineWidth = 0.3;
  ctx.stroke();
}

/** Outboard shown at all: lowered or running (tilted up and off it is stowed out of sight). */
export function outboardVisible(f: VesselFrame2D): boolean {
  return (f.engineDown || f.engineOn) && !f.sunk && !f.capsized;
}

/**
 * Prop wash of a running, lowered outboard: churned foam spreading aft,
 * longer and wider with the throttle (a small boil at idle). Going astern the
 * prop throws it forward instead: a shorter boil running up along the quarter
 * on the motor's side. Drawn under the hull.
 */
export function drawPropWash(ctx: CanvasRenderingContext2D, f: VesselFrame2D, m: OutboardMount): void {
  if (!f.engineOn || !f.engineDown || !outboardVisible(f)) {
    return;
  }
  const lever = clamp(Number.isFinite(f.throttle) ? f.throttle : 0, -1, 1);
  const astern = lever < 0;
  const t = Math.abs(lever);
  const k = m.size;
  const len = (astern ? 4 + 9 * t : 5 + 16 * t) * k;
  const x0 = m.x - 3.2 * k; // at the prop
  const out = m.y < 0 ? -1 : 1; // the motor's side of the hull
  ctx.save();
  ctx.fillStyle = SPRAY;
  for (let i = 0; i < 6; i++) {
    const u = (i + ((f.phase * (1.5 + 2.5 * t)) % 1)) / 6; // bubbles drift away from the prop
    const x = astern ? x0 + u * len : x0 - u * len;
    const y = m.y + Math.sin(f.phase * 7 + i * 1.9) * 0.5 * k * u + (astern ? out * u * (2 + 4 * t) * k : 0);
    const r = (0.9 + 1.8 * u * (0.5 + t)) * k;
    ctx.globalAlpha = (0.55 + 0.25 * t) * (1 - (astern ? 0.7 : 1) * u);
    ctx.beginPath();
    ctx.ellipse(x, y, r * 1.3, r, 0, 0, TAU);
    ctx.fill();
  }
  ctx.restore();
}

/**
 * Small outboard on its transom bracket beside the rudder: lowered, the leg
 * reaches aft into the water with the prop; tilted up it is pulled in short.
 */
function drawOutboard(ctx: CanvasRenderingContext2D, f: VesselFrame2D, m: OutboardMount): void {
  if (!outboardVisible(f)) {
    return;
  }
  const k = m.size;
  const reach = (f.engineDown ? 3.4 : 1.6) * k; // leg length aft of the transom
  ctx.save();
  ctx.lineCap = 'round';
  // Leg (shaft) and, when lowered, the prop at its end.
  ctx.strokeStyle = '#3d434b';
  ctx.lineWidth = 0.9 * k;
  line(ctx, m.x, m.y, m.x - reach, m.y);
  if (f.engineDown) {
    ctx.strokeStyle = '#1e2227';
    ctx.lineWidth = 0.6 * k;
    line(ctx, m.x - reach, m.y - 1.0 * k, m.x - reach, m.y + 1.0 * k);
  }
  // Cowling over the bracket.
  ctx.fillStyle = '#2b2f35';
  roundRectPath(ctx, m.x - 1.4 * k, m.y - 1.0 * k, 2.6 * k, 2.0 * k, 0.7 * k);
  ctx.fill();
  ctx.fillStyle = f.engineOn ? 'rgba(255, 196, 92, 0.9)' : 'rgba(210, 216, 224, 0.55)';
  roundRectPath(ctx, m.x - 0.9 * k, m.y - 0.45 * k, 1.4 * k, 0.9 * k, 0.35 * k);
  ctx.fill();
  ctx.restore();
}

/**
 * The jet's wash astern of a jet ski, seen from above (its rooster tail): a
 * tapering white plume with foam drifting aft, longer and wider with the
 * forward throttle and the speed, swung to the side the nozzle is turned.
 */
function drawJetWash(ctx: CanvasRenderingContext2D, ahead: number, fast: number, rudder: number, phase: number): void {
  const len = (5 + 20 * ahead) * (0.45 + 0.55 * fast);
  const half = 1.1 + 2.6 * ahead;
  const x0 = JS_STERN - 0.4;
  const swing = rudder * 0.22 * len;
  ctx.save();
  ctx.fillStyle = SPRAY;
  ctx.globalAlpha = 0.22 + 0.2 * ahead;
  ctx.beginPath();
  ctx.moveTo(x0, -0.9);
  ctx.quadraticCurveTo(x0 - len * 0.55, swing * 0.5 - half, x0 - len, swing);
  ctx.quadraticCurveTo(x0 - len * 0.55, swing * 0.5 + half, x0, 0.9);
  ctx.closePath();
  ctx.fill();
  for (let i = 0; i < 7; i++) {
    const u = (i + ((phase * (2 + 3 * ahead)) % 1)) / 7; // foam drifts aft
    const x = x0 - u * len;
    const y = swing * u * u + Math.sin(phase * 8 + i * 1.9) * 0.7 * u;
    const r = 0.6 + 1.8 * u * (0.4 + ahead);
    ctx.globalAlpha = (0.6 + 0.3 * ahead) * (1 - u);
    ctx.beginPath();
    ctx.ellipse(x, y, r * 1.3, r, 0, 0, TAU);
    ctx.fill();
  }
  ctx.restore();
}

// ---- the renderer --------------------------------------------------------------

/** Smoothed per-board state (windsurf and kite). */
interface BoardState {
  /** Kite: 0 = in the water, 1 = flying. */
  air: number;
  /** Kite: 0..1 smoothed pull (drives the sweep and the rider's lean). */
  power: number;
  /** Per-boat phase offset for the sweep. */
  seed: number;
  /** Kite: server azimuth / elevation being tracked (false until the first value). */
  tracked: boolean;
  angle: number;
  elevation: number;
  /** Kite: smoothed direction to it on the window (downwind, right, up), unit. */
  dirD: number;
  dirR: number;
  dirU: number;
  /** Windsurf: smoothed rake -1..1. */
  rake: number;
  /** Windsurf: smoothed rig lean (deg, + = to starboard), false until first drawn; planing stance 0..1. */
  lean: number;
  leanKnown: boolean;
  plane: number;
  /** Smoothed board pitch (deg) in the air. */
  pitch: number;
  /**
   * Kite: smoothed leading edge (unit, window axes: downwind, right, up) as
   * the server's heading says, and whether one has been seen. Eased as a
   * vector, so a kite crossing the zenith never spins.
   */
  nose: WindowVec;
  headingKnown: boolean;
}

interface HullPaths {
  hull: Path2D;
  inner: Path2D;
}

/**
 * Draws one vessel per call in the boat's local sprite frame. Keeps the cached
 * hull paths and gradients and the per-board state; allocation-free per
 * frame once warmed up.
 */
export class Vessels2D {
  private readonly boards = new Map<string, BoardState>();
  private readonly sloopDecks = new WeakMap<VesselColors, CanvasGradient>();
  private readonly schoonerDecks = new WeakMap<VesselColors, CanvasGradient>();
  private omegaHullFill: CanvasGradient | null = null;
  private schooner: HullPaths | null = null;
  private omega: HullPaths | null = null;
  private windsurfBoard: Path2D | null = null;
  private kiteBoard: Path2D | null = null;
  private jetSki: HullPaths | null = null;
  /** The catamarans and the trimaran, and the motor yacht: made on first use. */
  private multihulls: Multihulls2D | null = null;
  /** The Moth (foils-2d): made on first use. */
  private moth: Moth2D | null = null;
  private motorYacht: MotorYacht2D | null = null;
  private readonly rig = createRigPose2D();
  private readonly kitePos: Pt = { x: 0, y: 0 };
  private readonly kiteParked: Pt = { x: 0, y: 0 };
  private readonly noseTarget: WindowVec = { d: 0, r: 0, u: 1 };
  private readonly riderPos: Pt = { x: 0, y: 0 };
  /** Windsurf: the rider's two hands on the wishbone (x, y pairs). */
  private readonly hands = new Float32Array(4);
  private readonly canopy = new Float32Array(4 * (KITE_SEGMENTS + 1));
  private foilKite = false;
  private readonly canopyFlat = new Float32Array(4 * (KITE_SEGMENTS + 1));
  /** Winter: the iceboats (ice-vessels-2d), and the boards on skates drawn by the board drawers without the water. */
  private iceboats: Iceboats2D | null = null;
  private readonly skates = createVesselFrame2D();
  private onIce = false;

  draw(ctx: CanvasRenderingContext2D, f: VesselFrame2D): void {
    switch (f.vessel) {
      case 'iceboat_dn':
      case 'iceboat_duo':
      case 'iceboat_classic':
        (this.iceboats ??= new Iceboats2D()).draw(ctx, f);
        return;
      case 'ice_windsurf':
      case 'ice_kite':
        this.drawOnSkates(ctx, f);
        return;
      case 'schooner':
        this.drawSchooner(ctx, f);
        break;
      case 'omega':
        this.drawOmega(ctx, f);
        break;
      case 'windfoil':
      case 'wingfoil':
      case 'windsurf': {
        // Pitched in the air the whole board + rider + rig is foreshortened.
        const k = this.pitchScale(f);
        if (k < 0.999) {
          ctx.save();
          ctx.scale(k, 1);
          this.drawWindsurf(ctx, f);
          ctx.restore();
        } else {
          this.drawWindsurf(ctx, f);
        }
        break;
      }
      case 'kitefoil':
      case 'kite':
        this.drawKiteboard(ctx, f);
        break;
      case 'moth':
        (this.moth ??= new Moth2D()).draw(ctx, f);
        break;
      case 'jetski':
        this.drawJetSki(ctx, f);
        break;
      case 'surfing':
      case 'foilsurfing':
        drawSurfer2D(ctx, f);
        break;
      case 'catamaran':
      case 'luxcat':
      case 'trimaran':
      case 'foilcat':
      case 'foiltri':
        (this.multihulls ??= new Multihulls2D()).draw(ctx, f);
        break;
      case 'motoryacht':
        (this.motorYacht ??= new MotorYacht2D()).draw(ctx, f);
        break;
      default:
        this.drawSloop(ctx, f);
    }
  }

  /** Drops per-board state (kites, rake) for boats that are gone. */
  forgetMissing(isPresent: (key: string) => boolean): void {
    for (const key of this.boards.keys()) {
      if (!isPresent(key)) {
        this.boards.delete(key);
      }
    }
  }

  /**
   * A windsurf or kite board on skates: the board drawers on a frame without
   * spray, wave face or swimming (see skateFrame), blades under the board and
   * no water on a rig or kite lying on the ice.
   */
  private drawOnSkates(ctx: CanvasRenderingContext2D, f: VesselFrame2D): void {
    const g = skateFrame(f, this.skates);
    this.onIce = true;
    try {
      if (f.vessel === 'ice_kite') {
        this.drawKiteboard(ctx, g);
        return;
      }
      const k = this.pitchScale(g);
      ctx.save();
      ctx.scale(k, 1);
      this.drawWindsurf(ctx, g);
      ctx.restore();
    } finally {
      this.onIce = false;
    }
  }

  /** Smoothed pitch foreshortening of a board (1 on the water). */
  private pitchScale(f: VesselFrame2D): number {
    const state = this.boardFor(f.key, true, clamp(f.rake, -1, 1));
    const target = f.airborne && Number.isFinite(f.pitch) ? clamp(f.pitch, -89, 89) : 0;
    state.pitch += (target - state.pitch) * smoothingFactor(BOARD_TRACK_RATE, f.dt);
    return pitchForeshorten(state.pitch);
  }

  // ---- sloop (unchanged look) ----------------------------------------------

  private drawSloop(ctx: CanvasRenderingContext2D, f: VesselFrame2D): void {
    drawPropWash(ctx, f, SLOOP_OUTBOARD);
    this.drawSloopHull(ctx, f.isPlayer, f.color);
    ctx.fillStyle = '#241606';
    for (let i = 0; i < SLOOP_GUNS.length; i += 2) {
      ctx.beginPath();
      ctx.arc(SLOOP_GUNS[i], SLOOP_GUNS[i + 1], 1.1, 0, Math.PI * 2);
      ctx.fill();
    }
    drawRudderBlade(ctx, f.rudder, -17, 8, 2.2);
    drawOutboard(ctx, f, SLOOP_OUTBOARD);

    // Heeled boats lean their rig to leeward; modelled with a small y-shear.
    ctx.save();
    ctx.transform(1, 0, clamp(f.heel, -1, 1) * RIG_SHEAR, 1, 0, 0);
    drawJibSail(ctx, f.jib, f.speed, f.leewardSign, f.jibState, f.windAngleLocal, f.butterfly, f.phase, SLOOP_JIB, WHITE_SAILS);
    drawBigSail(ctx, f, SLOOP_JIB, WHITE_SAILS);
    drawMainSail(ctx, f.main, f.speed, f.leewardSign, f.mainState, f.windAngleLocal, f.phase, SLOOP_MAIN, WHITE_SAILS);
    drawMastStep(ctx, SLOOP_MAIN.mastX, 2.2);
    ctx.restore();

    // Colourful identity flag at the masthead (drawn unsheared, in boat frame).
    drawFlag(ctx, f.windAngleLocal, f.color.flag, f.phase, SLOOP_MAIN.mastX, 1);
  }

  private drawSloopHull(ctx: CanvasRenderingContext2D, isPlayer: boolean, color: VesselColors): void {
    let deck = this.sloopDecks.get(color);
    if (!deck) {
      deck = ctx.createLinearGradient(0, -8, 0, 8);
      deck.addColorStop(0, color.light);
      deck.addColorStop(0.5, color.light);
      deck.addColorStop(1, color.dark);
      this.sloopDecks.set(color, deck);
    }
    ctx.save();
    ctx.fillStyle = deck;
    ctx.strokeStyle = color.edge;
    ctx.lineWidth = 1.4;
    ctx.beginPath();
    ctx.moveTo(20, 0);
    ctx.quadraticCurveTo(10, -8, -10, -7);
    ctx.quadraticCurveTo(-16, -6, -17, 0);
    ctx.quadraticCurveTo(-16, 6, -10, 7);
    ctx.quadraticCurveTo(10, 8, 20, 0);
    ctx.closePath();
    ctx.fill();
    ctx.stroke();

    // Wooden planking: subtle fore-aft lines clipped to the hull.
    ctx.clip();
    ctx.strokeStyle = 'rgba(74, 48, 20, 0.22)';
    ctx.lineWidth = 0.5;
    for (const off of SLOOP_PLANKS) {
      ctx.beginPath();
      ctx.moveTo(19, off * 0.2);
      ctx.quadraticCurveTo(-2, off, -16, off * 0.6);
      ctx.stroke();
    }
    ctx.restore();

    // Cockpit, a darker wooden well.
    ctx.fillStyle = 'rgba(58, 38, 16, 0.55)';
    ctx.strokeStyle = 'rgba(36, 23, 10, 0.6)';
    ctx.lineWidth = 0.6;
    ctx.beginPath();
    ctx.ellipse(-7, 0, 4.5, 3.2, 0, 0, Math.PI * 2);
    ctx.fill();
    ctx.stroke();

    if (isPlayer) {
      // A small white bow marker so the player can always pick out their boat.
      ctx.fillStyle = 'rgba(255, 255, 255, 0.9)';
      ctx.beginPath();
      ctx.arc(15, 0, 1.8, 0, Math.PI * 2);
      ctx.fill();
    }
  }

  // ---- schooner --------------------------------------------------------------

  private schoonerPaths(): HullPaths {
    if (!this.schooner) {
      this.schooner = { hull: schoonerHullPath(1, 1), inner: schoonerHullPath(0.94, 0.84) };
    }
    return this.schooner;
  }

  private drawSchooner(ctx: CanvasRenderingContext2D, f: VesselFrame2D): void {
    if (f.capsized && !f.sunk) {
      this.drawSchoonerKnockdown(ctx, f);
      return;
    }
    const p = this.schoonerPaths();
    const c = f.color;
    const hb = SCH_B;
    drawPropWash(ctx, f, SCH_OUTBOARD);

    // Bowsprit, then the hull: dark topsides showing as a rim round the deck.
    ctx.save();
    ctx.lineCap = 'round';
    ctx.strokeStyle = '#4b331a';
    ctx.lineWidth = 1.8;
    line(ctx, SCH_BOW - 6, 0, SCH_BOWSPRIT, 0);
    ctx.restore();
    ctx.fillStyle = '#2b2520';
    ctx.fill(p.hull);
    ctx.strokeStyle = '#100b07';
    ctx.lineWidth = 1.2;
    ctx.stroke(p.hull);

    let deck = this.schoonerDecks.get(c);
    if (!deck) {
      deck = ctx.createLinearGradient(0, -hb, 0, hb);
      deck.addColorStop(0, c.light);
      deck.addColorStop(0.55, c.light);
      deck.addColorStop(1, c.dark);
      this.schoonerDecks.set(c, deck);
    }
    ctx.fillStyle = deck;
    ctx.fill(p.inner);
    ctx.save();
    ctx.clip(p.inner);
    ctx.strokeStyle = 'rgba(74, 48, 20, 0.22)';
    ctx.lineWidth = 0.45;
    for (let k = -3; k <= 3; k++) {
      if (k === 0) {
        continue;
      }
      const off = k * hb * 0.27;
      ctx.beginPath();
      ctx.moveTo(SCH_BOW, off * 0.15);
      ctx.quadraticCurveTo(0, off * 1.05, SCH_STERN, off * 0.7);
      ctx.stroke();
    }
    ctx.restore();
    // Varnished caprail along the bulwark.
    ctx.strokeStyle = c.edge;
    ctx.lineWidth = 0.9;
    ctx.stroke(p.inner);

    this.drawSchoonerGuns(ctx);
    this.drawSchoonerDeck(ctx, c);
    drawRudderBlade(ctx, f.rudder, SCH_STERN, 6, 2.6);
    drawOutboard(ctx, f, SCH_OUTBOARD);

    if (f.sunk) {
      // Awash: water over the deck.
      ctx.fillStyle = WATER_TINT;
      ctx.fill(p.inner);
    }
    if (f.isPlayer) {
      ctx.fillStyle = 'rgba(255, 255, 255, 0.9)';
      disc(ctx, SCH_BOW - 6, 0, 2.2);
    }

    // Rig, leaning to leeward with the heel: jib on the bowsprit, gaff
    // foresail on the shorter foremast, gaff main on the mainmast aft.
    ctx.save();
    ctx.transform(1, 0, clamp(f.heel, -1, 1) * RIG_SHEAR, 1, 0, 0);
    drawJibSail(ctx, f.jib, f.speed, f.leewardSign, f.jibState, f.windAngleLocal, f.butterfly, f.phase, SCH_JIB, CANVAS_SAILS);
    drawBigSail(ctx, f, SCH_JIB, CANVAS_SAILS);
    drawGaffSail(ctx, f.main, f.speed, f.leewardSign, f.mainState, f.windAngleLocal, f.phase, SCH_FORESAIL, CANVAS_SAILS);
    drawGaffSail(ctx, f.main, f.speed, f.leewardSign, f.mainState, f.windAngleLocal, f.phase, SCH_MAINSAIL, CANVAS_SAILS);
    // Crosstrees (taller mainmast, wider spreaders) and the mast steps.
    ctx.strokeStyle = MAST_WOOD;
    ctx.lineWidth = 0.9;
    line(ctx, SCH_FORE_X, -hb * 0.42, SCH_FORE_X, hb * 0.42);
    line(ctx, SCH_MAIN_X, -hb * 0.5, SCH_MAIN_X, hb * 0.5);
    drawMastStep(ctx, SCH_FORE_X, 2.2);
    drawMastStep(ctx, SCH_MAIN_X, 2.6);
    ctx.restore();

    drawFlag(ctx, f.windAngleLocal, c.flag, f.phase, SCH_MAIN_X, 1.25);
  }

  /** Gun ports along both bulwarks with the barrels run out. */
  private drawSchoonerGuns(ctx: CanvasRenderingContext2D): void {
    const n = Math.min(VESSELS.schooner.gunsPerSide, SCH_GUN_X.length);
    const hb = SCH_B;
    ctx.save();
    ctx.lineCap = 'round';
    for (let i = 0; i < n; i++) {
      const gx = SCH_GUN_X[i];
      for (let side = -1; side <= 1; side += 2) {
        ctx.fillStyle = '#120c06';
        ctx.fillRect(gx - 1.3, side * hb * 0.9 - 0.8, 2.6, 1.6);
        ctx.strokeStyle = '#1b1208';
        ctx.lineWidth = 1.3;
        line(ctx, gx, side * hb * 0.76, gx, side * hb * 1.1);
      }
    }
    ctx.restore();
  }

  /** Hatches, deckhouse with skylight, binnacle and wheel. */
  private drawSchoonerDeck(ctx: CanvasRenderingContext2D, c: VesselColors): void {
    const hl = SCH_L;
    const hb = SCH_B;
    ctx.strokeStyle = 'rgba(36, 23, 10, 0.75)';
    ctx.lineWidth = 0.5;
    // Fore hatch (ahead of the foremast) and main hatch between the masts, with gratings.
    ctx.fillStyle = '#6b4a26';
    roundRectPath(ctx, hl * 0.47, -hb * 0.2, hl * 0.13, hb * 0.4, 0.6);
    ctx.fill();
    ctx.stroke();
    roundRectPath(ctx, hl * 0.05, -hb * 0.27, hl * 0.19, hb * 0.54, 0.6);
    ctx.fill();
    ctx.stroke();
    ctx.strokeStyle = 'rgba(30, 18, 6, 0.6)';
    line(ctx, hl * 0.145, -hb * 0.27, hl * 0.145, hb * 0.27);
    line(ctx, hl * 0.05, 0, hl * 0.24, 0);
    // Deckhouse aft of the mainmast, skylight on its roof.
    ctx.fillStyle = c.dark;
    ctx.strokeStyle = c.edge;
    ctx.lineWidth = 0.7;
    roundRectPath(ctx, -hl * 0.53, -hb * 0.38, hl * 0.28, hb * 0.76, 1.2);
    ctx.fill();
    ctx.stroke();
    ctx.fillStyle = '#9db4c0';
    ctx.strokeStyle = 'rgba(30, 40, 46, 0.6)';
    ctx.lineWidth = 0.4;
    roundRectPath(ctx, -hl * 0.45, -hb * 0.13, hl * 0.11, hb * 0.26, 0.4);
    ctx.fill();
    ctx.stroke();
    // Binnacle and the wheel (a disc seen at a slant, with spokes).
    ctx.fillStyle = '#c9a14a';
    disc(ctx, -hl * 0.65, 0, 0.8);
    const wx = -hl * 0.71;
    ctx.strokeStyle = '#3b2612';
    ctx.lineWidth = 0.7;
    ctx.beginPath();
    ctx.ellipse(wx, 0, 1.0, 2.7, 0, 0, TAU);
    ctx.stroke();
    ctx.lineWidth = 0.4;
    line(ctx, wx, -3.3, wx, 3.3);
    line(ctx, wx - 0.9, -1.9, wx + 0.9, 1.9);
    line(ctx, wx - 0.9, 1.9, wx + 0.9, -1.9);
  }

  /** Knocked down on her beam ends: masts and sails flat on the water, the bottom showing. */
  private drawSchoonerKnockdown(ctx: CanvasRenderingContext2D, f: VesselFrame2D): void {
    const s = lieSide(f);
    const p = this.schoonerPaths();
    const y0 = s * SCH_B * 0.15;
    const foreFoot = SCH_FORESAIL.footBase + SCH_FORESAIL.footGain;
    const mainFoot = SCH_MAINSAIL.footBase + SCH_MAINSAIL.footGain;
    // Sails first (under the spars), each a gaff quad: tack, throat, peak, clew.
    drawSailOnWater(
      ctx,
      SCH_BOWSPRIT, y0,
      SCH_FORE_X, y0 + s * SCH_FORE_MAST_LEN * 0.78,
      SCH_FORE_X + 2, y0 + s * SCH_FORE_MAST_LEN * 0.7,
      SCH_FORE_X + 8, y0 + s * 4,
      CANVAS_SAILS.trim,
    );
    drawSailOnWater(
      ctx,
      SCH_FORE_X, y0 + s * 1.5,
      SCH_FORE_X, y0 + s * SCH_FORE_MAST_LEN * 0.85,
      SCH_FORE_X - foreFoot * GAFF_RATIO, y0 + s * SCH_FORE_MAST_LEN * 0.95,
      SCH_FORE_X - foreFoot, y0 + s * 3,
      CANVAS_SAILS.trim,
    );
    drawSailOnWater(
      ctx,
      SCH_MAIN_X, y0 + s * 1.5,
      SCH_MAIN_X, y0 + s * SCH_MAIN_MAST_LEN * 0.85,
      SCH_MAIN_X - mainFoot * GAFF_RATIO, y0 + s * SCH_MAIN_MAST_LEN * 0.95,
      SCH_MAIN_X - mainFoot, y0 + s * 3,
      CANVAS_SAILS.trim,
    );
    ctx.save();
    ctx.lineCap = 'round';
    ctx.strokeStyle = SPAR_WOOD;
    ctx.lineWidth = 1.8;
    line(ctx, SCH_FORE_X, y0, SCH_FORE_X, y0 + s * SCH_FORE_MAST_LEN);
    line(ctx, SCH_MAIN_X, y0, SCH_MAIN_X, y0 + s * SCH_MAIN_MAST_LEN);
    ctx.lineWidth = 1.3;
    line(ctx, SCH_FORE_X, y0 + s * 3, SCH_FORE_X - foreFoot, y0 + s * 3);
    line(ctx, SCH_MAIN_X, y0 + s * 3, SCH_MAIN_X - mainFoot, y0 + s * 3);
    ctx.restore();
    this.drawHullOnItsSide(ctx, p.hull, s, SCH_B, '#2b2520', '#8c3a26', f.phase);
    ctx.strokeStyle = '#100b07';
    ctx.lineWidth = 0.8;
    line(ctx, SCH_STERN + 2, -s * SCH_B * 0.62, SCH_BOW - 3, -s * SCH_B * 0.5);
  }

  /** Hull rolled onto one side: topsides squeezed, the bottom showing to windward. */
  private drawHullOnItsSide(
    ctx: CanvasRenderingContext2D,
    hull: Path2D,
    side: number,
    halfBeam: number,
    topsides: CanvasGradient | string,
    bottom: string,
    phase: number,
  ): void {
    drawRipple(ctx, 0, -side * halfBeam * 0.3, halfBeam * 3.2, halfBeam * 1.3, phase);
    ctx.save();
    ctx.translate(0, -side * halfBeam * 0.22);
    ctx.scale(1, 0.62);
    ctx.fillStyle = topsides;
    ctx.fill(hull);
    ctx.strokeStyle = 'rgba(16, 12, 8, 0.8)';
    ctx.lineWidth = 1;
    ctx.stroke(hull);
    ctx.restore();
    ctx.save();
    ctx.translate(0, -side * halfBeam * 0.5);
    ctx.scale(1, 0.3);
    ctx.fillStyle = bottom;
    ctx.fill(hull);
    ctx.restore();
  }

  // ---- Omega dinghy ----------------------------------------------------------

  private omegaPaths(): HullPaths {
    if (!this.omega) {
      this.omega = { hull: omegaHullPath(), inner: omegaCockpitPath() };
    }
    return this.omega;
  }

  private omegaFill(ctx: CanvasRenderingContext2D): CanvasGradient {
    if (!this.omegaHullFill) {
      const g = ctx.createLinearGradient(0, -OM_B, 0, OM_B);
      g.addColorStop(0, '#ffffff');
      g.addColorStop(0.55, '#f1f2ee');
      g.addColorStop(1, '#c9d0d4');
      this.omegaHullFill = g;
    }
    return this.omegaHullFill;
  }

  private drawOmega(ctx: CanvasRenderingContext2D, f: VesselFrame2D): void {
    if (f.capsized && !f.sunk) {
      this.drawOmegaCapsized(ctx, f);
      return;
    }
    const p = this.omegaPaths();
    const c = f.color;
    const hl = OM_L;
    const hb = OM_B;
    if (f.planing && !f.sailsDown) {
      drawSpray(ctx, hl * 0.35, hb, 7, f.leewardSign, f.phase, 0.65);
    }
    drawPropWash(ctx, f, OM_OUTBOARD);

    // White hull with a light wooden gunwale and an open cockpit.
    ctx.fillStyle = this.omegaFill(ctx);
    ctx.fill(p.hull);
    ctx.strokeStyle = c.dark;
    ctx.lineWidth = 1.0;
    ctx.stroke(p.hull);
    ctx.fillStyle = c.light;
    ctx.fill(p.inner);
    ctx.strokeStyle = 'rgba(96, 72, 40, 0.55)';
    ctx.lineWidth = 0.5;
    ctx.stroke(p.inner);
    // Floorboards.
    ctx.strokeStyle = 'rgba(96, 66, 30, 0.22)';
    ctx.lineWidth = 0.4;
    line(ctx, hl * 0.26, -hb * 0.22, OM_STERN + 1.5, -hb * 0.26);
    line(ctx, hl * 0.26, hb * 0.22, OM_STERN + 1.5, hb * 0.26);
    // Thwart across the cockpit and the daggerboard case with the slot.
    ctx.fillStyle = c.dark;
    ctx.fillRect(-hl * 0.12 - 1.1, -hb * 0.7, 2.2, hb * 1.4);
    ctx.fillStyle = '#9a7648';
    roundRectPath(ctx, hl * 0.02, -0.8, hl * 0.24, 1.6, 0.6);
    ctx.fill();
    ctx.strokeStyle = '#18110a';
    ctx.lineWidth = 0.6;
    line(ctx, hl * 0.05, 0, hl * 0.23, 0);
    // One light swivel gun per side.
    const guns = Math.min(VESSELS.omega.gunsPerSide, 1);
    if (guns > 0) {
      ctx.save();
      ctx.lineCap = 'round';
      for (let side = -1; side <= 1; side += 2) {
        ctx.strokeStyle = '#1e1408';
        ctx.lineWidth = 1.0;
        line(ctx, OM_GUN_X, side * hb * 0.62, OM_GUN_X + 0.6, side * hb * 1.08);
        ctx.fillStyle = '#2a2016';
        disc(ctx, OM_GUN_X, side * hb * 0.66, 0.7);
      }
      ctx.restore();
    }
    drawRudderBlade(ctx, f.rudder, OM_STERN, 5, 1.5, 7);
    drawOutboard(ctx, f, OM_OUTBOARD);
    if (f.sunk) {
      ctx.fillStyle = WATER_TINT;
      ctx.fill(p.inner);
    }
    if (f.isPlayer) {
      drawPlayerMark(ctx, hl * 0.68, 1.3);
    }

    ctx.save();
    ctx.transform(1, 0, clamp(f.heel, -1, 1) * RIG_SHEAR, 1, 0, 0);
    drawJibSail(ctx, f.jib, f.speed, f.leewardSign, f.jibState, f.windAngleLocal, f.butterfly, f.phase, OM_JIB, DINGHY_SAILS);
    drawMainSail(ctx, f.main, f.speed, f.leewardSign, f.mainState, f.windAngleLocal, f.phase, OM_MAIN, DINGHY_SAILS);
    drawMastStep(ctx, OM_MAST_X, 1.3);
    ctx.restore();
    drawFlag(ctx, f.windAngleLocal, c.flag, f.phase, OM_MAST_X, 0.7);
  }

  /** Capsized dinghy on its side: rig flat on the water, daggerboard sticking up to windward. */
  private drawOmegaCapsized(ctx: CanvasRenderingContext2D, f: VesselFrame2D): void {
    const s = lieSide(f);
    const p = this.omegaPaths();
    const hb = OM_B;
    const y0 = s * hb * 0.25;
    const mainFoot = OM_MAIN.footBase + OM_MAIN.footGain;
    // Mast slightly raked aft as it lies on the water.
    const mx = -0.1;
    const my = s * 0.995;
    const len = OM_MAST_LEN;
    drawSailOnWater(
      ctx,
      OM_JIB.tackX, y0,
      OM_MAST_X + mx * len * 0.72, y0 + my * len * 0.72,
      OM_MAST_X + mx * len * 0.72, y0 + my * len * 0.72,
      OM_MAST_X - 1, y0 + s * 7,
      WHITE_SAILS.trim,
    );
    drawSailOnWater(
      ctx,
      OM_MAST_X, y0 + s,
      OM_MAST_X + mx * len * 0.95, y0 + my * len * 0.95,
      OM_MAST_X + mx * len * 0.95, y0 + my * len * 0.95,
      OM_MAST_X - mainFoot, y0 + s * 2.5,
      WHITE_SAILS.trim,
    );
    ctx.save();
    ctx.lineCap = 'round';
    ctx.strokeStyle = '#b9c0c6';
    ctx.lineWidth = 1.1;
    line(ctx, OM_MAST_X, y0, OM_MAST_X + mx * len, y0 + my * len);
    ctx.strokeStyle = SPAR_WOOD;
    ctx.lineWidth = 1.0;
    line(ctx, OM_MAST_X, y0 + s * 2.5, OM_MAST_X - mainFoot, y0 + s * 2.5);
    ctx.restore();
    this.drawHullOnItsSide(ctx, p.hull, s, hb, this.omegaFill(ctx), '#e3e7ea', f.phase);
    // Keel line, daggerboard and rudder blade standing out of the bottom.
    const keelY = -s * hb * 0.62;
    ctx.strokeStyle = 'rgba(80, 90, 100, 0.7)';
    ctx.lineWidth = 0.5;
    line(ctx, OM_STERN + 1, keelY, OM_BOW - 2, keelY * 0.8);
    ctx.fillStyle = '#2e3338';
    ctx.fillRect(OM_L * 0.02, s > 0 ? keelY - 8 : keelY, OM_L * 0.22, 8);
    ctx.fillStyle = '#3a3026';
    ctx.fillRect(OM_STERN - 1.5, s > 0 ? keelY - 4.5 : keelY, 2.2, 4.5);
    if (f.isPlayer) {
      drawPlayerMark(ctx, OM_L * 0.68, 1.3);
    }
  }

  // ---- jet ski ---------------------------------------------------------------

  private jetSkiPaths(): HullPaths {
    if (!this.jetSki) {
      this.jetSki = { hull: jetSkiHullPath(1, 1), inner: jetSkiHullPath(0.9, 0.78) };
    }
    return this.jetSki;
  }

  /**
   * Jet ski from above: a white hull inside its black rub rail with a pointed
   * bow and a square stern, the top deck in the boat's identity colour (the
   * hood forward, a stripe down each side), dark foot wells, saddle and
   * boarding platform, handlebars that turn with the helm and a seated rider
   * (shoulders and helmet) leaning into the turn. Under way the jet throws a
   * white wash astern, longer with the throttle and the speed, and spray flies
   * off the chines on the plane. No rig, no sail. Idle or anchored it just sits.
   */
  private drawJetSki(ctx: CanvasRenderingContext2D, f: VesselFrame2D): void {
    const p = this.jetSkiPaths();
    const hl = JS_L;
    const hb = JS_B;
    if (f.capsized && !f.sunk) {
      // Rolled over: the hull on its side showing its dark bottom, the rider in the water beside it.
      const side = lieSide(f);
      this.drawHullOnItsSide(ctx, p.hull, side, hb, JS_HULL_WHITE, JS_BOTTOM, f.phase);
      drawSwimmer(ctx, -hl * 0.1, -side * (hb + 2.6), f.phase);
      if (f.isPlayer) {
        drawPlayerMark(ctx, hl * 0.74, 0.9);
      }
      return;
    }
    const running = !f.sunk && !f.sailsDown;
    const throttle = running && Number.isFinite(f.throttle) ? clamp(f.throttle, -1, 1) : 0;
    const ahead = Math.max(0, throttle);
    const fast = clamp((Number.isFinite(f.speed) ? f.speed : 0) / JS_FAST_SPEED, 0, 1);
    const rudder = f.sunk || !Number.isFinite(f.rudder) ? 0 : clamp(f.rudder, -1, 1);
    // Under the hull: the jet's wash astern, spray off the chines on the plane.
    if (ahead > 0.05) {
      drawJetWash(ctx, ahead, fast, rudder, f.phase);
    }
    if (f.planing && running) {
      drawSpray(ctx, hl * 0.25, hb * 0.9, 7, rudder >= 0 ? 1 : -1, f.phase, 0.45 + 0.4 * fast);
    }

    ctx.fillStyle = JS_HULL_WHITE;
    ctx.fill(p.hull);
    ctx.strokeStyle = '#15181c';
    ctx.lineWidth = 0.7;
    ctx.stroke(p.hull);
    ctx.fillStyle = f.color.flag;
    ctx.fill(p.inner);
    ctx.strokeStyle = 'rgba(0, 0, 0, 0.3)';
    ctx.lineWidth = 0.4;
    ctx.stroke(p.inner);
    // Boarding platform, foot wells (dark mats) and the saddle between them.
    ctx.fillStyle = '#3a4047';
    roundRectPath(ctx, JS_STERN + 0.5, -hb * 0.62, hl * 0.3, hb * 1.24, 0.8);
    ctx.fill();
    ctx.fillStyle = '#30353b';
    roundRectPath(ctx, -hl * 0.62, -hb * 0.66, hl * 0.86, hb * 1.32, 1.1);
    ctx.fill();
    ctx.fillStyle = '#17191d';
    roundRectPath(ctx, -hl * 0.7, -hb * 0.3, hl * 0.9, hb * 0.6, 1);
    ctx.fill();
    ctx.strokeStyle = 'rgba(255, 255, 255, 0.14)';
    ctx.lineWidth = 0.3;
    for (let k = 0; k < 3; k++) {
      const x = -hl * 0.55 + k * hl * 0.2;
      line(ctx, x, -hb * 0.24, x, hb * 0.24);
    }
    // Console ahead of the bars, two dark sweeps on the hood.
    ctx.fillStyle = '#1d2126';
    roundRectPath(ctx, hl * 0.2, -hb * 0.36, hl * 0.14, hb * 0.72, 0.6);
    ctx.fill();
    ctx.save();
    ctx.lineCap = 'round';
    ctx.strokeStyle = 'rgba(14, 18, 24, 0.8)';
    ctx.lineWidth = 0.6;
    line(ctx, hl * 0.4, -hb * 0.42, hl * 0.78, -hb * 0.12);
    line(ctx, hl * 0.4, hb * 0.42, hl * 0.78, hb * 0.12);
    ctx.restore();

    if (f.sunk) {
      // Awash: water over the deck, nobody aboard.
      ctx.fillStyle = WATER_TINT;
      ctx.fill(p.hull);
    } else {
      // Handlebars: the starboard grip comes back in a turn to starboard.
      const yaw = rudder * JS_BAR_TURN;
      const gx = JS_GRIP * Math.sin(yaw);
      const gy = JS_GRIP * Math.cos(yaw);
      // The rider leans into the turn with the hull: seen from above his
      // shoulders and helmet swing toward the low side.
      const lean = clamp(f.heel, -1, 1) * 2;
      const shoulderX = JS_SEAT_X + 0.7;
      ctx.save();
      ctx.lineCap = 'round';
      ctx.strokeStyle = '#20252b';
      ctx.lineWidth = 0.8;
      line(ctx, JS_BAR_X + gx, -gy, JS_BAR_X - gx, gy);
      ctx.strokeStyle = RIDER_SUIT;
      ctx.lineWidth = 0.65;
      line(ctx, shoulderX, lean - 1.5, JS_BAR_X + gx * 0.85, -gy * 0.85);
      line(ctx, shoulderX, lean + 1.5, JS_BAR_X - gx * 0.85, gy * 0.85);
      ctx.restore();
      // Shoulders across the saddle in a life vest, helmet on top.
      ctx.fillStyle = JS_VEST;
      ctx.beginPath();
      ctx.ellipse(shoulderX - 0.1, lean, 1.15, 1.9, 0, 0, TAU);
      ctx.fill();
      ctx.strokeStyle = 'rgba(40, 22, 6, 0.6)';
      ctx.lineWidth = 0.3;
      ctx.stroke();
      ctx.fillStyle = JS_HELMET;
      disc(ctx, shoulderX + 0.45, lean * 1.2, 1);
      ctx.strokeStyle = 'rgba(20, 14, 8, 0.55)';
      ctx.lineWidth = 0.3;
      ctx.stroke();
    }
    if (f.isPlayer) {
      drawPlayerMark(ctx, hl * 0.74, 0.9);
    }
  }

  // ---- windsurf --------------------------------------------------------------

  private drawWindsurf(ctx: CanvasRenderingContext2D, f: VesselFrame2D): void {
    if (!this.windsurfBoard) {
      this.windsurfBoard = windsurfBoardPath();
    }
    const board = this.windsurfBoard;
    const L = f.leewardSign < 0 ? -1 : 1;
    const anchored = f.sailsDown && !f.sunk && !f.capsized; // older servers only
    // Sunk, capsized or rig in the water (server `rigDown`; older servers: sail
    // dropped): the rig lies flat on the water. An up but unpowered rig luffs.
    const legacyDown = !f.sailsDown && (f.main.deploy < 0.05 || f.mainState === 'down');
    // Rider on foot: rig down beside the board, wading or walking on the beach.
    const walking = f.walking && !f.sunk && !f.capsized;
    const carrying = walking && f.speed > 0.05;
    const fallen = f.sunk || f.capsized || walking || (f.rigDown ?? legacyDown);
    const luffing = !fallen && (anchored || f.mainState === 'luff' || f.mainState === 'down');
    const state = this.boardFor(f.key, true, clamp(f.rake, -1, 1));
    state.rake += (clamp(f.rake, -1, 1) - state.rake) * smoothingFactor(BOARD_TRACK_RATE, f.dt);
    const sheet = clamp(f.main.sheet, 0, 1);
    const power = fallen || luffing ? 0 : f.mainState === 'stall' ? 0.5 : 0.4 + 0.6 * sheet;
    const planing = f.planing && !fallen && !f.sailsDown && !f.airborne;
    const drawing = !fallen && !luffing;
    const poseK = smoothingFactor(WS_POSE_RATE, f.dt);
    state.plane += ((planing ? 1 : 0) - state.plane) * poseK;

    if (planing) {
      drawSpray(ctx, -WS_L * 0.25, WS_B, 10, L, f.phase, 1);
    }
    if (!f.airborne && !fallen && f.ramp > 0.05) {
      // Wave face ahead: a foam crest the board is about to ride up.
      const r = clamp(f.ramp, 0, 1);
      const cx = WS_L + 3 + (1 - r) * 8;
      ctx.save();
      ctx.globalAlpha = 0.2 + 0.45 * r;
      ctx.strokeStyle = SPRAY;
      ctx.lineWidth = 0.9 + 0.8 * r;
      ctx.lineCap = 'round';
      ctx.beginPath();
      ctx.moveTo(cx - 2.5, -7);
      ctx.quadraticCurveTo(cx + 1.5, 0, cx - 2.5, 7);
      ctx.stroke();
      ctx.restore();
    }
    if (carrying) {
      // Carried on its rail under the arm.
      ctx.save();
      ctx.translate(0, -lieSide(f) * 0.5);
      ctx.scale(1, 0.4);
      this.drawWindsurfBoard(ctx, board, f);
      ctx.restore();
    } else {
      this.drawWindsurfBoard(ctx, board, f);
    }

    // Rig pose: the side and the angle the mast leans (+ = to starboard),
    // eased so a tack swings the rig across instead of snapping.
    const rig = this.rig;
    let boomDir: number;
    let fallSide = L;
    let leanDeg: number;
    if (fallen) {
      fallSide = lieSide(f);
      boomDir = Math.PI - fallSide * 0.25;
      leanDeg = fallSide * 90;
    } else if (luffing) {
      // Rig held up loosely, sail flagging downwind and tipped a little to leeward.
      boomDir = luffTrailAngle(f.windAngleLocal, f.phase) + Math.sin(f.phase * 4.1) * 0.05;
      leanDeg = (Math.sin(boomDir) >= 0 ? 1 : -1) * (WS_LUFF_LEAN_DEG + Math.sin(f.phase * 1.9) * 3);
    } else {
      // Powered up, the rider pulls the rig over himself to WINDWARD (a yacht's
      // mast heels to leeward; a windsurfer's is raked the other way), further
      // the harder it pulls and furthest on the plane.
      const boomAngle = 0.12 + (1 - sheet) * 0.95;
      boomDir = Math.PI - L * boomAngle;
      leanDeg = -L * windsurfWindwardLeanDeg(sheet, state.plane);
    }
    if (state.leanKnown) {
      state.lean += (leanDeg - state.lean) * poseK;
    } else {
      state.lean = leanDeg;
      state.leanKnown = true;
    }
    // The rig scales with the sail size (the drawn one is the 5.8 m2 reference).
    const rigScale = clamp(Math.sqrt((f.gearSize > 0 ? f.gearSize : WS_REF_SAIL) / WS_REF_SAIL), 0.75, 1.3);
    const rakeRad = deg2rad(state.rake * WS_RAKE_MAX_DEG + (drawing ? WS_AFT_PLANING_DEG * state.plane : 0));
    windsurfRigPose(
      rig, WS_FOOT_X, boomDir, state.lean < 0 ? -1 : 1, deg2rad(Math.abs(state.lean)),
      WS_MAST_LEN * rigScale, WS_BOOM_LEN * rigScale, WS_MAST_LEN * rigScale * WS_BOOM_HEIGHT, rakeRad,
    );

    if (fallen) {
      // Walking to or from the beach with the rig packed away: only the board is carried.
      if (!(walking && f.stowed)) {
        this.drawRigOrWing(ctx, rig, f, 0, L, true);
      }
      if (f.sunk || f.capsized) {
        drawSwimmer(ctx, -WS_L * 0.15, -fallSide * (WS_B + 2.4), f.phase);
      } else if (walking) {
        // On foot on the side away from the rig lying flat.
        const at = riderOnFootPos(this.riderPos, WS_B, -fallSide, carrying, f.phase);
        drawRiderOnFoot(ctx, at.x, at.y, -fallSide, carrying, f.ashore, f.phase);
      } else {
        // Rig dropped (server `rigDown`): the rider stands on the board, ready to uphaul.
        drawRider(ctx, -WS_L * 0.2, -fallSide * WS_B * 0.3);
      }
      return;
    }

    // Hands on the windward wishbone tube.
    const tubeX = wishboneCtrlX(rig) - rig.nx * L * WISHBONE_CTRL;
    const tubeY = wishboneCtrlY(rig) - rig.ny * L * WISHBONE_CTRL;
    const hands = this.hands;
    for (let k = 0; k < 2; k++) {
      const t = k === 0 ? 0.16 : 0.4;
      const it = 1 - t;
      hands[2 * k] = it * it * rig.boomX + 2 * it * t * tubeX + t * t * rig.clewX;
      hands[2 * k + 1] = it * it * rig.boomY + 2 * it * t * tubeY + t * t * rig.clewY;
    }
    // Rider to windward: luffing he stands on the board by the mast; with the
    // sail drawing he hangs under the rig on straight arms, an arm's length
    // outboard of the boom, so the further the rig comes over to windward (and
    // on the plane, back in the straps) the further out he is.
    let rx = -WS_L * 0.36;
    let ry = -L * WS_B * 0.45;
    if (drawing) {
      rx = (hands[0] + hands[2]) / 2 - 0.4 - WS_L * 0.12 * state.plane;
      ry = (hands[1] + hands[3]) / 2 - L * WS_ARM;
      // Never inboard of the windward rail's edge of the deck pad.
      ry = L > 0 ? Math.min(ry, -WS_B * 0.45) : Math.max(ry, WS_B * 0.45);
    }
    this.drawRigOrWing(ctx, rig, f, power, L, false);
    ctx.save();
    ctx.strokeStyle = RIDER_SUIT;
    ctx.lineWidth = 0.6;
    ctx.lineCap = 'round';
    for (let k = 0; k < 2; k++) {
      line(ctx, rx + (k === 0 ? 1.1 : -1.1), ry, hands[2 * k], hands[2 * k + 1]);
    }
    ctx.restore();
    drawRider(ctx, rx, ry);
  }

  /** The windsurf rig (sail and wishbone), or the wingfoil's hand-held wing held where the boom is. */
  private drawRigOrWing(ctx: CanvasRenderingContext2D, rig: RigPose2D, f: VesselFrame2D, power: number, L: number, fallen: boolean): void {
    if (f.vessel === 'wingfoil') {
      drawWing2D(ctx, rig, WS_MAST_LEN, f.color.flag, !!f.pumping, f.phase, f.wingSize);
      return;
    }
    this.drawWindsurfSail(ctx, rig, f, power, L, fallen);
    this.drawWishbone(ctx, rig);
  }

  private drawWindsurfBoard(ctx: CanvasRenderingContext2D, board: Path2D, f: VesselFrame2D): void {
    const hl = WS_L;
    const hb = WS_B;
    if (this.onIce) {
      drawSkateBlades(ctx, hb, -hl * 0.86, hl * 0.62);
    }
    ctx.fillStyle = '#f6f8f9';
    ctx.fill(board);
    // Identity colour on the nose and along the rails.
    ctx.fillStyle = f.color.flag;
    ctx.beginPath();
    ctx.moveTo(hl * 0.97, 0);
    ctx.lineTo(hl * 0.52, -hb * 0.5);
    ctx.lineTo(hl * 0.52, hb * 0.5);
    ctx.closePath();
    ctx.fill();
    ctx.strokeStyle = f.color.flag;
    ctx.lineWidth = 0.6;
    ctx.stroke(board);
    // Deck pad and footstraps (front pair, back strap).
    ctx.fillStyle = '#5a616a';
    ctx.beginPath();
    ctx.ellipse(-hl * 0.38, 0, hl * 0.5, hb * 0.66, 0, 0, TAU);
    ctx.fill();
    ctx.save();
    ctx.strokeStyle = '#15181c';
    ctx.lineWidth = 0.55;
    ctx.lineCap = 'round';
    line(ctx, -hl * 0.2, -hb * 0.62, -hl * 0.2 - 1.2, -hb * 0.3);
    line(ctx, -hl * 0.2, hb * 0.62, -hl * 0.2 - 1.2, hb * 0.3);
    line(ctx, -hl * 0.7, -hb * 0.35, -hl * 0.7, hb * 0.35);
    ctx.restore();
    // Mast track.
    ctx.fillStyle = '#2a2e33';
    disc(ctx, WS_FOOT_X, 0, 0.7);
    if (f.isPlayer) {
      drawPlayerMark(ctx, hl * 0.72, 0.85);
    }
  }

  /**
   * Windsurf sail from the rig pose: luff on the mast, roached leech to the
   * clew, cambered foot back to the tack; film printed with the rider's
   * design (board-designs), a clear window and battens. A fallen sail lies
   * flat, waterlogged.
   */
  private drawWindsurfSail(ctx: CanvasRenderingContext2D, r: RigPose2D, f: VesselFrame2D, power: number, L: number, fallen: boolean): void {
    const chord = Math.hypot(r.clewX - r.footX, r.clewY - r.footY);
    // Camber shows from above when the rig is upright; flutters when luffing.
    const flutter = power === 0 && !fallen ? Math.sin(f.phase * 6.3) * chord * 0.05 : 0;
    const belly = (chord * 0.14 * (0.35 + 0.65 * power) * r.upright + flutter) * L;
    const bx = r.nx * belly;
    const by = r.ny * belly;
    const roach = chord * 0.12;
    const lcx = (r.tipX + r.clewX) / 2 + r.bx * roach + bx * 0.45;
    const lcy = (r.tipY + r.clewY) / 2 + r.by * roach + by * 0.45;
    const fcx = (r.clewX + r.footX) / 2 + bx;
    const fcy = (r.clewY + r.footY) / 2 + by;
    const design = boardDesign(f.key, 'sail');

    sailOutline(ctx, r, lcx, lcy, fcx, fcy);
    ctx.save();
    ctx.globalAlpha = fallen ? 0.72 : 0.9;
    ctx.fillStyle = design.colors[0];
    ctx.fill();
    // The design, in the sail's own frame, clipped to the outline (seen edge-on: the base colour alone).
    if (drawSailDesign(ctx, design, r.footX, r.footY, r.clewX, r.clewY, r.tipX, r.tipY, f.scale)) {
      sailOutline(ctx, r, lcx, lcy, fcx, fcy);
    }
    if (fallen && !this.onIce) {
      ctx.globalAlpha = 0.4;
      ctx.fillStyle = WATER_TINT;
      ctx.fill();
    }
    ctx.restore();
    ctx.strokeStyle = 'rgba(18, 22, 28, 0.55)';
    ctx.lineWidth = 0.4;
    ctx.stroke();

    // Clear film window low in the sail (inside the foot-tip-clew triangle).
    const tx = r.tipX - r.footX;
    const ty = r.tipY - r.footY;
    const cx = r.clewX - r.footX;
    const cy = r.clewY - r.footY;
    ctx.beginPath();
    ctx.moveTo(r.footX + tx * 0.12 + cx * 0.1, r.footY + ty * 0.12 + cy * 0.1);
    ctx.lineTo(r.footX + tx * 0.4 + cx * 0.12, r.footY + ty * 0.4 + cy * 0.12);
    ctx.lineTo(r.footX + tx * 0.12 + cx * 0.52, r.footY + ty * 0.12 + cy * 0.52);
    ctx.closePath();
    ctx.fillStyle = 'rgba(226, 242, 255, 0.5)';
    ctx.fill();

    // Battens, from the luff to the leech (only readable once the sail shows area).
    const battenAlpha = clamp(r.lean * 3, 0, 1);
    if (battenAlpha > 0.05) {
      ctx.save();
      ctx.globalAlpha = 0.45 * battenAlpha;
      ctx.strokeStyle = '#1a1f26';
      ctx.lineWidth = 0.3;
      for (let k = 1; k <= 3; k++) {
        const u = 0.3 + k * 0.17; // height up the mast
        const t = (1 - u) / (1 - WS_BOOM_HEIGHT); // leech parameter: 0 = tip, 1 = clew
        const it = 1 - t;
        const qx = it * it * r.tipX + 2 * it * t * lcx + t * t * r.clewX;
        const qy = it * it * r.tipY + 2 * it * t * lcy + t * t * r.clewY;
        line(ctx, r.footX + tx * u, r.footY + ty * u, qx, qy);
      }
      ctx.restore();
    }

    // Mast in its luff sleeve, and the mast foot.
    ctx.save();
    ctx.lineCap = 'round';
    // A cambered sail (7.8 m2 and up) has a fuller luff sleeve and cams on the mast.
    const cambered = f.gearSize >= WS_CAMBER_FROM;
    ctx.strokeStyle = 'rgba(20, 24, 30, 0.7)';
    ctx.lineWidth = cambered ? 2.4 : 1.5;
    line(ctx, r.footX, r.footY, r.tipX, r.tipY);
    ctx.strokeStyle = '#f2f4f6';
    ctx.lineWidth = cambered ? 1.5 : 0.9;
    line(ctx, r.footX, r.footY, r.tipX, r.tipY);
    if (cambered) {
      ctx.fillStyle = '#20242a';
      for (const h of [0.38, 0.6, 0.8]) {
        disc(ctx, r.footX + (r.tipX - r.footX) * h, r.footY + (r.tipY - r.footY) * h, 1.2);
      }
    }
    ctx.restore();
    ctx.fillStyle = '#20242a';
    disc(ctx, r.footX, r.footY, 0.75);
    if (fallen && !this.onIce) {
      drawRipple(ctx, r.tipX, r.tipY, 2.4, 2.4, f.phase + 1.3);
    }
  }

  /** Wishbone boom: two curved tubes round the sail from the mast to the clew. */
  private drawWishbone(ctx: CanvasRenderingContext2D, r: RigPose2D): void {
    const w = WISHBONE_CTRL;
    const mx = wishboneCtrlX(r);
    const my = wishboneCtrlY(r);
    ctx.beginPath();
    ctx.moveTo(r.boomX, r.boomY);
    ctx.quadraticCurveTo(mx + r.nx * w, my + r.ny * w, r.clewX, r.clewY);
    ctx.quadraticCurveTo(mx - r.nx * w, my - r.ny * w, r.boomX, r.boomY);
    ctx.strokeStyle = '#2b3036';
    ctx.lineWidth = 0.75;
    ctx.stroke();
  }

  // ---- kiteboard -------------------------------------------------------------

  private boardFor(key: string, flying: boolean, rake: number): BoardState {
    let b = this.boards.get(key);
    if (!b) {
      b = {
        air: flying ? 1 : 0,
        power: 0,
        seed: (hashId(key) % 1000) * 0.00628,
        tracked: false,
        angle: 0,
        elevation: 0,
        dirD: 1,
        dirR: 0,
        dirU: 0,
        rake,
        lean: 0,
        leanKnown: false,
        plane: 0,
        pitch: 0,
        nose: { d: 0, r: 0, u: 1 },
        headingKnown: false,
      };
      this.boards.set(key, b);
    }
    return b;
  }

  private drawKiteboard(ctx: CanvasRenderingContext2D, f: VesselFrame2D): void {
    if (!this.kiteBoard) {
      this.kiteBoard = kiteBoardPath();
    }
    const swimming = f.sunk || f.capsized;
    const walking = f.walking && !swimming;
    const carrying = walking && f.speed > 0.05;
    // Walking to or from the beach with the kite packed away: no kite, no lines.
    const packed = walking && f.stowed;
    // In the water / on the sand: sunk, capsized, rider on foot, kite crashed,
    // or the server's `rigDown` (older servers: sails down or dropped).
    const legacyDown = f.sailsDown || f.main.deploy < 0.05 || f.mainState === 'down';
    const down = swimming || walking || !f.kiteUp || (f.rigDown ?? legacyDown);
    const kite = this.boardFor(f.key, !down, 0);
    const placed = this.trackKite(kite, f);
    // Parked overhead the kite hardly pulls.
    const parked = placed && kite.elevation >= KITE_PARK_ELEV_DEG;
    const powered = !down && !parked && (f.mainState === 'trim' || f.mainState === 'stall');
    kite.air = approach(kite.air, down ? 0 : 1, f.dt * KITE_DROP_RATE);
    kite.power = approach(kite.power, powered ? clamp(f.main.sheet, 0.35, 1) : 0, f.dt * KITE_POWER_RATE);
    const air = kite.air;
    const power = kite.power * air;
    const L = f.leewardSign < 0 ? -1 : 1;
    const windDeg = f.windAngleLocal * RAD2DEG;

    // Kite position relative to the board, on the quarter sphere of the wind
    // window seen from above: at the server's azimuth, r * cos(elevation) from
    // the rider (older servers: downwind, led toward the course). Lines and
    // kite shrink together if they would leave the screen. Down, it lies in
    // the water just ahead of the board, or - rider on foot - parked on the
    // sand / in the shallows at the edge of the window.
    const fullLines = KITE_LINE_LENGTH * SU;
    const lines = clamp(f.kiteLineMax, KB_L * 4, fullLines);
    // Height in 0..1 (only known from the server): longer shadow, a little
    // brighter and smaller the higher the kite flies.
    const height = placed ? Math.sin(deg2rad(kite.elevation)) : 0;
    const size = clamp(lines / fullLines, KITE_MIN_SCALE, 1) * (1 - 0.3 * height * height * air);
    const wobble = Math.sin((f.phase / 2.4) * 0.75 + kite.seed) * power;
    const up = placed
      ? kiteOffset(windDeg, 0, lines, wobble * KITE_JITTER, this.kitePos, kite.angle, kite.elevation)
      : kiteOffset(windDeg, 0, lines * (0.88 + 0.12 * power), wobble, this.kitePos);
    // Placed by the server the kite stays at the end of its lines, also in the
    // water (where it fell, brought down to the surface there). Older servers:
    // down, it lies just ahead of the board, or parked on the sand.
    let downX = KB_L + 8 + 18 * size;
    let downY = L * 4 * size;
    if (walking) {
      const parkedAt = kiteOffset(windDeg, 0, lines * 0.9, 0, this.kiteParked, L * 85);
      downX = parkedAt.x;
      downY = parkedAt.y;
    }
    const kx = placed ? up.x : downX + (up.x - downX) * air;
    const ky = placed ? up.y : downY + (up.y - downY) * air;
    const dist = Math.hypot(kx, ky);
    const ux = dist > 1 ? kx / dist : Math.cos(f.windAngleLocal);
    const uy = dist > 1 ? ky / dist : Math.sin(f.windAngleLocal);
    const vx = -uy; // rider's right, facing the kite
    const vy = ux;

    // Canopy: flying, oriented by the server's azimuth / elevation / heading
    // (older servers: from where it is, a typical elevation, heading up);
    // lying flat with its leading edge toward the rider once down.
    // The size: the drawn kite is the 9 m2 reference; the span grows with the square root of the area.
    const gear = clamp(Math.sqrt((f.gearSize > 0 ? f.gearSize : 9) / 9), 0.5, 1.8);
    this.foilKite = f.gearFoil;
    const radius = KITE_ARC_R * size * gear;
    const chord = KITE_CHORD * size * gear;
    const planAz = signedAngleDelta(windDeg, Math.atan2(ky, kx) * RAD2DEG);
    const pts = this.canopy;
    kiteCanopyPoints(
      pts, kx, ky, f.windAngleLocal,
      placed ? kite.angle : planAz,
      placed ? kite.elevation : KITE_DEFAULT_ELEV_DEG,
      placed ? parkedKiteHeading(kite.angle, kite.elevation) : 0,
      radius, KITE_ARC_HALF, chord,
      placed && kite.headingKnown ? kite.nose : undefined,
    );
    if (air < 0.999) {
      const flat = kiteCanopyPoints(this.canopyFlat, kx, ky, f.windAngleLocal, planAz, 90, 0, radius, KITE_ARC_HALF, chord);
      for (let k = 0; k < pts.length; k++) {
        pts[k] = flat[k] + (pts[k] - flat[k]) * air;
      }
    }

    // Shadow of the flying kite on the water, further off the higher it flies.
    if (air > 0.05 && !packed) {
      const off = placed ? (4 + 0.16 * lines * height) * air : (6 + 16 * air) * size;
      canopyPath(ctx, pts, f.shadowX * off, f.shadowY * off);
      ctx.fillStyle = 'rgba(3, 12, 22, 0.16)';
      ctx.save();
      ctx.globalAlpha = air;
      ctx.fill();
      ctx.restore();
    }
    // Planing spray, or a rail spray when the board is hard on its edge.
    const edgeSpray = clamp((f.edge - 0.5) * 2, 0, 1) * 0.7;
    const spray = Math.max(f.planing ? 1 : 0, edgeSpray);
    if (spray > 0 && !down && !swimming && !f.airborne) {
      drawSpray(ctx, -KB_L * 0.2, KB_B, 9, L, f.phase, spray);
    }
    // Board: ridden (foreshortened by pitch in the air), or carried on its
    // rail under the arm.
    const footSide = -L; // a rider on foot stands on the windward side
    if (carrying) {
      ctx.save();
      ctx.translate(0, footSide * 0.5);
      ctx.scale(1, 0.4);
      this.drawKiteBoardShape(ctx, this.kiteBoard, f);
      ctx.restore();
    } else {
      const pitchK = this.pitchScale(f);
      if (pitchK < 0.999) {
        ctx.save();
        ctx.scale(pitchK, 1);
        this.drawKiteBoardShape(ctx, this.kiteBoard, f);
        ctx.restore();
      } else {
        this.drawKiteBoardShape(ctx, this.kiteBoard, f);
      }
    }

    // Rider: leaning back against the pull (away from the kite; hardly at all
    // with the kite overhead, where the lines pull up), swimming, or on foot
    // beside / carrying the board.
    const pull = clamp(dist / Math.max(lines, 1), 0, 1);
    const lean = (0.8 + 1.4 * power) * (0.3 + 0.7 * pull);
    let rx: number;
    let ry: number;
    if (swimming) {
      rx = -2;
      ry = -L * (KB_B + 2.4);
    } else if (walking) {
      const at = riderOnFootPos(this.riderPos, KB_B, footSide, carrying, f.phase);
      rx = at.x;
      ry = at.y;
    } else {
      rx = -ux * lean;
      ry = -uy * lean;
    }
    const riding = !swimming && !walking;
    // Control bar between the rider and the kite, across the lines, tilted by
    // the steering (the pulled end comes in toward the rider).
    const steer = riding ? clamp(f.kiteSteer, -1, 1) : 0;
    const barOut = riding ? 1.3 + 1.3 * pull : 1.4;
    const bcx = rx + ux * barOut;
    const bcy = ry + uy * barOut;
    const barW = riding ? 2.1 : 0.8;
    const blx = bcx - vx * barW + ux * steer * 0.9;
    const bly = bcy - vy * barW + uy * steer * 0.9;
    const brx = bcx + vx * barW - ux * steer * 0.9;
    const bry = bcy + vy * barW - uy * steer * 0.9;
    const tip = 2 * KITE_SEGMENTS;

    // Lines (bar left end -> left wingtip, right -> right): taut in the air,
    // slack and curling on the water; with the bar tilted the pulled back line
    // runs a little tighter and the other one eases.
    const hair = Math.max(0.3, 0.75 / Math.max(f.scale, 0.05));
    const sag = (1 - air) * 9 * size;
    const steerSlack = Math.max(0, Math.abs(steer) - 0.3) * 4 * size;
    ctx.strokeStyle = 'rgba(22, 26, 32, 0.7)';
    if (riding && air > 0.6) {
      // Front (power) lines from the bar's middle to the bridle under the leading edge.
      ctx.lineWidth = hair * 0.8;
      // A foil kite hangs on a bridle of many lines.
      for (const i of this.foilKite ? KITE_FOIL_FRONT_LINES : KITE_FRONT_LINES) {
        line(ctx, bcx, bcy, pts[2 * i], pts[2 * i + 1]);
      }
    }
    for (let k = 0; k < (packed ? 0 : 2); k++) {
      const right = k === 1;
      const x0 = right ? brx : blx;
      const y0 = right ? bry : bly;
      const x1 = right ? pts[tip] : pts[0];
      const y1 = right ? pts[tip + 1] : pts[1];
      const pulled = steerSlack > 0 && (steer > 0) === right;
      const slack = sag + (steerSlack > 0 && !pulled ? steerSlack : 0);
      ctx.lineWidth = pulled ? hair * 1.6 : hair;
      ctx.beginPath();
      ctx.moveTo(x0, y0);
      if (slack > 0.2) {
        const wob = 1 + 0.3 * Math.sin(f.phase * 0.8 + k * 2);
        ctx.quadraticCurveTo((x0 + x1) / 2 + vx * L * slack * wob, (y0 + y1) / 2 + vy * L * slack * wob, x1, y1);
      } else {
        ctx.lineTo(x1, y1);
      }
      ctx.stroke();
    }

    if (swimming) {
      drawSwimmer(ctx, rx, ry, f.phase);
    } else if (walking) {
      drawRiderOnFoot(ctx, rx, ry, footSide, carrying, f.ashore, f.phase);
    } else {
      // Arms to the bar ends, the bar, then the rider.
      ctx.save();
      ctx.lineCap = 'round';
      ctx.strokeStyle = RIDER_SUIT;
      ctx.lineWidth = 0.6;
      const lFirst = blx >= brx;
      line(ctx, rx + 1.1, ry, lFirst ? blx : brx, lFirst ? bly : bry);
      line(ctx, rx - 1.1, ry, lFirst ? brx : blx, lFirst ? bry : bly);
      ctx.strokeStyle = '#20252b';
      ctx.lineWidth = 0.8;
      line(ctx, blx, bly, brx, bry);
      ctx.restore();
      drawRider(ctx, rx, ry);
    }

    if (!packed) {
      this.drawLeiKite(ctx, pts, boardDesign(f.key, 'kite'), size, placed ? height * air : 0, air, f.phase, f.scale);
    }
  }

  /**
   * LEI kite from the projected canopy, printed like a production kite with
   * the rider's design (board-designs: palette round the identity colour,
   * colour blocking, fades, wingtip panels), a scalloped trailing edge,
   * inflated strut tubes running back over it and a fat leading-edge tube
   * (thickest in the middle) with a sheen; waterlogged and rippled once down.
   * `scale`: screen px per sprite unit.
   */
  private drawLeiKite(
    ctx: CanvasRenderingContext2D,
    pts: Float32Array,
    design: BoardDesign,
    size: number,
    light: number,
    air: number,
    phase: number,
    scale: number,
  ): void {
    const te = 2 * (KITE_SEGMENTS + 1);
    canopyPath(ctx, pts, 0, 0);
    ctx.fillStyle = design.colors[0];
    ctx.fill();
    // Everything painted on the canopy stays inside its (scalloped) outline.
    ctx.save();
    ctx.clip();
    drawCanopyDesign(ctx, design, pts, KITE_SEGMENTS, KITE_DESIGN_BAYS, scale);
    // Higher kites catch more light.
    canopyPath(ctx, pts, 0, 0);
    ctx.globalAlpha = 0.1 + 0.2 * light;
    ctx.fillStyle = '#ffffff';
    ctx.fill();
    ctx.globalAlpha = 1;
    if (air < 0.95 && !this.onIce) {
      ctx.globalAlpha = 0.45 * (1 - air);
      ctx.fillStyle = WATER_TINT;
      ctx.fill();
    }
    ctx.restore();
    canopyPath(ctx, pts, 0, 0);
    ctx.strokeStyle = 'rgba(0, 0, 0, 0.35)';
    ctx.lineWidth = 0.4;
    ctx.stroke();

    ctx.save();
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';
    // Struts: from the leading edge back across the canopy.
    ctx.strokeStyle = design.tube;
    ctx.lineWidth = Math.max(0.5, 0.9 * size);
    if (this.foilKite) {
      // Ram-air kite: a rib between every pair of cells, a thin open leading edge, no tube.
      ctx.lineWidth = Math.max(0.3, 0.45 * size);
      ctx.strokeStyle = 'rgba(0, 0, 0, 0.4)';
      for (let i = 1; i < KITE_SEGMENTS; i++) {
        const x0 = pts[2 * i];
        const y0 = pts[2 * i + 1];
        line(ctx, x0, y0, pts[te + 2 * i], pts[te + 2 * i + 1]);
      }
      ctx.lineWidth = Math.max(0.5, 1.0 * size);
      ctx.strokeStyle = design.tube;
      line(ctx, pts[0], pts[1], pts[2 * KITE_SEGMENTS], pts[2 * KITE_SEGMENTS + 1]);
    }
    for (const i of this.foilKite ? [] : KITE_STRUTS) {
      const x0 = pts[2 * i];
      const y0 = pts[2 * i + 1];
      line(ctx, x0, y0, x0 + (pts[te + 2 * i] - x0) * 0.92, y0 + (pts[te + 2 * i + 1] - y0) * 0.92);
    }
    // Leading-edge tube: fat in the middle, tapering to the wingtips.
    for (let i = 0; i < (this.foilKite ? 0 : KITE_SEGMENTS); i++) {
      const t = Math.abs((2 * i + 1) / KITE_SEGMENTS - 1);
      ctx.lineWidth = Math.max(0.9, 2.6 * size) * (1 - 0.6 * Math.pow(t, 1.6));
      line(ctx, pts[2 * i], pts[2 * i + 1], pts[2 * i + 2], pts[2 * i + 3]);
    }
    ctx.beginPath();
    for (let i = 1; i < KITE_SEGMENTS; i++) {
      if (i === 1) {
        ctx.moveTo(pts[2], pts[3]);
      } else {
        ctx.lineTo(pts[2 * i], pts[2 * i + 1]);
      }
    }
    ctx.lineWidth = Math.max(0.3, 0.55 * size);
    ctx.strokeStyle = 'rgba(255, 255, 255, 0.35)';
    ctx.stroke();
    ctx.restore();

    if (air < 0.5 && !this.onIce) {
      // Kite lying in the water: a ring of ripples along its span.
      const tip = 2 * KITE_SEGMENTS;
      const mid = KITE_SEGMENTS; // x index of the middle LE sample
      const tx = pts[tip] - pts[0];
      const ty = pts[tip + 1] - pts[1];
      const cx = (pts[0] + pts[tip] + 2 * pts[mid] + pts[te + mid]) / 5;
      const cy = (pts[1] + pts[tip + 1] + 2 * pts[mid + 1] + pts[te + mid + 1]) / 5;
      const chordLen = Math.hypot(pts[te + mid] - pts[mid], pts[te + mid + 1] - pts[mid + 1]);
      drawRipple(ctx, cx, cy, Math.hypot(tx, ty) * 0.58, chordLen * 1.2 + 3 * size, phase, Math.atan2(ty, tx));
    }
  }

  /**
   * Follows the server's kite azimuth (shortest way round) and elevation
   * between snapshots. Returns false when the server sends no `kiteAngle`
   * (older servers): the kite is then placed from the course instead.
   */
  private trackKite(kite: BoardState, f: VesselFrame2D): boolean {
    if (!Number.isFinite(f.kiteAngle)) {
      kite.tracked = false;
      kite.headingKnown = false;
      return false;
    }
    const angle = signedAngleDelta(0, f.kiteAngle);
    const elevation = Number.isFinite(f.kiteElevation)
      ? clamp(f.kiteElevation, 0, 90)
      : estimateKiteElevationDeg(angle, f.kiteZenith ? 1 : 0);
    // Leading edge, from the server's heading in the kite's own frame at the
    // server's spot (see kiteNoseVector), eased as a vector.
    if (Number.isFinite(f.kiteHeading)) {
      const target = kiteNoseVector(angle, elevation, f.kiteHeading, this.noseTarget);
      const n = kite.nose;
      if (kite.headingKnown) {
        const k = smoothingFactor(KITE_NOSE_RATE, f.dt);
        n.d += (target.d - n.d) * k;
        n.r += (target.r - n.r) * k;
        n.u += (target.u - n.u) * k;
        const len = Math.hypot(n.d, n.r, n.u);
        if (len < 1e-6) {
          n.d = target.d;
          n.r = target.r;
          n.u = target.u;
        } else {
          n.d /= len;
          n.r /= len;
          n.u /= len;
        }
      } else {
        n.d = target.d;
        n.r = target.r;
        n.u = target.u;
        kite.headingKnown = true;
      }
    } else {
      kite.headingKnown = false;
    }
    // The direction to the kite is eased on the sphere (not the two angles),
    // so it glides straight over the zenith instead of swinging round it.
    const ce = Math.cos(deg2rad(elevation));
    const tD = ce * Math.cos(deg2rad(angle));
    const tR = ce * Math.sin(deg2rad(angle));
    const tU = Math.sin(deg2rad(elevation));
    if (!kite.tracked) {
      kite.dirD = tD;
      kite.dirR = tR;
      kite.dirU = tU;
      kite.angle = angle;
      kite.elevation = elevation;
      kite.tracked = true;
      return true;
    }
    const k = smoothingFactor(KITE_TRACK_RATE, f.dt);
    let dD = kite.dirD + (tD - kite.dirD) * k;
    let dR = kite.dirR + (tR - kite.dirR) * k;
    let dU = kite.dirU + (tU - kite.dirU) * k;
    const len = Math.hypot(dD, dR, dU);
    if (len < 1e-6) {
      dD = tD;
      dR = tR;
      dU = tU;
    } else {
      dD /= len;
      dR /= len;
      dU /= len;
    }
    kite.dirD = dD;
    kite.dirR = dR;
    kite.dirU = dU;
    kite.elevation = Math.asin(clamp(dU, 0, 1)) * RAD2DEG;
    if (Math.hypot(dD, dR) > 1e-3) {
      kite.angle = Math.atan2(dR, dD) * RAD2DEG;
    }
    return true;
  }

  private drawKiteBoardShape(ctx: CanvasRenderingContext2D, board: Path2D, f: VesselFrame2D): void {
    const hl = KB_L;
    const hb = KB_B;
    if (this.onIce) {
      drawSkateBlades(ctx, hb, -hl * 0.8, hl * 0.8);
    }
    ctx.fillStyle = '#f2f4f6';
    ctx.fill(board);
    // Identity-coloured stripe across the middle.
    ctx.fillStyle = f.color.flag;
    ctx.fillRect(-hl * 0.18, -hb * 0.84, hl * 0.36, hb * 1.68);
    ctx.strokeStyle = 'rgba(30, 36, 44, 0.7)';
    ctx.lineWidth = 0.5;
    ctx.stroke(board);
    // Foot pads with straps at both tips (twin-tip).
    for (let side = -1; side <= 1; side += 2) {
      const px = side * hl * 0.56;
      ctx.fillStyle = '#2d3238';
      roundRectPath(ctx, px - 1.5, -hb * 0.62, 3, hb * 1.24, 0.8);
      ctx.fill();
      ctx.strokeStyle = '#10141a';
      ctx.lineWidth = 0.8;
      line(ctx, px, -hb * 0.7, px, hb * 0.7);
    }
    if (f.isPlayer) {
      drawPlayerMark(ctx, hl * 0.86, 0.8);
    }
  }
}

/** Windsurf sail outline (a new current path): luff up the mast, roached leech to the clew, bellied foot back. */
function sailOutline(ctx: CanvasRenderingContext2D, r: RigPose2D, lcx: number, lcy: number, fcx: number, fcy: number): void {
  ctx.beginPath();
  ctx.moveTo(r.footX, r.footY);
  ctx.lineTo(r.tipX, r.tipY);
  ctx.quadraticCurveTo(lcx, lcy, r.clewX, r.clewY);
  ctx.quadraticCurveTo(fcx, fcy, r.footX, r.footY);
  ctx.closePath();
}

/** Centre of the wishbone tubes' control points: a little ahead of mid-boom (widest forward). */
function wishboneCtrlX(r: RigPose2D): number {
  return (r.boomX + r.clewX) / 2 - r.bx * WS_BOOM_LEN * 0.1;
}

function wishboneCtrlY(r: RigPose2D): number {
  return (r.boomY + r.clewY) / 2 - r.by * WS_BOOM_LEN * 0.1;
}

// ---- cached outlines ---------------------------------------------------------------

/** Schooner hull outline; kx / ky < 1 give the deck inset inside the bulwark. */
function schoonerHullPath(kx: number, ky: number): Path2D {
  const p = new Path2D();
  const hl = SCH_L * kx;
  const hb = SCH_B * ky;
  const bow = SCH_BOW * kx;
  const stern = SCH_STERN * kx;
  p.moveTo(bow, 0);
  p.bezierCurveTo(bow - hl * 0.22, -hb * 0.7, hl * 0.35, -hb, 0, -hb);
  p.bezierCurveTo(-hl * 0.45, -hb, -hl * 0.76, -hb * 0.92, stern, -hb * 0.62);
  p.quadraticCurveTo(stern - hl * 0.035, 0, stern, hb * 0.62);
  p.bezierCurveTo(-hl * 0.76, hb * 0.92, -hl * 0.45, hb, 0, hb);
  p.bezierCurveTo(hl * 0.35, hb, bow - hl * 0.22, hb * 0.7, bow, 0);
  p.closePath();
  return p;
}

/** Omega: fine bow, full sections and a wide flat transom. */
function omegaHullPath(): Path2D {
  const p = new Path2D();
  const hl = OM_L;
  const hb = OM_B;
  p.moveTo(OM_BOW, 0);
  p.bezierCurveTo(OM_BOW - hl * 0.28, -hb * 0.78, hl * 0.3, -hb, -hl * 0.1, -hb);
  p.bezierCurveTo(-hl * 0.45, -hb, -hl * 0.72, -hb * 0.94, OM_STERN, -hb * 0.8);
  p.lineTo(OM_STERN, hb * 0.8);
  p.bezierCurveTo(-hl * 0.72, hb * 0.94, -hl * 0.45, hb, -hl * 0.1, hb);
  p.bezierCurveTo(hl * 0.3, hb, OM_BOW - hl * 0.28, hb * 0.78, OM_BOW, 0);
  p.closePath();
  return p;
}

/** Omega's open cockpit, aft of the foredeck. */
function omegaCockpitPath(): Path2D {
  const p = new Path2D();
  const hl = OM_L;
  const hb = OM_B;
  const aft = OM_STERN + 1.2;
  p.moveTo(hl * 0.3, -hb * 0.6);
  p.quadraticCurveTo(hl * 0.38, 0, hl * 0.3, hb * 0.6);
  p.bezierCurveTo(-hl * 0.2, hb * 0.78, -hl * 0.6, hb * 0.74, aft, hb * 0.64);
  p.lineTo(aft, -hb * 0.64);
  p.bezierCurveTo(-hl * 0.6, -hb * 0.74, -hl * 0.2, -hb * 0.78, hl * 0.3, -hb * 0.6);
  p.closePath();
  return p;
}

/** Windsurf board: pointed nose, widest just aft of the middle, rounded tail. */
function windsurfBoardPath(): Path2D {
  const p = new Path2D();
  const hl = WS_L;
  const hb = WS_B;
  p.moveTo(hl, 0);
  p.bezierCurveTo(hl * 0.8, -hb * 0.55, hl * 0.35, -hb, -hl * 0.15, -hb);
  p.bezierCurveTo(-hl * 0.6, -hb, -hl * 0.95, -hb * 0.7, -hl, -hb * 0.35);
  p.quadraticCurveTo(-hl * 1.03, 0, -hl, hb * 0.35);
  p.bezierCurveTo(-hl * 0.95, hb * 0.7, -hl * 0.6, hb, -hl * 0.15, hb);
  p.bezierCurveTo(hl * 0.35, hb, hl * 0.8, hb * 0.55, hl, 0);
  p.closePath();
  return p;
}

/** Twin-tip kiteboard: identical rounded tips, slightly waisted rails. */
function kiteBoardPath(): Path2D {
  const p = new Path2D();
  const hl = KB_L;
  const hb = KB_B;
  p.moveTo(hl, -hb * 0.5);
  p.bezierCurveTo(hl, -hb * 0.9, hl * 0.78, -hb, hl * 0.45, -hb);
  p.quadraticCurveTo(0, -hb * 0.86, -hl * 0.45, -hb);
  p.bezierCurveTo(-hl * 0.78, -hb, -hl, -hb * 0.9, -hl, -hb * 0.5);
  p.lineTo(-hl, hb * 0.5);
  p.bezierCurveTo(-hl, hb * 0.9, -hl * 0.78, hb, -hl * 0.45, hb);
  p.quadraticCurveTo(0, hb * 0.86, hl * 0.45, hb);
  p.bezierCurveTo(hl * 0.78, hb, hl, hb * 0.9, hl, hb * 0.5);
  p.closePath();
  return p;
}

/** Jet ski: pointed bow, full sections aft of the middle, a square stern; kx / ky < 1 give the top deck inside the rail. */
function jetSkiHullPath(kx: number, ky: number): Path2D {
  const p = new Path2D();
  const hl = JS_L * kx;
  const hb = JS_B * ky;
  const stern = JS_STERN * kx;
  p.moveTo(hl, 0);
  p.bezierCurveTo(hl * 0.72, -hb * 0.5, hl * 0.42, -hb, -hl * 0.05, -hb);
  p.bezierCurveTo(-hl * 0.5, -hb, -hl * 0.8, -hb * 0.96, stern, -hb * 0.84);
  p.lineTo(stern, hb * 0.84);
  p.bezierCurveTo(-hl * 0.8, hb * 0.96, -hl * 0.5, hb, -hl * 0.05, hb);
  p.bezierCurveTo(hl * 0.42, hb, hl * 0.72, hb * 0.5, hl, 0);
  p.closePath();
  return p;
}

/**
 * Canopy outline from projected points, offset by (ox, oy): out along the
 * leading edge, square across the wingtip, back along the trailing edge, which
 * is cut back in a shallow scallop between each pair of struts.
 */
function canopyPath(ctx: CanvasRenderingContext2D, pts: Float32Array, ox: number, oy: number): void {
  const te = 2 * (KITE_SEGMENTS + 1);
  ctx.beginPath();
  for (let i = 0; i <= KITE_SEGMENTS; i++) {
    if (i === 0) {
      ctx.moveTo(pts[0] + ox, pts[1] + oy);
    } else {
      ctx.lineTo(pts[2 * i] + ox, pts[2 * i + 1] + oy);
    }
  }
  ctx.lineTo(pts[te + 2 * KITE_SEGMENTS] + ox, pts[te + 2 * KITE_SEGMENTS + 1] + oy);
  // Struts (and the wingtips) sit on every other sample: the sample between is the scallop's control point.
  for (let i = KITE_SEGMENTS - 1; i > 0; i -= 2) {
    const cx = pts[te + 2 * i] + (pts[2 * i] - pts[te + 2 * i]) * KITE_SCALLOP;
    const cy = pts[te + 2 * i + 1] + (pts[2 * i + 1] - pts[te + 2 * i + 1]) * KITE_SCALLOP;
    ctx.quadraticCurveTo(cx + ox, cy + oy, pts[te + 2 * i - 2] + ox, pts[te + 2 * i - 1] + oy);
  }
  ctx.closePath();
}

/**
 * Where a board rider on foot stands (board frame): beside the board on
 * `side`, or close in carrying it under the arm, with a small walking sway.
 */
function riderOnFootPos(out: Pt, halfBeam: number, side: number, carrying: boolean, phase: number): Pt {
  if (carrying) {
    out.x = Math.sin(phase * 5) * 0.25;
    out.y = side * (halfBeam * 0.4 + 1.7);
  } else {
    out.x = -1;
    out.y = side * (halfBeam + 2.3);
  }
  return out;
}

/** A board rider on foot: wading (ripples round the legs) or walking with the board under the arm. */
function drawRiderOnFoot(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  side: number,
  carrying: boolean,
  ashore: boolean,
  phase: number,
): void {
  if (!ashore) {
    drawRipple(ctx, x, y, 2.4, 2.4, phase);
  }
  if (carrying) {
    // Arm over the board's rail.
    ctx.save();
    ctx.lineCap = 'round';
    ctx.strokeStyle = RIDER_SUIT;
    ctx.lineWidth = 0.7;
    line(ctx, x + 0.4, y - side * 0.6, x + 0.6, side * 0.4);
    ctx.restore();
  }
  drawRider(ctx, x, y);
}

/**
 * A surfer seen from above (local frame, bow toward +x): the board with a
 * stringer and the identity colour on the nose; prone and paddling, the rider
 * lies along it with an arm stroking each side; popped up, he stands across it
 * in a surf stance (crouching into turns); wiped out, the board floats loose
 * with the surfer in the water beside it. The foil board shows its wing and a
 * shadow while it flies.
 */
export function drawSurfer2D(ctx: CanvasRenderingContext2D, f: VesselFrame2D): void {
  const foil = f.vessel === 'foilsurfing';
  const hl = foil ? FOIL_L : SURF_L;
  const hb = foil ? FOIL_B : SURF_B;
  const state: SurfState = f.sunk ? 'wipeout' : f.surf ?? 'paddle';
  const lift = foil && state === 'riding' ? clamp(f.foilLift, 0, 1) : 0;
  const rudder = Number.isFinite(f.rudder) ? clamp(f.rudder, -1, 1) : 0;
  const speed = Number.isFinite(f.speed) ? f.speed : 0;
  if (state === 'wipeout') {
    drawSwimmer(ctx, -hl * 0.3, hb * 3.2, f.phase);
    ctx.save();
    ctx.translate(hl * 0.25, -hb * 1.4);
    ctx.rotate(0.35);
  }
  if (lift > 0.05) {
    // The flying board throws a shadow on the water below it.
    ctx.fillStyle = 'rgba(0, 20, 30, 0.22)';
    ctx.beginPath();
    ctx.ellipse(hl * 0.05, hb * 0.6, hl * 0.95, hb * 0.9, 0, 0, TAU);
    ctx.fill();
  } else if (state === 'riding' && speed > 1.2) {
    drawSpray(ctx, -hl * 0.5, hb * 0.9, 4, rudder >= 0 ? 1 : -1, f.phase, clamp(speed / 5, 0.2, 0.8));
  }
  // The board: a pointed oval.
  ctx.fillStyle = foil ? '#e8f0f4' : '#f4efe2';
  ctx.beginPath();
  ctx.moveTo(hl, 0);
  ctx.quadraticCurveTo(hl * 0.55, hb * 1.05, -hl * 0.6, hb);
  ctx.quadraticCurveTo(-hl * 1.02, hb * 0.8, -hl * 1.02, 0);
  ctx.quadraticCurveTo(-hl * 1.02, -hb * 0.8, -hl * 0.6, -hb);
  ctx.quadraticCurveTo(hl * 0.55, -hb * 1.05, hl, 0);
  ctx.fill();
  ctx.strokeStyle = '#1c2228';
  ctx.lineWidth = 0.5;
  ctx.stroke();
  ctx.strokeStyle = 'rgba(40, 50, 60, 0.45)';
  ctx.lineWidth = 0.35;
  line(ctx, -hl * 0.85, 0, hl * 0.85, 0);
  ctx.fillStyle = f.color.flag;
  ctx.beginPath();
  ctx.moveTo(hl, 0);
  ctx.quadraticCurveTo(hl * 0.8, hb * 0.6, hl * 0.52, hb * 0.78);
  ctx.lineTo(hl * 0.52, -hb * 0.78);
  ctx.quadraticCurveTo(hl * 0.8, -hb * 0.6, hl, 0);
  ctx.fill();
  if (foil && lift > 0.05) {
    // The wing under the board, a thin bar across it.
    ctx.fillStyle = 'rgba(30, 40, 50, 0.7)';
    ctx.fillRect(hl * 0.1, -hb * 2.6, hl * 0.16, hb * 5.2);
  }
  if (state === 'paddle') {
    // Prone: head up, arms stroking alternately.
    const stroke = Math.sin(f.phase * 7 * clamp(speed / 1.2, 0.2, 1));
    ctx.fillStyle = RIDER_SUIT;
    ctx.beginPath();
    ctx.ellipse(-hl * 0.1, 0, hl * 0.42, hb * 0.5, 0, 0, TAU);
    ctx.fill();
    ctx.strokeStyle = RIDER_SUIT;
    ctx.lineWidth = 0.55;
    line(ctx, hl * 0.18, hb * 0.35, hl * 0.4 + stroke * 0.6, hb * 1.3);
    line(ctx, hl * 0.18, -hb * 0.35, hl * 0.4 - stroke * 0.6, -hb * 1.3);
    ctx.fillStyle = RIDER_HEAD;
    disc(ctx, hl * 0.3, 0, 0.9);
  } else if (state === 'riding') {
    // Standing across the board, crouching into the turn: wider and lower on the inside rail.
    const crouch = clamp(Math.abs(rudder), 0, 1);
    ctx.fillStyle = RIDER_SUIT;
    ctx.beginPath();
    ctx.ellipse(-hl * 0.05, rudder * hb * 0.3, 1.0 + crouch * 0.4, hb * 0.95 + crouch * 0.5, 0, 0, TAU);
    ctx.fill();
    ctx.strokeStyle = RIDER_SUIT;
    ctx.lineWidth = 0.5;
    line(ctx, -hl * 0.05, hb * 0.6, hl * 0.12, hb * (1.5 + crouch * 0.4));
    line(ctx, -hl * 0.05, -hb * 0.6, -hl * 0.18, -hb * (1.5 + crouch * 0.4));
    ctx.fillStyle = RIDER_HEAD;
    disc(ctx, -hl * 0.05, rudder * hb * 0.3, 0.85);
  }
  if (state === 'wipeout') {
    ctx.restore();
  }
  if (f.isPlayer) {
    drawPlayerMark(ctx, hl * 0.95, 0.9);
  }
}
