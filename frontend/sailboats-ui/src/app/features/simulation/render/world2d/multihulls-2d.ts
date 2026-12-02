// Top-down 2D drawings of the sailing multihulls: the beach catamaran, the
// cruising catamaran and the giant ocean-racing trimaran (sprite frame as in
// vessels-2d: +x bow, +y starboard, SPRITE_UNITS_PER_WORLD_UNIT units per world
// unit, at the catalogue length and beam). A multihull hardly heels: once the
// wind overpowers it, its windward hull (float) lifts clear of the water -
// drawn here with its shadow falling on the water beside it - and the leeward
// bow throws the spray. Capsized, the platform stands on its edge with the rig
// flat on the water. Pure canvas helpers (no Angular, no three.js).
//
// Import cycle: vessels-2d imports this module and this module its sail and
// water primitives. Nothing here may touch a vessels-2d binding at load time:
// every size and colour that depends on one is worked out when the renderer
// (or the light table) is first made, at draw time.

import { VesselClass } from '../../../../store/simulation/simulation.models';
import { DEG2RAD, clamp } from '../../shared/sim-math';
import { VESSELS, hullFlying } from '../../vessels/vessel-catalog';
import { roundRectPath } from '../sim-render-utils';
import {
  DINGHY_SAILS,
  HEEL_FULL_SCALE_DEG,
  JibGeom,
  MainGeom,
  NavLightMount2D,
  OutboardMount,
  RIG_SHEAR,
  SPAR_WOOD,
  SPRAY,
  SPRITE_UNITS_PER_WORLD_UNIT,
  SailPalette,
  VesselFrame2D,
  WATER_TINT,
  disc,
  drawFlag,
  drawBigSail,
  drawJibSail,
  drawMainSail,
  drawPlayerMark,
  drawPropWash,
  drawRider,
  drawRipple,
  drawRudderBlade,
  drawSailOnWater,
  drawSpray,
  drawSwimmer,
  lieSide,
  line,
  luffTrailAngle,
} from './vessels-2d';

const TAU = Math.PI * 2;
const HULL_WHITE = '#f6f7f6';
const HULL_EDGE = 'rgba(64, 76, 88, 0.85)';
/** An upturned hull's bottom (capsized), and the antifouling of the big ones. */
const HULL_BOTTOM = '#dfe4e8';
const ANTIFOUL = '#2b3440';
const TRAMPOLINE = '#262e36';
const MESH = 'rgba(150, 170, 186, 0.3)';
const BEAM_ALU = '#b7c0c7';
const CARBON = '#2f363f';
const TEAK = '#b98a55';
const TEAK_SEAM = 'rgba(70, 44, 18, 0.35)';
const CUSHION = '#efe6d2';
const GLASS = '#18222c';
const SALOON_ROOF = '#f3f5f4';
const HARDTOP = '#dde3e6';
const LAZY_BAG = '#22304a';
/** Shadow a lifted hull casts on the water. */
const LIFT_SHADOW = 'rgba(4, 18, 30, 0.26)';
/** Sail lifted hull rim catching the light. */
const LIFT_RIM = 'rgba(255, 255, 255, 0.75)';
/** The trimaran's black / grey membrane sails. */
const CARBON_SAILS: SailPalette = {
  trim: '#3a4049',
  luffMain: 'rgba(58, 64, 73, 0.95)',
  luffJib: 'rgba(58, 64, 73, 0.92)',
  stall: 'rgba(96, 84, 64, 0.95)',
  back: 'rgba(120, 60, 60, 0.95)',
  edge: 'rgba(16, 20, 26, 0.85)',
};
/** Metres per world unit (masts are given in metres). */
const M_PER_UNIT = 5;

/** Where the hulls, beams and rig of one multihull sit (sprite units). */
interface MultihullGeom {
  vessel: VesselClass;
  /** Half the length and half the beam overall. */
  hl: number;
  hb: number;
  /** Outer hulls (the trimaran's floats): centreline offset, half width, bow and stern. */
  hullY: number;
  hullHw: number;
  hullBow: number;
  hullStern: number;
  main: MainGeom;
  jib: JibGeom;
  /** Mast height, for the rig lying on the water. */
  mastLen: number;
  /** Boat speed (units/s) from which the leeward bow throws spray, and full spray. */
  sprayFrom: number;
  sprayFull: number;
}

function geom(vessel: VesselClass, hullHwShare: number, bowShare: number, sternShare: number, mastShare: number, mastM: number): MultihullGeom {
  const su = SPRITE_UNITS_PER_WORLD_UNIT;
  const spec = VESSELS[vessel];
  const hl = (spec.length * su) / 2;
  const hb = (spec.beam * su) / 2;
  const hullHw = hb * hullHwShare;
  const mastX = hl * mastShare;
  return {
    vessel,
    hl,
    hb,
    hullY: hb - hullHw,
    hullHw,
    hullBow: hl * bowShare,
    hullStern: -hl * sternShare,
    main: { mastX, footBase: 0, footGain: 0 },
    jib: { tackX: 0, luffBase: 0, luffGain: 0, mastX },
    mastLen: (mastM / M_PER_UNIT) * su,
    sprayFrom: Infinity,
    sprayFull: Infinity,
  };
}

/** Beach cat (5.2 m): hulls at the outer edges, mast on the front beam, a 8.1 m mast. */
function catGeom(): MultihullGeom {
  const g = geom('catamaran', 0.17, 1, 0.955, 0.18, 8.1);
  g.main = { mastX: g.main.mastX, footBase: g.hl * 0.25, footGain: g.hl * 0.78 };
  g.jib = { tackX: g.hl * 0.86, luffBase: g.hl * 0.19, luffGain: g.hl * 0.45, mastX: g.main.mastX };
  g.sprayFrom = 2.2;
  g.sprayFull = 4.8;
  return g;
}

