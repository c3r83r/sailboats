import * as THREE from 'three';
import { GraphicsQuality, WeatherState } from '../../../../store/simulation/simulation.models';
import { mulberry32 } from '../town-layout';
import { Environment, smoothstep } from '../weather-visuals';
import { Boids, GroundAt } from './boids';
import { buildGullGeometry, makeGullMaterial } from './gull-model';
import { FrameContext, SceneModule, VIEW_RADIUS } from './scene-types';

// Math through module-level aliases (cheap per-frame loops in any sandbox, see boids.ts).
const { atan2, cos, exp, floor, hypot, max, min, pow, round, sin, sqrt } = Math;

/** What each graphics quality affords the gulls. */
interface BirdBudget {
  /** Flocks out at most. */
  readonly flocks: number;
  /** Birds in the biggest flock. */
  readonly flockSize: number;
  /** Flight-model steps per second; frames interpolate between steps. */
  readonly hz: number;
}

/** Up to 10 gulls on low, 50 on medium, 112 on high. */
export const BIRD_BUDGET: Readonly<Record<GraphicsQuality, BirdBudget>> = {
  low: { flocks: 2, flockSize: 5, hz: 10 },
  medium: { flocks: 5, flockSize: 10, hz: 12 },
  high: { flocks: 8, flockSize: 14, hz: 15 },
};
const MAX_FLOCKS = max(...Object.values(BIRD_BUDGET).map((b) => b.flocks));
const MAX_FLOCK_SIZE = max(...Object.values(BIRD_BUDGET).map((b) => b.flockSize));

// ---- when the gulls are out ---------------------------------------------------------

/** `Environment.daylight` at which the gulls have all gone to roost / are all out (dusk, dawn). */
const DAYLIGHT_GONE = 0.35;
const DAYLIGHT_FULL = 0.8;
/**
 * Share of the flocks out in each weather regime, by name: a regime this
 * table does not know yet (a new one on the server) still gets an answer.
 */
const REGIME_PRESENCE: Readonly<Record<string, number>> = {
  calm: 1,
  fair: 1,
  breezy: 1,
  overcast: 0.85,
  showers: 0.5,
  fog: 0.45,
  thunderstorm: 0,
  gale: 0,
};
/** An unknown regime with a stormy name keeps the gulls down; any other counts for half. */
const STORMY_REGIME = /storm|gale|hurricane|squall|cyclone|typhoon|tornado/i;
const UNKNOWN_REGIME_PRESENCE = 0.5;
/** Wind (kn) from which the flocks thin out, and from which none fly (Beaufort 7); gusts count 80%. */
const WIND_FEWER_KN = 20;
const WIND_NONE_KN = 30;
const GUST_SHARE = 0.8;
/** How much heavy rain and thick fog thin the flocks (on top of the regime). */
const RAIN_THINS = 0.5;
const FOG_THINS = 0.5;

/** Share of the flocks out (0..1) in this weather, whatever the time of day. */
export function weatherPresence(weather: WeatherState | null): number {
  if (!weather) {
    return 1;
  }
  const regime = String(weather.regime ?? '');
  let k = REGIME_PRESENCE[regime];
  if (k === undefined) {
    k = STORMY_REGIME.test(regime) ? 0 : UNKNOWN_REGIME_PRESENCE;
  }
  const wind = max(finite(weather.windKnots), finite(weather.gustKnots) * GUST_SHARE);
  k *= 1 - smoothstep(WIND_FEWER_KN, WIND_NONE_KN, wind);
  k *= 1 - RAIN_THINS * clamp01(weather.rain);
  k *= 1 - FOG_THINS * clamp01(weather.fog);
  return clamp01(k);
}

/** Share of the flocks out (0..1): by day only (they leave at dusk, come back at dawn) and in fit weather. */
export function birdPresence(weather: WeatherState | null, env: Environment): number {
  const day = smoothstep(DAYLIGHT_GONE, DAYLIGHT_FULL, env.daylight);
  return day > 0 ? day * weatherPresence(weather) : 0;
}

// ---- flocks around the player -------------------------------------------------------

