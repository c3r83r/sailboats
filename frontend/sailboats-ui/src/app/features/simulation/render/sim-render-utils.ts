// Renderer-agnostic helpers shared by the 2D canvas and the 3D (Three.js) view.
// Nothing in here may import three.js: the 2D view uses it too and the 3D view
// is lazy-loaded.

import { SailControl, WaterwayMark } from '../../../store/simulation/simulation.models';
import type { SailVisualState } from '../helm/helm-model';
import { RAD2DEG, clamp, deg2rad, pointOfSailBeta, signedAngleDelta } from '../shared/sim-math';

export type { SailVisualState };

/**
 * Health buoys (pickups) in 2D, 3D and on the compass strip: orange with a
 * white cross. Never green, which would read as a lateral mark (handbook p. 65).
 */
export const HEALTH_BUOY_ORANGE = '#f07316';
export const HEALTH_BUOY_LIGHT = '#ffb36b';

/**
 * Lateral marks follow the Polish inland system (the lakes are inland
 * waters, handbook pp. 53, 65): seen in the waterway's buoyage direction
 * (south to north, or east to west), the right-hand boundary — `side`
 * 'starboard' — carries red cans, the left-hand one ('port') green cones.
 */
export function isRedCan(mark: WaterwayMark): boolean {
  return mark.side === 'starboard';
}

/** Nominal (un-gusted) wind strength sent by the server. */
export const NOMINAL_WIND_STRENGTH = 5;
/**
 * One gust range for every visual (waves, sail flutter, wind lines). It covers
 * the server's gust factor (GUST_MIN 0.65 .. GUST_MAX 1.7), so in practice it
 * only guards against odd values.
 */
export const WIND_GUST_MIN = 0.6;
export const WIND_GUST_MAX = 1.7;

/** Visual gust multiplier (1 = nominal breeze) from the live wind strength. */
export function windGust(windStrength: number): number {
  return clamp(windStrength / NOMINAL_WIND_STRENGTH, WIND_GUST_MIN, WIND_GUST_MAX);
}

/**
 * A display position further than this (world units) from the server position
 * is a teleport (respawn / lake change): snap instead of gliding across. No
 * boat can legitimately move this far between two 20 Hz snapshots, even with
 * a few of them dropped for a slow client: the motor yacht at 100 km/h covers
 * 0.7 units per snapshot.
 */
export const TELEPORT_SNAP_DIST = 5;

/**
 * Other boats only report a net drive ratio (`sailTrim`). Below this they are
 * treated as luffing (in irons, tacking, eased right out), above it as drawing.
 */
export const REMOTE_SAIL_DRAWING_TRIM = 0.05;

export interface RemoteSail {
  control: SailControl;
  state: SailVisualState;
}

/**
 * Best guess of another boat's sail set-up from its drive ratio: bots autotrim,
 * so a drawing sail is sheeted to the optimum for the point of sail (eased on a
 * run, hauled in close-hauled), mirroring the helm's optimal-sheet curve.
 */
export function deriveRemoteSail(sailTrim: number, headingDeg: number, windDirectionDeg: number): RemoteSail {
  const trim = Number.isFinite(sailTrim) ? sailTrim : 0;
  const drawing = trim > REMOTE_SAIL_DRAWING_TRIM;
  const beta = pointOfSailBeta(headingDeg, windDirectionDeg); // 0 = head to wind, 180 = dead run
  const optimalSheet = clamp(1 - (beta - 30) / 130, 0, 1);
  return {
    control: {
      deploy: 1,
      sheet: drawing ? optimalSheet : clamp(0.3 + trim * 0.7, 0, 1),
      side: 0,
    },
    state: drawing ? 'trim' : 'luff',
  };
}

/**
 * Length (world units) of a kiteboarder's lines: about 25 m at 5 m per world
 * unit. The kite itself spans about 1.15 units (see the 2D / 3D kite models).
 */
export const KITE_LINE_LENGTH = 5;
/** How far (deg) a flying kite sits off dead downwind, toward the rider's course. */
export const KITE_LEAD_DEG = 40;
/** Half-amplitude (deg) of a powered kite's side-to-side sweep. */
export const KITE_SWEEP_DEG = 12;
/** Edge of the wind window (deg off dead downwind) for the server's `kiteAngle`. */
export const KITE_WINDOW_EDGE_DEG = 80;
/**
 * Fallback kite elevations (deg above the water) when the server sends only
 * `kiteAngle`: power-zone centre, window edge, parked at the zenith.
 */
