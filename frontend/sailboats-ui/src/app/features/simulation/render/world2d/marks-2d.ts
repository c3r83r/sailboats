// Top-down 2D drawing of the player marks (buoys players drop as navigation
// aids) and the screen <-> world helpers the canvas uses to place and pick
// them with the mouse. Pure canvas helpers (no Angular, no three.js).

import { Mark } from '../../../../store/simulation/simulation.models';
import {
  PRIVATE_MARK_COLOR,
  PRIVATE_MARK_EDGE,
  PRIVATE_MARK_LIGHT,
  SHARED_MARK_COLOR,
  SHARED_MARK_EDGE,
  SHARED_MARK_LIGHT,
  isOwnMark,
  markNumeral,
} from '../../marks/player-marks';
import { WorldView2D } from './world-features-2d';

/** Buoy radius in world units and the smallest it is ever drawn (px), so it reads at every zoom. */
const SHARED_RADIUS = 0.16;
const SHARED_MIN_PX = 6;
const PRIVATE_RADIUS = 0.11;
const PRIVATE_MIN_PX = 4.5;
/** A right click this far (px) outside a buoy's drawn size still picks it. */
const PICK_MARGIN_PX = 6;
/** Lamps at night: glow radius (share of the buoy's) above this `lampsOn`. */
const GLOW = 3;
const LIGHTS_ON = 0.03;
const NUMERAL_FONT = '800 12px "Segoe UI", system-ui, sans-serif';
const NUMBER_FONT = '700 11px "Segoe UI", system-ui, sans-serif';
const OWNER_FONT = '600 10px "Segoe UI", system-ui, sans-serif';

type View = Pick<WorldView2D, 'ox' | 'oy' | 'ppu'>;

/** World point under a canvas point (CSS px, relative to the canvas). */
export function screenToWorld(v: View, sx: number, sy: number): { x: number; y: number } {
  const ppu = v.ppu > 0 ? v.ppu : 1;
  return { x: (sx - v.ox) / ppu, y: (sy - v.oy) / ppu };
}

/** Drawn radius (px) of a mark's buoy at this scale. */
export function markRadiusPx(shared: boolean, ppu: number): number {
  return shared ? Math.max(SHARED_MIN_PX, SHARED_RADIUS * ppu) : Math.max(PRIVATE_MIN_PX, PRIVATE_RADIUS * ppu);
}

/**
 * The player's own mark (private, or a shared one of theirs) under the canvas
 * point (sx, sy): the nearest one within its drawn size plus a small margin,
 * or null. Other players' marks are never picked.
 */
export function pickOwnMark(marks: readonly Mark[], playerBoatId: string | null, v: View, sx: number, sy: number): Mark | null {
  let best: Mark | null = null;
  let bestD = Infinity;
  for (const m of marks) {
    if (!isOwnMark(m, playerBoatId)) {
      continue;
    }
    const d = Math.hypot(v.ox + m.x * v.ppu - sx, v.oy + m.y * v.ppu - sy);
    if (d <= markRadiusPx(m.shared, v.ppu) + PICK_MARGIN_PX && d < bestD) {
      best = m;
      bestD = d;
    }
  }
  return best;
}

function onScreen(v: WorldView2D, x: number, y: number, padPx: number): boolean {
  return x + padPx >= 0 && x - padPx <= v.width && y + padPx >= 0 && y - padPx <= v.height;
}

/**
 * Player marks: shared ones as yellow spar buoys seen from above (an X top
 * mark, the Roman numeral and the owner's name beside it), private ones
 * smaller and violet with their number. Drawn over the night tint and the
 * fog, like the channel marks, so they read in any weather.
 */
