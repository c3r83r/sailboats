// Presentation helpers for weather: labels, icons, units. No Angular, no three.js.
import { CloudGenus, Season, WeatherPace, WeatherRegime, WeatherSettings, WeatherState } from '../../../store/simulation/simulation.models';
import { daysToFullMoon, moonPhaseLabel } from '../render/moon';

/**
 * The physics runs on "game knots" (a fair breeze is ~6, a gale ~13). The HUD
 * shows realistic knots so boat speed (up to ~10 kn) and wind read naturally.
 */
export const WIND_DISPLAY_SCALE = 2.5;

export function displayKnots(gameKnots: number): number {
  return gameKnots * WIND_DISPLAY_SCALE;
}

/** Beaufort number for a wind speed in (display) knots. */
export function beaufort(knots: number): number {
  const limits = [1, 4, 7, 11, 17, 22, 28, 34, 41, 48, 56, 64];
  const idx = limits.findIndex((limit) => knots < limit);
  return idx === -1 ? 12 : idx;
}

export const REGIME_LABELS: Record<WeatherRegime, string> = {
  calm: 'Słaby wiatr',
  fair: 'Słonecznie',
  breezy: 'Wietrznie',
  overcast: 'Pochmurno',
  showers: 'Przelotne opady',
  thunderstorm: 'Burza',
  gale: 'Sztorm',
  hurricane: 'Huragan',
  fog: 'Mgła',
};

export const REGIME_ICONS: Record<WeatherRegime, string> = {
  calm: '☀️',
  fair: '🌤️',
  breezy: '🌬️',
  overcast: '☁️',
  showers: '🌦️',
  thunderstorm: '⛈️',
  gale: '🌊',
  hurricane: '🌀',
  fog: '🌫️',
};

export const PACE_LABELS: Record<WeatherPace, string> = {
  slow: 'powolna',
  dynamic: 'dynamiczna',
  very_dynamic: 'bardzo dynamiczna',
};

export const WARNING_LABELS: Record<string, string> = {
  thunderstorm: 'Ostrzeżenie: burza z wyładowaniami',
  gale: 'Ostrzeżenie: sztorm — zrefuj żagle',
  hurricane: 'Ostrzeżenie: huragan — zejdź z wody albo zrefuj do minimum',
  fog: 'Mgła — ograniczona widoczność',
};

/**
 * What the clouds the server names in the sky tell a sailor (podręcznik
 * s. 132-139, ABC kite s. 39 and 46).
 */
export const CLOUD_LABELS: Record<CloudGenus, string> = {
  cumulonimbus: 'Cumulonimbus — burza, szkwały',
  nimbostratus: 'Nimbostratus — ciągłe opady',
  congestus: 'Cumulusy wypiętrzone — przelotne opady',
  cirrocumulus: 'Cirrocumulusy — może zbliżać się chłodny front',
  altostratus: 'Altostratus — ciepły front blisko, wkrótce opady',
  cirrostratus: 'Cirrostratus (halo) — ciepły front coraz bliżej',
  cirrus: 'Cirrusy — może zbliżać się ciepły front',
  stratocumulus: 'Stratocumulusy — bez opadów',
  stratus: 'Stratus — wilgotne, stabilne powietrze',
  cumulus: 'Cumulusy — chmury dobrej pogody',
};

export const CLEAR_SKY_LABEL = 'Bezchmurnie';
/** The panel names this many clouds at most: the most telling ones, as the server orders them. */
export const SKY_LABELS_MAX = 2;

/**
 * The clouds in the sky, named as the server lists them (a clear sky is
 * {@link CLEAR_SKY_LABEL}); nothing when an older server does not say.
 */
export function skyLabels(weather: Pick<WeatherState, 'sky'> | null | undefined, max = SKY_LABELS_MAX): string[] {
  const sky = weather?.sky;
  if (!sky) {
    return [];
  }
  if (!sky.length) {
    return [CLEAR_SKY_LABEL];
  }
  return sky.slice(0, max).map((genus) => CLOUD_LABELS[genus] ?? genus);
}

/**
 * Barometer tendency thresholds in hPa per game hour. The model's fronts sweep
 * 10-30 hPa within minutes of game time (a game hour lasts ten real minutes),
 * so real-world thresholds (~2 hPa/h is a fast fall) would fire on every change
 * of weather. On the game scale a fast fall comes before showers, a storm or a
 * gale (podręcznik s. 143: a fast fall announces a gale). Kept in sync with
 * WeatherModelTest.
 */
export const PRESSURE_CHANGE = 5;
export const PRESSURE_FAST_CHANGE = 12;

export type PressureTendency = 'fast_fall' | 'fall' | 'steady' | 'rise' | 'fast_rise';

export function pressureTendency(trend: number): PressureTendency {
  if (!Number.isFinite(trend)) return 'steady';
  if (trend <= -PRESSURE_FAST_CHANGE) return 'fast_fall';
  if (trend <= -PRESSURE_CHANGE) return 'fall';
  if (trend >= PRESSURE_FAST_CHANGE) return 'fast_rise';
  if (trend >= PRESSURE_CHANGE) return 'rise';
  return 'steady';
}

export const TENDENCY_LABELS: Record<PressureTendency, string> = {
  fast_fall: 'spada szybko',
  fall: 'spada',
  steady: 'stałe',
  rise: 'rośnie',
  fast_rise: 'rośnie szybko',
};

export const TENDENCY_ARROWS: Record<PressureTendency, string> = {
  fast_fall: '⇊',
  fall: '↘',
  steady: '→',
  rise: '↗',
  fast_rise: '⇈',
};

