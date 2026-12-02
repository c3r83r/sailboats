// Client-side helm & sail model: turns the player's keys into the compact
// control payload the server simulates (rudder, sailTrim, heelLoad, anchored)
// plus the readouts shown on the control deck. Pure functions, no Angular.
import { ForesailKind, HelmControlState, SailControl } from '../../../store/simulation/simulation.models';
import { angleDiff, approach, clamp, deg2rad } from '../shared/sim-math';
import { FORESAILS, bestForesail, foresailOf, foresailWindow } from './foresails';

export type SailVisualState = 'down' | 'luff' | 'trim' | 'stall' | 'back';
export type PointOfSail = 'irons' | 'closehaul' | 'close' | 'beam' | 'broad' | 'deeprun' | 'run';

export const MAX_RUDDER_DEG = 60;
/** beta (angle off the wind) at/above which the main blankets the jib: wing it out ("motyl"). */
export const BUTTERFLY_BETA = 162;
/** A winged jib stays on its pole down to this beta, then comes back to leeward. */
export const BUTTERFLY_EXIT_BETA = 150;
/**
 * The boom stays on its side until the wind is this far (sin of the angle,
 * about 5 deg) on the other quarter: a little by the lee, as on a real run.
 */
const BOOM_SWAP = 0.08;
/** Per second: a headsail comes down this fast for a sail change. */
const DOUSE_RATE = 1.4;
/** Auto-trim keeps the sail set until its window is down to this... */
const KEEP_WINDOW = 0.5;
/** ...unless another draws this much more. */
const CHANGE_GAIN = 0.1;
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

/**
 * The side the main's boom is out on (+1 starboard, -1 port): leeward, but
 * running dead downwind it stays where it was (`prev`) until the wind is a few
 * degrees on the other quarter, so a run does not gybe at every twitch of the helm.
 */