/** Wingspan drawn (units): 1.8 m, a big gull - a herring gull's 1.4 m is lost at a distance. */
const GULL_SPAN = 0.36;
/** Per-bird size scatter (share). */
const SIZE_JITTER = 0.12;
/** Share of first-winter (brown) gulls among the adults. */
const JUVENILE_SHARE = 0.12;
/** Share of the flocks that are a lone gull, and of those that hang in the wind (rather than circle). */
const SINGLE_SHARE = 0.3;
const HOLD_SHARE = 0.6;
/** Altitude band (scene y): its bottom, and its depth above that. Most fly low over the water... */
const BAND_LOW = 3;
const BAND_LOW_SPAN = 3;
const BAND_DEPTH = 2;
const BAND_DEPTH_SPAN = 4;
/** ... some soar higher up (but within the chase camera's view). */
const SOAR_SHARE = 0.2;
const SOAR_LOW = 8;
const SOAR_LOW_SPAN = 4;
/** Radius of a flock's circles over home (units), and of a lone circling gull's. */
const ORBIT_MIN = 3.5;
const ORBIT_SPAN = 5;
const SOLO_ORBIT_MIN = 2.5;
const SOLO_ORBIT_SPAN = 2;
/** Homes are picked this far from the player (units), mostly ahead - in the camera's view. */
const HOME_NEAR = 8;
const HOME_FAR = 34;
const AHEAD_SHARE = 0.65;
const AHEAD_SPREAD = 1.1; // rad either side of the view direction
const HOME_TRIES = 6;
/** Homes keep this far inside the lake's edge (units); ground below this is water. */
const LAKE_MARGIN = 3;
const WATER_LINE = 0;
/** A flock moves on to a new home after this long (s, random span added)... */
const REHOME_MIN = 25;
const REHOME_SPAN = 50;
/** ... or at once when the player has left its home this far behind (units). */
const HOME_LEASH = 48;
/** Homes drift with this share of the wind (a thermal drifts downwind). */
const HOME_DRIFT = 0.35;
/**
 * A flock this far from the player (units) is past the haze - VIEW_RADIUS is
 * the clearest day's fog - and is moved to a new spot near the player, out of
 * view: however big the lake, only the sky around the player is flown.
 */
const RECYCLE_DISTANCE = VIEW_RADIUS + 20;
/** So is a flock this far behind the camera (units) once out of view this long (s). */
const RECYCLE_BEHIND = 12;
const RECYCLE_UNSEEN = 6;
/**
 * New flocks come in from ahead, this far past the haze (units, up to twice
 * that), spread sideways up to this share of their distance.
 */
const SPAWN_PAST_HAZE = 4;
const SPAWN_AHEAD_WIDTH = 0.5;
/** Or else from this far round the player (units), where the camera does not see them. */
const SPAWN_NEAR = 34;
const SPAWN_FAR = 52;
const SPAWN_TRIES = 8;
const SPAWN_SPREAD = 2.5;
/** Failing that, from this far behind the camera (units): never in view. */
const SPAWN_BEHIND = 22;
/** Seconds between two flocks arriving / leaving (random up to 1.5x). */
const ARRIVAL_GAP = 2.5;
const DEPARTURE_GAP = 2;
/** Flocks out vs wanted: a flock comes or goes only past this much off (no flicker at the edge). */
const HYSTERESIS = 0.15;
/** A leaving flock heads this far out, climbing (units)... */
const LEAVE_DISTANCE = 140;
const LEAVE_LOW = 10;
const LEAVE_HIGH = 16;
const LEAVE_ORBIT = 20;
/** ... and is gone once out of view; if the camera keeps it in view this long (s) it fades out. */
const LEAVE_TIMEOUT = 40;
const FADE_TIME = 1.5;
/** A jump of the view this far in one frame (units) is a respawn or another lake: the sky starts afresh. */
const SNAP_DISTANCE = 25;
/** Seconds to wait for the first weather before the first flocks go out (no gulls at night, even briefly). */
const FILL_WAIT = 3;
/** Wingbeats per second (lazy, gull-like) and the per-bird scatter (share). */
const BEAT_HZ = 2.4;
const BEAT_JITTER = 0.12;
/** Flap and glide bouts (s, random span added); a gull hanging in the wind glides twice as long. */
const FLAP_BOUT = 0.8;
const FLAP_BOUT_SPAN = 1.6;
const GLIDE_BOUT = 2.5;
const GLIDE_BOUT_SPAN = 6;
/** Climbing faster than this (units/s) takes wingbeats. */
const FLAP_CLIMB = 0.25;
/** How fast the wings go from gliding to beating and back (1/s). */
const FLAP_EASE = 4;
/**
 * White fill on the gulls by full daylight (emissive intensity, halved under
 * overcast): daylight bouncing off the water onto white underparts.
 */
const UNDERSIDE_FILL = 0.14;
/** The body pitches with this share of the climb or sink: a gliding gull keeps itself level. */
const PITCH_SHARE = 0.55;
/** Birds keep this far from the camera (units), never filling the screen. */
const CAMERA_KEEP_OUT = 2.5;
/** A flock this close to the view (units) counts as in view: stepped at the full rate. */
const VIEW_MARGIN = 6;
/** A flock out of view is stepped every SLEEP_EVERY steps (its time caught up in one go). */
const SLEEP_EVERY = 3;
/** At most this many steps in one frame; a longer frame (a stalled tab) loses the time. */
const MAX_STEPS_PER_FRAME = 3;
const MAX_FRAME_DT = 0.1;
/** One knot in world units per second (5 m per unit): the air the birds fly in. */
const KNOT = 0.5144 / 5;

