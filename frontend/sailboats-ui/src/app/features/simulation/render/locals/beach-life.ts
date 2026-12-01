// Ambient beach life. When the wind is up, small groups of windsurfers and
// kiters come out of their houses in every town, walk to their beach, rig,
// and ride together off it: reaching back and forth across the wind, gybing
// at the ends, now and then a jump. When the wind drops they come in one by
// one, pack up and walk home. Purely client-side scenery (no server, no
// bandwidth, nothing to collide with), but they keep clear of the land, of
// each other and of the players' boats. Deterministic per lake and port seed;
// renderer-agnostic (no three.js): the 2D canvas and the 3D scene only read
// the riders' poses. The clock is injected (`update(t)`), so tests run it fast.
//
// Never a stutter: the lake is worked out in the background, a slice of it
// per frame within a small time budget (the towns nearest the view first),
// and the riders' own step is cheap. Told what the player can see, the life
// never makes anyone appear or vanish in view.

import { LandingKind, WorldMap } from '../../../../store/simulation/simulation.models';
import { clamp, signedAngleDelta } from '../../shared/sim-math';
import { VESSELS } from '../../vessels/vessel-catalog';
import { WIND_DISPLAY_SCALE } from '../../weather/weather-format';
import { WindowVec, kiteHeadingOf, parkedKiteHeading } from '../sim-render-utils';
import { TerrainField, terrainWindFactor } from '../terrain-field';
import { TownLayout, buildTownLayout, builtTownLayouts, mulberry32 } from '../town-layout';
import {
  Job,
  LocalVessel,
  MAX_WALK,
  PlanContext,
  RideArea,
  RiderPlan,
  ShoreDistance,
  TownPlan,
  WaterRoute,
  createPlanContext,
  decodeField,
  gridShapeOk,
  planReach,
  planTownJob,
  plansMayShare,
  sampleHeight,
  townSeed,
} from './beach-plan';

export type { LocalVessel, RideArea, RiderPlan, TownPlan } from './beach-plan';

// Every rider is stepped every frame: Math is looked up once (in a sandboxed
// global, as under the unit tests, every lookup of a global is slow).
const { abs, min, max, floor, ceil, sqrt, cos, sin, asin, atan2, exp, sign, PI } = Math;
const TWO_PI = PI * 2;
const INF = Number.POSITIVE_INFINITY;
const NAN = Number.NaN;
const isFiniteNumber = Number.isFinite;

/** Windsurfers go out from the planing wind, kiters from the kite's minimum (game knots; x2.5 = display knots). */
export const WINDSURF_MIN_WIND = VESSELS.windsurf.planingKnots / WIND_DISPLAY_SCALE;
export const KITE_MIN_WIND = VESSELS.kite.minWindKnots / WIND_DISPLAY_SCALE;
/** A rider comes in once the wind they judge by falls below this share of what took them out. */
export const COME_IN_SHARE = 0.84;
/** Riders judge the wind over this time constant (s): gusts and lulls average out. */
export const WIND_JUDGE_TAU = 25;
/** Riding speed follows the gusts with this time constant (s). */
const WIND_SPEED_TAU = 3;
/** Riders stay in when it is darker than this, and go out again once lighter than the second. */
const DAYLIGHT_IN = 0.25;
const DAYLIGHT_OUT = 0.45;
/** Rigged on the beach, a rider waits this long (s) in a lull before giving up and packing up. */
const GIVE_UP_S = 15;
/**
 * Coming in takes a minute or so; after this long (s) a rider who has not made
 * it slogs the rest of the way along the water whatever the wind, and after
 * the second as well he steps off and wades.
 */
const COME_IN_MAX_S = 90;
const SLOG_MAX_S = 60;
const SLOG_SPEED = 0.6;
/** Once a calm has set in, a rider out of sight is home within this long (s): skipped there. */
const HOME_BY_S = 120;
/** A rider waits on the sand at most this long (s) for someone to get clear of his way into the water. */
const ENTRY_WAIT_S = 10;
/** An area's way through the water reaches this far (world units) past its riding zone. */
const ROUTE_REACH = 10;
/** Barely moving for this long (s) while making for a mark, a rider slogs clear along the way through the water for the second. */
const STUCK_S = 3;
const UNSTICK_S = 2;
/** How far ahead (world units) a way out of the shallows must be free. */
const ESCAPE_PROBE = 0.35;
/** A clock gap longer than this (s, a hidden tab) re-seats everyone as if the player just joined. */
const RESYNC_GAP = 10;
const MAX_STEP = 0.1;
/**
 * Background work (planning the towns, the ways through the water) fills each
 * update up to this long (ms, the riders' step included) - at least one small
 * slice of it however long the riders took. A slice's cost is judged by the
 * longest lately, forgotten by this factor a slice.
 */
const FRAME_BUDGET_MS = 1.2;
const SLICE_MS_DECAY = 0.95;
/** Towns worked out later than this (s) after joining, in view, start at home (their riders come out; nobody appears on the water). */
const SEAT_GRACE_S = 3;
/**
 * Riders waiting to be seated are seated a whole town an update at least,
 * more while the update has taken less than this (ms), this many at most (a
 * crowd stepping off at once would cost a frame).
 */
const SEAT_BUDGET_MS = 0.8;
const SEATS_MAX = 12;
/** Game knots per unit of wind in the board physics (server KNOTS_PER_UNIT). */
const KNOTS_PER_UNIT = 4;
/** The terrain's shelter at an area is worked out again once the wind has turned this much (rad), for so many towns an update at most. */
const SHELTER_SHIFT = PI / 180;
const SHELTER_UPDATES = 4;

// On foot (world units/s): carrying a board on the sand, wading in the shallows.
const WALK_SPEED = 0.26;
const WADE_SPEED = 0.18;
const WALK_TURN_RATE = 5;
/** Coming in, a rider stuck in water this shallow (normalised height) this near his way in (world units) steps off and wades. */
const STANDING_DEPTH = -0.03;
const WADE_REACH = 7;

// Riding (world units, rad, s).
/** Riders keep this far inside the area's clear radius. */
const RIDE_MARGIN = 0.45;
/** Never sail onto ground higher than this (normalised height). */
const RIDE_MAX_HEIGHT = -0.004;
/** Off dead downwind a reach is held between a broad reach and close-hauled (rad). */
const ALPHA_MIN = (35 * PI) / 180;
const ALPHA_MAX = (130 * PI) / 180;
/** A gybe ends on the new side once this far off downwind (rad). */
const GYBE_DONE = (65 * PI) / 180;
/** Turning (rad/s): a reach's corrections, a gybe at most, a tack; how fast the turn rate itself follows (1/s). */
const REACH_TURN = 0.6;
const GYBE_TURN_MAX = 2.2;
const TACK_TURN = 1.3;
/** Through a gybe the board keeps this share of its speed. */
const GYBE_SPEED_SHARE = 0.65;
const TURN_EASE = 6;
/** A gybe or tack that has not come round after this long (s, blocked by the shore) is given up. */
const MANOEUVRE_MAX_S = 6;
/** A gybe waits for a busy turning zone at most this far past the end of the lane (world units). */
const GYBE_HOLD = 1.2;
/** Beating to a mark, tack (or gybe, running) once it lies this far over on the other side (rad). */
const BEAT_MARGIN = (20 * PI) / 180;
/** Boards are kept at least this far apart (world units), eased apart at most this fast (units/s). */
const MIN_SEPARATION = 0.7;
const SEPARATION_RATE = 1.5;
/** ... and at least this far from a boat's centre (a yacht is 1.5 long, a board 0.6). */
const BOAT_KEEP_OUT = 1.25;
/** Another rider this close (world units) is steered away from directly, turning up to this much quicker (rad/s). */
const CLOSE_RANGE = 1.2;
const AVOID_TURN = 0.9;
/** Acceleration / braking (units/s^2). */
const ACCEL = 0.8;
const BRAKE = 1.4;
/** Keep-clear radii (world units) for another rider and for a boat. */
const RIDER_CLEARANCE = 1.6;
const BOAT_CLEARANCE = 2.8;
/** A lane is re-laid when the wind has shifted this much (rad); its speed follows the wind every so long (s); so many lanes laid per step at most. */
const LANE_SHIFT = (4 * PI) / 180;
const LANE_REFRESH_S = 6;
const LANE_REFRESHES = 3;
/** Lanes are checked for clear water at this spacing (world units). */
const LANE_STEP = 0.4;
/** A shore distance changes at most this fast along a line (the chamfer read bilinearly, with a margin). */
const CLEARANCE_SLOPE = 1.5;
/** In the air a rider floats on at this share of the cruising speed. */
const AIR_SPEED_SHARE = 0.5;
/** Spots tried along the lane for a rider found on the water on joining. */
const SEAT_TRIES = 8;

// Jumps (metres, m/s, deg).
const G = 9.81;
const KITE_LIFT_OVERHEAD = 0.55;
const KITE_LIFT_REDIRECT = 0.3;
const KITE_POP_ELEVATION = 70;
const WS_LIFT = 0.1;
const WS_NOSE_DROP = 14;
const LANDING_SHOW_S = 1.6;
const JUMP_HEIGHT_MAX = 10;

// Kite on the wind window (deg, deg/s): moved calmly round its clock; its
// leading edge points the way it goes, parked level into the wind (wingtip
// over wingtip), from this clock rate (deg/s) on wholly the way it goes.
const KITE_CLOCK_RATE = 36;
const KITE_SEND_RATE = 140;
const KITE_REDIRECT_RATE = 120;
const KITE_NOSE_MOVING = 20;
const KITE_LANDING_CLOCK = 80;
const KITE_TRAVEL_R = 0.9;
const KITE_LAUNCH_S = 4.5;
const WS_UPHAUL_S = 1.6;

export type RiderState =
  | 'home'
  | 'walkOut'
  | 'rig'
  | 'launch'
  | 'ride'
  | 'comeIn'
  | 'wadeIn'
  | 'derig'
  | 'walkHome';

/** What the renderers read of one local rider (updated in place every frame). */
export interface LocalRider {
  readonly id: string;
  readonly vessel: LocalVessel;
  readonly townId: string;
  readonly state: RiderState;
  /** Out of the house (drawn at all). */
  readonly visible: boolean;
  readonly x: number;
  readonly y: number;
  /** Heading (rad, simulation convention: 0 = +x, PI/2 = +y). */
  readonly heading: number;
  /** World units per second. */
  readonly speed: number;
  /** Direction the wind blows toward at the rider (deg). */
  readonly windDir: number;
  /** Heel like the server's (deg, + = toward starboard). */
  readonly heelDeg: number;
  /** On foot (on the sand when `ashore`, else wading). */
  readonly walking: boolean;
  readonly ashore: boolean;
  /** Only the board carried (the rig / kite packed away): on the way to or from the house. */
  readonly stowed: boolean;
  /** Rig / kite lying on the sand or in the water. */
  readonly rigDown: boolean;
  /** Windsurf: the sail held up flagging (uphauling). */
  readonly luffing: boolean;
  /** Windsurf sheet / kite bar 0..1. */
  readonly sheet: number;
  /** Windsurf rig rake -1..1 (+ = toward the tail). */
  readonly rake: number;
  readonly planing: boolean;
  readonly airborne: boolean;
  /** Height above the water (m) and board pitch (deg, + = nose up) in a jump. */
  readonly jumpHeight: number;
  readonly jumpPitch: number;
  /** Landing verdict for a moment after touchdown, else null. */
  readonly landing: LandingKind | null;
  /** Kite edge tension / windsurf wave face ahead, 0..1. */
  readonly edge: number;
  readonly ramp: number;
  /** Kite on its wind window, as the server sends it (deg). */
  readonly kiteAngle: number;
  readonly kiteElevation: number;
  readonly kiteHeading: number;
  readonly kiteSteer: number;
}

