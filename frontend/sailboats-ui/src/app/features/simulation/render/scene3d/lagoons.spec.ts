import * as THREE from 'three';
import { Lagoon, TerrainGrid } from '../../../../store/simulation/simulation.models';
import { computeEnvironment, createEnvironment } from '../weather-visuals';
import { TerrainField } from '../terrain-field';
import { lagoonFactor } from './lagoon-zones';
import { NameLabels } from './name-labels';
import { QUALITY_PROFILES } from './quality';
import { FrameContext } from './scene-types';
import { TerrainRelief } from './terrain-mesh';
import { WaterSurface } from './water-surface';
import { WaveField } from './wave-field';

const LAGOON: Lagoon = { id: 'lg-1', name: 'Laguna Testowa', x: 10, y: 10, radius: 3 };

/** Deep water, a knee-deep basin (h ~ -0.012) of radius 3 behind a low spit (h ~ +0.016). */
function lagoonGrid(): TerrainGrid {
  const cell = 0.25;
  const cols = 81;
  const rows = 81;
  let bin = '';
  for (let j = 0; j < rows; j++) {
    for (let i = 0; i < cols; i++) {
      const d = Math.hypot(i * cell - LAGOON.x, j * cell - LAGOON.y);
      const h = d < 3 ? -0.012 : d < 3.6 ? 0.016 : -0.4;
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

  it('paints knee-deep lagoon water turquoise and see-through, surf only at the rim', () => {
    const field = TerrainField.fromGrid(lagoonGrid());
    expect(field).not.toBeNull();
    const scene = new THREE.Scene();
    const water = new WaterSurface(scene);
    water.setQuality(QUALITY_PROFILES.high);
    water.setTerrain(field);
    const mesh = () => scene.children.find((o) => (o as THREE.Mesh).isMesh) as THREE.Mesh;
    const sample = () => {
      const geo = mesh().geometry;
      const pos = geo.getAttribute('position') as THREE.BufferAttribute;
      const ox = mesh().position.x;
      const oz = mesh().position.z;
      // The vertex nearest the lagoon centre.
      let best = 0;
      let bestD = Infinity;
      for (let i = 0; i < pos.count; i++) {
        const d = Math.hypot(pos.getX(i) + ox - LAGOON.x, pos.getZ(i) + oz - LAGOON.y);
        if (d < bestD) {
          bestD = d;
          best = i;
        }
      }
      return {
        lagoon: (geo.getAttribute('lagoon') as THREE.BufferAttribute).getX(best),
        foam: (geo.getAttribute('foam') as THREE.BufferAttribute).getX(best),
        alpha: (geo.getAttribute('color') as THREE.BufferAttribute).getW(best),
        green: (geo.getAttribute('color') as THREE.BufferAttribute).getY(best),
      };
    };
    // Without the lagoon list the basin is ordinary shallows (surf foam everywhere).
    water.update(frameAt(10, 10));
    const plain = sample();
    expect(plain.lagoon).toBe(0);
    water.setLagoons([LAGOON]);
    water.update(frameAt(10, 10));
    const lagoon = sample();
    expect(lagoon.lagoon).toBeGreaterThan(0.9);
    expect(lagoon.foam).toBeLessThan(plain.foam);
    expect(lagoon.foam).toBe(0);
    expect(lagoon.alpha).toBeLessThan(plain.alpha + 1e-6);
    expect(lagoon.green).toBeGreaterThan(plain.green);
    water.dispose();
  });

  it('keeps a low sand spit just clear of the water (beach berm), lagoon floor below it', () => {
    const field = TerrainField.fromGrid(lagoonGrid())!;
    const relief = new TerrainRelief(field);
    const spit = relief.yAt(LAGOON.x + 3.3, LAGOON.y);
    expect(spit).toBeGreaterThan(0.02);
    expect(spit).toBeLessThan(0.12);
    const floor = relief.yAt(LAGOON.x, LAGOON.y);
    expect(floor).toBeLessThan(0);
    expect(floor).toBeGreaterThan(-0.35); // knee-deep, not a hole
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