const IDLE = 0;
const ACTIVE = 1;
const LEAVING = 2;
const TWO_PI = Math.PI * 2;

/** The lake rectangle [0, worldWidth] x [0, worldHeight] (world units), read live. */
export interface LakeExtent {
  readonly worldWidth: number;
  readonly worldHeight: number;
}

export interface BirdLayerOptions {
  /** Seed of the birds' random choices (random by default). */
  readonly seed?: number;
  /** Every flock out and at its biggest whatever the weather: the frame-budget test's worst case. */
  readonly fullFlocks?: boolean;
}

/**
 * Gulls in the 3D sky: a few loose flocks round the player circling over the
 * water - gliding mostly, with lazy bouts of wingbeats, banking into the
 * turns - and now and then a lone gull hanging in the wind. They fly by the
 * boids rules ({@link Boids}) and live only around the player: a flock left
 * behind is moved, unseen, to a new spot ahead, so the cost is the same on
 * the smallest lake and the giga ones. They go to roost at dusk, come back at
 * dawn, thin out in rain and fog and stay away in storms - flying off, out of
 * view, never popping in or out in front of the camera.
 *
 * Cheap by design: all gulls are ONE InstancedMesh (one draw call, 56
 * triangles a bird) whose wings the vertex shader folds per instance; the
 * flight model steps at 10-15 Hz (by quality) and frames interpolate between
 * steps; flocks out of view are neither written nor drawn and step at a
 * third of the rate. Per frame only the visible birds' matrices and one small
 * attribute (wingbeat phase, flap, plumage) are written.
 */
export class BirdLayer implements SceneModule {
  /** The flight model (read by tests). */
  readonly boids: Boids;
  private readonly geometry: THREE.BufferGeometry;
  private readonly material: THREE.MeshStandardMaterial;
  private readonly mesh: THREE.InstancedMesh;
  /** Per drawn bird: wingbeat phase (rad), flap 0..1, plumage 0 adult .. 1 juvenile. */
  private readonly gullAttr: THREE.InstancedBufferAttribute;
  private readonly random: () => number;
  private readonly fullFlocks: boolean;

  // Per flock.
  private readonly state = new Uint8Array(MAX_FLOCKS);
  /** Seconds to the next home (active), or seconds since it began to leave. */
  private readonly timer = new Float32Array(MAX_FLOCKS);
  private readonly fade = new Float32Array(MAX_FLOCKS).fill(1);
  /** Drawn in the last frame / in or close to the view in the last frame. */
  private readonly seen = new Uint8Array(MAX_FLOCKS);
  private readonly near = new Uint8Array(MAX_FLOCKS);
  /** Seconds out of view (active flocks). */
  private readonly unseen = new Float32Array(MAX_FLOCKS);
  /** Centre and radius of each flock after the last step. */
  private readonly cx = new Float32Array(MAX_FLOCKS);
  private readonly cy = new Float32Array(MAX_FLOCKS);
  private readonly cz = new Float32Array(MAX_FLOCKS);
  private readonly cr = new Float32Array(MAX_FLOCKS);

  // Per bird (looks and wingbeat).
  private readonly sizeK: Float32Array;
  private readonly plumage: Float32Array;
  private readonly beatHz: Float32Array;
  private readonly phase: Float32Array;
  private readonly flap: Float32Array;
  private readonly flapTimer: Float32Array;
  private readonly flapOn: Uint8Array;

  private acc = 0;
  private stepDt = 1 / BIRD_BUDGET.high.hz;
  private steps = 0;
  private age = 0;
  private filled = false;
  private arrivalIn = 0;
  private departureIn = 0;
  private lastFocusX = Number.NaN;
  private lastFocusY = Number.NaN;
  private windX = 0;
  private windZ = 0;

  // The view this frame.
  private readonly frustum = new THREE.Frustum();
  private readonly projView = new THREE.Matrix4();
  private readonly sphere = new THREE.Sphere();
  private camX = 0;
  private camY = 0;
  private camZ = 0;
  private fwdX = 0;
  private fwdY = 0;
  private fwdZ = -1;
  private fogFar = VIEW_RADIUS;
  // Picked points (no allocation).
  private pickX = 0;
  private pickZ = 0;

