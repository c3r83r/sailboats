import * as THREE from 'three';
import { Lagoon, TerrainGrid, WorldMap } from '../../../../store/simulation/simulation.models';
import { TerrainField } from '../terrain-field';
import { syntheticGrid } from '../terrain-test-utils';
import { computeEnvironment, createEnvironment } from '../weather-visuals';
import { LAGOON_WAVE_DEPTH } from './lagoon-zones';
import { bankDepth } from './lake-shore';
import { QUALITY_PROFILES } from './quality';
import { FrameContext } from './scene-types';
import { WaterSurface } from './water-surface';
import { BREAKER_RATIO, WaveField } from './wave-field';
import { WorldLayer, buildBathymetry } from './world-layer';

const LAKE_W = 30;
const LAKE_H = 20;
const ISLAND = { cx: 15, cy: 10, radius: 6 };

function islandMap(): WorldMap {
  return { seed: 3, grid: syntheticGrid(LAKE_W, LAKE_H, 0.25, [ISLAND]), ports: [], waterways: [], landmarks: [] };
}

const LAGOON: Lagoon = { id: 'lg-1', name: 'Laguna Testowa', x: 10, y: 10, radius: 3 };

/** Deep water around a lagoon as the server carves it: floor -0.026 .. -0.06, bar -0.016, a low spit. */
function lagoonGrid(): TerrainGrid {
  const cell = 0.25;
  const cols = 81;
  const rows = 81;
  let bin = '';
  for (let j = 0; j < rows; j++) {
    for (let i = 0; i < cols; i++) {
      const d = Math.hypot(i * cell - LAGOON.x, j * cell - LAGOON.y);
      const rr = d / 3;
      const h = rr < 0.8 ? -(0.026 + 0.034 * (1 - rr / 0.8)) : rr < 1 ? -0.016 : d < 3.6 ? 0.016 : -0.4;
      bin += String.fromCharCode(Math.max(0, Math.min(255, Math.round(128 + h * 127))));
    }
  }
  return { cols, rows, cell, heights: btoa(bin) };
}

function stormFrame(waves: WaveField, t: number, x = ISLAND.cx, y = ISLAND.cy): FrameContext {
  waves.setWind(70, 9);
  waves.setSea(2.4, 6);
  return {
    t,
    dt: 1 / 60,
    focusX: x,
    focusY: y,
    windDirection: 70,
    windStrength: 9,
    waves,
    env: computeEnvironment(null, createEnvironment()),
    weather: null,
    cloudAge: 0,
    newStrikes: [],
    quality: 'high',
    worldWidth: LAKE_W,
    camera: new THREE.PerspectiveCamera(),
  };
}

