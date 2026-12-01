// Client-side helm & sail model: turns the player's keys into the compact
// control payload the server simulates (rudder, sailTrim, heelLoad, anchored)
// plus the readouts shown on the control deck. Pure functions, no Angular.
import { HelmControlState, SailControl } from '../../../store/simulation/simulation.models';
import { angleDiff, approach, clamp, deg2rad } from '../shared/sim-math';

export type SailVisualState = 'down' | 'luff' | 'trim' | 'stall' | 'back';
export type PointOfSail = 'irons' | 'closehaul' | 'close' | 'beam' | 'broad' | 'deeprun' | 'run';

export const MAX_RUDDER_DEG = 60;
/** beta (angle off the wind) at/above which the jib can be winged out ("motyl"). */
export const BUTTERFLY_BETA = 162;
/** Backend speed is in world units / second; scale it to a believable knot range. */
export const KNOTS_PER_UNIT = 4;
/** Below this deploy fraction a sail counts as furled. */
const SAIL_UP = 0.05;

/** Drive of a stalled (over-sheeted) sail, as a fraction of its area. */
const STALL_THRUST = 0.2;

// Control rates (per second).
const RUDDER_RATE = 2.2;
const RUDDER_RETURN = 3.2;
const SHEET_RATE = 0.9;
const DEPLOY_RATE = 0.8;

export function freshControls(): HelmControlState {
  return {
    rudder: 0,
    sailTrim: 0,
    heelLoad: 0,
    jib: { deploy: 0, sheet: 0, side: 0 },
    main: { deploy: 0, sheet: 0, side: 0 },
    anchored: true,
  };
}

/** Angle between the bow and the direction the wind comes FROM (0 = head to wind, 180 = run). */
export function betaOf(headingDeg: number, windDirectionDeg: number): number {
  return angleDiff(headingDeg, windDirectionDeg + 180);
}

/** +1 when the wind pushes the boat to starboard (leeward side), -1 to port. */
export function leewardSide(headingDeg: number, windDirectionDeg: number): number {
  return Math.sin(deg2rad(windDirectionDeg - headingDeg)) >= 0 ? 1 : -1;
}

/** Optimal sheet for a point of sail: close-hauled ~1, beam reach ~0.55, run ~0. */
export function optimalSheet(beta: number): number {
  return clamp(1 - (beta - 30) / 130, 0, 1);
}

/** Default no-go edge when the vessel is unknown (deg off the wind). */
export const DEFAULT_NO_GO_DEG = 30;

export function classifyPointOfSail(beta: number, noGoDeg = DEFAULT_NO_GO_DEG): PointOfSail {
  if (beta < noGoDeg) return 'irons'; // W LINII WIATRU
  if (beta < 50) return 'closehaul'; // OSTRY BAJDEWIND
  if (beta < 75) return 'close'; // BAJDEWIND
  if (beta < 105) return 'beam'; // POLWIATR
  if (beta < 140) return 'broad'; // BAKSZTAG
  if (beta < 168) return 'deeprun'; // PELNY BAKSZTAG
  return 'run'; // FORDEWIND
}

export interface SailResult {
  power: number;
  thrust: number;
  state: SailVisualState;
}

/** Per-sail trim model: visual state, forward drive (thrust) and lateral power (heel). */
export function evaluateSail(deploy: number, sheet: number, beta: number, noGoDeg = DEFAULT_NO_GO_DEG): SailResult {
  if (deploy < SAIL_UP) {
    return { power: 0, thrust: 0, state: 'down' };
  }
  if (beta < noGoDeg) {
    // In irons: the sail can only flog.
    return { power: 0, thrust: 0, state: 'luff' };
  }
  const diff = sheet - optimalSheet(beta);
  // Sail area projected across the wind.
  const projection = Math.sin(deg2rad(beta));
  if (diff < -0.18) {
    // Sheet too loose for this point of sail: luffs, no thrust.
    return { power: 0, thrust: 0, state: 'luff' };
  }
  if (diff > 0.28) {
    // Hauled past the optimum: stalls, big drag, little thrust.
    const stallArea = deploy * 0.4;
    return { power: stallArea * projection, thrust: deploy * STALL_THRUST, state: 'stall' };
  }
  // Sweet spot: working area = deploy (reef) x how close the sheet is to the
  // optimum. Angle independent on purpose; the server polar shapes the speed.
  // Over-sheeted it never drops below the stalled sail's drive, so the curve
  // falls monotonically into the stall instead of dipping to zero first.
  const quality = 1 - Math.abs(diff) / 0.25;
  const area = diff > 0 ? Math.max(deploy * clamp(quality, 0, 1), deploy * STALL_THRUST) : deploy * clamp(quality, 0, 1);
  return { power: area * (0.5 + 0.5 * projection), thrust: area, state: 'trim' };
}