/** Cruising cat (15 m): plumb bows, mast on the saloon roof, a 22 m mast; no spray, it never planes. */
function luxGeom(): MultihullGeom {
  const g = geom('luxcat', 0.215, 1, 0.947, 0.29, 22);
  g.main = { mastX: g.main.mastX, footBase: g.hl * 0.18, footGain: g.hl * 0.58 };
  g.jib = { tackX: g.hl * 0.91, luffBase: g.hl * 0.13, luffGain: g.hl * 0.36, mastX: g.main.mastX };
  return g;
}

/** Ultim trimaran (32 x 23 m): floats out at the beam, set a little aft; a 35 m wing mast. */
function triGeom(): MultihullGeom {
  const g = geom('trimaran', 0.065, 0.78, 0.845, 0.21, 35);
  g.main = { mastX: g.main.mastX, footBase: g.hl * 0.19, footGain: g.hl * 0.52 };
  g.jib = { tackX: g.hl * 1.1, luffBase: g.hl * 0.15, luffGain: g.hl * 0.48, mastX: g.main.mastX };
  g.sprayFrom = 3.5;
  g.sprayFull = 9;
  return g;
}

/** The trimaran's main hull: half width and stern (share of the half length). */
const TRI_MAIN_HW = 0.11;
const TRI_MAIN_STERN = 0.953;

/** How a multihull is sitting this frame (reused, no allocation per frame). */
interface Attitude {
  flying: boolean;
  /** Leeward side (+1 starboard / -1 port): the hull in the water. */
  lee: number;
  /** Height of the lifted windward hull (sprite units) and the cosine of the heel (it is seen a little in). */
  lift: number;
  windScale: number;
}

function finiteOr(v: number, fallback: number): number {
  return Number.isFinite(v) ? v : fallback;
}

/**
 * Draws the catamarans and the trimaran in the boat's local sprite frame.
 * Hull outlines are cached; allocation-free per frame once warmed up.
 */
export class Multihulls2D {
  private readonly cat = catGeom();
  private readonly lux = luxGeom();
  private readonly tri = triGeom();
  private catHull: Path2D | null = null;
  private luxHull: Path2D | null = null;
  private triFloat: Path2D | null = null;
  private triMain: Path2D | null = null;
  /** The cruising cat's two saildrives and the trimaran's engine, at the transoms. */
  private readonly luxPort: OutboardMount;
  private readonly luxStarboard: OutboardMount;
  private readonly triEngine: OutboardMount;
  private readonly att: Attitude = { flying: false, lee: 1, lift: 0, windScale: 1 };

  constructor() {
    const lux = this.lux;
    this.luxPort = { x: lux.hullStern, y: -lux.hullY, size: 1.6 };
    this.luxStarboard = { x: lux.hullStern, y: lux.hullY, size: 1.6 };
    this.triEngine = { x: -this.tri.hl * TRI_MAIN_STERN, y: 0.01, size: 1.8 };
  }

  draw(ctx: CanvasRenderingContext2D, f: VesselFrame2D): void {
    switch (f.vessel) {
      case 'luxcat':
        this.drawLuxCat(ctx, f);
        break;
      case 'trimaran':
      case 'foiltri':
        this.drawTrimaran(ctx, f);
        break;
      default:
        this.drawBeachCat(ctx, f);
    }
  }

  // ---- the beach catamaran -----------------------------------------------------

  /**
   * Beach cat from above: two slender white hulls with a stripe in the boat's
   * colour, the dark mesh trampoline between the aluminium beams, the bridle
   * to the jib tack, a rotating wing mast on the front beam, a fully battened
   * main and the jib, twin rudders on one tiller bar. The helm sits on the
   * windward hull aft; the crew sits to windward, or hangs out on the
   * trapeze while the windward hull flies.
   */
  private drawBeachCat(ctx: CanvasRenderingContext2D, f: VesselFrame2D): void {
    const g = this.cat;
    const hull = (this.catHull ??= slenderHullPath(g.hullBow, g.hullStern, g.hullHw, 0.55));
    if (f.capsized && !f.sunk) {
      this.drawCapsized(ctx, f, g, hull, null, DINGHY_SAILS, BEAM_ALU);
      return;
    }
    const a = this.attitude(f, g);
    const leeY = a.lee * g.hullY;
    const windY = -a.lee * g.hullY * a.windScale;
    const running = !f.sunk && !f.sailsDown;
    const speed = finiteOr(f.speed, 0);
    const front = g.main.mastX;
    const rear = -g.hl * 0.76;
    if (running) {
      this.bowSpray(ctx, f, g, g.hullBow * 0.62, leeY, a.lee, speed);
    }
    if (a.lift > 0.05) {
      liftShadow(ctx, f, hull, windY, a.lift);
    }
    // Trampoline between the beams, laced to the hulls' inner sides.
    const inLee = leeY - a.lee * g.hullHw * 0.8;
    const inWind = windY + a.lee * g.hullHw * 0.8;
    meshPanel(ctx, front, inLee, front, inWind, rear, inWind, rear, inLee, 1.6);
    hullAt(ctx, hull, leeY, HULL_WHITE, f.color.flag, g.hullHw, false);
    hullAt(ctx, hull, windY, HULL_WHITE, f.color.flag, g.hullHw, a.lift > 0.05);
    // Beams on the hull decks, the bridle wires to the jib tack.
    ctx.save();
    ctx.lineCap = 'round';
    ctx.strokeStyle = BEAM_ALU;
    ctx.lineWidth = 1.1;
    line(ctx, front, leeY, front, windY);
    line(ctx, rear, leeY, rear, windY);
    ctx.strokeStyle = 'rgba(40, 44, 50, 0.55)';
    ctx.lineWidth = 0.3;
    line(ctx, g.hullBow - 1.6, leeY, g.jib.tackX, 0);
    line(ctx, g.hullBow - 1.6, windY, g.jib.tackX, 0);
    ctx.restore();
    // Twin rudders on one tiller bar.
    const rudder = finiteOr(f.rudder, 0);
    for (const y of [leeY, windY]) {
      ctx.save();
      ctx.translate(0, y);
      drawRudderBlade(ctx, rudder, g.hullStern, 3.2, 0.8);
      ctx.restore();
    }
    ctx.save();
    ctx.strokeStyle = '#2d3238';
    ctx.lineWidth = 0.5;
    line(ctx, g.hullStern + 2.2, leeY, g.hullStern + 2.2, windY);
    ctx.restore();
    if (f.sunk) {
      awash(ctx, hull, leeY);
      awash(ctx, hull, windY);
    } else {
      this.catCrew(ctx, f, g, a, windY, running);
    }
    this.rig(ctx, f, g, DINGHY_SAILS, 1.5, 0.62, null);
    drawFlag(ctx, f.windAngleLocal, f.color.flag, f.phase, g.main.mastX, 0.75);
    if (f.isPlayer) {
      drawPlayerMark(ctx, -g.hl * 0.42, 1.1);
    }
  }

