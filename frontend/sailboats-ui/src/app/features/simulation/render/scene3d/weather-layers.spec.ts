import * as THREE from 'three';
import { GraphicsQuality, LightningStrike, WeatherState } from '../../../../store/simulation/simulation.models';
import { computeEnvironment, createEnvironment } from '../weather-visuals';
import { CloudLayer } from './cloud-layer';
import { LightningLayer } from './lightning-layer';
import { RainLayer } from './rain-layer';
import { FrameContext } from './scene-types';
import { SkyDome } from './sky-dome';
import { WaveField } from './wave-field';

// Smoke test of the 3D weather modules without a GPU: a thunderstorm right
// over the player, a few frames, a lightning strike, then dispose.
describe('3D weather modules', () => {
  beforeAll(() => {
    // jsdom has no 2D canvas; texture generation must cope with a null context.
    jest.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue(null);
  });

  const storm: WeatherState = {
    gameMinutes: 600,
    timeOfDay: 14,
    regime: 'thunderstorm',
    windDirection: 30,
    windKnots: 9,
    gustKnots: 14,
    pressure: 1000,
    pressureTrend: -2,
    temperature: 13,
    cloudCover: 0.85,
    rain: 0.8,
    fog: 0,
    visibility: 24,
    waveHeight: 0.8,
    wavePeriod: 3.8,
    layers: { stratus: 0.3, altostratus: 0.6, cirrus: 0.2 },
    clouds: [
      { id: 'cb-1', type: 'cumulonimbus', x: 15, y: 10, r: 6, base: 6, top: 30, vx: 0.1, vy: 0, rain: 1, life: 0.9 },
      { id: 'cu-1', type: 'cumulus', x: 40, y: 20, r: 3, base: 9, top: 13, vx: 0.1, vy: 0, rain: 0, life: 0.5 },
      { id: 'far', type: 'congestus', x: 900, y: 900, r: 4, base: 8, top: 18, vx: 0, vy: 0, rain: 0.3, life: 1 },
    ],
    warnings: ['thunderstorm'],
  };

  function frame(t: number, quality: GraphicsQuality, strikes: LightningStrike[] = []): FrameContext {
    const waves = new WaveField();
    waves.setWind(storm.windDirection, 9);
    waves.setSea(storm.waveHeight, storm.wavePeriod);
    const camera = new THREE.PerspectiveCamera();
    camera.position.set(15, 3, 16);
    return {
      t,
      dt: 1 / 60,
      focusX: 15,
      focusY: 10,
      windDirection: storm.windDirection,
      windStrength: 9,
      waves,
      env: computeEnvironment(storm, createEnvironment()),
      weather: storm,
      cloudAge: 0.5,
      newStrikes: strikes,
      quality,
      worldWidth: 28,
      camera,
    };
  }

  it('builds clouds, rain and lightning within budget and frees them', () => {
    const scene = new THREE.Scene();
    const sky = new SkyDome(scene);
    const clouds = new CloudLayer(scene);
    const rain = new RainLayer(scene);
    const lightning = new LightningLayer(scene);
    const modules = [sky, clouds, rain, lightning];

    for (let k = 0; k < 120; k++) {
      const strikes = k === 10 ? [{ id: 'lt-1', x: 16, y: 11, strength: 0.9 }] : [];
      modules.forEach((m) => m.update(frame(k / 60, 'high', strikes)));
    }

    const puffs = scene.children.find((o) => (o as THREE.InstancedMesh).isInstancedMesh) as THREE.InstancedMesh;
    expect(puffs.count).toBeGreaterThan(0);
    expect(puffs.count).toBeLessThanOrEqual(400);
    // The cell 900 units away is never drawn: only the storm and the cumulus.
    expect(puffs.count).toBeLessThanOrEqual(32 + 10);

    const rainLines = scene.children.find((o) => (o as THREE.LineSegments).isLineSegments) as THREE.LineSegments;
    expect(rainLines.visible).toBe(true); // pouring under the storm cell
    expect(rainLines.geometry.drawRange.count).toBeGreaterThan(0);
    expect(rainLines.geometry.drawRange.count).toBeLessThanOrEqual(4000 * 2);

    // Strike at frame 10 (t = 0.17 s) has faded by t = 2 s.
    const bolts = scene.children.filter((o) => (o as THREE.Line).isLine && !(o as THREE.LineSegments).isLineSegments);
    expect(bolts.length).toBe(4);
    expect(bolts.every((b) => !b.visible)).toBe(true);
    lightning.update(frame(2.1, 'high', [{ id: 'lt-2', x: 15, y: 10, strength: 1 }]));
    expect(bolts.some((b) => b.visible)).toBe(true);

    // Low quality: fewer puffs.
    clouds.update(frame(3, 'low'));
    expect(puffs.count).toBeLessThanOrEqual(12 + 5);

    modules.forEach((m) => m.dispose());
    expect(scene.children.length).toBe(0);
  });

  it('lays the cloud decks by the weather: an overcast, a low racing deck in a gale, cirrus, nothing in fog', () => {
    const scene = new THREE.Scene();
    const clouds = new CloudLayer(scene);
    const decks = scene.children.filter(
      (o) => (o as THREE.Mesh).isMesh && !!((o as THREE.Mesh).material as THREE.ShaderMaterial).uniforms?.['uCover'],
    ) as THREE.Mesh[];
    expect(decks.length).toBe(3);
    const [low, mid, high] = decks; // stratus, altostratus, cirrus
    const lowClouds = scene.children.filter((o) => (o as THREE.InstancedMesh).isInstancedMesh)[2] as THREE.InstancedMesh;
    const u = (m: THREE.Mesh) => (m.material as THREE.ShaderMaterial).uniforms;
    const at = (w: WeatherState, quality: GraphicsQuality = 'high') => {
      const f = { ...frame(0, quality), weather: w, env: computeEnvironment(w, createEnvironment()) };
      clouds.update(f);
      return f;
    };

    const overcast: WeatherState = { ...storm, regime: 'overcast', windKnots: 7, cloudCover: 0.9, rain: 0.5, clouds: [], layers: { stratus: 0.75, altostratus: 0.85, cirrus: 0.15 } };
    const f = at(overcast);
    expect(low.visible && mid.visible && high.visible).toBe(true);
    expect(u(low)['uCover'].value).toBeCloseTo(0.75, 6);
    // Round the camera, below the higher decks.
    expect(low.position.x).toBe(f.camera.position.x);
    expect(low.position.z).toBe(f.camera.position.z);
    expect(low.position.y).toBeLessThan(mid.position.y);
    expect(mid.position.y).toBeLessThan(high.position.y);
    const overcastHeight = low.position.y;

    // A gale: the low deck closes up, hangs lower and carries racing scud (fractus clouds under it).
    at({ ...overcast, regime: 'gale', windKnots: 14.5, rain: 0.55, layers: { stratus: 0.3, altostratus: 0.6, cirrus: 0 } });
    expect(u(low)['uCover'].value).toBeGreaterThan(0.65);
    expect(lowClouds.count).toBeGreaterThan(0);
    const tint = lowClouds.geometry.getAttribute('tint') as THREE.InstancedBufferAttribute;
    for (let i = 0; i < lowClouds.count; i++) {
      expect(tint.getX(i)).toBeLessThan(0.6); // dark, storm-grey shreds
    }
    expect(low.position.y).toBeLessThan(overcastHeight);
    expect(high.visible).toBe(false); // no cirrus cover

    // Low quality skips the cirrus; thick fog hides every deck.
    at(overcast, 'low');
    expect(high.visible).toBe(false);
    at({ ...overcast, regime: 'fog', fog: 0.95, visibility: 6 });
    expect(decks.every((d) => !d.visible)).toBe(true);

    clouds.dispose();
    expect(scene.children.length).toBe(0);
  });

  const fair: WeatherState = {
    ...storm,
    regime: 'fair',
    windKnots: 6,
    cloudCover: 0.3,
    rain: 0,
    warnings: [],
    layers: { stratus: 0, altostratus: 0, cirrus: 0 },
    clouds: [storm.clouds[1]],
    sky: ['cumulus'],
  };

  /** The cloud layer's decks (ceiling, veil, cirrus) and its puff meshes (cells, clouds above and in the low deck). */
  function sky(scene: THREE.Scene) {
    const decks = scene.children.filter(
      (o) => (o as THREE.Mesh).isMesh && !!((o as THREE.Mesh).material as THREE.ShaderMaterial).uniforms?.['uCover'],
    ) as THREE.Mesh[];
    const [cells, upper, lower] = scene.children.filter((o) => (o as THREE.InstancedMesh).isInstancedMesh) as THREE.InstancedMesh[];
    return { decks, cells, upper, lower };
  }

  /** World heights of a puff mesh's puffs. */
  function heights(mesh: THREE.InstancedMesh): number[] {
    const out: number[] = [];
    const m = new THREE.Matrix4();
    for (let i = 0; i < mesh.count; i++) {
      mesh.getMatrixAt(i, m);
      out.push(m.elements[13]);
    }
    return out;
  }

  it('draws only the clouds the server sends: none under a clear sky, broken decks as 3D clouds, no cell pattern', () => {
    const scene = new THREE.Scene();
    const clouds = new CloudLayer(scene);
    const { decks, upper, lower } = sky(scene);
    const [low, mid, high] = decks;
    const u = (m: THREE.Mesh) => (m.material as THREE.ShaderMaterial).uniforms;
    const at = (w: WeatherState) => clouds.update({ ...frame(0, 'high'), weather: w, env: computeEnvironment(w, createEnvironment()) });
    // The decks' cell pattern is gone: broken decks are separate clouds now.
    for (const d of decks) {
      expect(u(d)['uCells']).toBeUndefined();
      expect((d.material as THREE.ShaderMaterial).fragmentShader).not.toContain('uCells');
    }

    // Settled weather: fair-weather cumulus under an empty sky, no deck and no deck clouds at all (no cirrus by default).
    at(fair);
    expect(decks.some((d) => d.visible)).toBe(false);
    expect(upper.count + lower.count).toBe(0);

    // A cold front coming: cirrocumulus high, a broken stratocumulus deck low — both as separate clouds, no deck drawn.
    at({ ...fair, layers: { stratus: 0.3, altostratus: 0, cirrus: 0.35, stratocumulus: 0.3, cirrocumulus: 0.35 } });
    expect(decks.some((d) => d.visible)).toBe(false);
    expect(lower.count).toBeGreaterThan(0);
    expect(upper.count).toBeGreaterThan(0);
    // The stratocumulus rafts hang low, the cirrocumulus patches high.
    expect(Math.max(...heights(lower))).toBeLessThan(Math.min(...heights(upper)));

    // A warm front coming: cirrostratus and altostratus as smooth sheets (an older server sends no shares either).
    at({ ...fair, layers: { stratus: 0, altostratus: 0.4, cirrus: 0.8 } });
    expect(mid.visible && high.visible).toBe(true);
    expect(low.visible).toBe(false);
    expect(u(high)['uCover'].value).toBeCloseTo(0.8, 6);
    expect(lower.count).toBe(0);

    // Fog lifting: a low deck half broken up into stratocumulus, the rest ragged stratus — all clouds, no ceiling yet.
    at({ ...fair, layers: { stratus: 0.4, altostratus: 0, cirrus: 0, stratocumulus: 0.2 } });
    expect(low.visible).toBe(false);
    expect(lower.count).toBeGreaterThan(0);

    clouds.dispose();
  });

  it('closes a full overcast into a smooth ceiling, with a few dark bases under it', () => {
    const scene = new THREE.Scene();
    const clouds = new CloudLayer(scene);
    const { decks, lower } = sky(scene);
    const [low] = decks;
    const at = (stratus: number) => {
      const w: WeatherState = { ...fair, regime: 'overcast', cloudCover: stratus, layers: { stratus, altostratus: 0, cirrus: 0 }, clouds: [] };
      clouds.update({ ...frame(0, 'high'), weather: w, env: computeEnvironment(w, createEnvironment()) });
    };
    const tint = lower.geometry.getAttribute('tint') as THREE.InstancedBufferAttribute;
    const brightness = () => {
      let sum = 0;
      for (let i = 0; i < lower.count; i++) {
        sum += tint.getX(i);
      }
      return sum / lower.count;
    };

    // Broken stratus: clouds only.
    at(0.5);
    expect(low.visible).toBe(false);
    const broken = lower.count;
    const brokenBrightness = brightness();
    expect(broken).toBeGreaterThan(0);

    // Full overcast: a smooth, nearly opaque ceiling (no noise threshold: the smooth shader variant) ...
    at(0.95);
    const mat = low.material as THREE.ShaderMaterial;
    expect(low.visible).toBe(true);
    expect(mat.uniforms['uOpacity'].value).toBeGreaterThan(0.85);
    expect(mat.defines?.['CIRRUS']).toBeUndefined();
    // ... with fewer, darker clouds hanging from it (their bases under it).
    expect(lower.count).toBeGreaterThan(0);
    expect(lower.count).toBeLessThan(broken);
    expect(brightness()).toBeLessThan(brokenBrightness);
    const cloud = lower.geometry.getAttribute('cloud') as THREE.InstancedBufferAttribute;
    for (let i = 0; i < lower.count; i++) {
      expect(cloud.getX(i)).toBeLessThan(low.position.y);
    }

    clouds.dispose();
  });

  it('keeps cirrus a thin fibrous deck, its cirrocumulus share as clouds', () => {
    const scene = new THREE.Scene();
    const clouds = new CloudLayer(scene);
    const { decks, upper } = sky(scene);
    const high = decks[2];
    const mat = high.material as THREE.ShaderMaterial;
    const at = (cirrus: number, cirrocumulus: number, quality: GraphicsQuality = 'high') => {
      const w: WeatherState = { ...fair, layers: { stratus: 0, altostratus: 0, cirrus, cirrocumulus } };
      clouds.update({ ...frame(0, quality), weather: w, env: computeEnvironment(w, createEnvironment()) });
    };

    at(0.6, 0);
    expect(high.visible).toBe(true);
    expect(mat.defines?.['CIRRUS']).toBe(1);
    expect(mat.uniforms['uCover'].value).toBeCloseTo(0.6, 6);
    expect(upper.count).toBe(0);

    // Half of it cirrocumulus: the deck keeps the fibrous half, the rest are patches of cloudlets.
    at(0.6, 0.3);
    expect(high.visible).toBe(true);
    expect(mat.uniforms['uCover'].value).toBeCloseTo(0.3, 6);
    expect(upper.count).toBeGreaterThan(0);
    expect(Math.min(...heights(upper))).toBeGreaterThan(18); // above the altostratus level

    // Low quality: no high clouds at all.
    at(0.6, 0.3, 'low');
    expect(high.visible).toBe(false);
    expect(upper.count).toBe(0);

    clouds.dispose();
  });

  it('keeps the deck clouds still in the drifting air: the same sky frame to frame, more cover only adds clouds', () => {
    const scene = new THREE.Scene();
    const clouds = new CloudLayer(scene);
    const { lower } = sky(scene);
    const w = (stratocumulus: number): WeatherState => ({ ...fair, layers: { stratus: stratocumulus, altostratus: 0, cirrus: 0, stratocumulus } });
    const snapshot = (weather: WeatherState) => {
      clouds.update({ ...frame(0, 'high'), dt: 0, weather, env: computeEnvironment(weather, createEnvironment()) });
      const m = new THREE.Matrix4();
      const out = new Set<string>();
      for (let i = 0; i < lower.count; i++) {
        lower.getMatrixAt(i, m);
        out.add(`${m.elements[12].toFixed(3)},${m.elements[14].toFixed(3)}`);
      }
      return out;
    };

    const first = snapshot(w(0.3));
    expect(first.size).toBeGreaterThan(0);
    expect(snapshot(w(0.3))).toEqual(first);
    // A thicker deck: more (and bigger) clouds.
    const thicker = snapshot(w(0.6));
    expect(thicker.size).toBeGreaterThan(first.size);
    clouds.dispose();
  });

  it('gives every puff its cloud base and top (flat bases) and fades far ones into the haze', () => {
    const scene = new THREE.Scene();
    const clouds = new CloudLayer(scene);
    const f = frame(0, 'high');
    // Only clouds in view are built: look at both cells.
    f.camera.aspect = 16 / 9;
    f.camera.updateProjectionMatrix();
    f.camera.position.set(28, 3, 40);
    f.camera.lookAt(28, 12, 15);
    clouds.update(f);
    const puffs = scene.children.find((o) => (o as THREE.InstancedMesh).isInstancedMesh) as THREE.InstancedMesh;
    const cloud = puffs.geometry.getAttribute('cloud') as THREE.InstancedBufferAttribute;
    expect(puffs.count).toBeGreaterThan(0);
    const bases = new Set<number>();
    for (let i = 0; i < puffs.count; i++) {
      bases.add(cloud.getX(i));
      expect(cloud.getY(i)).toBeGreaterThan(cloud.getX(i));
      expect(cloud.getZ(i)).toBeGreaterThanOrEqual(0);
      expect(cloud.getZ(i)).toBeLessThanOrEqual(1);
    }
    // The cumulonimbus (base 6) and the cumulus (base 9).
    expect([...bases].sort()).toEqual([6, 9]);
    clouds.dispose();
  });

  it('shows nothing without weather', () => {
    const scene = new THREE.Scene();
    const clouds = new CloudLayer(scene);
    const rain = new RainLayer(scene);
    const f = { ...frame(0, 'high'), weather: null };
    clouds.update(f);
    rain.update(f);
    const puffs = scene.children.find((o) => (o as THREE.InstancedMesh).isInstancedMesh) as THREE.InstancedMesh;
    expect(puffs.count).toBe(0);
    expect(scene.children.filter((o) => o.visible && (o as THREE.Mesh).isMesh && !(o as THREE.InstancedMesh).isInstancedMesh).length).toBe(0);
    clouds.dispose();
    rain.dispose();
  });
});
