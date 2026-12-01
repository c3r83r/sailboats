import * as THREE from 'three';
import { Mark } from '../../../../store/simulation/simulation.models';
import { hashId } from '../../shared/sim-math';
import { PRIVATE_MARK_COLOR, SHARED_MARK_COLOR, markLabel } from '../../marks/player-marks';
import { devicePixelRatio, roundRectPath } from '../sim-render-utils';
import { makeLampTexture } from './nav-lights';
import { FrameContext, VIEW_RADIUS } from './scene-types';

// Shared mark: a yellow spar buoy with an X top mark (a special mark), its top
// about 0.55 units (~2.7 m) over the water - as tall as a health buoy, but
// slender. World units, no scaling.
const SHARED_FLOAT_R = 0.11;
const SHARED_FLOAT_H = 0.12;
const SHARED_SPAR_R = 0.04;
const SHARED_SPAR_H = 0.42;
const CROSS_BAR = 0.17;
const CROSS_W = 0.028;
const SHARED_TOP = 0.61;
// Private mark: smaller and violet, a ball on top (~0.3 units over the water).
const PRIVATE_FLOAT_R = 0.075;
const PRIVATE_FLOAT_H = 0.08;
const PRIVATE_SPAR_R = 0.026;
const PRIVATE_SPAR_H = 0.24;
const PRIVATE_BALL_R = 0.045;
const PRIVATE_TOP = 0.36;
const DRAFT = 0.06; // how deep the marks float
const ROLL = 0.08; // rad of rocking on the swell
/** Lamps burn above this `lampsOn` (the threshold of the other lights). */
const LIGHTS_ON = 0.03;
/** Screen size of a lamp (share of the view height), constant with distance, like a boat's lights. */
const LAMP_SIZE = 0.02;
/** The label floats this far over the top of the buoy. */
const LABEL_GAP = 0.08;
// Label texture (CSS px before the on-screen clamp) and its on-screen height range.
const LABEL_FONT_PX = 30;
const LABEL_ROW_H = LABEL_FONT_PX + 18;
const LABEL_PAD_X = 16;
const WORLD_PER_PX = 0.3 / LABEL_ROW_H;
const SHARED_MIN_PX = 13;
const SHARED_MAX_PX = 22;
const PRIVATE_MIN_PX = 11;
const PRIVATE_MAX_PX = 17;
/** Labels nearer the camera than this are hidden (they would cover the view). */
const MIN_CAMERA_DISTANCE = 1.2;
const LABEL_FONT = `700 ${LABEL_FONT_PX}px "Segoe UI", system-ui, sans-serif`;

const EULER = new THREE.Euler();

/** One mark on the water: its buoy (shared parts), floating label and lamp. */
interface MarkEntry {
  readonly shared: boolean;
  readonly buoy: THREE.Object3D;
  readonly label: THREE.Sprite;
  readonly lamp: THREE.Sprite;
  /** Rocking phase, from the id (marks do not rock in step). */
  readonly phase: number;
  x: number;
  y: number;
  text: string;
  /** Natural world size of the label (before the on-screen clamp). */
  baseW: number;
  baseH: number;
}

/**
 * The player marks in 3D: shared ones as yellow spar buoys with an X top mark
 * and a floating label "I · <name>", private ones smaller and violet with
 * their number. They ride and rock on the waves; at night each shows a steady
 * lamp (yellow / violet). The buoys share their geometry and materials; only
 * the labels own a texture each, redrawn when the text changes. Labels are
 * held between a minimum and a maximum on-screen size, like the boat names.
 */
export class MarkLayer {
  private readonly geometries: THREE.BufferGeometry[] = [];
  private readonly materials: THREE.Material[] = [];
  private readonly sharedTemplate: THREE.Group;
  private readonly privateTemplate: THREE.Group;
  private readonly lampTex: THREE.CanvasTexture;
  private readonly sharedLampMat: THREE.SpriteMaterial;
  private readonly privateLampMat: THREE.SpriteMaterial;
  private readonly entries = new Map<string, MarkEntry>();
  private readonly seen = new Set<string>();
  private lastMarks: readonly Mark[] | null = null;
  private measureCtx: CanvasRenderingContext2D | null | undefined;