  // The helm on the windward hull aft, tiller extension in hand; the crew to
  // windward on the trampoline, or out on the trapeze while the hull flies.
  private catCrew(ctx: CanvasRenderingContext2D, f: VesselFrame2D, g: MultihullGeom, a: Attitude, windY: number, running: boolean): void {
    const wind = -a.lee;
    const helmX = -g.hl * 0.5;
    const helmY = windY + wind * g.hullHw * 0.35;
    ctx.save();
    ctx.lineCap = 'round';
    ctx.strokeStyle = '#2b2f35';
    ctx.lineWidth = 0.35;
    line(ctx, g.hullStern + 2.2, windY * 0.6, helmX + 1.4, helmY - wind * 0.5);
    ctx.restore();
    drawRider(ctx, helmX, helmY);
    if (a.lift > 0.05 && running) {
      // On the trapeze: feet on the windward hull's edge, body out level over the water.
      const x = g.main.mastX - g.hl * 0.14;
      const foot = windY + wind * g.hullHw;
      ctx.save();
      ctx.lineCap = 'round';
      ctx.strokeStyle = 'rgba(30, 34, 40, 0.7)';
      ctx.lineWidth = 0.25;
      line(ctx, g.main.mastX, 0, x - 0.2, foot + wind * 5.4); // trapeze wire to the harness
      ctx.strokeStyle = '#1c2632';
      ctx.lineWidth = 0.9;
      line(ctx, x, foot, x - 0.2, foot + wind * 5.2);
      ctx.fillStyle = '#1c2632';
      ctx.beginPath();
      ctx.ellipse(x - 0.3, foot + wind * 7, 1.05, 2.1, 0, 0, TAU);
      ctx.fill();
      ctx.fillStyle = '#d6a47a';
      disc(ctx, x - 0.3, foot + wind * 9.7, 0.9);
      ctx.restore();
    } else {
      drawRider(ctx, g.main.mastX - g.hl * 0.22, windY * 0.55);
    }
  }

  // ---- the cruising catamaran ----------------------------------------------------

  /**
   * Cruising cat from above: two full white hulls with swim steps, the
   * bridge deck carrying the saloon (its roof ringed by dark panoramic
   * windows) and the flybridge (hardtop over the helm), a lounge with
   * cushions on the foredeck, the trampoline and the crossbeam ahead of it,
   * the aft cockpit with its table and sofa; the mast on the saloon roof, the
   * main stowed in a lazy bag on the boom, a self-tacking jib. The two
   * saildrives churn the water at the transoms while the engines run.
   */
  private drawLuxCat(ctx: CanvasRenderingContext2D, f: VesselFrame2D): void {
    const g = this.lux;
    const hull = (this.luxHull ??= cruisingHullPath(g.hullBow, g.hullStern, g.hullHw));
    if (f.capsized && !f.sunk) {
      this.drawCapsized(ctx, f, g, hull, null, DINGHY_SAILS, '#c9d0d6');
      return;
    }
    const hl = g.hl;
    const y = g.hullY;
    const inner = y - g.hullHw * 0.75;
    drawPropWash(ctx, f, this.luxPort);
    drawPropWash(ctx, f, this.luxStarboard);
    const running = !f.sunk && !f.sailsDown;
    const speed = finiteOr(f.speed, 0);
    if (running && speed > 0.5) {
      const k = clamp(speed / 3.4, 0, 1);
      bowWave(ctx, g.hullBow, -y, g.hullHw, k, f.phase);
      bowWave(ctx, g.hullBow, y, g.hullHw, k, f.phase + 1.1);
    }
    // Front trampoline and the crossbeam / longitudinal beam carrying the jib.
    meshPanel(ctx, hl * 0.89, -inner, hl * 0.89, inner, hl * 0.53, inner, hl * 0.53, -inner, 3);
    hullAt(ctx, hull, -y, HULL_WHITE, f.color.flag, g.hullHw, false);
    hullAt(ctx, hull, y, HULL_WHITE, f.color.flag, g.hullHw, false);
    ctx.save();
    ctx.lineCap = 'round';
    ctx.strokeStyle = '#c4ccd2';
    ctx.lineWidth = 2;
    line(ctx, hl * 0.89, -y, hl * 0.89, y);
    ctx.lineWidth = 1.4;
    line(ctx, hl * 0.53, 0, hl * 0.97, 0);
    ctx.restore();
    // Bridge deck from the aft cockpit to the foredeck lounge.
    ctx.fillStyle = '#eceeed';
    roundRectPath(ctx, -hl * 0.8, -y, hl * 1.26, 2 * y, 3);
    ctx.fill();
    ctx.strokeStyle = HULL_EDGE;
    ctx.lineWidth = 0.5;
    ctx.stroke();
    // Foredeck lounge: two sunbeds.
    ctx.fillStyle = CUSHION;
    ctx.strokeStyle = 'rgba(120, 100, 70, 0.45)';
    ctx.lineWidth = 0.4;
    for (const s of [-1, 1]) {
      roundRectPath(ctx, hl * 0.36, s > 0 ? 1.5 : -13.5, hl * 0.15, 12, 1.6);
      ctx.fill();
      ctx.stroke();
    }
    this.luxCockpit(ctx, g);
    // Swim steps down each transom.
    ctx.fillStyle = TEAK;
    for (const s of [-1, 1]) {
      roundRectPath(ctx, g.hullStern - 2.8, s * y - g.hullHw * 0.8, 3.2, g.hullHw * 1.6, 0.8);
      ctx.fill();
    }
    this.luxSaloon(ctx, g);
    const rudder = finiteOr(f.rudder, 0);
    for (const s of [-1, 1]) {
      ctx.save();
      ctx.translate(0, s * y);
      drawRudderBlade(ctx, rudder, g.hullStern + 1, 4, 1.4);
      ctx.restore();
    }
    if (f.sunk) {
      awash(ctx, hull, -y);
      awash(ctx, hull, y);
      ctx.fillStyle = WATER_TINT;
      roundRectPath(ctx, -hl * 0.8, -y, hl * 1.26, 2 * y, 3);
      ctx.fill();
    }
    this.rig(ctx, f, g, DINGHY_SAILS, 2.4, 1, LAZY_BAG);
    drawFlag(ctx, f.windAngleLocal, f.color.flag, f.phase, g.main.mastX, 1.2);
    if (f.isPlayer) {
      drawPlayerMark(ctx, hl * 0.72, 2);
    }
  }

