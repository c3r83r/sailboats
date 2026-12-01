import * as THREE from 'three';
import { LightningStrike } from '../../../../store/simulation/simulation.models';
import { hashId } from '../../shared/sim-math';
import { cloudX, cloudY } from '../weather-visuals';
import { CLOUD_SCALE_MAX_WIDTH } from './cloud-layer';
import { FrameContext, SceneModule } from './scene-types';

const POOL = 4;
const POINTS = 16;
const LIFE = 0.5; // s
const JITTER = 0.9; // world units of zig-zag
const DEFAULT_BASE = 6; // cloud base when no storm cell is found (× lake cloud scale)

interface Bolt {
  line: THREE.Line;
  geo: THREE.BufferGeometry;
  mat: THREE.LineBasicMaterial;
  glow: THREE.Sprite;
  born: number;
}

/**
 * Lightning bolts: a jagged line from the base of the storm cloud down to the
 * strike point on the water, flickering out over half a second, with a glow
 * where it lands. A small pool of pre-allocated bolts is reused; the screen
 * flash itself is applied by the component through the frame environment.
 */
export class LightningLayer implements SceneModule {
  private readonly bolts: Bolt[] = [];
  private readonly glowTex: THREE.CanvasTexture;
  private next = 0;

  constructor(private readonly scene: THREE.Scene) {
    this.glowTex = makeGlow();
    for (let i = 0; i < POOL; i++) {
      const geo = new THREE.BufferGeometry();
      geo.setAttribute('position', new THREE.BufferAttribute(new Float32Array(POINTS * 3), 3));
      const mat = new THREE.LineBasicMaterial({
        color: 0xeef2ff,
        transparent: true,
        opacity: 0,
        blending: THREE.AdditiveBlending,
        depthWrite: false,
      });
      const line = new THREE.Line(geo, mat);
      line.frustumCulled = false;
      line.visible = false;
      line.renderOrder = 5;
      const glow = new THREE.Sprite(
        new THREE.SpriteMaterial({ map: this.glowTex, color: 0xdfe6ff, transparent: true, blending: THREE.AdditiveBlending, depthWrite: false }),
      );
      glow.visible = false;
      glow.scale.set(6, 6, 1);
      scene.add(line, glow);
      this.bolts.push({ line, geo, mat, glow, born: -1 });
    }
  }

  update(frame: FrameContext): void {
    for (const s of frame.newStrikes) {
      this.spawn(s, frame);
    }
    for (const b of this.bolts) {
      if (b.born < 0) {
        continue;
      }
      const age = frame.t - b.born;
      if (age > LIFE) {
        b.born = -1;
        b.line.visible = false;
        b.glow.visible = false;
        continue;
      }
      const flicker = Math.sin(age * 70 + b.born * 13) > -0.3 ? 1 : 0.3;
      const fade = 1 - age / LIFE;
      b.mat.opacity = fade * flicker;
      (b.glow.material as THREE.SpriteMaterial).opacity = fade * 0.8;
    }
  }

  dispose(): void {
    for (const b of this.bolts) {
      this.scene.remove(b.line, b.glow);
      b.geo.dispose();
      b.mat.dispose();
      (b.glow.material as THREE.SpriteMaterial).dispose();
    }
    this.bolts.length = 0;
    this.glowTex.dispose();
  }

  private spawn(s: LightningStrike, frame: FrameContext): void {
    const b = this.bolts[this.next];
    this.next = (this.next + 1) % POOL;
    // The bolt starts at the base of the nearest storm cloud overhead.
    let top = DEFAULT_BASE * Math.pow(Math.min(CLOUD_SCALE_MAX_WIDTH / 28, Math.max(1, frame.worldWidth / 28)), 0.25);
    let best = Infinity;
    for (const cell of frame.weather?.clouds ?? []) {
      if (cell.type !== 'cumulonimbus') {
        continue;
      }
      const d = Math.hypot(cloudX(cell, frame.cloudAge) - s.x, cloudY(cell, frame.cloudAge) - s.y);
      if (d < cell.r * 1.5 && d < best) {
        best = d;
        top = cell.base;
      }
    }
    // Jagged path: a random walk sideways that is pulled back onto the strike point.
    let seed = hashId(s.id) || 7;
    const rand = () => {
      seed ^= seed << 13;
      seed ^= seed >>> 17;
      seed ^= seed << 5;
      return ((seed >>> 0) % 10000) / 10000 - 0.5;
    };
    const pos = b.geo.attributes['position'] as THREE.BufferAttribute;
    const arr = pos.array as Float32Array;
    let ox = rand() * JITTER * 2;
    let oz = rand() * JITTER * 2;
    for (let k = 0; k < POINTS; k++) {
      const t = k / (POINTS - 1);
      ox += rand() * JITTER;
      oz += rand() * JITTER;
      const pull = 1 - t; // land exactly on the strike point
      arr[k * 3] = s.x + ox * pull;
      arr[k * 3 + 1] = top * (1 - t);
      arr[k * 3 + 2] = s.y + oz * pull;
    }
    pos.needsUpdate = true;
    b.born = frame.t;
    b.line.visible = true;
    b.mat.opacity = 1;
    b.glow.visible = true;
    b.glow.position.set(s.x, 0.4, s.y);
  }
}

function makeGlow(): THREE.CanvasTexture {
  const size = 64;
  const c = document.createElement('canvas');
  c.width = size;
  c.height = size;
  const ctx = c.getContext('2d');
  if (ctx) {
    const g = ctx.createRadialGradient(size / 2, size / 2, 0, size / 2, size / 2, size / 2);
    g.addColorStop(0, 'rgba(255, 255, 255, 1)');
    g.addColorStop(0.3, 'rgba(220, 230, 255, 0.5)');
    g.addColorStop(1, 'rgba(220, 230, 255, 0)');
    ctx.fillStyle = g;
    ctx.fillRect(0, 0, size, size);
  }
  return new THREE.CanvasTexture(c);
}
