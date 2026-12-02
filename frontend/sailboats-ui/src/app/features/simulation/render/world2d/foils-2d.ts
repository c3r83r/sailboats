// The foiling craft from above (server: Foils): the foil seen through the water
// under a craft flying on it, the wingfoil's hand-held wing, and the Moth.
// Sprite frame: +x bow, +y starboard, sprite units (30 per world unit, so 6 per
// metre). The other foils are drawn by their siblings' drawers (windsurf,
// kite, the multihulls), lifted toward the sun by the view while they fly.
import { VesselClass } from '../../../../store/simulation/simulation.models';
import { clamp } from '../../shared/sim-math';
import { VESSELS } from '../../vessels/vessel-catalog';
import {
  DINGHY_SAILS,
  JibGeom,
  MainGeom,
  RIG_SHEAR,
  RIDER_SUIT,
  RigPose2D,
  VesselFrame2D,
  WHITE_SAILS,
  disc,
  drawFlag,
  drawJibSail,
  drawMainSail,
  drawMastStep,
  drawPlayerMark,
  drawRider,
  drawSailOnWater,
  drawSwimmer,
  halfBeam,
  halfLength,
  lieSide,
  line,
} from './vessels-2d';

/**
 * Sprite units per metre: SPRITE_UNITS_PER_WORLD_UNIT (30) over 5 m a world
 * unit (a literal: vessels-2d imports this module, so nothing of it is read at load).
 */
const PER_M = 6;
const FOIL_INK = 'rgba(12, 20, 28, 0.5)';
const STRUT_INK = 'rgba(16, 22, 28, 0.72)';

/** A foil from above, metres: wings (x, y, span, chord), where the struts leave the hull, the fuselage (x fore, x aft). */
interface Foil2D {
  wings: readonly (readonly [number, number, number, number])[];
  struts: readonly (readonly [number, number])[];
  fuse?: readonly [number, number];
}

const FOILS_2D: Readonly<Partial<Record<VesselClass, Foil2D>>> = {
  windfoil: { wings: [[0.1, 0, 0.9, 0.16], [-0.9, 0, 0.42, 0.09]], struts: [[-0.3, 0]], fuse: [0.25, -0.95] },
  kitefoil: { wings: [[0.15, 0, 0.8, 0.13], [-0.8, 0, 0.38, 0.08]], struts: [[-0.15, 0]], fuse: [0.3, -0.85] },
  wingfoil: { wings: [[0.15, 0, 1.1, 0.2], [-0.75, 0, 0.45, 0.1]], struts: [[-0.2, 0]], fuse: [0.3, -0.8] },
  moth: { wings: [[0.25, 0, 1.0, 0.12], [-1.95, 0, 0.7, 0.08]], struts: [[0.25, 0], [-1.95, 0]] },
  foilcat: {
    wings: [[0.6, 0.75, 0.9, 0.16], [0.6, -0.75, 0.9, 0.16], [-2.6, 1.0, 0.62, 0.1], [-2.6, -1.0, 0.62, 0.1]],
    struts: [[0.6, 1.0], [0.6, -1.0], [-2.6, 1.0], [-2.6, -1.0]],
  },
  foiltri: {
    wings: [[-14.5, 0, 2.6, 0.4], [0.5, 8.6, 3.4, 0.55], [0.5, -8.6, 3.4, 0.55], [-11, 10, 1.8, 0.3], [-11, -10, 1.8, 0.3]],
    struts: [[-14.5, 0], [0.5, 10], [0.5, -10], [-11, 10], [-11, -10]],
  },
};

/**
 * The foil of a flying craft seen through the water, in its sprite frame at
 * the water: dark wings where the hull's shadow falls, and the struts rising
 * from them toward the hull lifted (`liftX`, `liftY`, sprite units) above.
 */
export function drawFoilUnder2D(ctx: CanvasRenderingContext2D, vessel: VesselClass, liftX: number, liftY: number): void {
  const foil = FOILS_2D[vessel];
  if (!foil) {
    return;
  }
  ctx.save();
  ctx.fillStyle = FOIL_INK;
  ctx.strokeStyle = FOIL_INK;
  ctx.lineCap = 'round';
  for (const [x, y, span, chord] of foil.wings) {
    ctx.beginPath();
    ctx.ellipse(x * PER_M, y * PER_M, Math.max(0.35, (chord * PER_M) / 2), (span * PER_M) / 2, 0, 0, Math.PI * 2);
    ctx.fill();
  }
  if (foil.fuse) {
    ctx.lineWidth = 0.5;
    line(ctx, foil.fuse[0] * PER_M, 0, foil.fuse[1] * PER_M, 0);
  }
  ctx.strokeStyle = STRUT_INK;
  ctx.lineWidth = vessel === 'foiltri' ? 1.2 : 0.55;
  for (const [x, y] of foil.struts) {
    line(ctx, x * PER_M, y * PER_M, x * PER_M + liftX, y * PER_M + liftY);
  }
  ctx.restore();
}

