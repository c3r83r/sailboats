import * as THREE from 'three';
import { NameLabels } from './name-labels';

describe('NameLabels on-screen size', () => {
  beforeAll(() => {
    // jsdom has no 2D canvas: a minimal stub so the label texture can be drawn.
    const stub = {
      measureText: () => ({ width: 100 }),
      scale: () => undefined,
      beginPath: () => undefined,
      moveTo: () => undefined,
      arcTo: () => undefined,
      closePath: () => undefined,
      roundRect: () => undefined,
      fill: () => undefined,
      stroke: () => undefined,
      fillText: () => undefined,
      fillRect: () => undefined,
      save: () => undefined,
      restore: () => undefined,
      arc: () => undefined,
      lineTo: () => undefined,
    };
    jest.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue(stub as unknown as CanvasRenderingContext2D);
  });

  function setup(distance: number): { sprite: THREE.Sprite; labels: NameLabels; camera: THREE.PerspectiveCamera } {
    const scene = new THREE.Scene();
    const labels = new NameLabels(scene);
    labels.sync('b1', { name: 'Pirat Rudy', anchored: false, health: 100, sunk: false, capsized: false }, 0, 2, 0, true);
    const camera = new THREE.PerspectiveCamera(52, 16 / 9, 0.2, 400);
    camera.position.set(0, 2, distance);
    labels.fitToCamera(camera, 540);
    return { sprite: scene.children[0] as THREE.Sprite, labels, camera };
  }

  // On-screen height (px) of the label — an undamaged label is just the name row.
  function namePx(sprite: THREE.Sprite, distance: number): number {
    const pxPerUnit = 540 / (2 * distance * Math.tan((52 * Math.PI) / 360));
    return sprite.scale.y * pxPerUnit;
  }

  it('keeps a nearby label small and a distant one readable', () => {
    const near = setup(3);
    expect(near.sprite.visible).toBe(true);
    expect(namePx(near.sprite, 3)).toBeLessThanOrEqual(28.01);
    const far = setup(60);
    expect(namePx(far.sprite, 60)).toBeGreaterThanOrEqual(13.99);
  });

  it('hides a label right next to the camera', () => {
    const { sprite } = setup(1.5);
    expect(sprite.visible).toBe(false);
  });
});
