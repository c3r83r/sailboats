import * as THREE from 'three';
import { clamp01, smoothingFactor } from '../../shared/sim-math';
import { TELEPORT_SNAP_DIST } from '../sim-render-utils';
import { QualityProfile } from './quality';
import { FrameContext } from './scene-types';

const WAKE_MAX = 180; // max live crest points
const WAKE_SPACING = 0.16; // emit a new crest every this many units
const WAKE_LIFE = 5.0; // seconds before a crest fully fades away
const WAKE_SPREAD = 0.12; // how fast (units/sec) crests fan outward
const WAKE_BASE_HALF = 0.11; // crest offset at the stern (the V apex)
const WAKE_THICK = 0.15; // radial half-thickness of each crest band
const WAKE_MIN_SPEED = 0.35; // below this (units/sec) no new crests are laid
const STERN_OFFSET = 0.4; // stern point behind the hull centre
const FOAM_LIFT = 0.08; // crest height above the wave surface
const SPEED_SMOOTHING = 6; // 1/s
const BOW_FORWARD = 0.45; // bow ahead of the hull centre
const BOW_LIFT = 0.09;
const BOW_MAX_OPACITY = 0.85;
const BOW_FADE_RATE = 5; // 1/s
const PLANING_LIFE = 1.6; // a planing hull's wake lasts this much longer (a long, thin streak)
const PLANING_SPACING = 1.3;

interface Crest {
  x: number;
  z: number;
  px: number;
  pz: number;
  born: number;
  /** Seconds this crest lives (longer behind a planing hull). */
  life: number;
}

const FORWARD = new THREE.Vector3(0, 0, 1);

/**
 * The player's wake and bow wave. The wake (Kielwater) is two diverging foam
 * crests (a Kelvin "V") left behind the boat: each emission point spawns the
 * pair of crests, which fan outward and fade as they age, then expire — a
 * spreading, dissolving wave trail rather than one stretched ribbon. The bow
 * wave is a flat quad aimed forward from the bow (the foam "moustache"),
 * scaled and faded with speed.
 */
export class WakeEffect {
  private readonly wake: THREE.Mesh;
  private readonly wakeGeo: THREE.BufferGeometry;
  private readonly wakeMat: THREE.ShaderMaterial;
  private readonly wakeTex: THREE.CanvasTexture;
  private readonly wakeAlpha: Float32Array;
  private readonly bowWave: THREE.Mesh;
  private readonly bowGeo: THREE.BufferGeometry;
  private readonly bowMat: THREE.MeshBasicMaterial;
  private readonly bowTex: THREE.CanvasTexture;

  private readonly pts: Crest[] = [];
  private hasPrevStern = false;
  private prevSternX = 0;
  private prevSternZ = 0;
  /** Smoothed hull speed (scene units/sec) driving the foam. */
  private speed = 0;
  private readonly heading = new THREE.Vector3();
  /** Foam opacity multiplier: stronger over the bright, reflective PBR water. */
  private readonly strength = { value: 1 };
  /** 0 = the original crests (low), 1 = broken into foam patches (medium/high). */
  private readonly foamy = { value: 0 };
  private lift = FOAM_LIFT;
  /** Hull size relative to the yacht (crest offsets / widths) and planing state. */
  private size = 1;
  private planing = false;
  private airborne = false;