export function drawPlayerMarks(ctx: CanvasRenderingContext2D, marks: readonly Mark[], v: WorldView2D): void {
  if (!marks.length) {
    return;
  }
  ctx.save();
  ctx.textBaseline = 'middle';
  ctx.textAlign = 'left';
  ctx.lineCap = 'round';
  for (const m of marks) {
    const x = v.ox + m.x * v.ppu;
    const y = v.oy + m.y * v.ppu;
    const r = markRadiusPx(m.shared, v.ppu);
    if (!onScreen(v, x, y, r + 90)) {
      continue;
    }
    // Rides the swell a little.
    const s = r * (1 + 0.05 * Math.sin(v.time * 2.3 + m.x * 1.7 + m.y));
    // Ripple ring and the cast shadow.
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.arc(x, y, s * 1.8, 0, Math.PI * 2);
    ctx.strokeStyle = 'rgba(230, 246, 255, 0.3)';
    ctx.stroke();
    ctx.beginPath();
    ctx.ellipse(x + v.shadowX * s * 0.8, y + v.shadowY * s * 0.8, s * 1.05, s * 0.8, 0, 0, Math.PI * 2);
    ctx.fillStyle = 'rgba(3, 14, 24, 0.3)';
    ctx.fill();
    // The buoy.
    ctx.beginPath();
    ctx.arc(x, y, s, 0, Math.PI * 2);
    ctx.fillStyle = m.shared ? SHARED_MARK_COLOR : PRIVATE_MARK_COLOR;
    ctx.fill();
    ctx.lineWidth = Math.max(1.2, s * 0.22);
    ctx.strokeStyle = m.shared ? SHARED_MARK_EDGE : PRIVATE_MARK_EDGE;
    ctx.stroke();
    if (m.shared) {
      // The X top mark of a special mark, seen from above.
      const k = s * 0.5;
      ctx.lineWidth = Math.max(1.3, s * 0.26);
      ctx.beginPath();
      ctx.moveTo(x - k, y - k);
      ctx.lineTo(x + k, y + k);
      ctx.moveTo(x + k, y - k);
      ctx.lineTo(x - k, y + k);
      ctx.stroke();
    }
    drawMarkText(ctx, m, x, y, s);
  }
  ctx.restore();
}

// Numeral beside the buoy (Roman for a shared mark), the owner's name under it.
function drawMarkText(ctx: CanvasRenderingContext2D, m: Mark, x: number, y: number, r: number): void {
  const tx = x + r + 4;
  ctx.shadowColor = 'rgba(0, 0, 0, 0.8)';
  ctx.shadowBlur = 3;
  if (m.shared) {
    const ty = y - 5;
    ctx.font = NUMERAL_FONT;
    ctx.fillStyle = SHARED_MARK_COLOR;
    ctx.fillText(markNumeral(m), tx, ty);
    const owner = (m.ownerName ?? '').trim();
    if (owner) {
      ctx.font = OWNER_FONT;
      ctx.fillStyle = 'rgba(255, 248, 220, 0.95)';
      ctx.fillText(owner, tx, ty + 12);
    }
  } else {
    ctx.font = NUMBER_FONT;
    ctx.fillStyle = '#e6d8ff';
    ctx.fillText(markNumeral(m), tx, y - 3);
  }
  ctx.shadowBlur = 0;
}

/**
 * Lamps of the player marks at night: a steady glow, yellow on the shared
 * buoys, violet on the private ones. `night` (0..1) is the environment's
 * `lampsOn`; by day nothing is drawn. Draw before {@link drawPlayerMarks} so
 * the buoys and their numbers stay crisp on top of the glow.
 */
export function drawPlayerMarkLights(ctx: CanvasRenderingContext2D, marks: readonly Mark[], v: WorldView2D, night: number): void {
  const n = Math.max(0, Math.min(1, Number.isFinite(night) ? night : 0));
  if (n <= LIGHTS_ON || !marks.length) {
    return;
  }
  ctx.save();
  ctx.globalCompositeOperation = 'lighter';
  for (const m of marks) {
    const x = v.ox + m.x * v.ppu;
    const y = v.oy + m.y * v.ppu;
    const glowR = markRadiusPx(m.shared, v.ppu) * GLOW * (0.7 + 0.3 * n);
    if (!onScreen(v, x, y, glowR)) {
      continue;
    }
    const rgb = m.shared ? SHARED_MARK_LIGHT : PRIVATE_MARK_LIGHT;
    const glow = ctx.createRadialGradient(x, y, 0, x, y, glowR);
    glow.addColorStop(0, `rgba(255, 255, 255, ${0.75 * n})`);
    glow.addColorStop(0.25, `rgba(${rgb}, ${0.7 * n})`);
    glow.addColorStop(1, `rgba(${rgb}, 0)`);
    ctx.beginPath();
    ctx.arc(x, y, glowR, 0, Math.PI * 2);
    ctx.fillStyle = glow;
    ctx.fill();
  }
  ctx.restore();
}
