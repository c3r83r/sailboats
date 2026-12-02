// Board helm (windsurf, kite, the wingfoil's wing): turns keys into the control payload. Boards have
// no rudder, no jib and no anchor:
//  - both: A/D tilt / edge the board (sent as `rudder`), G raise / drop the rig
//    (or relaunch / drop the kite), Space jump;
//  - windsurf: W/S sheet in / out, Q/E rake the rig to the bow / stern (moves
//    the centre of effort: aft luffs up, forward bears away), springs back;
//  - kite: W/S pull the bar in / push it out (power), Q/E pull the left / right
//    end of the bar: the kite turns that way (the faster it flies, the
//    quicker) and flies where its leading edge points; held on, it loops.
//    With the bar level it flies straight on, until it reaches the edge of the
//    wind window, where it parks (leading edge into the wind, wingtip over
//    wingtip). T autopilot (parks it calmly at the edge on the side we travel),
//    Z park it in the zenith.
// Pure functions, no Angular.
import { HelmControlState, LandingKind } from '../../../store/simulation/simulation.models';
import { approach, clamp, deg2rad } from '../shared/sim-math';
import { betaOf, classifyPointOfSail, evaluateSail, optimalSheet, PointOfSail, SailVisualState } from './helm-model';

/** The board's rig: a windsurf rig, a kite, or the wingfoil's hand-held wing (worked like the windsurf rig). */
export type BoardKind = 'windsurf' | 'kite' | 'wing';

/** Must match the server (LakeWorld): kite window edge and power-zone lead. */
export const KITE_EDGE_DEG = 85;
export const KITE_LEAD = 0.4;
export const KITE_RIDE_ELEVATION = 35;
/** Kite pull (server: LakeWorld.kiteWindowPower): parked at the window edge, plus deep in the power zone, at most. */
const KITE_PULL_EDGE = 0.45;
const KITE_PULL_ZONE = 1.1;
const KITE_POWER_MAX = 1.6;

const TILT_RATE = 2.6;
const TILT_RETURN = 3.6;
const SHEET_RATE = 0.9;
const RAKE_RATE = 3.0;
const RAKE_RETURN = 2.4;
// Bar tilt per second: a firm but unhurried pull (the server eases the kite
// into the move on top of this).
const KITE_STEER_RATE = 5;
const KITE_STEER_RETURN = 6;
const BAR_RATE = 1.0;
export const DEFAULT_BAR = 0.6;
/** Window position (fraction of the edge) the kite is redirected to when Q/E are held in the air. */
const REDIRECT_POS = 0.65;

export interface BoardKeys {
  left: boolean;
  right: boolean;
  /** W: sheet in (windsurf) / bar in (kite). */
  powerUp: boolean;
  /** S: sheet out / bar out. */
  powerDown: boolean;
  /** Q: rake to the bow (windsurf) / kite to the left of the window. */
  q: boolean;
  /** E: rake to the stern / kite to the right. */
  e: boolean;
}

export interface BoardContext {
  dt: number;
  headingDeg: number;
  windDirectionDeg: number;
  autoTrim: boolean;
  kind: BoardKind;
  /** Rider on foot (server state): W/S walk, A/D turn on the spot. */
  walking?: boolean;
  /** In the air (server state): Q/E choose the side the kite is redirected to. */
  airborne?: boolean;
}

/** Heading relative to the downwind direction, (-180, 180] (server: signedDelta(heading, windDir)). */
export function relToDownwind(headingDeg: number, windDirectionDeg: number): number {
  let d = (headingDeg - windDirectionDeg) % 360;
  if (d <= -180) d += 360;
  else if (d > 180) d -= 360;
  return d;
}

/** The kite's best spot across the window for this heading (kitePos units, -1..1). */
export function optimalKitePos(headingDeg: number, windDirectionDeg: number): number {
  return clamp((relToDownwind(headingDeg, windDirectionDeg) * KITE_LEAD) / KITE_EDGE_DEG, -1, 1);
}

