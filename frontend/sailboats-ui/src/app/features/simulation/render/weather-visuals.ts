// Weather & time-of-day visuals shared by the 2D canvas and the 3D scene (no
// three.js). Everything here turns the server's `WeatherState` into numbers a
// renderer can use directly: sun position, light and sky colours, fog, local
// rain, drifting cloud positions, and which lightning strikes are new.

import { CloudCell, LightningStrike, WeatherState } from '../../../store/simulation/simulation.models';

export type Rgb = [number, number, number];

/** Game hours of sunrise / sunset (the sun is up for 15 h). */
export const SUNRISE_HOUR = 5.5;
export const SUNSET_HOUR = 20.5;
/** Midday sun at ~55° (a Masurian summer noon), lower in the morning and evening. */
const MAX_SUN_ELEVATION = (55 * Math.PI) / 180;
const MAX_SUN_DEPRESSION = (35 * Math.PI) / 180;
/** Visibility (world units) of perfectly clear air — the server's maximum. */
export const CLEAR_VISIBILITY = 40;
/** Cloud drift is extrapolated at most this long past the last weather update. */
const MAX_EXTRAPOLATION_S = 5;

/** Mild default weather (late morning, fair, no cloud decks) used before the first update. */
const DEFAULT_WEATHER = {
  timeOfDay: 11,
  cloudCover: 0.3,
  rain: 0,
  fog: 0,
  visibility: CLEAR_VISIBILITY,
  stratus: 0,
  altostratus: 0,
};

// ---- sun -------------------------------------------------------------------------

export interface SunPosition {
  /** Radians above (+) or below (−) the horizon. */
  elevation: number;
  /**
   * Horizontal direction TOWARD the sun, radians in the world convention
   * (0 = +x east, PI/2 = +y south): east at sunrise, south at noon, west at sunset.
   */
  azimuth: number;
}

/** Sun position for a game hour (0..24): up from 5:30 to 20:30, highest at 13:00. */
export function sunPosition(timeOfDay: number, out: SunPosition = { elevation: 0, azimuth: 0 }): SunPosition {
  const t = ((timeOfDay % 24) + 24) % 24;
  const dayLength = SUNSET_HOUR - SUNRISE_HOUR;
  if (t >= SUNRISE_HOUR && t <= SUNSET_HOUR) {
    const phase = (t - SUNRISE_HOUR) / dayLength;
    out.elevation = MAX_SUN_ELEVATION * Math.sin(Math.PI * phase);
    out.azimuth = Math.PI * phase;
  } else {
    const nightLength = 24 - dayLength;
    const phase = (((t - SUNSET_HOUR) % 24) + 24) % 24 / nightLength;
    out.elevation = -MAX_SUN_DEPRESSION * Math.sin(Math.PI * phase);
    out.azimuth = Math.PI + Math.PI * phase;
  }
  return out;
}

// ---- environment ---------------------------------------------------------------

/**
 * Everything a renderer needs about light, sky and atmosphere for one frame.
 * Colours are linear-ish 0..1 RGB triplets (renderers convert as needed); the
 * object is reused every frame (see {@link computeEnvironment}).
 */
export interface Environment {
  timeOfDay: number;
  sun: SunPosition;
  /** 0 = night .. 1 = full daylight (twilight in between). */
  daylight: number;
  /** Direct sunlight strength 0..1 (low at dawn/dusk, gone under overcast). */
  sunlight: number;
  /** Sunrise / sunset glow 0..1. */
  warmth: number;
  /** How dull and grey the sky is 0..1 (cloud cover, layers, rain). */
  overcast: number;
  /** Lake-wide rain 0..1. */
  rain: number;
  /** Fog 0..1. */
  fog: number;
  /** Visibility in world units. */
  visibility: number;
  /** Lamps (lighthouses, windows) switched on 0..1. */
  lampsOn: number;
  /** Lightning flash 0..1 (set by the renderer, decays quickly). */
  flash: number;

  sunColor: Rgb;
  sunIntensity: number;
  /** Hemisphere (sky / ground) ambient light. */
  skyLight: Rgb;
  groundLight: Rgb;
  ambientIntensity: number;
  /** Sky dome zenith and horizon colours; the fog matches the horizon. */
  skyTop: Rgb;
  skyHorizon: Rgb;
  fogColor: Rgb;
  /** Linear fog range (world units), capped by the caller's view radius. */
  fogNear: number;
  fogFar: number;
  /** Lit cloud tops and shaded cloud bases. */
  cloudLight: Rgb;
  cloudShade: Rgb;
  /** Multiplier for the water colour (greyer under heavy cloud). */
  waterTint: Rgb;
  /** 2D: multiply tint for the whole scene (night blue, dusk warm, overcast grey). */
  tint2D: Rgb;
  /** 2D: strength of the fog veil 0..1 around the clear circle. */
  fogVeil: number;

