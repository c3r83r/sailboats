// Top-down 2D drawings of the ice craft on a frozen lake: the three iceboats
// (bojery) - the one-person DN, the two-person boat and the big classic one
// with its crew lying out on the runner plank - and the skate blades under
// the windsurf and kite boards. The same sprite frame as vessels-2d: +x =
// bow, +y = starboard, ICE_SU units per world unit, every craft at its
// catalogue length and plank span. On the ice nothing splashes: no wake,
// spray, ripples or swimmers - the runners throw up a little ice dust.
// Pure canvas helpers (no Angular, no three.js), allocation-free per frame.
//
// This module and vessels-2d import each other (vessels-2d dispatches the ice
// craft here, the iceboats reuse its sail drawers): nothing imported from
// vessels-2d may be touched at the top level of this file, only inside
// functions, so either module can load first.

import type { SailControl } from '../../../../store/simulation/simulation.models';
import type { SailVisualState } from '../../helm/helm-model';
import { clamp } from '../../shared/sim-math';
import { VESSELS } from '../../vessels/vessel-catalog';
import { roundRectPath } from '../sim-render-utils';
import {
  CANVAS_SAILS,
  DINGHY_SAILS,
  RIG_SHEAR,
  drawFlag,
  drawGaffSail,
  drawJibSail,
  drawMainSail,
  drawMastStep,
  drawPlayerMark,
} from './vessels-2d';
import type { JibGeom, MainGeom, VesselFrame2D } from './vessels-2d';

/** Sprite units per world unit: vessels-2d's SPRITE_UNITS_PER_WORLD_UNIT (kept here, see the note above). */
export const ICE_SU = 30;

const TAU = Math.PI * 2;

/** Steel of the runners and the skate blades, and its shine. */
export const ICE_BLADE = '#1d2329';
const ICE_STEEL_SHINE = 'rgba(214, 224, 232, 0.9)';
/** The crew's helmets (one per sailor) and their winter suits. */
export const ICE_CREW_HELMET = '#e8562a';
const ICE_CREW_SUIT = '#26313d';
/** Ice dust thrown up behind the runners. */
export const ICE_DUST = 'rgb(240, 247, 255)';
/** A runner's shadow on the ice. */
const RUNNER_SHADOW = 'rgba(28, 52, 74, 0.5)';
const PLANK_WOOD = '#c08a4a';
const PLANK_EDGE = '#6e4a22';
const BACKBONE_WOOD = '#9a6a36';
const SHROUD = 'rgba(40, 46, 54, 0.45)';
/** The sail of a capsized iceboat lying on the ice, and the wreck's greys. */
const SAIL_ON_ICE = 'rgba(250, 252, 255, 0.88)';
const SAIL_ON_ICE_EDGE = 'rgba(96, 110, 124, 0.6)';
const WRECK_HULL = '#8d949b';
const WRECK_WOOD = '#7c6c5a';

/** Ice dust starts above this speed (world units / s) and is fullest from this much more. */
const DUST_FROM_SPEED = 1;
const DUST_FULL_RANGE = 6;
/** Normalised heel (1 = 35 deg) at which the windward runner leaves the ice, and how much more lifts it fully. */
const LIFT_FROM_HEEL = 0.06;
const LIFT_FULL_RANGE = 0.5;

export type IceboatClass = 'iceboat_dn' | 'iceboat_duo' | 'iceboat_classic';

/** A sailor's place: along the boat, and how far to windward (0 = on the centreline). */
interface CrewSeat {
  readonly x: number;
  readonly windward: number;
}

