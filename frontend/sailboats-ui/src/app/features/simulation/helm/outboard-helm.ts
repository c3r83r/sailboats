// Keelboat outboard lever: R / V move it one notch up / down through full
// astern, half astern, neutral, half ahead and full ahead (O lowers / raises
// the motor, P starts / stops it - see the game shell). Pure functions, no Angular.
import { clamp } from '../shared/sim-math';

/** One notch of the lever. */
export const OUTBOARD_NOTCH = 0.5;

/**
 * The lever one notch up (R, `up`) or down (V): from neutral V gives half
 * astern, then full astern. From between two notches it goes to the next one that way.
 */
export function stepOutboardThrottle(throttle: number | undefined, up: boolean): number {
  const now = throttle !== undefined && Number.isFinite(throttle) ? clamp(throttle, -1, 1) : 0;
  const at = now / OUTBOARD_NOTCH;
  const notch = up ? Math.floor(at + 1e-9) + 1 : Math.ceil(at - 1e-9) - 1;
  return clamp(notch * OUTBOARD_NOTCH, -1, 1) + 0; // + 0: never a negative zero
}

/** Lever position in words for the deck: CAŁA / PÓŁ WSTECZ, LUZ, PÓŁ / CAŁA NAPRZÓD. */
export function outboardThrottleText(throttle: number): string {
  const t = Number.isFinite(throttle) ? throttle : 0;
  if (t <= -0.75) return 'CAŁA WSTECZ';
  if (t <= -0.05) return 'PÓŁ WSTECZ';
  if (t < 0.05) return 'LUZ';
  return t < 0.75 ? 'PÓŁ NAPRZÓD' : 'CAŁA NAPRZÓD';
}

/** The same in one word for the header chip: astern simply WSTECZ, as on the jet ski. */
export function outboardThrottleShort(throttle: number): string {
  const t = Number.isFinite(throttle) ? throttle : 0;
  if (t <= -0.05) return 'WSTECZ';
  if (t < 0.05) return 'LUZ';
  return t < 0.75 ? 'PÓŁ' : 'CAŁA';
}
