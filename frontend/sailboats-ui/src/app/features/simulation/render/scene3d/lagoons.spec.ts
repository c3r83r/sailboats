import * as THREE from 'three';
import { Lagoon, TerrainGrid } from '../../../../store/simulation/simulation.models';
import { computeEnvironment, createEnvironment } from '../weather-visuals';
import { TerrainField } from '../terrain-field';
import { LAGOON_MAX_DEPTH as RASTER_LAGOON_MAX_DEPTH } from '../world2d/terrain-raster';
import { LAGOON_MAX_DEPTH, lagoonFactor } from './lagoon-zones';
import { NameLabels } from './name-labels';
import { QUALITY_PROFILES } from './quality';
import { FrameContext } from './scene-types';
import { TerrainMesh, TerrainRelief } from './terrain-mesh';
import { WaterSurface } from './water-surface';
import { WaveField } from './wave-field';

const LAGOON: Lagoon = { id: 'lg-1', name: 'Laguna Testowa', x: 10, y: 10, radius: 3 };

/**
 * Deep water around a lagoon of radius 3 carved like the server does it: the
 * floor from h = -0.06 in the middle up to about -0.033 at 0.8 of the radius,
 * then the bar at -0.016, behind a low spit (h ~ +0.016).
 */
function lagoonGrid(): TerrainGrid {
  const cell = 0.25;
  const cols = 81;
  const rows = 81;
  let bin = '';
  for (let j = 0; j < rows; j++) {
    for (let i = 0; i < cols; i++) {
      const d = Math.hypot(i * cell - LAGOON.x, j * cell - LAGOON.y);
      const rr = d / LAGOON.radius;
      const h = rr < 0.8 ? -(0.026 + 0.034 * (1 - rr)) : rr < 1 ? -0.016 : d < 3.6 ? 0.016 : -0.4;
      bin += String.fromCharCode(Math.max(0, Math.min(255, Math.round(128 + h * 127))));
    }
  }
  return { cols, rows, cell, heights: btoa(bin) };
}

function frameAt(x: number, y: number): FrameContext {
  const waves = new WaveField();
  waves.setWind(90, 6);
  return {
    t: 1,
    dt: 1 / 60,
    focusX: x,
    focusY: y,
    windDirection: 90,
    windStrength: 6,
    waves,
    env: computeEnvironment(null, createEnvironment()),
    weather: null,
    cloudAge: 0,
    newStrikes: [],
    quality: 'high',
    worldWidth: 20,
    camera: new THREE.PerspectiveCamera(),
  };
}

