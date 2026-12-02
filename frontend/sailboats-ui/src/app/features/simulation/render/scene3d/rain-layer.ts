import * as THREE from 'three';
import { GraphicsQuality } from '../../../../store/simulation/simulation.models';
import { localRain } from '../weather-visuals';
import { FrameContext, SceneModule } from './scene-types';
import { isSnowing } from './snow-layer';

const MAX_DROPS: Readonly<Record<GraphicsQuality, number>> = { low: 800, medium: 2000, high: 4000 };
const CAPACITY = 4000;
/** Half-size of the box of rain carried around the camera (world units). */
const BOX = 16;
const ABOVE = 12;
const BELOW = 8;
const FALL_SPEED = 14; // units/s
const DROP_LENGTH = 0.55;
const LEVEL_RATE = 1.5; // 1/s — how fast the shower fades in/out as you sail in/out of it

/**
 * Rain falling around the camera: up to 4000 streaks (high quality) in ONE
 * LineSegments buffer, recycled inside a box that travels with the camera.
 * The number of visible drops follows the rain at the player (showers under
 * the cells plus the lake-wide drizzle), easing in and out; drops lean with
 * the wind.
 */
export class RainLayer implements SceneModule {
  private readonly geo = new THREE.BufferGeometry();
  private readonly mat = new THREE.LineBasicMaterial({
    color: 0xc9d6e2,
    transparent: true,
    opacity: 0.4,
    depthWrite: false,
    fog: true,
  });
  private readonly lines: THREE.LineSegments;
  private readonly positions = new Float32Array(CAPACITY * 2 * 3);
  /** Drop heads (x, y, z) and per-drop speed factor. */
  private readonly heads = new Float32Array(CAPACITY * 3);
  private readonly speed = new Float32Array(CAPACITY);
  private seeded = false;
  private level = 0;

  constructor(private readonly scene: THREE.Scene) {
    const attr = new THREE.BufferAttribute(this.positions, 3);
    attr.setUsage(THREE.DynamicDrawUsage);
    this.geo.setAttribute('position', attr);
    this.geo.setDrawRange(0, 0);
    this.lines = new THREE.LineSegments(this.geo, this.mat);
    this.lines.frustumCulled = false;
    this.lines.visible = false;
    this.lines.renderOrder = 4;
    scene.add(this.lines);
    for (let i = 0; i < CAPACITY; i++) {
      this.speed[i] = 0.8 + Math.random() * 0.4;
    }
  }

  update(frame: FrameContext): void {
    // Snow, not rain, on a winter lake (SnowLayer).
    const target = isSnowing(frame) ? 0 : localRain(frame.weather, frame.cloudAge, frame.focusX, frame.focusY);
    this.level += (target - this.level) * (1 - Math.exp(-LEVEL_RATE * frame.dt));
    const max = MAX_DROPS[frame.quality] ?? MAX_DROPS.medium;
    const active = Math.min(CAPACITY, Math.round(max * this.level));
    if (active < 8) {
      this.lines.visible = false;
      return;
    }
    const cam = frame.camera.position;
    if (!this.seeded) {
      this.seeded = true;
      for (let i = 0; i < CAPACITY; i++) {
        this.respawn(i, cam.x, cam.y, cam.z, true);
      }
    }
    this.lines.visible = true;
    // Wind drift in units/s (lake wind strength is ~2..13).
    const rad = (frame.windDirection * Math.PI) / 180;
    const drift = 0.45 * frame.windStrength;
    const vx = Math.cos(rad) * drift;
    const vz = Math.sin(rad) * drift;
    const vlen = Math.hypot(vx, FALL_SPEED, vz);
    const lx = (vx / vlen) * DROP_LENGTH;
    const ly = (-FALL_SPEED / vlen) * DROP_LENGTH;
    const lz = (vz / vlen) * DROP_LENGTH;
    const dt = frame.dt;
    const h = this.heads;
    const pos = this.positions;
    for (let i = 0; i < active; i++) {
      const o = i * 3;
      const k = this.speed[i];
      let x = h[o] + vx * k * dt;
      const y = h[o + 1] - FALL_SPEED * k * dt;
      let z = h[o + 2] + vz * k * dt;
      // Keep the box centred on the camera: drops left behind wrap around.
      if (x < cam.x - BOX) x += BOX * 2;
      else if (x > cam.x + BOX) x -= BOX * 2;
      if (z < cam.z - BOX) z += BOX * 2;
      else if (z > cam.z + BOX) z -= BOX * 2;
      h[o] = x;
      h[o + 1] = y;
      h[o + 2] = z;
      if (y < Math.max(-0.2, cam.y - BELOW)) {
        this.respawn(i, cam.x, cam.y, cam.z, false);
      }
      const p = i * 6;
      pos[p] = h[o];
      pos[p + 1] = h[o + 1];
      pos[p + 2] = h[o + 2];
      pos[p + 3] = h[o] - lx;
      pos[p + 4] = h[o + 1] - ly;
      pos[p + 5] = h[o + 2] - lz;
    }
    this.geo.setDrawRange(0, active * 2);
    (this.geo.attributes['position'] as THREE.BufferAttribute).needsUpdate = true;
    // Paler by day, dim at night.
    const env = frame.env;
    const lum = 0.35 + 0.55 * env.daylight + env.flash * 0.6;
    this.mat.color.setRGB(0.75 * lum, 0.82 * lum, 0.9 * lum);
    this.mat.opacity = 0.25 + 0.3 * this.level;
  }

  dispose(): void {
    this.scene.remove(this.lines);
    this.geo.dispose();
    this.mat.dispose();
  }

  private respawn(i: number, cx: number, cy: number, cz: number, anywhere: boolean): void {
    const o = i * 3;
    this.heads[o] = cx + (Math.random() * 2 - 1) * BOX;
    this.heads[o + 1] = anywhere ? cy - BELOW + Math.random() * (ABOVE + BELOW) : cy + ABOVE * (0.6 + 0.4 * Math.random());
    this.heads[o + 2] = cz + (Math.random() * 2 - 1) * BOX;
  }
}
