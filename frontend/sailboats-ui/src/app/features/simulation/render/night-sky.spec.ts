import { WeatherState } from '../../../store/simulation/simulation.models';
import { MOON_CYCLE_DAYS, moonIllumination, moonPhase } from './moon';
import { applyNightSky, brightLimb, moonShade, moonShadingLight, moonWash, moonlitTint, starVisibility } from './night-sky';
import { CLEAR_VISIBILITY, Rgb, computeEnvironment, createEnvironment } from './weather-visuals';

const SEED = 42;
const CYCLE_MINUTES = MOON_CYCLE_DAYS * 24 * 60;

/** Game minutes at which the lake with SEED shows the given moon phase. */
function minutesForPhase(phase: number): number {
  const offset = moonPhase(0, SEED);
  return ((((phase - offset) % 1) + 1) % 1) * CYCLE_MINUTES;
}

function weather(timeOfDay: number, phase: number, over: Partial<WeatherState> = {}): WeatherState {
  return {
    gameMinutes: minutesForPhase(phase),
    timeOfDay,
    regime: 'fair',
    windDirection: 90,
    windKnots: 6,
    gustKnots: 7,
    pressure: 1018,
    pressureTrend: 0,
    temperature: 18,
    cloudCover: 0.2,
    rain: 0,
    fog: 0,
    visibility: CLEAR_VISIBILITY,
    waveHeight: 0.3,
    wavePeriod: 3.1,
    layers: { stratus: 0, altostratus: 0, cirrus: 0.2 },
    clouds: [],
    warnings: [],
    ...over,
  };
}

function sky(w: WeatherState) {
  return applyNightSky(computeEnvironment(w, createEnvironment()), w, SEED);
}

const sum = (c: Rgb) => c[0] + c[1] + c[2];

