import * as THREE from 'three';
import { clamp01 } from '../../shared/sim-math';
import { devicePixelRatio, healthColor, roundRectPath } from '../sim-render-utils';

export interface LabelInfo {
  name?: string;
  anchored: boolean;
  /** 0..100 */
  health: number;
  sunk: boolean;
  capsized: boolean;
}

const DEFAULT_NAME = 'Żeglarz';
const FONT_PX = 34;
const STATUS_FONT_PX = 22;
const PAD_X = 22;
const NAME_ROW_H = FONT_PX + 24;
const BAR_ROW_H = 18;
const BAR_H = 8;
const BAR_MIN_W = 120;
const STATUS_ROW_H = 30;
/** World units per canvas CSS pixel (the name row is 0.34 units tall). */
const WORLD_PER_PX = 0.34 / NAME_ROW_H;
/** On-screen height range of the name row (CSS px), whatever the distance. */
const MIN_NAME_PX = 14;
const MAX_NAME_PX = 28;
/** Labels closer to the camera than this are hidden (they'd cover the view). */
const MIN_CAMERA_DISTANCE = 2;
const NAME_FONT = `600 ${FONT_PX}px "Segoe UI", system-ui, sans-serif`;
const STATUS_FONT = `700 ${STATUS_FONT_PX}px "Segoe UI", system-ui, sans-serif`;

/**
 * Floating nickname billboards (one sprite per boat, above the masthead, in
 * world space so they never heel with the hull). Besides the name they carry an
 * anchor icon when anchored, a health bar once the boat is damaged and a
 * SUNK / CAPSIZED tag — matching what the 2D view prints next to each boat.
 * The texture is redrawn only when what it shows changes.
 */
interface LabelEntry {
  sprite: THREE.Sprite;
  // What the texture currently shows (redraw only when one of these changes).
  text: string;
  anchored: boolean;
  health: number;
  sunk: boolean;
  capsized: boolean;
  /** Natural world-space size of the sprite (before on-screen clamping). */
  baseW: number;
  baseH: number;
  /** Visible per the boat sync (fog / range), before the camera check. */
  wanted: boolean;
  /** On-screen height clamp of the text row (CSS px) and the distance beyond which it hides. */
  minPx: number;
  maxPx: number;
  maxDistance: number;
}

/** A named place on the map (lagoon): a quieter, static label. */
export interface PlaceLabel {
  id: string;
  name: string;
  x: number;
  y: number;
  z: number;
}

const PLACE_PREFIX = 'place:';
const PLACE_FONT_PX = 30;
const PLACE_FONT = `italic 500 ${PLACE_FONT_PX}px "Segoe UI", system-ui, sans-serif`;
const PLACE_ROW_H = PLACE_FONT_PX + 18;
const PLACE_MIN_PX = 11;
const PLACE_MAX_PX = 19;
const PLACE_MAX_DISTANCE = 48;

export class NameLabels {
  private readonly entries = new Map<string, LabelEntry>();
  private measureCtx: CanvasRenderingContext2D | null = null;

  constructor(private readonly scene: THREE.Scene) {}

  /**
   * Creates/updates the label of `boatId`; (x, baseY, z) is where the label's
   * bottom edge sits (extra rows grow upward).
   */
  sync(boatId: string, info: LabelInfo, x: number, baseY: number, z: number, visible: boolean): void {
    let entry = this.entries.get(boatId);
    if (!visible) {
      if (entry) {
        entry.sprite.visible = false;
        entry.wanted = false;
      }
      return;
    }
    const text = (info.name ?? '').trim() || DEFAULT_NAME;
    const health = Math.round(Math.max(0, Math.min(100, Number.isFinite(info.health) ? info.health : 100)));
    const stale =
      !entry ||
      entry.text !== text ||
      entry.anchored !== info.anchored ||
      entry.health !== health ||
      entry.sunk !== info.sunk ||
      entry.capsized !== info.capsized;
    if (stale) {
      const drawn = this.drawLabel(text, info.anchored, health, info.sunk, info.capsized);
      if (!drawn) {
        return;
      }
      if (!entry) {
        const sprite = new THREE.Sprite(
          new THREE.SpriteMaterial({ transparent: true, depthTest: false, depthWrite: false, opacity: 0.92 }),
        );
        sprite.renderOrder = 6;
        sprite.center.set(0.5, 0); // anchor at the bottom edge
        this.scene.add(sprite);
        entry = {
          sprite,
          text,
          anchored: info.anchored,
          health,
          sunk: info.sunk,
          capsized: info.capsized,
          baseW: 1,
          baseH: 1,
          wanted: true,
          minPx: MIN_NAME_PX,
          maxPx: MAX_NAME_PX,
          maxDistance: Infinity,
        };
        this.entries.set(boatId, entry);
      }
      const material = entry.sprite.material;
      material.map?.dispose();
      material.map = new THREE.CanvasTexture(drawn.canvas);
      material.needsUpdate = true;
      entry.baseW = drawn.cssW * WORLD_PER_PX;
      entry.baseH = drawn.cssH * WORLD_PER_PX;
      entry.sprite.scale.set(entry.baseW, entry.baseH, 1);
      entry.text = text;
      entry.anchored = info.anchored;
      entry.health = health;
      entry.sunk = info.sunk;
      entry.capsized = info.capsized;
    }
    if (entry) {
      entry.wanted = true;
      entry.sprite.visible = true;
      entry.sprite.position.set(x, baseY, z);
    }
  }

