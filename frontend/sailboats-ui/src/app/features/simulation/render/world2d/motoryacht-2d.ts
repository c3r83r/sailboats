// Top-down 2D drawing of the luxury motor yacht (sprite frame as in
// vessels-2d: +x bow, +y starboard, SPRITE_UNITS_PER_WORLD_UNIT units per world
// unit, at the catalogue length and beam): a sleek white hull, the hardtop with
// its dark wraparound windshield and radar arch, sunpads on the foredeck, the
// teak cockpit and swim platform. Under way its twin props churn a broad white
// wake astern, growing with the throttle and the speed (up to 13.5 units/s,
// 100 km/h); on the plane spray flies off the chines; astern the wash is thrown
// forward under the transom. No rig, no heel shear. Pure canvas helpers.
//
// Import cycle: vessels-2d imports this module and this module its water
// primitives. Nothing here may touch a vessels-2d binding at load time: every
// size that depends on one is worked out when the renderer (or the light
// table) is first made, at draw time.

import { clamp } from '../../shared/sim-math';
import { VESSELS } from '../../vessels/vessel-catalog';
import { roundRectPath } from '../sim-render-utils';
import {
  NavLightMount2D,
  SPRAY,
  SPRITE_UNITS_PER_WORLD_UNIT,
  VesselFrame2D,
  WATER_TINT,
  disc,
  drawPlayerMark,
  drawRipple,
  drawSpray,
  drawSwimmer,
  lieSide,
  line,
} from './vessels-2d';

const TAU = Math.PI * 2;
/** Top speed (units/s) at which the wake and the spray are at their fullest. */
const TOP_SPEED = 13.5;
const HULL_WHITE = '#f7f8f9';
const HULL_EDGE = 'rgba(52, 62, 74, 0.9)';
const ANTIFOUL = '#26303a';
const GLASS = '#151e27';
const HARDTOP = '#eef1f3';
const TEAK = '#b78a57';
const TEAK_SEAM = 'rgba(70, 44, 18, 0.35)';
const CUSHION = '#efe5cf';
const STEEL = 'rgba(196, 204, 212, 0.9)';
const ARCH = '#3a424b';
const HELM_SUIT = '#1c2632';
const HELM_HEAD = '#d6a47a';

/** The yacht's outline and deck layout (sprite units). */
interface YachtGeom {
  hl: number;
  hb: number;
  stern: number;
  platform: number;
  /** Hardtop: aft and forward ends, half width. */
  topAft: number;
  topFwd: number;
  topHw: number;
  archX: number;
}

function yachtGeom(): YachtGeom {
  const su = SPRITE_UNITS_PER_WORLD_UNIT;
  const spec = VESSELS.motoryacht;
  const hl = (spec.length * su) / 2;
  const hb = (spec.beam * su) / 2;
  return {
    hl,
    hb,
    stern: -hl * 0.974,
    platform: -hl * 1.05,
    topAft: -hl * 0.43,
    topFwd: hl * 0.25,
    topHw: hb * 0.83,
    archX: -hl * 0.3,
  };
}

function finiteOr(v: number, fallback: number): number {
  return Number.isFinite(v) ? v : fallback;
}

/** Draws the motor yacht in its local sprite frame; outlines cached, allocation-free per frame. */
export class MotorYacht2D {
  private readonly g = yachtGeom();
  private hull: Path2D | null = null;
  private deck: Path2D | null = null;
  private top: Path2D | null = null;

  draw(ctx: CanvasRenderingContext2D, f: VesselFrame2D): void {
    const g = this.g;
    const hull = (this.hull ??= yachtHullPath(g, 1, 1));
    if (f.capsized && !f.sunk) {
      this.drawCapsized(ctx, f, hull);
      return;
    }
    const running = !f.sunk && !f.sailsDown;
    const lever = running ? clamp(finiteOr(f.throttle, 0), -1, 1) : 0;
    const ahead = Math.max(0, lever);
    const speed = running ? Math.max(0, finiteOr(f.speed, 0)) : 0;
    const fast = clamp(speed / TOP_SPEED, 0, 1);
    const rudder = running ? clamp(finiteOr(f.rudder, 0), -1, 1) : 0;
    // Under the hull: the wake and prop wash astern (or thrown forward going astern), spray, the bow wave.
    // With the lever astern a wake trails only while she still carries real way ahead (braking).
    if (running && (ahead > 0.03 || (fast > 0.04 && (lever >= 0 || speed > 3)))) {
      this.wake(ctx, f, ahead, fast, rudder);
    }
    if (lever < -0.03) {
      this.asternWash(ctx, f, -lever);
    }
    if (running && f.planing) {
      drawSpray(ctx, g.hl * 0.32, g.hb * 0.92, 9 + 9 * fast, rudder >= 0 ? 1 : -1, f.phase, 0.45 + 0.45 * fast);
    }
    if (running && speed > 0.4 && (lever >= 0 || speed > 3)) {
      this.bowWave(ctx, f, clamp(speed / 4, 0, 1) * (f.planing ? 0.55 : 1));
    }
    this.drawHull(ctx, f, hull);
    if (f.sunk) {
      ctx.fillStyle = WATER_TINT;
      ctx.fill(hull);
    }
    if (f.isPlayer) {
      drawPlayerMark(ctx, g.hl * 0.82, 1.6);
    }
  }

