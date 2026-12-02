// A frozen lake in 2D: the texture laid over the ice colours of the terrain
// raster - cracks (dark lines with a bright, shattered edge) and wind-blown
// snow lying in long drifts - anchored to the world, so it stays put as the
// view moves. Pure canvas helpers (no Angular, no three.js).

import { ICE_CRACK } from '../winter-palette';
import { WorldView2D } from './world-features-2d';

/** One tile of the ice texture covers this many world units, at this many pixels per unit. */
export const ICE_TILE_UNITS = 12;
const TILE_PX_PER_UNIT = 24;
const TILE_PX = ICE_TILE_UNITS * TILE_PX_PER_UNIT;

/** Paints one seamless tile of cracks and snow drifts into `ctx` (TILE_PX square, transparent base). */
export function paintIceTile(ctx: CanvasRenderingContext2D, seed = 0x51ce): void {
  let s = seed >>> 0 || 1;
  const rand = () => {
    s ^= s << 13;
    s ^= s >>> 17;
    s ^= s << 5;
    return ((s >>> 0) % 100000) / 100000;
  };
  // Snow drifts: long, soft white streaks (drawn three times shifted, so the tile wraps).
  for (let k = 0; k < 14; k++) {
    const x = rand() * TILE_PX;
    const y = rand() * TILE_PX;
    const rx = 18 + rand() * 60;
    const ry = 3 + rand() * 9;
    const a = 0.18 + rand() * 0.25;
    for (const dx of [-TILE_PX, 0, TILE_PX]) {
      for (const dy of [-TILE_PX, 0, TILE_PX]) {
        const g = ctx.createRadialGradient(x + dx, y + dy, 0, x + dx, y + dy, rx);
        g.addColorStop(0, `rgba(250, 252, 255, ${a})`);
        g.addColorStop(1, 'rgba(250, 252, 255, 0)');
        ctx.save();
        ctx.translate(x + dx, y + dy);
        ctx.scale(1, ry / rx);
        ctx.translate(-(x + dx), -(y + dy));
        ctx.fillStyle = g;
        ctx.fillRect(x + dx - rx, y + dy - rx, rx * 2, rx * 2);
        ctx.restore();
      }
    }
  }
  // Cracks: wandering lines with a few short branches.
  ctx.lineCap = 'round';
  for (let k = 0; k < 7; k++) {
    let x = rand() * TILE_PX;
    let y = rand() * TILE_PX;
    let a = rand() * Math.PI * 2;
    const steps = 18 + Math.floor(rand() * 26);
    ctx.beginPath();
    ctx.moveTo(x, y);
    const pts: number[] = [x, y];
    for (let i = 0; i < steps; i++) {
      a += (rand() - 0.5) * 0.9;
      x += Math.cos(a) * 6;
      y += Math.sin(a) * 6;
      ctx.lineTo(x, y);
      pts.push(x, y);
    }
    ctx.strokeStyle = ICE_CRACK;
    ctx.lineWidth = 1.1;
    ctx.stroke();
    // The bright, shattered edge of the crack.
    ctx.beginPath();
    for (let i = 0; i + 1 < pts.length; i += 2) {
      if (i === 0) {
        ctx.moveTo(pts[i] + 1, pts[i + 1] + 1);
      } else {
        ctx.lineTo(pts[i] + 1, pts[i + 1] + 1);
      }
    }
    ctx.strokeStyle = 'rgba(255, 255, 255, 0.45)';
    ctx.lineWidth = 0.8;
    ctx.stroke();
  }
}

/** The tile as a repeating pattern (null where there is no 2D canvas, e.g. under tests without one). */
export function makeIcePattern(ctx: CanvasRenderingContext2D): CanvasPattern | null {
  if (typeof document === 'undefined') {
    return null;
  }
  const tile = document.createElement('canvas');
  tile.width = TILE_PX;
  tile.height = TILE_PX;
  const tctx = tile.getContext('2d');
  if (!tctx) {
    return null;
  }
  paintIceTile(tctx);
  return ctx.createPattern(tile, 'repeat');
}

/**
 * Lays the ice texture over the visible lake, anchored to world (0, 0) and
 * scaled with the view, plus a cold sheen of the low winter sun.
 */
export function drawIceSheet(ctx: CanvasRenderingContext2D, v: WorldView2D, pattern: CanvasPattern | null): void {
  if (pattern && v.ppu > 0) {
    const k = v.ppu / TILE_PX_PER_UNIT;
    ctx.save();
    ctx.translate(v.ox, v.oy);
    ctx.scale(k, k);
    ctx.fillStyle = pattern;
    ctx.fillRect(-v.ox / k, -v.oy / k, v.width / k, v.height / k);
    ctx.restore();
  }
  // Glossy ice: a broad, pale sheen.
  const gx = v.width * 0.3;
  const gy = v.height * 0.22;
  const gr = Math.max(v.width, v.height) * 0.6;
  const sheen = ctx.createRadialGradient(gx, gy, 0, gx, gy, gr);
  sheen.addColorStop(0, 'rgba(255, 255, 255, 0.16)');
  sheen.addColorStop(0.6, 'rgba(235, 245, 255, 0.04)');
  sheen.addColorStop(1, 'rgba(235, 245, 255, 0)');
  ctx.fillStyle = sheen;
  ctx.fillRect(0, 0, v.width, v.height);
}
