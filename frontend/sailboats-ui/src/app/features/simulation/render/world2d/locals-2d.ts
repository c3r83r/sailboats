// The towns' windsurfers and kiters in the 2D view: drawn with the very same
// board drawing as the players' boards (`Vessels2D`), plus a soft shadow; on
// foot (to and from their houses) as a figure carrying the board. Scenery
// only: no names, no health bars, nothing to hit. Only riders inside the view
// are drawn. Pure canvas helpers (no Angular, no three.js).

import { SailControl, VesselClass, WorldMap } from '../../../../store/simulation/simulation.models';
import { clamp, deg2rad, hashId, hueFromId } from '../../shared/sim-math';
import { BeachConditions, BeachLife, BeachObstacle, LocalRider, beachLifeFor } from '../locals/beach-life';
import { KITE_LINE_LENGTH } from '../sim-render-utils';
import {
  HEEL_FULL_SCALE_DEG,
  SPRITE_UNITS_PER_WORLD_UNIT,
  VesselColors,
  Vessels2D,
  createJumpLift2D,
  createVesselFrame2D,
  jumpLift2D,
  vesselLayout2D,
} from './vessels-2d';
import { WorldView2D } from './world-features-2d';

const SU = SPRITE_UNITS_PER_WORLD_UNIT;
/** Kite lines are shortened so the kite stays within this share of the view (as for the players). */
const KITE_VIEW_FRACTION = 0.45;
/** Phase of the boats' animation per second (the water canvas's `phase`). */
const PHASE_PER_SECOND = 2.4;
const MAX_DT = 0.05;
/** Sails lowered: nothing set. Shared, never mutated. */
const FURLED: Readonly<SailControl> = { deploy: 0, sheet: 0, side: 0 };

/** Draws the beach life of the current lake (and advances it: the 2D view's clock drives it while 2D is shown). */
export class Locals2D {
  private readonly vessels = new Vessels2D();
  private readonly frame = createVesselFrame2D();
  private readonly lift = createJumpLift2D();
  private readonly main: SailControl = { deploy: 1, sheet: 0.8, side: 0 };
  private readonly cond: BeachConditions = { windDirection: 0, windStrength: 0, daylight: 1, waveHeight: 0.4 };
  /** A frozen lake this frame. */
  private winter = false;
  private readonly colors = new Map<string, VesselColors>();
  private readonly lee = new Map<string, number>();
  private readonly drawn = new Set<string>();
  private readonly wasDrawn = (id: string): boolean => this.drawn.has(id);
  private readonly shadows = new WeakMap<CanvasRenderingContext2D, Map<VesselClass, CanvasGradient>>();
  private life: BeachLife | null = null;
  private mapRef: WorldMap | null = null;
  private lastT = Number.NaN;

  constructor(
    /** Seconds on a clock shared by the 2D and 3D views (the beach life outlives either). */
    private readonly clock: () => number = () => performance.now() / 1000,
  ) {}

  /** Riders drawn by the last call. */
  get drawnCount(): number {
    return this.drawn.size;
  }

  /**
   * Advances the beach life and draws every rider inside the view. Call once
   * per frame in the lit-world pass (before the players' boats, so they stay
   * on top). `daylight` 0..1 and `waveHeight` (m) as in the weather.
   */
  draw(
    ctx: CanvasRenderingContext2D,
    view: WorldView2D,
    map: WorldMap | null,
    boats: readonly BeachObstacle[],
    windDirection: number,
    windStrength: number,
    daylight: number,
    waveHeight: number | undefined,
    /** A frozen lake: the riders are on skates, on the ice. */
    winter = false,
  ): void {
    this.winter = winter;
    if (map !== this.mapRef) {
      this.mapRef = map;
      this.life = beachLifeFor(map);
      this.colors.clear();
      this.lee.clear();
    }
    const life = this.life;
    this.drawn.clear();
    if (!life || !(view.ppu > 0)) {
      return;
    }
    const now = this.clock();
    const dt = Number.isFinite(this.lastT) ? clamp(now - this.lastT, 0, MAX_DT) : 1 / 60;
    this.lastT = now;
    const cond = this.cond;
    cond.windDirection = windDirection;
    cond.windStrength = windStrength;
    cond.daylight = daylight;
    cond.waveHeight = waveHeight ?? 0.4;
    // What the canvas shows (a kite's lines past its edge included): out of it is out of sight for the beach life.
    cond.viewX = (view.width / 2 - view.ox) / view.ppu;
    cond.viewY = (view.height / 2 - view.oy) / view.ppu;
    cond.viewRadius = Math.hypot(view.width, view.height) / 2 / view.ppu + KITE_LINE_LENGTH + 1.2;
    life.update(now, cond, boats);

    const scale = view.ppu / SU;
    for (const r of life.riders) {
      if (!r.visible) {
        continue;
      }
      const sx = view.ox + r.x * view.ppu;
      const sy = view.oy + r.y * view.ppu;
      // A kite flies up to a line length away from its rider.
      const pad = (r.vessel === 'kite' && !r.stowed ? KITE_LINE_LENGTH + 1 : 1.2) * view.ppu;
      if (sx < -pad || sy < -pad || sx > view.width + pad || sy > view.height + pad) {
        continue;
      }
      this.drawn.add(r.id);
      this.drawRider(ctx, r, sx, sy, scale, view, dt);
    }
    this.vessels.forgetMissing(this.wasDrawn);
  }