describe('night sky', () => {
  describe('moon disc shading', () => {
    // Lit share of the disc, integrated on a grid.
    function litFraction(phase: number): number {
      const light = moonShadingLight(phase, 0.6, 0.8);
      let lit = 0;
      let area = 0;
      const n = 160;
      for (let i = 0; i < n; i++) {
        for (let j = 0; j < n; j++) {
          const u = ((i + 0.5) / n) * 2 - 1;
          const v = ((j + 0.5) / n) * 2 - 1;
          if (u * u + v * v <= 1) {
            area++;
            lit += moonShade(u, v, light);
          }
        }
      }
      return lit / area;
    }

    it('lights exactly the share of the disc the phase says', () => {
      for (const phase of [0.05, 0.15, 0.25, 0.4, 0.5, 0.6, 0.75, 0.9]) {
        expect(litFraction(phase)).toBeCloseTo(moonIllumination(phase), 1);
        expect(Math.abs(litFraction(phase) - moonIllumination(phase))).toBeLessThan(0.02);
      }
    });

    it('is dark at new moon, fully lit at full moon', () => {
      expect(moonShadingLight(0, 1, 0).z).toBeCloseTo(-1);
      expect(moonShade(0, 0, moonShadingLight(0, 1, 0))).toBe(0);
      expect(moonShadingLight(0.5, 1, 0).z).toBeCloseTo(1);
      expect(moonShade(0, 0, moonShadingLight(0.5, 1, 0))).toBe(1);
      expect(moonShade(0.95, 0.2, moonShadingLight(0.5, 1, 0))).toBe(1);
    });

    it('turns the lit limb toward the sun, the terminator through the middle at a quarter', () => {
      // First quarter, sun to the screen's right: right half lit.
      const quarter = moonShadingLight(0.25, 1, 0);
      expect(moonShade(0.8, 0, quarter)).toBe(1);
      expect(moonShade(-0.8, 0, quarter)).toBe(0);
      expect(moonShade(0, 0.5, quarter)).toBeCloseTo(0.5, 1);
      // Thin crescent, sun below-left: only the lower-left rim.
      const crescent = moonShadingLight(0.08, -1, -1);
      expect(moonShade(-0.65, -0.65, crescent)).toBe(1);
      expect(moonShade(0, 0, crescent)).toBe(0);
      expect(moonShade(0.65, 0.65, crescent)).toBe(0);
      // A waning gibbous with the sun to the left: lit on the left, dark right rim.
      const gibbous = moonShadingLight(0.6, -1, 0);
      expect(moonShade(-0.5, 0, gibbous)).toBe(1);
      expect(moonShade(0.97, 0, gibbous)).toBe(0);
      expect(moonShade(1.2, 0, gibbous)).toBe(0); // outside the disc
    });

    it('finds the bright limb on the screen from the sun direction', () => {
      // Camera looking south (scene +z): right = west (-x), up = +y. Moon due south, 30° up.
      const right = { x: -1, y: 0, z: 0 };
      const up = { x: 0, y: 1, z: 0 };
      const moon = { x: 0, y: Math.sin(Math.PI / 6), z: Math.cos(Math.PI / 6) };
      // Evening: the sun low in the west -> the limb on the right.
      const west = brightLimb(moon, { x: -1, y: 0, z: 0 }, right, up);
      expect(west.x).toBeCloseTo(1);
      expect(west.y).toBeCloseTo(0);
      // Morning: the sun in the east -> the left.
      expect(brightLimb(moon, { x: 1, y: 0, z: 0 }, right, up).x).toBeCloseTo(-1);
      // Sun deep below the horizon in the north: the limb points down the screen.
      const below = brightLimb(moon, { x: 0, y: -0.8, z: -0.6 }, right, up);
      expect(below.y).toBeLessThan(-0.9);
      // Sun straight behind the moon: a defined fallback.
      expect(brightLimb(moon, moon, right, up)).toEqual({ x: 1, y: 0 });
    });
  });

  describe('stars', () => {
    it('come out only after dusk', () => {
      expect(starVisibility(0.6, 0, 0.2, 0, 0)).toBe(0); // day
      expect(starVisibility(-0.01, 0, 0.2, 0, 0)).toBe(0); // just after sunset
      const dusk = starVisibility(-0.1, 0, 0.2, 0, 0);
      expect(dusk).toBeGreaterThan(0.1);
      expect(dusk).toBeLessThan(0.9);
      expect(starVisibility(-0.5, 0, 0.2, 0, 0)).toBeCloseTo(1);
    });

    it('hide under cloud, overcast and fog', () => {
      const clear = starVisibility(-0.5, 0, 0.2, 0, 0);
      expect(starVisibility(-0.5, 0.2, 0.6, 0, 0)).toBeLessThan(clear);
      expect(starVisibility(-0.5, 0.7, 0.98, 0, 0)).toBe(0);
      expect(starVisibility(-0.5, 0, 0.2, 0.6, 0)).toBe(0);
    });

    it('are dimmer under a full moon than at new moon', () => {
      const full = starVisibility(-0.5, 0, 0.2, 0, moonWash(0.5, 0.8));
      const none = starVisibility(-0.5, 0, 0.2, 0, moonWash(0, 0.8));
      expect(full).toBeLessThan(none * 0.7);
      expect(full).toBeGreaterThan(0.3);
      // A full moon below the horizon does not wash them out.
      expect(moonWash(0.5, -0.3)).toBe(0);
    });

    it('fill the environment by night only', () => {
      expect(sky(weather(12, 0.5)).stars).toBe(0);
      expect(sky(weather(1, 0)).stars).toBeGreaterThan(0.9);
      expect(sky(weather(1, 0.5)).stars).toBeLessThan(sky(weather(1, 0)).stars);
      expect(sky(weather(1, 0, { cloudCover: 1, layers: { stratus: 0.8, altostratus: 0.8, cirrus: 0 } })).stars).toBe(0);
    });
  });

  describe('moonlight', () => {
    it('puts the moon in the environment with the lake phase', () => {
      const env = sky(weather(1, 0.5));
      expect(env.moonPhase).toBeCloseTo(0.5, 6);
      expect(env.moon.elevation).toBeGreaterThan(0.5); // a full moon is high at 1:00
      expect(env.moonlight).toBeGreaterThan(0.6);
      expect(sky(weather(1, 0)).moonlight).toBe(0); // the new moon is down with the sun
      expect(sky(weather(15, 0.25)).moonlight).toBe(0); // up by day, but no light
    });

    it('lifts the 2D night a little: brighter and cooler under a full moon', () => {
      const dark = sky(weather(1, 0)).tint2D;
      const moonlit = sky(weather(1, 0.5)).tint2D;
      expect(sum(moonlit)).toBeGreaterThan(sum(dark) * 1.15);
      expect(sum(moonlit)).toBeLessThan(sum(dark) * 1.6); // a lift, not daylight
      expect(moonlit[2] - dark[2]).toBeGreaterThan(moonlit[0] - dark[0]); // cool
      // Cloud takes most of it away.
      const cloudy = sky(weather(1, 0.5, { cloudCover: 0.95 })).tint2D;
      expect(sum(cloudy)).toBeLessThan(sum(moonlit));
    });

    it('never changes the daytime look', () => {
      for (const [hour, phase] of [
        [12, 0.5],
        [15, 0.25],
        [9, 0.75],
        [13, 0],
      ]) {
        const w = weather(hour, phase);
        const plain = computeEnvironment(w, createEnvironment());
        const withMoon = sky(w);
        expect(withMoon.tint2D).toEqual(plain.tint2D);
        expect(withMoon.skyTop).toEqual(plain.skyTop);
        expect(withMoon.fogColor).toEqual(plain.fogColor);
        expect(withMoon.cloudLight).toEqual(plain.cloudLight);
        expect(withMoon.moonlight).toBe(0);
      }
    });

    it('moonlitTint only brightens and does nothing without light', () => {
      const t: Rgb = [0.29, 0.35, 0.55];
      expect(moonlitTint([...t] as Rgb, 0)).toEqual(t);
      const lifted = moonlitTint([...t] as Rgb, 1);
      lifted.forEach((c, i) => expect(c).toBeGreaterThan(t[i]));
      const bright: Rgb = [0.95, 0.95, 0.95];
      expect(moonlitTint([...bright] as Rgb, 1)).toEqual(bright);
    });
  });
});
