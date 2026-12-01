import { BoatState, Buoy, Mark } from '../../../../store/simulation/simulation.models';
import { RAD2DEG } from '../../shared/sim-math';
import { PRIVATE_MARK_COLOR, PRIVATE_MARK_EDGE, SHARED_MARK_COLOR, SHARED_MARK_EDGE, markNumeral } from '../../marks/player-marks';
import { HEALTH_BUOY_ORANGE, roundRectPath } from '../sim-render-utils';

const STRIP_HEIGHT = 46; // CSS px
const BAR_Y = 8;
const BAR_H = 24;
const SPAN_DEG = 360; // full circle mapped across the strip (game-style compass)
const BOAT_COLOR = '#ff5a4d';
/** Player marks: a diamond on the strip, the numeral just under it. */
const MARK_SIZE = 4.5;
const MARK_FONT = '700 9px "Segoe UI", system-ui, sans-serif';

export interface CompassViewer {
  x: number;
  y: number;
  headingDeg: number;
}

/**
 * Top compass strip: a 2D overlay canvas marking bearings to other boats (red
 * dots), health buoys (orange with a white cross, as on the water) and the
 * player marks (yellow / violet diamonds with their numeral) relative to the
 * player's heading (dead ahead = centre).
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

  draw(
    viewer: CompassViewer | undefined,
    boats: readonly BoatState[],
    buoys: readonly Buoy[],
    playerBoatId: string | null,
    marks: readonly Mark[] = [],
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

    // Strip position of a world point, or null right on top of the viewer.
    const stripX = (tx: number, ty: number): number | null => {
      const dx = tx - viewer.x;
      const dy = ty - viewer.y;
      if (dx === 0 && dy === 0) {
        return null;
      }
      let rel = Math.atan2(dy, dx) * RAD2DEG - viewer.headingDeg;
      rel = ((((rel + 180) % 360) + 360) % 360) - 180;
      return cxBar + (rel / half) * usable;
    };

    ctx.textAlign = 'center';
    ctx.textBaseline = 'top';
    ctx.font = MARK_FONT;
    for (const mark of marks) {
      const x = stripX(mark.x, mark.y);
      if (x === null) {
        continue;
      }
      const s = mark.shared ? MARK_SIZE : MARK_SIZE * 0.8;
      ctx.beginPath();
      ctx.moveTo(x, midY - s);
      ctx.lineTo(x + s, midY);
      ctx.lineTo(x, midY + s);
      ctx.lineTo(x - s, midY);
      ctx.closePath();
      ctx.fillStyle = mark.shared ? SHARED_MARK_COLOR : PRIVATE_MARK_COLOR;
      ctx.fill();
      ctx.lineWidth = 1.2;
      ctx.strokeStyle = mark.shared ? SHARED_MARK_EDGE : PRIVATE_MARK_EDGE;
      ctx.stroke();
      ctx.fillStyle = mark.shared ? SHARED_MARK_COLOR : '#d9c6ff';
      ctx.fillText(markNumeral(mark), x, BAR_Y + BAR_H + 2);
    }

    const plot = (tx: number, ty: number, color: string, r: number, cross = false) => {
      const x = stripX(tx, ty);
      if (x === null) {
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

    for (const buoy of buoys) {
      plot(buoy.x, buoy.y, HEALTH_BUOY_ORANGE, 4.5, true);
    }
    for (const boat of boats) {
      if (boat.boatId !== playerBoatId) {
        plot(boat.x, boat.y, BOAT_COLOR, 4.5);
      }
    }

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
