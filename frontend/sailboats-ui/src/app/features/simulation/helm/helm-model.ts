// Client-side helm & sail model: turns the player's keys into the compact
// control payload the server simulates (rudder, sailTrim, heelLoad, anchored)
// plus the readouts shown on the control deck. Pure functions, no Angular.
import { ForesailKind, HelmControlState, SailControl } from '../../../store/simulation/simulation.models';
import { angleDiff, approach, clamp, deg2rad } from '../shared/sim-math';
import { FORESAILS, foresailWindow } from './foresails';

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
/** Per second: a big headsail comes down this fast. */
const DOUSE_RATE = 1.4;
/** Auto-trim hauls the main in this far right by the lee (beta from here on), ready to gybe. */
const GYBE_PREP_BETA = 176;
const GYBE_SHEET = 0.5;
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
  /** The big headsail's drive (0..1 of its own) and state ('down' when none is set). */
  extraThrust: number;
  extraState: SailVisualState;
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
  const boom = controls.main.side || leewardSide(headingDeg, windDirectionDeg);

  // Jib: self-tacking on most points of sail. Dead downwind it is blanketed
  // by the main and luffs unless winged out on the other side ("na motyla").
  let jib: SailResult;
  if (!hasJib || controls.jib.deploy < SAIL_UP) {
    jib = { power: 0, thrust: 0, state: 'down' };
  } else if (beta >= BUTTERFLY_BETA) {
    const winged = controls.jib.side !== 0 && controls.jib.side === -boom;
    const area = controls.jib.deploy;
    jib = winged ? { power: area * 0.5, thrust: area * 0.9, state: 'trim' } : { power: 0, thrust: 0, state: 'luff' };
  } else {
    jib = evaluateSail(controls.jib.deploy, controls.jib.sheet, beta, noGoDeg);
  }

  // The big headsail (F+1..4: genoa, code zero, gennaker, spinnaker), set
  // beside the jib: it draws only inside its own window of courses. The two
  // headsails share the foretriangle: together they drive as much as the
  // bigger of them can, never more (foresails.ts, the server's Foresail).
  const extra = controls.extra;
  const spec = hasJib && extra?.kind ? FORESAILS[extra.kind] : null;
  let big: SailResult = { power: 0, thrust: 0, state: 'down' };
  if (spec && extra && extra.deploy >= SAIL_UP) {
    const window = foresailWindow(extra.kind, beta);
    const r = evaluateSail(extra.deploy, extra.sheet, beta, noGoDeg);
    big = window > 0 ? { power: r.power * spec.heel, thrust: r.thrust * window, state: r.state } : { power: 0, thrust: 0, state: 'luff' };
  }
  const drawing = spec && big.thrust > 0;
  const headCap = 0.4 * (drawing ? spec.drive : 1);
  const heads = Math.min(headCap, jib.thrust * 0.4 + big.thrust * 0.4 * (spec?.drive ?? 1));
  const loadCap = 0.38 * (drawing ? spec.heel : 1);
  const headLoad = Math.min(loadCap, sailLoad(controls.jib, jib.state) * 0.38 + (extra ? sailLoad(extra, big.state) : 0) * 0.38 * (spec?.heel ?? 1));

  return {
    // How much sail is actually drawing (area x trim quality); the server
    // applies the point-of-sail polar, so this stays angle-free. A big
    // headsail drawing adds up to 0.4 x its extra drive.
    sailTrim: hasJib ? clamp(main.thrust * 0.6 + heads, 0, 0.6 + headCap) : clamp(main.thrust, 0, 1),
    // How hard the sails are loaded (area x sheet): keeps rising past the
    // drive optimum, because an over-sheeted sail still heels the boat. A
    // flogging (luffing) or furled sail carries no load (podręcznik s. 34).
    heelLoad: hasJib
      ? clamp(sailLoad(controls.main, main.state) * 0.62 + headLoad, 0, 0.62 + loadCap)
      : clamp(sailLoad(controls.main, main.state), 0, 1),
    extraThrust: big.thrust,
    extraState: big.state,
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
  /** The headsails the boat carries (only the jib when missing): a big one outside it is never set. */
  wardrobe?: readonly ForesailKind[];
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

  const beta = betaOf(ctx.headingDeg, ctx.windDirectionDeg);
  // The big headsail: you choose it (F+1..4); it comes down and goes up here.
  let extra = stepExtra(controls.extra, ctx);

  const sheetStep = SHEET_RATE * ctx.dt;
  if (ctx.autoTrim) {
    // Auto-trim trims, it does not choose sails. Right by the lee it hauls the
    // main in a little, as a sailor does before a gybe, so the boom comes
    // across under control instead of slamming over (server: crash gybe).
    const target = optimalSheet(beta);
    const mainTarget = beta >= GYBE_PREP_BETA ? Math.max(target, GYBE_SHEET) : target;
    main = { ...main, sheet: approach(main.sheet, mainTarget, sheetStep) };
    jib = { ...jib, sheet: approach(jib.sheet, target, sheetStep) };
    if (extra) {
      extra = { ...extra, sheet: approach(extra.sheet, target, sheetStep) };
    }
  } else {
    if (keys.mainIn) main = { ...main, sheet: clamp(main.sheet + sheetStep, 0, 1) };
    if (keys.mainOut) main = { ...main, sheet: clamp(main.sheet - sheetStep, 0, 1) };
    // E / Q trim both headsails, the jib and the big one.
    const headDelta = (keys.jibIn ? sheetStep : 0) - (keys.jibOut ? sheetStep : 0);
    if (headDelta) {
      jib = { ...jib, sheet: clamp(jib.sheet + headDelta, 0, 1) };
      if (extra) {
        extra = { ...extra, sheet: clamp(extra.sheet + headDelta, 0, 1) };
      }
    }
  }

  // The boom is out to leeward (staying put a few degrees by the lee). The jib
  // is self-tacking to the same side on a reach; wing on wing it is poled out
  // on the OTHER side, whatever the gybes. Auto-trim wings it as soon as the
  // main would blanket it (its optimum), M does it by hand; off the run it
  // comes back to leeward.
  const boom = boomSide(controls.main.side, ctx.headingDeg, ctx.windDirectionDeg);
  main = { ...main, side: boom };
  let winged = ctx.winged;
  if (jib.deploy < SAIL_UP || beta < BUTTERFLY_EXIT_BETA) {
    winged = false;
  } else if (ctx.autoTrim && beta >= BUTTERFLY_BETA) {
    winged = true;
  }
  if (winged) {
    jib = { ...jib, side: -boom };
  } else {
    jib = { ...jib, side: jib.deploy < SAIL_UP || jib.sheet < SAIL_UP ? 0 : boom };
  }
  // The big headsail flies to leeward (a spinnaker's tack goes out on its pole to windward).
  if (extra) {
    extra = { ...extra, side: boom };
  }

  return { controls: { ...controls, rudder, main, jib, extra, winged }, winged };
}