  // Aft cockpit: teak sole, a U-shaped sofa round the dining table.
  private luxCockpit(ctx: CanvasRenderingContext2D, g: MultihullGeom): void {
    const hl = g.hl;
    const x0 = -hl * 0.8;
    const x1 = -hl * 0.27;
    const w = g.hullY - g.hullHw * 0.4;
    ctx.fillStyle = TEAK;
    roundRectPath(ctx, x0, -w, x1 - x0, 2 * w, 2);
    ctx.fill();
    ctx.save();
    ctx.clip();
    ctx.strokeStyle = TEAK_SEAM;
    ctx.lineWidth = 0.3;
    for (let k = -w + 2; k < w; k += 2.2) {
      line(ctx, x0, k, x1, k);
    }
    ctx.restore();
    // U-sofa: along the saloon bulkhead and down both sides.
    ctx.strokeStyle = CUSHION;
    ctx.lineWidth = 3;
    ctx.lineJoin = 'round';
    ctx.beginPath();
    ctx.moveTo(x0 + 8, -w + 2.4);
    ctx.lineTo(x1 - 2.4, -w + 2.4);
    ctx.lineTo(x1 - 2.4, w - 2.4);
    ctx.lineTo(x0 + 8, w - 2.4);
    ctx.stroke();
    ctx.fillStyle = '#6b4423';
    ctx.beginPath();
    ctx.ellipse((x0 + x1) / 2 + 2, 0, 5, 3.4, 0, 0, TAU);
    ctx.fill();
  }

  // Saloon roof ringed by its dark panoramic windows, the flybridge aft on it
  // (helm console and wheel in front of the hardtop).
  private luxSaloon(ctx: CanvasRenderingContext2D, g: MultihullGeom): void {
    const hl = g.hl;
    const x0 = -hl * 0.27;
    const x1 = hl * 0.34;
    const w = g.hullY - g.hullHw * 0.15;
    ctx.fillStyle = GLASS;
    roundRectPath(ctx, x0, -w, x1 - x0, 2 * w, 5);
    ctx.fill();
    ctx.fillStyle = SALOON_ROOF;
    roundRectPath(ctx, x0 + 1.4, -w + 1.4, x1 - x0 - 2.8, 2 * w - 2.8, 4);
    ctx.fill();
    ctx.strokeStyle = 'rgba(70, 82, 94, 0.5)';
    ctx.lineWidth = 0.4;
    ctx.stroke();
    // A reflection along the forward windows.
    ctx.strokeStyle = 'rgba(190, 220, 240, 0.35)';
    ctx.lineWidth = 0.4;
    line(ctx, x1 - 0.6, -w * 0.6, x1 - 0.6, w * 0.2);
    // Flybridge: teak sole, helm console and wheel, hardtop over the seats.
    const fx0 = x0 + 1.6;
    const fx1 = x0 + (x1 - x0) * 0.5;
    ctx.fillStyle = TEAK;
    roundRectPath(ctx, fx0, -w * 0.7, fx1 - fx0, w * 1.4, 2);
    ctx.fill();
    ctx.fillStyle = '#2a3038';
    roundRectPath(ctx, fx1 - 3.2, -5.5, 2.6, 11, 1);
    ctx.fill();
    ctx.strokeStyle = '#c6ccd2';
    ctx.lineWidth = 0.4;
    ctx.beginPath();
    ctx.ellipse(fx1 - 4.6, 2.2, 0.7, 1.7, 0, 0, TAU);
    ctx.stroke();
    ctx.fillStyle = HARDTOP;
    roundRectPath(ctx, fx0 - 0.6, -w * 0.62, fx1 - fx0 - 3.6, w * 1.24, 3);
    ctx.fill();
    ctx.strokeStyle = 'rgba(80, 92, 104, 0.55)';
    ctx.lineWidth = 0.4;
    ctx.stroke();
  }

  // ---- the trimaran ------------------------------------------------------------

