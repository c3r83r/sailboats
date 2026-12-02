import { WeatherState } from '../../../../store/simulation/simulation.models';
import { smoothstep } from '../weather-visuals';

/** How wild the sky looks beyond the plain cloud cover, from the (smoothly changing) weather. */
export interface SkyMood {
  /** Dark storm ceiling 0..1: heavy rain under thick cloud (thunderstorm), gale and hurricane winds. */
  storm: number;
  /** Low, ragged deck racing with the wind 0..1 (gale, hurricane). */
  scud: number;
}

export function createSkyMood(): SkyMood {
  return { storm: 0, scud: 0 };
}

/**
 * The storm look of the sky from the weather's continuous values (never the
 * regime name, which switches at once): rain under a thick cover darkens the
 * ceiling (a thunderstorm, steady rain from an overcast), gale-force wind
 * under a full cover brings a low scud deck, a hurricane the darkest sky.
 * Allocation-free: fills and returns `out`.
 */
export function skyMood(weather: WeatherState | null, out: SkyMood): SkyMood {
  if (!weather) {
    out.storm = 0;
    out.scud = 0;
    return out;
  }
  const cover = Math.max(0, Math.min(1, weather.cloudCover));
  const rain = Math.max(0, Math.min(1, weather.rain));
  const wind = Math.max(0, weather.windKnots);
  const gale = smoothstep(9, 16, wind) * smoothstep(0.55, 0.9, cover);
  out.scud = gale;
  const rainDark = rain * smoothstep(0.5, 0.9, cover) * 0.9;
  const windDark = gale * 0.6 + 0.4 * smoothstep(16, 26, wind) * cover;
  out.storm = Math.min(1, Math.max(rainDark, windDark));
  return out;
}
