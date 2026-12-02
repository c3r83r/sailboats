import * as THREE from 'three';
import { GraphicsQuality } from '../../../../store/simulation/simulation.models';
import { localRain } from '../weather-visuals';
import { FrameContext, SceneModule, frozenLake } from './scene-types';

const MAX_FLAKES: Readonly<Record<GraphicsQuality, number>> = { low: 700, medium: 1600, high: 3000 };
const CAPACITY = 3000;
/** Half-size of the box of snow carried around the camera (world units). */
const BOX = 14;
const HEIGHT = 12;
/** Flakes drift down slowly (units/s) and sway; the wind carries them along. */
const FALL_SPEED = 1.1;
const SWAY = 0.35;
const LEVEL_RATE = 0.8;
const FLAKE_SIZE = 0.11;

/** The precipitation falls as snow: a winter lake, or the weather says so. */
export function isSnowing(frame: Pick<FrameContext, 'season' | 'weather'>): boolean {
  return frozenLake(frame) || frame.weather?.precipitation === 'snow';
}

/**
 * Snowfall in 3D: soft flakes in a box carried around the camera, drifting
 * down slowly, swaying and blown along by the wind - as many as the local
 * precipitation (showers under their cells, steady snow from the stratus
 * deck) asks for. Replaces the rain on a winter lake. One draw call.
 */
export class SnowLayer implements SceneModule {
  private readonly points: THREE.Points;
  private readonly geo = new THREE.BufferGeometry();
  private readonly pos = new Float32Array(CAPACITY * 3);
  private readonly speed = new Float32Array(CAPACITY);
  private readonly phase = new Float32Array(CAPACITY);
  private readonly texture: THREE.DataTexture;
  private readonly material: THREE.PointsMaterial;
  private level = 0;
  private seeded = false;

  constructor(private readonly scene: THREE.Scene) {
    const attr = new THREE.BufferAttribute(this.pos, 3);
    attr.setUsage(THREE.DynamicDrawUsage);
    this.geo.setAttribute('position', attr);
    this.texture = makeFlakeTexture();
    this.material = new THREE.PointsMaterial({
      color: 0xffffff,
      size: FLAKE_SIZE,
      sizeAttenuation: true,
      map: this.texture,
      transparent: true,
      opacity: 0.92,
      depthWrite: false,
    });
    this.points = new THREE.Points(this.geo, this.material);
    this.points.frustumCulled = false;
    this.points.visible = false;
    this.points.renderOrder = 4;
    scene.add(this.points);
    for (let i = 0; i < CAPACITY; i++) {
      this.speed[i] = 0.75 + Math.random() * 0.5;
      this.phase[i] = Math.random() * Math.PI * 2;
    }
  }

  /** Flakes drawn this frame (0 when it is not snowing). */
  get active(): number {
    return this.points.visible ? this.geo.drawRange.count : 0;
  }

  update(frame: FrameContext): void {
    const target = isSnowing(frame) ? localRain(frame.weather, frame.cloudAge, frame.focusX, frame.focusY) : 0;
    this.level += (target - this.level) * (1 - Math.exp(-LEVEL_RATE * frame.dt));
    const max = MAX_FLAKES[frame.quality] ?? MAX_FLAKES.medium;
    const active = Math.min(CAPACITY, Math.round(max * this.level));
    if (active < 8) {
      this.points.visible = false;
      return;
    }
    const cam = frame.camera.position;
    const pos = this.pos;
    if (!this.seeded) {
      this.seeded = true;
      for (let i = 0; i < CAPACITY; i++) {
        pos[i * 3] = cam.x + (Math.random() * 2 - 1) * BOX;
        pos[i * 3 + 1] = Math.random() * HEIGHT;
        pos[i * 3 + 2] = cam.z + (Math.random() * 2 - 1) * BOX;
      }
    }
    this.points.visible = true;
    const rad = (frame.windDirection * Math.PI) / 180;
    const drift = 0.35 * frame.windStrength;
    const vx = Math.cos(rad) * drift;
    const vz = Math.sin(rad) * drift;
    const dt = frame.dt;
    const t = frame.t;
    for (let i = 0; i < active; i++) {
      const o = i * 3;
      const s = this.speed[i];
      const sway = Math.sin(t * 1.3 + this.phase[i]) * SWAY;
      let x = pos[o] + (vx * s + sway) * dt;
      let y = pos[o + 1] - FALL_SPEED * s * dt;
      let z = pos[o + 2] + (vz * s + Math.cos(t * 1.1 + this.phase[i]) * SWAY) * dt;
      if (y < 0) {
        y += HEIGHT; // landed on the ice: back up at the top of the box
      }
      // Keep the box around the camera (wrap, so the snow never thins out behind it).
      if (x < cam.x - BOX) x += 2 * BOX;
      else if (x > cam.x + BOX) x -= 2 * BOX;
      if (z < cam.z - BOX) z += 2 * BOX;
      else if (z > cam.z + BOX) z -= 2 * BOX;
      pos[o] = x;
      pos[o + 1] = y;
      pos[o + 2] = z;
    }
    this.geo.setDrawRange(0, active);
    (this.geo.attributes['position'] as THREE.BufferAttribute).needsUpdate = true;
    // Flakes take the light of the scene: grey at dusk, dim at night.
    const day = frame.env.daylight;
    this.material.color.setScalar(0.35 + 0.65 * day);
  }

  dispose(): void {
    this.scene.remove(this.points);
    this.geo.dispose();
    this.material.dispose();
    this.texture.dispose();
  }
}

/** A soft round flake: white, fading out to the rim (RGBA bytes, no canvas). */
function makeFlakeTexture(): THREE.DataTexture {
  const n = 32;
  const data = new Uint8Array(n * n * 4);
  for (let y = 0; y < n; y++) {
    for (let x = 0; x < n; x++) {
      const d = Math.hypot(x + 0.5 - n / 2, y + 0.5 - n / 2) / (n / 2);
      const a = Math.max(0, 1 - d * d) ** 1.5;
      const o = (y * n + x) * 4;
      data[o] = 255;
      data[o + 1] = 255;
      data[o + 2] = 255;
      data[o + 3] = Math.round(a * 255);
    }
  }
  const tex = new THREE.DataTexture(data, n, n, THREE.RGBAFormat);
  tex.magFilter = THREE.LinearFilter;
  tex.minFilter = THREE.LinearFilter;
  tex.needsUpdate = true;
  return tex;
}