  constructor(private readonly scene: THREE.Scene) {
    // Two crest ribbons (left & right arm) share one geometry. Each of the
    // WAKE_MAX rows holds four vertices (inner/outer edge of each arm's crest
    // band); positions and per-vertex fade are rewritten every frame. A tiny
    // shader multiplies the foam texture by the fade so old crests dissolve.
    const N = WAKE_MAX;
    this.wakeGeo = new THREE.BufferGeometry();
    const posAttr = new THREE.BufferAttribute(new Float32Array(N * 4 * 3), 3);
    posAttr.setUsage(THREE.DynamicDrawUsage);
    this.wakeGeo.setAttribute('position', posAttr);
    const uv = new Float32Array(N * 4 * 2);
    for (let i = 0; i < N; i++) {
      const v = i / (N - 1);
      // 4 verts per row: L-inner, L-outer, R-inner, R-outer. u = 0 inner .. 1 outer.
      const b = i * 8;
      uv[b + 0] = 0; uv[b + 1] = v;
      uv[b + 2] = 1; uv[b + 3] = v;
      uv[b + 4] = 0; uv[b + 5] = v;
      uv[b + 6] = 1; uv[b + 7] = v;
    }
    this.wakeGeo.setAttribute('uv', new THREE.BufferAttribute(uv, 2));
    this.wakeAlpha = new Float32Array(N * 4);
    const alphaAttr = new THREE.BufferAttribute(this.wakeAlpha, 1);
    alphaAttr.setUsage(THREE.DynamicDrawUsage);
    this.wakeGeo.setAttribute('aAlpha', alphaAttr);
    const idx: number[] = [];
    for (let i = 0; i < N - 1; i++) {
      const a = i * 4;
      const b = (i + 1) * 4;
      idx.push(a + 0, b + 0, a + 1, a + 1, b + 0, b + 1); // left arm
      idx.push(a + 2, b + 2, a + 3, a + 3, b + 2, b + 3); // right arm
    }
    this.wakeGeo.setIndex(idx);
    this.wakeTex = makeWakeTexture();
    this.wakeMat = new THREE.ShaderMaterial({
      transparent: true,
      depthWrite: false,
      side: THREE.DoubleSide,
      uniforms: { map: { value: this.wakeTex }, strength: this.strength, foamy: this.foamy },
      vertexShader: `
        attribute float aAlpha;
        varying float vAlpha;
        varying vec2 vUv;
        varying vec2 vWorld;
        void main() {
          vAlpha = aAlpha;
          vUv = uv;
          vWorld = position.xz; // the wake mesh sits at the origin: world coordinates
          gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
        }
      `,
      fragmentShader: `
        uniform sampler2D map;
        uniform float strength;
        uniform float foamy;
        varying float vAlpha;
        varying vec2 vUv;
        varying vec2 vWorld;
        float hash(vec2 p) {
          return fract(sin(dot(p, vec2(127.1, 311.7))) * 43758.5453);
        }
        float vnoise(vec2 p) {
          vec2 i = floor(p);
          vec2 f = fract(p);
          f = f * f * (3.0 - 2.0 * f);
          return mix(mix(hash(i), hash(i + vec2(1.0, 0.0)), f.x), mix(hash(i + vec2(0.0, 1.0)), hash(i + vec2(1.0, 1.0)), f.x), f.y);
        }
        void main() {
          vec4 tx = texture2D(map, vUv);
          // PBR levels: break the crests into world-anchored foam patches.
          float n = 0.65 * vnoise(vWorld * 3.2) + 0.35 * vnoise(vWorld * 8.5);
          float breakup = mix(1.0, smoothstep(0.28, 0.72, n) * 1.2, foamy);
          float a = min(1.0, tx.a * vAlpha * strength * breakup);
          if (a < 0.01) discard;
          gl_FragColor = vec4(mix(tx.rgb, tx.rgb * vec3(0.9, 0.95, 0.98), foamy), a);
        }
      `,
    });
    this.wake = new THREE.Mesh(this.wakeGeo, this.wakeMat);
    this.wake.frustumCulled = false;
    this.wake.renderOrder = 2; // draw over the (transparent) water
    // Never lose the depth test against the glossy water of the PBR levels.
    this.wakeMat.polygonOffset = true;
    this.wakeMat.polygonOffsetFactor = -2;
    this.wakeMat.polygonOffsetUnits = -4;
    scene.add(this.wake);

    // Bow wave quad on the water plane: local +Z is forward, X is lateral.
    this.bowGeo = new THREE.BufferGeometry();
    this.bowGeo.setAttribute('position', new THREE.BufferAttribute(new Float32Array([
      -0.5, 0, -0.5,
      0.5, 0, -0.5,
      -0.5, 0, 0.5,
      0.5, 0, 0.5,
    ]), 3));
    this.bowGeo.setAttribute('uv', new THREE.BufferAttribute(new Float32Array([0, 0, 1, 0, 0, 1, 1, 1]), 2));
    this.bowGeo.setIndex([0, 2, 1, 1, 2, 3]);
    this.bowTex = makeBowWaveTexture();
    this.bowMat = new THREE.MeshBasicMaterial({
      map: this.bowTex,
      transparent: true,
      opacity: 0,
      depthWrite: false,
      side: THREE.DoubleSide,
    });
    this.bowWave = new THREE.Mesh(this.bowGeo, this.bowMat);
    this.bowWave.frustumCulled = false;
    this.bowWave.renderOrder = 2;
    scene.add(this.bowWave);
  }