  // Hull, deck, cockpit and the superstructure; the helmsman under the sunroof.
  private drawHull(ctx: CanvasRenderingContext2D, f: VesselFrame2D, hull: Path2D): void {
    const g = this.g;
    const { hl, hb } = g;
    const deck = (this.deck ??= yachtHullPath(g, 0.965, 0.88));
    ctx.fillStyle = HULL_WHITE;
    ctx.fill(hull);
    ctx.strokeStyle = HULL_EDGE;
    ctx.lineWidth = 0.8;
    ctx.stroke(hull);
    // A stripe of the boat's colour along the sheer.
    ctx.strokeStyle = f.color.flag;
    ctx.lineWidth = 0.55;
    ctx.stroke(deck);
    // Dark hull-side windows of the cabins below, at the sheer amidships.
    ctx.save();
    ctx.lineCap = 'round';
    ctx.strokeStyle = GLASS;
    ctx.lineWidth = 1.1;
    for (const s of [-1, 1]) {
      line(ctx, -hl * 0.1, s * hb * 0.975, hl * 0.17, s * hb * 0.96);
      line(ctx, hl * 0.23, s * hb * 0.93, hl * 0.38, s * hb * 0.85);
    }
    ctx.restore();
    this.drawCockpit(ctx, g);
    this.drawForedeck(ctx, f, g);
    this.drawSuperstructure(ctx, f, g);
  }

  // Swim platform and the teak cockpit aft: a sofa round the table.
  private drawCockpit(ctx: CanvasRenderingContext2D, g: YachtGeom): void {
    const { hl, hb } = g;
    // Swim platform, its planks across.
    const pw = hb * 0.85;
    ctx.fillStyle = TEAK;
    roundRectPath(ctx, g.platform, -pw, g.stern - g.platform + 0.6, 2 * pw, 0.8);
    ctx.fill();
    ctx.save();
    ctx.clip();
    ctx.strokeStyle = TEAK_SEAM;
    ctx.lineWidth = 0.3;
    for (let x = g.platform + 1.2; x < g.stern; x += 1.2) {
      line(ctx, x, -pw, x, pw);
    }
    ctx.restore();
    // Cockpit sole.
    const x0 = -hl * 0.9;
    const x1 = g.topAft + 0.5;
    const w = hb * 0.84;
    ctx.fillStyle = TEAK;
    roundRectPath(ctx, x0, -w, x1 - x0, 2 * w, 2.2);
    ctx.fill();
    ctx.save();
    ctx.clip();
    ctx.strokeStyle = TEAK_SEAM;
    ctx.lineWidth = 0.3;
    for (let y = -w + 1.6; y < w; y += 1.8) {
      line(ctx, x0, y, x1, y);
    }
    ctx.restore();
    // U-shaped sofa along the transom and down both sides, the table in it.
    ctx.save();
    ctx.lineJoin = 'round';
    ctx.strokeStyle = CUSHION;
    ctx.lineWidth = 2.8;
    ctx.beginPath();
    ctx.moveTo(x0 + (x1 - x0) * 0.62, -w + 2);
    ctx.lineTo(x0 + 2, -w + 2);
    ctx.lineTo(x0 + 2, w - 2);
    ctx.lineTo(x0 + (x1 - x0) * 0.62, w - 2);
    ctx.stroke();
    ctx.restore();
    ctx.fillStyle = '#5e3c1f';
    ctx.beginPath();
    ctx.ellipse(x0 + (x1 - x0) * 0.42, 0, (x1 - x0) * 0.16, w * 0.32, 0, 0, TAU);
    ctx.fill();
  }

