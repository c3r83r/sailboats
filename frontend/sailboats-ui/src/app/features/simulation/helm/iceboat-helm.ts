// Iceboat (bojer) helm: one sail on three runners. The server works the sail
// in the apparent wind, which on an iceboat at speed comes from nearly dead
// ahead on every course - so the client does not judge the trim, it only
// sends how far the sheet is in:
//  - A/D steer with the runners (gently: at speed a hard turn makes them skid),
//  - G hoists the sail, Shift+G lowers it, W/S haul in / ease the sheet,
//    X lets it fly (the only brake, with turning up into the wind),
//  - K sets / lifts the parking brake (the claws: for the quay, not for stopping),
//  - T auto-sheet: sheeted hard, eased by itself as the windward runner lifts.
// Pure functions, no Angular.
import { HelmControlState, SailControl } from '../../../store/simulation/simulation.models';
import { approach, clamp } from '../shared/sim-math';
import { PointOfSail, SailVisualState, betaOf, classifyPointOfSail } from './helm-model';

/** Runner steering: slower than a rudder (a sharp turn at speed skids), springs back to straight. */
const STEER_RATE = 1.6;
const STEER_RETURN = 3.0;
const SHEET_RATE = 0.9;
const DEPLOY_RATE = 0.8;
/** Auto-sheet eases off from this share of the capsize heel and is fully eased at the second. */
const AUTO_EASE_FROM = 0.45;
const AUTO_EASE_FULL = 0.85;
/** Below this deploy the sail counts as lowered; below this sheet it flogs. */
const SAIL_UP = 0.05;
const SHEET_DRAWING = 0.08;

export interface IceboatKeys {
  left: boolean;
  right: boolean;
  /** G (hold): hoist; with Shift: lower. */
  hoist: boolean;
  lower: boolean;
  /** W / S: sheet in / out. */
  sheetIn: boolean;
  sheetOut: boolean;
}

export interface IceboatContext {
  dt: number;
  autoTrim: boolean;
  /** Server heel (deg, signed) and the class's capsize angle: auto-sheet eases before she goes over. */
  heelDeg: number;
  capsizeDeg: number;
}

/** One helm step for an iceboat. */
export function stepIceboat(controls: HelmControlState, keys: IceboatKeys, ctx: IceboatContext): HelmControlState {
  let rudder = controls.rudder;
  if (keys.left && !keys.right) {
    rudder = clamp(rudder - STEER_RATE * ctx.dt, -1, 1);
  } else if (keys.right && !keys.left) {
    rudder = clamp(rudder + STEER_RATE * ctx.dt, -1, 1);
  } else {
    rudder = approach(rudder, 0, STEER_RETURN * ctx.dt);
  }

  let main: SailControl = controls.main;
  if (keys.hoist !== keys.lower) {
    main = { ...main, deploy: clamp(main.deploy + (keys.hoist ? 1 : -1) * DEPLOY_RATE * ctx.dt, 0, 1) };
  }
  const step = SHEET_RATE * ctx.dt;
  if (ctx.autoTrim) {
    main = { ...main, sheet: approach(main.sheet, autoSheet(ctx.heelDeg, ctx.capsizeDeg), step * 1.5) };
  } else if (keys.sheetIn !== keys.sheetOut) {
    main = { ...main, sheet: clamp(main.sheet + (keys.sheetIn ? step : -step), 0, 1) };
  }
  return {
    ...controls,
    rudder,
    main,
    jib: { deploy: 0, sheet: 0, side: 0 },
    engineDown: false,
    engineOn: false,
    throttle: 0,
  };
}

/** Auto-sheet: hard in until the windward runner comes up, then eased as the heel nears a capsize. */
export function autoSheet(heelDeg: number, capsizeDeg: number): number {
  const share = Math.abs(heelDeg) / Math.max(1, capsizeDeg);
  return clamp(1 - (share - AUTO_EASE_FROM) / (AUTO_EASE_FULL - AUTO_EASE_FROM), 0.2, 1);
}

export interface IceboatDrive {
  /** Sent to the server: how far the sheet is in (0 with the sail lowered). */
  sailTrim: number;
  /** Deck readout 0..1 and the sail's look. */
  thrust: number;
  state: SailVisualState;
  pointOfSail: PointOfSail;
}

/**
 * The sail as the deck and the views show it. Within the no-go angle of the
 * true wind it flogs whatever the sheet; otherwise it draws once sheeted in.
 */
export function iceboatDrive(controls: HelmControlState, headingDeg: number, windDirectionDeg: number, noGoDeg: number): IceboatDrive {
  const beta = betaOf(headingDeg, windDirectionDeg);
  const pointOfSail = classifyPointOfSail(beta, noGoDeg);
  const deploy = clamp(controls.main.deploy, 0, 1);
  const sheet = clamp(controls.main.sheet, 0, 1);
  if (deploy < SAIL_UP) {
    return { sailTrim: 0, thrust: 0, state: 'down', pointOfSail };
  }
  const sailTrim = clamp(deploy * sheet, 0, 1);
  const drawing = beta >= noGoDeg && sheet >= SHEET_DRAWING;
  return { sailTrim, thrust: drawing ? sailTrim : 0, state: drawing ? 'trim' : 'luff', pointOfSail };
}