  constructor(
    private readonly scene: THREE.Scene,
    /** Scene height of the ground at (x, z), null without terrain. */
    private readonly groundAt: GroundAt,
    /** The lake's size: homes are picked inside it. */
    private readonly lake: LakeExtent,
    options: BirdLayerOptions = {},
  ) {
    this.boids = new Boids(MAX_FLOCKS, MAX_FLOCK_SIZE, groundAt);
    const n = this.boids.capacity;
    this.random = mulberry32(options.seed ?? floor(Math.random() * 4294967296));
    this.fullFlocks = !!options.fullFlocks;
    this.sizeK = new Float32Array(n).fill(1);
    this.plumage = new Float32Array(n);
    this.beatHz = new Float32Array(n).fill(BEAT_HZ);
    this.phase = new Float32Array(n);
    this.flap = new Float32Array(n);
    this.flapTimer = new Float32Array(n);
    this.flapOn = new Uint8Array(n);

    this.geometry = buildGullGeometry();
    this.gullAttr = new THREE.InstancedBufferAttribute(new Float32Array(n * 3), 3);
    this.gullAttr.setUsage(THREE.DynamicDrawUsage);
    this.geometry.setAttribute('aGull', this.gullAttr);
    this.material = makeGullMaterial();
    this.mesh = new THREE.InstancedMesh(this.geometry, this.material, n);
    this.mesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    this.mesh.count = 0;
    this.mesh.visible = false;
    this.mesh.frustumCulled = false; // culled per flock here
    this.mesh.name = 'gulls';
    scene.add(this.mesh);
  }

  /** Birds drawn in the last frame. */
  get drawn(): number {
    return this.mesh.visible ? this.mesh.count : 0;
  }

  /** Whether flock `f` was drawn in the last frame, and its fade (1 = full size). */
  flockDrawn(f: number): boolean {
    return this.seen[f] === 1;
  }

  flockFade(f: number): number {
    return this.fade[f];
  }

  update(frame: FrameContext): void {
    const dt = frame.dt > 0 ? min(MAX_FRAME_DT, frame.dt) : 0;
    this.age += dt;
    const budget = BIRD_BUDGET[frame.quality] ?? BIRD_BUDGET.medium;
    this.stepDt = 1 / budget.hz;
    this.watchView(frame);
    const wind = Number.isFinite(frame.windStrength) ? frame.windStrength * KNOT : 0;
    const dir = (frame.windDirection * Math.PI) / 180;
    this.windX = cos(dir) * wind;
    this.windZ = sin(dir) * wind;
    this.boids.setWind(this.windX, this.windZ);
    const presence = this.fullFlocks ? 1 : birdPresence(frame.weather, frame.env);
    this.manage(frame, budget, presence, dt);
    if (this.boids.live === 0) {
      this.hide();
      return;
    }
    this.material.emissiveIntensity = UNDERSIDE_FILL * frame.env.daylight * (1 - 0.5 * frame.env.overcast);
    this.acc += dt;
    for (let k = 0; k < MAX_STEPS_PER_FRAME && this.acc >= this.stepDt; k++) {
      this.prepareStep();
      this.boids.step(this.stepDt);
      this.measureFlocks();
      this.acc -= this.stepDt;
    }
    if (this.acc > this.stepDt) {
      this.acc = this.stepDt;
    }
    this.draw(dt, this.acc / this.stepDt);
  }

  dispose(): void {
    this.scene.remove(this.mesh);
    this.mesh.dispose();
    this.geometry.dispose();
    this.material.dispose();
  }

  /** The camera, its frustum and the haze this frame; a jump of the view starts the sky afresh. */
  private watchView(frame: FrameContext): void {
    const cam = frame.camera;
    cam.updateMatrixWorld();
    this.projView.multiplyMatrices(cam.projectionMatrix, cam.matrixWorldInverse);
    this.frustum.setFromProjectionMatrix(this.projView);
    const e = cam.matrixWorld.elements;
    this.camX = e[12];
    this.camY = e[13];
    this.camZ = e[14];
    const fl = hypot(e[8], e[9], e[10]) || 1;
    this.fwdX = -e[8] / fl;
    this.fwdY = -e[9] / fl;
    this.fwdZ = -e[10] / fl;
    this.fogFar = frame.env.fogFar > 0 ? frame.env.fogFar : VIEW_RADIUS;
    if (hypot(frame.focusX - this.lastFocusX, frame.focusY - this.lastFocusY) > SNAP_DISTANCE) {
      for (let f = 0; f < MAX_FLOCKS; f++) {
        this.remove(f);
      }
      this.filled = false;
    }
    this.lastFocusX = frame.focusX;
    this.lastFocusY = frame.focusY;
  }

  /** True if a sphere is outside the camera's frustum or deep in the haze (the fog works on view depth). */
  private outOfView(x: number, y: number, z: number, r: number): boolean {
    const depth = (x - this.camX) * this.fwdX + (y - this.camY) * this.fwdY + (z - this.camZ) * this.fwdZ;
    if (depth - r > this.fogFar) {
      return true;
    }
    this.sphere.center.set(x, y, z);
    this.sphere.radius = r;
    return !this.frustum.intersectsSphere(this.sphere);
  }

