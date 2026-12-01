// The board riders' sail and kite designs (../board-designs) in the 2D view:
// the sail through one affine transform onto its projected tack, clew and
// head, the kite through the projected canopy's own (bilinear) map, so the
// same design reads the same as on the 3D models. Paths and gradients are
// cached per design (and per canvas): nothing is allocated per frame. Pure
// canvas helpers (no Angular, no three.js).

import { BoardDesign, DESIGN_CANVAS, GradLayer, KiteBays, designLayers, layerGradient, paintDesignLayers, traceEllipse } from '../board-designs';

/** A design is drawn only where the sail / canopy shows at least this much on screen (px^2): smaller, its base colour reads alone. */
const MIN_DESIGN_PX2 = 40;
/** ...and covers at least this much in sprite units^2 (a sail seen edge-on is a sliver). */
const MIN_DESIGN_AREA = 0.5;

interface Pt {
  x: number;
  y: number;
}

// Scratch points (no allocation per frame).
const P: Pt = { x: 0, y: 0 };
const Q: Pt = { x: 0, y: 0 };
const R: Pt = { x: 0, y: 0 };

const SAIL_W = DESIGN_CANVAS.sail.width;
const SAIL_H = DESIGN_CANVAS.sail.height;
const KITE_W = DESIGN_CANVAS.kite.width;
const KITE_H = DESIGN_CANVAS.kite.height;
/** The whole canopy and well past it (canonical px), for layers that cover everything. */
const KITE_ALL: readonly number[] = [-0.2 * KITE_W, -0.5 * KITE_H, 1.2 * KITE_W, -0.5 * KITE_H, 1.2 * KITE_W, 1.5 * KITE_H, -0.2 * KITE_W, 1.5 * KITE_H];

/**
 * Paints a sail design inside the sail outline that is the context's current
 * path (clips to it): the sail's own frame (luff up the mast, foot out to the
 * clew) put onto the projected foot of the mast, clew and mast tip, all in the
 * board's sprite frame. `scale` is screen px per sprite unit. Returns false
 * (nothing drawn) for a sail seen edge-on or too small to show it; after
 * drawing, the current path may be gone (no Path2D): trace the outline again.
 */
export function drawSailDesign(
  ctx: CanvasRenderingContext2D,
  design: BoardDesign,
  footX: number,
  footY: number,
  clewX: number,
  clewY: number,
  tipX: number,
  tipY: number,
  scale: number,
): boolean {
  const ax = clewX - footX;
  const ay = clewY - footY;
  const bx = tipX - footX;
  const by = tipY - footY;
  const area = Math.abs(ax * by - ay * bx);
  if (!(area >= MIN_DESIGN_AREA) || !(area * scale * scale >= MIN_DESIGN_PX2)) {
    return false;
  }
  ctx.save();
  ctx.clip();
  // Canonical px (x, y) -> foot + x / w (clew - foot) + (1 - y / h) (tip - foot).
  ctx.transform(ax / SAIL_W, ay / SAIL_W, -bx / SAIL_H, -by / SAIL_H, tipX, tipY);
  paintDesignLayers(ctx, designLayers(design), SAIL_W, SAIL_H);
  ctx.restore();
  return true;
}

/** Kite bays of a canopy drawn from `segments` samples with struts on `struts` (sample indices). */
export function canopyBays(segments: number, struts: readonly number[]): KiteBays {
  return [0, ...struts, segments].map((i) => i / segments);
}

/**
 * Canopy point at design (u, v) from the projected canopy `pts` (leading edge
 * from the left wingtip, sample 0, to the right one, sample n; then the
 * trailing edge the same way): u 0 = the rider's right wingtip .. 1 = his
 * left, v 0 = leading .. 1 = trailing edge. Past the ends the outer panels
 * carry on straight.
 */
function canopyAt(pts: Float32Array, n: number, u: number, v: number, out: Pt): Pt {
  const te = 2 * (n + 1);
  const s = (1 - u) * n;
  const i = s < 0 ? 0 : s > n - 1 ? n - 1 : Math.floor(s);
  const a = s - i;
  const k = 2 * i;
  const lx = pts[k] + (pts[k + 2] - pts[k]) * a;
  const ly = pts[k + 1] + (pts[k + 3] - pts[k + 1]) * a;
  const tx = pts[te + k] + (pts[te + k + 2] - pts[te + k]) * a;
  const ty = pts[te + k + 1] + (pts[te + k + 3] - pts[te + k + 1]) * a;
  out.x = lx + (tx - lx) * v;
  out.y = ly + (ty - ly) * v;
  return out;
}