export const KITE_ELEV_CENTER_DEG = 35;
export const KITE_ELEV_EDGE_DEG = 15;
export const KITE_ELEV_ZENITH_DEG = 85;

/**
 * Horizontal offset from a kiteboarder to the kite, in the units of `distance`.
 * The wind window is a quarter sphere downwind of the rider, radius = lines;
 * the kite moves on its surface and this returns its top-down projection.
 *
 * - With `kiteAngleDeg` (server azimuth: deg off dead downwind, -90..90, + =
 *   clockwise on screen) the kite sits at that azimuth and the course is
 *   ignored; without it (older servers) it is swung toward the side the board
 *   is heading, as the kite pulls it along.
 * - With `elevationDeg` (0 = on the horizon, 90 = zenith) `distance` is the
 *   line length and the kite lands at distance * cos(elevation): the higher
 *   it flies the closer it is to the rider seen from above. Without it
 *   `distance` is already the projected length.
 * - `sweep` (-1..1) adds a gentle side-to-side movement of KITE_SWEEP_DEG.
 *
 * `windDirDeg` is where the wind blows TOWARD. Pass headingDeg = 0 and a wind
 * angle relative to the bow to get the offset in the boat's own frame. Writes
 * into and returns `out`.
 */
export function kiteOffset(
  windDirDeg: number,
  headingDeg: number,
  distance: number,
  sweep: number,
  out: { x: number; y: number },
  kiteAngleDeg?: number,
  elevationDeg?: number,
): { x: number; y: number } {
  let base: number;
  if (kiteAngleDeg !== undefined && Number.isFinite(kiteAngleDeg)) {
    base = clamp(kiteAngleDeg, -90, 90);
  } else {
    const cross = Math.sin(deg2rad(headingDeg - windDirDeg)); // > 0: course clockwise of downwind
    base = clamp(cross * 1.6, -1, 1) * KITE_LEAD_DEG;
  }
  const reach =
    elevationDeg !== undefined && Number.isFinite(elevationDeg)
      ? distance * Math.cos(deg2rad(clamp(elevationDeg, 0, 90)))
      : distance;
  const a = deg2rad(windDirDeg + base + clamp(sweep, -1, 1) * KITE_SWEEP_DEG);
  out.x = Math.cos(a) * reach;
  out.y = Math.sin(a) * reach;
  return out;
}

/**
 * Best guess of the kite's elevation (deg) when the server sends `kiteAngle`
 * but no `kiteElevation`: up in the middle of the power zone, down near the
 * horizon at the window edge. `zenith` (0..1, so it can be blended) lifts it
 * toward the parked position overhead.
 */
export function estimateKiteElevationDeg(kiteAngleDeg: number, zenith = 0): number {
  const t = clamp(Math.abs(Number.isFinite(kiteAngleDeg) ? kiteAngleDeg : 0) / KITE_WINDOW_EDGE_DEG, 0, 1);
  const flying = KITE_ELEV_CENTER_DEG + (KITE_ELEV_EDGE_DEG - KITE_ELEV_CENTER_DEG) * t * t;
  return flying + (KITE_ELEV_ZENITH_DEG - flying) * clamp(zenith, 0, 1);
}

/** A direction in the wind window's axes: downwind, to the right (seen from behind the rider looking downwind), up. */
export interface WindowVec {
  d: number;
  r: number;
  u: number;
}

/**
 * Where a kite's leading edge points (unit, window axes) from the server's
 * `kiteHeading`: an angle in the kite's own frame as the rider sees it - 0 =
 * up toward the zenith, +90 = toward a larger azimuth (to the right), 180 =
 * down at the water. A kite flies where its leading edge points; parked at
 * the edge of the window it points +-90 (level, into the wind: wingtip over
 * wingtip). Overhead the frame follows the kite's azimuth.
 */
