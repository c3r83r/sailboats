import * as THREE from 'three';
import { deg2rad } from '../../shared/sim-math';
import { FrameContext, SceneModule } from './scene-types';

const STREAK_COUNT = 130;
/** Extent (scene units) of the streak field around the player. */
const FIELD_SIZE = 60;
/** Max wander of each streak off the wind axis (radians). */
const WANDER = 0.35;

/**
 * A field of short line "streaks" drifting downwind around the player so the
 * wind direction is visible in 3D (they stream toward `windDirection`, i.e.
 * away from where the wind blows from).
 */
export class WindStreaks implements SceneModule {
  private readonly lines: THREE.LineSegments;
  private readonly geo: THREE.BufferGeometry;
  private readonly mat: THREE.LineBasicMaterial;
  /** xyz per streak head, relative to the player. */
  private readonly heads = new Float32Array(STREAK_COUNT * 3);
  /** Per streak: meander phase, speed jitter. */
  private readonly phase = new Float32Array(STREAK_COUNT * 2);

  constructor(private readonly scene: THREE.Scene) {
    const half = FIELD_SIZE / 2;
    for (let i = 0; i < STREAK_COUNT; i++) {
      this.heads[i * 3] = (Math.random() * 2 - 1) * half;
      this.heads[i * 3 + 1] = 0.5 + Math.random() * 4.5;
      this.heads[i * 3 + 2] = (Math.random() * 2 - 1) * half;
      this.phase[i * 2] = Math.random() * Math.PI * 2;
      this.phase[i * 2 + 1] = 0.8 + Math.random() * 0.5;
    }
    this.geo = new THREE.BufferGeometry();
    const attr = new THREE.BufferAttribute(new Float32Array(STREAK_COUNT * 2 * 3), 3);
    attr.setUsage(THREE.DynamicDrawUsage);
    this.geo.setAttribute('position', attr);
    this.mat = new THREE.LineBasicMaterial({ color: 0xf0f8ff, transparent: true, opacity: 0.34 });
    this.lines = new THREE.LineSegments(this.geo, this.mat);
    this.lines.frustumCulled = false;
    scene.add(this.lines);
  }

  update(frame: FrameContext): void {
    const { dt, t, focusX, focusY, windStrength } = frame;
    const rad = deg2rad(frame.windDirection);
    // Fresh breeze: visible but calm drift. Each gust wanders a little to the
    // side (a slowly varying heading) so they curl instead of racing straight.
    const speed = 3 + windStrength * 0.7;
    const streak = 0.8 + windStrength * 0.13;
    const half = FIELD_SIZE / 2;
    const attr = this.geo.attributes['position'] as THREE.BufferAttribute;
    const pos = attr.array as Float32Array;
    const heads = this.heads;
    for (let i = 0; i < STREAK_COUNT; i++) {
      const spd = speed * this.phase[i * 2 + 1];
      const ang = rad + Math.sin(t * 0.35 + this.phase[i * 2]) * WANDER;
      const dx = Math.cos(ang);
      const dz = Math.sin(ang);
      let hx = heads[i * 3] + dx * spd * dt;
      let hz = heads[i * 3 + 2] + dz * spd * dt;
      if (hx > half) hx -= FIELD_SIZE;
      else if (hx < -half) hx += FIELD_SIZE;
      if (hz > half) hz -= FIELD_SIZE;
      else if (hz < -half) hz += FIELD_SIZE;
      heads[i * 3] = hx;
      heads[i * 3 + 2] = hz;
      const hy = heads[i * 3 + 1];
      const wx = focusX + hx;
      const wz = focusY + hz;
      const j = i * 6;
      pos[j] = wx;
      pos[j + 1] = hy;
      pos[j + 2] = wz;
      pos[j + 3] = wx - dx * streak;
      pos[j + 4] = hy;
      pos[j + 5] = wz - dz * streak;
    }
    attr.needsUpdate = true;
  }

  dispose(): void {
    this.scene.remove(this.lines);
    this.geo.dispose();
    this.mat.dispose();
  }
}
