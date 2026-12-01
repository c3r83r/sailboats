import * as THREE from 'three';
import { LandingKind } from '../../../../store/simulation/simulation.models';
import { smoothingFactor } from '../../shared/sim-math';

/** Where a planing hull throws its spray (world units, boat frame: +X bow, +Z starboard). */
export interface SprayLayout {
  /** Centre of the side sheets along the hull. */
  x: number;
  /** Hull half-beam at the sheets' root. */
  halfBeam: number;
  /** Length, height and outward reach of each side sheet. */
  length: number;
  height: number;
  reach: number;
  /** Rooster tail behind the stern / tail (0 = none). */
  tailX: number;
  tailLength: number;
  tailHeight: number;
}

const SHEET_ROWS = 6;
const SHEET_COLS = 10;
const FADE_RATE = 4; // 1/s — spray builds up / dies away
const SPLASH_LIFE = 0.9; // s — landing splash rises and falls back
/** Landing splash radius (world units) per verdict: a flat or crashed landing throws the most water. */
const SPLASH_SIZE: Record<LandingKind, number> = { clean: 0.45, stall: 0.6, hard: 0.8, flat: 1.05, crash: 1.2, catapult: 1.3 };

/**
 * Shared spray sheets for planing hulls: two side "wings" of water thrown out
 * and aft, plus a rooster tail. One geometry pair and one material for every
 * boat; each boat only owns a small group of meshes it scales in and out.
 */
export class SprayKit {
  readonly sheetGeo: THREE.BufferGeometry;
  readonly tailGeo: THREE.BufferGeometry;
  readonly material: THREE.MeshLambertMaterial;
  /** Jumps: soft blob shadow on the water and the landing splash crown (materials cloned per boat). */
  readonly blobGeo: THREE.BufferGeometry;
  readonly blobMat: THREE.MeshBasicMaterial;
  readonly crownGeo: THREE.BufferGeometry;
  private readonly texture: THREE.CanvasTexture;
  private readonly blobTex: THREE.CanvasTexture;

  constructor() {
    this.sheetGeo = buildSheet();
    this.tailGeo = buildTail();
    this.texture = makeSprayTexture();
    this.blobGeo = new THREE.CircleGeometry(0.5, 24).rotateX(-Math.PI / 2);
    this.blobTex = makeBlobTexture();
    this.blobMat = new THREE.MeshBasicMaterial({ color: 0x02080e, alphaMap: this.blobTex, transparent: true, opacity: 0.4, depthWrite: false });
    // Open crown: wide at the top, from the water (y = 0) up to y = 1.
    this.crownGeo = new THREE.CylinderGeometry(1, 0.62, 1, 28, 1, true).translate(0, 0.5, 0);
    this.material = new THREE.MeshLambertMaterial({
      color: 0xffffff,
      emissive: new THREE.Color(0x3a4650),
      map: this.texture,
      transparent: true,
      depthWrite: false,
      side: THREE.DoubleSide,
    });
  }

  dispose(): void {
    this.sheetGeo.dispose();
    this.tailGeo.dispose();
    this.material.dispose();
    this.texture.dispose();
    this.blobGeo.dispose();
    this.blobMat.dispose();
    this.blobTex.dispose();
    this.crownGeo.dispose();
  }
}

/**
 * Jump effects of one board (in the boat's un-heeled frame, which is lifted
 * with the rider): a soft dark blob on the water below, fading and spreading
 * with height, and a crown of spray on touchdown (medium/high only).
 */
export class JumpFx {
  readonly group = new THREE.Group();
  private readonly shadow: THREE.Mesh;
  private readonly shadowMat: THREE.MeshBasicMaterial;
  private readonly splash: THREE.Mesh;
  private readonly splashMat: THREE.MeshLambertMaterial;
  private prevLanding: LandingKind | null = null;
  private splashAge = SPLASH_LIFE;
  private splashSize = 1;

  constructor(
    kit: SprayKit,
    /** Blob size on the water (world units) at take-off. */
    private readonly size: number,
  ) {
    this.shadowMat = kit.blobMat.clone();
    this.shadow = new THREE.Mesh(kit.blobGeo, this.shadowMat);
    this.shadow.renderOrder = 2;
    this.splashMat = kit.material.clone();
    this.splash = new THREE.Mesh(kit.crownGeo, this.splashMat);
    this.splash.renderOrder = 3;
    this.shadow.visible = false;
    this.splash.visible = false;
    this.group.add(this.shadow, this.splash);
  }