/** Layout of one iceboat class in sprite units (see {@link iceboatGeom}). */
export interface IceboatGeom {
  readonly id: IceboatClass;
  /** Half the length and half the runner plank's span. */
  readonly hl: number;
  readonly hb: number;
  readonly bowX: number;
  readonly sternX: number;
  /** Half width of the fuselage (DN, two-person) or of the backbone (classic). */
  readonly body: number;
  /** The cockpit (DN, two-person) or the stern box (classic): from / to along the boat, half width. */
  readonly cockpitFore: number;
  readonly cockpitAft: number;
  readonly cockpitHalf: number;
  /** The runner plank: across the boat at plankX, this wide; side runners this long at its ends. */
  readonly plankX: number;
  readonly plankChord: number;
  readonly runnerLen: number;
  /** The steering runner: at the bow, or at the stern with a tiller (the classic). */
  readonly steerX: number;
  readonly steerLen: number;
  readonly sternSteerer: boolean;
  readonly mastX: number;
  /** Mast length (lying on the ice when capsized). */
  readonly mastLen: number;
  readonly main: MainGeom;
  /** Gaff main (the classic) instead of a Bermuda one. */
  readonly gaff: boolean;
  /** A small jib (two-person, classic), sheeted with the main. */
  readonly jib: JibGeom | null;
  readonly crew: readonly CrewSeat[];
  /** Scale of the ice dust, the flag, helmets and the mast step. */
  readonly size: number;
}

function buildGeom(id: IceboatClass): IceboatGeom {
  const spec = VESSELS[id];
  const hl = (spec.length * ICE_SU) / 2;
  const hb = (spec.beam * ICE_SU) / 2;
  switch (id) {
    case 'iceboat_classic': {
      const plankX = hl * 0.2;
      const mastX = hl * 0.26;
      return {
        id,
        hl,
        hb,
        bowX: hl * 0.97,
        sternX: -hl * 0.97,
        body: 1.3,
        cockpitFore: -hl * 0.72,
        cockpitAft: -hl * 0.97,
        cockpitHalf: 4.2,
        plankX,
        plankChord: 2.6,
        runnerLen: hl * 0.28,
        steerX: -hl * 0.9,
        steerLen: 6,
        sternSteerer: true,
        mastX,
        mastLen: 2 * hl * 0.78,
        main: { mastX, footBase: hl * 0.35, footGain: hl * 0.85 },
        gaff: true,
        jib: { tackX: hl * 0.97, luffBase: hl * 0.2, luffGain: hl * 0.45, mastX },
        // The helmsman in the box, four more lying out to windward on the plank.
        crew: [
          { x: -hl * 0.85, windward: 0 },
          { x: plankX - 2.4, windward: hb * 0.36 },
          { x: plankX - 2.4, windward: hb * 0.53 },
          { x: plankX - 2.4, windward: hb * 0.7 },
          { x: plankX - 2.4, windward: hb * 0.87 },
        ],
        size: 1.9,
      };
    }
    case 'iceboat_duo': {
      const mastX = hl * 0.34;
      return {
        id,
        hl,
        hb,
        bowX: hl * 0.95,
        sternX: -hl * 0.97,
        body: 2.4,
        cockpitFore: -hl * 0.06,
        cockpitAft: -hl * 0.72,
        cockpitHalf: 2.4 * 0.66,
        plankX: -hl * 0.3,
        plankChord: 1.7,
        runnerLen: hl * 0.32,
        steerX: hl * 0.8,
        steerLen: 3.6,
        sternSteerer: false,
        mastX,
        mastLen: 2 * hl * 1.3,
        main: { mastX, footBase: hl * 0.3, footGain: hl * 0.95 },
        gaff: false,
        jib: { tackX: hl * 0.9, luffBase: hl * 0.12, luffGain: hl * 0.4, mastX },
        // In tandem.
        crew: [
          { x: -hl * 0.22, windward: 0 },
          { x: -hl * 0.52, windward: 0 },
        ],
        size: 1.25,
      };
    }
    default: {
      const mastX = hl * 0.42;
      return {
        id,
        hl,
        hb,
        bowX: hl * 0.96,
        sternX: -hl * 0.98,
        body: 1.5,
        cockpitFore: -hl * 0.08,
        cockpitAft: -hl * 0.74,
        cockpitHalf: 1.5 * 0.62,
        plankX: -hl * 0.33,
        plankChord: 1.3,
        runnerLen: hl * 0.34,
        steerX: hl * 0.82,
        steerLen: 2.8,
        sternSteerer: false,
        mastX,
        mastLen: 2 * hl * 1.45,
        main: { mastX, footBase: hl * 0.3, footGain: hl * 1.05 },
        gaff: false,
        jib: null,
        // Lying back in the cockpit, head aft by the plank.
        crew: [{ x: -hl * 0.42, windward: 0 }],
        size: 1,
      };
    }
  }
}