describe('lagoons in 3D', () => {
  beforeAll(() => {
    jest.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue(null);
  });

  afterAll(() => {
    jest.restoreAllMocks();
  });

  it('gives a smooth lagoon factor: full inside, nothing past the rim', () => {
    expect(lagoonFactor([LAGOON], 10, 10)).toBe(1);
    expect(lagoonFactor([LAGOON], 12, 10)).toBe(1);
    const rim = lagoonFactor([LAGOON], 13, 10);
    expect(rim).toBeGreaterThan(0);
    expect(rim).toBeLessThan(1);
    expect(lagoonFactor([LAGOON], 14, 10)).toBe(0);
    expect(lagoonFactor([], 10, 10)).toBe(0);
  });

  it('paints lagoon water clear turquoise, deeper toward the middle, surf only at the rim', () => {
    const field = TerrainField.fromGrid(lagoonGrid());
    expect(field).not.toBeNull();
    const scene = new THREE.Scene();
    const water = new WaterSurface(scene);
    water.setQuality(QUALITY_PROFILES.high);
    water.setTerrain(field);
    const mesh = () => scene.children.find((o) => (o as THREE.Mesh).isMesh) as THREE.Mesh;
    // The water vertex nearest world (x, y).
    const sample = (x: number, y: number) => {
      const geo = mesh().geometry;
      const pos = geo.getAttribute('position') as THREE.BufferAttribute;
      const ox = mesh().position.x;
      const oz = mesh().position.z;
      let best = 0;
      let bestD = Infinity;
      for (let i = 0; i < pos.count; i++) {
        const d = Math.hypot(pos.getX(i) + ox - x, pos.getZ(i) + oz - y);
        if (d < bestD) {
          bestD = d;
          best = i;
        }
      }
      const color = geo.getAttribute('color') as THREE.BufferAttribute;
      return {
        lagoon: (geo.getAttribute('lagoon') as THREE.BufferAttribute).getX(best),
        foam: (geo.getAttribute('foam') as THREE.BufferAttribute).getX(best),
        alpha: color.getW(best),
        red: color.getX(best),
        green: color.getY(best),
      };
    };
    const centre = (): [number, number] => [LAGOON.x, LAGOON.y];
    const bar = (): [number, number] => [LAGOON.x + 0.9 * LAGOON.radius, LAGOON.y];
    const rim = (): [number, number] => [LAGOON.x, LAGOON.y + 0.7 * LAGOON.radius];
    // Without the lagoon list the basin is ordinary shallows: deep blue in the middle, surf on the bar.
    water.update(frameAt(10, 10));
    const plain = { centre: sample(...centre()), bar: sample(...bar()) };
    expect(plain.centre.lagoon).toBe(0);
    expect(plain.bar.foam).toBeGreaterThan(0);
    water.setLagoons([LAGOON]);
    water.update(frameAt(10, 10));
    const lagoon = { centre: sample(...centre()), rim: sample(...rim()), bar: sample(...bar()) };
    expect(lagoon.centre.lagoon).toBeGreaterThan(0.9);
    expect(lagoon.rim.lagoon).toBeGreaterThan(0.9);
    expect(lagoon.centre.foam).toBe(0);
    expect(lagoon.rim.foam).toBe(0);
    expect(lagoon.bar.foam).toBeLessThan(plain.bar.foam);
    // Clear turquoise, more see-through than plain water ...
    expect(lagoon.centre.alpha).toBeLessThan(plain.centre.alpha);
    expect(lagoon.centre.green).toBeGreaterThan(plain.centre.green);
    expect(lagoon.centre.green).toBeGreaterThan(lagoon.centre.red);
    // ... and visibly deeper in the middle: fuller colour, less of the sand showing through.
    expect(lagoon.centre.alpha).toBeGreaterThan(lagoon.rim.alpha + 0.08);
    expect(lagoon.rim.alpha).toBeGreaterThan(lagoon.bar.alpha);
    expect(lagoon.centre.red).toBeLessThan(lagoon.rim.red);
    water.dispose();
  });

  it('keeps a low sand spit just clear of the water (beach berm), the floor waist- to chest-deep below it', () => {
    const field = TerrainField.fromGrid(lagoonGrid())!;
    const relief = new TerrainRelief(field);
    const spit = relief.yAt(LAGOON.x + 3.3, LAGOON.y);
    expect(spit).toBeGreaterThan(0.02);
    expect(spit).toBeLessThan(0.12);
    // One unit ~ 5 m: about 0.7 m over the bar, 1.7 m in the middle - a rider still stands.
    const bar = relief.yAt(LAGOON.x + 0.9 * LAGOON.radius, LAGOON.y);
    expect(bar).toBeLessThan(-0.11);
    expect(bar).toBeGreaterThan(-0.16);
    const floor = relief.yAt(LAGOON.x, LAGOON.y);
    expect(floor).toBeLessThan(-0.3);
    expect(floor).toBeGreaterThan(-0.4);
  });

  it('gives the lagoon floor clean sand, a shade cooler in the deep middle', () => {
    const grid = lagoonGrid();
    const field = TerrainField.fromGrid(grid)!;
    const relief = new TerrainRelief(field);
    const luma = (lagoons: Lagoon[], i: number, j: number) => {
      const scene = new THREE.Scene();
      const terrain = new TerrainMesh(scene);
      terrain.build(field, relief, lagoons);
      const color = (scene.children[0] as THREE.Mesh).geometry.getAttribute('color') as THREE.BufferAttribute;
      const k = j * grid.cols + i;
      const y = 0.2126 * color.getX(k) + 0.7152 * color.getY(k) + 0.0722 * color.getZ(k);
      terrain.dispose();
      return y;
    };
    const ci = LAGOON.x / grid.cell;
    const cj = LAGOON.y / grid.cell;
    const rimI = ci + Math.round((0.7 * LAGOON.radius) / grid.cell);
    const middle = luma([LAGOON], ci, cj);
    const rimFloor = luma([LAGOON], rimI, cj);
    expect(middle).toBeLessThan(rimFloor); // reads deeper in the middle ...
    expect(middle).toBeGreaterThan(luma([], ci, cj) * 2); // ... but far lighter than an ordinary seabed that deep
    // The 2D raster keys its lagoon look on the same depth limit, deeper than any lagoon floor.
    expect(RASTER_LAGOON_MAX_DEPTH).toBe(LAGOON_MAX_DEPTH);
    expect(LAGOON_MAX_DEPTH).toBeGreaterThan(0.06 * 1.3);
  });

  it('shows lagoon names as quiet place labels, replaced with the map', () => {
    const scene = new THREE.Scene();
    const labels = new NameLabels(scene);
    jest.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue({
      scale: () => undefined,
      fillText: () => undefined,
      measureText: () => ({ width: 120 }),
    } as unknown as CanvasRenderingContext2D);
    labels.setPlaces([{ id: 'a', name: 'Laguna A', x: 1, y: 0.5, z: 2 }, { id: 'b', name: 'Laguna B', x: 5, y: 0.5, z: 2 }]);
    expect(scene.children.filter((o) => (o as THREE.Sprite).isSprite).length).toBe(2);
    labels.setPlaces([{ id: 'c', name: 'Laguna C', x: 9, y: 0.5, z: 2 }]);
    const sprites = scene.children.filter((o) => (o as THREE.Sprite).isSprite) as THREE.Sprite[];
    expect(sprites.length).toBe(1);
    expect(sprites[0].position.x).toBe(9);
    // Hidden from far away.
    const camera = new THREE.PerspectiveCamera();
    camera.position.set(9, 10, 80);
    labels.fitToCamera(camera, 600);
    expect(sprites[0].visible).toBe(false);
    camera.position.set(9, 3, 10);
    labels.fitToCamera(camera, 600);
    expect(sprites[0].visible).toBe(true);
    labels.dispose();
    jest.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue(null);
  });
});
