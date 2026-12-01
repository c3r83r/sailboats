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
}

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
        entry = { sprite, text, anchored: info.anchored, health, sunk: info.sunk, capsized: info.capsized };
        this.entries.set(boatId, entry);
      }
      const material = entry.sprite.material;
      material.map?.dispose();
      material.map = new THREE.CanvasTexture(drawn.canvas);
      material.needsUpdate = true;
      entry.sprite.scale.set(drawn.cssW * WORLD_PER_PX, drawn.cssH * WORLD_PER_PX, 1);
      entry.text = text;
      entry.anchored = info.anchored;
      entry.health = health;
      entry.sunk = info.sunk;
      entry.capsized = info.capsized;
    }
    if (entry) {
      entry.sprite.visible = true;
      entry.sprite.position.set(x, baseY, z);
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