/** Order used in the weather pickers (fixed weather, and the start of changing weather). */
export const REGIME_ORDER: WeatherRegime[] = [
  'fair',
  'calm',
  'breezy',
  'overcast',
  'showers',
  'thunderstorm',
  'gale',
  'hurricane',
  'fog',
];

export const PACE_ORDER: WeatherPace[] = ['slow', 'dynamic', 'very_dynamic'];

/**
 * Short label for the lake browser, e.g. "🔄 zmienna (dynamiczna)",
 * "🔄 zmienna (powolna), od: 🌀 huragan" or "⛈️ stała: burza".
 */
export function settingsLabel(settings: WeatherSettings | undefined | null): string {
  if (!settings) {
    return '';
  }
  const regime = settings.regime && REGIME_LABELS[settings.regime] ? settings.regime : null;
  if (settings.mode === 'fixed' && regime) {
    return `${REGIME_ICONS[regime]} stała: ${REGIME_LABELS[regime].toLowerCase()}`;
  }
  const changing = `🔄 zmienna (${PACE_LABELS[settings.pace ?? 'dynamic'] ?? PACE_LABELS.dynamic})`;
  return regime ? `${changing}, od: ${REGIME_ICONS[regime]} ${REGIME_LABELS[regime].toLowerCase()}` : changing;
}

// ---- seasons ------------------------------------------------------------------------

/** Seasons in the order the new-lake panel offers them (spring and autumn can slot in here). */
export const SEASON_ORDER: Season[] = ['summer', 'winter'];

export const SEASON_LABELS: Record<Season, string> = {
  summer: 'Lato',
  winter: 'Zima',
};

export const SEASON_ICONS: Record<Season, string> = {
  summer: '☀️',
  winter: '❄️',
};

/** One line on what the season means, for the new-lake panel. */
export const SEASON_HINTS: Record<Season, string> = {
  summer: 'Otwarta woda: jachty, łódki, deski i skuter.',
  winter: 'Zamarznięte jezioro: gładka tafla lodu bez fal, bojery oraz windsurfing i kite na łyżwach. Mróz i śnieg zamiast deszczu.',
};

/** Short season badge for the lake browser, e.g. "❄️ zima" (summer lakes, the default, show nothing). */
export function seasonLabel(season: Season | undefined | null): string {
  return season && season !== 'summer' ? `${SEASON_ICONS[season]} ${SEASON_LABELS[season].toLowerCase()}` : '';
}

/** Regimes that read differently when the precipitation is snow (the rest keep their names). */
const SNOW_LABELS: Partial<Record<WeatherRegime, string>> = {
  fair: 'Słonecznie, mróz',
  overcast: 'Opady śniegu',
  showers: 'Przelotny śnieg',
  thunderstorm: 'Burza śnieżna',
  gale: 'Zamieć',
};

const SNOW_ICONS: Partial<Record<WeatherRegime, string>> = {
  overcast: '🌨️',
  showers: '🌨️',
  thunderstorm: '🌨️',
  gale: '🌬️',
};

/** Whether this weather's precipitation falls as snow (a winter lake). */
export function isSnow(weather: Pick<WeatherState, 'precipitation'> | null | undefined): boolean {
  return weather?.precipitation === 'snow';
}

export function regimeLabel(regime: WeatherRegime, snow = false): string {
  return (snow && SNOW_LABELS[regime]) || REGIME_LABELS[regime] || regime;
}

export function regimeIcon(regime: WeatherRegime, snow = false): string {
  return (snow && SNOW_ICONS[regime]) || REGIME_ICONS[regime] || '';
}

/** "HH:MM" for a fractional hour of day. */
export function clock(hourOfDay: number): string {
  const h = ((hourOfDay % 24) + 24) % 24;
  const hh = Math.floor(h);
  const mm = Math.floor((h - hh) * 60);
  return `${hh.toString().padStart(2, '0')}:${mm.toString().padStart(2, '0')}`;
}

/** 16-point compass name for the direction the wind comes FROM (input: blows-toward heading). */
export function windFromName(windDirection: number): string {
  // Simulation headings: 0 = east (+x), 90 = south (+y, down the screen).
  const from = (((windDirection + 180) % 360) + 360) % 360;
  // Convert to a geographic bearing (0 = north, clockwise).
  const bearing = (from + 90) % 360;
  const names = ['N', 'NNE', 'NE', 'ENE', 'E', 'ESE', 'SE', 'SSE', 'S', 'SSW', 'SW', 'WSW', 'W', 'WNW', 'NW', 'NNW'];
  return names[Math.round(bearing / 22.5) % 16];
}

/**
 * Moon line for the HUD, e.g. "🌔 przybywający garb · pełnia za 1,5 dnia"
 * (half-day steps; just the name while the moon is full).
 */
export function moonPhaseText(phase: number): string {
  const { name, icon } = moonPhaseLabel(phase);
  if (name === 'pełnia') {
    return `${icon} ${name}`;
  }
  return `${icon} ${name} · pełnia za ${daysText(daysToFullMoon(phase))}`;
}

/** "1 dzień", "3 dni", "1,5 dnia" (Polish, rounded to half a day). */
export function daysText(days: number): string {
  const d = Math.round(Math.max(0, days) * 2) / 2;
  if (d % 1 !== 0) {
    return `${String(d).replace('.', ',')} dnia`;
  }
  return d === 1 ? '1 dzień' : `${d} dni`;
}