const GEOMS = new Map<IceboatClass, IceboatGeom>();

/** Layout of an iceboat class in sprite units, from its catalogue length and plank span. */
export function iceboatGeom(id: IceboatClass): IceboatGeom {
  let g = GEOMS.get(id);
  if (!g) {
    g = buildGeom(id);
    GEOMS.set(id, g);
  }
  return g;
}

export function isIceboat(vessel: string): vessel is IceboatClass {
  return vessel === 'iceboat_dn' || vessel === 'iceboat_duo' || vessel === 'iceboat_classic';
}

/**
 * How far the windward runner is off the ice, 0..1, for a normalised heel
 * (+ = to starboard): hiking lifts the runner on the windward side, the side
 * away from the heel. The leeward runner stays on the ice (0).
 */
export function runnerLift(heel: number, side: number): number {
  const h = Number.isFinite(heel) ? heel : 0;
  if (Math.abs(h) <= LIFT_FROM_HEEL || side === 0 || Math.sign(h) === Math.sign(side)) {
    return 0;
  }
  return clamp((Math.abs(h) - LIFT_FROM_HEEL) / LIFT_FULL_RANGE, 0, 1);
}

/**
 * Yaw of the steering runner (rad, + toward starboard) for the helm -1..1:
 * a front runner turns the way the boat goes, the classic's stern runner the
 * other way (and its tiller swings with it).
 */
export function steeringRunnerAngle(g: Pick<IceboatGeom, 'sternSteerer'>, rudder: number): number {
  const r = clamp(Number.isFinite(rudder) ? rudder : 0, -1, 1);
  return g.sternSteerer ? -r * 0.4 : r * 0.45;
}

/** How much ice dust the runners throw up at a speed (world units / s): none below ~1, full from ~7. */
export function iceDustAmount(speed: number): number {
  const v = Number.isFinite(speed) ? speed : 0;
  return clamp((v - DUST_FROM_SPEED) / DUST_FULL_RANGE, 0, 1);
}

/**
 * A board on skates is drawn by the ordinary board drawers from a copy of its
 * frame without anything that belongs on water: nothing planes, no wave face,
 * no edge spray; a rider knocked over (or out) stands on the ice beside the
 * board with the rig down instead of swimming; on foot it is always a hard
 * surface. Writes into and returns `out` (allocation-free).
 */
export function skateFrame(f: VesselFrame2D, out: VesselFrame2D): VesselFrame2D {
  Object.assign(out, f);
  out.planing = false;
  out.ramp = 0;
  out.edge = 0;
  if (f.capsized || f.sunk) {
    out.capsized = false;
    out.sunk = false;
    out.walking = true;
    out.stowed = false;
    out.rigDown = true;
    out.kiteUp = false;
    out.airborne = false;
    out.pitch = 0;
    out.speed = 0;
  }
  if (out.walking) {
    out.ashore = true;
  }
  return out;
}

/**
 * The skate blades under a board: two steel blades on short struts just
 * outside its rails, from `aft` to `fore` along it. Drawn before the board
 * (the struts run in under it).
 */
export function drawSkateBlades(ctx: CanvasRenderingContext2D, halfBeam: number, aft: number, fore: number): void {
  const y = halfBeam + 0.55;
  ctx.save();
  ctx.lineCap = 'round';
  // Struts from under the board out to the blades.
  ctx.fillStyle = '#4a525c';
  for (let side = -1; side <= 1; side += 2) {
    for (let k = 0; k < 2; k++) {
      const x = aft + (fore - aft) * (k === 0 ? 0.22 : 0.78);
      ctx.fillRect(x - 0.45, side > 0 ? 0 : -y, 0.9, y);
    }
  }
  for (let side = -1; side <= 1; side += 2) {
    ctx.strokeStyle = ICE_BLADE;
    ctx.lineWidth = 0.55;
    line(ctx, aft, side * y, fore, side * y);
    ctx.strokeStyle = ICE_STEEL_SHINE;
    ctx.lineWidth = 0.18;
    line(ctx, aft + 0.4, side * y - side * 0.12, fore - 0.3, side * y - side * 0.12);
  }
  ctx.restore();
}