// ---- the wingfoil's wing ------------------------------------------------------------------

/** Half span and root chord (in mast lengths of the windsurf rig the pose is built for), the sweep of the tips. */
const WING_HALF = 0.3;
const WING_ROOT = 0.32;
const WING_SWEEP = 0.1;

/**
 * The hand-held wing from above, held where a windsurfer holds the boom: its
 * leading edge along the (projected) mast of the rig pose, the canopy aft along
 * the boom; upright it shows edge-on, laid over or dropped it shows its full
 * size. The leading edge and the strut in the rider's colour.
 */
export function drawWing2D(
  ctx: CanvasRenderingContext2D,
  r: RigPose2D,
  mastLen: number,
  colour: string,
  pumping: boolean,
  phase: number,
  sizeM2 = 5,
): void {
  // Its size (3..7 m2): span and chord with the square root of the area.
  const k = Math.sqrt(clamp(Number.isFinite(sizeM2) ? sizeM2 : 5, 3, 7) / 5);
  // Span axis: the rig's mast as it projects (its full length when the rig lies flat).
  const ux = (r.tipX - r.footX) * WING_HALF * k;
  const uy = (r.tipY - r.footY) * WING_HALF * k;
  const cx = r.boomX + (r.tipX - r.footX) * 0.04;
  const cy = r.boomY + (r.tipY - r.footY) * 0.04;
  const pump = pumping ? 1 + 0.12 * Math.sin(phase * 14) : 1;
  const chord = mastLen * WING_ROOT * pump * k;
  const sweep = mastLen * WING_SWEEP * k;
  const n = 8;
  ctx.save();
  ctx.beginPath();
  for (let i = 0; i <= n; i++) {
    const s = -1 + (2 * i) / n;
    const x = cx + ux * s + r.bx * sweep * s * s;
    const y = cy + uy * s + r.by * sweep * s * s;
    if (i === 0) {
      ctx.moveTo(x, y);
    } else {
      ctx.lineTo(x, y);
    }
  }
  for (let i = n; i >= 0; i--) {
    const s = -1 + (2 * i) / n;
    const c = chord * Math.sqrt(Math.max(0.03, 1 - s * s));
    ctx.lineTo(cx + ux * s + r.bx * (sweep * s * s + c), cy + uy * s + r.by * (sweep * s * s + c));
  }
  ctx.closePath();
  ctx.fillStyle = 'rgba(246, 248, 245, 0.88)';
  ctx.fill();
  ctx.strokeStyle = 'rgba(90, 104, 118, 0.55)';
  ctx.lineWidth = 0.4;
  ctx.stroke();
  // The inflated leading edge and the strut with its handles.
  ctx.strokeStyle = colour;
  ctx.lineCap = 'round';
  ctx.lineWidth = 1.1;
  ctx.beginPath();
  for (let i = 0; i <= n; i++) {
    const s = -1 + (2 * i) / n;
    const x = cx + ux * s + r.bx * sweep * s * s;
    const y = cy + uy * s + r.by * sweep * s * s;
    if (i === 0) {
      ctx.moveTo(x, y);
    } else {
      ctx.lineTo(x, y);
    }
  }
  ctx.stroke();
  ctx.lineWidth = 0.8;
  line(ctx, cx, cy, cx + r.bx * chord * 0.95, cy + r.by * chord * 0.95);
  ctx.restore();
}

// ---- the Moth -----------------------------------------------------------------------------

/**
 * The Moth from above: a dart of a hull hardly a hand wide, wing racks with
 * netting out to the full beam, the rudder gantry and the wand, a main and a
 * small jib, the sailor hiking from the windward rack. Built on first use.
 */
export class Moth2D {
  private readonly hl = halfLength(VESSELS.moth);
  private readonly rack = halfBeam(VESSELS.moth);
  private readonly hw = 0.2 * PER_M;
  private readonly mastX = this.hl * 0.18;
  private readonly main: MainGeom = { mastX: this.hl * 0.18, footBase: 4, footGain: 9 };
  private readonly jib: JibGeom = { tackX: this.hl * 0.86, luffBase: 1.5, luffGain: 3.5, mastX: this.hl * 0.18 };
  private hull: Path2D | null = null;

