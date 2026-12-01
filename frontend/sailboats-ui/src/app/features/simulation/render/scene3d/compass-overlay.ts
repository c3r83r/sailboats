import { BoatState, Buoy } from '../../../../store/simulation/simulation.models';
import { RAD2DEG } from '../../shared/sim-math';
import { HEALTH_BUOY_ORANGE, roundRectPath } from '../sim-render-utils';

const STRIP_HEIGHT = 46; // CSS px
const BAR_Y = 8;
const BAR_H = 24;
const SPAN_DEG = 360; // full circle mapped across the strip (game-style compass)
const BOAT_COLOR = '#ff5a4d';
/**
 * Mega / giga lakes: boats farther than NEAR_RANGE (past a large lake's
 * diagonal, so nothing changes there) fade toward FAR_ALPHA and shrink by
 * FAR_RANGE; health buoys beyond BUOY_RANGE are not worth sailing for and are
 * left out (the server recycles them past 400 units anyway).
 */
export const COMPASS_NEAR_RANGE = 330;
export const COMPASS_FAR_RANGE = 1500;
const FAR_ALPHA = 0.35;
export const COMPASS_BUOY_RANGE = 400;
/**
 * Harbour bearings (mega / giga lakes only: there the next island group lies
 * far beyond the haze): the nearest few harbours farther than this are marked.
 */
export const COMPASS_HARBOURS = 3;
export const COMPASS_HARBOUR_MIN = 45;
const HARBOUR_COLOR = '#f4f1e6';

/** The `n` harbours nearest to (x, y) that lie beyond COMPASS_HARBOUR_MIN, nearest first. */
export function compassHarbours<T extends { x: number; y: number }>(ports: readonly T[], x: number, y: number, n = COMPASS_HARBOURS): T[] {
  return ports
    .map((p) => ({ p, d: Math.hypot(p.x - x, p.y - y) }))
    .filter((e) => e.d > COMPASS_HARBOUR_MIN)
    .sort((a, b) => a.d - b.d)
    .slice(0, n)
    .map((e) => e.p);
}

/** Dot opacity (0..1) and radius factor for a target `distance` away. */
export function compassFade(distance: number): { alpha: number; size: number } {
  const t = Math.max(0, Math.min(1, (distance - COMPASS_NEAR_RANGE) / (COMPASS_FAR_RANGE - COMPASS_NEAR_RANGE)));
  return { alpha: 1 - (1 - FAR_ALPHA) * t, size: 1 - 0.35 * t };
}

export interface CompassViewer {
  x: number;
  y: number;
  headingDeg: number;
}

/**
 * Top compass strip: a 2D overlay canvas marking bearings to other boats (red
 * dots) and health buoys (orange with a white cross, as on the water) relative
 * to the player's heading (dead ahead = centre).
 * Plain 2D canvas, no three.js — it just sits over the WebGL canvas.
 */
export class CompassOverlay {
  private readonly canvas: HTMLCanvasElement;
  private readonly ctx: CanvasRenderingContext2D | null;
  private cssWidth = 0;
  private dpr = 1;

  constructor(host: HTMLElement) {
    const cc = document.createElement('canvas');
    cc.style.position = 'absolute';
    cc.style.left = '0';
    cc.style.top = '0';
    cc.style.width = '100%';
    cc.style.height = `${STRIP_HEIGHT}px`;
    cc.style.pointerEvents = 'none';
    host.appendChild(cc);
    this.canvas = cc;
    this.ctx = cc.getContext('2d');
  }

  resize(cssWidth: number, dpr: number): void {
    this.dpr = Math.min(dpr, 2);
    this.cssWidth = cssWidth;
    this.canvas.width = Math.max(1, Math.round(cssWidth * this.dpr));
    this.canvas.height = Math.round(STRIP_HEIGHT * this.dpr);
  }