/**
 * Draws the three iceboats. Keeps the cached outlines and the scratch sail
 * controls: allocation-free per frame once warmed up.
 */
export class Iceboats2D {
  private readonly hulls = new Map<IceboatClass, Path2D>();
  private readonly sail: SailControl = { deploy: 0, sheet: 0, side: 0 };
  private readonly jib: SailControl = { deploy: 0, sheet: 0, side: 0 };

  draw(ctx: CanvasRenderingContext2D, f: VesselFrame2D): void {
    if (!isIceboat(f.vessel)) {
      return;
    }
    const g = iceboatGeom(f.vessel);
    if (f.sunk) {
      this.drawWreck(ctx, f, g);
    } else if (f.capsized) {
      this.drawCapsized(ctx, f, g);
    } else {
      this.drawSailing(ctx, f, g);
    }
  }

  private hull(g: IceboatGeom): Path2D {
    let p = this.hulls.get(g.id);
    if (!p) {
      p = g.id === 'iceboat_classic' ? backbonePath(g) : fuselagePath(g);
      this.hulls.set(g.id, p);
    }
    return p;
  }

  private drawSailing(ctx: CanvasRenderingContext2D, f: VesselFrame2D, g: IceboatGeom): void {
    const L = f.leewardSign < 0 ? -1 : 1;
    const heel = clamp(Number.isFinite(f.heel) ? f.heel : 0, -1.2, 1.2);
    const speed = Number.isFinite(f.speed) ? Math.max(0, f.speed) : 0;
    const dust = iceDustAmount(speed);
    const steer = steeringRunnerAngle(g, f.rudder);
    const runnerY0 = g.hb * 0.97;
    const tail = g.runnerLen * 0.5;

    // Ice dust behind every runner on the ice (a lifted one throws none).
    if (dust > 0) {
      ctx.save();
      ctx.fillStyle = ICE_DUST;
      ctx.strokeStyle = ICE_DUST;
      for (let side = -1; side <= 1; side += 2) {
        if (runnerLift(heel, side) < 0.3) {
          drawIceDust(ctx, g.plankX - tail, side * runnerY0, dust, f.phase, side * 1.7, g.size);
        }
      }
      const sx = g.steerX - Math.cos(steer) * g.steerLen * 0.5;
      drawIceDust(ctx, sx, -Math.sin(steer) * g.steerLen * 0.5, dust * 0.8, f.phase, 0.9, g.size * 0.8);
      ctx.restore();
    }

    // Runners: the two on the plank ends (the windward one lifts when she
    // hikes: fainter, its shadow further off), and the steering runner.
    ctx.save();
    ctx.lineCap = 'round';
    for (let side = -1; side <= 1; side += 2) {
      const lift = runnerLift(heel, side);
      drawRunner(ctx, f, g.plankX, side * runnerY0, g.runnerLen, 0, 1 - 0.55 * lift, 0.35 + lift * 4 * g.size, 0.9 * g.size);
    }
    drawRunner(ctx, f, g.steerX, 0, g.steerLen, steer, 1, 0.35, 0.8 * g.size);
    if (g.sternSteerer) {
      // The classic's tiller, from the runner post forward into the box.
      ctx.strokeStyle = '#3b2814';
      ctx.lineWidth = 0.7;
      line(ctx, g.steerX, 0, g.steerX - Math.cos(steer) * 7, -Math.sin(steer) * 7);
    }
    ctx.restore();

    // The runner plank across the boat, with the shrouds running up from its ends.
    this.drawPlank(ctx, g, PLANK_WOOD, PLANK_EDGE);
    ctx.fillStyle = '#2a2f36';
    for (let side = -1; side <= 1; side += 2) {
      disc(ctx, g.plankX, side * runnerY0, 0.55 * g.size);
    }

    // Fuselage (DN, two-person: in the boat's colours) or the classic's long
    // backbone and stern box; the cockpit.
    this.drawBody(ctx, f, g);

    // Crew: suits and helmets (the classic's crew lie out to windward on the plank).
    for (const seat of g.crew) {
      drawSailor(ctx, seat.x, -L * seat.windward, g.size);
    }
    if (f.isPlayer) {
      drawPlayerMark(ctx, g.bowX - g.hl * 0.22, 0.9 * g.size);
    }

    // Rig, leaning to leeward with the heel: shrouds to the plank ends, the
    // forestay, the jib (sheeted with the main) and the main, sheeted almost
    // amidships - an iceboat sails in an apparent wind from far ahead.
    ctx.save();
    ctx.transform(1, 0, clamp(heel, -1, 1) * RIG_SHEAR, 1, 0, 0);
    ctx.strokeStyle = SHROUD;
    ctx.lineWidth = 0.35;
    for (let side = -1; side <= 1; side += 2) {
      line(ctx, g.mastX, 0, g.plankX, side * runnerY0 * 0.96);
    }
    if (!g.jib) {
      line(ctx, g.mastX, 0, g.bowX - 0.8, 0);
    }
    const sail = this.sail;
    const deploy = clamp(Number.isFinite(f.main.deploy) ? f.main.deploy : 0, 0, 1);
    const sheet = clamp(Number.isFinite(f.main.sheet) ? f.main.sheet : 0, 0, 1);
    sail.deploy = deploy;
    // The keelboat drawers swing the boom 0.12 + (1 - sheet) x 0.95 rad off the
    // centreline; an iceboat's boom stays within about 0.06..0.56.
    sail.sheet = 1 - ((1 - sheet) * 0.5 - 0.06) / 0.95;
    sail.side = 0;
    const state: SailVisualState = f.mainState === 'back' ? 'luff' : f.mainState;
    if (g.jib) {
      const jib = this.jib;
      jib.deploy = deploy;
      jib.sheet = sail.sheet;
      jib.side = 0;
      const jibState: SailVisualState = state === 'luff' || state === 'down' ? state : 'trim';
      drawJibSail(ctx, jib, speed, f.leewardSign, jibState, f.windAngleLocal, false, f.phase, g.jib, g.gaff ? CANVAS_SAILS : DINGHY_SAILS);
    }
    if (g.gaff) {
      drawGaffSail(ctx, sail, speed, f.leewardSign, state, f.windAngleLocal, f.phase, g.main, CANVAS_SAILS);
    } else {
      drawMainSail(ctx, sail, speed, f.leewardSign, state, f.windAngleLocal, f.phase, g.main, DINGHY_SAILS);
    }
    drawMastStep(ctx, g.mastX, 1.1 * g.size);
    ctx.restore();
    drawFlag(ctx, f.windAngleLocal, f.color.flag, f.phase, g.mastX, 0.65 * g.size);
  }