/** The weather the riders go by, and what the player can see. */
export interface BeachConditions {
  /** Lake wind: direction it blows toward (deg) and strength (game knots, the snapshot's `windStrength`). */
  windDirection: number;
  windStrength: number;
  /** 0 = night .. 1 = day (default 1): nobody rides in the dark. */
  daylight?: number;
  /** Open-lake wave height (m, default 0.4): bigger waves, higher windsurf jumps. */
  waveHeight?: number;
  /**
   * What the player can see: anything within `viewRadius` (world units) of
   * (`viewX`, `viewY`) may be on screen. The towns nearest it are worked out
   * first, and only riders outside it are ever skipped ahead. Left out, all of
   * the lake may be seen.
   */
  viewX?: number;
  viewY?: number;
  viewRadius?: number;
}

/** Something to keep clear of (a `BoatState` fits). */
export interface BeachObstacle {
  x: number;
  y: number;
  /** Heading (deg) and speed (world units/s), to see where it is going. */
  heading?: number;
  speed?: number;
  sunk?: boolean;
}

/** One rider: the public pose plus the simulation's own state. */
class Rider implements LocalRider {
  state: RiderState = 'home';
  visible = false;
  x: number;
  y: number;
  heading = 0;
  speed = 0;
  windDir = 0;
  heelDeg = 0;
  walking = true;
  ashore = true;
  stowed = true;
  rigDown = true;
  luffing = false;
  sheet = 0.8;
  rake = 0;
  planing = false;
  airborne = false;
  jumpHeight = 0;
  jumpPitch = 0;
  landing: LandingKind | null = null;
  edge = 0;
  ramp = 0;
  kiteAngle = 0;
  kiteElevation = 0;
  kiteHeading = 0;
  kiteSteer = 0;

  readonly id: string;
  readonly vessel: LocalVessel;
  readonly townId: string;
  readonly rand: () => number;
  /** Wind (game knots) this rider goes out at; comes in below COME_IN_SHARE of it. */
  readonly outWind: number;
  readonly speedK: number;
  readonly walkK: number;
  /** Lane across the area (-1 upwind .. 1 downwind), set per area so a group spreads out. */
  laneF = 0;
  /** Planned but not seated yet (waits at home, unseen, not stepped). */
  pending = true;
  /** Conditions good enough for this rider (with hysteresis), and since when they have not been (NaN: they are). */
  ok = false;
  badSince = NAN;
  /** Pending decision (go out / come in) at this time (NaN: none). */
  decideAt = NAN;
  /** Time left in a timed state (rigging, packing up, launching). */
  timer = 0;
  /** Sub-phase of launch / come-in. */
  phase = 0;
  /** Distance along the walk and the current segment. */
  s = 0;
  seg = 0;
  // Riding: the lane (offset downwind of the area's centre) and how far it runs each way
  // across the wind, the turning radius of a gybe and the cruising speed, for the wind
  // direction `laneWind` (refreshed as it shifts; -Infinity: a lane is needed now).
  lane = 0;
  legPlus = 1;
  legMinus = 1;
  radius = 0.5;
  cruise = 1;
  laneWind = 0;
  laneAt = -INF;
  /** The lane as last laid: clear water each way (world units) for a gybe of `laidRadius`. */
  extPlus = 1;
  extMinus = 1;
  laidRadius = 0.5;
  tack = 1;
  /** In a gybe or (beating in) a tack: turning `turnDir` until on `turnEndSide`, since `turnStart`. */
  turning = false;
  tacking = false;
  turnDir = 0;
  turnEndSide = 0;
  turnStart = 0;
  turnRate = 0;
  /** Navigating: the straight line to the mark is not clear, so along the way through the water (checked at `checkAt`). */
  routed = false;
  checkAt = 0;
  /** Pushed off the lane: sailing back to it. */
  returning = false;
  /** Waiting on the sand for the way into the water to clear, since (NaN: not waiting). */
  waitSince = NAN;
  /** Barely moving while navigating since (NaN: moving), and slogging clear (on `escapeHeading`) until. */
  stuckSince = NAN;
  unstickUntil = 0;
  escapeHeading = 0;
  // Kite window: clock angle (deg, 0 = zenith, + = rider's right), radius 0..1, rate (deg/s).
  kiteSide = 1;
  clock = KITE_LANDING_CLOCK;
  clockRate = 0;
  wr = 0.99;
  sending = false;
  // Jumps.
  nextJumpAt = 0;
  vz = 0;
  peak = 0;
  popAt = NAN;
  landingUntil = 0;

  constructor(
    readonly plan: RiderPlan,
    readonly town: TownLife,
  ) {
    this.id = plan.id;
    this.vessel = plan.vessel;
    this.townId = town.plan.townId;
    this.rand = mulberry32(plan.seed);
    const base = plan.vessel === 'kite' ? KITE_MIN_WIND : WINDSURF_MIN_WIND;
    this.outWind = base * (0.94 + 0.18 * this.rand());
    this.speedK = 0.9 + 0.18 * this.rand();
    this.walkK = 0.9 + 0.2 * this.rand();
    this.x = plan.path[0];
    this.y = plan.path[1];
  }
}

/** One town's group and the wind at its riding area. */
class TownLife {
  readonly riders: Rider[] = [];
  /** Wind at the area (game knots): judged over WIND_JUDGE_TAU, and the gusty one that sets the speed. */
  judged = 0;
  gusty = 0;
  seated = false;
  /** Worked out in view after joining: its riders start at home whatever the wind. */
  seatHome = false;
  /** The terrain's shelter at the area for the wind from `shelterDir` (rad). */
  shelter = 1;
  shelterDir = NAN;

  constructor(
    readonly plan: TownPlan,
    /** Everyone who rides in the same area (this town's group and any sharing it). */
    readonly area: Rider[],
    /** The town's port index. */
    readonly index: number,
  ) {}
}

/** A way through the water being worked out for an area. */
interface RouteJob {
  readonly area: RideArea;
  readonly toBeach: boolean;
  readonly route: WaterRoute;
}

/** Riders of every town (fixed once planned). */
export class BeachLife {
  /** Every rider of the map, in port order (grows only while the towns are being planned). */
  readonly riders: LocalRider[] = [];
  private readonly all: Rider[] = [];
  /** Towns with riders, in port order. */
  private readonly towns: TownLife[] = [];
  /** The lake (set once its heights are decoded: before anyone exists). */
  private field!: TerrainField;
  private shore!: ShoreDistance;
  private ctx: PlanContext | null = null;
  private layouts: TownLayout[] | null;
  /** Per town (port index): how far its riding may lie, and whether it is planned. */
  private reach: number[] = [];
  private townDone: boolean[] = [];
  /** Background work: decoding the lake, then the towns one by one, and the ways through the water. */
  private init: Job<boolean> | null;
  private planning: { index: number; job: Job<TownPlan | null> } | null = null;
  private readonly routeJobs: RouteJob[] = [];
  private readonly centreRoutes = new Map<RideArea, WaterRoute>();
  private readonly beachRoutes = new Map<RideArea, WaterRoute>();
  private idle = false;
  private failed = false;
  /** Riders of towns planned since joining, waiting to be seated (a few an update). */
  private readonly seatQueue: Rider[] = [];
  /** Riders by area (the same arrays as the towns' `area`), and the arrays alone for the per-step passes. */
  private readonly areaRiders = new Map<RideArea, Rider[]>();
  private readonly areaLists: Rider[][] = [];
  private lastT = NAN;
  private firstT = 0;
  private now = 0;
  private laneBudget = LANE_REFRESHES;
  // Conditions of the current update.
  private windDeg = 0;
  private windRad = 0;
  private wx = 1;
  private wy = 0;
  private windGame = 0;
  private daylight = 1;
  private waveHeight = 0.4;
  private viewX = 0;
  private viewY = 0;
  /** Radius of what the player sees (Infinity: unknown, anything may be seen). */
  private viewR = INF;
  private boats: readonly BeachObstacle[] = [];

  /**
   * Nothing is worked out here: the lake's heights (unless `field` is given),
   * its towns (unless `towns`, the map's layouts in port order, are given) and
   * the plans follow in the background of {@link update}, or all at once in
   * {@link planAll}.
   */
  constructor(
    private readonly map: WorldMap,
    field?: TerrainField | null,
    towns?: readonly TownLayout[],
  ) {
    if (field) {
      this.field = field;
    }
    this.layouts = towns ? [...towns] : null;
    this.init = this.initJob(field ?? null);
  }

  /** Every town has been planned (riders no longer change). */
  get planned(): boolean {
    return this.failed || (!this.init && !this.planning && this.townDone.every(Boolean));
  }

  /** The plans of the towns planned so far (only towns that have riders), in port order. */
  get plans(): readonly TownPlan[] {
    return this.towns.map((t) => t.plan);
  }

  /** Works out everything that is left now (the app has it done a slice per frame). */
  planAll(): void {
    while (this.stepJobs()) {
      // next slice
    }
    this.idle = true;
  }

  /**
   * Advances the life on the beaches to time `t` (seconds, any monotonic
   * clock). The first call (and the first after a long gap) seats everyone
   * where the weather puts them: on the water when it is windy, else at home.
   * Each call also does a little of the background work, keeping within a
   * small time budget.
   */
  update(t: number, cond: BeachConditions, boats: readonly BeachObstacle[] = []): void {
    const started = performanceNow();
    this.readConditions(cond);
    this.boats = boats;
    const first = !isFiniteNumber(this.lastT);
    const dt = first ? 0 : t - this.lastT;
    this.lastT = t;
    this.now = t;
    if (first) {
      this.firstT = t;
    }
    const gap = dt > RESYNC_GAP;
    if (gap) {
      // Back after a long pause: everyone is seated again where the weather puts them.
      this.seatQueue.length = 0;
      this.reseat = true;
      for (const town of this.towns) {
        town.seated = false;
        for (const r of town.riders) {
          r.pending = true;
        }
      }
    }
    if (!first && !gap && dt > 0) {
      this.shelterBudget = SHELTER_UPDATES;
      for (const town of this.towns) {
        const w = this.localWind(town, true);
        town.judged += (w - town.judged) * (1 - exp(-dt / WIND_JUDGE_TAU));
        town.gusty += (w - town.gusty) * (1 - exp(-dt / WIND_SPEED_TAU));
      }
      let left = dt;
      let at = t - dt;
      while (left > 1e-9) {
        const h = min(MAX_STEP, left);
        at += h;
        this.now = at;
        this.laneBudget = LANE_REFRESHES;
        for (const r of this.all) {
          this.stepRider(r, h);
        }
        this.separate(h);
        left -= h;
      }
      this.now = t;
    }
    this.seatSome(started);
    if (first || dt > 0) {
      this.work(started);
    }
  }

  /** Wind (game knots) a town's riders feel at their area: the lake wind in the terrain's shelter. */
  localWindAt(townId: string): number {
    const town = this.towns.find((tw) => tw.plan.townId === townId);
    return town ? this.localWind(town) : 0;
  }

  // ---- background work ---------------------------------------------------------------