/** Traces a design polygon (canonical px) onto the canopy, its edges following the canopy's curve panel by panel. */
function canopyPolygon(ctx: CanvasRenderingContext2D, pts: Float32Array, n: number, poly: readonly number[]): void {
  ctx.beginPath();
  const count = poly.length >> 1;
  let first = true;
  for (let k = 0; k < count; k++) {
    const k1 = k + 1 < count ? k + 1 : 0;
    const u0 = poly[2 * k] / KITE_W;
    const v0 = 1 - poly[2 * k + 1] / KITE_H;
    const u1 = poly[2 * k1] / KITE_W;
    const v1 = 1 - poly[2 * k1 + 1] / KITE_H;
    const steps = Math.min(64, Math.max(1, Math.ceil(Math.abs(u1 - u0) * n * 2)));
    for (let s = 0; s < steps; s++) {
      const t = s / steps;
      canopyAt(pts, n, u0 + (u1 - u0) * t, v0 + (v1 - v0) * t, P);
      if (first) {
        ctx.moveTo(P.x, P.y);
        first = false;
      } else {
        ctx.lineTo(P.x, P.y);
      }
    }
  }
  ctx.closePath();
}

/**
 * A span-wise gradient over a region of the canopy: the region traced on the
 * canopy, then filled through a frame whose x runs from the right wingtip to
 * the left one and whose y runs down the chord. All chord lines of the
 * projected canopy are parallel, so the colour is the same all along each of
 * them, as on the cloth. Seen edge-on, the flat stand-in colour.
 */
function canopyGradient(ctx: CanvasRenderingContext2D, pts: Float32Array, n: number, layer: GradLayer): void {
  canopyPolygon(ctx, pts, n, layer.pts ?? KITE_ALL);
  const te = 2 * (n + 1);
  // u = 0: the right wingtip (sample n) on the leading edge; the chord: the middle sample's.
  const ox = pts[2 * n];
  const oy = pts[2 * n + 1];
  const xx = (pts[0] - ox) / KITE_W;
  const xy = (pts[1] - oy) / KITE_W;
  const cx = pts[te + n] - pts[n];
  const cy = pts[te + n + 1] - pts[n + 1];
  const yx = -cx / KITE_H;
  const yy = -cy / KITE_H;
  const area = Math.abs(xx * yy - xy * yx) * KITE_W * KITE_H;
  if (!(area >= MIN_DESIGN_AREA)) {
    ctx.fillStyle = layer.color;
    ctx.fill();
    return;
  }
  ctx.save();
  // px (0, h) = the right wingtip's leading edge, so px (0, 0) is a chord behind it.
  ctx.transform(xx, xy, yx, yy, ox + cx, oy + cy);
  ctx.fillStyle = layerGradient(ctx, layer);
  ctx.fill();
  ctx.restore();
}

/** Round dots (canonical px: centre and half axes) on the canopy: each an ellipse through the canopy's local stretch. */
function canopyDots(ctx: CanvasRenderingContext2D, pts: Float32Array, n: number, dots: readonly number[]): void {
  ctx.beginPath();
  const du = 1 / KITE_W;
  const dv = 1 / KITE_H;
  for (let i = 0; i + 5 < dots.length; i += 6) {
    const u = dots[i] / KITE_W;
    const v = 1 - dots[i + 1] / KITE_H;
    canopyAt(pts, n, u, v, P);
    canopyAt(pts, n, u + du, v, Q); // one px along x
    canopyAt(pts, n, u, v - dv, R); // one px along y (down the canvas: toward the leading edge)
    const jxx = Q.x - P.x;
    const jxy = Q.y - P.y;
    const jyx = R.x - P.x;
    const jyy = R.y - P.y;
    const ax = dots[i + 2];
    const ay = dots[i + 3];
    const bx = dots[i + 4];
    const by = dots[i + 5];
    traceEllipse(ctx, P.x, P.y, jxx * ax + jyx * ay, jxy * ax + jyy * ay, jxx * bx + jyx * by, jxy * bx + jyy * by);
  }
  ctx.fill();
}

/**
 * Paints a kite design over the projected canopy `pts` (see canopyAt) from
 * `n` + 1 samples; the caller has clipped to the canopy's outline and filled
 * its base colour. `bays` (canopyBays) puts wingtip panels and panel blocks
 * on the canopy's own struts. `scale` is screen px per sprite unit. Returns
 * false when the kite is too small on screen to show it. Leaves the current
 * path traced over: trace the outline again after.
 */
export function drawCanopyDesign(ctx: CanvasRenderingContext2D, design: BoardDesign, pts: Float32Array, n: number, bays: KiteBays, scale: number): boolean {
  // Projected area spanned by the wingtips and the middle chord: a canopy seen edge-on shows no design.
  const te = 2 * (n + 1);
  const sx = pts[0] - pts[2 * n];
  const sy = pts[1] - pts[2 * n + 1];
  const cx = pts[te + n] - pts[n];
  const cy = pts[te + n + 1] - pts[n + 1];
  const area = Math.abs(sx * cy - sy * cx);
  if (!(area >= MIN_DESIGN_AREA) || !(area * scale * scale >= MIN_DESIGN_PX2)) {
    return false;
  }
  for (const layer of designLayers(design, bays)) {
    if (layer.kind === 'grad') {
      canopyGradient(ctx, pts, n, layer);
    } else if (layer.kind === 'dots') {
      ctx.fillStyle = layer.color;
      canopyDots(ctx, pts, n, layer.dots);
    } else {
      ctx.fillStyle = layer.color;
      canopyPolygon(ctx, pts, n, layer.pts);
      ctx.fill();
    }
  }
  return true;
}