  /** Flocks coming, going, moving on and following the player (a few flocks: cheap). */
  private manage(frame: FrameContext, budget: BirdBudget, presence: number, dt: number): void {
    const b = this.boids;
    this.arrivalIn -= dt;
    this.departureIn -= dt;
    let active = 0;
    for (let f = 0; f < MAX_FLOCKS; f++) {
      if (this.state[f] === ACTIVE) {
        if (f >= budget.flocks) {
          this.depart(f, frame); // the quality went down
          continue;
        }
        active++;
        this.timer[f] -= dt;
        this.unseen[f] = this.near[f] ? 0 : this.unseen[f] + dt;
        // Left behind (past the haze, or behind the camera and unseen for a
        // while - a boat sails away from its gulls): moved, unseen, ahead.
        const behind = (this.cx[f] - this.camX) * this.fwdX + (this.cz[f] - this.camZ) * this.fwdZ < -RECYCLE_BEHIND;
        const far = hypot(this.cx[f] - frame.focusX, this.cz[f] - frame.focusY) > RECYCLE_DISTANCE;
        if (!this.near[f] && (far || (behind && this.unseen[f] > RECYCLE_UNSEEN))) {
          this.spawn(f, frame, budget, presence, false);
        } else if (this.timer[f] <= 0 || hypot(b.homeX[f] - frame.focusX, b.homeZ[f] - frame.focusY) > HOME_LEASH) {
          this.rehome(f, frame);
        }
      } else if (this.state[f] === LEAVING) {
        this.timer[f] += dt;
        if (!this.near[f]) {
          this.remove(f); // out of view: gone
        } else if (this.timer[f] > LEAVE_TIMEOUT) {
          this.fade[f] -= dt / FADE_TIME;
          if (this.fade[f] <= 0) {
            this.remove(f);
          }
        }
      }
    }
    const target = presence * budget.flocks;
    if (!this.filled) {
      // The first flocks (or the first after a jump of the view) are simply there.
      if (frame.weather || this.age > FILL_WAIT) {
        this.filled = true;
        const n = min(budget.flocks, round(target));
        for (let f = 0; f < n; f++) {
          this.spawn(f, frame, budget, presence, true);
        }
      }
      return;
    }
    if (target >= active + 0.5 + HYSTERESIS) {
      if (this.arrivalIn <= 0) {
        const f = this.freeSlot(budget.flocks);
        if (f >= 0) {
          this.spawn(f, frame, budget, presence, false);
          this.arrivalIn = ARRIVAL_GAP * (1 + 0.5 * this.random());
        }
      }
    } else if (target <= active - 0.5 - HYSTERESIS && this.departureIn <= 0) {
      const f = this.pickLeaver();
      if (f >= 0) {
        this.depart(f, frame);
        this.departureIn = DEPARTURE_GAP * (1 + 0.5 * this.random());
      }
    }
  }

  /**
   * Sends flock `f` out: a new home near the player and a new look. `atHome`:
   * right there circling (the first flocks); otherwise it flies in from out
   * of view.
   */
  private spawn(f: number, frame: FrameContext, budget: BirdBudget, presence: number, atHome: boolean): void {
    const b = this.boids;
    const size = this.fullFlocks ? budget.flockSize : this.flockSize(budget.flockSize, presence);
    this.pickHome(frame);
    const hx = this.pickX;
    const hz = this.pickZ;
    b.homeX[f] = hx;
    b.homeZ[f] = hz;
    this.styleFlock(f, size);
    let x: number;
    let z: number;
    let heading: number;
    if (atHome) {
      const a = this.random() * TWO_PI;
      const r = max(1, b.orbit[f]);
      x = hx + cos(a) * r;
      z = hz + sin(a) * r;
      heading = a + (b.sense[f] * Math.PI) / 2; // along the circle
    } else {
      this.pickSpawn(frame, (b.low[f] + b.high[f]) / 2);
      x = this.pickX;
      z = this.pickZ;
      heading = atan2(hz - z, hx - x);
    }
    const ground = this.groundAt(x, z);
    const y = max((b.low[f] + b.high[f]) / 2, (ground !== null && ground > 0 ? ground : 0) + b.tuning.clearance + 1);
    b.place(f, size, x, y, z, heading, SPAWN_SPREAD, this.random);
    for (let k = 0; k < size; k++) {
      const i = f * b.slots + k;
      this.sizeK[i] = 1 + (this.random() * 2 - 1) * SIZE_JITTER;
      this.plumage[i] = this.random() < JUVENILE_SHARE ? 1 : 0;
      this.beatHz[i] = BEAT_HZ * (1 + (this.random() * 2 - 1) * BEAT_JITTER);
      this.phase[i] = this.random() * TWO_PI;
      this.flapOn[i] = this.random() < 0.3 ? 1 : 0;
      this.flap[i] = this.flapOn[i];
      this.flapTimer[i] = this.random() * GLIDE_BOUT;
    }
    this.state[f] = ACTIVE;
    this.timer[f] = REHOME_MIN + this.random() * REHOME_SPAN;
    this.fade[f] = 1;
    this.seen[f] = 0;
    this.near[f] = 0;
    this.unseen[f] = 0;
    this.measureFlock(f);
  }