  /**
   * Background work, slice after slice while the next one (as long as the
   * longest lately) still ends within the update's budget; at least one.
   */
  private work(started: number): void {
    if (this.idle) {
      return;
    }
    const deadline = started + FRAME_BUDGET_MS;
    let at = performanceNow();
    do {
      if (!this.stepJobs()) {
        this.idle = true;
        return;
      }
      const end = performanceNow();
      this.sliceMs = max(end - at, this.sliceMs * SLICE_MS_DECAY);
      at = end;
    } while (at + this.sliceMs < deadline);
  }

  /** How long a slice of background work takes (ms): the longest lately, slowly forgotten. */
  private sliceMs = 0;

  /**
   * One slice of the most pressing work: the lake first, then the ways
   * through the water of the areas already ridden, then the next town.
   * False once nothing is left.
   */
  private stepJobs(): boolean {
    if (this.init) {
      const r = this.init.next();
      if (r.done) {
        this.init = null;
        this.failed = !r.value;
      }
      return !this.failed;
    }
    if (this.failed) {
      return false;
    }
    const job = this.routeJobs[0];
    if (job) {
      if (job.route.step()) {
        this.routeJobs.shift();
        (job.toBeach ? this.beachRoutes : this.centreRoutes).set(job.area, job.route);
      }
      return true;
    }
    const ctx = this.ctx as PlanContext;
    if (!this.planning) {
      const k = this.pickTown();
      if (k < 0) {
        return false;
      }
      const port = ctx.map.ports?.[k];
      if (!port) {
        this.townDone[k] = true;
        return true;
      }
      this.planning = { index: k, job: planTownJob(ctx, ctx.towns[k], townSeed(ctx.map.seed, port.seed)) };
    }
    const r = this.planning.job.next();
    if (r.done) {
      const k = this.planning.index;
      this.planning = null;
      this.townDone[k] = true;
      if (r.value) {
        this.addTown(k, r.value);
      }
    }
    return true;
  }

  /**
   * Decodes the lake, lays out its towns and measures the distance to its
   * shores, a slice at a time. The views have decoded the lake and laid out
   * its towns already (to draw them): those are taken as they are.
   */
  private *initJob(given: TerrainField | null): Job<boolean> {
    const grid = this.map.grid;
    let field = given ?? TerrainField.decoded(grid) ?? null;
    if (!field) {
      field = gridShapeOk(grid) ? yield* decodeField(grid) : null;
      if (!field) {
        return false;
      }
    }
    this.field = field;
    if (!this.layouts) {
      const built = builtTownLayouts(this.map);
      if (built) {
        this.layouts = built;
      } else {
        const layouts: TownLayout[] = [];
        for (const port of this.map.ports ?? []) {
          layouts.push(buildTownLayout(port, field));
          yield;
        }
        this.layouts = layouts;
      }
    }
    const shore = ShoreDistance.lazy(field);
    while (!shore.step()) {
      yield;
    }
    this.shore = shore;
    const ctx = createPlanContext(this.map, field, this.layouts, shore);
    this.ctx = ctx;
    this.reach = ctx.towns.map((town) => planReach(ctx, town));
    this.townDone = ctx.towns.map(() => false);
    return true;
  }

  /**
   * The town to plan next: the one nearest the view (in port order when the
   * view is not known) - unless a town before it in port order may ride the
   * same water, which then goes first, so the plan comes out the same in any
   * order. -1 when every town is planned.
   */
  private pickTown(): number {
    const ctx = this.ctx as PlanContext;
    const towns = ctx.towns;
    const done = this.townDone;
    let k = -1;
    if (this.viewR < INF) {
      let best = INF;
      for (let i = 0; i < towns.length; i++) {
        const d = done[i] ? INF : dist(towns[i].plazaX - this.viewX, towns[i].plazaY - this.viewY);
        if (d < best) {
          best = d;
          k = i;
        }
      }
    } else {
      k = done.indexOf(false);
    }
    if (k < 0) {
      return -1;
    }
    for (let j = 0; j < k; j++) {
      if (!done[j] && plansMayShare(ctx, towns[j], this.reach[j], towns[k], this.reach[k])) {
        k = j;
        j = -1; // and look again below that one
      }
    }
    return k;
  }

  /** A town planned: its riders join (in port order), then the ways through the water of its area are worked out. */
  private addTown(index: number, plan: TownPlan): void {
    let list = this.areaRiders.get(plan.area);
    const fresh = !list;
    if (!list) {
      list = [];
      this.areaRiders.set(plan.area, list);
      this.areaLists.push(list);
    }
    const life = new TownLife(plan, list, index);
    for (const rp of plan.riders) {
      life.riders.push(new Rider(rp, life));
    }
    let at = this.towns.findIndex((t) => t.index > index);
    if (at < 0) {
      at = this.towns.length;
    }
    let before = 0;
    for (let i = 0; i < at; i++) {
      before += this.towns[i].riders.length;
    }
    this.towns.splice(at, 0, life);
    this.all.splice(before, 0, ...life.riders);
    this.riders.splice(before, 0, ...life.riders);
    let inArea = list.findIndex((r) => r.town.index > index);
    if (inArea < 0) {
      inArea = list.length;
    }
    list.splice(inArea, 0, ...life.riders);
    // Riders sharing an area spread over lanes across it (towns interleaved).
    const order = list.slice().sort((a, b) => laneKey(a.id) - laneKey(b.id));
    order.forEach((r, slot) => {
      const n = order.length;
      const jitter = (fract(laneKey(r.id) * 0.000123) - 0.5) * (0.9 / n);
      r.laneF = clamp(-1 + (2 * (slot + 0.5)) / n + jitter, -1, 1);
    });
    if (fresh) {
      this.queueRoute(plan.area, false);
    }
    this.queueRoute(plan.area, true); // (again) with this town's ways in
    if (isFiniteNumber(this.lastT)) {
      // Seated over the next updates, a few at a time (until then they wait at home, unseen).
      this.judgeSeat(life, false);
      this.seatQueue.push(...life.riders);
    }
  }

  /** Has the way to an area's centre, or to every rider's way into the water there, worked out. */
  private queueRoute(area: RideArea, toBeach: boolean): void {
    const targets: number[] = [];
    if (toBeach) {
      for (const o of this.areaRiders.get(area) ?? []) {
        targets.push(o.plan.entryX, o.plan.entryY);
      }
    } else {
      targets.push(area.cx, area.cy);
    }
    const stale = this.routeJobs.findIndex((j) => j.area === area && j.toBeach === toBeach);
    if (stale >= 0) {
      this.routeJobs.splice(stale, 1);
    }
    const route = new WaterRoute(this.field, this.shore, area.cx, area.cy, laneZone(area) + ROUTE_REACH, targets);
    this.routeJobs.push({ area, toBeach, route });
  }

  // ---- seating -----------------------------------------------------------------------

  /**
   * Seats riders waiting for it: those of the towns planned before joining
   * (or of every town after a long pause), the nearest the view first, and of
   * the towns planned since. A town an update at least, more while the
   * update's budget lasts.
   */
  private seatSome(started: number): void {
    if (this.towns.some((town) => !town.seated)) {
      const unseated = this.towns.filter((town) => !town.seated);
      if (this.viewR < INF) {
        const d = (town: TownLife): number => dist(town.plan.area.cx - this.viewX, town.plan.area.cy - this.viewY);
        unseated.sort((a, b) => d(a) - d(b));
      }
      // Ahead of the towns planned since: these were out (or not) the moment the player arrived.
      const waiting: Rider[] = [];
      for (const town of unseated) {
        this.judgeSeat(town, this.reseat);
        waiting.push(...town.riders);
      }
      this.seatQueue.unshift(...waiting);
      this.reseat = false;
    }
    // The first town in the queue whole (its riders queue together), then more while the budget lasts.
    const first = this.seatQueue.length > 0 ? this.seatQueue[0].town : null;
    for (let n = 0; this.seatQueue.length > 0; n++) {
      const r = this.seatQueue[0];
      if (r.town !== first && (n >= SEATS_MAX || performanceNow() - started >= SEAT_BUDGET_MS)) {
        break;
      }
      this.seatQueue.shift();
      this.seatRider(r);
    }
  }

  /** Seating everyone again after a long pause (anywhere the weather puts them). */
  private reseat = false;

  /**
   * The wind a town's riders are seated in (on joining, or after a long pause:
   * `anywhere`), and whether they start at home whatever it is: a town worked
   * out later, in view, does.
   */
  private judgeSeat(town: TownLife, anywhere: boolean): void {
    town.seated = true;
    town.judged = town.gusty = this.localWind(town);
    town.seatHome = !anywhere && this.now - this.firstT > SEAT_GRACE_S && this.townInView(town);
  }

  private seatRider(r: Rider): void {
    const town = r.town;
    r.pending = false;
    r.ok = town.judged >= r.outWind && this.daylight >= DAYLIGHT_OUT;
    r.badSince = r.ok ? NAN : this.now;
    r.decideAt = NAN;
    if (r.ok && !town.seatHome) {
      this.putOnWater(r);
    } else {
      this.putHome(r);
    }
  }

  private putHome(r: Rider): void {
    r.state = 'home';
    r.visible = false;
    r.s = 0;
    r.seg = 0;
    r.x = r.plan.path[0];
    r.y = r.plan.path[1];
    r.speed = 0;
    r.airborne = false;
    r.jumpHeight = 0;
    r.sending = false;
    r.landing = null;
    this.onFoot(r, true, true);
  }

  /** Somewhere on the rider's lane (laid in full), reaching across the wind, the kite up. */
  private putOnWater(r: Rider): void {
    const area = r.town.plan.area;
    r.laneAt = -INF;
    this.refreshLane(r, true);
    r.tack = r.rand() < 0.5 ? 1 : -1;
    const ux = -this.wy;
    const uy = this.wx;
    // A spot along the lane, as clear as a few tries find of the boats and of the riders already out.
    let bestX = area.cx;
    let bestY = area.cy;
    let bestRoom = -INF;
    for (let k = 0; k < SEAT_TRIES && bestRoom < 1; k++) {
      const along = -r.legMinus + r.rand() * (r.legMinus + r.legPlus);
      const x = area.cx + ux * along + this.wx * r.lane;
      const y = area.cy + uy * along + this.wy * r.lane;
      if (!(sampleHeight(this.field, x, y) < RIDE_MAX_HEIGHT)) {
        continue;
      }
      const room = this.roomAt(r, x, y);
      if (room > bestRoom) {
        bestRoom = room;
        bestX = x;
        bestY = y;
      }
    }
    r.x = bestX;
    r.y = bestY;
    r.heading = atan2(uy * r.tack, ux * r.tack);
    r.speed = r.cruise;
    r.turnRate = 0;
    r.turning = false;
    r.returning = false;
    r.state = 'ride';
    r.visible = true;
    r.walking = false;
    r.ashore = false;
    r.stowed = false;
    r.rigDown = false;
    r.luffing = false;
    r.airborne = false;
    r.jumpHeight = 0;
    r.jumpPitch = 0;
    r.sending = false;
    r.popAt = NAN;
    r.landing = null;
    r.nextJumpAt = this.now + 3 + 27 * r.rand();
    const side = this.sideOf(r.heading);
    r.kiteSide = side;
    const ride = this.kiteRideSpot(r.town.gusty / KNOTS_PER_UNIT);
    r.clock = side * ride.clock;
    r.wr = ride.r;
    r.clockRate = 0;
    this.writeKite(r, 0);
    r.heelDeg = this.heelTarget(r, r.town.gusty / KNOTS_PER_UNIT);
  }