  // Foredeck: a sundeck of two cushions piped in the boat's colour, a hatch, the windlass, low rails.
  private drawForedeck(ctx: CanvasRenderingContext2D, f: VesselFrame2D, g: YachtGeom): void {
    const { hl, hb } = g;
    ctx.fillStyle = CUSHION;
    ctx.strokeStyle = f.color.flag;
    ctx.lineWidth = 0.45;
    for (const s of [-1, 1]) {
      roundRectPath(ctx, hl * 0.33, s > 0 ? hb * 0.06 : -hb * 0.62, hl * 0.3, hb * 0.56, 1.6);
      ctx.fill();
      ctx.stroke();
    }
    ctx.fillStyle = '#3a424b';
    roundRectPath(ctx, hl * 0.68, -hb * 0.13, hl * 0.06, hb * 0.26, 0.5);
    ctx.fill();
    disc(ctx, hl * 0.88, 0, 0.75); // the windlass
    ctx.save();
    ctx.lineCap = 'round';
    ctx.strokeStyle = STEEL;
    ctx.lineWidth = 0.35;
    for (const s of [-1, 1]) {
      ctx.beginPath();
      ctx.moveTo(hl * 0.18, s * hb * 0.84);
      ctx.quadraticCurveTo(hl * 0.62, s * hb * 0.72, hl * 0.93, s * hb * 0.1);
      ctx.stroke();
    }
    ctx.restore();
  }

  // Hardtop with the dark wraparound windshield and side windows, the radar
  // arch with its dome, a glass sunroof over the helm with the helmsman under it.
  private drawSuperstructure(ctx: CanvasRenderingContext2D, f: VesselFrame2D, g: YachtGeom): void {
    const { hl, topAft, topFwd, topHw: w } = g;
    const top = (this.top ??= hardtopPath(g));
    ctx.fillStyle = HARDTOP;
    ctx.fill(top);
    ctx.strokeStyle = 'rgba(90, 102, 114, 0.7)';
    ctx.lineWidth = 0.5;
    ctx.stroke(top);
    ctx.save();
    ctx.lineCap = 'round';
    // Windshield, round the front of the hardtop.
    ctx.strokeStyle = GLASS;
    ctx.lineWidth = 3.4;
    ctx.beginPath();
    ctx.moveTo(topFwd - hl * 0.13, -w * 0.95);
    ctx.quadraticCurveTo(topFwd - hl * 0.035, -w * 0.95, topFwd - 0.8, -w * 0.45);
    ctx.quadraticCurveTo(topFwd + hl * 0.022, 0, topFwd - 0.8, w * 0.45);
    ctx.quadraticCurveTo(topFwd - hl * 0.035, w * 0.95, topFwd - hl * 0.13, w * 0.95);
    ctx.stroke();
    ctx.strokeStyle = 'rgba(190, 220, 240, 0.35)';
    ctx.lineWidth = 0.4;
    ctx.stroke();
    // Side windows.
    ctx.strokeStyle = GLASS;
    ctx.lineWidth = 1.2;
    for (const s of [-1, 1]) {
      line(ctx, topAft + 4, s * (w - 0.9), topFwd - hl * 0.16, s * (w - 0.9));
    }
    ctx.restore();
    // Glass sunroof over the helm; the helmsman seated to starboard under it.
    const rx0 = -hl * 0.12;
    const rx1 = hl * 0.06;
    ctx.fillStyle = 'rgba(24, 34, 44, 0.8)';
    roundRectPath(ctx, rx0, -w * 0.42, rx1 - rx0, w * 0.84, 1.4);
    ctx.fill();
    if (!f.sunk) {
      ctx.save();
      ctx.globalAlpha = 0.85;
      ctx.fillStyle = HELM_SUIT;
      ctx.beginPath();
      ctx.ellipse((rx0 + rx1) / 2, w * 0.2, 1.0, 1.8, 0, 0, TAU);
      ctx.fill();
      ctx.fillStyle = HELM_HEAD;
      disc(ctx, (rx0 + rx1) / 2 + 0.3, w * 0.2, 0.9);
      ctx.restore();
    }
    // Radar arch across the hardtop, the dome and two whip antennas on it.
    ctx.save();
    ctx.lineCap = 'round';
    ctx.strokeStyle = ARCH;
    ctx.lineWidth = 2.2;
    line(ctx, g.archX, -w, g.archX, w);
    ctx.lineWidth = 0.35;
    line(ctx, g.archX, -w * 0.5, g.archX - 4.5, -w * 0.62);
    line(ctx, g.archX, w * 0.5, g.archX - 4.5, w * 0.62);
    ctx.restore();
    ctx.fillStyle = '#f4f6f7';
    disc(ctx, g.archX, 0, 2.2);
    ctx.strokeStyle = 'rgba(70, 80, 90, 0.7)';
    ctx.lineWidth = 0.35;
    ctx.stroke();
  }