  /** `lift`: height of the board above the water (world units). */
  update(lift: number, landing: LandingKind | null, richFx: boolean, dt: number): void {
    const shadow = this.shadow;
    shadow.visible = lift > 0.03;
    if (shadow.visible) {
      shadow.position.set(0, -lift + 0.025, 0);
      shadow.scale.setScalar(this.size * (1 + lift * 0.35));
      this.shadowMat.opacity = 0.45 / (1 + lift * 0.7);
    }
    // A new landing verdict = touchdown: throw a splash sized by how it went.
    if (landing && landing !== this.prevLanding && richFx) {
      this.splashAge = 0;
      this.splashSize = SPLASH_SIZE[landing] ?? 0.6;
    }
    this.prevLanding = landing;
    const splash = this.splash;
    if (this.splashAge < SPLASH_LIFE) {
      this.splashAge += dt;
      const f = Math.min(1, this.splashAge / SPLASH_LIFE);
      const r = this.splashSize * (0.45 + 0.85 * Math.sqrt(f));
      splash.visible = true;
      splash.position.set(0, -lift, 0);
      splash.scale.set(r, this.splashSize * 0.75 * Math.sin(Math.PI * Math.min(1, f * 1.15)) + 0.02, r);
      this.splashMat.opacity = 0.9 * (1 - f);
    } else {
      splash.visible = false;
    }
  }

  dispose(): void {
    this.shadowMat.dispose();
    this.splashMat.dispose();
  }
}

/** One boat's spray (lives in the boat's un-heeled frame, in world units). */
export class PlaningSpray {
  readonly group = new THREE.Group();
  private readonly port: THREE.Mesh;
  private readonly starboard: THREE.Mesh;
  private readonly tail: THREE.Mesh | null;
  private amount = 0;

  constructor(
    kit: SprayKit,
    private readonly layout: SprayLayout,
    private readonly seed: number,
  ) {
    this.port = new THREE.Mesh(kit.sheetGeo, kit.material);
    this.starboard = new THREE.Mesh(kit.sheetGeo, kit.material);
    this.port.position.set(layout.x, 0, layout.halfBeam);
    this.starboard.position.set(layout.x, 0, -layout.halfBeam);
    this.group.add(this.port, this.starboard);
    if (layout.tailLength > 0) {
      this.tail = new THREE.Mesh(kit.tailGeo, kit.material);
      this.tail.position.set(layout.tailX, 0, 0);
      this.group.add(this.tail);
    } else {
      this.tail = null;
    }
    for (const m of [this.port, this.starboard, this.tail]) {
      if (m) {
        m.renderOrder = 3; // over the water and the wake
      }
    }
    this.group.visible = false;
  }

  /** Grows the spray in while `on`, lets it die away otherwise. */
  update(on: boolean, power: number, t: number, dt: number): void {
    const target = on ? 0.55 + 0.45 * power : 0;
    this.amount += (target - this.amount) * smoothingFactor(FADE_RATE, dt);
    const a = this.amount;
    this.group.visible = a > 0.02;
    if (!this.group.visible) {
      return;
    }
    const L = this.layout;
    const flick = 1 + 0.12 * Math.sin(t * 17 + this.seed) + 0.06 * Math.sin(t * 29 + this.seed * 2);
    const flick2 = 1 + 0.12 * Math.sin(t * 15 + this.seed * 3) + 0.06 * Math.sin(t * 31 + this.seed);
    this.port.scale.set(L.length * a, L.height * a * flick, L.reach * a);
    this.starboard.scale.set(L.length * a, L.height * a * flick2, -L.reach * a);
    if (this.tail) {
      this.tail.scale.set(L.tailLength * a, L.tailHeight * a * (0.5 * (flick + flick2)), 1);
    }
  }
}

// Side sheet in unit space: root along the hull side (z = 0) from x = +0.5 to
// -0.5, curling up and out to z = 1, highest mid-length, sweeping aft.
function buildSheet(): THREE.BufferGeometry {
  const pos: number[] = [];
  const uv: number[] = [];
  for (let r = 0; r <= SHEET_ROWS; r++) {
    const b = r / SHEET_ROWS; // 0 root .. 1 outer edge
    for (let c = 0; c <= SHEET_COLS; c++) {
      const a = c / SHEET_COLS; // 0 front .. 1 aft
      const lift = Math.pow(Math.sin(Math.PI * Math.min(1, a * 1.15)), 0.6);
      pos.push(0.5 - a - 0.35 * b, Math.sin(Math.PI * b * 0.85) * lift, b * (0.55 + 0.45 * lift));
      uv.push(a, b);
    }
  }
  return gridGeometry(pos, uv, SHEET_ROWS, SHEET_COLS);
}