  /**
   * How free a spot is: the gap to the nearest boat (less its berth) or rider
   * already on the water (less theirs), in world units; < 0 = too close.
   */
  private roomAt(r: Rider, x: number, y: number): number {
    let room = INF;
    for (const b of this.boats) {
      if (!b.sunk) {
        room = min(room, dist(b.x - x, b.y - y) - BOAT_CLEARANCE);
      }
    }
    for (const o of r.town.area) {
      if (o !== r && o.state === 'ride') {
        room = min(room, dist(o.x - x, o.y - y) - RIDER_CLEARANCE);
      }
    }
    return room;
  }

  private readConditions(cond: BeachConditions): void {
    const dir = isFiniteNumber(cond.windDirection) ? cond.windDirection : 0;
    this.windDeg = dir;
    this.windRad = (dir * PI) / 180;
    this.wx = cos(this.windRad);
    this.wy = sin(this.windRad);
    this.windGame = isFiniteNumber(cond.windStrength) ? max(0, cond.windStrength) : 0;
    const day = cond.daylight;
    this.daylight = day !== undefined && isFiniteNumber(day) ? clamp(day, 0, 1) : 1;
    const waves = cond.waveHeight;
    this.waveHeight = waves !== undefined && isFiniteNumber(waves) ? max(0, waves) : 0.4;
    const { viewX, viewY, viewRadius } = cond;
    if (viewX !== undefined && viewY !== undefined && viewRadius !== undefined && isFiniteNumber(viewX) && isFiniteNumber(viewY) && viewRadius >= 0) {
      this.viewX = viewX;
      this.viewY = viewY;
      this.viewR = viewRadius;
    } else {
      this.viewR = INF;
    }
  }

  /** (x, y) may be on screen, `pad` world units round it included. */
  private inView(x: number, y: number, pad = 0): boolean {
    if (this.viewR === INF) {
      return true;
    }
    const r = this.viewR + pad;
    const dx = x - this.viewX;
    const dy = y - this.viewY;
    return dx * dx + dy * dy <= r * r;
  }

  /** Somewhere a town's riders walk or ride may be on screen. */
  private townInView(town: TownLife): boolean {
    const { area, beach } = town.plan;
    return this.inView(area.cx, area.cy, laneZone(area) + 2) || this.inView(beach.x, beach.y, MAX_WALK * 1.6 + 2);
  }

  /**
   * The wind at a town's area. The shelter is worked out again as the wind
   * turns - for a few towns an update at most when `budgeted` (the rest a
   * moment later).
   */
  private localWind(town: TownLife, budgeted = false): number {
    const stale = !(abs(angleDelta(town.shelterDir, this.windRad)) < SHELTER_SHIFT);
    if (stale && (!budgeted || !isFiniteNumber(town.shelterDir) || this.shelterBudget-- > 0)) {
      const a = town.plan.area;
      town.shelterDir = this.windRad;
      town.shelter = terrainWindFactor(this.field, a.cx, a.cy, this.wx, this.wy);
    }
    return this.windGame * town.shelter;
  }

  private shelterBudget = 0;

  // ---- the day of one rider --------------------------------------------------------

  private stepRider(r: Rider, dt: number): void {
    if (r.pending) {
      return;
    }
    const town = r.town;
    const comeInWind = r.outWind * COME_IN_SHARE;
    r.ok = r.ok
      ? town.judged >= comeInWind && this.daylight >= DAYLIGHT_IN
      : town.judged >= r.outWind && this.daylight >= DAYLIGHT_OUT;
    if (r.ok) {
      r.badSince = NAN;
    } else if (!isFiniteNumber(r.badSince)) {
      r.badSince = this.now;
    }
    if (!r.ok && r.visible && this.now - r.badSince > HOME_BY_S && !this.inView(r.x, r.y)) {
      this.putHome(r); // long after the calm and out of sight: home by now
      return;
    }
    r.windDir = this.windDeg;
    if (r.landing && this.now >= r.landingUntil) {
      r.landing = null;
    }
    switch (r.state) {
      case 'home':
        if (!r.ok) {
          r.decideAt = NAN;
        } else if (!isFiniteNumber(r.decideAt)) {
          // Not everyone drops everything the moment it picks up.
          r.decideAt = this.now + 8 + 70 * r.rand() * r.rand();
        } else if (this.now >= r.decideAt) {
          r.decideAt = NAN;
          r.state = 'walkOut';
          r.visible = true;
          r.s = 0;
          r.seg = 0;
          this.onFoot(r, true, true);
          r.heading = this.pathHeading(r, 1);
        }
        break;
      case 'walkOut':
        this.onFoot(r, true, true);
        if (this.walkPath(r, dt, 1)) {
          r.state = 'rig';
          r.timer = r.vessel === 'kite' ? 20 + 18 * r.rand() : 14 + 14 * r.rand();
          this.standOnBeach(r, dt);
        }
        break;
      case 'rig':
        this.standOnBeach(r, dt);
        r.timer -= dt;
        if (r.timer <= 0) {
          if (r.ok) {
            this.startLaunch(r);
          } else if (this.now - r.badSince >= GIVE_UP_S) {
            // It died while they were rigging: pack up again.
            r.state = 'derig';
            r.timer = 6 + 6 * r.rand();
          }
          // (A lull: wait on the beach for the wind to come back.)
        }
        break;
      case 'launch':
        this.launch(r, dt);
        break;
      case 'ride':
        if (r.ok) {
          r.decideAt = NAN;
        } else if (!isFiniteNumber(r.decideAt)) {
          // Staggered: one after another, not all at once.
          r.decideAt = this.now + 3 + 18 * r.rand();
        } else if (this.now >= r.decideAt && !r.airborne && !r.sending) {
          r.decideAt = NAN;
          r.state = 'comeIn';
          r.checkAt = 0;
          r.timer = 0;
        }
        this.ride(r, dt, false);
        break;
      case 'comeIn':
        r.timer += dt;
        if (r.timer > COME_IN_MAX_S + SLOG_MAX_S && !r.airborne) {
          this.stepOff(r); // still not in: off the board, wade the rest
        } else {
          this.ride(r, dt, true);
        }
        break;
      case 'wadeIn':
        // Stepped off further out: through the shallows to his way in first, then up the beach.
        if (r.phase === 0 && (dist(r.plan.entryX - r.x, r.plan.entryY - r.y) < 0.6 || this.wadeTo(r, dt, r.plan.entryX, r.plan.entryY))) {
          r.phase = 1;
        }
        if (r.phase === 1 && this.wadeTo(r, dt, this.rigX(r), this.rigY(r))) {
          r.state = 'derig';
          r.timer = 8 + 8 * r.rand();
          this.standOnBeach(r, dt);
        }
        break;
      case 'derig':
        this.standOnBeach(r, dt);
        r.timer -= dt;
        if (r.timer <= 0) {
          r.state = 'walkHome';
          r.s = r.plan.along[r.plan.along.length - 1];
          r.seg = max(0, r.plan.along.length - 2);
          this.onFoot(r, true, true);
        }
        break;
      case 'walkHome':
        this.onFoot(r, true, true);
        if (this.walkPath(r, dt, -1)) {
          this.putHome(r); // in through the front door
        }
        break;
    }
  }

  /** Board under the arm (`stowed`: the rig / kite packed) or with the gear on the sand. */
  private onFoot(r: Rider, rigDown: boolean, stowed: boolean): void {
    r.walking = true;
    r.stowed = stowed;
    r.rigDown = rigDown;
    r.luffing = false;
    r.planing = false;
    r.airborne = false;
    r.jumpHeight = 0;
    r.jumpPitch = 0;
    r.edge = 0;
    r.ramp = 0;
    r.heelDeg = 0;
    r.turnRate = 0;
    r.ashore = sampleHeight(this.field, r.x, r.y) > 0;
  }

  /** At the rigging spot, gear on the sand, facing the water. */
  private standOnBeach(r: Rider, dt: number): void {
    r.x = this.rigX(r);
    r.y = this.rigY(r);
    r.speed = 0;
    this.onFoot(r, true, false);
    const beach = r.town.plan.beach;
    r.heading = turnToward(r.heading, atan2(beach.ny, beach.nx), WALK_TURN_RATE * dt);
    if (r.vessel === 'kite') {
      r.kiteSide = this.sideOf(atan2(beach.ny, beach.nx));
      r.clock = r.kiteSide * KITE_LANDING_CLOCK;
      r.wr = 0.99;
      r.clockRate = 0;
      this.writeKite(r, 0);
    }
  }

  private rigX(r: Rider): number {
    return r.plan.path[r.plan.path.length - 2];
  }

  private rigY(r: Rider): number {
    return r.plan.path[r.plan.path.length - 1];
  }

  /** Walks the planned path forward (to the beach) or back (home). True on arrival. */
  private walkPath(r: Rider, dt: number, dir: 1 | -1): boolean {
    const { path, along } = r.plan;
    const total = along[along.length - 1];
    const speed = (r.ashore ? WALK_SPEED : WADE_SPEED) * r.walkK;
    r.s = clamp(r.s + dir * speed * dt, 0, total);
    r.speed = speed;
    let seg = r.seg;
    while (seg < along.length - 2 && along[seg + 1] < r.s) seg++;
    while (seg > 0 && along[seg] > r.s) seg--;
    r.seg = seg;
    const len = along[seg + 1] - along[seg];
    const f = len > 1e-6 ? (r.s - along[seg]) / len : 1;
    const ax = path[2 * seg];
    const ay = path[2 * seg + 1];
    const bx = path[2 * seg + 2];
    const by = path[2 * seg + 3];
    r.x = ax + (bx - ax) * f;
    r.y = ay + (by - ay) * f;
    if (len > 1e-6) {
      r.heading = turnToward(r.heading, atan2((by - ay) * dir, (bx - ax) * dir), WALK_TURN_RATE * dt);
    }
    return dir > 0 ? r.s >= total : r.s <= 0;
  }

  /** Heading of the walk's first (dir 1) or last (dir -1) leg. */
  private pathHeading(r: Rider, dir: 1 | -1): number {
    const p = r.plan.path;
    if (dir > 0) {
      return atan2(p[3] - p[1], p[2] - p[0]);
    }
    const n = p.length;
    return atan2(p[n - 3] - p[n - 1], p[n - 4] - p[n - 2]);
  }

  /** Walks / wades straight to (tx, ty). True on arrival. */
  private wadeTo(r: Rider, dt: number, tx: number, ty: number): boolean {
    r.ashore = sampleHeight(this.field, r.x, r.y) > 0;
    const speed = (r.ashore ? WALK_SPEED : WADE_SPEED) * r.walkK;
    const dx = tx - r.x;
    const dy = ty - r.y;
    const d = dist(dx, dy);
    const stepLen = speed * dt;
    r.speed = speed;
    if (d <= stepLen) {
      r.x = tx;
      r.y = ty;
      return true;
    }
    r.x += (dx / d) * stepLen;
    r.y += (dy / d) * stepLen;
    r.heading = turnToward(r.heading, atan2(dy, dx), WALK_TURN_RATE * dt);
    return false;
  }

  // ---- launching ----------------------------------------------------------------------

  private startLaunch(r: Rider): void {
    r.state = 'launch';
    r.phase = 0;
    r.waitSince = NAN;
    r.timer = r.vessel === 'kite' ? KITE_LAUNCH_S : 0;
    if (r.vessel === 'kite') {
      // The kite goes up from the edge of the window on the side it lies.
      r.clock = r.kiteSide * KITE_LANDING_CLOCK;
      r.wr = 0.99;
      r.clockRate = 0;
    }
  }