  private drawPlank(ctx: CanvasRenderingContext2D, g: IceboatGeom, wood: string, edge: string): void {
    const c = g.plankChord;
    roundRectPath(ctx, g.plankX - c / 2, -g.hb, c, 2 * g.hb, c * 0.45);
    ctx.fillStyle = wood;
    ctx.fill();
    ctx.strokeStyle = edge;
    ctx.lineWidth = 0.4;
    ctx.stroke();
  }

  private drawBody(ctx: CanvasRenderingContext2D, f: VesselFrame2D, g: IceboatGeom): void {
    const hull = this.hull(g);
    if (g.id === 'iceboat_classic') {
      ctx.fillStyle = BACKBONE_WOOD;
      ctx.fill(hull);
      ctx.strokeStyle = PLANK_EDGE;
      ctx.lineWidth = 0.4;
      ctx.stroke(hull);
      // The stern box the helmsman sits in, painted in the boat's colours.
      roundRectPath(ctx, g.cockpitAft, -g.cockpitHalf, g.cockpitFore - g.cockpitAft, 2 * g.cockpitHalf, 1.2);
      ctx.fillStyle = f.color.dark;
      ctx.fill();
      ctx.strokeStyle = f.color.edge;
      ctx.lineWidth = 0.6;
      ctx.stroke();
      roundRectPath(
        ctx,
        g.cockpitAft + 1,
        -g.cockpitHalf + 1,
        g.cockpitFore - g.cockpitAft - 2,
        2 * g.cockpitHalf - 2,
        0.8,
      );
      ctx.fillStyle = 'rgba(34, 24, 12, 0.55)';
      ctx.fill();
      return;
    }
    ctx.fillStyle = f.color.light;
    ctx.fill(hull);
    ctx.strokeStyle = f.color.edge;
    ctx.lineWidth = 0.6;
    ctx.stroke(hull);
    // A stripe down the deck in the darker shade.
    ctx.strokeStyle = f.color.dark;
    ctx.lineWidth = 0.5;
    line(ctx, g.bowX - 1, 0, g.cockpitFore + 0.5, 0);
    // The cockpit opening.
    const cx = (g.cockpitFore + g.cockpitAft) / 2;
    ctx.fillStyle = 'rgba(24, 30, 38, 0.75)';
    ctx.beginPath();
    ctx.ellipse(cx, 0, (g.cockpitFore - g.cockpitAft) / 2, g.cockpitHalf, 0, 0, TAU);
    ctx.fill();
  }