  /**
   * Ultim trimaran from above: a long narrow main hull with the enclosed
   * cockpit pod and the bowsprit, two floats far out on curved carbon arms,
   * nets between the arms by the main hull, the livery in the boat's colour;
   * a rotating wing mast, a huge square-top main and the solent jib in dark
   * membrane sailcloth. A handful of crew show how big it is. The windward
   * float flies in a breeze; at speed the leeward float's foil shows and its
   * bow throws spray.
   */
  private drawTrimaran(ctx: CanvasRenderingContext2D, f: VesselFrame2D): void {
    const g = this.tri;
    const float = (this.triFloat ??= slenderHullPath(g.hullBow, g.hullStern, g.hullHw, 0.45));
    const main = (this.triMain ??= slenderHullPath(g.hl, -g.hl * TRI_MAIN_STERN, g.hb * TRI_MAIN_HW, 0.62));
    if (f.capsized && !f.sunk) {
      this.drawCapsized(ctx, f, g, float, main, CARBON_SAILS, CARBON);
      return;
    }
    const a = this.attitude(f, g);
    const leeY = a.lee * g.hullY;
    const windY = -a.lee * g.hullY * a.windScale;
    const running = !f.sunk && !f.sailsDown;
    const speed = finiteOr(f.speed, 0);
    const mainHw = g.hb * TRI_MAIN_HW;
    drawPropWash(ctx, f, this.triEngine);
    if (running) {
      this.bowSpray(ctx, f, g, g.hullBow * 0.7, leeY, a.lee, speed);
      if (speed > g.sprayFrom) {
        this.bowSpray(ctx, f, g, g.hl * 0.66, 0, a.lee, speed * 0.8);
      }
    }
    if (a.lift > 0.05) {
      liftShadow(ctx, f, float, windY, a.lift);
    }
    // Nets between the arms, either side of the main hull.
    for (const side of [-1, 1]) {
      const reach = side * (side === a.lee ? g.hullY : g.hullY * a.windScale) * 0.42;
      meshPanel(ctx, g.hl * 0.27, side * mainHw * 0.7, g.hl * 0.26, reach, -g.hl * 0.33, reach, -g.hl * 0.31, side * mainHw * 0.7, 4);
    }
    hullAt(ctx, float, leeY, HULL_WHITE, f.color.flag, g.hullHw, false);
    hullAt(ctx, float, windY, HULL_WHITE, f.color.flag, g.hullHw, a.lift > 0.05);
    hullAt(ctx, main, 0, HULL_WHITE, null, mainHw, false);
    // Curved carbon arms from the main hull out to the floats.
    for (const fy of [leeY, windY]) {
      this.arm(ctx, g.hl * 0.27, mainHw, g.hl * 0.25, g.hl * 0.15, fy, 5.2);
      this.arm(ctx, -g.hl * 0.31, mainHw, -g.hl * 0.31, -g.hl * 0.47, fy, 4.4);
    }
    // Livery: a broad band of the boat's colour down the main hull, stripes on the floats.
    ctx.save();
    ctx.lineCap = 'round';
    ctx.strokeStyle = f.color.flag;
    ctx.lineWidth = mainHw * 0.55;
    line(ctx, -g.hl * 0.8, 0, g.hl * 0.86, 0);
    ctx.restore();
    // Bowsprit to the jib tack.
    ctx.save();
    ctx.lineCap = 'round';
    ctx.strokeStyle = CARBON;
    ctx.lineWidth = 1.4;
    line(ctx, g.hl * 0.95, 0, g.jib.tackX + 1, 0);
    ctx.restore();
    // Enclosed cockpit pod aft of the mast.
    ctx.fillStyle = GLASS;
    roundRectPath(ctx, -g.hl * 0.15, -mainHw * 0.72, g.hl * 0.21, mainHw * 1.44, 2.5);
    ctx.fill();
    ctx.strokeStyle = 'rgba(190, 220, 240, 0.35)';
    ctx.lineWidth = 0.5;
    line(ctx, g.hl * 0.05, -mainHw * 0.5, g.hl * 0.05, mainHw * 0.5);
    // The leeward float's foil, out of its case at speed or while flying.
    if (running && (a.flying || speed > 4)) {
      ctx.save();
      ctx.lineCap = 'round';
      ctx.strokeStyle = CARBON;
      ctx.lineWidth = 1;
      line(ctx, g.hl * 0.04, leeY + a.lee * g.hullHw, g.hl * 0.02, leeY + a.lee * (g.hullHw + 9));
      ctx.restore();
    }
    const rudder = finiteOr(f.rudder, 0);
    drawRudderBlade(ctx, rudder, -g.hl * TRI_MAIN_STERN, 6, 1.6);
    for (const y of [leeY, windY]) {
      ctx.save();
      ctx.translate(0, y);
      drawRudderBlade(ctx, rudder, g.hullStern, 4.5, 1.1);
      ctx.restore();
    }
    if (f.sunk) {
      awash(ctx, float, leeY);
      awash(ctx, float, windY);
      awash(ctx, main, 0);
    } else {
      // A few crew: at the mast and aft of the pod - specks next to the boat.
      drawRider(ctx, g.main.mastX - 6, -2.4);
      drawRider(ctx, g.main.mastX - 7.5, 2.6);
      drawRider(ctx, -g.hl * 0.2, -a.lee * 2.6);
    }
    this.rig(ctx, f, g, CARBON_SAILS, 5, 1.8, null);
    drawFlag(ctx, f.windAngleLocal, f.color.flag, f.phase, g.main.mastX, 2);
    if (f.isPlayer) {
      drawPlayerMark(ctx, g.hl * 0.6, 2.6);
    }
  }

