// Renderer-agnostic helpers shared by the 2D canvas and the 3D (Three.js) view.
// Nothing in here may import three.js: the 2D view uses it too and the 3D view
// is lazy-loaded.

import { SailControl } from '../../../store/simulation/simulation.models';
import type { SailVisualState } from '../helm/helm-model';
import { clamp, pointOfSailBeta } from '../shared/sim-math';

export type { SailVisualState };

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
 * boat can legitimately move this far between two 20 Hz snapshots.
 */
export const TELEPORT_SNAP_DIST = 3;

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