  /** `harbours`: marked by bearing too (pass them on the mega / giga lakes only). */
  draw(
    viewer: CompassViewer | undefined,
    boats: readonly BoatState[],
    buoys: readonly Buoy[],
    playerBoatId: string | null,
    harbours: readonly { x: number; y: number }[] = [],
  ): void {
    const ctx = this.ctx;
    if (!ctx) {
      return;
    }
    const W = this.cssWidth;
    ctx.setTransform(this.dpr, 0, 0, this.dpr, 0, 0);
    ctx.clearRect(0, 0, W, STRIP_HEIGHT);
    if (!viewer || W <= 0) {
      return;
    }

    const cxBar = W / 2;
    ctx.fillStyle = 'rgba(6, 20, 32, 0.42)';
    roundRectPath(ctx, 8, BAR_Y, W - 16, BAR_H, 12);
    ctx.fill();
    ctx.strokeStyle = 'rgba(255, 255, 255, 0.12)';
    ctx.lineWidth = 1;
    ctx.stroke();

    const half = SPAN_DEG / 2;
    const usable = W / 2 - 22;
    const midY = BAR_Y + BAR_H / 2;

    // Faint tick marks every 45°.
    ctx.strokeStyle = 'rgba(255, 255, 255, 0.14)';
    ctx.lineWidth = 1;
    for (let d = -180; d <= 180; d += 45) {
      const x = cxBar + (d / half) * usable;
      const big = d === 0;
      ctx.beginPath();
      ctx.moveTo(x, BAR_Y + (big ? 3 : 6));
      ctx.lineTo(x, BAR_Y + BAR_H - (big ? 3 : 6));
      ctx.stroke();
    }

    const plot = (tx: number, ty: number, color: string, r0: number, cross = false, diamond = false) => {
      const dx = tx - viewer.x;
      const dy = ty - viewer.y;
      if (dx === 0 && dy === 0) {
        return;
      }
      const fade = compassFade(Math.hypot(dx, dy));
      const r = r0 * fade.size;
      ctx.globalAlpha = fade.alpha;
      let rel = Math.atan2(dy, dx) * RAD2DEG - viewer.headingDeg;
      rel = ((((rel + 180) % 360) + 360) % 360) - 180;
      const x = cxBar + (rel / half) * usable;
      if (diamond) {
        // A harbour: a small light diamond with a dark rim.
        ctx.beginPath();
        ctx.moveTo(x, midY - r - 1.5);
        ctx.lineTo(x + r + 1.5, midY);
        ctx.lineTo(x, midY + r + 1.5);
        ctx.lineTo(x - r - 1.5, midY);
        ctx.closePath();
        ctx.fillStyle = 'rgba(0, 0, 0, 0.45)';
        ctx.fill();
        ctx.beginPath();
        ctx.moveTo(x, midY - r);
        ctx.lineTo(x + r, midY);
        ctx.lineTo(x, midY + r);
        ctx.lineTo(x - r, midY);
        ctx.closePath();
        ctx.fillStyle = color;
        ctx.fill();
        return;
      }
      ctx.beginPath();
      ctx.arc(x, midY, r + 1.5, 0, Math.PI * 2);
      ctx.fillStyle = 'rgba(0, 0, 0, 0.45)';
      ctx.fill();
      ctx.beginPath();
      ctx.arc(x, midY, r, 0, Math.PI * 2);
      ctx.fillStyle = color;
      ctx.fill();
      if (cross) {
        ctx.beginPath();
        ctx.moveTo(x, midY - r * 0.6);
        ctx.lineTo(x, midY + r * 0.6);
        ctx.moveTo(x - r * 0.6, midY);
        ctx.lineTo(x + r * 0.6, midY);
        ctx.strokeStyle = '#ffffff';
        ctx.lineWidth = 1.4;
        ctx.stroke();
      }
    };

    for (const port of compassHarbours(harbours, viewer.x, viewer.y)) {
      plot(port.x, port.y, HARBOUR_COLOR, 4, false, true);
    }
    for (const buoy of buoys) {
      if (Math.hypot(buoy.x - viewer.x, buoy.y - viewer.y) <= COMPASS_BUOY_RANGE) {
        plot(buoy.x, buoy.y, HEALTH_BUOY_ORANGE, 4.5, true);
      }
    }
    for (const boat of boats) {
      if (boat.boatId !== playerBoatId) {
        plot(boat.x, boat.y, BOAT_COLOR, 4.5);
      }
    }
    ctx.globalAlpha = 1;

    // Forward marker (a small white triangle at the centre).
    ctx.beginPath();
    ctx.moveTo(cxBar, BAR_Y - 1);
    ctx.lineTo(cxBar - 6, BAR_Y - 8);
    ctx.lineTo(cxBar + 6, BAR_Y - 8);
    ctx.closePath();
    ctx.fillStyle = '#ffffff';
    ctx.fill();
  }

  dispose(): void {
    this.canvas.remove();
  }
}