  constructor(private readonly scene: THREE.Scene) {
    const yellow = this.mat(
      new THREE.MeshStandardMaterial({
        color: new THREE.Color(SHARED_MARK_COLOR),
        roughness: 0.5,
        emissive: new THREE.Color(SHARED_MARK_COLOR),
        emissiveIntensity: 0.22,
      }),
    );
    const violet = this.mat(
      new THREE.MeshStandardMaterial({
        color: new THREE.Color(PRIVATE_MARK_COLOR),
        roughness: 0.5,
        emissive: new THREE.Color(PRIVATE_MARK_COLOR),
        emissiveIntensity: 0.22,
      }),
    );
    this.sharedTemplate = this.buildShared(yellow);
    this.privateTemplate = this.buildPrivate(violet);
    this.lampTex = makeLampTexture();
    const lamp = (color: string) =>
      this.mat(
        new THREE.SpriteMaterial({
          map: this.lampTex,
          color: new THREE.Color(color),
          transparent: true,
          opacity: 0,
          depthWrite: false,
          blending: THREE.AdditiveBlending,
          sizeAttenuation: false,
        }),
      ) as THREE.SpriteMaterial;
    this.sharedLampMat = lamp('#ffe066');
    this.privateLampMat = lamp('#c39bff');
  }

  /** How many marks are on the water (tests). */
  get size(): number {
    return this.entries.size;
  }

  /** The label a mark shows (tests), e.g. "II · Ala". */
  labelOf(id: string): string | undefined {
    return this.entries.get(id)?.text;
  }

  /**
   * Places every mark the player sees (`marks`: shared ones and their own
   * private ones) for this frame. Call after the camera has moved: the labels
   * are sized for it. A new array rebuilds the set; the same one only moves.
   */
  update(marks: readonly Mark[], frame: FrameContext, viewHeight: number): void {
    if (marks !== this.lastMarks) {
      this.reconcile(marks);
      this.lastMarks = marks;
    }
    const { t, waves, camera } = frame;
    const lamps = frame.env.lampsOn;
    const lit = lamps > LIGHTS_ON;
    if (lit) {
      const o = Math.min(1, lamps * 1.25);
      this.sharedLampMat.opacity = o;
      this.privateLampMat.opacity = o;
    }
    const tanHalf = Math.tan((camera.fov * Math.PI) / 360);
    for (const e of this.entries.values()) {
      const near = Math.hypot(e.x - frame.focusX, e.y - frame.focusY) <= VIEW_RADIUS;
      e.buoy.visible = near;
      if (!near) {
        e.label.visible = false;
        e.lamp.visible = false;
        continue;
      }
      const base = waves.height(e.x, e.y, t) - DRAFT;
      EULER.set(Math.sin(t * 1.3 + e.phase) * ROLL, 0, Math.cos(t * 1.1 + e.phase * 1.3) * ROLL);
      e.buoy.position.set(e.x, base, e.y);
      e.buoy.rotation.copy(EULER);
      const top = base + (e.shared ? SHARED_TOP : PRIVATE_TOP);
      e.lamp.visible = lit;
      if (lit) {
        e.lamp.position.set(e.x, top + 0.02, e.y);
      }
      e.label.position.set(e.x, top + LABEL_GAP, e.y);
      this.fitLabel(e, camera, viewHeight, tanHalf);
    }
  }

  dispose(): void {
    for (const id of Array.from(this.entries.keys())) {
      this.removeEntry(id);
    }
    this.lastMarks = null;
    this.geometries.forEach((g) => g.dispose());
    this.materials.forEach((m) => m.dispose());
    this.lampTex.dispose();
  }

