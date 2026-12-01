// Night sky shared by the 2D and 3D renderers: fills the frame's Environment
// with the moon (position, phase, light) and the star visibility, lifts the
// night a little by moonlight, and holds the pure maths of the moon disc's
// phase shading (mirrored by the 3D shader). No three.js, no Angular.
import { WeatherState } from '../../../store/simulation/simulation.models';
import { moonIllumination, moonPhase, moonPosition, moonlight } from './moon';
import { Environment, Rgb, smoothstep } from './weather-visuals';

/** 2D night tint at full moonlight: a cool, lighter blue than the moonless night. */
const MOON_TINT_2D: Rgb = [0.52, 0.62, 0.86];
/** How far a full moonlight moves the 2D tint toward {@link MOON_TINT_2D}. */
const MOON_TINT_STRENGTH = 0.45;
/** Moonlit night sky (zenith, horizon) and silver-lined clouds. */
const MOON_SKY_TOP: Rgb = [0.07, 0.11, 0.2];
const MOON_SKY_HORIZON: Rgb = [0.12, 0.17, 0.28];
const MOON_CLOUD: Rgb = [0.5, 0.56, 0.68];
/** Half-width of the soft terminator on the moon disc (in dot(n, L) units). */
export const MOON_TERMINATOR = 0.04;

/**
 * Adds the moon and the stars to an environment already filled by
 * `computeEnvironment` (call it right after, every frame): moon position,
 * phase and moonlight, star visibility, and a cool moonlit lift of the night
 * (2D tint, sky, clouds). By day the moonlight is zero and nothing but the
 * moon's position and phase changes.
 */
export function applyNightSky(env: Environment, weather: WeatherState | null, seed: number): Environment {
  const phase = moonPhase(weather?.gameMinutes ?? 0, Number.isFinite(seed) ? seed : 0);
  env.moonPhase = phase;
  moonPosition(env.timeOfDay, phase, env.moon);
  const night = 1 - env.daylight;
  const fogAmount = smoothstep(0.1, 0.8, env.fog);
  const cover = Math.max(clamp01(weather?.cloudCover ?? 0), env.overcast);
  env.moonlight = moonlight(phase, env.moon.elevation, cover, night) * (1 - 0.6 * fogAmount);
  env.stars = starVisibility(
    env.sun.elevation,
    env.overcast,
    clamp01(weather?.cloudCover ?? 0),
    env.fog,
    moonWash(phase, env.moon.elevation),
  );
  const m = env.moonlight;
  if (m > 0) {
    moonlitTint(env.tint2D, m);
    lift(env.skyTop, MOON_SKY_TOP, 0.4 * m);
    lift(env.fogColor, MOON_SKY_HORIZON, 0.35 * m * (1 - fogAmount));
    lift(env.cloudLight, MOON_CLOUD, 0.35 * m);
  }
  return env;
}

/**
 * Lifts a 2D night tint toward a cool moonlit blue by `light` (0..1, the
 * environment's moonlight). Only ever brightens; no light, no change.
 */
export function moonlitTint(tint: Rgb, light: number): Rgb {
  return lift(tint, MOON_TINT_2D, MOON_TINT_STRENGTH * clamp01(light));
}

/** How much a bright moon washes out the stars 0..1 (lit fraction while it is up). */
export function moonWash(phase: number, moonElevation: number): number {
  return moonIllumination(phase) * smoothstep(-0.05, 0.2, moonElevation);
}

/**
 * Star field visibility 0..1: fades in after sunset as the sky darkens, gone
 * under heavy cloud, overcast and fog, dimmer when a bright moon is up (`wash`
 * from {@link moonWash}).
 */
export function starVisibility(sunElevation: number, overcast: number, cloudCover: number, fog: number, wash: number): number {
  const dark = smoothstep(-0.03, -0.2, sunElevation);
  const clear = (1 - smoothstep(0.45, 0.95, cloudCover)) * (1 - smoothstep(0.15, 0.65, overcast));
  const clearAir = 1 - smoothstep(0.05, 0.45, fog);
  return dark * clear * clearAir * (1 - 0.45 * clamp01(wash));
}

// ---- moon disc shading -----------------------------------------------------------

export interface Vec3 {
  x: number;
  y: number;
  z: number;
}

/**
 * Direction toward the sun in the moon disc's frame (x right and y up on the
 * screen, z toward the viewer) for a phase: the elongation 2π·phase sets how
 * far the sun is behind the moon (new: z = −1, full: z = +1), and the sideways
 * part points at the bright limb (`limbX`, `limbY`, see {@link brightLimb}).
 * A sphere lit from this direction shows exactly {@link moonIllumination}.
 */
export function moonShadingLight(phase: number, limbX: number, limbY: number, out: Vec3 = { x: 0, y: 0, z: 0 }): Vec3 {
  const e = 2 * Math.PI * (phase - Math.floor(phase));
  const side = Math.abs(Math.sin(e));
  const len = Math.hypot(limbX, limbY);
  const ux = len > 1e-6 ? limbX / len : 1;
  const uy = len > 1e-6 ? limbY / len : 0;
  out.x = ux * side;
  out.y = uy * side;
  out.z = -Math.cos(e);
  return out;
}

/**
 * Lit share 0..1 of the moon disc at (u, v) in its unit circle (outside: 0)
 * for the light from {@link moonShadingLight}: the sphere normal against the
 * light, with a soft terminator. The 3D shader does the same per pixel.
 */
export function moonShade(u: number, v: number, light: Vec3): number {
  const r2 = u * u + v * v;
  if (r2 > 1) {
    return 0;
  }
  const d = u * light.x + v * light.y + Math.sqrt(1 - r2) * light.z;
  return smoothstep(-MOON_TERMINATOR, MOON_TERMINATOR, d);
}

/**
 * Screen direction (camera right, up) of the moon's bright limb: the sun's
 * direction projected onto the plane facing the viewer at the moon, so the
 * lit side always faces the sun (also a sun below the horizon). All vectors
 * are unit, in the same (scene) frame. Falls back to (1, 0) when the sun is
 * straight behind or in front of the moon.
 */
export function brightLimb(moonDir: Vec3, sunDir: Vec3, right: Vec3, up: Vec3, out = { x: 1, y: 0 }): { x: number; y: number } {
  const d = sunDir.x * moonDir.x + sunDir.y * moonDir.y + sunDir.z * moonDir.z;
  const px = sunDir.x - d * moonDir.x;
  const py = sunDir.y - d * moonDir.y;
  const pz = sunDir.z - d * moonDir.z;
  const x = px * right.x + py * right.y + pz * right.z;
  const y = px * up.x + py * up.y + pz * up.z;
  const len = Math.hypot(x, y);
  if (len < 1e-6) {
    out.x = 1;
    out.y = 0;
  } else {
    out.x = x / len;
    out.y = y / len;
  }
  return out;
}

// ---- helpers ---------------------------------------------------------------------

/** Moves `c` toward `target` by `k`, per channel and only upward (never darkens). */
function lift(c: Rgb, target: Rgb, k: number): Rgb {
  if (!(k > 0)) {
    return c;
  }
  const t = Math.min(1, k);
  for (let i = 0; i < 3; i++) {
    const v = c[i] + (target[i] - c[i]) * t;
    if (v > c[i]) {
      c[i] = v;
    }
  }
  return c;
}

function clamp01(v: number): number {
  return v < 0 ? 0 : v > 1 ? 1 : Number.isFinite(v) ? v : 0;
}