/** One helm step for a board. */
export function stepBoard(controls: HelmControlState, keys: BoardKeys, ctx: BoardContext): HelmControlState {
  if (ctx.walking) {
    // On foot / swimming: W/S walk (or swim), A/D turn; sheet and bar stay
    // where they were, but a kite still up on the beach is steered with Q/E.
    const turn = keys.left === keys.right ? 0 : keys.left ? -1 : 1;
    const walk = keys.powerUp === keys.powerDown ? 0 : keys.powerUp ? 1 : -1;
    const kite = ctx.kind === 'kite' ? steerKiteBar(controls, keys, ctx) : {};
    return { ...controls, ...kite, rudder: turn, walk, anchored: false };
  }
  let rudder = controls.rudder;
  if (keys.left && !keys.right) {
    rudder = clamp(rudder - TILT_RATE * ctx.dt, -1, 1);
  } else if (keys.right && !keys.left) {
    rudder = clamp(rudder + TILT_RATE * ctx.dt, -1, 1);
  } else {
    rudder = approach(rudder, 0, TILT_RETURN * ctx.dt);
  }
  const rigUp = !controls.rigDown;

  if (ctx.kind === 'kite') {
    const { kiteSteer, kiteAuto, kitePos } = steerKiteBar(controls, keys, ctx);
    let bar = controls.bar ?? DEFAULT_BAR;
    if (keys.powerUp && !keys.powerDown) bar = clamp(bar + BAR_RATE * ctx.dt, 0, 1);
    if (keys.powerDown && !keys.powerUp) bar = clamp(bar - BAR_RATE * ctx.dt, 0, 1);
    return {
      ...controls,
      rudder,
      kitePos,
      kiteSteer,
      kiteAuto,
      bar,
      walk: 0,
      anchored: false,
      main: { deploy: rigUp ? 1 : 0, sheet: bar, side: 0 },
      jib: { deploy: 0, sheet: 0, side: 0 },
    };
  }

  let sheet = controls.main.sheet;
  const sheetStep = SHEET_RATE * ctx.dt;
  if (ctx.autoTrim) {
    sheet = approach(sheet, optimalSheet(betaOf(ctx.headingDeg, ctx.windDirectionDeg)), sheetStep);
  } else {
    if (keys.powerUp) sheet = clamp(sheet + sheetStep, 0, 1);
    if (keys.powerDown) sheet = clamp(sheet - sheetStep, 0, 1);
  }
  let rake = controls.rake ?? 0;
  if (keys.q && !keys.e) {
    rake = approach(rake, -1, RAKE_RATE * ctx.dt);
  } else if (keys.e && !keys.q) {
    rake = approach(rake, 1, RAKE_RATE * ctx.dt);
  } else {
    rake = approach(rake, 0, RAKE_RETURN * ctx.dt);
  }
  return {
    ...controls,
    rudder,
    rake,
    walk: 0,
    anchored: false,
    main: { deploy: rigUp ? 1 : 0, sheet, side: 0 },
    jib: { deploy: 0, sheet: 0, side: 0 },
  };
}

/**
 * Kite bar: Q/E pull the left / right end (springs back level on release);
 * steering by hand switches the autopilot off for that moment, and the kite
 * then stays where it was left until the autopilot takes it back.
 */
function steerKiteBar(
  controls: HelmControlState,
  keys: BoardKeys,
  ctx: BoardContext,
): { kiteSteer: number; kiteAuto: boolean; kitePos: number } {
  let kiteSteer = controls.kiteSteer ?? 0;
  if (keys.q && !keys.e) {
    kiteSteer = clamp(kiteSteer - KITE_STEER_RATE * ctx.dt, -1, 1);
  } else if (keys.e && !keys.q) {
    kiteSteer = clamp(kiteSteer + KITE_STEER_RATE * ctx.dt, -1, 1);
  } else {
    kiteSteer = approach(kiteSteer, 0, KITE_STEER_RETURN * ctx.dt);
  }
  // In the air Q/E pick the redirect side for the landing; otherwise the
  // autopilot spot is the power zone on the side we travel.
  const redirect = ctx.airborne && keys.q !== keys.e ? (keys.q ? -REDIRECT_POS : REDIRECT_POS) : null;
  return {
    kiteSteer,
    kiteAuto: ctx.autoTrim && !keys.q && !keys.e,
    kitePos: redirect ?? optimalKitePos(ctx.headingDeg, ctx.windDirectionDeg),
  };
}

export interface BoardDrive {
  sailTrim: number;
  heelLoad: number;
  thrust: number;
  state: SailVisualState;
  pointOfSail: PointOfSail;
}

/**
 * What the board sends: the windsurf sail is trimmed like a mainsail (drive =
 * trim quality, heel load = how hard it is sheeted); the kite sends its bar.
 *
 * @param rigUp the rig / kite is actually up (server state and the rider's wish)
 */
export function boardDrive(
  controls: HelmControlState,
  kind: BoardKind,
  headingDeg: number,
  windDirectionDeg: number,
  rigUp: boolean,
): BoardDrive {
  const beta = betaOf(headingDeg, windDirectionDeg);
  const pointOfSail = classifyPointOfSail(beta);
  if (kind === 'kite') {
    const bar = clamp(controls.bar ?? DEFAULT_BAR, 0, 1);
    return { sailTrim: bar, heelLoad: 0, thrust: rigUp ? 0.3 + 0.7 * bar : 0, state: rigUp ? 'trim' : 'down', pointOfSail };
  }
  const sail = evaluateSail(rigUp ? 1 : 0, controls.main.sheet, beta);
  return {
    sailTrim: clamp(sail.thrust, 0, 1),
    heelLoad: rigUp ? clamp(controls.main.sheet, 0, 1) : 0,
    thrust: sail.thrust,
    state: sail.state,
    pointOfSail,
  };
}

