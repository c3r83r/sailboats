import * as THREE from 'three';
import { Mark } from '../../../../store/simulation/simulation.models';
import { computeEnvironment, createEnvironment } from '../weather-visuals';
import { MarkLayer } from './mark-layer';
import { FrameContext } from './scene-types';
import { WaveField } from './wave-field';

const ME = 'user-1';

const mark = (id: string, x: number, y: number, shared: boolean, number = 1, ownerId = ME): Mark => ({
  id,
  ownerId,
  ownerName: ownerId === ME ? 'Ala' : 'Ola',
  x,
  y,
  number,
  shared,
});

describe('MarkLayer (3D player marks)', () => {
  const texts: string[] = [];

  beforeAll(() => {
    // jsdom has no 2D canvas: a stub that records the label text.
    const stub = {
      measureText: (s: string) => ({ width: s.length * 16 }),
      scale: () => undefined,
      beginPath: () => undefined,
      moveTo: () => undefined,
      arcTo: () => undefined,
      closePath: () => undefined,
      fill: () => undefined,
      stroke: () => undefined,
      fillRect: () => undefined,
      fillText: (s: string) => texts.push(s),
      createRadialGradient: () => ({ addColorStop: () => undefined }),
    };
    jest.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue(stub as unknown as CanvasRenderingContext2D);
  });

  afterAll(() => {
    jest.restoreAllMocks();
  });

  const waves = new WaveField();
  waves.setWind(90, 8);
  waves.setSea(1.2, 4);

  const frame = (t: number, lamps = 0, focusX = 10, focusY = 10): FrameContext => {
    const env = computeEnvironment(null, createEnvironment());
    env.lampsOn = lamps;
    const camera = new THREE.PerspectiveCamera(52, 16 / 9, 0.2, 400);
    camera.position.set(focusX, 3, focusY + 6);
    return {
      t,
      dt: 1 / 60,
      focusX,
      focusY,
      windDirection: 90,
      windStrength: 8,
      waves,
      env,
      weather: null,
      cloudAge: 0,
      newStrikes: [],
      quality: 'low',
      worldWidth: 28,
      camera,
    };
  };

  const buoys = (scene: THREE.Scene) => scene.children.filter((o) => o instanceof THREE.Group);
  const sprites = (scene: THREE.Scene) => scene.children.filter((o): o is THREE.Sprite => o instanceof THREE.Sprite);
  const meshes = (o: THREE.Object3D) => {
    const out: THREE.Mesh[] = [];
    o.traverse((c) => {
      if (c instanceof THREE.Mesh) {
        out.push(c);
      }
    });
    return out;
  };

  it('builds a buoy, a label and a lamp per mark; labels carry the Roman numeral and the owner', () => {
    texts.length = 0;
    const scene = new THREE.Scene();
    const layer = new MarkLayer(scene);
    layer.update([mark('s1', 10, 10, true, 1), mark('s2', 12, 10, true, 2, 'user-2'), mark('p', 9, 11, false, 7)], frame(0), 540);
    expect(layer.size).toBe(3);
    expect(buoys(scene).length).toBe(3);
    expect(sprites(scene).length).toBe(6); // label + lamp each
    expect(layer.labelOf('s1')).toBe('I · Ala');
    expect(layer.labelOf('s2')).toBe('II · Ola');
    expect(layer.labelOf('p')).toBe('7');
    expect(texts).toEqual(expect.arrayContaining(['I · Ala', 'II · Ola', '7']));
    layer.dispose();
  });

  it('shares geometry and materials between buoys of a kind; shared ones stand taller than private ones', () => {
    const scene = new THREE.Scene();
    const layer = new MarkLayer(scene);
    layer.update([mark('a', 10, 10, true), mark('b', 11, 10, true, 2), mark('c', 12, 10, false)], frame(0), 540);
    const [a, b, c] = buoys(scene);
    const ma = meshes(a);
    const mb = meshes(b);
    expect(ma.length).toBe(mb.length);
    ma.forEach((m, i) => {
      expect(m.geometry).toBe(mb[i].geometry);
      expect(m.material).toBe(mb[i].material);
    });
    const height = (o: THREE.Object3D) => {
      o.position.set(0, 0, 0);
      o.rotation.set(0, 0, 0);
      o.updateMatrixWorld(true);
      return new THREE.Box3().setFromObject(o).max.y;
    };
    const shared = height(a);
    const own = height(c);
    // About 0.5 units over the water (a sloop is 1.23 long; a health buoy ~0.56 tall).
    expect(shared).toBeGreaterThan(0.5);
    expect(shared).toBeLessThan(0.7);
    expect(own).toBeLessThan(shared * 0.7);
    layer.dispose();
  });

  it('rides the waves, follows a moved mark and drops one that is gone', () => {
    const scene = new THREE.Scene();
    const layer = new MarkLayer(scene);
    const first = [mark('a', 10, 10, true), mark('b', 11, 9, false)];
    const ys = new Set<string>();
    for (let t = 0; t < 3; t += 0.25) {
      layer.update(first, frame(t), 540);
      const buoy = buoys(scene)[0];
      expect(buoy.position.x).toBe(10);
      expect(buoy.position.z).toBe(10);
      expect(buoy.position.y).toBeCloseTo(waves.height(10, 10, t) - 0.06, 6);
      ys.add(buoy.position.y.toFixed(3));
    }
    expect(ys.size).toBeGreaterThan(3); // it bobs

    // The shared mark moved (same id), the private one was removed.
    layer.update([mark('a', 14, 8, true)], frame(3), 540);
    expect(layer.size).toBe(1);
    expect(buoys(scene).length).toBe(1);
    expect(sprites(scene).length).toBe(2);
    expect(buoys(scene)[0].position.x).toBe(14);
    layer.dispose();
  });

  it('keeps the labels readable on screen and shows the lamps only at night', () => {
    const scene = new THREE.Scene();
    const layer = new MarkLayer(scene);
    const marks = [mark('a', 10, 4, true, 3)];
    layer.update(marks, frame(0, 0), 540);
    const [label, lamp] = sprites(scene);
    expect(lamp.visible).toBe(false);
    expect(label.visible).toBe(true);
    const f = frame(0, 0);
    const d = label.position.distanceTo(f.camera.position);
    const px = (label.scale.y * 540) / (2 * d * Math.tan((52 * Math.PI) / 360));
    expect(px).toBeGreaterThanOrEqual(12.99);
    expect(px).toBeLessThanOrEqual(22.01);

    layer.update(marks, frame(0.1, 1), 540);
    expect(lamp.visible).toBe(true);
    expect((lamp.material as THREE.SpriteMaterial).blending).toBe(THREE.AdditiveBlending);

    // Beyond the fog: nothing to see.
    layer.update(marks, frame(0.2, 1, 200, 200), 540);
    expect(lamp.visible).toBe(false);
    expect(label.visible).toBe(false);
    layer.dispose();
  });

  it('frees everything on dispose', () => {
    const scene = new THREE.Scene();
    const layer = new MarkLayer(scene);
    layer.update([mark('a', 10, 10, true), mark('b', 11, 10, false)], frame(0), 540);
    const label = sprites(scene)[0];
    const labelMaterial = label.material as THREE.SpriteMaterial;
    const labelTexture = labelMaterial.map!;
    const buoyGeometry = meshes(buoys(scene)[0])[0].geometry;
    const disposed: string[] = [];
    labelMaterial.addEventListener('dispose', () => disposed.push('label material'));
    labelTexture.addEventListener('dispose', () => disposed.push('label texture'));
    buoyGeometry.addEventListener('dispose', () => disposed.push('geometry'));
    layer.dispose();
    expect(scene.children.length).toBe(0);
    expect(disposed).toEqual(expect.arrayContaining(['label material', 'label texture', 'geometry']));
    expect(layer.size).toBe(0);
  });
});