  /**
   * Kite: the kite climbs from the window's edge while the rider holds the bar
   * on the sand, then he wades in with it flying. Windsurf: he wades in with
   * the rig, uphauls it (flagging) and sheets in.
   */
  private launch(r: Rider, dt: number): void {
    const windU = r.town.gusty / KNOTS_PER_UNIT;
    if (r.vessel === 'kite') {
      this.onFoot(r, false, false);
      const ride = this.kiteRideSpot(windU);
      this.flyKite(r, dt, r.kiteSide * ride.clock, ride.r, KITE_CLOCK_RATE * 0.8);
      if (r.phase === 0) {
        r.speed = 0;
        r.timer -= dt;
        if (r.timer <= 0 && !this.entryBusy(r)) {
          r.phase = 1; // kite up and the way in clear: in he goes
        }
      } else if (this.wadeTo(r, dt, r.plan.entryX, r.plan.entryY)) {
        this.startRiding(r);
      }
      return;
    }
    if (r.phase === 0) {
      this.onFoot(r, true, false);
      const onTheSand = dist(r.x - this.rigX(r), r.y - this.rigY(r)) < 0.05;
      if (onTheSand && this.entryBusy(r)) {
        r.speed = 0; // someone is right where he goes in: wait for him to get clear
      } else if (this.wadeTo(r, dt, r.plan.entryX, r.plan.entryY)) {
        r.phase = 1;
        r.timer = WS_UPHAUL_S;
      }
      return;
    }
    // Uphauling: standing on the board, the sail up but flagging, swinging the nose round.
    r.walking = false;
    r.ashore = false;
    r.stowed = false;
    r.rigDown = false;
    r.luffing = true;
    r.sheet = 0.2;
    r.speed = 0.05;
    r.heading = turnToward(r.heading, this.launchHeading(r), 1.2 * dt);
    r.timer -= dt;
    if (r.timer <= 0) {
      this.startRiding(r);
    }
  }

  /**
   * Someone else is where this rider would wade in and start (on the water
   * there, or wading through it); after ENTRY_WAIT_S he goes anyway.
   */
  private entryBusy(r: Rider): boolean {
    if (!isFiniteNumber(r.waitSince)) {
      r.waitSince = this.now;
    }
    if (this.now - r.waitSince > ENTRY_WAIT_S) {
      return false;
    }
    const ex = r.plan.entryX;
    const ey = r.plan.entryY;
    for (const o of r.town.area) {
      if (o === r) {
        continue;
      }
      const d = dist(o.x - ex, o.y - ey);
      // Wading out or in, i.e. off his own rigging spot (those waiting on the sand do not count).
      const wading = (o.state === 'wadeIn' || (o.state === 'launch' && o.walking)) && dist(o.x - this.rigX(o), o.y - this.rigY(o)) > 0.05;
      if ((onWater(o) && d < 1.4) || (wading && d < 0.8)) {
        return true;
      }
    }
    r.waitSince = NAN;
    return false;
  }

  /** Off the beach toward the area, on a sailable heading. */
  private launchHeading(r: Rider): number {
    const area = r.town.plan.area;
    const bearing = atan2(area.cy - r.y, area.cx - r.x);
    return this.sailable(bearing, this.sideOf(bearing));
  }

  private startRiding(r: Rider): void {
    r.state = 'ride';
    r.walking = false;
    r.ashore = false;
    r.stowed = false;
    r.rigDown = false;
    r.luffing = false;
    r.speed = max(r.speed, 0.4);
    r.turnRate = 0;
    r.turning = false;
    r.returning = true; // out from the beach to his lane
    const side = this.sideOf(r.heading);
    const ux = -this.wy;
    const uy = this.wx;
    r.tack = cos(r.heading) * ux + sin(r.heading) * uy >= 0 ? 1 : -1;
    r.kiteSide = side;
    r.laneAt = -INF;
    r.nextJumpAt = this.now + 10 + 25 * r.rand();
    r.popAt = NAN;
  }

  // ---- riding -------------------------------------------------------------------------

  /**
   * The rider's lane for the current wind: a line across the wind, offset
   * downwind of the area's centre by the rider's share of the area, running
   * each way as far as the water stays clear for the reach and for the gybe
   * at its end (which carves out downwind of it), within the zone off the
   * beach. The cruising speed follows the wind like the real boards (a little
   * short of flat out) and the length of the lane, so a reach is never over in
   * a couple of seconds. The speed follows the wind every few seconds (each
   * rider at his own moment); the lane itself is laid again only when the wind
   * has shifted or the gybe has grown or shrunk, a few lanes per step at most
   * (the others keep theirs a moment longer). Until a new rider's lane is laid
   * he rides through the middle of the clear disc. `now`: laid at once.
   */
  private refreshLane(r: Rider, now = false): void {
    const fresh = r.laneAt === -INF;
    const shift = abs(angleDelta(r.laneWind, this.windRad));
    if (!fresh && shift < LANE_SHIFT && this.now - r.laneAt < LANE_REFRESH_S) {
      return;
    }
    const area = r.town.plan.area;
    const rEff = max(0.8, area.r - RIDE_MARGIN);
    const windU = r.town.gusty / KNOTS_PER_UNIT;
    // The boards' physics: wind x polar x speed scale x drive (x planing boost for the windsurf).
    const free = (r.vessel === 'kite' ? clamp(windU * 1.15 * 2.2 * 0.8, 1.6, 4.2) : clamp(windU * 1.2 * 0.7 * 0.85 * 2, 1.2, 3.6)) * r.speedK;
    // A kiter turns tighter (the kite pulls him round); a windsurfer carves a wider gybe.
    const radius = clamp((free * GYBE_SPEED_SHARE) / this.turnMax(r), 0.35, 2.2);
    const lo = -0.45 * rEff;
    const hi = max(lo, 0.45 * rEff - radius);
    const lane = lo + ((hi - lo) * (r.laneF + 1)) / 2;
    if (fresh || shift >= LANE_SHIFT || abs(radius - r.laidRadius) > 0.1 + 0.15 * r.laidRadius) {
      if (now || this.laneBudget > 0) {
        this.laneBudget--;
        this.layLane(r, area, lane, radius, max(rEff, laneZone(area)));
      } else if (fresh) {
        // No time for it this step: through the clear disc (water all round), laid properly soon.
        r.lane = lane;
        r.extPlus = r.extMinus = 0.6 * rEff;
        r.laidRadius = radius;
        r.radius = radius;
        r.legPlus = r.legMinus = max(0.4, 0.6 * rEff - radius * 1.15);
        r.cruise = min(free, 0.6 + 0.2 * (r.legPlus + r.legMinus));
        return;
      } else {
        return; // laid again a step or two later
      }
    }
    r.laneAt = fresh ? this.now - r.rand() * LANE_REFRESH_S : this.now;
    r.radius = radius;
    r.legPlus = max(0.4, r.extPlus - radius * 1.15);
    r.legMinus = max(0.4, r.extMinus - radius * 1.15);
    r.cruise = min(free, 0.6 + 0.2 * (r.legPlus + r.legMinus));
  }

  /** Lays a rider's lane `lane` downwind of the centre for a gybe of `radius`: how far it runs each way. */
  private layLane(r: Rider, area: RideArea, lane: number, radius: number, zone: number): void {
    let plus = this.laneExtent(area, lane, 1, radius, zone);
    let minus = this.laneExtent(area, lane, -1, radius, zone);
    if (plus < 0 || minus < 0) {
      lane = 0; // the lane's own middle is not clear (a tight spot): ride through the centre
      plus = max(0, this.laneExtent(area, 0, 1, radius, zone));
      minus = max(0, this.laneExtent(area, 0, -1, radius, zone));
    }
    r.lane = lane;
    r.extPlus = plus;
    r.extMinus = minus;
    r.laidRadius = radius;
    r.laneWind = this.windRad;
  }

  /**
   * How far (world units) a lane runs from the middle along +u (`dir` 1) or -u
   * with clear water for the reach and for a gybe of `radius` downwind of it;
   * -1 when even the middle is not clear. (Checked every LANE_STEP, skipping
   * the checks wide open water makes certain.)
   */
  private laneExtent(area: RideArea, lane: number, dir: number, radius: number, zone: number): number {
    const ux = -this.wy * dir;
    const uy = this.wx * dir;
    const mx = area.cx + this.wx * lane;
    const my = area.cy + this.wy * lane;
    const gx = this.wx * radius;
    const gybeRoom = radius + 0.35;
    const gy = this.wy * radius;
    // Finer than the area needs is wasted: a big area is checked a little coarser.
    const step = max(LANE_STEP, area.r * 0.04);
    const last = floor(zone / step);
    let ok = -1;
    for (let m = 0; m <= last; ) {
      const s = m * step;
      const x = mx + ux * s;
      const y = my + uy * s;
      const clear = this.shore.clearance(x, y);
      const reach = clear - 0.6;
      // The gybe's circle lies `radius` downwind: open water here may vouch for it.
      const sure = clear - CLEARANCE_SLOPE * radius - gybeRoom;
      const gybe = sure >= 0 ? sure : this.shore.clearance(x + gx, y + gy) - gybeRoom;
      if (reach < 0 || gybe < 0) {
        break;
      }
      ok = s;
      if (m === last) {
        break;
      }
      m = min(last, m + max(1, floor((reach < gybe ? reach : gybe) / CLEARANCE_SLOPE / step)));
    }
    return ok;
  }