  /**
   * The wake astern: a broad carpet of white water from the transom, longer
   * and wider with the speed, and the twin props' churned foam, swung to the
   * side the rudders throw it.
   */
  private wake(ctx: CanvasRenderingContext2D, f: VesselFrame2D, ahead: number, fast: number, rudder: number): void {
    const g = this.g;
    const drive = Math.max(ahead, fast);
    const len = (10 + 100 * Math.max(ahead * 0.7, fast)) * (0.3 + 0.7 * Math.max(fast, ahead * 0.4));
    const half0 = g.hb * 0.75;
    const half1 = g.hb * (0.9 + 1.8 * fast);
    const x0 = g.stern - 0.5;
    const swing = rudder * 0.2 * len;
    ctx.save();
    ctx.fillStyle = SPRAY;
    ctx.globalAlpha = 0.16 + 0.24 * drive;
    ctx.beginPath();
    ctx.moveTo(x0, -half0);
    ctx.quadraticCurveTo(x0 - len * 0.5, swing * 0.4 - half1, x0 - len, swing - half1 * 0.6);
    ctx.lineTo(x0 - len, swing + half1 * 0.6);
    ctx.quadraticCurveTo(x0 - len * 0.5, swing * 0.4 + half1, x0, half0);
    ctx.closePath();
    ctx.fill();
    const drift = (f.phase * (2 + 3 * drive)) % 1;
    for (const s of [-1, 1]) {
      for (let i = 0; i < 7; i++) {
        const u = (i + (drift < 0 ? drift + 1 : drift)) / 7; // foam drifts aft
        const x = x0 - u * len;
        const y = s * g.hb * 0.35 * (1 - u * 0.4) + swing * u * u + Math.sin(f.phase * 8 + i * 1.9 + s) * 0.8 * u;
        const r = 1 + 3 * u * (0.4 + drive);
        ctx.globalAlpha = (0.5 + 0.35 * ahead) * (1 - u);
        ctx.beginPath();
        ctx.ellipse(x, y, r * 1.4, r, 0, 0, TAU);
        ctx.fill();
      }
    }
    ctx.restore();
  }

  /** Going astern the props throw their wash forward, boiling up along both quarters. */
  private asternWash(ctx: CanvasRenderingContext2D, f: VesselFrame2D, astern: number): void {
    const g = this.g;
    const drift = (f.phase * (1.5 + 2.5 * astern)) % 1;
    ctx.save();
    ctx.fillStyle = SPRAY;
    for (const s of [-1, 1]) {
      for (let i = 0; i < 6; i++) {
        const u = (i + (drift < 0 ? drift + 1 : drift)) / 6;
        const x = g.stern + 1.5 + u * (6 + 16 * astern);
        const y = s * (g.hb * 0.45 + u * (3 + 7 * astern));
        const r = 0.9 + 2.2 * u * (0.5 + astern);
        ctx.globalAlpha = (0.5 + 0.3 * astern) * (1 - 0.7 * u);
        ctx.beginPath();
        ctx.ellipse(x, y, r * 1.3, r, 0, 0, TAU);
        ctx.fill();
      }
    }
    ctx.restore();
  }

  /** The bow wave: two foam arms peeling off the stem, `k` 0..1. */
  private bowWave(ctx: CanvasRenderingContext2D, f: VesselFrame2D, k: number): void {
    const g = this.g;
    const len = g.hl * (0.3 + 0.35 * k);
    const out = g.hb * (1.1 + 0.8 * k);
    ctx.save();
    ctx.lineCap = 'round';
    ctx.strokeStyle = SPRAY;
    ctx.globalAlpha = 0.3 + 0.45 * k;
    ctx.lineWidth = 0.6 + 0.8 * k;
    for (const s of [-1, 1]) {
      ctx.beginPath();
      ctx.moveTo(g.hl - 1, 0);
      ctx.quadraticCurveTo(g.hl - len * 0.35, s * (g.hb * 0.55 + Math.sin(f.phase * 6 + s) * 0.3), g.hl - len, s * out);
      ctx.stroke();
    }
    ctx.restore();
  }