  // Night sky, filled by `applyNightSky` (night-sky.ts) after computeEnvironment.
  /** Moon position (same convention as `sun`). */
  moon: SunPosition;
  /** Moon phase 0..1 (0 = new, 0.5 = full). */
  moonPhase: number;
  /** Moonlight strength 0..1: zero by day, at new moon, below the horizon; less under cloud. */
  moonlight: number;
  /** Star field visibility 0..1 (night, clear sky, dimmer under a bright moon). */
  stars: number;
}

export function createEnvironment(): Environment {
  return {
    timeOfDay: 12,
    sun: { elevation: 1, azimuth: Math.PI / 2 },
    daylight: 1,
    sunlight: 1,
    warmth: 0,
    overcast: 0,
    rain: 0,
    fog: 0,
    visibility: CLEAR_VISIBILITY,
    lampsOn: 0,
    flash: 0,
    sunColor: [1, 1, 1],
    sunIntensity: 1,
    skyLight: [1, 1, 1],
    groundLight: [0, 0, 0],
    ambientIntensity: 1,
    skyTop: [0, 0, 0],
    skyHorizon: [0, 0, 0],
    fogColor: [0, 0, 0],
    fogNear: 20,
    fogFar: 60,
    cloudLight: [1, 1, 1],
    cloudShade: [0.7, 0.7, 0.7],
    waterTint: [1, 1, 1],
    tint2D: [1, 1, 1],
    fogVeil: 0,
    moon: { elevation: -1, azimuth: 0 },
    moonPhase: 0,
    moonlight: 0,
    stars: 0,
  };
}

const C = (hex: string): Rgb => {
  const v = parseInt(hex.slice(1), 16);
  return [((v >> 16) & 255) / 255, ((v >> 8) & 255) / 255, (v & 255) / 255];
};

// Palette (sRGB 0..1). The "day" colours are the scene's original fair-weather
// look, so a fair midday reproduces it exactly.
const SKY_TOP_DAY = C('#5b93c7');
const SKY_TOP_DUSK = C('#41639a');
const SKY_TOP_NIGHT = C('#070d1d');
const SKY_TOP_GREY = C('#6c7681');
const HORIZON_DAY = C('#bcd7e8');
const HORIZON_DUSK = C('#f0a978');
const HORIZON_NIGHT = C('#16213a');
const HORIZON_GREY = C('#a3acb4');
const GREY_NIGHT = C('#1a1e25');
const FOG_DAY = C('#c9d1d6');
const SUN_DAY = C('#fff3d6');
const SUN_LOW = C('#ffb070');
const SKY_LIGHT_DAY = C('#dff1ff');
const SKY_LIGHT_NIGHT = C('#3a4f7a');
const SKY_LIGHT_GREY = C('#c8ced4');
const GROUND_DAY = C('#1e4258');
const GROUND_NIGHT = C('#0b1626');
const CLOUD_DAY = C('#ffffff');
const CLOUD_DUSK = C('#ffc79a');
const CLOUD_NIGHT = C('#2a3346');
const CLOUD_GREY = C('#aab2ba');
const CLOUD_BASE_DAY = C('#b9c2cc');
const CLOUD_BASE_GREY = C('#6b737c');
const CLOUD_BASE_NIGHT = C('#161b26');
const WATER_STORM = C('#c3ccd4');
const TINT_NIGHT = C('#4a5a8c');
const TINT_DUSK = C('#ffd9b0');
const WHITE: Rgb = [1, 1, 1];
const DAY_SUN_INTENSITY = 1.15;
const DAY_AMBIENT_INTENSITY = 1.05;

function mix(out: Rgb, a: Rgb, b: Rgb, t: number): Rgb {
  const k = t < 0 ? 0 : t > 1 ? 1 : t;
  out[0] = a[0] + (b[0] - a[0]) * k;
  out[1] = a[1] + (b[1] - a[1]) * k;
  out[2] = a[2] + (b[2] - a[2]) * k;
  return out;
}

function mixInto(out: Rgb, b: Rgb, t: number): Rgb {
  return mix(out, out, b, t);
}

export function smoothstep(e0: number, e1: number, x: number): number {
  const t = Math.max(0, Math.min(1, (x - e0) / (e1 - e0)));
  return t * t * (3 - 2 * t);
}

const scratch: Rgb = [0, 0, 0];

/**
 * Fills `out` with the light, sky and atmosphere for `weather` (or a fair
 * late morning when null). `maxViewDistance` caps the fog (the 3D view radius).
 * Allocation-free: call it every frame with the same `out`.
 */