  /**
   * One step on the water: reach toward the end of the lane across the wind,
   * gybe there (carving through downwind onto the other tack), keep clear of
   * the others and the boats, stay in the area and off the land; jumps now and
   * then. Coming in, sail to the beach and step off in the shallows.
   */
  private ride(r: Rider, dt: number, coming: boolean): void {
    const area = r.town.plan.area;
    const windU = r.town.gusty / KNOTS_PER_UNIT;
    this.refreshLane(r);
    const ux = -this.wy;
    const uy = this.wx;
    const rel = angleDelta(this.windRad, r.heading);
    const side = rel >= 0 ? 1 : -1;
    let desired = r.heading;
    let targetSpeed = r.cruise;
    let turnLimit = REACH_TURN;
    let landingKite = false;
    // Keep clear of the others and of the boats (this also sets how much to slow down for them).
    const bias = this.avoid(r);

    if (r.turning) {
      // A manoeuvre onto the other side: carving through downwind (gybe) or through the wind (tack).
      turnLimit = r.tacking ? TACK_TURN : clamp(r.speed / r.radius, 0.6, this.turnMax(r));
      targetSpeed = r.cruise * (r.tacking ? 0.45 : GYBE_SPEED_SHARE);
      const done = side === r.turnEndSide && (r.tacking ? abs(rel) <= ALPHA_MAX : abs(rel) >= GYBE_DONE);
      if (done || this.now - r.turnStart > MANOEUVRE_MAX_S) {
        r.turning = false;
      }
    } else if (coming) {
      const ex = r.plan.entryX;
      const ey = r.plan.entryY;
      const toBeach = dist(ex - r.x, ey - r.y);
      landingKite = toBeach < 3.5;
      targetSpeed = min(r.cruise, 0.35 + 0.55 * toBeach);
      if (toBeach < 0.7) {
        this.stepOff(r);
        return;
      }
      if (r.timer > COME_IN_MAX_S) {
        // Could not sail in: slog the rest of the way along the water, whatever the wind says.
        desired = this.slogHeading(r, ex, ey) + bias;
        targetSpeed = min(targetSpeed, SLOG_SPEED);
      } else {
        desired = this.navigate(r, ex, ey, side, bias, true);
      }
    } else {
      // Progress along the lane toward the end it is heading for (+ = past the middle),
      // and how far off the lane (downwind +).
      const along = ((r.x - area.cx) * ux + (r.y - area.cy) * uy) * r.tack;
      const end = r.tack > 0 ? r.legPlus : r.legMinus;
      const back = r.tack > 0 ? r.legMinus : r.legPlus;
      const mx = area.cx + this.wx * r.lane;
      const my = area.cy + this.wy * r.lane;
      const off = (r.x - mx) * this.wx + (r.y - my) * this.wy;
      // Pushed off the lane (a dodge, a wind shift, the shore): sail back to it, beating if need be.
      if (abs(off) > 0.6 * area.r + 2 * r.radius + 1 || along > end + 3 || along < -back - 3) {
        r.returning = true;
      } else if (abs(off) < 0.8 + r.radius && along < end && along > -back) {
        r.returning = false;
      }
      const landAhead = this.landAhead(r);
      if (r.returning) {
        desired = this.navigate(r, mx, my, side, bias, false);
      } else {
        // At the end of the reach (or with the shore coming up) gybe - holding on a moment
        // while someone is where the turn would carve.
        const gybeNow = (landAhead && along > 0) || along >= end + GYBE_HOLD || (along >= end && !this.gybeZoneBusy(r));
        if (gybeNow && !r.airborne && !r.sending) {
          this.startTurn(r, side, false);
          r.tack = -r.tack;
        } else {
          let bearing = atan2(my + uy * r.tack * end - r.y, mx + ux * r.tack * end - r.x);
          if (landAhead) {
            bearing = atan2(my - r.y, mx - r.x); // the shore coming up: back to the lane's middle
          }
          desired = this.sailable(bearing + bias, side);
          if (!r.airborne) {
            this.maybeJump(r, windU, end - along);
          }
        }
      }
    }
    if (r.turning) {
      desired = r.heading + r.turnDir;
    } else {
      turnLimit += AVOID_TURN * this.urgency;
    }
    // Pinned against a shore (beating into it, a tack that cannot come round, the shallows all
    // round): slog clear the way the water is free for a moment, whatever the wind says.
    const navigating = (coming || r.returning) && !r.airborne;
    if (!navigating || r.speed >= 0.25) {
      r.stuckSince = NAN;
    } else if (!isFiniteNumber(r.stuckSince)) {
      r.stuckSince = this.now;
    } else if (this.now - r.stuckSince > STUCK_S) {
      r.stuckSince = NAN;
      if (coming && this.canWadeIn(r)) {
        this.stepOff(r); // stuck in the shallows near his beach: off the board, he walks in
        return;
      }
      this.findEscape(r, coming);
    }
    if (this.now < r.unstickUntil && !r.airborne) {
      r.turning = false;
      desired = r.escapeHeading;
      turnLimit = 2.5;
      targetSpeed = max(min(targetSpeed, 0.8), 0.6);
    }
    if (r.airborne) {
      turnLimit = 0.05; // no carving in the air: he floats on, slowing
      targetSpeed = r.cruise * AIR_SPEED_SHARE;
    }

    const err = angleDelta(r.heading, desired);
    const want = clamp(err * 2.2, -turnLimit, turnLimit);
    r.turnRate += (want - r.turnRate) * min(1, dt * TURN_EASE);
    r.heading = wrapRad(r.heading + r.turnRate * dt);

    const target = targetSpeed * this.slow;
    const dv = target - r.speed;
    r.speed += dv > 0 ? min(dv, ACCEL * dt) : max(dv, -BRAKE * dt);
    r.speed = max(0, r.speed);

    const nx = r.x + cos(r.heading) * r.speed * dt;
    const ny = r.y + sin(r.heading) * r.speed * dt;
    const z = sampleHeight(this.field, nx, ny);
    // Riding needs a little depth; slogging clear of a shore he may cross the shallowest water - never the sand.
    if ((z < RIDE_MAX_HEIGHT || (z < 0 && this.now < r.unstickUntil)) && this.inLake(nx, ny)) {
      r.x = nx;
      r.y = ny;
    } else {
      // Never onto the sand: stop short and turn away (or, nearly in, step off here and wade).
      if (coming && this.canWadeIn(r)) {
        this.stepOff(r);
        return;
      }
      r.speed *= 0.5;
      r.turning = false;
      this.findEscape(r, coming);
      r.heading = turnToward(r.heading, r.escapeHeading, 3 * dt);
    }

    this.jumpStep(r, dt, windU);
    this.poseOnWater(r, dt, windU, r.cruise, landingKite);
  }

  /**
   * The heading for (tx, ty): straight there while the water in between is
   * clear, else along the area's way through the water (round the land in
   * between), sailed like a board (see {@link steerTo}).
   */
  private navigate(r: Rider, tx: number, ty: number, side: number, bias: number, toBeach: boolean): number {
    if (this.now >= r.checkAt) {
      r.checkAt = this.now + 0.5;
      r.routed = !this.clearWater(r.x, r.y, tx, ty);
    }
    if (r.routed && this.routeFor(r, toBeach)?.toward(r.x, r.y, this.flow)) {
      return this.steerTo(r, r.x + this.flow.x * 3, r.y + this.flow.y * 3, side, bias);
    }
    return this.steerTo(r, tx, ty, side, bias);
  }

  /** Slogging in: straight for the way in while the water is clear, else along the way through the water. */
  private slogHeading(r: Rider, tx: number, ty: number): number {
    if (this.now >= r.checkAt) {
      r.checkAt = this.now + 0.5;
      r.routed = !this.clearWater(r.x, r.y, tx, ty);
    }
    if (r.routed && this.routeFor(r, true)?.toward(r.x, r.y, this.flow)) {
      return atan2(this.flow.y, this.flow.x);
    }
    return atan2(ty - r.y, tx - r.x);
  }

  /**
   * The way through the water from round a rider's area to its centre, or to
   * the area's beach (every rider's way in); null until it is worked out.
   */
  private routeFor(r: Rider, toBeach: boolean): WaterRoute | null {
    return (toBeach ? this.beachRoutes : this.centreRoutes).get(r.town.plan.area) ?? null;
  }

  private readonly flow = { x: 0, y: 0 };

  /**
   * The heading to sail for (tx, ty) as a board would: straight there when the
   * course is sailable; close-hauled when it lies upwind, tacking once it is
   * well over on the other side of the wind (or the shore comes up ahead);
   * broad-reaching when it lies dead downwind, gybing once it is well over
   * the other way. Starts the tack or gybe itself. `bias` is the dodge from
   * {@link avoid}.
   */
  private steerTo(r: Rider, tx: number, ty: number, side: number, bias: number): number {
    const bearing = atan2(ty - r.y, tx - r.x);
    if (r.airborne || dist(tx - r.x, ty - r.y) < 1.2) {
      return this.sailable(bearing + bias, side); // nearly there: no more manoeuvres
    }
    const bRel = angleDelta(this.windRad, bearing); // 0 = dead downwind, +-PI = dead upwind
    const a = abs(bRel);
    if (a > ALPHA_MAX) {
      // Beating: on side +1 the board heads to the left of dead upwind, on -1 to the right.
      // Tack once the mark is well over the other way, or when the shore comes up on this tack.
      const over = angleDelta(this.windRad + PI, bearing) * side > BEAT_MARGIN;
      if (over || (this.shoreAhead(r, this.windRad + side * ALPHA_MAX) && this.now - r.turnStart > 3)) {
        this.startTurn(r, side, true);
        return r.heading;
      }
    } else if (a < ALPHA_MIN) {
      if (bRel * side < -BEAT_MARGIN) {
        this.startTurn(r, side, false);
        return r.heading;
      }
    } else if (sign(bRel) !== side) {
      // Sailable on the other side: gybe if it lies downwind of abeam, tack if upwind.
      this.startTurn(r, side, a > PI / 2);
      return r.heading;
    }
    return this.sailable(bearing + bias, side);
  }

  /**
   * Onto the other side from `side`: a gybe carves through downwind (the
   * end of a reach), a tack swings through the wind (beating back to the
   * beach); the kite goes over the top to the new side.
   */
  private startTurn(r: Rider, side: number, tack: boolean): void {
    r.turning = true;
    r.tacking = tack;
    r.turnDir = tack ? side : -side;
    r.turnEndSide = -side;
    r.turnStart = this.now;
    r.kiteSide = -side;
  }

  /** Arrived in the shallows: off the board, the rig / kite down, wade to the beach. */
  private stepOff(r: Rider): void {
    r.state = 'wadeIn';
    r.phase = 0;
    r.turning = false;
    r.speed = 0;
    this.onFoot(r, true, false);
  }

  /**
   * Coming in, the rider may step off here and walk the rest: near his way in,
   * in water shallow enough to stand, and no land in between.
   */
  private canWadeIn(r: Rider): boolean {
    const ex = r.plan.entryX;
    const ey = r.plan.entryY;
    const d = dist(ex - r.x, ey - r.y);
    if (d < 3 && this.clearWater(r.x, r.y, ex, ey)) {
      return true;
    }
    if (d > WADE_REACH || !(sampleHeight(this.field, r.x, r.y) > STANDING_DEPTH)) {
      return false;
    }
    const n = ceil(d / 0.25);
    for (let s = 1; s < n; s++) {
      const t = s / n;
      if (!(sampleHeight(this.field, r.x + (ex - r.x) * t, r.y + (ey - r.y) * t) < 0)) {
        return false;
      }
    }
    return true;
  }

  /** Fastest gybe (rad/s). */
  private turnMax(r: Rider): number {
    return r.vessel === 'kite' ? GYBE_TURN_MAX : GYBE_TURN_MAX * 0.8;
  }

  /** Another rider is in (or next to) the circle a gybe from here would carve downwind. */
  private gybeZoneBusy(r: Rider): boolean {
    const gx = r.x + this.wx * r.radius;
    const gy = r.y + this.wy * r.radius;
    for (const o of r.town.area) {
      if (o !== r && onWater(o) && dist(o.x - gx, o.y - gy) < r.radius + 1) {
        return true;
      }
    }
    return false;
  }

  /**
   * Boards never overlap each other or a boat: riders closer than
   * MIN_SEPARATION to another rider (BOAT_KEEP_OUT to a boat) are eased away
   * (a slow sideways shuffle, never onto the shore). Riders in the air pass over.
   */
  private separate(dt: number): void {
    const step = SEPARATION_RATE * dt;
    for (const list of this.areaLists) {
      for (let i = 0; i < list.length; i++) {
        const a = list[i];
        if (!onWater(a) || a.airborne) {
          continue;
        }
        for (const b of this.boats) {
          const dx = a.x - b.x;
          const dy = a.y - b.y;
          if (b.sunk || abs(dx) >= BOAT_KEEP_OUT || abs(dy) >= BOAT_KEEP_OUT) {
            continue;
          }
          const d = dist(dx, dy);
          if (d < BOAT_KEEP_OUT && d > 1e-6) {
            // A bow bearing down on him: he gets out of its way quicker than he would for a board.
            const push = min(BOAT_KEEP_OUT - d, step * 2);
            this.nudge(a, (dx / d) * push, (dy / d) * push, true);
          }
        }
        for (let j = i + 1; j < list.length; j++) {
          const b = list[j];
          if (!onWater(b) || b.airborne) {
            continue;
          }
          const dx = b.x - a.x;
          const dy = b.y - a.y;
          if (abs(dx) >= MIN_SEPARATION || abs(dy) >= MIN_SEPARATION) {
            continue;
          }
          const d = dist(dx, dy);
          if (d >= MIN_SEPARATION) {
            continue;
          }
          const ux = d > 1e-6 ? dx / d : 1;
          const uy = d > 1e-6 ? dy / d : 0;
          const push = min(MIN_SEPARATION - d, step) / 2;
          this.nudge(a, -ux * push, -uy * push);
          this.nudge(b, ux * push, uy * push);
        }
      }
    }
  }

