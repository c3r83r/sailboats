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
/** Compass points on the strip: the four cardinal letters bigger, north in red as on a compass card. */
const CARDINAL_FONT = '700 12px "Segoe UI", system-ui, sans-serif';
const INTERCARDINAL_FONT = '600 9px "Segoe UI", system-ui, sans-serif';
const NORTH_COLOR = '#ff8f80';
const POINT_COLOR = '#ffffff';
/** The bow of the player's boat (it differs from the view when the camera is turned round it). */
const BOW_COLOR = '#7fd4ff';

/** The eight compass points by geographic bearing (0 = north, clockwise); the international letters. */
export const COMPASS_POINTS: readonly { label: string; bearing: number }[] = [
  { label: 'N', bearing: 0 },
  { label: 'NE', bearing: 45 },
  { label: 'E', bearing: 90 },
  { label: 'SE', bearing: 135 },
  { label: 'S', bearing: 180 },
  { label: 'SW', bearing: 225 },
  { label: 'W', bearing: 270 },
  { label: 'NW', bearing: 315 },
];

/**
 * Simulation heading (deg) of a geographic bearing: headings run from east
 * (0, +x) through south (90, +y, down the 2D map; see windFromName), so north
 * is 270, i.e. -90.
 */
export function bearingToHeading(bearing: number): number {
  return bearing - 90;
}

/** Signed angle (deg, -180..180) from the strip's centre heading to `headingDeg`. */
export function stripOffset(headingDeg: number, centreDeg: number): number {
  return ((((headingDeg - centreDeg + 180) % 360) + 360) % 360) - 180;
}

/** Heading (deg, simulation convention) the camera looks along, from its world direction (scene x, z = world x, y). */
export function viewHeadingDeg(dirX: number, dirZ: number): number {
  return dirX === 0 && dirZ === 0 ? 0 : Math.atan2(dirZ, dirX) * RAD2DEG;
}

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
  /** Heading at the strip's centre: where the camera looks (deg, simulation convention). */
  headingDeg: number;
  /** The boat's heading, marked on the strip (none = not marked). */
  bowDeg?: number;
}

/**
 * Top compass strip: a 2D overlay canvas centred on where the camera looks,
 * with the compass points (N, NE, E, ... W, NW) turning past as the view
 * turns, the boat's bow (a small blue mark), and the bearings to other boats
 * (red dots), health buoys (orange with a white cross, as on the water), the
 * player marks (yellow / violet diamonds with their numeral) and, on mega /
 * giga lakes, the nearest harbours (light diamonds). Far boats, buoys and
 * harbours fade. Plain 2D canvas, no three.js — it just sits over the WebGL canvas.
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
    marks: readonly Mark[] = [],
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

    const headingX = (headingDeg: number): number => cxBar + (stripOffset(headingDeg, viewer.headingDeg) / half) * usable;

    // Faint ticks every 15° of bearing between the compass points.
    ctx.strokeStyle = 'rgba(255, 255, 255, 0.16)';
    ctx.lineWidth = 1;
    for (let b = 15; b < 360; b += 15) {
      if (b % 45 === 0) {
        continue;
      }
      const x = headingX(bearingToHeading(b));
      ctx.beginPath();
      ctx.moveTo(x, BAR_Y + 4);
      ctx.lineTo(x, BAR_Y + 8);
      ctx.moveTo(x, BAR_Y + BAR_H - 8);
      ctx.lineTo(x, BAR_Y + BAR_H - 4);
      ctx.stroke();
    }
    // The compass points, dimmer toward the ends of the strip (behind the camera).
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    for (const point of COMPASS_POINTS) {
      const rel = stripOffset(bearingToHeading(point.bearing), viewer.headingDeg);
      const cardinal = point.label.length === 1;
      ctx.globalAlpha = (cardinal ? 0.95 : 0.6) * (1 - 0.45 * (rel / half) * (rel / half));
      ctx.font = cardinal ? CARDINAL_FONT : INTERCARDINAL_FONT;
      ctx.fillStyle = point.bearing === 0 ? NORTH_COLOR : POINT_COLOR;
      ctx.fillText(point.label, cxBar + (rel / half) * usable, midY + 1);
    }
    ctx.globalAlpha = 1;

    // The bow: a small mark on the bar's lower edge (at the centre unless the camera is turned).
    if (viewer.bowDeg !== undefined && Number.isFinite(viewer.bowDeg)) {
      const x = headingX(viewer.bowDeg);
      ctx.beginPath();
      ctx.moveTo(x, BAR_Y + BAR_H - 5);
      ctx.lineTo(x + 4.5, BAR_Y + BAR_H + 1);
      ctx.lineTo(x - 4.5, BAR_Y + BAR_H + 1);
      ctx.closePath();
      ctx.fillStyle = BOW_COLOR;
      ctx.fill();
    }

    // Strip position of a world point, or null right on top of the viewer.
    const stripX = (tx: number, ty: number): number | null => {
      const dx = tx - viewer.x;
      const dy = ty - viewer.y;
      if (dx === 0 && dy === 0) {
        return null;
      }
      return headingX(Math.atan2(dy, dx) * RAD2DEG);
    };

    // The player's own marks stay fully visible at any distance.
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

    // Boats, health buoys and harbours fade and shrink with distance (mega / giga lakes).
    const plot = (tx: number, ty: number, color: string, r0: number, cross = false, diamond = false) => {
      const x = stripX(tx, ty);
      if (x === null) {
        return;
      }
      const fade = compassFade(Math.hypot(tx - viewer.x, ty - viewer.y));
      const r = r0 * fade.size;
      ctx.globalAlpha = fade.alpha;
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