  /** The flock glides off to a new home near the player, maybe higher or lower. */
  private rehome(f: number, frame: FrameContext): void {
    const b = this.boids;
    this.pickHome(frame);
    b.homeX[f] = this.pickX;
    b.homeZ[f] = this.pickZ;
    this.styleFlock(f, b.size[f]);
    this.timer[f] = REHOME_MIN + this.random() * REHOME_SPAN;
  }

  /** Altitude band, circles (or, a lone gull, hanging in the wind) and which way round. */
  private styleFlock(f: number, size: number): void {
    const b = this.boids;
    const low = this.random() < SOAR_SHARE ? SOAR_LOW + this.random() * SOAR_LOW_SPAN : BAND_LOW + this.random() * BAND_LOW_SPAN;
    b.low[f] = low;
    b.high[f] = low + BAND_DEPTH + this.random() * BAND_DEPTH_SPAN;
    b.sense[f] = this.random() < 0.5 ? 1 : -1;
    if (size <= 1) {
      b.orbit[f] = this.random() < HOLD_SHARE ? 0 : SOLO_ORBIT_MIN + this.random() * SOLO_ORBIT_SPAN;
    } else {
      b.orbit[f] = ORBIT_MIN + this.random() * ORBIT_SPAN;
    }
  }

  /** Flock `f` flies off, out and away from the player and up; out of view it is simply gone. */
  private depart(f: number, frame: FrameContext): void {
    if (!this.near[f]) {
      this.remove(f);
      return;
    }
    const b = this.boids;
    let dx = this.cx[f] - frame.focusX;
    let dz = this.cz[f] - frame.focusY;
    const d = hypot(dx, dz);
    if (d > 1) {
      dx /= d;
      dz /= d;
    } else {
      dx = this.fwdX;
      dz = this.fwdZ;
    }
    this.state[f] = LEAVING;
    this.timer[f] = 0;
    b.homeX[f] = frame.focusX + dx * LEAVE_DISTANCE;
    b.homeZ[f] = frame.focusY + dz * LEAVE_DISTANCE;
    b.homeVX[f] = 0;
    b.homeVZ[f] = 0;
    b.orbit[f] = LEAVE_ORBIT;
    b.low[f] = LEAVE_LOW;
    b.high[f] = LEAVE_HIGH;
  }

  private remove(f: number): void {
    this.boids.remove(f);
    this.state[f] = IDLE;
    this.seen[f] = 0;
    this.near[f] = 0;
    this.fade[f] = 1;
  }

  private freeSlot(limit: number): number {
    for (let f = 0; f < limit; f++) {
      if (this.state[f] === IDLE) {
        return f;
      }
    }
    return -1;
  }

  /** The flock to send away: one out of view (it just goes), else the farthest. */
  private pickLeaver(): number {
    let best = -1;
    let bestScore = Number.NEGATIVE_INFINITY;
    for (let f = 0; f < MAX_FLOCKS; f++) {
      if (this.state[f] !== ACTIVE) {
        continue;
      }
      const score = (this.near[f] ? 0 : 1e6) + hypot(this.cx[f] - this.camX, this.cz[f] - this.camZ);
      if (score > bestScore) {
        bestScore = score;
        best = f;
      }
    }
    return best;
  }

  /** Lone gulls are common, flocks mostly small; fewer birds when fewer are out. */
  private flockSize(biggest: number, presence: number): number {
    if (this.random() < SINGLE_SHARE) {
      return 1;
    }
    const n = 2 + floor(pow(this.random(), 1.5) * (biggest - 1));
    return max(1, min(biggest, round(n * (0.5 + 0.5 * presence))));
  }

  /** A home near the player (into pickX / pickZ): over water, inside the lake, mostly ahead. */
  private pickHome(frame: FrameContext): void {
    const level = hypot(this.fwdX, this.fwdZ);
    const ahead = atan2(this.fwdZ, this.fwdX);
    for (let t = 0; t < HOME_TRIES; t++) {
      const a = level > 0.2 && this.random() < AHEAD_SHARE ? ahead + (this.random() * 2 - 1) * AHEAD_SPREAD : this.random() * TWO_PI;
      const d = HOME_NEAR + this.random() * (HOME_FAR - HOME_NEAR);
      this.pickX = insideLake(frame.focusX + cos(a) * d, this.lake.worldWidth);
      this.pickZ = insideLake(frame.focusY + sin(a) * d, this.lake.worldHeight);
      const g = this.groundAt(this.pickX, this.pickZ);
      if (g === null || !(g > WATER_LINE)) {
        return;
      }
    }
  }