  /** Moves a rider a little, never onto the shore and (unless it is a boat pushing) never toward a boat close by. */
  private nudge(r: Rider, dx: number, dy: number, byBoat = false): void {
    const x = r.x + dx;
    const y = r.y + dy;
    if (!(sampleHeight(this.field, x, y) < RIDE_MAX_HEIGHT && this.inLake(x, y))) {
      return;
    }
    if (!byBoat) {
      for (const b of this.boats) {
        const d = dist(x - b.x, y - b.y);
        if (!b.sunk && d < BOAT_KEEP_OUT + 0.5 && d < dist(r.x - b.x, r.y - b.y)) {
          return;
        }
      }
    }
    r.x = x;
    r.y = y;
  }

  /** The shore is coming up: the point a moment ahead is close to land. */
  private landAhead(r: Rider): boolean {
    const probe = 0.3 + r.speed * 0.45;
    return this.shore.clearance(r.x + cos(r.heading) * probe, r.y + sin(r.heading) * probe) < 0.1;
  }

  /**
   * A way out for a rider stopped by the shore: of sixteen directions, the
   * one where the water a step ahead is free and deepest, leaning toward the
   * way through the water to where he is going; he slogs that way for a
   * moment (`unstickUntil`).
   */
  private findEscape(r: Rider, toBeach: boolean): void {
    const area = r.town.plan.area;
    const prefer = this.routeFor(r, toBeach)?.toward(r.x, r.y, this.flow)
      ? atan2(this.flow.y, this.flow.x)
      : atan2(area.cy - r.y, area.cx - r.x);
    let best = NAN;
    let bestScore = -INF;
    for (let k = 0; k < 16; k++) {
      const h = (k * PI) / 8;
      const px = r.x + cos(h) * ESCAPE_PROBE;
      const py = r.y + sin(h) * ESCAPE_PROBE;
      if (!(sampleHeight(this.field, px, py) < RIDE_MAX_HEIGHT) || !this.inLake(px, py)) {
        continue;
      }
      const score = min(1, this.shore.at(px, py)) + 0.6 * cos(h - prefer);
      if (score > bestScore) {
        bestScore = score;
        best = h;
      }
    }
    r.escapeHeading = isFiniteNumber(best) ? best : prefer;
    r.unstickUntil = this.now + UNSTICK_S;
  }

  /** Sailing on `heading` the rider would soon run out of water. */
  private shoreAhead(r: Rider, heading: number): boolean {
    const probe = 0.8 + r.speed * 0.8;
    return this.shore.at(r.x + cos(heading) * probe, r.y + sin(heading) * probe) < 0.25;
  }

  /**
   * A straight line between two points stays in water clear of the shore
   * (except at its far end). Checked every 0.4, skipping the checks wide
   * open water makes certain.
   */
  private clearWater(ax: number, ay: number, bx: number, by: number): boolean {
    const len = dist(bx - ax, by - ay);
    const end = len - 1.2;
    for (let d = 0; d < end; ) {
      const f = d / len;
      const spare = this.shore.at(ax + (bx - ax) * f, ay + (by - ay) * f) - 0.2;
      if (spare < 0) {
        return false;
      }
      d += 0.4 * max(1, floor(spare / CLEARANCE_SLOPE / 0.4));
    }
    return true;
  }

  private inLake(x: number, y: number): boolean {
    return x > 0.5 && y > 0.5 && x < this.field.width - 0.5 && y < this.field.height - 0.5;
  }

  /** Side of the wind a heading is on: +1 clockwise of dead downwind, -1 the other side. */
  private sideOf(heading: number): number {
    return angleDelta(this.windRad, heading) >= 0 ? 1 : -1;
  }

  /**
   * A heading held on `side`, no deeper than a broad reach and no higher than
   * close-hauled. One over on the other side is nearest close-hauled past dead
   * upwind (beating, before the tack), the broad reach past dead downwind.
   */
  private sailable(heading: number, side: number): number {
    let a = angleDelta(this.windRad, heading) * side;
    if (a < 0) {
      a = a < -PI / 2 ? ALPHA_MAX : ALPHA_MIN;
    }
    return this.windRad + side * clamp(a, ALPHA_MIN, ALPHA_MAX);
  }

  /** Speed factor set by the last {@link avoid} (slowing for something close). */
  private slow = 1;

  /**
   * Heading change (rad) that keeps clear of the other riders on the water and
   * of the boats: for each, where it will be closest within a few seconds at
   * the present courses; if that is too close, turn away from that point (both
   * to starboard when meeting head on) and ease off, the sooner and closer the
   * harder. A boat gets a wider berth and the rider always gives way to it.
   * Also sets {@link slow}.
   */
  private avoid(r: Rider): number {
    const hx = cos(r.heading);
    const hy = sin(r.heading);
    const vx = hx * r.speed;
    const vy = hy * r.speed;
    let bias = 0;
    let slow = 1;
    let urgency = 0;
    for (const o of r.town.area) {
      if (o === r || !onWater(o) || abs(o.x - r.x) > 6 || abs(o.y - r.y) > 6) {
        continue;
      }
      const threat = this.closing(r, o.x, o.y, cos(o.heading) * o.speed - vx, sin(o.heading) * o.speed - vy, RIDER_CLEARANCE, 3);
      if (threat > 0) {
        bias += this.awaySign * threat * 0.9;
        // The one in a gybe (or the later one into it) keeps clear: he eases off.
        const givesWay = r.turning && (!o.turning || o.turnStart <= r.turnStart);
        slow = min(slow, 1 - (givesWay ? 0.5 : 0.3) * threat);
        urgency = max(urgency, threat);
      }
      // Close by (a gybe swinging round defeats the straight-line guess): steer straight away.
      const dx = o.x - r.x;
      const dy = o.y - r.y;
      const d = dist(dx, dy);
      if (d < CLOSE_RANGE && d > 1e-6 && hx * dx + hy * dy > -0.4 * d) {
        const k = 1 - d / CLOSE_RANGE;
        bias += awayFrom(hx, hy, dx, dy, d) * k * 1.4;
        slow = min(slow, 1 - 0.4 * k);
        urgency = max(urgency, k);
      }
    }
    for (const b of this.boats) {
      if (b.sunk || abs(b.x - r.x) > 12 || abs(b.y - r.y) > 12) {
        continue;
      }
      const hb = b.heading !== undefined && isFiniteNumber(b.heading) ? (b.heading * PI) / 180 : 0;
      const sb = b.speed !== undefined && isFiniteNumber(b.speed) ? b.speed : 0;
      const threat = this.closing(r, b.x, b.y, cos(hb) * sb - vx, sin(hb) * sb - vy, BOAT_CLEARANCE, 4);
      if (threat > 0) {
        bias += this.awaySign * threat * 1.4;
        slow = min(slow, 1 - 0.6 * threat);
        urgency = max(urgency, threat);
      }
      const dx = b.x - r.x;
      const dy = b.y - r.y;
      const d = dist(dx, dy);
      if (d < BOAT_CLEARANCE * 0.7 && d > 1e-6 && hx * dx + hy * dy > -0.4 * d) {
        const k = 1 - d / (BOAT_CLEARANCE * 0.7);
        bias += awayFrom(hx, hy, dx, dy, d) * k * 1.6;
        slow = min(slow, 1 - 0.5 * k);
        urgency = max(urgency, k);
      }
    }
    this.slow = slow;
    this.urgency = urgency;
    return clamp(bias, -1.4, 1.4);
  }

  /** How pressing the last {@link avoid} found it (0..1): turns come quicker. */
  private urgency = 0;

  /** Which way {@link closing} says to turn (+1 = to starboard). */
  private awaySign = 1;

  /**
   * How threatening something at (ox, oy) moving at (rvx, rvy) relative to
   * the rider is (0 = no worry .. 1 = about to touch): by the closest point of
   * approach within `horizon` seconds against the berth `pass`. Sets
   * {@link awaySign} to the turn that opens the gap.
   */
  private closing(r: Rider, ox: number, oy: number, rvx: number, rvy: number, pass: number, horizon: number): number {
    const px = ox - r.x;
    const py = oy - r.y;
    const v2 = rvx * rvx + rvy * rvy;
    const t = v2 > 1e-6 ? clamp(-(px * rvx + py * rvy) / v2, 0, horizon) : 0;
    const cx = px + rvx * t;
    const cy = py + rvy * t;
    const d = dist(cx, cy);
    if (d >= pass) {
      return 0;
    }
    this.awaySign = awayFrom(cos(r.heading), sin(r.heading), cx, cy, max(d, 1e-6));
    return (1 - d / pass) * (1 - (0.6 * t) / horizon);
  }

  /** Something (a rider, a boat) within `range` of the rider. */
  private crowded(r: Rider, range: number): boolean {
    for (const o of r.town.area) {
      if (o !== r && onWater(o) && dist(o.x - r.x, o.y - r.y) < range) {
        return true;
      }
    }
    for (const b of this.boats) {
      if (!b.sunk && dist(b.x - r.x, b.y - r.y) < range) {
        return true;
      }
    }
    return false;
  }

  // ---- jumps -------------------------------------------------------------------------

  /** Decides on a jump: enough of the reach left, enough speed and wind, nobody close. */
  private maybeJump(r: Rider, windU: number, legLeft: number): void {
    if (r.sending || isFiniteNumber(r.popAt) || this.now < r.nextJumpAt) {
      return;
    }
    if (r.vessel === 'kite') {
      const enough = windU * KNOTS_PER_UNIT >= KITE_MIN_WIND * 0.95;
      // The send, then three or four seconds up and down, floating on at about half speed.
      if (enough && r.speed >= 0.7 * r.cruise && legLeft >= r.speed * 2 + r.radius + 0.5 && !this.crowded(r, 3.5)) {
        r.sending = true; // send the kite to 12
      } else {
        r.nextJumpAt = this.now + 1.5;
      }
      return;
    }
    if (r.planing && r.speed >= 1.6 && legLeft >= r.speed * 1.6 + r.radius && !this.crowded(r, 3)) {
      r.popAt = this.now + 0.6; // the wave face comes at him: pop on it
    } else {
      r.nextJumpAt = this.now + 2;
    }
  }