  /** PBR water: the trail sits a little higher (never lost in the glossy surface) and breaks into foam patches. */
  setQuality(profile: QualityProfile): void {
    this.strength.value = profile.pbr ? 0.9 : 1;
    this.foamy.value = profile.pbr ? 1 : 0;
    this.lift = profile.pbr ? FOAM_LIFT * 1.5 : FOAM_LIFT;
  }

  /**
   * Sizes the wake to the player's vessel (`size` = hull length relative to
   * the yacht) and stretches it into a long, thinner streak while planing.
   */
  /** No water, no wake (a frozen lake): hides the trail and the bow wave. */
  setHidden(hidden: boolean): void {
    this.wake.visible = !hidden;
    this.bowWave.visible = !hidden;
  }

  setVessel(size: number, planing: boolean, airborne = false): void {
    // Up to the giant trimaran's (~3.6x the yacht's).
    this.size = Math.min(4, Math.max(0.45, size));
    this.planing = planing;
    this.airborne = airborne;
  }

  /** Wipes the trail (teleport / respawn / lake change) so no wave streaks across the map. */
  reset(): void {
    this.pts.length = 0;
    this.hasPrevStern = false;
    this.speed = 0;
    this.bowMat.opacity = 0;
  }

  /** Lays and ages the wake behind the boat at (boatX, boatZ) heading `headRad`. */
  update(frame: FrameContext, boatX: number, boatZ: number, headRad: number): void {
    const { dt, t, waves } = frame;
    const fx = Math.cos(headRad);
    const fz = Math.sin(headRad);
    const size = this.size;
    const sternX = boatX - fx * STERN_OFFSET * size;
    const sternZ = boatZ - fz * STERN_OFFSET * size;
    // Perpendicular to the heading (on the water plane) — the crests spread along it.
    const perpX = -fz;
    const perpZ = fx;
    const pts = this.pts;

    // Smooth the hull speed (units/sec) from the stern's frame-to-frame motion.
    if (this.hasPrevStern) {
      const md = Math.hypot(sternX - this.prevSternX, sternZ - this.prevSternZ);
      if (md > TELEPORT_SNAP_DIST) {
        this.reset();
      } else {
        const inst = dt > 0 ? md / dt : 0;
        this.speed += (inst - this.speed) * smoothingFactor(SPEED_SMOOTHING, dt);
      }
    }
    this.hasPrevStern = true;
    this.prevSternX = sternX;
    this.prevSternZ = sternZ;

    // Emit a fresh crest point when the stern has moved a spacing's worth AND the
    // boat is actually making way (so a drifting/parked boat leaves no wake).
    const last = pts.length ? pts[pts.length - 1] : null;
    const movedFromLast = last ? Math.hypot(sternX - last.x, sternZ - last.z) : Infinity;
    const spacing = WAKE_SPACING * (this.planing ? PLANING_SPACING : 1);
    if (this.speed > WAKE_MIN_SPEED && movedFromLast >= spacing && !this.airborne) {
      pts.push({ x: sternX, z: sternZ, px: perpX, pz: perpZ, born: t, life: WAKE_LIFE * (this.planing ? PLANING_LIFE : 1) });
    }
    while (pts.length && t - pts[0].born > pts[0].life) {
      pts.shift();
    }
    while (pts.length > WAKE_MAX) {
      pts.shift();
    }

    // Rebuild both diverging arms from the live crest points.
    const posAttr = this.wakeGeo.attributes['position'] as THREE.BufferAttribute;
    const pos = posAttr.array as Float32Array;
    const alpha = this.wakeAlpha;
    const n = pts.length;
    const speedFade = Math.min(1, Math.max(0, (this.speed - 0.2) / 1.6)) * 0.95;
    // Unused rows collapse onto the newest point with zero alpha.
    const idleX = n ? pts[n - 1].x : sternX;
    const idleZ = n ? pts[n - 1].z : sternZ;
    const idleY = waves.height(idleX, idleZ, t) + this.lift;
    for (let i = 0; i < WAKE_MAX; i++) {
      const row = i * 4;
      if (i >= n) {
        for (let k = 0; k < 4; k++) {
          const o = (row + k) * 3;
          pos[o] = idleX;
          pos[o + 1] = idleY;
          pos[o + 2] = idleZ;
          alpha[row + k] = 0;
        }
        continue;
      }
      const p = pts[i];
      const age = t - p.born;
      const lifeT = clamp01(age / p.life);
      // Fade in briefly at birth, then dissolve toward the end of life.
      const fade = Math.min(1, lifeT / 0.08) * (1 - lifeT) * (1 - lifeT);
      const a = fade * speedFade;
      // Crests fan outward as they age (the diverging Kelvin arms).
      // Planing: a narrower V that fans out more slowly (a long, thin streak).
      const fan = p.life > WAKE_LIFE ? 0.6 : 1;
      const spread = (WAKE_BASE_HALF + age * WAKE_SPREAD * fan) * size;
      const inner = spread - WAKE_THICK * size;
      const outer = spread + WAKE_THICK * size;
      this.setCrestVertex(pos, alpha, row + 0, p.x + p.px * inner, p.z + p.pz * inner, a, frame);
      this.setCrestVertex(pos, alpha, row + 1, p.x + p.px * outer, p.z + p.pz * outer, a, frame);
      this.setCrestVertex(pos, alpha, row + 2, p.x - p.px * inner, p.z - p.pz * inner, a, frame);
      this.setCrestVertex(pos, alpha, row + 3, p.x - p.px * outer, p.z - p.pz * outer, a, frame);
    }
    posAttr.needsUpdate = true;
    (this.wakeGeo.attributes['aAlpha'] as THREE.BufferAttribute).needsUpdate = true;

    // Bow wave: sit the moustache quad so its stem lands at the bow, aimed along
    // the heading, growing with speed and sweeping foam back along the hull.
    // A planing hull rides over its bow wave: smaller moustache, spray instead.
    const grow = Math.min(1.4, 0.5 + this.speed * 0.25) * size * (this.planing ? 0.6 : 1);
    const scaleZ = 1.1 * grow;
    const centreFwd = BOW_FORWARD * size - scaleZ / 2;
    const bx = boatX + fx * centreFwd;
    const bz = boatZ + fz * centreFwd;
    this.bowWave.position.set(bx, waves.height(bx, bz, t) + BOW_LIFT, bz);
    this.bowWave.quaternion.setFromUnitVectors(FORWARD, this.heading.set(fx, 0, fz));
    this.bowWave.scale.set(0.8 * grow, 1, scaleZ);
    const bowTarget = this.airborne ? 0 : Math.max(0, Math.min(BOW_MAX_OPACITY, (this.speed - 0.3) / 2.4));
    this.bowMat.opacity += (bowTarget - this.bowMat.opacity) * smoothingFactor(BOW_FADE_RATE, dt);
  }