  /**
   * Where an arriving flock appears (into pickX / pickZ), out of view: ahead,
   * just past the haze - it flies in toward the player and comes out of the
   * haze like everything else, and a fast boat runs into it rather than away
   * from it - else anywhere round the player out of the frustum, else behind
   * the camera.
   */
  private pickSpawn(frame: FrameContext, y: number): void {
    const h = hypot(this.fwdX, this.fwdZ);
    const bx = h > 1e-3 ? this.fwdX / h : 1;
    const bz = h > 1e-3 ? this.fwdZ / h : 0;
    for (let t = 0; t < SPAWN_TRIES; t++) {
      const ahead = this.fogFar + SPAWN_SPREAD + SPAWN_PAST_HAZE + this.random() * SPAWN_PAST_HAZE;
      const side = (this.random() * 2 - 1) * ahead * SPAWN_AHEAD_WIDTH;
      const x = this.camX + bx * ahead - bz * side;
      const z = this.camZ + bz * ahead + bx * side;
      if (hypot(x - frame.focusX, z - frame.focusY) < RECYCLE_DISTANCE - SPAWN_PAST_HAZE && this.outOfView(x, y, z, SPAWN_SPREAD + 2)) {
        this.pickX = x;
        this.pickZ = z;
        return;
      }
    }
    for (let t = 0; t < SPAWN_TRIES; t++) {
      const a = this.random() * TWO_PI;
      const d = SPAWN_NEAR + this.random() * (SPAWN_FAR - SPAWN_NEAR);
      const x = frame.focusX + cos(a) * d;
      const z = frame.focusY + sin(a) * d;
      if (this.outOfView(x, y, z, SPAWN_SPREAD + 2)) {
        this.pickX = x;
        this.pickZ = z;
        return;
      }
    }
    this.pickX = this.camX - bx * SPAWN_BEHIND;
    this.pickZ = this.camZ - bz * SPAWN_BEHIND;
  }

  /** Before a step: who is stepped (flocks out of view every SLEEP_EVERY steps), the camera, drifting homes. */
  private prepareStep(): void {
    const b = this.boids;
    b.setAvoid(this.camX, this.camY, this.camZ, CAMERA_KEEP_OUT);
    for (let f = 0; f < MAX_FLOCKS; f++) {
      b.awake[f] = this.near[f] || this.state[f] === LEAVING || (this.steps + f) % SLEEP_EVERY === 0 ? 1 : 0;
      const drift = this.state[f] === ACTIVE ? HOME_DRIFT : 0;
      b.homeVX[f] = this.windX * drift;
      b.homeVZ[f] = this.windZ * drift;
    }
    this.steps++;
  }

  private measureFlocks(): void {
    for (let f = 0; f < MAX_FLOCKS; f++) {
      if (this.boids.size[f]) {
        this.measureFlock(f);
      }
    }
  }

  /** Centre and radius of flock `f` (for culling and recycling). */
  private measureFlock(f: number): void {
    const b = this.boids;
    const n = b.size[f];
    const start = f * b.slots;
    let x = 0;
    let y = 0;
    let z = 0;
    for (let i = start; i < start + n; i++) {
      x += b.x[i];
      y += b.y[i];
      z += b.z[i];
    }
    x /= n || 1;
    y /= n || 1;
    z /= n || 1;
    let r2 = 0;
    for (let i = start; i < start + n; i++) {
      const dx = b.x[i] - x;
      const dy = b.y[i] - y;
      const dz = b.z[i] - z;
      r2 = max(r2, dx * dx + dy * dy + dz * dz);
    }
    this.cx[f] = x;
    this.cy[f] = y;
    this.cz[f] = z;
    this.cr[f] = sqrt(r2);
  }

  /** Writes the visible flocks' birds (interpolated between steps) into the instance buffers. */
  private draw(dt: number, alpha: number): void {
    const b = this.boids;
    const m = this.mesh.instanceMatrix.array as Float32Array;
    const g = this.gullAttr.array as Float32Array;
    // Birds lie within one step's flight of their flock's last measured sphere.
    const margin = (b.tuning.maxSpeed + hypot(this.windX, this.windZ)) * this.stepDt + GULL_SPAN;
    const flapK = 1 - exp(-FLAP_EASE * dt);
    let n = 0;
    for (let f = 0; f < MAX_FLOCKS; f++) {
      this.seen[f] = 0;
      this.near[f] = 0;
      if (!b.size[f]) {
        continue;
      }
      const r = this.cr[f] + margin;
      const visible = !this.outOfView(this.cx[f], this.cy[f], this.cz[f], r);
      this.near[f] = visible || !this.outOfView(this.cx[f], this.cy[f], this.cz[f], r + VIEW_MARGIN) ? 1 : 0;
      const scale = GULL_SPAN * this.fade[f];
      if (!visible || scale < 1e-3) {
        continue;
      }
      this.seen[f] = 1;
      const end = f * b.slots + b.size[f];
      for (let i = f * b.slots; i < end; i++) {
        this.flapStep(i, f, dt, flapK);
        writeBird(m, n * 16, b, i, alpha, scale * this.sizeK[i]);
        g[n * 3] = this.phase[i];
        g[n * 3 + 1] = this.flap[i];
        g[n * 3 + 2] = this.plumage[i];
        n++;
      }
    }
    this.mesh.count = n;
    this.mesh.visible = n > 0;
    if (n > 0) {
      this.mesh.instanceMatrix.needsUpdate = true;
      this.gullAttr.needsUpdate = true;
    }
  }