  /**
   * Knocked over: she lies on her leeward runner, the plank standing on edge,
   * the hull rolled toward it, mast and sail flat on the ice to leeward; the
   * crew stand beside her on the ice.
   */
  private drawCapsized(ctx: CanvasRenderingContext2D, f: VesselFrame2D, g: IceboatGeom): void {
    const s = lieSide(f);
    const y0 = s * g.hb * 0.62;
    const len = g.mastLen * 0.92;
    const foot = g.main.footBase + g.main.footGain;
    // Sail flat on the ice between the mast and the boom.
    ctx.beginPath();
    ctx.moveTo(g.mastX, y0 + s * 1.2);
    ctx.lineTo(g.mastX - len * 0.08, y0 + s * len);
    ctx.lineTo(g.mastX - foot * 0.6, y0 + s * len * 0.5);
    ctx.lineTo(g.mastX - foot, y0 + s * 2);
    ctx.closePath();
    ctx.fillStyle = SAIL_ON_ICE;
    ctx.fill();
    ctx.strokeStyle = SAIL_ON_ICE_EDGE;
    ctx.lineWidth = 0.5;
    ctx.stroke();
    ctx.save();
    ctx.lineCap = 'round';
    ctx.strokeStyle = '#b4bcc4';
    ctx.lineWidth = 1.0;
    line(ctx, g.mastX, y0, g.mastX - len * 0.08, y0 + s * len);
    ctx.strokeStyle = '#59616a';
    ctx.lineWidth = 0.8;
    line(ctx, g.mastX, y0 + s * 1.5, g.mastX - foot, y0 + s * 2);
    // The plank on edge: the leeward runner on the ice, the windward one up in the air over the hull.
    ctx.strokeStyle = PLANK_EDGE;
    ctx.lineWidth = g.plankChord;
    line(ctx, g.plankX, y0 - s * g.hb * 0.36, g.plankX, y0 + s * g.hb * 0.38);
    drawRunner(ctx, f, g.plankX, y0 + s * g.hb * 0.38, g.runnerLen, 0, 1, 0.35, 0.9 * g.size);
    drawRunner(ctx, f, g.plankX, y0 - s * g.hb * 0.36, g.runnerLen * 0.8, 0, 0.6, 3 * g.size, 0.8 * g.size);
    ctx.restore();
    // The hull rolled onto its side.
    ctx.save();
    ctx.translate(0, y0);
    ctx.scale(1, 0.55);
    ctx.fillStyle = g.id === 'iceboat_classic' ? BACKBONE_WOOD : f.color.dark;
    ctx.fill(this.hull(g));
    ctx.strokeStyle = 'rgba(16, 20, 26, 0.7)';
    ctx.lineWidth = 0.6;
    ctx.stroke(this.hull(g));
    ctx.restore();
    // The crew on their feet on the windward side.
    for (let i = 0; i < g.crew.length; i++) {
      drawSailor(ctx, -g.hl * 0.3 + i * 2.4 * g.size, y0 - s * (g.body + 2.6 * g.size + (i % 2) * 1.4), g.size);
    }
    if (f.isPlayer) {
      drawPlayerMark(ctx, g.bowX - g.hl * 0.22, 0.9 * g.size);
    }
  }