  private reconcile(marks: readonly Mark[]): void {
    this.seen.clear();
    for (const m of marks) {
      if (!m || typeof m.id !== 'string' || !Number.isFinite(m.x) || !Number.isFinite(m.y)) {
        continue;
      }
      this.seen.add(m.id);
      let e = this.entries.get(m.id);
      if (e && e.shared !== !!m.shared) {
        this.removeEntry(m.id); // an id from another lake: rebuild
        e = undefined;
      }
      if (!e) {
        e = this.addEntry(m);
      }
      e.x = m.x;
      e.y = m.y;
      const text = markLabel(m);
      if (text !== e.text) {
        this.drawLabel(e, text);
      }
    }
    for (const id of Array.from(this.entries.keys())) {
      if (!this.seen.has(id)) {
        this.removeEntry(id);
      }
    }
  }

  private addEntry(m: Mark): MarkEntry {
    const shared = !!m.shared;
    const buoy = (shared ? this.sharedTemplate : this.privateTemplate).clone();
    const label = new THREE.Sprite(new THREE.SpriteMaterial({ transparent: true, depthTest: false, depthWrite: false }));
    label.center.set(0.5, 0); // anchored at its bottom edge
    label.renderOrder = 5; // under the boat names
    label.visible = false;
    const lamp = new THREE.Sprite(shared ? this.sharedLampMat : this.privateLampMat);
    lamp.scale.setScalar(shared ? LAMP_SIZE : LAMP_SIZE * 0.8);
    lamp.visible = false;
    this.scene.add(buoy, label, lamp);
    const e: MarkEntry = { shared, buoy, label, lamp, phase: (hashId(m.id) % 628) / 100, x: m.x, y: m.y, text: '', baseW: 0, baseH: 0 };
    this.entries.set(m.id, e);
    return e;
  }

  private removeEntry(id: string): void {
    const e = this.entries.get(id);
    if (!e) {
      return;
    }
    // The buoy and the lamp share everything with the layer: only the label is its own.
    this.scene.remove(e.buoy, e.label, e.lamp);
    e.label.material.map?.dispose();
    e.label.material.dispose();
    this.entries.delete(id);
  }

  // Keeps the label readable but small on screen, hidden right next to the camera.
  private fitLabel(e: MarkEntry, camera: THREE.PerspectiveCamera, viewHeight: number, tanHalf: number): void {
    const sprite = e.label;
    const d = sprite.position.distanceTo(camera.position);
    if (!(e.baseH > 0) || !(viewHeight > 0) || d < MIN_CAMERA_DISTANCE) {
      sprite.visible = false;
      return;
    }
    sprite.visible = true;
    const pxPerUnit = viewHeight / (2 * d * tanHalf);
    const natural = e.baseH * pxPerUnit;
    const lo = e.shared ? SHARED_MIN_PX : PRIVATE_MIN_PX;
    const hi = e.shared ? SHARED_MAX_PX : PRIVATE_MAX_PX;
    const k = Math.max(lo, Math.min(hi, natural)) / natural;
    sprite.scale.set(e.baseW * k, e.baseH * k, 1);
  }

  // A translucent pill: yellow-rimmed "II · Ala" for a shared mark, a violet
  // badge with the number for a private one.
  private drawLabel(e: MarkEntry, text: string): void {
    e.text = text;
    const material = e.label.material;
    material.map?.dispose();
    material.map = null;
    e.baseW = 0;
    e.baseH = 0;
    const dpr = Math.min(devicePixelRatio(), 2);
    const textW = this.measure(text);
    const cw = Math.max(LABEL_ROW_H, textW + LABEL_PAD_X * 2);
    const ch = LABEL_ROW_H;
    const canvas = document.createElement('canvas');
    canvas.width = Math.round(cw * dpr);
    canvas.height = Math.round(ch * dpr);
    const ctx = canvas.getContext('2d');
    material.needsUpdate = true;
    if (!ctx) {
      return; // no 2D canvas: no label (it stays hidden)
    }
    ctx.scale(dpr, dpr);
    roundRectPath(ctx, 1, 1, cw - 2, ch - 2, (ch - 2) / 2);
    ctx.fillStyle = e.shared ? 'rgba(30, 24, 4, 0.62)' : 'rgba(36, 14, 70, 0.7)';
    ctx.fill();
    ctx.lineWidth = 2;
    ctx.strokeStyle = e.shared ? SHARED_MARK_COLOR : PRIVATE_MARK_COLOR;
    ctx.stroke();
    ctx.font = LABEL_FONT;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillStyle = e.shared ? '#fff2b8' : '#f1e8ff';
    ctx.fillText(text, cw / 2, ch / 2 + 1);
    material.map = new THREE.CanvasTexture(canvas);
    e.baseW = cw * WORLD_PER_PX;
    e.baseH = ch * WORLD_PER_PX;
    e.label.scale.set(e.baseW, e.baseH, 1);
  }