  draw(ctx: CanvasRenderingContext2D, f: VesselFrame2D): void {
    const hl = this.hl;
    const rack = this.rack;
    if (f.capsized && !f.sunk) {
      this.drawCapsized(ctx, f);
      return;
    }
    // Wing racks: tubes, a rail and the netting between, both sides.
    ctx.save();
    ctx.fillStyle = 'rgba(30, 38, 46, 0.55)';
    ctx.strokeStyle = '#b5bec7';
    ctx.lineWidth = 0.6;
    for (const s of [1, -1]) {
      ctx.beginPath();
      ctx.moveTo(hl * 0.2, s * this.hw);
      ctx.lineTo(hl * 0.08, s * rack);
      ctx.lineTo(-hl * 0.32, s * rack);
      ctx.lineTo(-hl * 0.4, s * this.hw);
      ctx.closePath();
      ctx.fill();
      ctx.stroke();
    }
    ctx.restore();
    // The hull: a narrow dart, dark with a red sheer line.
    const hull = (this.hull ??= this.hullPath());
    ctx.fillStyle = '#2d3742';
    ctx.fill(hull);
    ctx.strokeStyle = '#c8102e';
    ctx.lineWidth = 0.5;
    ctx.stroke(hull);
    // The wand ahead of the bow and the rudder gantry astern.
    ctx.strokeStyle = '#9aa4ae';
    ctx.lineWidth = 0.35;
    line(ctx, hl, 0, hl + 1.4, 0);
    ctx.lineWidth = 0.6;
    line(ctx, -hl, 0, -hl - 1.2, 0);
    if (f.isPlayer) {
      drawPlayerMark(ctx, hl * 0.6, 0.9);
    }
    // The sailor out on the windward rack, further out the harder the main is sheeted.
    const L = f.leewardSign < 0 ? -1 : 1;
    if (!f.sunk) {
      const out = 0.7 + 0.3 * clamp(f.main.sheet, 0, 1);
      ctx.save();
      ctx.strokeStyle = RIDER_SUIT;
      ctx.lineWidth = 0.5;
      line(ctx, -hl * 0.12, -L * rack * out, -hl * 0.3, -L * rack * 0.5);
      ctx.restore();
      drawRider(ctx, -hl * 0.12, -L * rack * out);
    }
    ctx.save();
    ctx.transform(1, 0, clamp(f.heel, -1, 1) * RIG_SHEAR, 1, 0, 0);
    drawJibSail(ctx, f.jib, f.speed, f.leewardSign, f.jibState, f.windAngleLocal, f.butterfly, f.phase, this.jib, DINGHY_SAILS);
    drawMainSail(ctx, f.main, f.speed, f.leewardSign, f.mainState, f.windAngleLocal, f.phase, this.main, DINGHY_SAILS);
    drawMastStep(ctx, this.mastX, 0.9);
    ctx.restore();
    drawFlag(ctx, f.windAngleLocal, f.color.flag, f.phase, this.mastX, 0.55);
  }

  /** Capsized: on its side, the rig flat on the water, the sailor beside it. */
  private drawCapsized(ctx: CanvasRenderingContext2D, f: VesselFrame2D): void {
    const s = lieSide(f);
    const hl = this.hl;
    const len = hl * 2.2;
    drawSailOnWater(ctx, this.mastX, s, this.mastX - 0.3, s * len * 0.95, this.mastX - 0.3, s * len * 0.95, this.mastX - 10, s * 2, WHITE_SAILS.trim);
    ctx.save();
    ctx.scale(1, 0.55);
    ctx.fillStyle = '#2d3742';
    ctx.fill((this.hull ??= this.hullPath()));
    ctx.restore();
    ctx.strokeStyle = '#b5bec7';
    ctx.lineWidth = 0.6;
    line(ctx, hl * 0.1, -s * this.rack, -hl * 0.3, -s * this.rack);
    ctx.fillStyle = '#1b1f25';
    disc(ctx, hl * 0.2, -s * 2.2, 0.6);
    drawSwimmer(ctx, -hl * 0.2, -s * (this.rack + 2), f.phase);
  }

  private hullPath(): Path2D {
    const hl = this.hl;
    const hw = this.hw;
    const p = new Path2D();
    p.moveTo(hl, 0);
    p.quadraticCurveTo(hl * 0.4, hw * 1.1, -hl * 0.2, hw);
    p.lineTo(-hl, hw * 0.7);
    p.lineTo(-hl, -hw * 0.7);
    p.lineTo(-hl * 0.2, -hw);
    p.quadraticCurveTo(hl * 0.4, -hw * 1.1, hl, 0);
    p.closePath();
    return p;
  }
}
