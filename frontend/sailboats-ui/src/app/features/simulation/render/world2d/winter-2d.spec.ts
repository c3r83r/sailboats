import { WeatherState } from '../../../../store/simulation/simulation.models';
import { createEnvironment } from '../weather-visuals';
import { drawIceSheet, paintIceTile } from './ice-2d';
import { iceTable } from './terrain-raster';
import { Weather2D } from './weather-2d';
import { WorldView2D } from './world-features-2d';

/** A context that records every call and checks that each numeric argument is finite. */
function recorder(): { ctx: CanvasRenderingContext2D; calls: string[] } {
  const calls: string[] = [];
  const gradient = { addColorStop: () => undefined };
  const target: Record<string, unknown> = { fillStyle: '', strokeStyle: '', lineWidth: 1, lineCap: 'butt', globalAlpha: 1 };
  const ctx = new Proxy(target, {
    get(t, key: string) {
      if (key in t) {
        return t[key];
      }
      return (...args: unknown[]) => {
        for (const a of args) {
          if (typeof a === 'number' && !Number.isFinite(a)) {
            throw new Error(`${key}(${args.join(', ')}): not finite`);
          }
        }
        calls.push(key);
        return key.startsWith('create') ? gradient : undefined;
      };
    },
    set(t, key: string, value) {
      t[key] = value;
      return true;
    },
  });
  return { ctx: ctx as unknown as CanvasRenderingContext2D, calls };
}

const view: WorldView2D = { ox: -40, oy: -25, ppu: 18, width: 900, height: 560, zoom: 1, time: 3, shadowX: 0.6, shadowY: 0.8 };

describe('winter in 2D', () => {
  it('colours the frozen lake as ice: snowy white along the shore, clearer blue over deep water', () => {
    const t = iceTable(256 * 3);
    const shore = t[0] + t[1] + t[2];
    const deep = t[200 * 3] + t[200 * 3 + 1] + t[200 * 3 + 2];
    expect(shore).toBeGreaterThan(deep);
    expect(t[200 * 3 + 2]).toBeGreaterThan(t[200 * 3]); // bluish
    expect(Math.min(...Array.from(t))).toBeGreaterThan(150); // ice, never dark water
  });

  it('lays cracks and snow drifts over the ice, anchored to the world, all finite', () => {
    const tile = recorder();
    paintIceTile(tile.ctx);
    expect(tile.calls.filter((c) => c === 'stroke').length).toBeGreaterThan(6); // cracks
    expect(tile.calls.filter((c) => c === 'fillRect').length).toBeGreaterThan(50); // drifts (wrapped)
    const sheet = recorder();
    drawIceSheet(sheet.ctx, view, {} as CanvasPattern);
    expect(sheet.calls).toEqual(expect.arrayContaining(['translate', 'scale', 'fillRect', 'createRadialGradient']));
    // Without a pattern (no canvas): only the sheen.
    const bare = recorder();
    drawIceSheet(bare.ctx, view, null);
    expect(bare.calls).not.toContain('scale');
  });

  it('draws snowflakes, not rain streaks, when the precipitation is snow', () => {
    const weather: WeatherState = {
      gameMinutes: 0,
      timeOfDay: 12,
      regime: 'overcast',
      windDirection: 45,
      windKnots: 6,
      gustKnots: 8,
      pressure: 1005,
      pressureTrend: 0,
      temperature: -5,
      cloudCover: 0.9,
      rain: 0.8,
      fog: 0,
      visibility: 20,
      waveHeight: 0,
      wavePeriod: 0,
      layers: { stratus: 1, altostratus: 0.8, cirrus: 0 },
      clouds: [],
      warnings: [],
      precipitation: 'snow',
    };
    const w = new Weather2D();
    const snow = recorder();
    for (let i = 0; i < 5; i++) {
      w.drawRain(snow.ctx, view, weather, 0, createEnvironment(), 0.7, 0.7, 'high', 1 / 30);
    }
    expect(snow.calls).toContain('rect');
    expect(snow.calls).not.toContain('lineTo');
    const rain = recorder();
    new Weather2D().drawRain(rain.ctx, view, { ...weather, precipitation: 'rain' }, 0, createEnvironment(), 0.7, 0.7, 'high', 1 / 30);
    expect(rain.calls).toContain('lineTo');
  });
});