export interface DriveResult {
  sailTrim: number;
  heelLoad: number;
  mainThrust: number;
  jibThrust: number;
  mainPower: number;
  jibPower: number;
  mainState: SailVisualState;
  jibState: SailVisualState;
  pointOfSail: PointOfSail;
}

/**
 * @param hasJib false for single-sail rigs (windsurf rig, kite): the one sail
 *               then provides all the drive and all the heeling load.
 */
export function computeDrive(
  controls: HelmControlState,
  headingDeg: number,
  windDirectionDeg: number,
  hasJib = true,
  noGoDeg = DEFAULT_NO_GO_DEG,
): DriveResult {
  const beta = betaOf(headingDeg, windDirectionDeg);
  const main = evaluateSail(controls.main.deploy, controls.main.sheet, beta, noGoDeg);

  // Jib: self-tacking on most points of sail. Dead downwind it is blanketed by
  // the main and luffs unless winged out to windward ("na motyla").
  let jib: SailResult;
  if (!hasJib || controls.jib.deploy < SAIL_UP) {
    jib = { power: 0, thrust: 0, state: 'down' };
  } else if (beta >= BUTTERFLY_BETA) {
    const winged = controls.jib.side !== 0 && controls.jib.side === -leewardSide(headingDeg, windDirectionDeg);
    const area = controls.jib.deploy;
    jib = winged ? { power: area * 0.5, thrust: area * 0.9, state: 'trim' } : { power: 0, thrust: 0, state: 'luff' };
  } else {
    jib = evaluateSail(controls.jib.deploy, controls.jib.sheet, beta, noGoDeg);
  }

  return {
    // How much sail is actually drawing (area x trim quality); the server
    // applies the point-of-sail polar, so this stays angle-free.
    sailTrim: hasJib ? clamp(main.thrust * 0.6 + jib.thrust * 0.4, 0, 1) : clamp(main.thrust, 0, 1),
    // How hard the sails are loaded (area x sheet): keeps rising past the
    // drive optimum, because an over-sheeted sail still heels the boat. A
    // flogging (luffing) or furled sail carries no load (podręcznik s. 34).
    heelLoad: hasJib
      ? clamp(sailLoad(controls.main, main.state) * 0.62 + sailLoad(controls.jib, jib.state) * 0.38, 0, 1)
      : clamp(sailLoad(controls.main, main.state), 0, 1),
    mainThrust: main.thrust,
    jibThrust: jib.thrust,
    mainPower: main.power,
    jibPower: jib.power,
    mainState: main.state,
    jibState: jib.state,
    pointOfSail: classifyPointOfSail(beta, noGoDeg),
  };
}

function sailLoad(sail: SailControl, state: SailVisualState): number {
  return state === 'luff' || state === 'down' ? 0 : sail.deploy * sail.sheet;
}

/** Visual heel -1..+1 (positive = to starboard) from the rig force. */
export function visualHeel(drive: DriveResult, headingDeg: number, windDirectionDeg: number): number {
  const lateral = Math.sin(deg2rad(windDirectionDeg - headingDeg));
  const force = drive.mainPower + Math.max(0, drive.jibPower);
  return clamp((lateral >= 0 ? 1 : -1) * force * Math.abs(lateral), -1, 1);
}