export function computeEnvironment(weather: WeatherState | null, out: Environment, maxViewDistance = 66): Environment {
  const timeOfDay = weather?.timeOfDay ?? DEFAULT_WEATHER.timeOfDay;
  const cloudCover = clamp01(weather?.cloudCover ?? DEFAULT_WEATHER.cloudCover);
  const rain = clamp01(weather?.rain ?? DEFAULT_WEATHER.rain);
  const fog = clamp01(weather?.fog ?? DEFAULT_WEATHER.fog);
  const visibility = Math.max(1, weather?.visibility ?? DEFAULT_WEATHER.visibility);
  const stratus = clamp01(weather?.layers?.stratus ?? DEFAULT_WEATHER.stratus);
  const altostratus = clamp01(weather?.layers?.altostratus ?? DEFAULT_WEATHER.altostratus);

  out.timeOfDay = timeOfDay;
  sunPosition(timeOfDay, out.sun);
  const elev = out.sun.elevation;
  out.daylight = smoothstep(-0.12, 0.08, elev);
  const overcast = clamp01(
    smoothstep(0.3, 0.9, cloudCover) * 0.65 + stratus * 0.35 + altostratus * 0.1 + rain * 0.25 + fog * 0.3,
  );
  out.overcast = overcast;
  out.rain = rain;
  out.fog = fog;
  out.visibility = visibility;
  out.warmth = smoothstep(-0.12, 0.02, elev) * (1 - smoothstep(0.05, 0.4, elev)) * (1 - overcast * 0.85);
  out.sunlight = smoothstep(-0.03, 0.22, elev) * (1 - 0.82 * overcast);
  // Lamps come on at dusk, and early under a dark storm sky.
  out.lampsOn = clamp01(Math.max(1 - smoothstep(-0.04, 0.12, elev), overcast * rain * 0.6));

  const day = out.daylight;
  // Sun.
  mix(out.sunColor, SUN_LOW, SUN_DAY, smoothstep(0.03, 0.4, elev));
  out.sunIntensity = DAY_SUN_INTENSITY * out.sunlight;
  // Ambient: night moonlight blue, greyer under cloud, a little darker in rain.
  mix(out.skyLight, SKY_LIGHT_NIGHT, SKY_LIGHT_DAY, day);
  mixInto(out.skyLight, SKY_LIGHT_GREY, overcast * 0.6 * day);
  mix(out.groundLight, GROUND_NIGHT, GROUND_DAY, day);
  out.ambientIntensity = DAY_AMBIENT_INTENSITY * (0.22 + 0.78 * day) * (1 - 0.3 * overcast) * (1 - 0.15 * rain);

  // Sky: night → day, sunset glow, then grey overcast (dark grey at night).
  mix(out.skyTop, SKY_TOP_NIGHT, SKY_TOP_DAY, day);
  mixInto(out.skyTop, SKY_TOP_DUSK, out.warmth);
  mixInto(out.skyTop, mix(scratch, GREY_NIGHT, SKY_TOP_GREY, day), overcast * 0.9);
  mix(out.skyHorizon, HORIZON_NIGHT, HORIZON_DAY, day);
  mixInto(out.skyHorizon, HORIZON_DUSK, out.warmth);
  mixInto(out.skyHorizon, mix(scratch, GREY_NIGHT, HORIZON_GREY, day), overcast * 0.85);
  const stormDim = 1 - 0.3 * rain * overcast;
  scale(out.skyTop, stormDim);
  scale(out.skyHorizon, stormDim);

  // Fog: the sea fades into the horizon; thick fog turns it a pale grey.
  const fogAmount = smoothstep(0.1, 0.8, fog);
  mix(out.fogColor, out.skyHorizon, mix(scratch, GREY_NIGHT, FOG_DAY, day), fogAmount);
  out.fogFar = Math.max(6, Math.min(maxViewDistance, visibility * 1.65));
  out.fogNear = out.fogFar * (0.35 - 0.33 * fogAmount);

  // Clouds.
  mix(out.cloudLight, CLOUD_NIGHT, CLOUD_DAY, day);
  mixInto(out.cloudLight, CLOUD_DUSK, out.warmth);
  mixInto(out.cloudLight, mix(scratch, CLOUD_NIGHT, CLOUD_GREY, day), overcast * 0.7);
  mix(out.cloudShade, CLOUD_BASE_NIGHT, CLOUD_BASE_DAY, day);
  mixInto(out.cloudShade, mix(scratch, CLOUD_BASE_NIGHT, CLOUD_BASE_GREY, day), overcast);

  mix(out.waterTint, WHITE, WATER_STORM, overcast);

  // 2D multiply tint: night blue, warm dusk, grey and darker under heavy cloud.
  mix(out.tint2D, TINT_NIGHT, WHITE, day);
  mixInto(out.tint2D, TINT_DUSK, out.warmth * 0.55);
  scale(out.tint2D, 1 - 0.28 * overcast * day - 0.1 * overcast - 0.08 * rain);
  out.fogVeil = Math.min(0.85, smoothstep(0.15, 0.9, fog) * 0.85 + rain * 0.12);

  if (out.flash > 0) {
    // Lightning lights up everything for a moment.
    const f = Math.min(1, out.flash);
    mixInto(out.skyTop, WHITE, f * 0.35);
    mixInto(out.skyHorizon, WHITE, f * 0.3);
    mixInto(out.cloudLight, WHITE, f * 0.6);
    mixInto(out.cloudShade, WHITE, f * 0.5);
    out.ambientIntensity += f * 1.6;
  }
  return out;
}