// The big headsail being changed: the one set comes down, then the one asked
// for goes up (extra.next: a sail = change to it, null = take it down; next
// === kind while it is being hoisted). A sail the boat does not carry is
// never set.
function stepExtra(extra: SailControl | undefined, ctx: HelmContext): SailControl | undefined {
  if (!extra) {
    return extra;
  }
  const sails = ctx.wardrobe ?? [];
  let kind = extra.kind && sails.includes(extra.kind) ? extra.kind : undefined;
  let next = extra.next === null || (extra.next && sails.includes(extra.next)) ? extra.next : undefined;
  let deploy = kind ? extra.deploy : 0;
  if (next !== undefined && next !== kind) {
    deploy -= DOUSE_RATE * ctx.dt;
    if (!kind || deploy <= SAIL_UP) {
      deploy = 0;
      kind = next ?? undefined; // down: on with the next one, if any
      next = next ?? undefined;
    }
  } else if (next !== undefined && next === kind) {
    deploy += DEPLOY_RATE * ctx.dt;
    if (deploy >= 1) {
      deploy = 1;
      next = undefined;
    }
  }
  return { ...extra, kind, next, deploy: clamp(deploy, 0, 1) };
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
  if (controls.jib.deploy < SAIL_UP || betaOf(headingDeg, windDirectionDeg) < BUTTERFLY_EXIT_BETA) {
    return null;
  }
  return !winged;
}

/**
 * F+1..4: set that big headsail beside the jib, or take it down when it is the
 * one set (or going up). Another one set comes down first.
 */
export function requestHeadsail(extra: SailControl | undefined, kind: ForesailKind): SailControl {
  const e = extra ?? { deploy: 0, sheet: 0, side: 0 };
  const up = e.kind === kind && (e.next === undefined || e.next === kind);
  return { ...e, next: up ? null : kind };
}