  /**
   * Keeps every label readable but small on screen: the name row is held
   * between 14 and 28 px tall whatever the distance (a boat right next to the
   * camera no longer gets a giant label), and labels closer than 2 units to
   * the camera are hidden. Call after the camera has moved, before rendering.
   */
  fitToCamera(camera: THREE.PerspectiveCamera, viewportHeight: number): void {
    if (!(viewportHeight > 0)) {
      return;
    }
    const tanHalf = Math.tan((camera.fov * Math.PI) / 360);
    for (const entry of this.entries.values()) {
      if (!entry.wanted) {
        continue;
      }
      const d = entry.sprite.position.distanceTo(camera.position);
      if (d < MIN_CAMERA_DISTANCE || d > entry.maxDistance) {
        entry.sprite.visible = false;
        continue;
      }
      entry.sprite.visible = true;
      // Pixels per world unit at this distance, and the name row's natural size.
      const pxPerUnit = viewportHeight / (2 * d * tanHalf);
      const namePx = NAME_ROW_H * WORLD_PER_PX * pxPerUnit;
      const k = Math.max(entry.minPx, Math.min(entry.maxPx, namePx)) / namePx;
      entry.sprite.scale.set(entry.baseW * k, entry.baseH * k, 1);
    }
  }

  /**
   * Replaces the place labels (lagoon names): quieter than the boat labels —
   * italic, no frame, smaller on screen and hidden beyond ~48 units. `y` is
   * the label's bottom edge.
   */
  setPlaces(places: readonly PlaceLabel[]): void {
    for (const key of Array.from(this.entries.keys())) {
      if (key.startsWith(PLACE_PREFIX)) {
        this.remove(key);
      }
    }
    for (const place of places) {
      const text = (place.name ?? '').trim();
      const drawn = text ? this.drawPlace(text) : null;
      if (!drawn) {
        continue;
      }
      const sprite = new THREE.Sprite(
        new THREE.SpriteMaterial({ map: new THREE.CanvasTexture(drawn.canvas), transparent: true, depthTest: false, depthWrite: false, opacity: 0.78 }),
      );
      sprite.renderOrder = 5;
      sprite.center.set(0.5, 0);
      sprite.position.set(place.x, place.y, place.z);
      const baseW = drawn.cssW * WORLD_PER_PX;
      const baseH = drawn.cssH * WORLD_PER_PX;
      sprite.scale.set(baseW, baseH, 1);
      this.scene.add(sprite);
      this.entries.set(PLACE_PREFIX + place.id, {
        sprite,
        text,
        anchored: false,
        health: 100,
        sunk: false,
        capsized: false,
        baseW,
        baseH,
        wanted: true,
        minPx: PLACE_MIN_PX,
        maxPx: PLACE_MAX_PX,
        maxDistance: PLACE_MAX_DISTANCE,
      });
    }
  }

  remove(boatId: string): void {
    const entry = this.entries.get(boatId);
    if (!entry) {
      return;
    }
    this.scene.remove(entry.sprite);
    entry.sprite.material.map?.dispose();
    entry.sprite.material.dispose();
    this.entries.delete(boatId);
  }

  dispose(): void {
    for (const id of Array.from(this.entries.keys())) {
      this.remove(id);
    }
  }

  private measure(font: string, text: string): number {
    if (!this.measureCtx) {
      this.measureCtx = document.createElement('canvas').getContext('2d');
    }
    const ctx = this.measureCtx;
    if (!ctx) {
      return text.length * FONT_PX * 0.55;
    }
    ctx.font = font;
    return Math.ceil(ctx.measureText(text).width);
  }

  // Place name: light italic text with a soft dark halo, no pill.
  private drawPlace(text: string): { canvas: HTMLCanvasElement; cssW: number; cssH: number } | null {
    const dpr = Math.min(devicePixelRatio(), 2);
    const cw = this.measure(PLACE_FONT, text) + PAD_X;
    const ch = PLACE_ROW_H;
    const canvas = document.createElement('canvas');
    canvas.width = Math.round(cw * dpr);
    canvas.height = Math.round(ch * dpr);
    const ctx = canvas.getContext('2d');
    if (!ctx) {
      return null;
    }
    ctx.scale(dpr, dpr);
    ctx.font = PLACE_FONT;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.shadowColor = 'rgba(0, 20, 30, 0.75)';
    ctx.shadowBlur = 6;
    ctx.fillStyle = 'rgba(214, 248, 240, 0.95)';
    ctx.fillText(text, cw / 2, ch / 2 + 1);
    // Scale so the text row matches a boat label's name row before clamping.
    return { canvas, cssW: (cw * NAME_ROW_H) / PLACE_ROW_H, cssH: NAME_ROW_H };
  }