function scale(c: Rgb, k: number): void {
  c[0] *= k;
  c[1] *= k;
  c[2] *= k;
}

function clamp01(v: number): number {
  return v < 0 ? 0 : v > 1 ? 1 : Number.isFinite(v) ? v : 0;
}

// ---- clouds & rain ---------------------------------------------------------------

/** Seconds since the weather state arrived, for extrapolating cloud drift (capped). */
export function weatherAge(receivedAtMs: number, nowMs: number): number {
  if (!(receivedAtMs > 0)) {
    return 0;
  }
  return Math.max(0, Math.min(MAX_EXTRAPOLATION_S, (nowMs - receivedAtMs) / 1000));
}

/** Current (extrapolated) cloud centre. */
export function cloudX(cell: CloudCell, ageS: number): number {
  return cell.x + (cell.vx || 0) * ageS;
}

export function cloudY(cell: CloudCell, ageS: number): number {
  return cell.y + (cell.vy || 0) * ageS;
}

/** Rain under one cell: full under the core, fading out toward its rim. */
export function cellRainAt(cell: CloudCell, ageS: number, x: number, y: number): number {
  if (!(cell.rain > 0) || !(cell.r > 0)) {
    return 0;
  }
  const d = Math.hypot(x - cloudX(cell, ageS), y - cloudY(cell, ageS)) / cell.r;
  return d >= 1.05 ? 0 : cell.rain * (1 - smoothstep(0.45, 1.05, d));
}

/**
 * Rain intensity 0..1 at a world point: the heaviest shower overhead, or the
 * lake-wide stratiform rain (rain × stratus cover) if that is heavier.
 */
export function localRain(weather: WeatherState | null, ageS: number, x: number, y: number): number {
  if (!weather) {
    return 0;
  }
  let r = clamp01(weather.rain) * clamp01(weather.layers?.stratus ?? 0);
  for (const cell of weather.clouds ?? []) {
    const c = cellRainAt(cell, ageS, x, y);
    if (c > r) {
      r = c;
    }
  }
  return clamp01(r);
}

// ---- lightning -------------------------------------------------------------------

const SEEN_MEMORY_MS = 30_000;
/** At most this many full-screen flashes per second (eye comfort). */
const MIN_FLASH_INTERVAL_MS = 500;

/**
 * Picks the strikes a renderer hasn't shown yet. The store may keep the same
 * strike list for a while (the server repeats strikes for a few seconds), so
 * strikes are identified by id; strikes already present when the view opens
 * are not replayed. Also rate-limits full-screen flashes.
 */
export class LightningTracker {
  /** Strikes that appeared in the last {@link ingest} (reused array). */
  readonly fresh: LightningStrike[] = [];
  private readonly seen = new Map<string, number>();
  private primed = false;
  private lastRef: readonly LightningStrike[] | null = null;
  private lastFlashAt = Number.NEGATIVE_INFINITY;

  ingest(strikes: readonly LightningStrike[] | null | undefined, nowMs: number): LightningStrike[] {
    this.fresh.length = 0;
    const list = strikes ?? [];
    if (list === this.lastRef) {
      return this.fresh;
    }
    this.lastRef = list;
    for (const s of list) {
      if (!this.seen.has(s.id)) {
        this.seen.set(s.id, nowMs);
        if (this.primed) {
          this.fresh.push(s);
        }
      }
    }
    this.primed = true;
    for (const [id, at] of this.seen) {
      if (nowMs - at > SEEN_MEMORY_MS) {
        this.seen.delete(id);
      }
    }
    return this.fresh;
  }

  /** True if a full-screen flash may fire now (and records it). */
  allowFlash(nowMs: number): boolean {
    if (nowMs - this.lastFlashAt < MIN_FLASH_INTERVAL_MS) {
      return false;
    }
    this.lastFlashAt = nowMs;
    return true;
  }
}
