import * as THREE from 'three';
import { VesselClass, WorldMap } from '../../../../store/simulation/simulation.models';
import { deg2rad, pointOfSailBeta, smoothingFactor } from '../../shared/sim-math';
import { BeachConditions, BeachLife, BeachObstacle, LocalRider, LocalVessel, beachLifeFor } from '../locals/beach-life';
import { windGust } from '../sim-render-utils';
import { BoatModelFactory, BoatVisual, RigParams, createRigParams } from './boat-model-factory';
import { FrameContext, VIEW_RADIUS, frozenLake } from './scene-types';

/** A local rider's craft: their board, or in winter the same on skates. */
export function localVessel(vessel: LocalVessel, winter: boolean): VesselClass {
  return winter ? (vessel === 'kite' ? 'ice_kite' : 'ice_windsurf') : vessel;
}

/** A rider gets a model within this distance of the view's centre (world units) and loses it past the second. */
const SHOW_RADIUS = VIEW_RADIUS + 4;
const HIDE_RADIUS = VIEW_RADIUS + 10;
/** At most this many local riders are modelled at once (the nearest). */
export const MAX_LOCAL_VISUALS = 16;
const HEEL_EASE_RATE = 6;
const PITCH_EASE_RATE = 12;
/** Jump heights are in metres; one world unit is about five. */
const METRES_PER_UNIT = 5;
/** Kite parked overhead from this elevation (deg), as the server's flag. */
const ZENITH_DEG = 80;

const X_AXIS = new THREE.Vector3(1, 0, 0);
const Y_AXIS = new THREE.Vector3(0, 1, 0);
const Z_AXIS = new THREE.Vector3(0, 0, 1);

/**
 * The towns' windsurfers and kiters in 3D: scenery only (no labels, not on the
 * compass, nothing to hit). The life on the beaches itself runs in
 * {@link BeachLife}; this layer gives the riders near the player the same
 * models the players' boards use (from the scene's own factory, so geometry is
 * shared), posed like a board from a snapshot, and frees them again when the
 * riders go home or out of sight. Nothing is built for towns far away.
 */
export class LocalsLayer {
  private readonly visuals = new Map<string, BoatVisual>();
  private readonly p: RigParams = createRigParams();
  private readonly cond: BeachConditions = { windDirection: 0, windStrength: 0, daylight: 1, waveHeight: 0.4 };
  private readonly qYaw = new THREE.Quaternion();
  private readonly qPitch = new THREE.Quaternion();
  private readonly qRoll = new THREE.Quaternion();
  /** Distances of the riders to the view's centre this frame (reused). */
  private dist = new Float32Array(0);
  private picked = new Uint8Array(0);
  private life: BeachLife | null = null;
  private mapRef: WorldMap | null = null;
  /** A frozen lake: the riders' boards stand on skates. */
  private winter = false;

  constructor(
    private readonly scene: THREE.Scene,
    private readonly factory: BoatModelFactory,
    /** Scene height of the ground at world (x, y), null without terrain. */
    private readonly groundAt: (x: number, y: number) => number | null,
    /** Seconds on a clock shared by the 2D and 3D views (the beach life outlives either). */
    private readonly clock: () => number = () => performance.now() / 1000,
    /** Models at most this many riders at once (the nearest). */
    private readonly maxVisuals = MAX_LOCAL_VISUALS,
  ) {}

  /** Riders with a model right now. */
  get modelled(): number {
    return this.visuals.size;
  }

  /** Advances the beach life and poses the riders near the view (call once per frame). */
  update(frame: FrameContext, map: WorldMap | null, boats: readonly BeachObstacle[]): void {
    const winter = frozenLake(frame);
    if (map !== this.mapRef || winter !== this.winter) {
      this.mapRef = map;
      this.winter = winter;
      this.life = beachLifeFor(map);
      this.clear();
    }
    const life = this.life;
    if (!life) {
      return;
    }
    const cond = this.cond;
    cond.windDirection = frame.windDirection;
    cond.windStrength = frame.windStrength;
    cond.daylight = frame.env.daylight;
    // A frozen lake: the riders come out on skates and ride the flat ice.
    cond.waveHeight = winter ? 0 : frame.weather?.waveHeight ?? 0.4;
    // Nobody further than this ever gets a model: out of sight for the beach life.
    cond.viewX = frame.focusX;
    cond.viewY = frame.focusY;
    cond.viewRadius = HIDE_RADIUS;
    life.update(this.clock(), cond, boats);
    this.pick(life.riders, frame.focusX, frame.focusY);

    const riders = life.riders;
    for (let i = 0; i < riders.length; i++) {
      const r = riders[i];
      let visual = this.visuals.get(r.id);
      if (!this.picked[i]) {
        if (visual) {
          this.drop(r.id, visual);
        }
        continue;
      }
      if (!visual) {
        visual = this.factory.createBoat(r.id, false, localVessel(r.vessel, this.winter));
        visual.heelRad = deg2rad(r.heelDeg);
        this.visuals.set(r.id, visual);
        this.scene.add(visual.group);
      }
      this.pose(r, visual, frame);
    }
  }