  private drawRider(ctx: CanvasRenderingContext2D, r: LocalRider, sx: number, sy: number, scale: number, view: WorldView2D, dt: number): void {
    const ppu = view.ppu;
    const air = r.airborne && r.jumpHeight > 0.05;
    let x = sx;
    let y = sy;
    let k = 1;
    if (air) {
      const lift = jumpLift2D(r.jumpHeight, -view.shadowX, -view.shadowY, this.lift);
      x += lift.dx * ppu;
      y += lift.dy * ppu;
      k = lift.scale;
      // In the air the shadow stays on the water below, smaller.
      this.drawShadow(ctx, r.vessel, sx, sy, scale * lift.shadowScale, r.heading, 0, view);
    } else {
      this.drawShadow(ctx, r.vessel, sx, sy, scale, r.heading, 1, view);
    }

    const f = this.frame;
    const windAngleLocal = deg2rad(r.windDir) - r.heading;
    // Hysteresis so the rig does not flip sides every frame running dead downwind.
    const lateral = Math.sin(windAngleLocal);
    let lee = this.lee.get(r.id) ?? (lateral < 0 ? -1 : 1);
    if (lateral > 0.08) {
      lee = 1;
    } else if (lateral < -0.08) {
      lee = -1;
    }
    this.lee.set(r.id, lee);
    const main = this.main;
    main.deploy = r.rigDown ? 0 : 1;
    main.sheet = r.sheet;
    f.key = r.id;
    // Winter: the same riders on skates (the ice-board drawings: blades, no spray, no wading).
    f.vessel = this.winter ? (r.vessel === 'kite' ? 'ice_kite' : 'ice_windsurf') : r.vessel;
    f.isPlayer = false;
    f.color = this.colorOf(r.id);
    f.windAngleLocal = windAngleLocal;
    f.leewardSign = lee;
    f.heel = clamp(r.heelDeg / HEEL_FULL_SCALE_DEG, -1.2, 1.2);
    f.speed = r.speed;
    f.rudder = 0;
    f.main = main;
    f.jib = FURLED;
    f.mainState = r.luffing ? 'luff' : r.rigDown ? 'down' : 'trim';
    f.jibState = 'down';
    f.butterfly = false;
    f.sailsDown = false;
    f.sunk = false;
    f.capsized = false;
    f.planing = r.planing;
    f.kiteUp = !r.rigDown;
    f.kiteAngle = r.kiteAngle;
    f.kiteElevation = r.kiteElevation;
    f.kiteZenith = r.kiteElevation >= 80;
    f.rigDown = r.rigDown;
    f.rake = r.rake;
    f.airborne = air;
    f.pitch = r.jumpPitch;
    f.edge = r.edge;
    f.ramp = r.ramp;
    f.walking = r.walking;
    f.ashore = r.ashore;
    f.stowed = r.stowed;
    f.kiteHeading = r.kiteHeading;
    f.kiteSteer = r.kiteSteer;
    f.engineDown = false;
    f.engineOn = false;
    f.throttle = 0;
    f.phase = view.time * PHASE_PER_SECOND;
    f.dt = dt;
    f.scale = scale * k;
    // Scene light in the board's frame (the kite casts its shadow with it).
    const cosH = Math.cos(r.heading);
    const sinH = Math.sin(r.heading);
    f.shadowX = view.shadowX * cosH + view.shadowY * sinH;
    f.shadowY = view.shadowY * cosH - view.shadowX * sinH;
    f.kiteLineMax = (Math.min(view.width, view.height) * KITE_VIEW_FRACTION) / Math.max(scale * k, 1e-6);
    ctx.save();
    ctx.translate(x, y);
    ctx.rotate(r.heading);
    ctx.scale(scale * k, scale * k);
    this.vessels.draw(ctx, f);
    ctx.restore();
  }

  /** Soft shadow under the board (as under the players' boats), offset toward where shadows fall. */
  private drawShadow(
    ctx: CanvasRenderingContext2D,
    vessel: VesselClass,
    x: number,
    y: number,
    scale: number,
    heading: number,
    offsetK: number,
    view: WorldView2D,
  ): void {
    const layout = vesselLayout2D(vessel);
    const off = layout.shadowOffset * scale * offsetK;
    ctx.save();
    ctx.translate(x + view.shadowX * off, y + view.shadowY * off);
    ctx.rotate(heading);
    ctx.scale(scale, scale);
    ctx.fillStyle = this.shadowGradient(ctx, vessel, layout.shadowRadius);
    ctx.beginPath();
    ctx.ellipse(0, 0, layout.shadowLength, layout.shadowBeam, 0, 0, Math.PI * 2);
    ctx.fill();
    ctx.restore();
  }

  /** One radial gradient per vessel class and canvas (in the board's own units, reused every frame). */
  private shadowGradient(ctx: CanvasRenderingContext2D, vessel: VesselClass, radius: number): CanvasGradient {
    let byClass = this.shadows.get(ctx);
    if (!byClass) {
      byClass = new Map();
      this.shadows.set(ctx, byClass);
    }
    let g = byClass.get(vessel);
    if (!g) {
      g = ctx.createRadialGradient(0, 0, 2, 0, 0, radius);
      g.addColorStop(0, 'rgba(3, 12, 22, 0.3)');
      g.addColorStop(1, 'rgba(3, 12, 22, 0)');
      byClass.set(vessel, g);
    }
    return g;
  }

  /** The identity colour of a rider (as the water canvas colours boats: the same hue as the 3D sail). */
  private colorOf(id: string): VesselColors {
    let c = this.colors.get(id);
    if (!c) {
      const hash = hashId(id);
      const woodHue = 28 + (hash % 16);
      const woodLight = 74 + (hash % 6);
      c = {
        light: `hsl(${woodHue}, 46%, ${woodLight}%)`,
        dark: `hsl(${woodHue}, 44%, ${woodLight - 24}%)`,
        edge: `hsl(${woodHue}, 42%, 30%)`,
        flag: `hsl(${hueFromId(id)}, 82%, 56%)`,
      };
      this.colors.set(id, c);
    }
    return c;
  }
}
