import * as THREE from 'three';
import { ForesailKind, LandingKind, VesselClass } from '../../../../store/simulation/simulation.models';
import { VESSELS } from '../../vessels/vessel-catalog';
import { BOAT_SCALE } from './scene-types';

/** The yacht's hull length in model units (bow 1.42 .. stern -1.2). */
export const SLOOP_MODEL_LENGTH = 2.62;

/**
 * Hull length of a vessel class in model units. The yacht keeps its model;
 * every other class is sized relative to it by the catalogue lengths, so the
 * 3D proportions between classes match the 2D view and the hit radii.
 */
export function vesselModelLength(vessel: VesselClass): number {
  return (SLOOP_MODEL_LENGTH * VESSELS[vessel].length) / VESSELS.sloop.length;
}

/** Hull length of a vessel class in world units. */
export function vesselWorldLength(vessel: VesselClass): number {
  return vesselModelLength(vessel) * BOAT_SCALE;
}

/**
 * The player's view per class. Chase-camera distance factor and look height
 * (world units): the yacht keeps the original view; small boards and the jet
 * ski are framed closer and lower, the kite a little higher so its canopy
 * stays in the picture (the camera backs off by itself while the kite flies).
 * `wake`: the player's wake (Kelvin V and bow wave) relative to what the hull
 * length alone gives — the jet ski's powered deep-V throws one like a boat
 * half again its size (which also puts the wake's stern and bow points at its
 * own stern and bow). The big hulls are framed from far enough back to see
 * the whole boat with its rig: the trimaran's mast stands 35 m tall. The
 * motor yacht's planing hull throws a wake well beyond its size.
 */
export const VESSEL_FRAMING: Readonly<Record<VesselClass, { radius: number; look: number; wake: number }>> = {
  sloop: { radius: 1, look: 1.45, wake: 1 },
  schooner: { radius: 1.22, look: 1.75, wake: 1 },
  omega: { radius: 0.86, look: 1.15, wake: 1 },
  windsurf: { radius: 0.74, look: 0.95, wake: 1 },
  kite: { radius: 0.86, look: 1.15, wake: 1 },
  jetski: { radius: 0.74, look: 0.9, wake: 1.5 },
  catamaran: { radius: 0.92, look: 1.25, wake: 1 },
  luxcat: { radius: 1.5, look: 2.2, wake: 1 },
  trimaran: { radius: 3.3, look: 3.5, wake: 0.85 },
  motoryacht: { radius: 1.6, look: 1.25, wake: 1.4 },
  // Ice craft (no wake on the ice: the scene draws none in winter).
  iceboat_dn: { radius: 0.95, look: 1.05, wake: 1 },
  iceboat_duo: { radius: 1.05, look: 1.3, wake: 1 },
  iceboat_classic: { radius: 1.45, look: 2.0, wake: 1 },
  ice_windsurf: { radius: 0.74, look: 0.95, wake: 1 },
  ice_kite: { radius: 0.86, look: 1.15, wake: 1 },
  // Aircraft: framed from further back (rotor, wingspan, a wing or an envelope overhead);
  // the camera rides up with them (scene-3d).
  helicopter: { radius: 1.45, look: 0.9, wake: 1 },
  floatplane: { radius: 1.6, look: 0.8, wake: 1 },
  paraglider: { radius: 1.35, look: 1.15, wake: 1 },
  paramotor: { radius: 1.4, look: 1.15, wake: 1 },
  balloon: { radius: 2.6, look: 2.4, wake: 1 },
  surfing: { radius: 0.6, look: 0.8, wake: 0.8 },
  foilsurfing: { radius: 0.62, look: 0.8, wake: 0.7 },
  // Foiling craft: framed like their siblings, a little higher (they fly over the water).
  windfoil: { radius: 0.8, look: 1.05, wake: 1 },
  kitefoil: { radius: 0.9, look: 1.25, wake: 1 },
  wingfoil: { radius: 0.8, look: 1.05, wake: 1 },
  moth: { radius: 0.9, look: 1.2, wake: 1 },
  foilcat: { radius: 1.0, look: 1.4, wake: 1 },
  foiltri: { radius: 3.4, look: 3.8, wake: 0.85 },
};