  /**
   * Wrecked (out of the game for a moment): no sinking on the ice - the boat
   * lies there broken and greyed out, the plank cracked, the mast snapped and
   * the sail in a heap beside it.
   */
  private drawWreck(ctx: CanvasRenderingContext2D, f: VesselFrame2D, g: IceboatGeom): void {
    const s = lieSide(f);
    ctx.save();
    ctx.globalAlpha = 0.85;
    ctx.lineCap = 'round';
    // The plank, cracked in two, one end askew.
    ctx.strokeStyle = WRECK_WOOD;
    ctx.lineWidth = g.plankChord;
    line(ctx, g.plankX, -s * g.hb, g.plankX, s * g.hb * 0.15);
    line(ctx, g.plankX + 0.6, s * g.hb * 0.25, g.plankX + g.hb * 0.25, s * g.hb * 0.95);
    // A runner thrown off on the ice.
    drawRunner(ctx, f, g.plankX - g.runnerLen * 0.3, s * g.hb * 1.15, g.runnerLen, 0.5, 0.8, 0.3, 0.8 * g.size);
    // The hull, greyed.
    ctx.fillStyle = WRECK_HULL;
    ctx.fill(this.hull(g));
    ctx.strokeStyle = 'rgba(40, 46, 52, 0.7)';
    ctx.lineWidth = 0.5;
    ctx.stroke(this.hull(g));
    // The sail in a heap to the side.
    const hx = g.mastX - g.hl * 0.3;
    const hy = s * (g.body + 3 * g.size);
    ctx.fillStyle = 'rgba(206, 212, 218, 0.9)';
    ctx.beginPath();
    ctx.moveTo(hx, hy);
    ctx.lineTo(hx + 3 * g.size, hy + s * 2.5 * g.size);
    ctx.lineTo(hx - 2 * g.size, hy + s * 4.2 * g.size);
    ctx.lineTo(hx - 5 * g.size, hy + s * 1.6 * g.size);
    ctx.closePath();
    ctx.fill();
    // The mast snapped: a stump at its step, the top lying on the ice.
    ctx.strokeStyle = '#7d858d';
    ctx.lineWidth = 0.9 * g.size;
    line(ctx, g.mastX, 0, g.mastX - 1.5, s * 1.2);
    line(ctx, g.mastX - 3, s * 2.4, g.mastX - 3 - g.mastLen * 0.35, s * (2.4 + g.mastLen * 0.3));
    ctx.restore();
    drawMastStep(ctx, g.mastX, 0.9 * g.size);
  }
}

// ---- helpers ------------------------------------------------------------------

function line(ctx: CanvasRenderingContext2D, x0: number, y0: number, x1: number, y1: number): void {
  ctx.beginPath();
  ctx.moveTo(x0, y0);
  ctx.lineTo(x1, y1);
  ctx.stroke();
}

function disc(ctx: CanvasRenderingContext2D, x: number, y: number, r: number): void {
  ctx.beginPath();
  ctx.arc(x, y, r, 0, TAU);
  ctx.fill();
}

/** Side a capsized / wrecked boat lies to: the heel side, else leeward. */
function lieSide(f: VesselFrame2D): number {
  if (Number.isFinite(f.heel) && Math.abs(f.heel) > 0.02) {
    return f.heel > 0 ? 1 : -1;
  }
  return f.leewardSign < 0 ? -1 : 1;
}

/**
 * One runner (a steel blade along the boat) centred at (x, y), yawed by
 * `angle`, `alpha` fading a lifted one, with its shadow on the ice `shadow`
 * units off toward the frame's shadow direction (further the higher it is).
 */