describe('WaterSurface near the shore', () => {
  beforeAll(() => {
    jest.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue(null);
  });

  afterAll(() => {
    jest.restoreAllMocks();
  });

  it('rides the wave field vertex for vertex (open water, every quality)', () => {
    const scene = new THREE.Scene();
    const water = new WaterSurface(scene);
    const waves = new WaveField();
    const mesh = scene.children[0] as THREE.Mesh;
    for (const q of ['low', 'medium', 'high'] as const) {
      water.setQuality(QUALITY_PROFILES[q]);
      water.update(stormFrame(waves, 2.7, 4.2, -3.1));
      const pos = mesh.geometry.getAttribute('position') as THREE.BufferAttribute;
      const nrm = mesh.geometry.getAttribute('normal') as THREE.BufferAttribute;
      const stride = Math.max(1, Math.floor(pos.count / 4000));
      let highest = 0;
      for (let i = 0; i < pos.count; i += stride) {
        const wx = pos.getX(i) + mesh.position.x;
        const wz = pos.getZ(i) + mesh.position.z;
        expect(pos.getY(i)).toBeCloseTo(waves.height(wx, wz, 2.7), 5);
        expect(Math.hypot(nrm.getX(i), nrm.getY(i), nrm.getZ(i))).toBeCloseTo(1, 5);
        highest = Math.max(highest, Math.abs(pos.getY(i)));
      }
      expect(highest).toBeGreaterThan(waves.amplitude * 0.5); // a real sea, not a flat sheet
    }
    water.dispose();
  });

  it('keeps storm waves off the island: flat over the land, depth-limited in the shallows', () => {
    const scene = new THREE.Scene();
    const world = new WorldLayer(scene);
    const map = islandMap();
    world.sync(map, []);
    const field = world.terrain as TerrainField;
    const waves = new WaveField();
    waves.setBathymetry(world.bathymetry(LAKE_W, LAKE_H));
    const water = new WaterSurface(scene);
    water.setTerrain(field);
    const mesh = scene.children.find((o) => (o as THREE.Mesh).isMesh && (o as THREE.Mesh).geometry.getAttribute('foam')) as THREE.Mesh;

    for (const q of ['low', 'medium', 'high'] as const) {
      water.setQuality(QUALITY_PROFILES[q]);
      const seg = QUALITY_PROFILES[q].waterSegments;
      const side = seg + 1;
      let overLand = 0;
      let nearShoreWaves = 0;
      let openWaves = 0;
      for (const t of [0, 1.3, 2.9, 4.4, 6.1, 7.7]) {
        water.update(stormFrame(waves, t));
        const pos = mesh.geometry.getAttribute('position') as THREE.BufferAttribute;
        const ox = mesh.position.x;
        const oz = mesh.position.z;
        for (let j = 0; j < side - 1; j++) {
          for (let i = 0; i < side - 1; i++) {
            const k = j * side + i;
            const wx = pos.getX(k) + ox;
            const wz = pos.getZ(k) + oz;
            if (wx < 1 || wz < 1 || wx > LAKE_W - 1 || wz > LAKE_H - 1) {
              continue; // the bank has its own test
            }
            const y = pos.getY(k);
            const ground = world.groundY(wx, wz) as number;
            if (field.heightAt(wx, wz) > 0) {
              // A vertex over the land: the sheet lies flat at the still water level.
              expect(Math.abs(y)).toBe(0);
            } else {
              // In the water: a trough leaves water over the seabed, a crest fits the depth.
              expect(y).toBeGreaterThanOrEqual(BREAKER_RATIO * ground - 1e-6);
              expect(y).toBeLessThanOrEqual(-BREAKER_RATIO * 1.25 * ground + 1e-6);
              const fromShore = Math.hypot(wx - ISLAND.cx, wz - ISLAND.cy) - ISLAND.radius;
              if (fromShore > 8) {
                openWaves = Math.max(openWaves, Math.abs(y));
              }
            }
            // Between the vertices (the middle of each quad) the sheet must not stand over dry
            // land either: every quad that touches the island is flat.
            const mx = wx + 75 / seg;
            const mz = wz + 75 / seg;
            if (field.heightAt(mx, mz) > 0) {
              const mid = (y + pos.getY(k + 1) + pos.getY(k + side) + pos.getY(k + side + 1)) / 4;
              overLand = Math.max(overLand, Math.abs(mid));
            } else if (Math.hypot(mx - ISLAND.cx, mz - ISLAND.cy) - ISLAND.radius < 0.3) {
              nearShoreWaves = Math.max(nearShoreWaves, Math.abs(y));
            }
          }
        }
      }
      expect(overLand).toBeLessThan(0.004); // was: the full storm amplitude, drowning the beach
      expect(nearShoreWaves).toBeLessThan(0.03);
      expect(openWaves).toBeGreaterThan(0.2);
    }
    water.dispose();
    world.dispose();
  });

  it('lets the waves die on the bank around the lake', () => {
    const map = islandMap();
    const field = TerrainField.fromGrid(map.grid) as TerrainField;
    const scene = new THREE.Scene();
    const world = new WorldLayer(scene);
    world.sync(map, []);
    const bed = world.bathymetry(LAKE_W, LAKE_H);
    expect(bed).not.toBeNull();
    expect(world.bathymetry(LAKE_W, LAKE_H)).toBe(bed); // cached
    expect(world.bathymetry(LAKE_W + 10, LAKE_H)).not.toBe(bed); // a new lake size
    const waves = new WaveField();
    waves.setBathymetry(world.bathymetry(LAKE_W, LAKE_H));
    waves.setWind(70, 9);
    waves.setSea(2.4, 6);
    expect(bankDepth(0)).toBeGreaterThan(0.05);
    expect(bankDepth(1)).toBe(0);
    for (let t = 0; t < 12; t += 0.4) {
      // Beyond the waterline of the bank (and far out on the plain) the water is still.
      for (const [x, z] of [[-1.5, 10], [LAKE_W + 1.5, 4], [12, -2], [7, LAKE_H + 3], [-40, -40]]) {
        expect(Math.abs(waves.height(x, z, t))).toBe(0);
      }
      // At the lake's edge only what the sand toe allows.
      expect(Math.abs(waves.height(0, 10, t))).toBeLessThanOrEqual(BREAKER_RATIO * bankDepth(0) * 1.25);
    }
    // Out in the middle of the open water the storm is untouched.
    let open = 0;
    for (let t = 0; t < 12; t += 0.1) {
      open = Math.max(open, Math.abs(waves.height(3.5, 3.5, t)));
    }
    expect(open).toBeGreaterThan(0.2);
    expect(field.heightAt(3.5, 3.5)).toBeLessThan(-0.5);
    world.dispose();
  });

  it('keeps a lagoon calm: ripples only, and the sand never comes up in a trough', () => {
    const grid = lagoonGrid();
    const field = TerrainField.fromGrid(grid) as TerrainField;
    const scene = new THREE.Scene();
    const world = new WorldLayer(scene);
    world.sync({ seed: 5, grid, ports: [], waterways: [], landmarks: [], lagoons: [LAGOON] }, []);
    const waves = new WaveField();
    waves.setBathymetry(world.bathymetry(20, 20));
    waves.setShoalReach(0.625);
    waves.setWind(70, 9);
    waves.setSea(2.4, 6);
    let inLagoon = 0;
    let outside = 0;
    for (let t = 0; t < 20; t += 0.11) {
      for (const [dx, dy] of [[0, 0], [1, 0.5], [-1.2, 0.8], [0.3, -1.7], [2.1, 0], [0, 2.6]]) {
        const x = LAGOON.x + dx;
        const y = LAGOON.y + dy;
        const h = waves.height(x, y, t);
        const floor = world.groundY(x, y) as number;
        expect(floor).toBeLessThan(-0.1);
        // Most of the water stays over the sand in every trough.
        expect(h).toBeGreaterThan(floor * 0.3);
        inLagoon = Math.max(inLagoon, Math.abs(h));
      }
      outside = Math.max(outside, Math.abs(waves.height(17, 17, t)));
    }
    expect(outside).toBeGreaterThan(0.25);
    expect(inLagoon).toBeLessThan(0.05);
    expect(inLagoon).toBeLessThan(outside * 0.15);
    // The same bed without the lagoon list is an ordinary shallow: bigger waves.
    const plain = buildBathymetry(field, { nodeY: (i: number, j: number) => (world.groundY(i * 0.25, j * 0.25) as number) } as never, [], 20, 20);
    const sheltered = world.bathymetry(20, 20)!;
    const centre = (sheltered.rows >> 1) * sheltered.cols + (sheltered.cols >> 1);
    expect(sheltered.depth[centre]).toBeCloseTo(plain.depth[centre] * LAGOON_WAVE_DEPTH, 5);
    world.dispose();
  });

  it('hands the height map to both water shaders and drops the pixels over land', () => {
    const map = islandMap();
    const field = TerrainField.fromGrid(map.grid) as TerrainField;
    const scene = new THREE.Scene();
    const water = new WaterSurface(scene);
    const mesh = scene.children[0] as THREE.Mesh;
    for (const q of ['low', 'high'] as const) {
      water.setQuality(QUALITY_PROFILES[q]);
      const mat = mesh.material as THREE.MeshStandardMaterial;
      const lib = THREE.ShaderLib.physical;
      const shader = {
        uniforms: {} as Record<string, { value: unknown }>,
        vertexShader: lib.vertexShader,
        fragmentShader: lib.fragmentShader,
      };
      mat.onBeforeCompile(shader as never, null as never);
      // The shore map reaches the program, the varying is declared on both sides ...
      expect(shader.uniforms['uShoreMap']).toBeDefined();
      expect(shader.uniforms['uShoreUv']).toBeDefined();
      expect(shader.uniforms['uShoreOn']).toBeDefined();
      expect(shader.vertexShader).toContain('varying vec2 vWorldXZ;');
      expect(shader.vertexShader).toContain('vWorldXZ = (modelMatrix * vec4(position, 1.0)).xz;');
      expect(shader.fragmentShader).toContain('varying vec2 vWorldXZ;');
      expect(shader.fragmentShader).toContain('uniform sampler2D uShoreMap;');
      // ... and land pixels are dropped right after the vertex colour is applied.
      const at = shader.fragmentShader.indexOf('discard;');
      expect(at).toBeGreaterThan(shader.fragmentShader.indexOf('#include <color_fragment>'));
      expect(shader.fragmentShader).toMatch(/if \(uShoreOn > 0\.5 && sbShore > 0\.50\d+\) discard;/);
      // Every injected statement is terminated and balanced (no GPU here to compile it).
      for (const src of [shader.vertexShader, shader.fragmentShader]) {
        const ours = src.split('\n').filter((l) => /\bsb[A-Z]|vWorldXZ|vShoalDepth|uShore|uBreak/.test(l));
        expect(ours.length).toBeGreaterThan(1);
        for (const line of ours) {
          expect(line.trim()).toMatch(/[;{}]$/);
          expect((line.match(/\(/g) ?? []).length).toBe((line.match(/\)/g) ?? []).length);
        }
      }

      // Off without a map, on with one: the texture holds the server's height bytes.
      water.setTerrain(null);
      expect(shader.uniforms['uShoreOn'].value).toBe(0);
      water.setTerrain(field);
      expect(shader.uniforms['uShoreOn'].value).toBe(1);
      const tex = shader.uniforms['uShoreMap'].value as THREE.DataTexture;
      expect(tex.image.width).toBe(field.cols);
      expect(tex.image.height).toBe(field.rows);
      const data = tex.image.data as unknown as Uint8Array;
      const node = (i: number, j: number) => data[(j * field.cols + i) * 4];
      expect(node(60, 40)).toBe(255); // the island top (15, 10)
      expect(node(0, 0)).toBeLessThan(128); // open water
      // World (x, z) -> uv lands on the centre of the node's texel.
      const uv = shader.uniforms['uShoreUv'].value as THREE.Vector4;
      expect(15 * uv.x + uv.z).toBeCloseTo((60 + 0.5) / field.cols, 9);
      expect(10 * uv.y + uv.w).toBeCloseTo((40 + 0.5) / field.rows, 9);
    }
    water.dispose();
  });
});