  // One curved carbon arm from the main hull side out to a float at `fy`.
  private arm(ctx: CanvasRenderingContext2D, x0: number, mainHw: number, cx: number, x1: number, fy: number, width: number): void {
    const side = fy >= 0 ? 1 : -1;
    ctx.save();
    ctx.lineCap = 'round';
    ctx.strokeStyle = CARBON;
    ctx.lineWidth = width;
    ctx.beginPath();
    ctx.moveTo(x0, side * mainHw * 0.6);
    ctx.quadraticCurveTo(cx, fy * 0.55, x1, fy - side * this.tri.hullHw * 0.4);
    ctx.stroke();
    ctx.strokeStyle = 'rgba(200, 210, 220, 0.25)';
    ctx.lineWidth = width * 0.2;
    ctx.stroke();
    ctx.restore();
  }

  // ---- shared ------------------------------------------------------------------

  /** Flying or not, which side is to leeward and how high the windward hull rides. */
  private attitude(f: VesselFrame2D, g: MultihullGeom): Attitude {
    const a = this.att;
    const heelDeg = finiteOr(f.heel, 0) * HEEL_FULL_SCALE_DEG;
    a.flying = !f.sunk && !f.capsized && hullFlying(VESSELS[g.vessel], heelDeg);
    a.lee = a.flying ? (heelDeg >= 0 ? 1 : -1) : f.leewardSign < 0 ? -1 : 1;
    const ang = Math.min(Math.abs(heelDeg), 40) * DEG2RAD;
    // Pivoting on its leeward hull, the windward one rises by the beam's sine.
    a.lift = a.flying ? 2 * g.hullY * Math.sin(ang) : 0;
    a.windScale = a.flying ? Math.cos(ang) : 1;
    return a;
  }

  /** Spray thrown off a bow at `y` once the boat is quick, more the faster. */
  private bowSpray(ctx: CanvasRenderingContext2D, f: VesselFrame2D, g: MultihullGeom, x: number, y: number, lee: number, speed: number): void {
    if (!(speed > g.sprayFrom)) {
      return;
    }
    const k = clamp((speed - g.sprayFrom) / (g.sprayFull - g.sprayFrom), 0, 1);
    ctx.save();
    ctx.translate(0, y);
    drawSpray(ctx, x, g.hullHw, g.hullHw * (3 + 4 * k), lee, f.phase, 0.35 + 0.55 * k);
    ctx.restore();
  }

  /**
   * The rig, leaning with the heel: jib, then the main (or, lowered, the
   * boom with the sail stowed along it - in a lazy bag of `bag` colour), the
   * rotating wing mast turned with the boom.
   */
  private rig(ctx: CanvasRenderingContext2D, f: VesselFrame2D, g: MultihullGeom, pal: SailPalette, wingLen: number, wingThick: number, bag: string | null): void {
    const mainSet = clamp(finiteOr(f.main.deploy, 0), 0, 1) >= 0.05 && f.mainState !== 'down';
    const speed = finiteOr(f.speed, 0);
    ctx.save();
    ctx.transform(1, 0, clamp(finiteOr(f.heel, 0), -1, 1) * RIG_SHEAR, 1, 0, 0);
    drawJibSail(ctx, f.jib, speed, f.leewardSign, f.jibState, f.windAngleLocal, f.butterfly, f.phase, g.jib, pal);
    drawBigSail(ctx, f, g.jib, pal);
    if (mainSet) {
      drawMainSail(ctx, f.main, speed, f.leewardSign, f.mainState, f.windAngleLocal, f.phase, g.main, pal);
    } else {
      stowedMain(ctx, g.main.mastX, g.main.footBase + g.main.footGain, bag, pal);
    }
    let dir = Math.PI;
    if (mainSet) {
      dir =
        f.mainState === 'luff'
          ? luffTrailAngle(f.windAngleLocal, f.phase)
          : Math.PI - (f.leewardSign < 0 ? -1 : 1) * (0.12 + (1 - clamp(finiteOr(f.main.sheet, 0), 0, 1)) * 0.95);
    }
    // Wing mast section, its trailing edge toward the boom.
    ctx.fillStyle = '#cdd4da';
    ctx.strokeStyle = '#3b444d';
    ctx.lineWidth = 0.35;
    ctx.beginPath();
    ctx.ellipse(g.main.mastX + Math.cos(dir) * wingLen * 0.35, Math.sin(dir) * wingLen * 0.35, wingLen, wingThick, dir, 0, TAU);
    ctx.fill();
    ctx.stroke();
    ctx.restore();
  }