function drawRunner(
  ctx: CanvasRenderingContext2D,
  f: VesselFrame2D,
  x: number,
  y: number,
  len: number,
  angle: number,
  alpha: number,
  shadow: number,
  width: number,
): void {
  const cx = (Math.cos(angle) * len) / 2;
  const cy = (Math.sin(angle) * len) / 2;
  const sx = (Number.isFinite(f.shadowX) ? f.shadowX : 0.62) * shadow;
  const sy = (Number.isFinite(f.shadowY) ? f.shadowY : 0.78) * shadow;
  ctx.save();
  ctx.lineCap = 'round';
  ctx.globalAlpha = 0.45;
  ctx.strokeStyle = RUNNER_SHADOW;
  ctx.lineWidth = width;
  line(ctx, x - cx + sx, y - cy + sy, x + cx + sx, y + cy + sy);
  ctx.globalAlpha = clamp(alpha, 0.2, 1);
  ctx.strokeStyle = ICE_BLADE;
  ctx.lineWidth = width;
  line(ctx, x - cx, y - cy, x + cx, y + cy);
  ctx.strokeStyle = ICE_STEEL_SHINE;
  ctx.lineWidth = width * 0.3;
  line(ctx, x - cx * 0.9, y - cy * 0.9, x + cx * 0.9, y + cy * 0.9);
  ctx.restore();
}

/** A sailor seen from above: a winter suit and a helmet. */
function drawSailor(ctx: CanvasRenderingContext2D, x: number, y: number, size: number): void {
  const k = Math.min(1.4, 0.75 + 0.25 * size);
  ctx.fillStyle = ICE_CREW_SUIT;
  ctx.beginPath();
  ctx.ellipse(x + 0.9 * k, y, 1.9 * k, 0.95 * k, 0, 0, TAU);
  ctx.fill();
  ctx.fillStyle = ICE_CREW_HELMET;
  disc(ctx, x, y, 0.85 * k);
}

/**
 * Ice dust behind a runner at (x, y): a few small puffs drifting aft and a
 * faint streak, more and bigger with `amount` 0..1 (fillStyle / strokeStyle
 * already set). `seed` staggers the runners' puffs.
 */
function drawIceDust(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  amount: number,
  phase: number,
  seed: number,
  size: number,
): void {
  const k = clamp(amount, 0, 1);
  const drift = phase * 1.6 + seed;
  for (let i = 0; i < 3; i++) {
    const u = (i + (drift - Math.floor(drift))) / 3;
    const px = x - (1 + 9 * u) * (0.5 + 0.5 * k) * size;
    const py = y + Math.sin(phase * 5 + i * 2.1 + seed) * 0.7 * u * size;
    ctx.globalAlpha = 0.6 * k * (1 - u);
    disc(ctx, px, py, (0.35 + 0.9 * u) * (0.6 + 0.6 * k) * size);
  }
  ctx.globalAlpha = 0.3 * k;
  ctx.lineWidth = 0.5 * size;
  line(ctx, x, y, x - (3 + 8 * k) * size, y);
  ctx.globalAlpha = 1;
}

/** Fuselage of the DN and the two-person boat: a slim, pointed shell, squared off at the stern. */
function fuselagePath(g: IceboatGeom): Path2D {
  const p = new Path2D();
  const { hl, bowX, sternX, body } = g;
  p.moveTo(bowX, 0);
  p.bezierCurveTo(bowX - hl * 0.3, -body * 0.5, hl * 0.2, -body, -hl * 0.2, -body);
  p.bezierCurveTo(-hl * 0.6, -body, sternX + hl * 0.05, -body * 0.9, sternX, -body * 0.7);
  p.lineTo(sternX, body * 0.7);
  p.bezierCurveTo(sternX + hl * 0.05, body * 0.9, -hl * 0.6, body, -hl * 0.2, body);
  p.bezierCurveTo(hl * 0.2, body, bowX - hl * 0.3, body * 0.5, bowX, 0);
  p.closePath();
  return p;
}

/** The classic's backbone: a long timber from the stern to the nose, tapering forward. */
function backbonePath(g: IceboatGeom): Path2D {
  const p = new Path2D();
  const { bowX, sternX, body } = g;
  p.moveTo(bowX, -body * 0.55);
  p.lineTo(bowX, body * 0.55);
  p.lineTo(sternX, body);
  p.lineTo(sternX, -body);
  p.closePath();
  return p;
}