export function boomSide(prev: number, headingDeg: number, windDirectionDeg: number): number {
  const lateral = Math.sin(deg2rad(windDirectionDeg - headingDeg));
  if (lateral > BOOM_SWAP) {
    return 1;
  }
  if (lateral < -BOOM_SWAP) {
    return -1;
  }
  return prev > 0 ? 1 : prev < 0 ? -1 : lateral >= 0 ? 1 : -1;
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
  // The headsail set: the working jib, or a bigger one with its window of courses (foresails.ts).
  const kind = controls.jib.kind ?? 'jib';
  const sail = foresailOf(kind);
  const boom = controls.main.side || leewardSide(headingDeg, windDirectionDeg);

  // Jib: self-tacking on most points of sail. Dead downwind a jib or a genoa
  // is blanketed by the main and luffs unless winged out on the other side
  // ("na motyla"); a bigger sail draws only inside its own window of courses.
  let jib: SailResult;
  if (!hasJib || controls.jib.deploy < SAIL_UP) {
    jib = { power: 0, thrust: 0, state: 'down' };
  } else if (sail.poled && beta >= BUTTERFLY_BETA) {
    const winged = controls.jib.side !== 0 && controls.jib.side === -boom;
    const area = controls.jib.deploy;
    jib = winged ? { power: area * 0.5 * sail.heel, thrust: area * 0.9 * sail.drive, state: 'trim' } : { power: 0, thrust: 0, state: 'luff' };
  } else {
    const window = foresailWindow(kind, beta);
    const r = evaluateSail(controls.jib.deploy, controls.jib.sheet, beta, noGoDeg);
    jib = window > 0 ? { power: r.power * sail.heel, thrust: r.thrust * (1 + (sail.drive - 1) * window), state: r.state } : { power: 0, thrust: 0, state: 'luff' };
  }

  return {
    // How much sail is actually drawing (area x trim quality); the server
    // applies the point-of-sail polar, so this stays angle-free. A big
    // headsail draws more than the working jib (up to 1 + 0.4 x its extra).
    sailTrim: hasJib ? clamp(main.thrust * 0.6 + jib.thrust * 0.4, 0, 0.6 + 0.4 * sail.drive) : clamp(main.thrust, 0, 1),
    // How hard the sails are loaded (area x sheet): keeps rising past the
    // drive optimum, because an over-sheeted sail still heels the boat. A
    // flogging (luffing) or furled sail carries no load (podręcznik s. 34).
    heelLoad: hasJib
      ? clamp(sailLoad(controls.main, main.state) * 0.62 + sailLoad(controls.jib, jib.state) * 0.38 * sail.heel, 0, 0.62 + 0.38 * sail.heel)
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
  /** Wing on wing: the jib poled out on the side opposite the main. */
  winged: boolean;
  /** The headsails the boat carries (the jib only when missing). */
  wardrobe?: readonly ForesailKind[];
  /** True wind (HUD knots): auto-trim keeps a big sail only in the wind it can take. */
  windKnots?: number;
}

/**
 * One helm step: ramps the rudder (springs back when released), deploys/reefs
 * sails, trims sheets (manually or with auto-trim), changes the headsail and
 * places the boom and the jib.
 */
export function stepHelm(
  controls: HelmControlState,
  keys: HelmKeys,
  ctx: HelmContext,
): { controls: HelmControlState; winged: boolean } {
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

  const beta = betaOf(ctx.headingDeg, ctx.windDirectionDeg);
  jib = changeForesail(jib, ctx, beta);

  // The boom is out to leeward (staying put a few degrees by the lee). The jib
  // is self-tacking to the same side on a reach; wing on wing it is poled out
  // on the OTHER side, whatever the gybes. Auto-trim wings it as soon as the
  // main would blanket it (its optimum), M does it by hand; off the run it
  // comes back to leeward.
  const boom = boomSide(controls.main.side, ctx.headingDeg, ctx.windDirectionDeg);
  main = { ...main, side: boom };
  const poled = foresailOf(jib.kind).poled && jib.deploy >= SAIL_UP;
  let winged = ctx.winged;
  if (!poled || beta < BUTTERFLY_EXIT_BETA) {
    winged = false;
  } else if (ctx.autoTrim && beta >= BUTTERFLY_BETA) {
    winged = true;
  }
  if (winged) {
    jib = { ...jib, side: -boom };
  } else {
    jib = { ...jib, side: jib.deploy < SAIL_UP || jib.sheet < SAIL_UP ? 0 : boom };
  }

  return { controls: { ...controls, rudder, main, jib, winged }, winged };
}

// Headsail change: the sail set comes down, the one wanted goes up (jib.next
// marks the change; next === kind while the new sail is being hoisted).
// Auto-trim picks the sail that draws best for the course and the wind, and
// keeps the one set while it still works, so it does not flap at a window edge.
function changeForesail(jib: SailControl, ctx: HelmContext, beta: number): SailControl {
  const sails = ctx.wardrobe ?? ['jib'];
  let kind: ForesailKind = jib.kind && sails.includes(jib.kind) ? jib.kind : 'jib';
  let next = jib.next && sails.includes(jib.next) ? jib.next : undefined;
  if (ctx.autoTrim && (!next || next === kind)) {
    const wind = ctx.windKnots ?? 0;
    const best = bestForesail(sails, beta, wind);
    const set = FORESAILS[kind];
    const keep = wind <= set.maxWindKnots && foresailWindow(kind, beta) >= KEEP_WINDOW && FORESAILS[best].drive < set.drive + CHANGE_GAIN;
    if (best !== kind && !keep) {
      next = best;
    }
  }
  let deploy = jib.deploy;
  if (next && next !== kind) {
    deploy -= DOUSE_RATE * ctx.dt;
    if (deploy <= SAIL_UP) {
      deploy = 0;
      kind = next; // down: on with the new one
    }
  } else if (next === kind) {
    deploy += DEPLOY_RATE * ctx.dt;
    if (deploy >= 1) {
      deploy = 1;
      next = undefined;
    }
  }
  return { ...jib, deploy: clamp(deploy, 0, 1), kind, next };
}

export function inButterflyZone(headingDeg: number, windDirectionDeg: number): boolean {
  return betaOf(headingDeg, windDirectionDeg) >= BUTTERFLY_BETA;
}

/**
 * M key: pole the jib out on the side opposite the main ("na motyla"), or take
 * it back. Returns the new state, or null when it cannot be winged (no jib or
 * genoa set, or not on a run).
 */
export function toggleWinged(controls: HelmControlState, headingDeg: number, windDirectionDeg: number, winged: boolean): boolean | null {
  if (controls.jib.deploy < SAIL_UP || !foresailOf(controls.jib.kind).poled || betaOf(headingDeg, windDirectionDeg) < BUTTERFLY_EXIT_BETA) {
    return null;
  }
  return !winged;
}

/** G key: the next headsail of the wardrobe goes up (the one set comes down first). */
export function requestForesail(jib: SailControl, kind: ForesailKind): SailControl {
  return (jib.kind ?? 'jib') === kind && !jib.next ? jib : { ...jib, next: kind };
}