  /**
   * Knocked flat: the hull to leeward in the water, the platform standing on
   * its edge over it with the other hull (and the trimaran's main hull) on top,
   * bottoms showing; mast and sails flat on the water; the crew swimming.
   */
  private drawCapsized(
    ctx: CanvasRenderingContext2D,
    f: VesselFrame2D,
    g: MultihullGeom,
    hull: Path2D,
    centre: Path2D | null,
    pal: SailPalette,
    mastColour: string,
  ): void {
    const s = lieSide(f);
    const lowY = s * g.hullY;
    const mx = g.main.mastX;
    const foot = g.main.footBase + g.main.footGain;
    const tip = lowY + s * g.mastLen;
    drawRipple(ctx, 0, lowY, g.hl * 1.15, g.hullHw * 3.2, f.phase);
    drawSailOnWater(
      ctx,
      mx, lowY + s * g.hullHw,
      mx - foot * 0.08, tip - s * g.mastLen * 0.04,
      mx - foot * 0.35, tip - s * g.mastLen * 0.1,
      mx - foot, lowY + s * (g.hullHw + foot * 0.1),
      pal.trim,
    );
    drawSailOnWater(
      ctx,
      g.jib.tackX, lowY + s * g.hullHw * 0.5,
      mx + 1, lowY + s * g.mastLen * 0.72,
      mx + 1, lowY + s * g.mastLen * 0.72,
      mx + (g.jib.tackX - mx) * 0.3, lowY + s * g.mastLen * 0.15,
      pal.trim,
    );
    ctx.save();
    ctx.lineCap = 'round';
    ctx.strokeStyle = mastColour;
    ctx.lineWidth = Math.max(0.9, g.hullHw * 0.32);
    line(ctx, mx, lowY, mx, tip);
    ctx.restore();
    hullAt(ctx, hull, lowY, HULL_WHITE, f.color.flag, g.hullHw, false);
    // The platform on edge: beams / arms seen end-on, then what is above.
    ctx.save();
    ctx.strokeStyle = centre ? CARBON : TRAMPOLINE;
    ctx.lineWidth = Math.max(0.8, g.hullHw * 0.35);
    line(ctx, g.hullStern + 2, lowY - s * g.hullHw * 0.9, g.hullBow - 3, lowY - s * g.hullHw * 0.9);
    ctx.restore();
    let top = lowY - s * g.hullHw * 1.5;
    if (centre) {
      hullAt(ctx, centre, top, HULL_BOTTOM, null, g.hb * TRI_MAIN_HW, false);
      top -= s * g.hullHw * 1.4;
    }
    hullAt(ctx, hull, top, HULL_BOTTOM, null, g.hullHw, false);
    ctx.save();
    ctx.strokeStyle = ANTIFOUL;
    ctx.lineWidth = 0.4;
    line(ctx, g.hullStern + 2, top, g.hullBow - 2, top);
    ctx.restore();
    drawSwimmer(ctx, -g.hl * 0.2, top - s * (g.hullHw + 3), f.phase);
    drawSwimmer(ctx, g.hl * 0.08, top - s * (g.hullHw + 4.6), f.phase + 1.3);
    if (f.isPlayer) {
      drawPlayerMark(ctx, -g.hl * 0.42, Math.max(1.1, g.hullHw * 0.5));
    }
  }
}

// ---- drawing helpers ----------------------------------------------------------

/** One hull at `y`: white with an edge, a stripe of the boat's colour down its outer side; a lifted one with a lit rim. */
function hullAt(ctx: CanvasRenderingContext2D, path: Path2D, y: number, fill: string, stripe: string | null, hw: number, lifted: boolean): void {
  ctx.save();
  ctx.translate(0, y);
  ctx.fillStyle = fill;
  ctx.fill(path);
  ctx.strokeStyle = HULL_EDGE;
  ctx.lineWidth = 0.6;
  ctx.stroke(path);
  if (stripe && y !== 0) {
    ctx.clip(path);
    ctx.strokeStyle = stripe;
    ctx.lineWidth = Math.max(0.4, hw * 0.32);
    const out = (y > 0 ? 1 : -1) * hw * 0.78;
    ctx.beginPath();
    ctx.moveTo(-1e3, out);
    ctx.lineTo(1e3, out);
    ctx.stroke();
  }
  ctx.restore();
  if (lifted) {
    ctx.save();
    ctx.translate(0, y);
    ctx.strokeStyle = LIFT_RIM;
    ctx.lineWidth = 0.35;
    ctx.stroke(path);
    ctx.restore();
  }
}

/** The shadow a lifted hull casts on the water, out toward where shadows fall. */
function liftShadow(ctx: CanvasRenderingContext2D, f: VesselFrame2D, path: Path2D, y: number, lift: number): void {
  const k = lift * 0.9;
  ctx.save();
  ctx.translate(finiteOr(f.shadowX, 0) * k, y + finiteOr(f.shadowY, 0) * k);
  ctx.fillStyle = LIFT_SHADOW;
  ctx.fill(path);
  ctx.restore();
}

/** Water over a sunk hull. */
function awash(ctx: CanvasRenderingContext2D, path: Path2D, y: number): void {
  ctx.save();
  ctx.translate(0, y);
  ctx.fillStyle = WATER_TINT;
  ctx.fill(path);
  ctx.restore();
}

/** A dark mesh panel (trampoline, net) over four corners, with its weave. */
function meshPanel(
  ctx: CanvasRenderingContext2D,
  ax: number, ay: number,
  bx: number, by: number,
  cx: number, cy: number,
  dx: number, dy: number,
  weave: number,
): void {
  ctx.save();
  ctx.beginPath();
  ctx.moveTo(ax, ay);
  ctx.lineTo(bx, by);
  ctx.lineTo(cx, cy);
  ctx.lineTo(dx, dy);
  ctx.closePath();
  ctx.fillStyle = TRAMPOLINE;
  ctx.fill();
  ctx.clip();
  ctx.strokeStyle = MESH;
  ctx.lineWidth = 0.22;
  const x0 = Math.min(ax, bx, cx, dx);
  const x1 = Math.max(ax, bx, cx, dx);
  const y0 = Math.min(ay, by, cy, dy);
  const y1 = Math.max(ay, by, cy, dy);
  const span = y1 - y0;
  for (let x = x0 - span; x <= x1; x += weave) {
    line(ctx, x, y0, x + span, y1);
    line(ctx, x + span, y0, x, y1);
  }
  ctx.restore();
}

/** A lowered main: the boom on the centreline with the sail flaked along it (in a lazy bag, if any). */
function stowedMain(ctx: CanvasRenderingContext2D, mastX: number, len: number, bag: string | null, pal: SailPalette): void {
  ctx.save();
  ctx.lineCap = 'round';
  ctx.strokeStyle = SPAR_WOOD;
  ctx.lineWidth = 1.2;
  line(ctx, mastX, 0, mastX - len, 0);
  ctx.strokeStyle = bag ?? pal.trim;
  ctx.lineWidth = bag ? 3 : 2.2;
  line(ctx, mastX - 1.5, 0, mastX - len * 0.92, 0);
  if (bag) {
    ctx.strokeStyle = 'rgba(220, 226, 232, 0.5)';
    ctx.lineWidth = 0.3;
    line(ctx, mastX - 1.5, 0, mastX - len * 0.92, 0);
  }
  ctx.restore();
}