  /** Bouts of flapping and gliding; climbing and leaving take wingbeats. */
  private flapStep(i: number, f: number, dt: number, k: number): void {
    let t = this.flapTimer[i] - dt;
    if (t <= 0) {
      const on = this.flapOn[i] ? 0 : 1;
      this.flapOn[i] = on;
      const hanging = this.boids.orbit[f] <= 0 ? 2 : 1;
      t = on ? FLAP_BOUT + this.random() * FLAP_BOUT_SPAN : (GLIDE_BOUT + this.random() * GLIDE_BOUT_SPAN) * hanging;
    }
    this.flapTimer[i] = t;
    const want = this.flapOn[i] || this.state[f] === LEAVING || this.boids.vy[i] > FLAP_CLIMB ? 1 : 0;
    this.flap[i] += (want - this.flap[i]) * k;
    const p = this.phase[i] + TWO_PI * this.beatHz[i] * dt;
    this.phase[i] = p >= TWO_PI ? p - TWO_PI : p;
  }

  private hide(): void {
    if (this.mesh.visible) {
      this.mesh.visible = false;
      this.mesh.count = 0;
    }
    this.seen.fill(0);
    this.near.fill(0);
  }
}

/**
 * Instance matrix of bird `i` at `alpha` between its last two steps: nose
 * along its air velocity (pitched by a share of the climb), rolled by its
 * bank, scaled to `scale`. Model axes: +x forward, +y up, +z right wing.
 */
function writeBird(m: Float32Array, o: number, b: Boids, i: number, alpha: number, scale: number): void {
  const x = b.px[i] + (b.x[i] - b.px[i]) * alpha;
  const y = b.py[i] + (b.y[i] - b.py[i]) * alpha;
  const z = b.pz[i] + (b.z[i] - b.pz[i]) * alpha;
  let fx = b.pvx[i] + (b.vx[i] - b.pvx[i]) * alpha;
  let fy = (b.pvy[i] + (b.vy[i] - b.pvy[i]) * alpha) * PITCH_SHARE;
  let fz = b.pvz[i] + (b.vz[i] - b.pvz[i]) * alpha;
  const fl = sqrt(fx * fx + fy * fy + fz * fz) || 1;
  fx /= fl;
  fy /= fl;
  fz /= fl;
  // Level right vector, then up = right x forward.
  const hl = sqrt(fx * fx + fz * fz);
  const rx = hl > 1e-4 ? -fz / hl : 0;
  const rz = hl > 1e-4 ? fx / hl : 1;
  const ux = -rz * fy;
  const uy = rz * fx - rx * fz;
  const uz = rx * fy;
  const bank = b.pbank[i] + (b.bank[i] - b.pbank[i]) * alpha;
  const c = cos(bank) * scale;
  const s = sin(bank) * scale;
  m[o] = fx * scale;
  m[o + 1] = fy * scale;
  m[o + 2] = fz * scale;
  m[o + 3] = 0;
  m[o + 4] = c * ux + s * rx;
  m[o + 5] = c * uy;
  m[o + 6] = c * uz + s * rz;
  m[o + 7] = 0;
  m[o + 8] = c * rx - s * ux;
  m[o + 9] = -s * uy;
  m[o + 10] = c * rz - s * uz;
  m[o + 11] = 0;
  m[o + 12] = x;
  m[o + 13] = y;
  m[o + 14] = z;
  m[o + 15] = 1;
}

/** Keeps a coordinate inside the lake's side of length `size` (its middle if the lake is tiny; as is if unknown). */
function insideLake(v: number, size: number): number {
  if (!(size > 0)) {
    return v;
  }
  if (size <= 2 * LAKE_MARGIN) {
    return size / 2;
  }
  return v < LAKE_MARGIN ? LAKE_MARGIN : v > size - LAKE_MARGIN ? size - LAKE_MARGIN : v;
}

function finite(v: number | undefined): number {
  return v !== undefined && Number.isFinite(v) ? v : 0;
}

function clamp01(v: number | undefined): number {
  return v === undefined || !(v > 0) ? 0 : v > 1 ? 1 : v;
}