  dispose(): void {
    this.scene.remove(this.wake, this.bowWave);
    this.wakeGeo.dispose();
    this.wakeMat.dispose();
    this.wakeTex.dispose();
    this.bowGeo.dispose();
    this.bowMat.dispose();
    this.bowTex.dispose();
  }

  private setCrestVertex(pos: Float32Array, alpha: Float32Array, v: number, x: number, z: number, a: number, frame: FrameContext): void {
    const o = v * 3;
    pos[o] = x;
    pos[o + 1] = frame.waves.height(x, z, frame.t) + this.lift;
    pos[o + 2] = z;
    alpha[v] = a;
  }
}

// Foam texture for the crest bands: a soft feathered stripe across the band
// (u: 0 inner .. 1 outer, bright in the middle) broken up along its length (v)
// into churned foam clumps so each crest reads as a wave, not a smooth beam.
function makeWakeTexture(): THREE.CanvasTexture {
  const W = 48;
  const H = 160;
  const cols = 10;
  const rows = 40;
  const grid = new Float32Array(cols * rows);
  for (let i = 0; i < grid.length; i++) grid[i] = Math.random();
  const sm = (a: number, b: number, f: number) => {
    const s = (1 - Math.cos(f * Math.PI)) * 0.5;
    return a * (1 - s) + b * s;
  };
  const noise = (u: number, v: number) => {
    const fx = u * (cols - 1);
    const fy = v * (rows - 1);
    const x0 = Math.floor(fx), y0 = Math.floor(fy);
    const x1 = Math.min(cols - 1, x0 + 1), y1 = Math.min(rows - 1, y0 + 1);
    const tx = fx - x0, ty = fy - y0;
    const top = sm(grid[y0 * cols + x0], grid[y0 * cols + x1], tx);
    const bot = sm(grid[y1 * cols + x0], grid[y1 * cols + x1], tx);
    return sm(top, bot, ty);
  };
  const c = document.createElement('canvas');
  c.width = W;
  c.height = H;
  const ctx = c.getContext('2d');
  if (ctx) {
    const img = ctx.createImageData(W, H);
    const d = img.data;
    for (let y = 0; y < H; y++) {
      const v = y / (H - 1);
      for (let x = 0; x < W; x++) {
        const u = x / (W - 1);
        const soft = Math.pow(Math.sin(Math.PI * u), 0.5); // soft at both edges, bright centre
        // Clumpy foam: two octaves of noise, biased so there are bright crests
        // and clear gaps rather than a uniform stripe.
        const n = 0.6 * noise(u, v) + 0.4 * noise(u * 2.3, v * 2.3);
        const clump = Math.max(0, Math.min(1, (n - 0.28) / 0.55));
        const a = Math.max(0, Math.min(1, soft * (0.25 + 0.95 * clump)));
        const i = (y * W + x) * 4;
        d[i] = 255;
        d[i + 1] = 255;
        d[i + 2] = 255;
        d[i + 3] = Math.round(a * 255);
      }
    }
    ctx.putImageData(img, 0, 0);
  }
  const tex = new THREE.CanvasTexture(c);
  tex.flipY = false;
  tex.wrapS = THREE.ClampToEdgeWrapping;
  tex.wrapT = THREE.ClampToEdgeWrapping;
  tex.anisotropy = 4;
  tex.needsUpdate = true;
  return tex;
}

