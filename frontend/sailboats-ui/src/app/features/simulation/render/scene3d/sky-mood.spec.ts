import { WeatherState } from '../../../../store/simulation/simulation.models';
import { CLOUD_NOISE_SIZE, cloudNoiseData } from './cloud-noise';
import { createSkyMood, skyMood } from './sky-mood';

function weather(regime: WeatherState['regime'], windKnots: number, cloudCover: number, rain: number): WeatherState {
  return {
    gameMinutes: 600,
    timeOfDay: 13,
    regime,
    windDirection: 30,
    windKnots,
    gustKnots: windKnots * 1.4,
    pressure: 1005,
    pressureTrend: 0,
    temperature: 14,
    cloudCover,
    rain,
    fog: 0,
    visibility: 60,
    waveHeight: 0.5,
    wavePeriod: 3,
    layers: { stratus: 0.3, altostratus: 0.5, cirrus: 0 },
    clouds: [],
    warnings: [],
  };
}

describe('sky mood', () => {
  // Typical values of the server's regimes (Regime.java: wind, cloud, rain).
  const mood = (w: WeatherState | null) => ({ ...skyMood(w, createSkyMood()) });

  it('keeps a fair sky calm and brings a dark, low, racing sky with storms', () => {
    expect(mood(null)).toEqual({ storm: 0, scud: 0 });
    const fair = mood(weather('fair', 6, 0.3, 0));
    expect(fair.storm).toBe(0);
    expect(fair.scud).toBe(0);
    const thunder = mood(weather('thunderstorm', 9, 0.8, 0.8));
    expect(thunder.storm).toBeGreaterThan(0.5);
    expect(thunder.scud).toBeLessThan(0.05);
    const gale = mood(weather('gale', 14.5, 0.9, 0.55));
    expect(gale.scud).toBeGreaterThan(0.8);
    expect(gale.storm).toBeGreaterThan(0.45);
    const hurricane = mood(weather('hurricane', 26, 1, 0.9));
    expect(hurricane.scud).toBe(1);
    expect(hurricane.storm).toBeGreaterThan(Math.max(gale.storm, thunder.storm));
    expect(hurricane.storm).toBeLessThanOrEqual(1);
  });

  it('changes smoothly with the weather, not with the regime name', () => {
    let last = mood(weather('breezy', 9, 0.5, 0.2));
    for (let k = 1; k <= 50; k++) {
      const t = k / 50;
      const m = mood(weather(t < 0.5 ? 'breezy' : 'gale', 9 + 6 * t, 0.5 + 0.4 * t, 0.2 + 0.4 * t));
      expect(Math.abs(m.storm - last.storm)).toBeLessThan(0.08);
      expect(Math.abs(m.scud - last.scud)).toBeLessThan(0.08);
      last = m;
    }
  });
});

describe('cloud noise', () => {
  it('tiles seamlessly and spreads each channel evenly over 0..255', () => {
    const size = CLOUD_NOISE_SIZE;
    const data = cloudNoiseData();
    expect(data.length).toBe(size * size * 4);
    expect(cloudNoiseData()).toBe(data); // generated once
    for (let c = 0; c < 4; c++) {
      // Equalised: about a quarter of the texels in each quarter of the range.
      const quarters = [0, 0, 0, 0];
      let edgeJump = 0;
      let innerJump = 0;
      for (let y = 0; y < size; y++) {
        for (let x = 0; x < size; x++) {
          const v = data[(y * size + x) * 4 + c];
          quarters[Math.min(3, v >> 6)]++;
          // Across the tile's seam (last column to the first) vs. inside it.
          const next = data[(y * size + ((x + 1) % size)) * 4 + c];
          if (x === size - 1) {
            edgeJump += Math.abs(next - v);
          } else if (x === size / 2) {
            innerJump += Math.abs(next - v);
          }
        }
      }
      for (const q of quarters) {
        expect(q / (size * size)).toBeGreaterThan(0.2);
        expect(q / (size * size)).toBeLessThan(0.3);
      }
      expect(edgeJump).toBeLessThan(innerJump * 2.5 + size);
    }
  });
});