  // A soft translucent pill: [anchor] name, then (when damaged) a health bar,
  // then (when sunk / capsized) a coloured status tag.
  private drawLabel(
    text: string,
    anchored: boolean,
    health: number,
    sunk: boolean,
    capsized: boolean,
  ): { canvas: HTMLCanvasElement; cssW: number; cssH: number } | null {
    const dpr = Math.min(devicePixelRatio(), 2);
    const iconW = anchored ? FONT_PX + 8 : 0;
    const textW = this.measure(NAME_FONT, text);
    const showBar = health < 100 || sunk;
    const status = sunk ? 'ZATOPIONY' : capsized ? 'WYWRÓCONA' : null;
    const statusW = status ? this.measure(STATUS_FONT, status) : 0;
    const nameW = textW + iconW;
    const contentW = Math.max(nameW, showBar ? BAR_MIN_W : 0, statusW);
    const cw = contentW + PAD_X * 2;
    const ch = NAME_ROW_H + (showBar ? BAR_ROW_H : 0) + (status ? STATUS_ROW_H : 0);

    const canvas = document.createElement('canvas');
    canvas.width = Math.round(cw * dpr);
    canvas.height = Math.round(ch * dpr);
    const ctx = canvas.getContext('2d');
    if (!ctx) {
      return null;
    }
    ctx.scale(dpr, dpr);
    roundRectPath(ctx, 0, 0, cw, ch, NAME_ROW_H / 2);
    ctx.fillStyle = 'rgba(8, 18, 30, 0.5)';
    ctx.fill();
    ctx.lineWidth = 1.5;
    ctx.strokeStyle = 'rgba(143, 227, 255, 0.35)';
    ctx.stroke();

    const left = PAD_X + (contentW - nameW) / 2;
    const rowMid = NAME_ROW_H / 2;
    if (anchored) {
      drawAnchorIcon(ctx, left + iconW / 2 - 4, rowMid, FONT_PX * 0.44);
    }
    ctx.font = NAME_FONT;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillStyle = '#eaf6ff';
    ctx.shadowColor = 'rgba(0, 0, 0, 0.55)';
    ctx.shadowBlur = 3;
    ctx.fillText(text, left + iconW + textW / 2, rowMid + 1);
    ctx.shadowBlur = 0;

    let y = NAME_ROW_H;
    if (showBar) {
      const frac = clamp01(health / 100);
      const by = y - 4;
      ctx.fillStyle = 'rgba(8, 20, 34, 0.72)';
      ctx.fillRect(PAD_X - 1, by - 1, contentW + 2, BAR_H + 2);
      ctx.fillStyle = healthColor(frac);
      ctx.fillRect(PAD_X, by, contentW * frac, BAR_H);
      y += BAR_ROW_H;
    }
    if (status) {
      ctx.font = STATUS_FONT;
      ctx.fillStyle = sunk ? 'rgba(255, 140, 140, 0.98)' : 'rgba(255, 209, 102, 0.98)';
      ctx.fillText(status, cw / 2, y + STATUS_ROW_H / 2 - 4);
    }
    return { canvas, cssW: cw, cssH: ch };
  }
}

// A small vector anchor glyph (ring, shank, stock, curved arms) centred on
// (cx, cy) with half-height s.
function drawAnchorIcon(ctx: CanvasRenderingContext2D, cx: number, cy: number, s: number): void {
  ctx.save();
  ctx.strokeStyle = '#eaf6ff';
  ctx.fillStyle = '#eaf6ff';
  ctx.lineWidth = Math.max(2, s * 0.2);
  ctx.lineCap = 'round';
  ctx.lineJoin = 'round';
  ctx.shadowColor = 'rgba(0, 0, 0, 0.55)';
  ctx.shadowBlur = 2;
  const top = cy - s;
  const bot = cy + s;
  ctx.beginPath();
  ctx.arc(cx, top, s * 0.3, 0, Math.PI * 2);
  ctx.stroke();
  ctx.beginPath();
  ctx.moveTo(cx, top + s * 0.3);
  ctx.lineTo(cx, bot);
  ctx.stroke();
  ctx.beginPath();
  ctx.moveTo(cx - s * 0.52, top + s * 0.66);
  ctx.lineTo(cx + s * 0.52, top + s * 0.66);
  ctx.stroke();
  const cyc = bot - s * 0.2;
  const rad = s * 0.78;
  const a0 = Math.PI * 0.12;
  const a1 = Math.PI * 0.88;
  ctx.beginPath();
  ctx.arc(cx, cyc, rad, a0, a1, false);
  ctx.stroke();
  for (const a of [a0, a1]) {
    ctx.beginPath();
    ctx.arc(cx + Math.cos(a) * rad, cyc + Math.sin(a) * rad, s * 0.16, 0, Math.PI * 2);
    ctx.fill();
  }
  ctx.restore();
}