// Rooster tail in unit space: a vertical fan from the tail (x = 0) aft to
// x = -1, rising in an arc.
function buildTail(): THREE.BufferGeometry {
  const pos: number[] = [];
  const uv: number[] = [];
  for (let r = 0; r <= SHEET_ROWS; r++) {
    const b = r / SHEET_ROWS;
    for (let c = 0; c <= SHEET_COLS; c++) {
      const a = c / SHEET_COLS;
      const h = Math.pow(Math.sin(Math.PI * Math.min(1, 0.1 + a * 0.95)), 0.7);
      pos.push(-a, b * h, 0);
      uv.push(a, b);
    }
  }
  return gridGeometry(pos, uv, SHEET_ROWS, SHEET_COLS);
}

function gridGeometry(pos: number[], uv: number[], rows: number, cols: number): THREE.BufferGeometry {
  const idx: number[] = [];
  const w = cols + 1;
  for (let r = 0; r < rows; r++) {
    for (let c = 0; c < cols; c++) {
      const i = r * w + c;
      idx.push(i, i + w, i + 1, i + 1, i + w, i + w + 1);
    }
  }
  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  geo.setAttribute('uv', new THREE.Float32BufferAttribute(uv, 2));
  geo.setIndex(idx);
  geo.computeVertexNormals();
  return geo;
}

// Soft round shadow: dark centre fading to nothing at the rim (alpha map, green channel).
function makeBlobTexture(): THREE.CanvasTexture {
  const c = document.createElement('canvas');
  c.width = 64;
  c.height = 64;
  const ctx = c.getContext('2d');
  if (ctx) {
    const g = ctx.createRadialGradient(32, 32, 0, 32, 32, 32);
    g.addColorStop(0, '#ffffff');
    g.addColorStop(0.45, '#9a9a9a');
    g.addColorStop(1, '#000000');
    ctx.fillStyle = g;
    ctx.fillRect(0, 0, 64, 64);
  }
  return new THREE.CanvasTexture(c);
}

// Streaky white water: dense at the root (v = 0), breaking into droplets and
// fading toward the outer edge and both ends.
function makeSprayTexture(): THREE.CanvasTexture {
  const c = document.createElement('canvas');
  c.width = 128;
  c.height = 64;
  const ctx = c.getContext('2d');
  if (ctx) {
    const grad = ctx.createLinearGradient(0, 0, 0, 64);
    grad.addColorStop(0, 'rgba(255, 255, 255, 0.95)');
    grad.addColorStop(0.45, 'rgba(250, 253, 255, 0.55)');
    grad.addColorStop(1, 'rgba(245, 250, 255, 0)');
    ctx.fillStyle = grad;
    ctx.fillRect(0, 0, 128, 64);
    // Streaks thrown outward, then droplets.
    let seed = 7;
    const rnd = () => {
      seed = (seed * 16807) % 2147483647;
      return seed / 2147483647;
    };
    ctx.strokeStyle = 'rgba(255, 255, 255, 0.7)';
    for (let i = 0; i < 26; i++) {
      const x = rnd() * 128;
      ctx.lineWidth = 1 + rnd() * 2;
      ctx.beginPath();
      ctx.moveTo(x, 0);
      ctx.lineTo(x - 6 + rnd() * 12, 20 + rnd() * 30);
      ctx.stroke();
    }
    ctx.fillStyle = 'rgba(255, 255, 255, 0.85)';
    for (let i = 0; i < 70; i++) {
      const y = 20 + rnd() * 42;
      ctx.beginPath();
      ctx.arc(rnd() * 128, y, 0.8 + rnd() * 1.6 * (1 - y / 80), 0, Math.PI * 2);
      ctx.fill();
    }
    // Fade both ends of the sheet.
    ctx.globalCompositeOperation = 'destination-in';
    const ends = ctx.createLinearGradient(0, 0, 128, 0);
    ends.addColorStop(0, 'rgba(0, 0, 0, 0)');
    ends.addColorStop(0.15, 'rgba(0, 0, 0, 1)');
    ends.addColorStop(0.75, 'rgba(0, 0, 0, 1)');
    ends.addColorStop(1, 'rgba(0, 0, 0, 0)');
    ctx.fillStyle = ends;
    ctx.fillRect(0, 0, 128, 64);
  }
  return new THREE.CanvasTexture(c);
}
