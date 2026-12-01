// Shared math helpers for the helm model and the 2D/3D renderers.
// Angles are in degrees unless the name says otherwise. Headings follow the
// backend convention: 0 = +x (east on screen), 90 = +y (down the screen).

export const DEG2RAD = Math.PI / 180;
export const RAD2DEG = 180 / Math.PI;

export function clamp(value: number, min: number, max: number): number {
  return value < min ? min : value > max ? max : value;
}

export function clamp01(value: number): number {
  return clamp(value, 0, 1);
}

export function deg2rad(deg: number): number {
  return deg * DEG2RAD;
}

export function rad2deg(rad: number): number {
  return rad * RAD2DEG;
}

/** Normalizes an angle to [0, 360). */
export function normalizeDeg(deg: number): number {
  const n = deg % 360;
  return n < 0 ? n + 360 : n;
}

/** Signed shortest difference `to - from`, in (-180, 180]. */
export function signedAngleDelta(from: number, to: number): number {
  let d = (to - from) % 360;
  if (d <= -180) d += 360;
  else if (d > 180) d -= 360;
  return d;
}

/** Absolute shortest angle between two directions, in [0, 180]. */
export function angleDiff(a: number, b: number): number {
  const d = Math.abs((((a - b) % 360) + 360) % 360);
  return d > 180 ? 360 - d : d;
}

/** Signed shortest difference between two angles in radians, in (-PI, PI]. */
export function signedRadDelta(from: number, to: number): number {
  let d = (to - from) % (Math.PI * 2);
  if (d <= -Math.PI) d += Math.PI * 2;
  else if (d > Math.PI) d -= Math.PI * 2;
  return d;
}

/**
 * Angle between the bow and the direction the wind comes FROM:
 * 0 = head to wind, 90 = beam reach, 180 = dead run.
 */
export function pointOfSailBeta(headingDeg: number, windDirectionDeg: number): number {
  return angleDiff(headingDeg, windDirectionDeg + 180);
}

/** Unit vector the wind blows TOWARD (backend `windDirection` convention). */
export function windVector(windDirectionDeg: number): { x: number; y: number } {
  const r = windDirectionDeg * DEG2RAD;
  return { x: Math.cos(r), y: Math.sin(r) };
}

/** Frame-rate independent exponential smoothing factor for rate `k` (1/s). */
export function smoothingFactor(k: number, dtSeconds: number): number {
  return 1 - Math.exp(-k * dtSeconds);
}

/** Moves `value` toward `target` by at most `step`. */
export function approach(value: number, target: number, step: number): number {
  if (Math.abs(target - value) <= step) {
    return target;
  }
  return value + Math.sign(target - value) * step;
}

/** Stable unsigned 32-bit hash of an id (Java-style `h * 31 + c`). */
export function hashId(id: string): number {
  let h = 0;
  for (let i = 0; i < id.length; i++) {
    h = (h * 31 + id.charCodeAt(i)) >>> 0;
  }
  return h;
}

/**
 * Stable 0..359 identity hue of a boat or rider id: its 2D flag, 3D burgee and
 * hull trim, and the colours of its sail or kite design. The hash is mixed
 * first, so ids that differ only at the end - a town's riders,
 * `local:<port>:0..5` - still get hues all round the colour wheel.
 */
export function hueFromId(id: string): number {
  return mixHash(hashId(id)) % 360;
}

/** murmur3's 32-bit finaliser: every bit of `h` reaches every bit of the result. */
export function mixHash(h: number): number {
  let x = h >>> 0;
  x ^= x >>> 16;
  x = Math.imul(x, 0x85ebca6b) >>> 0;
  x ^= x >>> 13;
  x = Math.imul(x, 0xc2b2ae35) >>> 0;
  x ^= x >>> 16;
  return x >>> 0;
}