/** Keys currently held that drive the helm. */
export interface HelmKeys {
  left: boolean;
  right: boolean;
  deployMain: boolean;
  deployJib: boolean;
  reef: boolean;
  mainIn: boolean;
  mainOut: boolean;
  jibIn: boolean;
  jibOut: boolean;
}

export interface HelmContext {
  dt: number;
  headingDeg: number;
  windDirectionDeg: number;
  autoTrim: boolean;
  /** -1/+1 = jib poled out on that side, 0 = self-tacking. */
  jibWing: number;
}

/**
 * One helm step: ramps the rudder (springs back when released), deploys/reefs
 * sails, trims sheets (manually or with auto-trim) and places the jib.
 */
export function stepHelm(
  controls: HelmControlState,
  keys: HelmKeys,
  ctx: HelmContext,
): { controls: HelmControlState; jibWing: number } {
  // A = port, D = starboard. Positive rudder turns clockwise on screen.
  let rudder = controls.rudder;
  if (keys.left && !keys.right) {
    rudder = clamp(rudder - RUDDER_RATE * ctx.dt, -1, 1);
  } else if (keys.right && !keys.left) {
    rudder = clamp(rudder + RUDDER_RATE * ctx.dt, -1, 1);
  } else {
    rudder = approach(rudder, 0, RUDDER_RETURN * ctx.dt);
  }

  const deployDelta = (keys.reef ? -1 : 1) * DEPLOY_RATE * ctx.dt;
  let main: SailControl = controls.main;
  if (keys.deployMain) {
    main = { ...main, deploy: clamp(main.deploy + deployDelta, 0, 1) };
  }
  let jib: SailControl = controls.jib;
  if (keys.deployJib) {
    jib = { ...jib, deploy: clamp(jib.deploy + deployDelta, 0, 1) };
  }

  const sheetStep = SHEET_RATE * ctx.dt;
  if (ctx.autoTrim) {
    const target = optimalSheet(betaOf(ctx.headingDeg, ctx.windDirectionDeg));
    main = { ...main, sheet: approach(main.sheet, target, sheetStep) };
    jib = { ...jib, sheet: approach(jib.sheet, target, sheetStep) };
  } else {
    if (keys.mainIn) main = { ...main, sheet: clamp(main.sheet + sheetStep, 0, 1) };
    if (keys.mainOut) main = { ...main, sheet: clamp(main.sheet - sheetStep, 0, 1) };
    if (keys.jibIn) jib = { ...jib, sheet: clamp(jib.sheet + sheetStep, 0, 1) };
    if (keys.jibOut) jib = { ...jib, sheet: clamp(jib.sheet - sheetStep, 0, 1) };
  }

  // Jib side: self-tacking on a reach. On a run it is held by the whisker pole
  // on the side chosen with M, so a gybe does not flip it; leaving the run zone
  // returns it to self-tacking.
  const leeward = leewardSide(ctx.headingDeg, ctx.windDirectionDeg);
  let jibWing = ctx.jibWing;
  if (inButterflyZone(ctx.headingDeg, ctx.windDirectionDeg) && jib.deploy >= SAIL_UP) {
    jib = { ...jib, side: jibWing !== 0 ? jibWing : leeward };
  } else {
    jibWing = 0;
    jib = { ...jib, side: jib.deploy < SAIL_UP || jib.sheet < SAIL_UP ? 0 : leeward };
  }

  return { controls: { ...controls, rudder, main, jib }, jibWing };
}

export function inButterflyZone(headingDeg: number, windDirectionDeg: number): boolean {
  return betaOf(headingDeg, windDirectionDeg) >= BUTTERFLY_BETA;
}

/**
 * M key: throw the jib across ("na motyla"). Returns the new wing side, or null
 * when winging is not possible (jib down or not on a run).
 */
export function toggleJibWing(
  controls: HelmControlState,
  headingDeg: number,
  windDirectionDeg: number,
  jibWing: number,
): number | null {
  if (controls.jib.deploy < SAIL_UP || !inButterflyZone(headingDeg, windDirectionDeg)) {
    return null;
  }
  const current = jibWing !== 0 ? jibWing : leewardSide(headingDeg, windDirectionDeg);
  return -current;
}