/** A bow wave peeling off a hull's stem at (bow, y): two foam arms, `k` 0..1 with the speed. */
function bowWave(ctx: CanvasRenderingContext2D, bow: number, y: number, hw: number, k: number, phase: number): void {
  const len = hw * (2.5 + 3 * k);
  const out = hw * (1.2 + 1.4 * k);
  ctx.save();
  ctx.lineCap = 'round';
  ctx.strokeStyle = SPRAY;
  ctx.globalAlpha = 0.25 + 0.4 * k;
  ctx.lineWidth = 0.5 + 0.5 * k;
  for (const s of [-1, 1]) {
    ctx.beginPath();
    ctx.moveTo(bow - 0.5, y);
    ctx.quadraticCurveTo(bow - len * 0.3, y + s * (out * 0.8 + Math.sin(phase * 5) * 0.2), bow - len, y + s * out);
    ctx.stroke();
  }
  ctx.restore();
}

/** A slender hull (beach-cat hull, trimaran float or main hull): fine bow, narrow transom; centred on y = 0. */
function slenderHullPath(bow: number, stern: number, hw: number, transom: number): Path2D {
  const p = new Path2D();
  const len = bow - stern;
  p.moveTo(bow, 0);
  p.bezierCurveTo(bow - len * 0.18, -hw * 0.75, bow - len * 0.4, -hw, stern + len * 0.3, -hw);
  p.quadraticCurveTo(stern + len * 0.04, -hw * 0.98, stern, -hw * transom);
  p.lineTo(stern, hw * transom);
  p.quadraticCurveTo(stern + len * 0.04, hw * 0.98, stern + len * 0.3, hw);
  p.bezierCurveTo(bow - len * 0.4, hw, bow - len * 0.18, hw * 0.75, bow, 0);
  p.closePath();
  return p;
}

/** A cruising cat's hull: near-plumb bow, full sections, a wide transom; centred on y = 0. */
function cruisingHullPath(bow: number, stern: number, hw: number): Path2D {
  const p = new Path2D();
  const len = bow - stern;
  p.moveTo(bow, 0);
  p.bezierCurveTo(bow - len * 0.05, -hw * 0.72, bow - len * 0.2, -hw, bow - len * 0.42, -hw);
  p.lineTo(stern + len * 0.07, -hw);
  p.quadraticCurveTo(stern, -hw, stern, -hw * 0.86);
  p.lineTo(stern, hw * 0.86);
  p.quadraticCurveTo(stern, hw, stern + len * 0.07, hw);
  p.lineTo(bow - len * 0.42, hw);
  p.bezierCurveTo(bow - len * 0.2, hw, bow - len * 0.05, hw * 0.72, bow, 0);
  p.closePath();
  return p;
}

// ---- night lights ----------------------------------------------------------------

/** Warm cabin light, cool underwater light, a racer's dim red cockpit light ("r, g, b"). */
const CABIN_RGB = '255, 206, 140';
const UNDERWATER_RGB = '110, 220, 255';
const COCKPIT_RED_RGB = '255, 90, 70';

let navMounts: Readonly<Record<string, NavLightMount2D>> | null = null;

/**
 * Navigation lights of the multihulls (sprite frame), or null for any other
 * vessel: sidelights on the bows, the stern light aft, the mast for the
 * masthead / anchor light; the cruising cat glows from its saloon windows,
 * cockpit and flybridge and lights the water under its transoms, the
 * trimaran shows a dim red cockpit light. Built on first use.
 */
export function multihullNavMount2D(id: string): NavLightMount2D | null {
  if (id !== 'catamaran' && id !== 'luxcat' && id !== 'trimaran') {
    return null;
  }
  navMounts ??= buildNavMounts();
  return navMounts[id] ?? null;
}

function buildNavMounts(): Readonly<Record<string, NavLightMount2D>> {
  const cat = catGeom();
  const lux = luxGeom();
  const tri = triGeom();
  const saloonX = lux.hl * 0.03;
  const glows = [
    { x: lux.hl * 0.32, y: -lux.hullY * 0.75, r: 5, rgb: CABIN_RGB },
    { x: lux.hl * 0.32, y: lux.hullY * 0.75, r: 5, rgb: CABIN_RGB },
    { x: saloonX, y: -lux.hullY, r: 5, rgb: CABIN_RGB },
    { x: saloonX, y: lux.hullY, r: 5, rgb: CABIN_RGB },
    { x: -lux.hl * 0.25, y: -lux.hullY * 0.75, r: 5, rgb: CABIN_RGB },
    { x: -lux.hl * 0.25, y: lux.hullY * 0.75, r: 5, rgb: CABIN_RGB },
    { x: -lux.hl * 0.53, y: 0, r: 8, rgb: CABIN_RGB },
    { x: -lux.hl * 0.14, y: 0, r: 5, rgb: CABIN_RGB },
    { x: lux.hullStern - 3, y: -lux.hullY, r: 8, rgb: UNDERWATER_RGB },
    { x: lux.hullStern - 3, y: lux.hullY, r: 8, rgb: UNDERWATER_RGB },
  ];
  return {
    catamaran: { sideX: cat.hullBow * 0.72, sideY: cat.hullY, sternX: -cat.hl * 0.78, mastX: cat.main.mastX },
    luxcat: { sideX: lux.hullBow * 0.86, sideY: lux.hullY + lux.hullHw * 0.7, sternX: -lux.hl * 0.85, mastX: lux.main.mastX, glows },
    trimaran: {
      sideX: tri.hl * 0.82,
      sideY: tri.hb * TRI_MAIN_HW * 0.7,
      sternX: -tri.hl * 0.92,
      mastX: tri.main.mastX,
      glows: [{ x: -tri.hl * 0.05, y: 0, r: 5, rgb: COCKPIT_RED_RGB }],
    },
  };
}