  /** Rolled over: the hull on its side showing its dark bottom, the crew in the water beside it. */
  private drawCapsized(ctx: CanvasRenderingContext2D, f: VesselFrame2D, hull: Path2D): void {
    const g = this.g;
    const s = lieSide(f);
    drawRipple(ctx, 0, -s * g.hb * 0.3, g.hl * 1.1, g.hb * 1.4, f.phase);
    ctx.save();
    ctx.translate(0, -s * g.hb * 0.22);
    ctx.scale(1, 0.62);
    ctx.fillStyle = HULL_WHITE;
    ctx.fill(hull);
    ctx.strokeStyle = HULL_EDGE;
    ctx.lineWidth = 1;
    ctx.stroke(hull);
    ctx.restore();
    ctx.save();
    ctx.translate(0, -s * g.hb * 0.5);
    ctx.scale(1, 0.3);
    ctx.fillStyle = ANTIFOUL;
    ctx.fill(hull);
    ctx.restore();
    drawSwimmer(ctx, -g.hl * 0.1, s * (g.hb + 3), f.phase);
    if (f.isPlayer) {
      drawPlayerMark(ctx, g.hl * 0.82, 1.6);
    }
  }
}

/** The hull outline (kx / ky < 1: the deck inside the sheer): a fine bow, beamiest aft of amidships, a wide transom. */
function yachtHullPath(g: YachtGeom, kx: number, ky: number): Path2D {
  const p = new Path2D();
  const hl = g.hl * kx;
  const hb = g.hb * ky;
  const stern = g.stern * kx;
  p.moveTo(hl, 0);
  p.bezierCurveTo(hl * 0.78, -hb * 0.42, hl * 0.42, -hb * 0.95, hl * 0.05, -hb);
  p.lineTo(stern + hl * 0.06, -hb);
  p.quadraticCurveTo(stern, -hb, stern, -hb * 0.88);
  p.lineTo(stern, hb * 0.88);
  p.quadraticCurveTo(stern, hb, stern + hl * 0.06, hb);
  p.lineTo(hl * 0.05, hb);
  p.bezierCurveTo(hl * 0.42, hb * 0.95, hl * 0.78, hb * 0.42, hl, 0);
  p.closePath();
  return p;
}

/** The hardtop: square aft, its front rounded into the windshield. */
function hardtopPath(g: YachtGeom): Path2D {
  const p = new Path2D();
  const x0 = g.topAft;
  const x1 = g.topFwd;
  const w = g.topHw;
  const hl = g.hl;
  p.moveTo(x1, -w * 0.45);
  p.quadraticCurveTo(x1 - hl * 0.04, -w, x1 - hl * 0.14, -w);
  p.lineTo(x0 + 3, -w);
  p.quadraticCurveTo(x0, -w, x0, -w + 3);
  p.lineTo(x0, w - 3);
  p.quadraticCurveTo(x0, w, x0 + 3, w);
  p.lineTo(x1 - hl * 0.14, w);
  p.quadraticCurveTo(x1 - hl * 0.04, w, x1, w * 0.45);
  p.quadraticCurveTo(x1 + hl * 0.03, 0, x1, -w * 0.45);
  p.closePath();
  return p;
}

// ---- night lights ----------------------------------------------------------------

const CABIN_RGB = '255, 206, 140';
const UNDERWATER_RGB = '110, 220, 255';

let navMount: NavLightMount2D | null = null;

/**
 * The motor yacht's navigation lights (sprite frame), or null for any other
 * vessel: sidelights on the hull sides ahead of the windshield, the stern
 * light on the transom and the masthead light on the radar arch, which burns
 * whenever it is under way (a power-driven vessel); its cabin windows and
 * cockpit glow at night and underwater lights light the sea at the transom.
 * Built on first use.
 */
export function motorYachtNavMount2D(id: string): NavLightMount2D | null {
  if (id !== 'motoryacht') {
    return null;
  }
  if (!navMount) {
    const g = yachtGeom();
    navMount = {
      sideX: g.hl * 0.36,
      sideY: g.hb * 0.86,
      sternX: g.stern + 1,
      mastX: g.archX,
      powered: true,
      glows: [
        { x: g.hl * 0.03, y: -g.hb, r: 5, rgb: CABIN_RGB },
        { x: g.hl * 0.03, y: g.hb, r: 5, rgb: CABIN_RGB },
        { x: g.hl * 0.3, y: -g.hb * 0.9, r: 4, rgb: CABIN_RGB },
        { x: g.hl * 0.3, y: g.hb * 0.9, r: 4, rgb: CABIN_RGB },
        { x: -g.hl * 0.05, y: 0, r: 6, rgb: CABIN_RGB },
        { x: -g.hl * 0.66, y: 0, r: 7, rgb: CABIN_RGB },
        { x: g.stern - 3, y: -g.hb * 0.45, r: 8, rgb: UNDERWATER_RGB },
        { x: g.stern - 3, y: g.hb * 0.45, r: 8, rgb: UNDERWATER_RGB },
      ],
    };
  }
  return navMount;
}