  private measure(text: string): number {
    if (this.measureCtx === undefined) {
      this.measureCtx = document.createElement('canvas').getContext('2d');
    }
    const ctx = this.measureCtx;
    if (!ctx) {
      return text.length * LABEL_FONT_PX * 0.6;
    }
    ctx.font = LABEL_FONT;
    return Math.ceil(ctx.measureText(text).width);
  }

  private geo<T extends THREE.BufferGeometry>(g: T): T {
    this.geometries.push(g);
    return g;
  }

  private mat<T extends THREE.Material>(m: T): T {
    this.materials.push(m);
    return m;
  }

  private buildShared(yellow: THREE.Material): THREE.Group {
    const g = new THREE.Group();
    const float = new THREE.Mesh(this.geo(new THREE.CylinderGeometry(SHARED_FLOAT_R, SHARED_FLOAT_R * 1.1, SHARED_FLOAT_H, 14)), yellow);
    float.position.y = SHARED_FLOAT_H / 2;
    const spar = new THREE.Mesh(this.geo(new THREE.CylinderGeometry(SHARED_SPAR_R * 0.8, SHARED_SPAR_R, SHARED_SPAR_H, 10)), yellow);
    spar.position.y = SHARED_FLOAT_H + SHARED_SPAR_H / 2 - 0.02;
    g.add(float, spar);
    // X top mark, crossed twice so it reads from every side.
    const bar = this.geo(new THREE.BoxGeometry(CROSS_W, CROSS_BAR, CROSS_W));
    const crossY = SHARED_TOP - CROSS_BAR * 0.36;
    for (const yaw of [0, Math.PI / 2]) {
      for (const tilt of [Math.PI / 4, -Math.PI / 4]) {
        const b = new THREE.Mesh(bar, yellow);
        b.position.y = crossY;
        b.rotation.set(0, yaw, tilt, 'YXZ');
        g.add(b);
      }
    }
    g.traverse((o) => (o.castShadow = true)); // only drawn into the shadow map on medium/high
    return g;
  }

  private buildPrivate(violet: THREE.Material): THREE.Group {
    const g = new THREE.Group();
    const float = new THREE.Mesh(this.geo(new THREE.CylinderGeometry(PRIVATE_FLOAT_R, PRIVATE_FLOAT_R * 1.1, PRIVATE_FLOAT_H, 12)), violet);
    float.position.y = PRIVATE_FLOAT_H / 2;
    const spar = new THREE.Mesh(this.geo(new THREE.CylinderGeometry(PRIVATE_SPAR_R * 0.8, PRIVATE_SPAR_R, PRIVATE_SPAR_H, 8)), violet);
    spar.position.y = PRIVATE_FLOAT_H + PRIVATE_SPAR_H / 2 - 0.015;
    const ball = new THREE.Mesh(this.geo(new THREE.SphereGeometry(PRIVATE_BALL_R, 12, 8)), violet);
    ball.position.y = PRIVATE_TOP - PRIVATE_BALL_R;
    g.add(float, spar, ball);
    g.traverse((o) => (o.castShadow = true));
    return g;
  }
}