  /** Removes every rider's model and frees what the riders own (the factory's shared parts stay). */
  dispose(): void {
    this.clear();
    this.life = null;
    this.mapRef = null;
  }

  private clear(): void {
    for (const [id, visual] of this.visuals) {
      this.drop(id, visual);
    }
  }

  private drop(id: string, visual: BoatVisual): void {
    this.scene.remove(visual.group);
    visual.dispose();
    this.visuals.delete(id);
  }

  /**
   * Marks the riders that get a model: out of the house and near the view
   * (a little hysteresis), the nearest `maxVisuals` when there are more.
   */
  private pick(riders: readonly LocalRider[], fx: number, fy: number): void {
    const n = riders.length;
    if (this.dist.length < n) {
      this.dist = new Float32Array(n);
      this.picked = new Uint8Array(n);
    }
    let count = 0;
    for (let i = 0; i < n; i++) {
      const r = riders[i];
      const d = Math.hypot(r.x - fx, r.y - fy);
      const reach = this.visuals.has(r.id) ? HIDE_RADIUS : SHOW_RADIUS;
      const want = r.visible && d <= reach;
      this.dist[i] = d;
      this.picked[i] = want ? 1 : 0;
      count += want ? 1 : 0;
    }
    // Too many in view: keep the nearest (drop the farthest one at a time; it is a handful).
    while (count > this.maxVisuals) {
      let far = -1;
      for (let i = 0; i < n; i++) {
        if (this.picked[i] && (far < 0 || this.dist[i] > this.dist[far])) {
          far = i;
        }
      }
      this.picked[far] = 0;
      count--;
    }
  }

  /** Places one rider on the water (or the sand) and sets its rig, like a board from a snapshot. */
  private pose(r: LocalRider, visual: BoatVisual, frame: FrameContext): void {
    const { t, dt, waves } = frame;
    visual.heelRad += (deg2rad(r.heelDeg) - visual.heelRad) * smoothingFactor(HEEL_EASE_RATE, dt);
    visual.lift = r.airborne ? Math.max(0, r.jumpHeight) / METRES_PER_UNIT : 0;
    visual.jumpPitch += ((r.airborne ? deg2rad(r.jumpPitch) : 0) - visual.jumpPitch) * smoothingFactor(PITCH_EASE_RATE, dt);
    let y = waves.height(r.x, r.y, t);
    if (r.ashore) {
      y = Math.max(y, this.groundAt(r.x, r.y) ?? y);
    }
    const g = visual.group;
    g.position.set(r.x, y + visual.lift, r.y);
    this.qYaw.setFromAxisAngle(Y_AXIS, -r.heading);
    this.qPitch.setFromAxisAngle(Z_AXIS, visual.jumpPitch);
    this.qRoll.setFromAxisAngle(X_AXIS, visual.hullRoll * visual.heelRad);
    g.quaternion.copy(this.qYaw);
    visual.body.quaternion.copy(this.qPitch).multiply(this.qRoll);

    const p = this.p;
    const headingDeg = (r.heading * 180) / Math.PI;
    p.mainDeploy = r.rigDown ? 0 : 1;
    p.mainSheet = r.sheet;
    p.jibDeploy = 0;
    p.jibSheet = 0;
    p.mainLuff = r.luffing;
    p.jibLuff = true;
    p.lee = r.heelDeg >= 0 ? 1 : -1;
    p.jibSide = p.lee;
    p.gust = windGust(frame.windStrength);
    p.camberScale = 0.35 + 0.85 * (pointOfSailBeta(headingDeg, r.windDir) / 180);
    p.sailsHidden = false;
    p.sparsHidden = false;
    p.t = t;
    p.dt = dt;
    p.heelRad = visual.heelRad;
    p.windLocal = deg2rad(r.windDir) - r.heading;
    p.mainDown = r.rigDown;
    p.anchored = false;
    p.capsized = false;
    p.sunk = false;
    p.planing = r.planing;
    p.kiteUp = !r.rigDown;
    p.rigDown = r.rigDown;
    p.rake = r.rake;
    p.kiteAngle = r.kiteAngle;
    p.kiteElevation = r.kiteElevation;
    p.kiteZenith = r.kiteElevation >= ZENITH_DEG;
    p.airborne = r.airborne;
    p.lift = visual.lift;
    p.landing = r.landing;
    p.edge = r.edge;
    p.ramp = r.ramp;
    p.richFx = frame.quality !== 'low';
    p.walking = r.walking;
    p.ashore = r.ashore || this.winter; // on the ice nobody wades
    p.speed = r.speed;
    p.stowed = r.stowed;
    p.kiteHeading = r.kiteHeading;
    p.kiteSteer = r.kiteSteer;
    p.engineDown = false;
    p.engineOn = false;
    p.throttle = 0;
    p.rudder = 0;
    p.lamps = 0;
    p.viewBearing = 0;
    this.factory.updateRig(visual, p);
  }
}
