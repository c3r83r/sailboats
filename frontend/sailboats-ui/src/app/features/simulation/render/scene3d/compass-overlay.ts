import { BoatState, Buoy } from '../../../../store/simulation/simulation.models';
import { RAD2DEG } from '../../shared/sim-math';
import { HEALTH_BUOY_ORANGE, roundRectPath } from '../sim-render-utils';

const STRIP_HEIGHT = 46; // CSS px
const BAR_Y = 8;
const BAR_H = 24;
const SPAN_DEG = 360; // full circle mapped across the strip (game-style compass)
const BOAT_COLOR = '#ff5a4d';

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

  draw(viewer: CompassViewer | undefined, boats: readonly BoatState[], buoys: readonly Buoy[], playerBoatId: string | null): void {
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

    const plot = (tx: number, ty: number, color: string, r: number, cross = false) => {
      const dx = tx - viewer.x;
      const dy = ty - viewer.y;
      if (dx === 0 && dy === 0) {
        return;
      }
      let rel = Math.atan2(dy, dx) * RAD2DEG - viewer.headingDeg;
      rel = ((((rel + 180) % 360) + 360) % 360) - 180;
      const x = cxBar + (rel / half) * usable;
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
