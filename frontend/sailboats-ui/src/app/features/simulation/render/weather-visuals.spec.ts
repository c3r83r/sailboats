import { CloudCell, WeatherState } from '../../../store/simulation/simulation.models';
import {
  CLEAR_VISIBILITY,
  LightningTracker,
  cellRainAt,
  cloudX,
  computeEnvironment,
  createEnvironment,
  localRain,
  sunPosition,
  weatherAge,
} from './weather-visuals';

function weather(over: Partial<WeatherState> = {}): WeatherState {
  return {
    gameMinutes: 0,
    timeOfDay: 13,
    regime: 'fair',
    windDirection: 90,
    windKnots: 6,
    gustKnots: 7,
    pressure: 1018,
    pressureTrend: 0,
    temperature: 18,
    cloudCover: 0.3,
    rain: 0,
    fog: 0,
    visibility: CLEAR_VISIBILITY,
    waveHeight: 0.3,
    wavePeriod: 3.1,
    layers: { stratus: 0, altostratus: 0.05, cirrus: 0.3 },
    clouds: [],
    warnings: [],
    ...over,
  };
}

function cell(over: Partial<CloudCell> = {}): CloudCell {
  return { id: 'c1', type: 'cumulonimbus', x: 10, y: 10, r: 5, base: 6, top: 30, vx: 0.1, vy: 0, rain: 1, life: 1, ...over };
}

describe('weather visuals', () => {
  describe('sun', () => {
    it('rises in the east, culminates south at 13:00 and sets in the west', () => {
      const rise = sunPosition(5.5);
      expect(rise.elevation).toBeCloseTo(0, 6);
      expect(rise.azimuth).toBeCloseTo(0, 6); // +x = east
      const noon = sunPosition(13);
      expect(noon.elevation).toBeGreaterThan(0.9); // ~55 deg
      expect(noon.elevation).toBeLessThan(1.05);
      expect(noon.azimuth).toBeCloseTo(Math.PI / 2, 6); // +y = south
      const set = sunPosition(20.5);
      expect(set.elevation).toBeCloseTo(0, 6);
      expect(set.azimuth).toBeCloseTo(Math.PI, 6);
    });

    it('is below the horizon at night and wraps the clock', () => {
      expect(sunPosition(1).elevation).toBeLessThan(-0.3);
      expect(sunPosition(25).elevation).toBeCloseTo(sunPosition(1).elevation, 9);
      expect(sunPosition(-1).elevation).toBeCloseTo(sunPosition(23).elevation, 9);
    });
  });

  describe('environment', () => {
    it('reproduces the original fair-day look', () => {
      const env = computeEnvironment(weather({ timeOfDay: 12 }), createEnvironment());
      expect(env.daylight).toBe(1);
      expect(env.overcast).toBeLessThan(0.02);
      expect(env.sunIntensity).toBeCloseTo(1.15, 1);
      expect(env.fogFar).toBeCloseTo(66, 6);
      expect(env.fogNear).toBeCloseTo(66 * 0.35, 6);
      expect(env.skyHorizon[0]).toBeCloseTo(0xbc / 255, 2);
      expect(env.lampsOn).toBe(0);
      expect(env.tint2D[0]).toBeGreaterThan(0.95);
    });

    it('darkens at night and switches the lamps on', () => {
      const env = computeEnvironment(weather({ timeOfDay: 1 }), createEnvironment());
      expect(env.daylight).toBe(0);
      expect(env.sunIntensity).toBe(0);
      expect(env.lampsOn).toBe(1);
      expect(env.skyTop[2]).toBeLessThan(0.2);
      expect(env.tint2D[0]).toBeLessThan(0.5);
    });

    it('glows warm around sunset', () => {
      const env = computeEnvironment(weather({ timeOfDay: 20.3 }), createEnvironment());
      expect(env.warmth).toBeGreaterThan(0.3);
      expect(env.skyHorizon[0]).toBeGreaterThan(env.skyHorizon[2]); // orange horizon
    });

    it('dims and greys under a storm, and closes in with fog', () => {
      const storm = computeEnvironment(
        weather({ cloudCover: 0.85, rain: 0.8, visibility: 24, layers: { stratus: 0.3, altostratus: 0.6, cirrus: 0 } }),
        createEnvironment(),
      );
      expect(storm.overcast).toBeGreaterThan(0.7);
      expect(storm.sunIntensity).toBeLessThan(0.4);
      expect(storm.fogFar).toBeLessThan(45);
      const foggy = computeEnvironment(weather({ fog: 0.9, visibility: 6.7 }), createEnvironment());
      expect(foggy.fogFar).toBeLessThan(12);
      expect(foggy.fogNear).toBeLessThan(foggy.fogFar * 0.1);
      expect(foggy.fogVeil).toBeGreaterThan(0.6);
    });

    it('falls back to a mild default without weather and stays finite', () => {
      const env = computeEnvironment(null, createEnvironment());
      expect(env.daylight).toBe(1);
      const weird = computeEnvironment(weather({ cloudCover: Number.NaN, visibility: 0 }), createEnvironment());
      expect(Number.isFinite(weird.fogFar)).toBe(true);
      expect(weird.fogFar).toBeGreaterThanOrEqual(6);
    });
  });

  describe('clouds and rain', () => {
    it('extrapolates drift for a few seconds only', () => {
      expect(weatherAge(1000, 3000)).toBe(2);
      expect(weatherAge(1000, 60_000)).toBe(5);
      expect(weatherAge(0, 3000)).toBe(0);
      expect(cloudX(cell(), 2)).toBeCloseTo(10.2, 9);
    });

    it('rains hardest under the core and not beyond the rim', () => {
      const c = cell();
      expect(cellRainAt(c, 0, 10, 10)).toBe(1);
      expect(cellRainAt(c, 0, 10 + 3.5, 10)).toBeGreaterThan(0);
      expect(cellRainAt(c, 0, 10 + 3.5, 10)).toBeLessThan(1);
      expect(cellRainAt(c, 0, 16, 10)).toBe(0);
      expect(cellRainAt(cell({ rain: 0 }), 0, 10, 10)).toBe(0);
    });

    it('combines showers with lake-wide stratiform rain', () => {
      const w = weather({ rain: 0.5, layers: { stratus: 0.4, altostratus: 0, cirrus: 0 }, clouds: [cell()] });
      expect(localRain(w, 0, 10, 10)).toBe(1);
      expect(localRain(w, 0, 100, 100)).toBeCloseTo(0.2, 9);
      expect(localRain(null, 0, 0, 0)).toBe(0);
    });
  });

  describe('lightning tracker', () => {
    it('reports each strike once and does not replay strikes present on open', () => {
      const t = new LightningTracker();
      const initial = [{ id: 'a', x: 1, y: 1, strength: 1 }];
      expect(t.ingest(initial, 0).length).toBe(0); // already there when the view opened
      expect(t.ingest(initial, 10).length).toBe(0); // same list again
      const next = [...initial, { id: 'b', x: 2, y: 2, strength: 0.8 }];
      expect(t.ingest(next, 20).map((s) => s.id)).toEqual(['b']);
      expect(t.ingest([...next], 30).length).toBe(0); // new array, nothing new
    });

    it('limits full-screen flashes to two per second', () => {
      const t = new LightningTracker();
      expect(t.allowFlash(1000)).toBe(true);
      expect(t.allowFlash(1200)).toBe(false);
      expect(t.allowFlash(1500)).toBe(true);
    });
  });
});