/** Sail / spar state for one frame, already resolved from helm or snapshot. */
export interface RigParams {
  mainDeploy: number;
  mainSheet: number;
  jibDeploy: number;
  jibSheet: number;
  mainLuff: boolean;
  jibLuff: boolean;
  /** Side the jib is sheeted to (+1 / -1). */
  jibSide: number;
  /** The big headsail set beside the jib (genoa, code zero, gennaker, spinnaker), null = none. */
  extraKind: ForesailKind | null;
  /** How far it is hoisted (0..1), its sheet (0 eased .. 1 hard in) and whether it flogs. */
  extraDeploy: number;
  extraSheet: number;
  extraLuff: boolean;
  /** Kite: riding switch (toeside, back to the kite) instead of heelside. */
  switchStance: boolean;
  /** Kite / sail size in m2 (0 = unknown: the reference rig) and a ram-air foil kite. */
  gearSize: number;
  gearFoil: boolean;
  /** Leeward side (+1 = starboard / +Z, -1 = port / -Z). */
  lee: number;
  gust: number;
  /** 0.35 close-hauled .. 1.2 dead run: how full the sails are cut. */
  camberScale: number;
  /** Sails down (capsized or sunk). */
  sailsHidden: boolean;
  /** Boom and furler hidden (capsized: the rig lies in the water). */
  sparsHidden: boolean;
  t: number;
  dt: number;
  /** Smoothed heel (rad, + = toward starboard / +Z). */
  heelRad: number;
  /** Direction the wind blows TOWARD, relative to the bow (rad, + toward starboard / +Z). */
  windLocal: number;
  /** The main rig (board sail, kite) is dropped: deploy ~0 or the helm says down. */
  mainDown: boolean;
  anchored: boolean;
  capsized: boolean;
  sunk: boolean;
  /** Server: planing (dinghy / boards) — spray and a longer wake. */
  planing: boolean;
  /** Server: the kite is in the air. */
  kiteUp: boolean;
  /** Server: the board's rig / kite lies in the water (null = not sent: older server). */
  rigDown: boolean | null;
  /** Server: windsurf rake -1..1 (+ = mast toward the tail). */
  rake: number;
  /** Server: kite azimuth off dead downwind (deg, + clockwise from above) and elevation (deg); null = not sent. */
  kiteAngle: number | null;
  kiteElevation: number | null;
  /** Server: kite parked at the zenith. */
  kiteZenith: boolean;
  /** Jumps: in the air, smoothed height above the water (world units), landing verdict after touchdown. */
  airborne: boolean;
  lift: number;
  landing: LandingKind | null;
  /** Kite edge tension / windsurf wave face ahead, 0..1. */
  edge: number;
  ramp: number;
  /** Medium/high: extra effects (landing splash); low keeps just the lift and the blob shadow. */
  richFx: boolean;
  /** Board rider on foot (wading in the shallows, or on the sand when `ashore`), and the speed (world units / s). */
  walking: boolean;
  ashore: boolean;
  speed: number;
  /** On foot with only the board under the arm, the rig / kite packed away (walking to or from the beach). */
  stowed: boolean;
  /** Kite: where the leading edge points on the window seen from behind the rider (deg: 0 up, +90 right, 180 down); null = not sent. */
  kiteHeading: number | null;
  /** Kite: bar tilt -1 (left end pulled) .. +1 (right end pulled). */
  kiteSteer: number;
  /** Keelboat outboard: lowered into the water, running, throttle -1 (astern) .. 1 (ahead), as the jet ski's. */
  engineDown: boolean;
  engineOn: boolean;
  throttle: number;
  /** Helm -1 (port) .. +1 (starboard): the jet ski's handlebars and nozzle. */
  rudder: number;
  /** Night: navigation lights on (0..1, from the environment). */
  lamps: number;
  /** Where the camera stands seen from the boat: bearing off the bow (rad, + toward starboard / +Z), for the light sectors. */
  viewBearing: number;
  /** Aircraft: rotor / engine / burner power 0..1, the paraglider wing's inflation 0..1, in the air, sitting on the water. */
  airPower: number;
  airWing: number;
  /** Windfoil / wingfoil: a pump stroke in progress (the rig / wing is pumped). */
  pumping?: boolean;
  /** Wingfoil: the wing's size (m2, 3..7; missing = the 5 m2 one). */
  wingSize?: number;
  airFlying: boolean;
  airAfloat: boolean;
  /** Surfers: paddling, riding or wiped out (null = not sent) and the foil's lift 0..1. */
  surf: 'paddle' | 'riding' | 'wipeout' | null;
  foilLift: number;
}

