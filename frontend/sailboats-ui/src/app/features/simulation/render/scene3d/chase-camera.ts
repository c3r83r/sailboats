import * as THREE from 'three';
import { clamp, signedRadDelta, smoothingFactor } from '../../shared/sim-math';
import { VIEW_RADIUS } from './scene-types';

const FOV = 52;
const NEAR = 0.2; // a little more room before the near plane cuts into nearby roofs and rocks
const FAR = 400;
const ORBIT_SPEED = 1.8; // rad/s while an orbit key is held
const PITCH_SPEED = 1.1; // rad/s while up/down is held
const DEFAULT_ELEVATION = 0.42; // rad above the boat (low enough to see the sky)
const MIN_ELEVATION = 0.12;
const MAX_ELEVATION = 1.4;
const DEFAULT_RADIUS = 5.83;
const MIN_RADIUS = 2.6;
const MAX_RADIUS = 24;
const ZOOM_STEP = 1.12;
const LOOK_HEIGHT = 1.45; // look above the boat: horizon mid-frame, room for the clouds
const FRAMING_RATE = 3; // 1/s — easing to a new vessel's framing
/** Kite framing: ease rate (1/s), how far the camera swings to look at the kite, look point share, back-off, tilt, wider FOV (deg). */
const SUBJECT_RATE = 1.6;
const SUBJECT_YAW_SHARE = 0.8;
const SUBJECT_LOOK_SHARE = 0.42;
const SUBJECT_BACKOFF = 0.4;
const SUBJECT_DIP = 0.12;
const SUBJECT_FOV = 10;
const SUBJECT_HIGH_BACKOFF = 0.45;
const SUBJECT_HIGH_LOOK = 0.16;
const YAW_RATE = 3.5; // 1/s — trails the turn with a gentle lag
const POSITION_RATE = 6;
const LOOK_RATE = 8;
const GROUND_CLEARANCE = 0.6; // keep the camera this far above the water / beach
/** Over land the camera also clears rooftops (3D houses are < ~0.6 units tall). */
const LAND_CLEARANCE = 1.1;
/** Ground above this scene height counts as dry land (not beach or water). */
const LAND_Y = 0.05;

/**
 * Third-person chase camera locked astern of the player and turning WITH the
 * boat's heading (so steering swings the world, the boat stays centred). Keys
 * or a left-button drag orbit/tilt it, the wheel zooms, and everything is
 * eased frame-rate independently so the view never snaps (which read as jitter).
 */
export class ChaseCamera {
  readonly camera = new THREE.PerspectiveCamera(FOV, 16 / 9, NEAR, FAR);
  /** -1 / 0 / +1 while an orbit key is held. */
  orbitDir = 0;
  /** -1 / 0 / +1 while a pitch key is held. */
  pitchDir = 0;
  private orbit = 0; // azimuth offset (rad) added to the astern view
  private elevation = DEFAULT_ELEVATION;
  private radius = DEFAULT_RADIUS;
  /** Per-vessel framing (radius factor, look height), eased toward the target. */
  private framing = 1;
  private lookHeight = LOOK_HEIGHT;
  private framingTarget = 1;
  private lookHeightTarget = LOOK_HEIGHT;
  /** A second subject kept in frame (the player's kite), eased in and out. */
  private readonly subject = new THREE.Vector3();
  private subjectOn = false;
  private subjectWeight = 0;
  private subjectYaw = 0;
  private yaw: number | null = null;
  private ready = false;
  private readonly look = new THREE.Vector3();
  private readonly desired = new THREE.Vector3();
  private readonly lookTarget = new THREE.Vector3();

  constructor() {
    this.camera.position.set(0, 24, 20);
  }

  setAspect(aspect: number): void {
    this.camera.aspect = aspect;
    this.camera.updateProjectionMatrix();
  }

  /** Mouse wheel: negative delta zooms in. */
  zoom(deltaY: number): void {
    const factor = deltaY < 0 ? 1 / ZOOM_STEP : ZOOM_STEP;
    this.radius = clamp(this.radius * factor, MIN_RADIUS, MAX_RADIUS);
  }

  /**
   * Frames the player's vessel: `radiusScale` multiplies the (zoomable)
   * distance, `lookHeight` is how far above the hull the camera aims.
   */
  setFraming(radiusScale: number, lookHeight: number): void {
    this.framingTarget = radiusScale;
    this.lookHeightTarget = lookHeight;
  }

  /**
   * Keeps a second point in frame (world coordinates) — the kite: the camera
   * swings round behind the rider on the side away from it, looks between the
   * two, backs off and widens a little. `active` false eases back.
   */
  setSubject(x: number, y: number, z: number, active: boolean): void {
    // While fading out keep the last subject: snapping it to the origin would
    // swing the camera toward the lake corner (e.g. after a kite crash).
    if (active) {
      this.subject.set(x, y, z);
    }
    this.subjectOn = active;
  }