  /** Jump physics: the kite's send and hang time, the windsurfer's pop off a wave. */
  private jumpStep(r: Rider, dt: number, windU: number): void {
    if (r.vessel === 'kite') {
      if (r.sending && r.kiteElevation >= KITE_POP_ELEVATION) {
        r.sending = false;
        r.airborne = true;
        const windK = clamp(windU / 1.75, 0.8, 1.25);
        r.vz = (4.2 + 3 * r.rand()) * windK;
        r.jumpHeight = 0.02;
        r.peak = 0;
        r.landing = null;
      }
      if (r.airborne) {
        const overhead = r.vz > 0 || r.jumpHeight > r.peak * 0.45;
        const lift = overhead ? KITE_LIFT_OVERHEAD : KITE_LIFT_REDIRECT;
        r.vz -= G * (1 - lift) * dt;
        const terminal = overhead ? 3.2 : 5;
        if (r.vz < -terminal) {
          r.vz = -terminal;
        }
        r.jumpHeight = min(JUMP_HEIGHT_MAX, r.jumpHeight + r.vz * dt);
        r.peak = max(r.peak, r.jumpHeight);
        if (r.jumpHeight <= 0 && r.vz < 0) {
          this.land(r);
        }
      }
      return;
    }
    if (isFiniteNumber(r.popAt)) {
      r.ramp = 0.75;
      if (this.now >= r.popAt) {
        r.popAt = NAN;
        r.ramp = 0;
        const waves = this.waveHeight * (r.town.plan.area.lagoon ? 0.15 : 1);
        r.vz = 2.6 + 1.2 * r.rand() + 2 * clamp(waves / 1.2, 0, 1);
        const air = (2 * r.vz) / (G * (1 - WS_LIFT));
        // Nose up off the lip, coming down to a clean landing on the tail.
        r.jumpPitch = WS_NOSE_DROP * air + 3 + 6 * r.rand();
        r.airborne = true;
        r.jumpHeight = 0.02;
        r.peak = 0;
        r.landing = null;
      }
    } else {
      r.ramp = 0;
    }
    if (r.airborne) {
      r.vz -= G * (1 - WS_LIFT) * dt;
      r.jumpHeight = min(JUMP_HEIGHT_MAX, r.jumpHeight + r.vz * dt);
      r.peak = max(r.peak, r.jumpHeight);
      r.jumpPitch -= WS_NOSE_DROP * dt;
      if (r.jumpHeight <= 0 && r.vz < 0) {
        this.land(r);
      }
    }
  }

  private land(r: Rider): void {
    r.airborne = false;
    r.jumpHeight = 0;
    r.jumpPitch = 0;
    r.vz = 0;
    r.landing = 'clean';
    r.landingUntil = this.now + LANDING_SHOW_S;
    r.speed *= 0.93;
    const waves = this.waveHeight >= 0.3 && !r.town.plan.area.lagoon;
    r.nextJumpAt = this.now + (r.vessel === 'kite' ? 18 + 32 * r.rand() : waves ? 16 + 26 * r.rand() : 30 + 40 * r.rand());
  }

  // ---- what the board, the rig and the kite look like ---------------------------------

  private poseOnWater(r: Rider, dt: number, windU: number, cruise: number, landingKite: boolean): void {
    r.walking = false;
    r.ashore = false;
    r.stowed = false;
    r.rigDown = false;
    r.luffing = false;
    if (r.vessel === 'kite') {
      r.planing = r.speed > 2;
      r.sheet = 0.75;
      r.edge = r.airborne ? 0 : r.sending ? 0.9 : r.turning ? 0.1 : clamp(r.speed / max(cruise, 0.5), 0, 1) * 0.6;
      if (!r.turning && !r.sending && !r.airborne) {
        r.kiteSide = this.sideOf(r.heading);
      }
      if (r.sending || (r.airborne && (r.vz > 0 || r.jumpHeight > r.peak * 0.45))) {
        this.flyKite(r, dt, 0, 1, KITE_SEND_RATE, true);
      } else if (r.airborne) {
        const ride = this.kiteRideSpot(windU);
        this.flyKite(r, dt, r.kiteSide * ride.clock, ride.r, KITE_REDIRECT_RATE, true);
      } else if (landingKite) {
        this.flyKite(r, dt, r.kiteSide * KITE_LANDING_CLOCK, 0.99, KITE_CLOCK_RATE);
      } else {
        const ride = this.kiteRideSpot(windU);
        this.flyKite(r, dt, r.kiteSide * ride.clock, ride.r, KITE_CLOCK_RATE);
      }
    } else {
      r.planing = r.speed > 1.7 && !r.airborne;
      r.sheet = r.turning ? 0.55 : r.planing ? 0.85 : 0.7;
      r.edge = 0;
      // Through a gybe the rig goes forward to bear away, then back to come up on the new reach
      // (a tack the other way round).
      const firstHalf = this.sideOf(r.heading) !== r.turnEndSide;
      const target = !r.turning ? 0 : firstHalf !== r.tacking ? -0.45 : 0.25;
      r.rake += (target - r.rake) * min(1, dt * 4);
    }
    r.heelDeg += (this.heelTarget(r, windU) - r.heelDeg) * (1 - exp(-3 * dt));
  }

  /** Heel like the server's: a windsurf's rig load toward leeward, a kiter leaning away from his kite. */
  private heelTarget(r: Rider, windU: number): number {
    if (r.vessel === 'kite') {
      const az = (r.kiteAngle * PI) / 180;
      const el = (r.kiteElevation * PI) / 180;
      const lateral = sin(this.windRad + az - r.heading);
      const power = clamp((cos(el) * cos(az)) / 0.66, 0, 1.4);
      return -sign(lateral) * min(30, 26 * windU * 0.8 * power * abs(lateral));
    }
    if (r.turning) {
      return 0;
    }
    const lee = sin(this.windRad - r.heading) >= 0 ? 1 : -1;
    return lee * (6 + 8 * clamp((windU * r.sheet) / 2.6, 0, 1));
  }

  /** Riding spot on the window: a bit to the side of travel, higher in a strong wind (clock deg, radius). */
  private kiteRideSpot(windU: number): { clock: number; r: number } {
    const az = (36 * PI) / 180;
    const el = ((35 + 25 * clamp((windU - 1.6) / 1.2, 0, 1)) * PI) / 180;
    const x = cos(el) * sin(az);
    const y = sin(el);
    this.spot.clock = (atan2(x, y) * 180) / PI;
    this.spot.r = dist(x, y);
    return this.spot;
  }

  private readonly spot = { clock: 0, r: 0 };

  /**
   * Flies the kite round its window toward a clock angle at a calm, eased
   * rate (fast for a jump), high over the top on a long move.
   */
  private flyKite(r: Rider, dt: number, clockT: number, rT: number, rate: number, fast = false): void {
    const err = clockT - r.clock;
    const cmd = clamp(err * (fast ? 4 : 1.5), -rate, rate);
    r.clockRate += (cmd - r.clockRate) * min(1, dt / (fast ? 0.12 : 0.35));
    r.clock = clamp(r.clock + r.clockRate * dt, -88, 88);
    const travel = fast ? 0 : smoothstep(10, 32, abs(err));
    const wrT = rT + (max(rT, KITE_TRAVEL_R) - rT) * travel;
    const k = fast ? 3 : 1;
    r.wr += clamp((wrT - r.wr) * min(1, dt / 0.6) * k, -0.45 * dt * k, 0.45 * dt * k);
    r.kiteSteer = clamp(cmd / 40, -1, 1);
    this.writeKite(r, r.clockRate);
  }

  /**
   * Window clock / radius -> the server's azimuth, elevation and leading edge
   * (its own frame, see kiteNoseVector): the way it travels round the window,
   * level into the wind once it sits still.
   */
  private writeKite(r: Rider, rate: number): void {
    const c = (r.clock * PI) / 180;
    const x = r.wr * sin(c);
    const y = max(0.03, r.wr * cos(c));
    const el = asin(min(1, y));
    const ce = cos(el);
    const az = ce < 1e-6 ? 0 : asin(clamp(x / ce, -1, 1));
    r.kiteElevation = (el * 180) / PI;
    r.kiteAngle = (az * 180) / PI;
    const parked = parkedKiteHeading(r.kiteAngle, r.kiteElevation);
    const moving = min(1, abs(rate) / KITE_NOSE_MOVING);
    if (moving < 0.01) {
      r.kiteHeading = parked;
      return;
    }
    // A degree further round the clock: the way it goes.
    const c2 = ((r.clock + sign(rate)) * PI) / 180;
    const x2 = r.wr * sin(c2);
    const y2 = max(0.03, r.wr * cos(c2));
    const way = this.travel;
    way.d = sqrt(max(0, 1 - x2 * x2 - y2 * y2)) - sqrt(max(0, 1 - x * x - y * y));
    way.r = x2 - x;
    way.u = y2 - y;
    const along = kiteHeadingOf(way, r.kiteAngle, r.kiteElevation);
    r.kiteHeading = signedAngleDelta(0, parked + signedAngleDelta(parked, along) * moving);
  }

  private readonly travel: WindowVec = { d: 0, r: 0, u: 0 };
}

/** How far off its centre an area's riders range (world units): the lanes run within it. */
function laneZone(area: RideArea): number {
  return min(2.4 * area.r + 3, 3 * area.r + 6);
}

/**
 * Which way to turn (+1 = to starboard, clockwise) to open the gap to
 * something at (dx, dy) from a rider heading (hx, hy): away from the side it
 * is on; dead ahead, to starboard (two riders meeting head on both turn
 * starboard and pass port to port).
 */
function awayFrom(hx: number, hy: number, dx: number, dy: number, d: number): number {
  const cross = hx * dy - hy * dx; // > 0: it is to starboard
  if (abs(cross) < 0.25 * d && hx * dx + hy * dy > 0) {
    return 1;
  }
  return cross > 0 ? -1 : 1;
}

/** Riders out on the water (they keep clear of each other). */
function onWater(r: Rider): boolean {
  return r.state === 'ride' || r.state === 'comeIn' || (r.state === 'launch' && !r.walking);
}

/** Stable per-rider ordering key (Java-style string hash). */
function laneKey(id: string): number {
  let h = 7;
  for (let i = 0; i < id.length; i++) {
    h = (Math.imul(h, 31) + id.charCodeAt(i)) >>> 0;
  }
  return Math.imul(h ^ (h >>> 15), 0x2c1b3c6d) >>> 0;
}

function fract(v: number): number {
  return v - floor(v);
}

function smoothstep(e0: number, e1: number, x: number): number {
  const t = clamp((x - e0) / (e1 - e0), 0, 1);
  return t * t * (3 - 2 * t);
}

function dist(dx: number, dy: number): number {
  return sqrt(dx * dx + dy * dy);
}

/** `to - from` wrapped to (-PI, PI] (as `signedRadDelta`). */
function angleDelta(from: number, to: number): number {
  let d = (to - from) % TWO_PI;
  if (d <= -PI) d += TWO_PI;
  else if (d > PI) d -= TWO_PI;
  return d;
}

function wrapRad(a: number): number {
  return angleDelta(0, a);
}

/** Turns `from` toward `to` by at most `step` (rad). */
function turnToward(from: number, to: number, step: number): number {
  const d = angleDelta(from, to);
  return wrapRad(from + clamp(d, -step, step));
}

const perf: { now(): number } | null = typeof performance !== 'undefined' ? performance : null;

function performanceNow(): number {
  return perf ? perf.now() : Date.now();
}

const lifeCache = new WeakMap<WorldMap, BeachLife | null>();

/**
 * The beach life of a lake (one per map, shared by the 2D and the 3D view so
 * switching views keeps everyone where they are). Null without a height map.
 * Cheap: the lake is worked out later, in the background of the updates.
 */
export function beachLifeFor(map: WorldMap | null | undefined): BeachLife | null {
  if (!map) {
    return null;
  }
  if (lifeCache.has(map)) {
    return lifeCache.get(map) ?? null;
  }
  const life = gridShapeOk(map.grid) ? new BeachLife(map) : null;
  lifeCache.set(map, life);
  return life;
}
