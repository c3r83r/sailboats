import * as THREE from 'three';
import { GraphicsQuality, Season, WeatherState } from '../../../../store/simulation/simulation.models';
import { TerrainField } from '../terrain-field';
import { computeEnvironment, createEnvironment } from '../weather-visuals';
import { snowOver, snowTable } from '../winter-palette';
import { IceSurface, makeIceTexture } from './ice-surface';
import { localVessel } from './locals-layer';
import { qualityProfile } from './quality';
import { RainLayer } from './rain-layer';
import { FrameContext } from './scene-types';
import { SnowLayer, isSnowing } from './snow-layer';
import { WaterSurface } from './water-surface';
import { WaveField } from './wave-field';

// A winter lake in 3D without a GPU: the waves frozen flat, the ice sheet in
// the water's place, snow falling instead of rain, and the land under snow.
describe('winter in 3D', () => {
  const snowfall: WeatherState = {
    gameMinutes: 600,
    timeOfDay: 12,
    regime: 'overcast',
    windDirection: 30,
    windKnots: 7,
    gustKnots: 9,
    pressure: 1005,
    pressureTrend: -1,
    temperature: -4,
    cloudCover: 0.9,
    rain: 0.7,
    fog: 0.1,
    visibility: 20,
    waveHeight: 0,
    wavePeriod: 0,
    layers: { stratus: 0.9, altostratus: 0.8, cirrus: 0.1 },
    clouds: [],
    warnings: [],
    precipitation: 'snow',
  };

  function frame(season: Season, quality: GraphicsQuality = 'high', weather: WeatherState = snowfall): FrameContext {
    const waves = new WaveField();
    waves.setWind(weather.windDirection, weather.windKnots);
    waves.setSea(1.5, 4.5); // whatever the feed says, the ice stays flat
    waves.setFrozen(season === 'winter');
    const camera = new THREE.PerspectiveCamera();
    camera.position.set(15, 3, 16);
    return {
      t: 3,
      dt: 1 / 30,
      focusX: 15,
      focusY: 10,
      windDirection: weather.windDirection,
      windStrength: weather.windKnots,
      waves,
      env: computeEnvironment(weather, createEnvironment()),
      weather,
      cloudAge: 0,
      newStrikes: [],
      quality,
      worldWidth: 28,
      camera,
      season,
    };
  }

  function field(): TerrainField {
    // A 9 x 6 grid: an island in the middle of open water.
    const cols = 9;
    const rows = 6;
    const bytes = new Uint8Array(cols * rows).map((_, k) => (Math.abs((k % cols) - 4) <= 1 && Math.abs(Math.floor(k / cols) - 2.5) <= 1 ? 200 : 40));
    const heights = btoa(String.fromCharCode(...bytes));
    return TerrainField.fromGrid({ cols, rows, cell: 4, heights }) as TerrainField;
  }

  it('freezes the waves flat: every sample is the ice, normal straight up', () => {
    const f = frame('winter');
    f.waves.step(f.t, f.focusX, f.focusY);
    for (const [x, z] of [[0, 0], [12.5, 7.25], [-30, 41]]) {
      expect(f.waves.height(x, z, f.t)).toBe(0);
      const pos = new Float32Array(3);
      const nrm = new Float32Array(3);
      f.waves.sampleInto(x, z, f.t, pos, nrm, 0);
      expect([pos[1], nrm[0], nrm[1], nrm[2]]).toEqual([0, 0, 1, 0]);
    }
    const summer = frame('summer');
    summer.waves.step(summer.t, 0, 0);
    expect([0, 3, 7, 11].some((x) => Math.abs(summer.waves.height(x, x * 0.6, summer.t)) > 1e-4)).toBe(true);
  });

  it('lays the ice sheet in place of the water in winter only, and frees it', () => {
    const scene = new THREE.Scene();
    const water = new WaterSurface(scene);
    const ice = new IceSurface(scene);
    ice.setTerrain(field());
    const waterMesh = scene.children.find((o) => (o as THREE.Mesh).geometry?.attributes?.['shoal']) as THREE.Mesh;
    expect(waterMesh).toBeDefined();
    for (const q of ['low', 'high'] as const) {
      water.setQuality(qualityProfile(q));
      ice.setQuality(qualityProfile(q));
      water.update(frame('winter', q));
      ice.update(frame('winter', q));
      expect(ice.visible).toBe(true);
      expect(waterMesh.visible).toBe(false);
    }
    ice.update(frame('summer'));
    water.update(frame('summer'));
    expect(ice.visible).toBe(false);
    expect(waterMesh.visible).toBe(true);
    const before = scene.children.length;
    ice.dispose();
    water.dispose();
    expect(scene.children.length).toBe(before - 2);
  });

  it('paints glossy pale-blue ice with darker cracks into the texture', () => {
    const tex = makeIceTexture();
    const data = tex.image.data as unknown as Uint8Array;
    let dark = 0;
    let sum = 0;
    for (let o = 0; o < data.length; o += 4) {
      expect(data[o + 3]).toBe(255);
      sum += data[o + 2];
      if (data[o] < 120) dark++;
    }
    const meanBlue = sum / (data.length / 4);
    expect(meanBlue).toBeGreaterThan(200); // pale, blue-white
    expect(dark).toBeGreaterThan(200); // cracks
    expect(tex.wrapS).toBe(THREE.RepeatWrapping);
    tex.dispose();
  });

  it('snows instead of raining on a frozen lake', () => {
    const scene = new THREE.Scene();
    const snow = new SnowLayer(scene);
    const rain = new RainLayer(scene);
    const winter = frame('winter', 'high');
    for (let i = 0; i < 40; i++) {
      winter.t += winter.dt;
      snow.update(winter);
      rain.update(winter);
    }
    expect(isSnowing(winter)).toBe(true);
    expect(snow.active).toBeGreaterThan(100);
    expect(scene.children.find((o) => (o as THREE.LineSegments).isLineSegments)?.visible ?? false).toBe(false);
    const flakes = scene.children.find((o) => (o as THREE.Points).isPoints) as THREE.Points;
    const pos = flakes.geometry.attributes['position'].array as Float32Array;
    for (let i = 0; i < snow.active * 3; i++) {
      expect(Number.isFinite(pos[i])).toBe(true);
    }
    // Summer rain: the flakes die away (eased, like the rain) and none are left.
    const summer = frame('summer', 'high', { ...snowfall, precipitation: 'rain', temperature: 14 });
    for (let i = 0; i < 400; i++) {
      snow.update(summer);
    }
    expect(snow.active).toBe(0);
    snow.dispose();
    rain.dispose();
  });

  it('puts the land under snow, darker forests still showing through', () => {
    const grass: number[] = [];
    const forest: number[] = [];
    snowOver(110, 150, 70, grass);
    snowOver(30, 70, 35, forest);
    expect(Math.min(...grass)).toBeGreaterThan(200);
    expect(forest.reduce((a, b) => a + b)).toBeLessThan(grass.reduce((a, b) => a + b));
    expect(Math.min(...forest)).toBeGreaterThan(140);
    const table = snowTable([110, 150, 70, 30, 70, 35]);
    expect(Array.from(table)).toEqual([...grass, ...forest]);
  });

  it('sends the locals out on skates in winter', () => {
    expect(localVessel('kite', true)).toBe('ice_kite');
    expect(localVessel('windsurf', true)).toBe('ice_windsurf');
    expect(localVessel('kite', false)).toBe('kite');
  });
});
