// Moon for the game sky: an 8-game-day phase cycle (a full lunar month would be
// ~5 real days with our 4-hour day, too slow to ever catch a full moon), a path
// like the sun's but lagging it by the phase, and how much light it gives.
// Pure functions, shared by the 2D and 3D renderers and the weather panel.
import { SunPosition, sunPosition } from './weather-visuals';

/** Length of the lunar cycle in game days. */
export const MOON_CYCLE_DAYS = 8;
const MINUTES_PER_DAY = 24 * 60;

/**
 * Moon phase 0..1 (0 = new, 0.25 = first quarter, 0.5 = full, 0.75 = last
 * quarter). Deterministic per lake: the game minutes since the lake opened plus
 * a seed-based offset, so every player sees the same moon.
 */
export function moonPhase(gameMinutes: number, seed: number): number {
  const offset = fract(Math.abs(Math.sin(seed * 12.9898) * 43758.5453));
  const t = (Number.isFinite(gameMinutes) ? gameMinutes : 0) / (MOON_CYCLE_DAYS * MINUTES_PER_DAY);
  return fract(t + offset);
}

/** Lit fraction of the disc, 0 (new) .. 1 (full). */
export function moonIllumination(phase: number): number {
  return (1 - Math.cos(2 * Math.PI * phase)) / 2;
}

/** True while the lit side grows (new -> full). */
export function moonWaxing(phase: number): boolean {
  return fract(phase) < 0.5;
}

/**
 * Moon position for a game hour: it follows the sun's arc, lagging it by
 * phase x 24 h (new moon rises with the sun, full moon at sunset, highest
 * around 1:00).
 */
export function moonPosition(timeOfDay: number, phase: number, out: SunPosition = { elevation: 0, azimuth: 0 }): SunPosition {
  let lagged = timeOfDay - fract(phase) * 24;
  lagged = ((lagged % 24) + 24) % 24;
  return sunPosition(lagged, out);
}

/**
 * Moonlight strength 0..1 for the scene: lit fraction x height above the
 * horizon x clear sky. Zero by day (the caller passes the night factor).
 */
export function moonlight(phase: number, elevation: number, cloudCover: number, night: number): number {
  if (elevation <= 0 || night <= 0) {
    return 0;
  }
  const height = Math.min(1, Math.sin(elevation) * 2.5);
  const clear = 1 - 0.85 * Math.max(0, Math.min(1, cloudCover));
  return moonIllumination(phase) * height * clear * Math.max(0, Math.min(1, night));
}

/** Polish phase name and emoji for the HUD. */
export function moonPhaseLabel(phase: number): { name: string; icon: string } {
  const names: [string, string][] = [
    ['nów', '🌑'],
    ['przybywający sierp', '🌒'],
    ['pierwsza kwadra', '🌓'],
    ['przybywający garb', '🌔'],
    ['pełnia', '🌕'],
    ['ubywający garb', '🌖'],
    ['ostatnia kwadra', '🌗'],
    ['ubywający sierp', '🌘'],
  ];
  const i = Math.round(fract(phase) * 8) % 8;
  return { name: names[i][0], icon: names[i][1] };
}

/** Game days until the next full moon (0 while it is full). */
export function daysToFullMoon(phase: number): number {
  const d = fract(0.5 - fract(phase));
  return d * MOON_CYCLE_DAYS;
}

function fract(v: number): number {
  return v - Math.floor(v);
}