// Two soft foam arms diverging from the stem (bottom-centre, v→forward=1).
function makeBowWaveTexture(): THREE.CanvasTexture {
  const S = 128;
  const c = document.createElement('canvas');
  c.width = S;
  c.height = S;
  const ctx = c.getContext('2d');
  if (ctx) {
    // The stem sits at the forward end (v=1 → canvas bottom, since flipY is off).
    // Two thick, soft, tapering strokes peel off the stem and sweep back and
    // outward, like a real bow moustache, plus a bright bloom where the bow
    // parts the water.
    const stemX = S * 0.5;
    const stemY = S * 0.9;
    const arm = (dir: number) => {
      for (let k = 0; k < 24; k++) {
        const s = k / 23;
        const x = stemX + dir * (9 + s * 48);
        const y = stemY - s * (S * 0.82);
        const r = (11 - s * 9) * 1.2;
        const alpha = 0.55 * (1 - s) * (0.6 + 0.4 * Math.random());
        const grd = ctx.createRadialGradient(x, y, 0, x, y, r);
        grd.addColorStop(0, `rgba(255,255,255,${alpha})`);
        grd.addColorStop(1, 'rgba(255,255,255,0)');
        ctx.fillStyle = grd;
        ctx.beginPath();
        ctx.arc(x, y, r, 0, Math.PI * 2);
        ctx.fill();
      }
    };
    arm(1);
    arm(-1);
    const bloom = ctx.createRadialGradient(stemX, stemY, 0, stemX, stemY, 18);
    bloom.addColorStop(0, 'rgba(255,255,255,0.9)');
    bloom.addColorStop(1, 'rgba(255,255,255,0)');
    ctx.fillStyle = bloom;
    ctx.beginPath();
    ctx.arc(stemX, stemY, 18, 0, Math.PI * 2);
    ctx.fill();
  }
  const tex = new THREE.CanvasTexture(c);
  tex.flipY = false;
  tex.needsUpdate = true;
  return tex;
}