/**
 * Kite pull at a window position (server formula incl. the wind gradient):
 * about 0.65 parked at the edge of the window at the riding height, up to 1.6
 * deep in the power zone, nothing overhead. Pass the azimuth relative to the
 * apparent window (kiteAngle - kiteWindowShift).
 */
export function kiteWindowPower(kiteAngleDeg: number, kiteElevationDeg: number): number {
  const el = deg2rad(clamp(kiteElevationDeg, 0, 90));
  const depth = Math.max(0, Math.cos(deg2rad(kiteAngleDeg)));
  const level = Math.pow(Math.cos(el) / Math.cos(deg2rad(KITE_RIDE_ELEVATION)), 1.2);
  const gradient = (0.85 + 0.3 * Math.sin(el)) / 1.02;
  return Math.min(KITE_POWER_MAX, level * gradient * (KITE_PULL_EDGE + KITE_PULL_ZONE * Math.pow(depth, 1.5)));
}

/**
 * Half-width (deg) of the window around the apparent downwind: the edge where
 * the kite parks, deeper inside with the bar pulled in (server: KiteFlight.parkingEdge).
 */
export function kiteParkingEdge(bar: number): number {
  return 90 - 10 - 14 * clamp(bar, 0, 1);
}

/** How well the kite's side matches the direction of travel (cos, 1 = ideal, < 0.3 = wrong side). */
export function kiteSideMatch(kiteAngleDeg: number, headingDeg: number, windDirectionDeg: number): number {
  return Math.cos(deg2rad(kiteAngleDeg - relToDownwind(headingDeg, windDirectionDeg) * KITE_LEAD));
}

/**
 * Kite position on the wind window seen from behind the rider, looking
 * downwind: x -1..1 (left..right), y 0..1 (horizon..zenith). The window edge is
 * the semicircle x^2 + y^2 = 1; the power zone is low in the middle.
 */
export function kiteWindowXY(kiteAngleDeg: number, kiteElevationDeg: number): { x: number; y: number } {
  const e = deg2rad(clamp(kiteElevationDeg, 0, 90));
  const a = deg2rad(clamp(kiteAngleDeg, -90, 90));
  return { x: Math.cos(e) * Math.sin(a), y: Math.sin(e) };
}

export function landingText(kind: LandingKind | null | undefined): string {
  switch (kind) {
    case 'clean':
      return 'Czyste lądowanie!';
    case 'stall':
      return 'Lądowanie „helikopter” — bezpiecznie, ale bez prędkości';
    case 'flat':
      return 'Płasko — klapnięcie o wodę, stracona prędkość';
    case 'hard':
      return 'Twarde lądowanie na rufę';
    case 'crash':
      return 'Wywrotka przy lądowaniu';
    case 'catapult':
      return 'Katapulta — dziób wbił się w wodę';
    default:
      return '';
  }
}

/** Board readouts for the control deck, from the latest snapshot. */
export interface BoardDeckInfo {
  kiteAngle: number;
  kiteElevation: number;
  kiteUp: boolean;
  rigDown: boolean;
  rake: number;
  airborne: boolean;
  jumpHeight: number;
  ramp: number;
  edge: number;
  landing: LandingKind | null;
  lastJumpHeight: number;
  lastJumpAir: number;
  bestJump: number;
  /** Kite pull at its window spot (1 = riding spot, up to 1.6). */
  kitePower: number;
  /** Kite side vs. travel (1 = ideal, < 0.3 = wrong side). */
  sideMatch: number;
  /** -1 = travelling to the left of downwind, +1 = to the right. */
  travelSide: number;
  /** On foot with the board: wading in the shallows or on the beach (ashore). */
  walking: boolean;
  ashore: boolean;
  /** Swimming the board in deep water (rig / kite down). */
  swimming: boolean;
  /** Kite heading on the window (0 = up, +90 = right) and bar tilt. */
  kiteHeading: number;
  kiteSteer: number;
  /** Window turned by the apparent wind (deg, + = right). */
  windowShift: number;
  /** Size picked (Gear table index, area m2) and whether the kite is a ram-air foil kite. */
  gearIdx: number;
  gearSize: number;
  gearFoil: boolean;
}

export const EMPTY_BOARD_INFO: BoardDeckInfo = {
  kiteAngle: 0,
  kiteElevation: 0,
  kiteUp: false,
  rigDown: true,
  rake: 0,
  airborne: false,
  jumpHeight: 0,
  ramp: 0,
  edge: 0,
  landing: null,
  lastJumpHeight: 0,
  lastJumpAir: 0,
  bestJump: 0,
  kitePower: 0,
  sideMatch: 1,
  travelSide: 1,
  walking: false,
  ashore: false,
  swimming: false,
  kiteHeading: 0,
  kiteSteer: 0,
  windowShift: 0,
  gearIdx: -1,
  gearSize: 0,
  gearFoil: false,
};