export function kiteNoseVector(azimuthDeg: number, elevationDeg: number, headingDeg: number, out: WindowVec): WindowVec {
  const a = deg2rad(azimuthDeg);
  const e = deg2rad(clamp(elevationDeg, 0, 90));
  const h = deg2rad(headingDeg);
  const ca = Math.cos(a);
  const sa = Math.sin(a);
  const se = Math.sin(e);
  const ch = Math.cos(h);
  const sh = Math.sin(h);
  out.d = -ch * se * ca - sh * sa;
  out.r = -ch * se * sa + sh * ca;
  out.u = ch * Math.cos(e);
  return out;
}

/** `kiteHeading` (deg) of a direction at a kite's spot: the inverse of {@link kiteNoseVector}. */
export function kiteHeadingOf(v: WindowVec, azimuthDeg: number, elevationDeg: number): number {
  const a = deg2rad(azimuthDeg);
  const e = deg2rad(clamp(elevationDeg, 0, 90));
  const ca = Math.cos(a);
  const sa = Math.sin(a);
  const se = Math.sin(e);
  const up = -v.d * se * ca - v.r * se * sa + v.u * Math.cos(e);
  const right = -v.d * sa + v.r * ca;
  return Math.atan2(right, up) * RAD2DEG;
}

/**
 * `kiteHeading` (deg) of a kite sitting parked at (azimuth, elevation) in a
 * window the apparent wind has turned by `shiftDeg`: level and into the wind
 * (wingtip over wingtip), overhead wings level. As the server's KiteFlight.parkedNose.
 */
export function parkedKiteHeading(azimuthDeg: number, elevationDeg: number, shiftDeg = 0): number {
  const rel = azimuthDeg - shiftDeg;
  const low = rel >= 0 ? 90 : -90;
  const t = clamp((elevationDeg - 70) / 18, 0, 1);
  const k = t * t * (3 - 2 * t);
  return signedAngleDelta(0, low + signedAngleDelta(low, rel) * k);
}

/** Health-bar colour shared by the 2D bar and the 3D label bar. */
export function healthColor(fraction: number): string {
  if (fraction < 0.3) {
    return '#ff5c5c';
  }
  if (fraction < 0.6) {
    return '#ffd166';
  }
  return '#5fd98a';
}

/**
 * True when the key event comes from a text field / select / editable element,
 * so the view must not steal (or preventDefault) the keystroke.
 */
export function isEditableTarget(target: EventTarget | null): boolean {
  const el = target as HTMLElement | null;
  if (!el || typeof el.tagName !== 'string') {
    return false;
  }
  const tag = el.tagName;
  return tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT' || el.isContentEditable === true;
}

/**
 * Starts a new path holding a rounded rectangle. Uses the native
 * `ctx.roundRect` where available and an arcTo fallback for older browsers
 * (Safari < 16, Firefox < 112).
 */
export function roundRectPath(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  w: number,
  h: number,
  r: number,
): void {
  const rr = Math.max(0, Math.min(r, w / 2, h / 2));
  ctx.beginPath();
  if (typeof ctx.roundRect === 'function') {
    ctx.roundRect(x, y, w, h, rr);
    return;
  }
  ctx.moveTo(x + rr, y);
  ctx.arcTo(x + w, y, x + w, y + h, rr);
  ctx.arcTo(x + w, y + h, x, y + h, rr);
  ctx.arcTo(x, y + h, x, y, rr);
  ctx.arcTo(x, y, x + w, y, rr);
  ctx.closePath();
}

/** Device pixel ratio, defaulting to 1 where the browser reports none. */
export function devicePixelRatio(): number {
  return typeof window !== 'undefined' && window.devicePixelRatio > 0 ? window.devicePixelRatio : 1;
}

/**
 * Logs render-loop errors without flooding the console: at most one entry per
 * interval, with a count of the errors swallowed in between. Keeps a single bad
 * frame from killing the loop while still surfacing the problem.
 */
export class ThrottledErrorLog {
  private lastAt = Number.NEGATIVE_INFINITY;
  private suppressed = 0;

  constructor(
    private readonly label: string,
    private readonly intervalMs = 5000,
  ) {}

  report(err: unknown): void {
    const now = typeof performance !== 'undefined' ? performance.now() : Date.now();
    if (now - this.lastAt < this.intervalMs) {
      this.suppressed++;
      return;
    }
    const extra = this.suppressed ? ` (+${this.suppressed} suppressed)` : '';
    console.error(`[${this.label}] frame error${extra}`, err);
    this.lastAt = now;
    this.suppressed = 0;
  }
}