export function createRigParams(): RigParams {
  return {
    mainDeploy: 0,
    mainSheet: 0,
    jibDeploy: 0,
    jibSheet: 0,
    mainLuff: true,
    jibLuff: true,
    jibSide: 1,
    extraKind: null,
    extraDeploy: 0,
    extraSheet: 0,
    extraLuff: false,
    switchStance: false,
    gearSize: 0,
    gearFoil: false,
    lee: 1,
    gust: 0,
    camberScale: 1,
    sailsHidden: false,
    sparsHidden: false,
    t: 0,
    dt: 1 / 60,
    heelRad: 0,
    windLocal: 0,
    mainDown: true,
    anchored: false,
    capsized: false,
    sunk: false,
    planing: false,
    kiteUp: true,
    rigDown: null,
    rake: 0,
    kiteAngle: null,
    kiteElevation: null,
    kiteZenith: false,
    airborne: false,
    lift: 0,
    landing: null,
    edge: 0,
    ramp: 0,
    richFx: false,
    walking: false,
    ashore: false,
    speed: 0,
    stowed: false,
    kiteHeading: null,
    kiteSteer: 0,
    engineDown: false,
    engineOn: false,
    throttle: 0,
    rudder: 0,
    lamps: 0,
    viewBearing: 0,
    airPower: 0,
    airWing: 0,
    airFlying: false,
    airAfloat: false,
    surf: null,
    foilLift: 0,
  };
}

/** Per-boat moving parts of one vessel class: reshaped every frame, freed on removal. */
export interface VesselDriver {
  update(p: RigParams): void;
  /** Frees only what this boat owns (shared class geometry stays). */
  dispose(): void;
}

/**
 * One boat in the scene. `group` carries the position on the water and the
 * yaw (world units, never heeled: kites and spray live here); `body` carries
 * the heel / sinking attitude and the model scale, and holds the hull and the
 * rig. Everything static is shared with the other boats of the same class; a
 * boat owns only its driver's sails, lines and identity-coloured materials.
 */
export class BoatVisual {
  readonly group = new THREE.Group();
  readonly body = new THREE.Group();
  readonly rig = new THREE.Group();
  hull: THREE.Group;
  cannonPivots: THREE.Object3D[] = [];
  highlighted: boolean;
  /** Smoothed heel (radians) and sinking progress (0 afloat .. 1 sunk). */
  heelRad = 0;
  sink = 0;
  /** Smoothed jump height above the water (world units) and board pitch in the air (rad, + = nose up). */
  lift = 0;
  jumpPitch = 0;
  driver: VesselDriver | null = null;
  /** Navigation lights and the anchor ball (boards have none). */
  lights: VesselDriver | null = null;
  /** Where the navigation lights ride, in the body's model units (null = the body; the jet ski: its pitching deck). */
  lightMount: THREE.Object3D | null = null;
  /** Masthead burgee streaming downwind (boards have none). */
  flag: THREE.Object3D | null = null;
  /** A second point the chase camera keeps in frame (the kite), in the boat frame; active while it flies. */
  readonly focus = new THREE.Vector3();
  focusActive = false;

  constructor(
    readonly vessel: VesselClass,
    hull: THREE.Group,
    highlighted: boolean,
    /** Name label height above the waterline (world units). */
    readonly labelY: number,
    /** Share of the heel the hull itself rolls by (boards stay flatter; the rider and rig lean instead). */
    readonly hullRoll: number,
  ) {
    this.hull = hull;
    this.highlighted = highlighted;
    this.body.scale.setScalar(BOAT_SCALE);
    this.body.add(hull, this.rig);
    this.group.add(this.body);
    this.cannonPivots = collectCannonPivots(hull);
  }

  /** Frees the resources this boat owns (shared hull/rig parts stay). */
  dispose(): void {
    this.driver?.dispose();
    this.driver = null;
    this.lights?.dispose();
    this.lights = null;
  }
}

export function collectCannonPivots(hull: THREE.Object3D): THREE.Object3D[] {
  const pivots: THREE.Object3D[] = [];
  hull.traverse((o) => {
    if (o.name === 'cannonPivot') {
      pivots.push(o);
    }
  });
  return pivots;
}

/** Marks every mesh under `root` as a shadow caster (drawn into the map on medium/high only). */
export function castShadows(root: THREE.Object3D): void {
  root.traverse((o) => {
    if ((o as THREE.Mesh).isMesh && !o.userData['noShadow']) {
      o.castShadow = true;
    }
  });
}