  /**
   * Mouse drag (left button): orbits round the boat by `dOrbit` and tilts by
   * `dElevation` (rad), at once - as the arrow keys do, so dragging right
   * swings it like the right arrow, dragging down raises it.
   */
  drag(dOrbit: number, dElevation: number): void {
    if (Number.isFinite(dOrbit)) {
      this.orbit += dOrbit;
    }
    if (Number.isFinite(dElevation)) {
      this.elevation = clamp(this.elevation + dElevation, MIN_ELEVATION, MAX_ELEVATION);
    }
  }

  /** Back to the default astern view (orbit and tilt), keeping the zoom. */
  resetView(): void {
    this.orbit = 0;
    this.elevation = DEFAULT_ELEVATION;
  }

  /** Let the camera jump (not fly) to the boat on the next frame (teleport). */
  snapNextFrame(): void {
    this.ready = false;
  }

  stopInput(): void {
    this.orbitDir = 0;
    this.pitchDir = 0;
  }

  /**
   * `groundAt` (optional) gives the terrain height under a point; the camera is
   * kept above it so it never ends up inside a hill behind the boat. `crest`
   * is the highest a wave can reach: in a storm sea the camera stays above it
   * too, never under a breaking crest.
   */
  update(
    dt: number,
    boatX: number,
    boatY: number,
    boatZ: number,
    headRad: number,
    groundAt?: (x: number, z: number) => number | null,
    crest = 0,
  ): void {
    this.elevation = clamp(this.elevation + this.pitchDir * PITCH_SPEED * dt, MIN_ELEVATION, MAX_ELEVATION);
    this.orbit += this.orbitDir * ORBIT_SPEED * dt;
    const fk = this.ready ? smoothingFactor(FRAMING_RATE, dt) : 1;
    this.framing += (this.framingTarget - this.framing) * fk;
    this.lookHeight += (this.lookHeightTarget - this.lookHeight) * fk;
    this.subjectWeight += ((this.subjectOn ? 1 : 0) - this.subjectWeight) * (this.ready ? smoothingFactor(SUBJECT_RATE, dt) : 1);
    const sw = this.subjectWeight;
    // A kite high overhead needs the camera further back and aimed higher.
    const sHorizNow = Math.hypot(this.subject.x - boatX, this.subject.z - boatZ);
    const high = sw * clamp((Math.atan2(this.subject.y - boatY, sHorizNow) - 0.7) / 0.8, 0, 1);
    const radius = this.radius * this.framing * (1 + SUBJECT_BACKOFF * sw + SUBJECT_HIGH_BACKOFF * high);
    const elevation = Math.max(MIN_ELEVATION, this.elevation - SUBJECT_DIP * sw);
    const camDist = radius * Math.cos(elevation);
    const camHeight = radius * Math.sin(elevation);
    const fov = FOV + SUBJECT_FOV * sw;
    if (Math.abs(this.camera.fov - fov) > 0.01) {
      this.camera.fov = fov;
      this.camera.updateProjectionMatrix();
    }

    // Ease the azimuth toward the heading (or, with a subject, toward the view
    // from behind the rider at it), the shortest way round the circle.
    const sdx = this.subject.x - boatX;
    const sdz = this.subject.z - boatZ;
    const sHoriz = Math.hypot(sdx, sdz);
    if (sHoriz > 0.5) {
      this.subjectYaw = Math.atan2(sdz, sdx); // stays put while the kite is overhead
    }
    const yawW = sw * SUBJECT_YAW_SHARE * Math.min(1, sHoriz / 2.5);
    const targetYaw = headRad + signedRadDelta(headRad, this.subjectYaw) * yawW + this.orbit;
    if (this.yaw === null || !this.ready) {
      this.yaw = targetYaw;
    } else {
      this.yaw += signedRadDelta(this.yaw, targetYaw) * smoothingFactor(YAW_RATE, dt);
    }

    const viewAng = this.yaw + Math.PI; // astern of the smoothed heading
    this.desired.set(boatX + Math.cos(viewAng) * camDist, boatY + camHeight, boatZ + Math.sin(viewAng) * camDist);
    const ground = groundAt?.(this.desired.x, this.desired.z);
    if (ground !== null && ground !== undefined) {
      const clearance = ground > LAND_Y ? LAND_CLEARANCE : GROUND_CLEARANCE;
      if (this.desired.y < ground + clearance) {
        this.desired.y = ground + clearance;
      }
    }
    this.desired.y = Math.max(this.desired.y, Math.max(0, crest) + GROUND_CLEARANCE);
    this.lookTarget.set(boatX, boatY + this.lookHeight, boatZ);
    if (sw > 0) {
      this.lookTarget.lerp(this.subject, SUBJECT_LOOK_SHARE * sw + SUBJECT_HIGH_LOOK * high);
    }
    if (!this.ready) {
      this.camera.position.copy(this.desired);
      this.look.copy(this.lookTarget);
      this.ready = true;
    } else {
      this.camera.position.lerp(this.desired, smoothingFactor(POSITION_RATE, dt));
      this.look.lerp(this.lookTarget, smoothingFactor(LOOK_RATE, dt));
    }
    this.camera.lookAt(this.look);
  }
}

/** Boats further than this from the player can't be seen through the fog. */
export const CULL_DISTANCE = VIEW_RADIUS + MAX_RADIUS;
