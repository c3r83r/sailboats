import {
  AfterViewInit,
  Component,
  ElementRef,
  EventEmitter,
  Input,
  NgZone,
  OnChanges,
  OnDestroy,
  Output,
  SimpleChanges,
  ViewChild,
  inject,
} from '@angular/core';
import {
  BoatState,
  Buoy,
  GraphicsQuality,
  HelmControlState,
  Island,
  Lagoon,
  LightningStrike,
  Mark,
  Projectile,
  SailControl,
  Season,
  SurfState,
  VesselClass,
  WeatherState,
  WorldMap,
} from '../../../../store/simulation/simulation.models';
import { vesselOf } from '../../vessels/vessel-catalog';
import { airLift2D, createAircraftFrame2D, drawAircraft2D, drawAircraftShadow2D } from '../../render/world2d/aircraft-2d';
import { drawAirfields } from '../../render/world2d/airfields-2d';
import { visibleMarks } from '../../marks/player-marks';
import { drawPlayerMarkLights, drawPlayerMarks, pickOwnMark, screenToWorld } from '../../render/world2d/marks-2d';
import { CLICK_SLOP_PX, ClickOrDrag, DelayedClicks, TAP_SLOP_PX } from './map-gestures';
import { BoatInterpolator } from '../../render/boat-interpolator';
import { TerrainField, terrainWindFactor } from '../../render/terrain-field';
import { TownLayout, buildTownLayouts } from '../../render/town-layout';
import { TerrainRaster } from '../../render/world2d/terrain-raster';
import { drawCrew2D } from '../../render/world2d/crew-2d';
import { Locals2D } from '../../render/world2d/locals-2d';
import { Weather2D } from '../../render/world2d/weather-2d';
import { drawIceSheet, makeIcePattern } from '../../render/world2d/ice-2d';
import { ICE_COLOR } from '../../render/winter-palette';
import { computeEnvironment, createEnvironment, weatherAge } from '../../render/weather-visuals';
import { applyNightSky } from '../../render/night-sky';
import {
  WorldView2D,
  drawChannelMarkLights,
  drawChannelMarks,
  drawLagoonNames,
  drawLagoonRims,
  drawSurfSpotNames,
  drawSurfSpots,
  drawLighthouseCharacters,
  drawLighthouseLights,
  drawLighthouses,
  drawPortNames,
  drawTowns,
  drawWaterways,
} from '../../render/world2d/world-features-2d';
import {
  HEEL_FULL_SCALE_DEG,
  JumpLift2D,
  LANDING_SPLASH_S,
  SPRITE_UNITS_PER_WORLD_UNIT,
  VesselLayout2D,
  Vessels2D,
  createJumpLift2D,
  createVesselFrame2D,
  drawLandingSplash,
  drawNavLights2D,
  jumpLift2D,
  landingSplashRadius,
  vesselLayout2D,
} from '../../render/world2d/vessels-2d';
import { drawFoilUnder2D } from '../../render/world2d/foils-2d';
import {
  HEALTH_BUOY_LIGHT,
  HEALTH_BUOY_ORANGE,
  SailVisualState,
  TELEPORT_SNAP_DIST,
  ThrottledErrorLog,
  deriveRemoteSail,
  devicePixelRatio,
  healthColor,
  isEditableTarget,
  roundRectPath,
  windGust,
} from '../../render/sim-render-utils';
import { BUTTERFLY_BETA } from '../../helm/helm-model';
import { RAD2DEG, clamp, deg2rad, hashId, hueFromId, smoothingFactor, windVector } from '../../shared/sim-math';

type LakeRect = { x: number; y: number; width: number; height: number; radius: number };
type WindParticle = { x: number; y: number; speed: number; length: number; alpha: number; local: number; life: number };
type Point = { x: number; y: number };
type BoatColor = { light: string; dark: string; edge: string; flag: string };
type WorldRect = { minX: number; minY: number; maxX: number; maxY: number; ppu: number };
/** One foam point; planing boards leave longer-lived, thinner foam. */
type WakePoint = { x: number; y: number; born: number; life: number; planing: boolean };
/** A boat's wake; `width` scales the foam with the vessel's beam. */
type WakeTrail = { points: WakePoint[]; width: number };
/** A landing splash ring on the water (world position, ms timestamp, radius in world units). */
type Splash = { x: number; y: number; born: number; radius: number };
/** A mark to drop at a world point (left click, Shift = shared). */
export interface MarkPlacement {
  shared: boolean;
  x: number;
  y: number;
}

/** Everything needed to draw one hull + rig in the boat's local frame. */
interface BoatDrawSpec {
  /** Key for per-boat visual state (rig-side hysteresis). */
  key: string;
  vessel: VesselClass;
  /** Windfoil / wingfoil: a pump stroke in progress; the wingfoil's wing size (m2). */
  pumping?: boolean;
  wingSize?: number;
  pos: Point;
  scale: number;
  headingDeg: number;
  /** Wind (deg, blowing toward) used for this boat's sails and flag. */
  windDirection: number;
  speed: number;
  main: SailControl;
  jib: SailControl;
  /** The big headsail beside the jib (kind = which one), null = none. */
  extra?: SailControl | null;
  extraState?: SailVisualState;
  /** Wing on wing: the jib poled out opposite the main. */
  winged?: boolean;
  rudder: number;
  isPlayer: boolean;
  mainState: SailVisualState;
  jibState: SailVisualState;
  /** -1.2 .. 1.2 (1 = HEEL_FULL_SCALE_DEG). */
  heel: number;
  color: BoatColor;
  /** Anchored, sunk or capsized: sails down, no way on. */
  sailsDown: boolean;
  sunk: boolean;
  capsized: boolean;
  planing: boolean;
  /** Kite flying (kiteboards only; false = kite in the water). */
  kiteUp: boolean;
  /** Kite azimuth / elevation in the wind window (deg; NaN = not sent). */
  kiteAngle: number;
  kiteElevation: number;
  kiteZenith: boolean;
  /** Windsurf rig / kite in the water (null = not sent). */
  rigDown: boolean | null;
  /** Windsurf rig rake -1..1 (+ = aft). */
  rake: number;
  /** Board in the air, its pitch (deg, + = nose up), kite edge tension and wave face ahead (0..1). */
  airborne: boolean;
  pitch: number;
  edge: number;
  ramp: number;
  /** Board rider on foot (wading / on the beach) and on the sand. */
  walking: boolean;
  ashore: boolean;
  /** Kite flight heading on the window (deg; NaN = not sent) and bar tilt -1..1. */
  kiteHeading: number;
  kiteSteer: number;
  gearSize: number;
  gearFoil: boolean;
  /** Keelboat outboard: lowered / running, throttle -1 (astern) .. 1 (ahead). */
  engineDown: boolean;
  engineOn: boolean;
  throttle: number;
  surf?: SurfState | null;
  foilLift?: number;
}

/** World units shown across the canvas width at zoom 1 (= small lake width). */
const VIEW_SPAN = 28;
const MAX_ZOOM = 4;
const ZOOM_STEP = 1.12;
/** Below this zoom (only the mega / giga lakes get there) a wheel notch zooms by FAR_ZOOM_STEP. */
const FAR_ZOOM = 0.1;
const FAR_ZOOM_STEP = 1.35;
/** Ring (px) around the player's boat below FAR_ZOOM, where the hull is a speck. */
const FAR_RING_RADIUS = 9;
const WIND_SCREEN_SPEED = 75; // px/s at nominal wind
const WIND_PARTICLE_COUNT = 220;
const PAN_SPEED = 0.6; // fraction of the visible span per second
const MAX_FRAME_DT = 0.05;
// Cap the backing-store resolution so a huge fullscreen canvas doesn't starve
// the main thread (which would make the helm feel laggy / "stick").
const MAX_BACKING_W = 2200;
const MAX_BACKING_H = 1300;
const MAX_DPR = 2;
// Half-arc (rad) around dead downwind where the jib can be goose-winged
// ("na motyla"); the helm's BUTTERFLY_BETA (162 deg) seen from dead downwind.
const BUTTERFLY_ARC = deg2rad(180 - BUTTERFLY_BETA);
const WAKE_SPACING = 0.18;
const WAKE_LIFETIME_MS = 2600; // each foam point stays this long before it fully fades
const WAKE_PLANING_LIFE = 1.5; // planing foam lasts this much longer (a long, thin streak)
const WAKE_MAX_POINTS = 120;
const WAKE_MIN_SPEED = 0.15;
const PLACEHOLDER_KEY = '__placeholder__';
/** Sails lowered: nothing set, nothing sheeted. Shared, never mutated. */
const SAILS_FURLED: Readonly<SailControl> = { deploy: 0, sheet: 0, side: 0 };
/** Kite lines are shortened so the kite stays within this fraction of the view. */
const KITE_VIEW_FRACTION = 0.45;
/** Smoothing rates (1/s) of a jump's height between snapshots: going up / coming down. */
const JUMP_RISE_RATE = 10;
const JUMP_FALL_RATE = 18;
const MAX_SPLASHES = 16;
const NO_LAGOONS: readonly Lagoon[] = [];
/**
 * A click places its mark this much later (ms): long enough for the second
 * click of a double-click (which recentres the view) to cancel it.
 */
const PLACE_DELAY_MS = 300;

/** `value` when it is a finite number, else `fallback` (server fields may be missing). */
function finiteOr(value: unknown, fallback: number): number {
  return typeof value === 'number' && Number.isFinite(value) ? value : fallback;
}
/** Time per frame spent building the terrain raster after a lake change. */
const RASTER_BUDGET_MS = 6;
/** Plain land colour used until the terrain raster exists (or without a map). */
const FALLBACK_LAND = '#86a860';

/**
 * Flat top-down (2.5D) canvas view of the simulation. Boats are drawn at
 * interpolated poses (shared {@link BoatInterpolator}), the camera follows the
 * player and can be dragged / panned with the arrows (C returns to following).
 * A click on the water drops a mark there (Shift+click: a shared one), a right
 * click on one of the player's own marks removes it ({@link placeMark},
 * {@link removeMark}).
 *
 * The render loop and all DOM listeners run outside the Angular zone, so frames
 * and mouse moves never trigger change detection.
 */
@Component({
  selector: 'app-water-canvas',
  standalone: true,
  template: '<div class="canvas-wrap" [class.fill]="fill"><canvas #canvas></canvas></div>',
  styles: [
    `
    .canvas-wrap {
      position: relative;
      width: 100%;
      max-width: calc(82vh * 1.78);
      aspect-ratio: 16 / 9;
      margin: 0 auto;
      border-radius: 18px;
      overflow: hidden;
      box-shadow: 0 18px 40px rgba(0, 0, 0, 0.28);
    }
    .canvas-wrap.fill {
      max-width: none;
      aspect-ratio: auto;
      width: 100%;
      height: 100%;
      margin: 0;
      border-radius: 0;
      box-shadow: none;
    }
    canvas {
      position: absolute;
      inset: 0;
      width: 100%;
      height: 100%;
      display: block;
      cursor: grab;
      touch-action: none;
    }
    canvas.dragging {
      cursor: grabbing;
    }
    canvas.over-boat:not(.dragging) {
      cursor: pointer;
    }
    `,
  ],
})
export class WaterCanvasComponent implements AfterViewInit, OnChanges, OnDestroy {
  @Input() boats: BoatState[] = [];
  /** Server clock (ms) of the snapshot `boats` came from: drives jitter-free interpolation. */
  @Input() serverTime = 0;
  @Input() projectiles: Projectile[] = [];
  @Input() buoys: Buoy[] = [];
  @Input() islands: Island[] = [];
  @Input() playerBoatId: string | null = null;
  @Input() controls: HelmControlState | null = null;
  @Input() mainState: SailVisualState = 'down';
  @Input() jibState: SailVisualState = 'down';
  /** Our big headsail's state ('down' when none is set). */
  @Input() extraState: SailVisualState = 'down';
  /** Local player heel estimate (-1..1), used only until the server sends one. */
  @Input() heel = 0;
  @Input() worldWidth = 28;
  @Input() worldHeight = 15.75;
  // Fill the parent (used by the app's fullscreen mode) instead of a 16:9 box.
  @Input() fill = false;
  // Wind blows toward this screen angle (0=right/E, 90=down/S); per-lake value.
  @Input() windDirection = 90;
  // Current (gusted) wind strength; scales the wind-line speed/brightness.
  @Input() windStrength = 5;
  /** False while overlays/forms are open: the view ignores the keyboard entirely. */
  @Input() keyboardEnabled = true;
  /** Lake geography (height map, ports, waterways, landmarks); sent once per lake. */
  @Input() map: WorldMap | null = null;
  /** Weather (~1 Hz): clouds, rain, fog, time of day. */
  @Input() weather: WeatherState | null = null;
  /** Client time (ms) the weather arrived, to extrapolate cloud drift. */
  @Input() weatherReceivedAt = 0;
  /** Latest lightning strikes (new ids flash). */
  @Input() lightning: LightningStrike[] = [];
  /** Detail level (rain particles, splashes). */
  @Input() quality: GraphicsQuality = 'high';
  /** Player marks: everyone's shared ones and the player's own private ones. */
  @Input() sharedMarks: Mark[] = [];
  @Input() myMarks: Mark[] = [];
  /** Season of the lake: in winter it is frozen (ice, snow, ice craft). */
  @Input() season: Season = 'summer';
  /** A click on the water: drop a mark there (world coordinates). */
  @Output() readonly placeMark = new EventEmitter<MarkPlacement>();
  /** A right click on one of the player's own marks: its id. */
  @Output() readonly removeMark = new EventEmitter<string>();
  /** The boat the view follows when not our own: the one we ride as crew. */
  @Input() focusBoatId: string | null = null;
  /** The boat under the pointer changed (null = none); a click on one (instead of dropping a mark). */
  @Output() readonly boatHover = new EventEmitter<string | null>();
  @Output() readonly boatClick = new EventEmitter<string>();
  private hoverId: string | null = null;
  @ViewChild('canvas') canvasRef?: ElementRef<HTMLCanvasElement>;

  private readonly zone = inject(NgZone);
  private ctx: CanvasRenderingContext2D | null = null;
  private animationFrameId: number | null = null;
  private destroyed = false;
  private resizeObserver?: ResizeObserver;
  private readonly frameErrors = new ThrottledErrorLog('water-canvas');
  private phase = 0;
  private lastTime = 0;
  private windParticles: WindParticle[] = [];

  private dpr = 1;
  private lastRawDpr = 0;
  private cssWidth = 0;
  private cssHeight = 0;
  // Stable leeward side near dead-downwind so a rig doesn't flip every frame (per boat).
  private readonly leewardHysteresis = new Map<string, number>();
  private readonly colorCache = new Map<string, BoatColor>();
  private lastIslandsRef: Island[] | null = null;
  private islandsPath: Path2D | null = null;
  // Lake geography (from `map`): height field, pre-rendered terrain, towns.
  private mapRef: WorldMap | null = null;
  private terrain: TerrainField | null = null;
  private raster: TerrainRaster | null = null;
  /** Lagoons the current raster was built with (rebuilt when they change). */
  private rasterLagoons: readonly Lagoon[] = NO_LAGOONS;
  /** The raster was built for a frozen lake (snow and ice). */
  private rasterWinter = false;
  /** Cracks and wind-blown snow over the ice, one tile of the lake (built once, null without a canvas). */
  private icePattern: CanvasPattern | null | undefined;
  private towns: TownLayout[] = [];
  // Weather & time of day.
  private readonly env = createEnvironment();
  private readonly weather2d = new Weather2D();
  private frameDt = 0.016;
  private readonly view: WorldView2D = {
    ox: 0,
    oy: 0,
    ppu: 1,
    width: 0,
    height: 0,
    zoom: 1,
    time: 0,
    shadowX: 0.62,
    shadowY: 0.78,
  };

  private readonly interp = new BoatInterpolator();
  // Camera zoom controlled by the mouse wheel; 1 = default framing (small lake fits).
  private zoom = 1;
  // Reference view at the last reseed, to detect big zoom/teleport changes.
  private seedPpu = 0;
  private prevViewCx = 0;
  private prevViewCy = 0;
  // Camera: follow the player by default; dragging / arrows switch to a free look.
  private followMode = true;
  private camX = 0;
  private camY = 0;
  private dragging = false;
  private lastPointerX = 0;
  private lastPointerY = 0;
  // Mouse on the map: the press in progress (a click until it moves), and the
  // clicks waiting out the double-click window before their marks are dropped.
  private readonly gesture = new ClickOrDrag();
  private readonly placements = new DelayedClicks<MarkPlacement>(PLACE_DELAY_MS, (items) =>
    this.zone.run(() => items.forEach((p) => this.placeMark.emit(p))),
  );
  /** Every mark the player sees (shared first, private on top). */
  private marks: Mark[] = [];
  // Arrow-key pan direction (-1/0/+1 per axis) while held.
  private panX = 0;
  private panY = 0;

  // Fixed scene light for the 2.5D look: sun sits high on the upper-left, so
  // every cast shadow falls toward the lower-right by this screen-space offset.
  private readonly shadowDir = { x: 0.62, y: 0.78 };

  private readonly wakeTrails = new Map<string, WakeTrail>();

  // Per-class hull / rig drawing, plus reused per-frame scratch objects.
  private readonly vessels2d = new Vessels2D();
  private readonly vesselFrame = createVesselFrame2D();
  private readonly jibScratch: SailControl = { deploy: 0, sheet: 0, side: 0 };
  private readonly isKnownBoat = (id: string): boolean => id === PLACEHOLDER_KEY || !!this.interp.get(id);
  // Board jumps: smoothed height (m) per boat, last landing kind, splash rings.
  // Aircraft ride the same eased height (their altitude) and draw from their own frame.
  private readonly jumpHeights = new Map<string, number>();
  private readonly aircraftIds = new Set<string>();
  private readonly airFrame = createAircraftFrame2D();
  private readonly lastLanding = new Map<string, string | null>();
  private readonly splashes: Splash[] = [];
  private readonly lift = createJumpLift2D();
  /** The towns' windsurfers and kiters (scenery, drawn like the boards). */
  private readonly locals = new Locals2D();

  ngAfterViewInit(): void {
    const canvas = this.canvasRef?.nativeElement;
    if (!canvas) {
      return;
    }
    this.ctx = canvas.getContext('2d');
    this.zone.runOutsideAngular(() => {
      this.resizeObserver = new ResizeObserver(() => this.resizeCanvas());
      this.resizeObserver.observe(canvas);
      canvas.addEventListener('wheel', this.onWheel, { passive: false });
      canvas.addEventListener('pointerdown', this.onPointerDown);
      canvas.addEventListener('pointermove', this.onPointerMove);
      canvas.addEventListener('pointerup', this.onPointerUp);
      canvas.addEventListener('pointerleave', this.onPointerUp);
      canvas.addEventListener('pointercancel', this.onPointerUp);
      canvas.addEventListener('dblclick', this.onDoubleClick);
      canvas.addEventListener('contextmenu', this.onContextMenu);
      window.addEventListener('keydown', this.onPanKeyDown);
      window.addEventListener('keyup', this.onPanKeyUp);
      window.addEventListener('blur', this.onBlur);
      this.resizeCanvas();
      this.initWindParticles();
      this.animationFrameId = requestAnimationFrame(this.loop);
    });
  }

  ngOnChanges(changes: SimpleChanges): void {
    // A new (bigger/smaller) lake changes how far you can zoom out.
    this.zoom = clamp(this.zoom, this.minZoom(), MAX_ZOOM);
    if (this.islands !== this.lastIslandsRef) {
      this.lastIslandsRef = this.islands;
      this.rebuildIslandsPath();
    }
    if (changes['map'] || changes['season']) {
      this.syncMap(); // a new season repaints the land under snow and the water as ice
    }
    if (changes['sharedMarks'] || changes['myMarks']) {
      this.marks = visibleMarks(this.sharedMarks ?? [], this.myMarks ?? []);
    }
    // Joining another lake (new world size, new island set or map, or a new
    // boat id): drop any free look and follow the boat again.
    const changedLater = (key: string) => !!changes[key] && !changes[key].firstChange;
    if (
      changedLater('worldWidth') ||
      changedLater('worldHeight') ||
      changedLater('playerBoatId') ||
      changedLater('islands') ||
      changedLater('map')
    ) {
      this.followMode = true;
    }
    if (changes['keyboardEnabled'] && !this.keyboardEnabled) {
      this.panX = 0;
      this.panY = 0;
    }
    this.clampCamera();
    // The animation loop redraws every frame; no extra draw needed here.
  }

  ngOnDestroy(): void {
    this.destroyed = true;
    if (this.animationFrameId !== null) {
      cancelAnimationFrame(this.animationFrameId);
      this.animationFrameId = null;
    }
    this.resizeObserver?.disconnect();
    const canvas = this.canvasRef?.nativeElement;
    if (canvas) {
      canvas.removeEventListener('wheel', this.onWheel);
      canvas.removeEventListener('pointerdown', this.onPointerDown);
      canvas.removeEventListener('pointermove', this.onPointerMove);
      canvas.removeEventListener('pointerup', this.onPointerUp);
      canvas.removeEventListener('pointerleave', this.onPointerUp);
      canvas.removeEventListener('pointercancel', this.onPointerUp);
      canvas.removeEventListener('dblclick', this.onDoubleClick);
      canvas.removeEventListener('contextmenu', this.onContextMenu);
    }
    this.placements.cancel();
    window.removeEventListener('keydown', this.onPanKeyDown);
    window.removeEventListener('keyup', this.onPanKeyUp);
    window.removeEventListener('blur', this.onBlur);
    this.raster?.dispose();
    this.raster = null;
  }

  // ---- loop & input ---------------------------------------------------------

  private readonly loop = (now: number): void => {
    if (this.destroyed) {
      return;
    }
    // Schedule first, so one bad frame can't stop the render loop for good.
    this.animationFrameId = requestAnimationFrame(this.loop);
    try {
      this.tick(now);
    } catch (err) {
      this.frameErrors.report(err);
    }
  };

  private tick(now: number): void {
    // Window moved to another monitor / browser zoom: the DPR changes without a resize.
    if (devicePixelRatio() !== this.lastRawDpr) {
      this.resizeCanvas();
    }
    const dt = this.lastTime ? Math.min(MAX_FRAME_DT, (now - this.lastTime) / 1000) : 0.016;
    this.lastTime = now;
    this.phase += dt * 2.4;
    this.frameDt = dt;
    computeEnvironment(this.weather, this.env);
    applyNightSky(this.env, this.weather, this.map?.seed ?? 0);
    if (this.cssWidth > 0) {
      this.weather2d.update(dt, Date.now(), this.lightning, this.updateView(this.getLakeRect(this.cssWidth, this.cssHeight)));
    }
    if (this.raster && !this.raster.done) {
      this.raster.step(RASTER_BUDGET_MS); // build the terrain image a slice per frame
    }
    this.interp.update(this.boats, dt, this.serverTime);
    this.updateJumps(dt, performance.now());
    this.forgetDepartedBoats();
    if (this.panX !== 0 || this.panY !== 0) {
      // Pan speed scales with the visible span so it feels the same at any zoom.
      const sp = (VIEW_SPAN / this.zoom) * PAN_SPEED * dt;
      this.camX += this.panX * sp;
      this.camY += this.panY * sp;
      this.clampCamera();
    }
    this.updateWindParticles(dt);
    this.draw();
  }

  private readonly onWheel = (event: WheelEvent): void => {
    event.preventDefault();
    // Beyond a large lake's overview (mega / giga lakes) the wheel zooms faster.
    const step = this.zoom < FAR_ZOOM ? FAR_ZOOM_STEP : ZOOM_STEP;
    const factor = event.deltaY < 0 ? step : 1 / step;
    this.zoom = clamp(this.zoom * factor, this.minZoom(), MAX_ZOOM);
    this.clampCamera();
  };

  // A press is a click until the pointer moves: only a drag leaves follow mode
  // and pans the map, so a click that drops a mark keeps the camera on the boat.
  private readonly onPointerDown = (event: PointerEvent): void => {
    this.setDragging(true);
    this.lastPointerX = event.clientX;
    this.lastPointerY = event.clientY;
    const slop = event.pointerType === 'touch' ? TAP_SLOP_PX : CLICK_SLOP_PX;
    this.gesture.down(event.clientX, event.clientY, event.button, event.shiftKey, slop);
    (event.target as Element | null)?.setPointerCapture?.(event.pointerId);
  };

  private readonly onPointerMove = (event: PointerEvent): void => {
    if (!this.dragging) {
      this.setHover(this.boatUnder(event.clientX, event.clientY));
      return;
    }
    const wasDrag = this.gesture.dragging;
    if (!this.gesture.move(event.clientX, event.clientY)) {
      return; // still a click
    }
    if (!wasDrag) {
      this.enterFreeLook();
    }
    const ppu = this.pixelsPerUnit(this.cssWidth);
    // Grab-and-pull: dragging right shifts the view right (camera moves left).
    this.camX -= (event.clientX - this.lastPointerX) / ppu;
    this.camY -= (event.clientY - this.lastPointerY) / ppu;
    this.lastPointerX = event.clientX;
    this.lastPointerY = event.clientY;
    this.clampCamera();
  };

  private readonly onPointerUp = (event: PointerEvent): void => {
    const click = this.gesture.up(event.shiftKey);
    this.setDragging(false);
    if (event.type === 'pointerleave') {
      this.setHover(null);
    }
    if (click && event.type === 'pointerup') {
      // A click on another player's boat asks to board it; elsewhere it drops a mark.
      const boat = click.button === 0 ? this.boatUnder(event.clientX, event.clientY) : null;
      if (boat) {
        this.zone.run(() => this.boatClick.emit(boat));
        return;
      }
      this.onMapClick(event.clientX, event.clientY, click.button, click.shift);
    }
  };

  // The boat under the pointer (its hull, at least a fingertip wide), not ours or the one we ride.
  private boatUnder(clientX: number, clientY: number): string | null {
    const canvas = this.canvasRef?.nativeElement;
    if (!canvas || this.cssWidth === 0 || !(this.worldWidth > 0)) {
      return null;
    }
    const rect = canvas.getBoundingClientRect();
    const view = this.viewNow();
    let best: string | null = null;
    let bestD = Infinity;
    for (const boat of this.boats) {
      if (boat.boatId === this.playerBoatId || boat.boatId === this.focusBoatId) {
        continue;
      }
      const pose = this.interp.get(boat.boatId);
      const d = Math.hypot(view.ox + (pose ? pose.x : boat.x) * view.ppu - (clientX - rect.left),
        view.oy + (pose ? pose.y : boat.y) * view.ppu - (clientY - rect.top));
      if (d <= Math.max(10, (vesselOf(boat.vessel).length / 2) * view.ppu) && d < bestD) {
        best = boat.boatId;
        bestD = d;
      }
    }
    return best;
  }

  private setHover(id: string | null): void {
    if (id !== this.hoverId) {
      this.hoverId = id;
      this.canvasRef?.nativeElement.classList.toggle('over-boat', id !== null);
      this.zone.run(() => this.boatHover.emit(id));
    }
  }

  // Double-click: snap back to following the player at the default zoom (its
  // clicks drop no marks).
  private readonly onDoubleClick = (): void => {
    this.placements.cancel();
    this.followMode = true;
    this.zoom = clamp(1, this.minZoom(), MAX_ZOOM);
  };

  // The right button removes marks here: no browser menu over the map.
  private readonly onContextMenu = (event: MouseEvent): void => {
    event.preventDefault();
  };

  // ---- player marks -----------------------------------------------------------

  // A click on the map: left drops a mark on the water (Shift: a shared one),
  // right removes the player's own mark under the pointer.
  private onMapClick(clientX: number, clientY: number, button: number, shift: boolean): void {
    const canvas = this.canvasRef?.nativeElement;
    if (!canvas || this.cssWidth === 0 || !(this.worldWidth > 0)) {
      return;
    }
    const rect = canvas.getBoundingClientRect();
    const sx = clientX - rect.left;
    const sy = clientY - rect.top;
    if (sx < 0 || sy < 0 || sx > rect.width || sy > rect.height) {
      return; // released off the canvas
    }
    const view = this.viewNow();
    if (button === 2) {
      const mark = pickOwnMark(this.marks, this.playerBoatId, view, sx, sy);
      if (mark) {
        this.zone.run(() => this.removeMark.emit(mark.id));
      }
      return;
    }
    if (button !== 0) {
      return;
    }
    const p = screenToWorld(view, sx, sy);
    if (!(p.x >= 0 && p.y >= 0 && p.x <= this.worldWidth && p.y <= this.worldHeight)) {
      return; // off the lake (the server checks the water itself)
    }
    this.placements.push({ shared: shift, x: Math.round(p.x * 1000) / 1000, y: Math.round(p.y * 1000) / 1000 });
  }

  /** World -> screen mapping of the frame about to be drawn (what the player sees). */
  private viewNow(): { ox: number; oy: number; ppu: number } {
    const lake = this.getLakeRect(this.cssWidth, this.cssHeight);
    return { ox: lake.x, oy: lake.y, ppu: lake.width / this.worldWidth };
  }

  // Arrow keys pan the free-look camera (in addition to click-drag); C returns
  // to following the boat. Ignored while typing or when the view is disabled.
  private readonly onPanKeyDown = (e: KeyboardEvent): void => {
    if (!this.keyboardEnabled || isEditableTarget(e.target) || e.ctrlKey || e.metaKey || e.altKey) {
      return;
    }
    switch (e.key) {
      case 'ArrowLeft': this.panX = -1; break;
      case 'ArrowRight': this.panX = 1; break;
      case 'ArrowUp': this.panY = -1; break;
      case 'ArrowDown': this.panY = 1; break;
      case 'c': case 'C': this.followMode = true; return;
      default: return;
    }
    e.preventDefault();
    this.enterFreeLook();
  };

  // Releases are always honoured (even from a text field) so a key can't stick.
  private readonly onPanKeyUp = (e: KeyboardEvent): void => {
    switch (e.key) {
      case 'ArrowLeft': if (this.panX < 0) this.panX = 0; break;
      case 'ArrowRight': if (this.panX > 0) this.panX = 0; break;
      case 'ArrowUp': if (this.panY < 0) this.panY = 0; break;
      case 'ArrowDown': if (this.panY > 0) this.panY = 0; break;
    }
  };

  // Alt-tab / click outside while holding a key: the keyup never arrives.
  private readonly onBlur = (): void => {
    this.panX = 0;
    this.panY = 0;
    this.gesture.reset();
    this.setDragging(false);
  };

  private setDragging(value: boolean): void {
    if (this.dragging === value) {
      return;
    }
    this.dragging = value;
    this.canvasRef?.nativeElement.classList.toggle('dragging', value);
  }

  // Start the free look from wherever the camera currently sits.
  private enterFreeLook(): void {
    if (this.followMode) {
      const focus = this.playerFocus();
      this.camX = focus.x;
      this.camY = focus.y;
      this.followMode = false;
      this.clampCamera();
    }
  }

  // ---- layout ---------------------------------------------------------------

  private resizeCanvas(): void {
    const canvas = this.canvasRef?.nativeElement;
    if (!canvas) {
      return;
    }
    const raw = devicePixelRatio();
    this.lastRawDpr = raw;
    const rect = canvas.getBoundingClientRect();
    if (rect.width === 0 || rect.height === 0) {
      return;
    }
    this.dpr = Math.max(1, Math.min(raw, MAX_DPR, MAX_BACKING_W / rect.width, MAX_BACKING_H / rect.height));
    this.cssWidth = rect.width;
    this.cssHeight = rect.height;
    canvas.width = Math.round(rect.width * this.dpr);
    canvas.height = Math.round(rect.height * this.dpr);
    this.clampCamera();
    this.initWindParticles();
    this.draw();
  }

  // Lowest zoom that still fits the whole lake; zoom out until it fills the view.
  private minZoom(): number {
    return this.worldWidth > 0 ? VIEW_SPAN / this.worldWidth : 1;
  }

  private pixelsPerUnit(width: number): number {
    // Width-based so a 16:9 world fills the 16:9 canvas exactly at zoom 1.
    return (width / VIEW_SPAN) * this.zoom;
  }

  // Keep the camera inside the world on big lakes; centre dimensions that fit.
  private cameraAxis(target: number, half: number, worldDim: number): number {
    if (worldDim <= half * 2) {
      return worldDim / 2;
    }
    return clamp(target, half, worldDim - half);
  }

  // Free-look position stays inside what can actually be shown, so panning past
  // an edge never builds up a "dead zone" to pan back through.
  private clampCamera(): void {
    if (this.cssWidth === 0 || this.cssHeight === 0) {
      return;
    }
    const ppu = this.pixelsPerUnit(this.cssWidth);
    this.camX = this.cameraAxis(this.camX, this.cssWidth / 2 / ppu, this.worldWidth);
    this.camY = this.cameraAxis(this.camY, this.cssHeight / 2 / ppu, this.worldHeight);
  }

  /** Smoothed player position (or the lake centre before the boat appears). */
  private playerFocus(): Point {
    const id = this.focusBoatId ?? this.playerBoatId; // as crew: the boat we ride
    const pose = id ? this.interp.get(id) : undefined;
    return pose ? { x: pose.x, y: pose.y } : { x: this.worldWidth / 2, y: this.worldHeight / 2 };
  }

  private getLakeRect(width: number, height: number): LakeRect {
    const ppu = this.pixelsPerUnit(width);
    const halfX = width / 2 / ppu;
    const halfY = height / 2 / ppu;
    let targetX = this.camX;
    let targetY = this.camY;
    if (this.followMode) {
      const focus = this.playerFocus();
      targetX = focus.x;
      targetY = focus.y;
    }
    const camX = this.cameraAxis(targetX, halfX, this.worldWidth);
    const camY = this.cameraAxis(targetY, halfY, this.worldHeight);
    return {
      x: width / 2 - camX * ppu,
      y: height / 2 - camY * ppu,
      width: this.worldWidth * ppu,
      height: this.worldHeight * ppu,
      radius: Math.min(width, height) * 0.03,
    };
  }

  private mapWorldX(value: number, lake: LakeRect): number {
    return lake.x + (value / this.worldWidth) * lake.width;
  }

  private mapWorldY(value: number, lake: LakeRect): number {
    return lake.y + (value / this.worldHeight) * lake.height;
  }

  // The world-space rectangle currently visible through the camera (+ ppu).
  private visibleWorldRect(): WorldRect {
    const lake = this.getLakeRect(this.cssWidth, this.cssHeight);
    const ppu = lake.width / this.worldWidth;
    const m = 1.5;
    return {
      minX: (0 - lake.x) / ppu - m,
      maxX: (this.cssWidth - lake.x) / ppu + m,
      minY: (0 - lake.y) / ppu - m,
      maxY: (this.cssHeight - lake.y) / ppu + m,
      ppu,
    };
  }

  // Per-boat caches (rig side, colours) follow the interpolator's boat set.
  private forgetDepartedBoats(): void {
    for (const id of this.leewardHysteresis.keys()) {
      if (id !== PLACEHOLDER_KEY && !this.interp.get(id)) {
        this.leewardHysteresis.delete(id);
      }
    }
    if (this.colorCache.size > this.boats.length + 8) {
      this.colorCache.clear();
    }
    this.vessels2d.forgetMissing(this.isKnownBoat);
    for (const id of this.jumpHeights.keys()) {
      if (!this.interp.get(id)) {
        this.jumpHeights.delete(id);
      }
    }
    for (const id of this.lastLanding.keys()) {
      if (!this.interp.get(id)) {
        this.lastLanding.delete(id);
      }
    }
  }

  // ---- board jumps ------------------------------------------------------------

  // Smooths each board's jump height between snapshots and starts a splash ring
  // when the server reports a landing (no landing -> a landing kind).
  private updateJumps(dt: number, now: number): void {
    this.aircraftIds.clear();
    for (const boat of this.boats) {
      const id = boat.boatId;
      // Aircraft: their height above what is below them, eased like a jump.
      const aircraft = !!vesselOf(boat.vessel).air;
      if (aircraft) {
        this.aircraftIds.add(id);
      }
      const target = aircraft
        ? Math.max(0, finiteOr(boat.altitude, 0))
        : boat.airborne === true ? Math.max(0, finiteOr(boat.jumpHeight, 0))
        // On a foil: the hull / board flies its ride height above the water.
        : Math.max(0, finiteOr(boat.rideHeight, 0));
      const h = this.jumpHeights.get(id) ?? 0;
      if (target > 0 || h > 0) {
        const next = h + (target - h) * smoothingFactor(target > h ? JUMP_RISE_RATE : JUMP_FALL_RATE, dt);
        if (target > 0 || next > 0.05) {
          this.jumpHeights.set(id, next);
        } else {
          this.jumpHeights.delete(id);
        }
      }
      const landing = typeof boat.landing === 'string' && boat.landing ? boat.landing : null;
      // Only a change seen live splashes (not a landing already under way when the boat appears);
      // an aircraft only when it sets down on the water.
      if (landing && this.lastLanding.has(id) && !this.lastLanding.get(id) && (!aircraft || boat.onWater === true)) {
        this.addSplash(boat, landing, now);
      }
      this.lastLanding.set(id, landing);
    }
  }

  private addSplash(boat: BoatState, kind: string, now: number): void {
    const pose = this.interp.get(boat.boatId);
    // Reuse the oldest ring once the pool is full.
    const splash = this.splashes.length >= MAX_SPLASHES ? this.splashes.shift()! : { x: 0, y: 0, born: 0, radius: 0 };
    splash.x = pose ? pose.x : boat.x;
    splash.y = pose ? pose.y : boat.y;
    splash.born = now;
    splash.radius = landingSplashRadius(kind);
    this.splashes.push(splash);
  }

  private drawSplashes(ctx: CanvasRenderingContext2D, lake: LakeRect, now: number): void {
    const life = LANDING_SPLASH_S * 1000;
    while (this.splashes.length && now - this.splashes[0].born > life) {
      this.splashes.shift();
    }
    const ppu = lake.width / this.worldWidth;
    for (const s of this.splashes) {
      drawLandingSplash(ctx, this.mapWorldX(s.x, lake), this.mapWorldY(s.y, lake), s.radius * ppu, (now - s.born) / life);
    }
  }

  /** Lift of a board in the air or of a flying aircraft (reused object), or null on the water / ground. */
  private boatLift(boatId: string): JumpLift2D | null {
    const h = this.jumpHeights.get(boatId);
    if (!(h !== undefined && h > 0.05)) {
      return null;
    }
    return this.aircraftIds.has(boatId)
      ? airLift2D(h, -this.shadowDir.x, -this.shadowDir.y, this.lift)
      : jumpLift2D(h, -this.shadowDir.x, -this.shadowDir.y, this.lift);
  }

  // ---- terrain & wind field -------------------------------------------------

  // New lake geography: decode the height map (shared with the 3D view), start
  // the time-sliced terrain raster and lay out the towns.
  private syncMap(): void {
    const map = this.map;
    const field = TerrainField.fromGrid(map?.grid);
    const winter = this.season === 'winter';
    if (field === this.terrain && map === this.mapRef && winter === this.rasterWinter) {
      return;
    }
    this.mapRef = map;
    const lagoons = map?.lagoons ?? NO_LAGOONS;
    if (field !== this.terrain || lagoons !== this.rasterLagoons || winter !== this.rasterWinter) {
      this.raster?.dispose();
      // Lagoons are tinted into the water layer as knee-deep turquoise over sand;
      // in winter the land lies under snow and the water (lagoons too) is ice.
      this.raster = field ? new TerrainRaster(field, this.shadowDir.x, this.shadowDir.y, lagoons, winter) : null;
      this.rasterWinter = winter;
      this.terrain = field;
      this.rasterLagoons = lagoons;
    }
    this.towns = map && field ? buildTownLayouts(map, field) : [];
  }

  // Island outlines as one world-space path: clip for the land layer, the foam
  // line along the shore and the plain fallback fill before the map arrives.
  private rebuildIslandsPath(): void {
    const path = new Path2D();
    let any = false;
    for (const isl of this.islands ?? []) {
      const pts = isl.points;
      if (!pts || pts.length < 3) {
        continue;
      }
      path.moveTo(pts[0].x, pts[0].y);
      for (let k = 1; k < pts.length; k++) {
        path.lineTo(pts[k].x, pts[k].y);
      }
      path.closePath();
      any = true;
    }
    this.islandsPath = any ? path : null;
  }

  private initWindParticles(): void {
    if (this.cssWidth === 0) {
      this.windParticles = [];
      return;
    }
    const rect = this.visibleWorldRect();
    this.windParticles = Array.from({ length: WIND_PARTICLE_COUNT }, () => this.spawnParticle(rect));
  }

  private updateWindParticles(dt: number): void {
    if (this.cssWidth === 0) {
      return;
    }
    if (!this.windParticles.length) {
      this.initWindParticles();
      return;
    }
    const rect = this.visibleWorldRect();
    const viewCx = (rect.minX + rect.maxX) / 2;
    const viewCy = (rect.minY + rect.maxY) / 2;
    const viewW = rect.maxX - rect.minX;
    // Redistribute the whole field when the view changes a lot (zoom or a sudden
    // jump/teleport) so particles never stay bunched where the old view was.
    const zoomRatio = this.seedPpu > 0 ? rect.ppu / this.seedPpu : 0;
    const teleported = Math.hypot(viewCx - this.prevViewCx, viewCy - this.prevViewCy) > viewW * 0.5;
    if (this.seedPpu === 0 || zoomRatio > 1.22 || zoomRatio < 0.82 || teleported) {
      for (const particle of this.windParticles) {
        Object.assign(particle, this.spawnParticle(rect));
      }
      this.seedPpu = rect.ppu;
    }
    this.prevViewCx = viewCx;
    this.prevViewCy = viewCy;

    const wind = windVector(this.windDirection);
    const gust = windGust(this.windStrength);
    for (const p of this.windParticles) {
      p.local = this.terrain ? terrainWindFactor(this.terrain, p.x, p.y, wind.x, wind.y) : 1;
      // Speed is normalised to the screen so motion looks the same at any zoom.
      const worldV = (WIND_SCREEN_SPEED * p.speed * gust * p.local) / rect.ppu;
      p.x += wind.x * worldV * dt;
      p.y += wind.y * worldV * dt;
      p.life -= dt;
      // Recycle on timeout or when it leaves the view, re-seeding anywhere on
      // screen so the field is always full (never "fills in" from an edge).
      if (p.life <= 0 || p.x < rect.minX || p.x > rect.maxX || p.y < rect.minY || p.y > rect.maxY) {
        Object.assign(p, this.spawnParticle(rect));
      }
    }
  }

  private spawnParticle(rect: WorldRect): WindParticle {
    return {
      x: rect.minX + Math.random() * (rect.maxX - rect.minX),
      y: rect.minY + Math.random() * (rect.maxY - rect.minY),
      speed: 0.8 + Math.random() * 0.5,
      length: 0.7 + Math.random() * 0.6,
      alpha: 0.5 + Math.random() * 0.5,
      local: 1,
      life: 1.2 + Math.random() * 3.0,
    };
  }

  // ---- frame ----------------------------------------------------------------

  private draw(): void {
    const ctx = this.ctx;
    if (!ctx || this.cssWidth === 0 || !(this.worldWidth > 0) || !(this.worldHeight > 0)) {
      return;
    }

    // Work in CSS pixels; the backing store is scaled for crisp high-DPI rendering.
    ctx.setTransform(this.dpr, 0, 0, this.dpr, 0, 0);

    const width = this.cssWidth;
    const height = this.cssHeight;
    const lake = this.getLakeRect(width, height);
    const scale = lake.width / this.worldWidth / SPRITE_UNITS_PER_WORLD_UNIT;
    const env = this.env;
    const nowMs = Date.now();
    const cloudAge = weatherAge(this.weatherReceivedAt, nowMs);

    ctx.clearRect(0, 0, width, height);
    this.drawShore(ctx, width, height, lake);

    ctx.save();
    this.clipLake(ctx, lake);
    const view = this.updateView(lake);
    // 1. The world: water, land, man-made features, wind, wakes, boats.
    this.drawTerrainLayer(ctx, view, 'water');
    const winter = this.season === 'winter';
    if (winter) {
      this.drawIce(ctx, lake, view);
    } else {
      this.drawWater(ctx, lake);
    }
    const focus = this.playerFocus();
    this.weather2d.drawMoonGlint(ctx, view, env, focus.x, focus.y, this.quality);
    this.drawLand(ctx, view);
    const map = this.map;
    if (map) {
      drawWaterways(ctx, map.waterways ?? [], view);
      drawLagoonRims(ctx, map.lagoons ?? NO_LAGOONS, view);
      drawSurfSpots(ctx, map.surfSpots ?? [], view);
    }
    drawTowns(ctx, this.towns, view);
    if (map?.airfields?.length) {
      drawAirfields(ctx, map.airfields, view, this.windDirection);
    }
    if (map) {
      drawLighthouses(ctx, map.landmarks ?? [], view);
    }
    // Wind blows over the islands too, so draw the particles on top of them.
    this.drawWindParticles(ctx, lake);
    this.locals.draw(ctx, view, this.map, this.boats, this.windDirection, this.windStrength, this.env.daylight, winter ? 0 : this.weather?.waveHeight, winter);

    if (this.boats.length) {
      const wakeNow = performance.now();
      // On the ice there is no wake and no splash (the craft throw ice dust themselves).
      if (!winter) {
        this.updateWakeTrails(wakeNow);
        this.drawWakeTrails(ctx, lake, scale, wakeNow);
        this.drawSplashes(ctx, lake, wakeNow);
      }
      for (const boat of this.boats) {
        this.drawBoatBody(ctx, boat, lake, scale);
      }
    } else {
      this.drawPlaceholderBoat(ctx, lake, scale);
    }

    // 2. Weather over the world: cloud shadows, rain, fog, then the light of
    //    the hour (night / dusk / overcast) as one multiply pass.
    const wind = windVector(this.windDirection);
    this.weather2d.drawCloudShadows(ctx, view, this.weather, cloudAge, env);
    this.weather2d.drawRain(ctx, view, this.weather, cloudAge, env, wind.x, wind.y, this.quality, this.frameDt);
    this.weather2d.drawFogVeil(ctx, view, focus.x, focus.y, env);
    this.weather2d.drawTint(ctx, view, env);

    // 3. Lights, then everything the player must read or aim at — channel
    //    marks, health buoys, cannonballs, names — on top of the tint and fog
    //    so night and storms never hide them.
    this.weather2d.drawWindows(ctx, view, this.towns, env);
    if (map) {
      drawLighthouseLights(ctx, map.landmarks ?? [], view, env.lampsOn, map.seed);
    }
    if (env.lampsOn > 0) {
      for (const boat of this.boats) {
        this.drawBoatLights(ctx, boat, lake, scale, env.lampsOn);
      }
    }
    if (map) {
      drawChannelMarks(ctx, map.waterways ?? [], view);
      drawChannelMarkLights(ctx, map.waterways ?? [], view, env.lampsOn, map.seed);
    }
    drawPlayerMarkLights(ctx, this.marks, view, env.lampsOn);
    drawPlayerMarks(ctx, this.marks, view);
    this.drawBuoys(ctx, lake, scale);
    this.drawProjectiles(ctx, lake, scale);
    drawPortNames(ctx, this.towns, view);
    if (map) {
      drawLagoonNames(ctx, map.lagoons ?? NO_LAGOONS, view);
      drawSurfSpotNames(ctx, map.surfSpots ?? [], view);
      drawLighthouseCharacters(ctx, map.landmarks ?? [], view, map.seed);
    }
    for (const boat of this.boats) {
      this.drawBoatOverlay(ctx, boat, lake, scale);
    }
    this.weather2d.drawLightning(ctx, view, nowMs);

    ctx.restore();
    this.drawLakeBorder(ctx, lake);
  }

  // Screen position and heading of a boat at its smoothed pose.
  private boatScreen(boat: BoatState, lake: LakeRect): { x: number; y: number; headingDeg: number } {
    const pose = this.interp.get(boat.boatId);
    return {
      x: this.mapWorldX(pose ? pose.x : boat.x, lake),
      y: this.mapWorldY(pose ? pose.y : boat.y, lake),
      headingDeg: pose ? pose.headingRad * RAD2DEG : boat.heading,
    };
  }

  // An aircraft: its shadow on the ground (further off the higher it flies) and
  // the craft lifted toward the sun, a little bigger (render/world2d/aircraft-2d).
  private drawAircraftBody(ctx: CanvasRenderingContext2D, boat: BoatState, x: number, y: number, headingDeg: number, scale: number): void {
    const kind = vesselOf(boat.vessel).air;
    if (!kind) {
      return;
    }
    const lift = this.boatLift(boat.boatId);
    const ppu = scale * SPRITE_UNITS_PER_WORLD_UNIT;
    const head = deg2rad(headingDeg);
    ctx.save();
    ctx.translate(x + this.shadowDir.x * 3 * scale, y + this.shadowDir.y * 3 * scale);
    ctx.rotate(head);
    ctx.scale(scale * (lift ? lift.shadowScale : 1), scale * (lift ? lift.shadowScale : 1));
    drawAircraftShadow2D(ctx, kind, lift ? lift.shadowAlpha : 0.26);
    ctx.restore();
    const f = this.airFrame;
    f.kind = kind;
    f.isPlayer = this.playerBoatId === boat.boatId;
    f.color = this.boatColor(boat.boatId);
    f.power = clamp(boat.power ?? 0, 0, 1);
    f.wing = clamp(boat.wing ?? 0, 0, 1);
    f.flying = boat.flying === true;
    f.afloat = boat.onWater === true;
    f.sunk = !!boat.sunk;
    f.bank = boat.heel ?? 0;
    f.time = this.phase / 2.4;
    const k = lift ? lift.scale : 1;
    ctx.save();
    ctx.translate(lift ? x + lift.dx * ppu : x, lift ? y + lift.dy * ppu : y);
    ctx.rotate(head);
    ctx.scale(scale * k, scale * k);
    if (f.isPlayer) {
      ctx.beginPath();
      ctx.arc(0, 0, vesselLayout2D(boat.vessel).highlight, 0, Math.PI * 2);
      ctx.fillStyle = 'rgba(255, 209, 102, 0.12)';
      ctx.fill();
    }
    drawAircraft2D(ctx, f);
    ctx.restore();
  }

  // Hull, rig and shadow of one boat (part of the lit world).
  private drawBoatBody(ctx: CanvasRenderingContext2D, boat: BoatState, lake: LakeRect, scale: number): void {
    const { x, y, headingDeg } = this.boatScreen(boat, lake);
    if (vesselOf(boat.vessel).air) {
      this.drawAircraftBody(ctx, boat, x, y, headingDeg, scale);
      return;
    }
    const isPlayer = this.playerBoatId === boat.boatId;
    const sunk = !!boat.sunk;
    const capsized = !!boat.capsized;
    // Sails and flag follow the true wind at the boat (gusts, storm outflow,
    // shelter) when the server sends it.
    const windDir = boat.windDir ?? this.windDirection;
    const helm = isPlayer && this.controls ? this.controls : null;
    // Other boats only report their drive ratio: estimate a trimmed / luffing rig.
    const remote = helm ? null : deriveRemoteSail(boat.sailTrim, boat.heading, windDir);
    // Heel is server-authoritative for every boat (degrees). Fall back to the
    // local player estimate only if the server hasn't sent one yet.
    const heelDeg = boat.heel ?? (isPlayer ? this.heel * HEEL_FULL_SCALE_DEG : 0);
    const vessel = vesselOf(boat.vessel).id;
    const layout = vesselLayout2D(vessel);
    // In the air: the shadow stays on the water (smaller, darker) and the board
    // is drawn lifted toward the sun and a little bigger.
    const lift = this.boatLift(boat.boatId);
    const ppu = scale * SPRITE_UNITS_PER_WORLD_UNIT;
    // The kite on the hull's timeline (interpolated between snapshots), else as sent.
    const pose = this.interp.get(boat.boatId);
    const kiteAngle = pose && Number.isFinite(pose.kiteAngle) ? pose.kiteAngle : finiteOr(boat.kiteAngle, NaN);
    const kiteElevation = pose && Number.isFinite(pose.kiteElevation) ? pose.kiteElevation : finiteOr(boat.kiteElevation, NaN);
    const kiteHeading = pose && Number.isFinite(pose.kiteHeading) ? pose.kiteHeading : finiteOr(boat.kiteHeading, NaN);
    if (lift) {
      this.drawBoatShadow(ctx, x, y, scale, headingDeg, false, layout, 0, lift.shadowScale, lift.shadowAlpha);
    } else {
      this.drawBoatShadow(ctx, x, y, scale, headingDeg, sunk || capsized, layout);
    }
    if (lift && boat.airborne !== true && vesselOf(boat.vessel).foil) {
      // Flying on its foil: the foil stays in the water under the lifted hull.
      this.drawFoilUnder(ctx, vessel, x, y, scale, headingDeg, lift);
    }
    this.drawBoat(ctx, {
      key: boat.boatId,
      vessel,
      pos: lift ? { x: x + lift.dx * ppu, y: y + lift.dy * ppu } : { x, y },
      scale: lift ? scale * lift.scale : scale,
      headingDeg,
      windDirection: windDir,
      speed: boat.speed,
      main: helm ? helm.main : remote!.control,
      jib: helm ? helm.jib : remote!.control,
      // The big headsail beside the jib: ours from the helm, the others' from the server (set = full).
      extra: helm
        ? helm.extra?.kind && helm.extra.deploy > 0.02
          ? helm.extra
          : null
        : boat.foresail
          ? { deploy: 1, sheet: remote!.control.sheet, side: 0, kind: boat.foresail }
          : null,
      extraState: helm ? this.extraState : remote!.state,
      winged: helm ? !!helm.winged : !!boat.winged,
      rudder: helm ? helm.rudder : boat.rudder,
      isPlayer,
      mainState: isPlayer ? this.mainState : remote!.state,
      jibState: isPlayer ? this.jibState : remote!.state,
      heel: clamp(heelDeg / HEEL_FULL_SCALE_DEG, -1.2, 1.2),
      color: this.boatColor(boat.boatId),
      // Sunk hulls drop their sails like an anchored boat (no canvas, no way on).
      sailsDown: !!boat.anchored || sunk || capsized,
      sunk,
      capsized,
      planing: !!boat.planing,
      kiteUp: boat.kiteUp !== false,
      // Board fields from newer servers; older ones omit them (fallbacks inside).
      kiteAngle,
      kiteElevation,
      kiteZenith: boat.kiteZenith === true,
      rigDown: typeof boat.rigDown === 'boolean' ? boat.rigDown : null,
      rake: finiteOr(boat.rake, 0),
      airborne: !!lift && boat.airborne === true,
      pitch: finiteOr(boat.jumpPitch, 0),
      edge: finiteOr(boat.edge, 0),
      ramp: finiteOr(boat.ramp, 0),
      walking: boat.walking === true,
      ashore: boat.ashore === true,
      kiteHeading,
      kiteSteer: finiteOr(boat.kiteSteer, 0),
      gearSize: finiteOr(boat.gearSize, 0),
      gearFoil: boat.gearFoil === true,
      engineDown: boat.engineDown === true,
      engineOn: boat.engineOn === true,
      throttle: finiteOr(boat.throttle, 0),
      surf: boat.surf ?? null,
      foilLift: finiteOr(boat.foilHeight, 0) / 0.5,
      pumping: boat.pumping === true,
      wingSize: boat.wingSize,
    });
    if (boat.crew?.length && !sunk) {
      drawCrew2D(ctx, x, y, headingDeg, ppu, vessel, boat.crew.length);
    }
  }

  // Navigation lights of the keelboats at night (red / green / white, anchor
  // light), drawn over the night tint like the lighthouses.
  private drawBoatLights(ctx: CanvasRenderingContext2D, boat: BoatState, lake: LakeRect, scale: number, lamps: number): void {
    const { x, y, headingDeg } = this.boatScreen(boat, lake);
    drawNavLights2D(ctx, vesselOf(boat.vessel).id, boat, x, y, deg2rad(headingDeg), scale, lamps);
  }

  // Badges, health bar and name: drawn after the night tint so they stay readable.
  // Offsets follow the vessel size: further out for the schooner, closer for boards.
  private drawBoatOverlay(ctx: CanvasRenderingContext2D, boat: BoatState, lake: LakeRect, scale: number): void {
    const screen = this.boatScreen(boat, lake);
    const headingDeg = screen.headingDeg;
    // Labels follow a jumping board up into the air.
    const lift = this.boatLift(boat.boatId);
    const x = lift ? screen.x + lift.dx * scale * SPRITE_UNITS_PER_WORLD_UNIT : screen.x;
    const y = lift ? screen.y + lift.dy * scale * SPRITE_UNITS_PER_WORLD_UNIT : screen.y;
    const isPlayer = this.playerBoatId === boat.boatId;
    const sunk = !!boat.sunk;
    const capsized = !!boat.capsized;
    const layout = vesselLayout2D(boat.vessel);
    const k = layout.overlay;
    // Name, status text and health bar stack upward; on boats smaller than the
    // sloop they move in but keep the sloop's spacing so the text never overlaps.
    const nameY = y - 14 * scale * k;
    const statusY = Math.min(y - 24 * scale * k, nameY - 10 * scale);
    const barY = Math.min(y - 30 * scale * k, statusY - 6 * scale);
    if (boat.anchored && !sunk && !capsized) {
      this.drawAnchorBadge(ctx, x, y, scale, headingDeg, layout.bow);
    }
    if (isPlayer && this.zoom < FAR_ZOOM) {
      // Zoomed out over a mega / giga lake the hull is a speck: ring it.
      ctx.beginPath();
      ctx.arc(x, y, FAR_RING_RADIUS, 0, Math.PI * 2);
      ctx.lineWidth = 3;
      ctx.strokeStyle = 'rgba(3, 14, 24, 0.6)';
      ctx.stroke();
      ctx.lineWidth = 1.6;
      ctx.strokeStyle = '#ffe19a';
      ctx.stroke();
    }
    this.drawHealthBar(ctx, x, barY, scale, boat.health ?? 100, sunk, k);
    if (capsized && !sunk) {
      ctx.fillStyle = 'rgba(255, 209, 102, 0.95)';
      ctx.font = `${Math.max(9, 11 * scale)}px Segoe UI`;
      ctx.textAlign = 'center';
      ctx.fillText('WYWRÓCONA', x, statusY);
      ctx.textAlign = 'left';
    }
    ctx.fillStyle = isPlayer ? '#ffe19a' : boat.bot ? 'rgba(255, 180, 180, 0.92)' : 'rgba(248, 251, 255, 0.92)';
    ctx.font = `${Math.max(10, 13 * scale)}px Segoe UI`;
    ctx.fillText(boat.name ?? boat.boatId, x + 14 * scale * k, nameY);
  }

  /** A flying foil seen through the water at the craft's spot, its struts up to the hull lifted by `lift`. */
  private drawFoilUnder(ctx: CanvasRenderingContext2D, vessel: VesselClass, x: number, y: number, scale: number, headingDeg: number, lift: JumpLift2D): void {
    const h = (headingDeg * Math.PI) / 180;
    const c = Math.cos(h);
    const s = Math.sin(h);
    // The hull's offset in its own sprite frame (the lift is screen-aligned, in world units).
    const lx = (lift.dx * c + lift.dy * s) * SPRITE_UNITS_PER_WORLD_UNIT;
    const ly = (-lift.dx * s + lift.dy * c) * SPRITE_UNITS_PER_WORLD_UNIT;
    ctx.save();
    ctx.translate(x, y);
    ctx.rotate(h);
    ctx.scale(scale, scale);
    drawFoilUnder2D(ctx, vessel, lx, ly);
    ctx.restore();
  }

  private drawBoat(ctx: CanvasRenderingContext2D, spec: BoatDrawSpec): void {
    const { pos, scale, headingDeg, isPlayer, color, heel } = spec;
    const sailsDown = spec.sailsDown;
    const headingRad = (headingDeg * Math.PI) / 180;
    ctx.save();
    ctx.translate(pos.x, pos.y);
    ctx.rotate(headingRad);
    ctx.scale(scale, scale);

    if (isPlayer) {
      ctx.beginPath();
      ctx.arc(0, 0, vesselLayout2D(spec.vessel).highlight, 0, Math.PI * 2);
      ctx.fillStyle = 'rgba(255, 209, 102, 0.12)';
      ctx.fill();
    }

    // Anchored / sunk / capsized boats sit with sails dropped: the hull just
    // weather-vanes in the wind without any canvas above the deck.
    const renderMain: SailControl = sailsDown ? SAILS_FURLED : spec.main;
    const renderJib: SailControl = sailsDown ? SAILS_FURLED : spec.jib;
    const renderMainState: SailVisualState = sailsDown ? 'luff' : spec.mainState;
    const renderJibState: SailVisualState = sailsDown ? 'down' : spec.jibState;
    const renderSpeed = sailsDown ? 0 : spec.speed;

    // Which side is leeward in the boat's local frame (+1 starboard / -1 port)
    // and which direction the wind is blowing TO in that same frame.
    const windAngleLocal = ((spec.windDirection - headingDeg) * Math.PI) / 180;
    const lateral = Math.sin(windAngleLocal);
    // The boom's side: our helm's; the others' kept by hysteresis (per boat) so
    // the rig doesn't flip sides while running dead downwind (as the helm does).
    let leewardSign = this.leewardHysteresis.get(spec.key) ?? (lateral < 0 ? -1 : 1);
    if (isPlayer && spec.main.side) {
      leewardSign = spec.main.side;
    } else if (lateral > 0.08) {
      leewardSign = 1;
    } else if (lateral < -0.08) {
      leewardSign = -1;
    }
    this.leewardHysteresis.set(spec.key, leewardSign);

    // Wing on wing ("na motyla"): the jib poled out on the side opposite the
    // main, always - through a gybe too (the helm moves the pole across). The
    // server tells everyone who sails winged.
    const runZone = Math.cos(windAngleLocal) > Math.cos(BUTTERFLY_ARC);
    const jibDeployed = renderJib.deploy >= 0.05;
    const butterfly = !sailsDown && jibDeployed && runZone && !!spec.winged;

    let jibToDraw = renderJib;
    let jibStateToDraw = renderJibState;
    if (butterfly) {
      // Winged to windward on the whisker pole, eased well out and filled.
      jibToDraw = this.jibScratch;
      jibToDraw.deploy = renderJib.deploy;
      jibToDraw.sheet = 0.22;
      jibToDraw.side = -leewardSign;
      jibStateToDraw = 'trim';
    } else if (!sailsDown && jibDeployed && runZone) {
      // Blanketed by the main on a run: luff on the leeward side, don't furl.
      jibToDraw = this.jibScratch;
      jibToDraw.deploy = renderJib.deploy;
      jibToDraw.sheet = renderJib.sheet;
      jibToDraw.side = leewardSign;
      jibStateToDraw = 'luff';
    }

    // Hull, guns, rig (sheared to leeward with the heel) and flag of this class.
    const f = this.vesselFrame;
    f.key = spec.key;
    f.vessel = spec.vessel;
    f.isPlayer = isPlayer;
    f.color = color;
    f.windAngleLocal = windAngleLocal;
    f.leewardSign = leewardSign;
    f.heel = heel;
    f.speed = renderSpeed;
    f.rudder = sailsDown ? 0 : spec.rudder;
    f.main = renderMain;
    f.jib = jibToDraw;
    f.mainState = renderMainState;
    f.jibState = jibStateToDraw;
    f.extra = sailsDown ? null : (spec.extra ?? null);
    f.extraState = spec.extraState ?? 'trim';
    f.butterfly = butterfly;
    f.sailsDown = sailsDown;
    f.sunk = spec.sunk;
    f.capsized = spec.capsized;
    f.planing = spec.planing;
    f.kiteUp = spec.kiteUp;
    f.pumping = spec.pumping === true;
    f.wingSize = spec.wingSize;
    f.kiteAngle = spec.kiteAngle;
    f.kiteElevation = spec.kiteElevation;
    f.kiteZenith = spec.kiteZenith;
    f.rigDown = spec.rigDown;
    f.rake = spec.rake;
    f.airborne = spec.airborne;
    f.pitch = spec.pitch;
    f.edge = spec.edge;
    f.ramp = spec.ramp;
    f.walking = spec.walking;
    f.ashore = spec.ashore;
    f.kiteHeading = spec.kiteHeading;
    f.kiteSteer = spec.kiteSteer;
    f.engineDown = spec.engineDown;
    f.engineOn = spec.engineOn;
    f.throttle = spec.throttle;
    f.surf = spec.surf ?? null;
    f.foilLift = spec.foilLift ?? 0;
    f.phase = this.phase;
    f.dt = this.frameDt;
    f.scale = scale;
    // Scene light in the boat's frame (the kite casts its shadow with it).
    const cosH = Math.cos(headingRad);
    const sinH = Math.sin(headingRad);
    f.shadowX = this.shadowDir.x * cosH + this.shadowDir.y * sinH;
    f.shadowY = this.shadowDir.y * cosH - this.shadowDir.x * sinH;
    f.kiteLineMax = (Math.min(this.cssWidth, this.cssHeight) * KITE_VIEW_FRACTION) / Math.max(scale, 1e-6);
    this.vessels2d.draw(ctx, f);

    ctx.restore();
  }

  private drawAnchorBadge(ctx: CanvasRenderingContext2D, x: number, y: number, scale: number, headingDeg: number, bowUnits: number): void {
    // Anchor glyph dropped at the bow (boats weather-vane bow-into-wind at anchor).
    const rad = (headingDeg * Math.PI) / 180;
    const bow = bowUnits * scale;
    const r = Math.max(8, 10 * scale);
    const cx = x + Math.cos(rad) * bow;
    const cy = y + Math.sin(rad) * bow;
    ctx.save();
    ctx.beginPath();
    ctx.arc(cx, cy, r, 0, Math.PI * 2);
    ctx.fillStyle = 'rgba(12, 24, 40, 0.78)';
    ctx.fill();
    ctx.strokeStyle = 'rgba(255, 209, 102, 0.95)';
    ctx.lineWidth = Math.max(1, 1.4 * scale);
    ctx.stroke();

    // Anchor: ring + shank + crown arc.
    ctx.strokeStyle = '#ffe19a';
    ctx.lineWidth = Math.max(1, 1.6 * scale);
    ctx.beginPath();
    ctx.arc(cx, cy - r * 0.45, r * 0.18, 0, Math.PI * 2);
    ctx.stroke();
    ctx.beginPath();
    ctx.moveTo(cx, cy - r * 0.27);
    ctx.lineTo(cx, cy + r * 0.55);
    ctx.stroke();
    ctx.beginPath();
    ctx.moveTo(cx - r * 0.45, cy + r * 0.1);
    ctx.lineTo(cx + r * 0.45, cy + r * 0.1);
    ctx.stroke();
    ctx.beginPath();
    ctx.arc(cx, cy + r * 0.2, r * 0.5, Math.PI * 0.15, Math.PI - Math.PI * 0.15);
    ctx.stroke();
    ctx.restore();
  }

  private drawHealthBar(ctx: CanvasRenderingContext2D, x: number, by: number, scale: number, health: number, sunk: boolean, reach: number): void {
    // Painted in screen space (no rotation) above the hull, top edge at `by`;
    // `reach` = vessel size (1 = sloop) widens the bar for big hulls.
    if (health >= 100 && !sunk) {
      return;
    }
    const w = 26 * scale * clamp(reach, 0.8, 1.3);
    const h = 4 * scale;
    const bx = x - w / 2;
    const frac = clamp(health / 100, 0, 1);

    ctx.fillStyle = 'rgba(8, 20, 34, 0.72)';
    ctx.fillRect(bx - 1, by - 1, w + 2, h + 2);
    ctx.fillStyle = healthColor(frac);
    ctx.fillRect(bx, by, w * frac, h);

    if (sunk) {
      ctx.fillStyle = 'rgba(255, 140, 140, 0.95)';
      ctx.font = `${Math.max(9, 11 * scale)}px Segoe UI`;
      ctx.textAlign = 'center';
      ctx.fillText('ZATOPIONY', x, by - 4 * scale);
      ctx.textAlign = 'left';
    }
  }

  private drawProjectiles(ctx: CanvasRenderingContext2D, lake: LakeRect, scale: number): void {
    for (const p of this.projectiles) {
      const x = this.mapWorldX(p.x, lake);
      const y = this.mapWorldY(p.y, lake);
      const r = Math.max(1.6, 2.4 * scale);

      // Faint glow/splash halo so the shot reads on bright water.
      ctx.beginPath();
      ctx.arc(x, y, r * 1.9, 0, Math.PI * 2);
      ctx.fillStyle = 'rgba(255, 236, 188, 0.2)';
      ctx.fill();

      // Iron cannonball.
      ctx.beginPath();
      ctx.arc(x, y, r, 0, Math.PI * 2);
      ctx.fillStyle = '#160d04';
      ctx.fill();
      ctx.strokeStyle = 'rgba(255, 214, 140, 0.9)';
      ctx.lineWidth = 0.8;
      ctx.stroke();
    }
  }

  private drawBuoys(ctx: CanvasRenderingContext2D, lake: LakeRect, scale: number): void {
    for (const buoy of this.buoys) {
      const x = this.mapWorldX(buoy.x, lake);
      const y = this.mapWorldY(buoy.y, lake);
      const r = Math.max(4, 7 * scale);
      const pulse = 0.55 + 0.25 * (0.5 + 0.5 * Math.sin(this.phase * 2));

      // Glow halo to flag the health pickup. Orange, never green: a green buoy
      // would read as a lateral (left-hand boundary) mark.
      ctx.beginPath();
      ctx.arc(x, y, r * 2.4, 0, Math.PI * 2);
      ctx.fillStyle = `rgba(255, 150, 50, ${0.16 * pulse})`;
      ctx.fill();

      // Buoy body.
      const body = ctx.createRadialGradient(x - r * 0.3, y - r * 0.3, r * 0.2, x, y, r);
      body.addColorStop(0, HEALTH_BUOY_LIGHT);
      body.addColorStop(1, HEALTH_BUOY_ORANGE);
      ctx.beginPath();
      ctx.arc(x, y, r, 0, Math.PI * 2);
      ctx.fillStyle = body;
      ctx.fill();
      ctx.strokeStyle = 'rgba(70, 28, 4, 0.85)';
      ctx.lineWidth = Math.max(1, 1.2 * scale);
      ctx.stroke();

      // White health cross.
      ctx.strokeStyle = '#ffffff';
      ctx.lineWidth = Math.max(1.4, 1.8 * scale);
      ctx.lineCap = 'round';
      ctx.beginPath();
      ctx.moveTo(x, y - r * 0.5);
      ctx.lineTo(x, y + r * 0.5);
      ctx.moveTo(x - r * 0.5, y);
      ctx.lineTo(x + r * 0.5, y);
      ctx.stroke();
    }
  }

  // Deterministic, stable look per boat: hull is always a light wooden tone
  // (with subtle per-boat variation), the vivid identity colour lives on the
  // flag (same hue as the 3D burgee).
  private boatColor(boatId: string): BoatColor {
    const cached = this.colorCache.get(boatId);
    if (cached) {
      return cached;
    }
    const hash = hashId(boatId);
    const flagHue = hueFromId(boatId); // the identity hue, as in 3D and on the board designs
    const woodHue = 28 + (hash % 16); // 28..43 -> warm wood
    const woodLight = 74 + (hash % 6); // 74..79 -> light timber
    const color: BoatColor = {
      light: `hsl(${woodHue}, 46%, ${woodLight}%)`,
      dark: `hsl(${woodHue}, 44%, ${woodLight - 24}%)`,
      edge: `hsl(${woodHue}, 42%, 30%)`,
      flag: `hsl(${flagHue}, 82%, 56%)`,
    };
    this.colorCache.set(boatId, color);
    return color;
  }

  // Emit a foam point as each boat moves, then age EVERY trail out over a fixed
  // lifetime so the wake always fades smoothly with time -- it never snaps off
  // when the boat stops, and it keeps fading while the boat is slowing down.
  private updateWakeTrails(now: number): void {
    const present = new Set<string>();
    for (const boat of this.boats) {
      present.add(boat.boatId);
      const pose = this.interp.get(boat.boatId);
      const bx = pose ? pose.x : boat.x;
      const by = pose ? pose.y : boat.y;
      let trail = this.wakeTrails.get(boat.boatId);
      // No foam while the board is in the air or carried on the beach (nor under an aircraft off the water).
      const airborne = boat.airborne === true || (!!vesselOf(boat.vessel).air && boat.onWater !== true);
      const moving = !boat.sunk && !boat.anchored && !airborne && !boat.ashore && (boat.speed ?? 0) >= WAKE_MIN_SPEED;
      if (moving) {
        if (!trail) {
          trail = { points: [], width: 1 };
          this.wakeTrails.set(boat.boatId, trail);
        }
        trail.width = vesselLayout2D(boat.vessel).wake;
        const pts = trail.points;
        const head = pts[pts.length - 1];
        if (head && Math.hypot(bx - head.x, by - head.y) > TELEPORT_SNAP_DIST) {
          // Teleport (lake change / respawn): drop the old path and start fresh.
          pts.length = 0;
        }
        const tail = pts[pts.length - 1];
        if (!tail || Math.hypot(bx - tail.x, by - tail.y) >= WAKE_SPACING) {
          const planing = !!boat.planing;
          pts.push({ x: bx, y: by, born: now, life: planing ? WAKE_LIFETIME_MS * WAKE_PLANING_LIFE : WAKE_LIFETIME_MS, planing });
          if (pts.length > WAKE_MAX_POINTS) {
            pts.shift();
          }
        }
      }
      // Age points out by time regardless of speed, so a stopped or slowing boat's
      // wake keeps fading evenly instead of freezing or snapping away.
      if (trail) {
        const pts = trail.points;
        while (pts.length && now - pts[0].born > pts[0].life) {
          pts.shift();
        }
        if (!pts.length) {
          this.wakeTrails.delete(boat.boatId);
        }
      }
    }
    // Drop trails for boats that left the lake.
    for (const id of Array.from(this.wakeTrails.keys())) {
      if (!present.has(id)) {
        this.wakeTrails.delete(id);
      }
    }
  }

  // Fading, widening foam trail astern of each boat, as wide as the vessel's
  // beam; a planing board leaves a longer, thinner, brighter streak.
  private drawWakeTrails(ctx: CanvasRenderingContext2D, lake: LakeRect, scale: number, now: number): void {
    if (!this.wakeTrails.size) {
      return;
    }
    ctx.save();
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';
    for (const trail of this.wakeTrails.values()) {
      const pts = trail.points;
      const n = pts.length;
      if (n < 2) {
        continue;
      }
      const width = trail.width * scale;
      for (let i = 1; i < n; i++) {
        const p = pts[i];
        const age = Math.min(1, (now - p.born) / p.life); // 0 = fresh, 1 = gone
        const fade = 1 - age; // linear in time => even fade as the foam dissipates
        // Fresh foam at the stern is bright + narrow; it spreads and fades with age.
        ctx.strokeStyle = `rgba(214, 236, 255, ${(p.planing ? 0.5 : 0.42) * fade})`;
        ctx.lineWidth = (p.planing ? 2 + 6 * age : 2 + 13 * age) * width;
        ctx.beginPath();
        ctx.moveTo(this.mapWorldX(pts[i - 1].x, lake), this.mapWorldY(pts[i - 1].y, lake));
        ctx.lineTo(this.mapWorldX(p.x, lake), this.mapWorldY(p.y, lake));
        ctx.stroke();
      }
    }
    ctx.restore();
  }

  // World → screen mapping shared with the feature drawers (reused object).
  private updateView(lake: LakeRect): WorldView2D {
    const v = this.view;
    v.ox = lake.x;
    v.oy = lake.y;
    v.ppu = lake.width / this.worldWidth;
    v.width = this.cssWidth;
    v.height = this.cssHeight;
    v.zoom = this.zoom;
    v.time = this.phase / 2.4;
    v.shadowX = this.shadowDir.x;
    v.shadowY = this.shadowDir.y;
    return v;
  }

  // Draws the visible part of one pre-rendered terrain layer (cropped source,
  // so a zoomed-in view never scales the whole lake image; detail tiles on the
  // mega / giga lakes, see TerrainRaster).
  private drawTerrainLayer(ctx: CanvasRenderingContext2D, v: WorldView2D, layer: 'water' | 'land'): void {
    this.raster?.draw(ctx, layer, v);
  }

  // Land: the terrain's land layer clipped to the vector coastline (crisp at
  // any zoom), a faint surf halo outside it and a thin foam line on the shore.
  private drawLand(ctx: CanvasRenderingContext2D, v: WorldView2D): void {
    const path = this.islandsPath;
    if (!path) {
      return;
    }
    const dpr = this.dpr;
    const raster = this.raster;
    ctx.save();
    ctx.setTransform(dpr * v.ppu, 0, 0, dpr * v.ppu, dpr * v.ox, dpr * v.oy); // world units
    ctx.lineJoin = 'round';
    ctx.strokeStyle = 'rgba(206, 240, 246, 0.2)';
    ctx.lineWidth = 5 / v.ppu;
    ctx.stroke(path);
    if (!raster || !raster.done) {
      ctx.fillStyle = FALLBACK_LAND; // until the terrain image is ready (or without a map)
      ctx.fill(path);
    }
    if (raster) {
      ctx.save();
      ctx.clip(path);
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      this.drawTerrainLayer(ctx, v, 'land');
      ctx.restore();
    }
    ctx.strokeStyle = 'rgba(240, 250, 255, 0.6)';
    ctx.lineWidth = 1.2 / v.ppu;
    ctx.stroke(path);
    ctx.restore();
  }

  private drawShore(ctx: CanvasRenderingContext2D, width: number, height: number, lake: LakeRect): void {
    // No land border: the area around the lake is just deep, dark water.
    const backdrop = ctx.createLinearGradient(0, 0, 0, height);
    backdrop.addColorStop(0, '#0a1e2b');
    backdrop.addColorStop(1, '#06141d');
    ctx.fillStyle = backdrop;
    ctx.fillRect(0, 0, width, height);

    // Deeper, richer water body: sunlit teal at the top edge fading into a dark
    // blue-green depth toward the bottom for a more three-dimensional feel.
    const lakeGradient = ctx.createLinearGradient(lake.x, lake.y, lake.x, lake.y + lake.height);
    lakeGradient.addColorStop(0, '#3aa0d0');
    lakeGradient.addColorStop(0.4, '#1f79a6');
    lakeGradient.addColorStop(0.75, '#155571');
    lakeGradient.addColorStop(1, '#0e3b52');
    ctx.fillStyle = lakeGradient;
    roundRectPath(ctx, lake.x, lake.y, lake.width, lake.height, lake.radius);
    ctx.fill();
  }

  // Living water: animated crest highlights drifting downwind, a shimmering sun
  // glint and a soft depth vignette.
  private drawWater(ctx: CanvasRenderingContext2D, lake: LakeRect): void {
    const wind = windVector(this.windDirection);
    const dx = wind.x;
    const dy = wind.y;
    // Crest lines run perpendicular to the wind and scroll along it.
    const px = -dy;
    const py = dx;

    const cx = this.cssWidth / 2;
    const cy = this.cssHeight / 2;
    const reach = Math.hypot(this.cssWidth, this.cssHeight) / 2 + 40;
    const spacing = 58;
    const scroll = (this.phase * 12) % spacing;
    const gust = windGust(this.windStrength);

    ctx.save();
    ctx.lineCap = 'round';
    ctx.lineWidth = 1.1;
    for (let along = -reach; along <= reach; along += spacing) {
      const off = along + scroll;
      const k = off / spacing;
      const amp = 2.4 + 1.8 * Math.sin(this.phase * 1.1 + k);
      // Break each crest into a few short dashes so the water shimmers with
      // scattered wavelets instead of long, rain-like streaks.
      const segs = 7;
      for (let g = 0; g < segs; g++) {
        // Skip roughly every other dash, staggered per row, for a broken texture.
        if ((g + Math.floor(k)) % 2 === 0) {
          continue;
        }
        const t0 = -1 + (g / segs) * 2;
        const t1 = -1 + ((g + 0.6) / segs) * 2;
        const w0 = Math.sin(this.phase * 1.4 + t0 * 5 + k) * amp;
        const w1 = Math.sin(this.phase * 1.4 + t1 * 5 + k) * amp;
        const a = 0.03 + 0.02 * Math.sin(this.phase * 0.7 + k + g);
        ctx.strokeStyle = `rgba(224, 246, 255, ${Math.max(0.015, a) * gust})`;
        ctx.beginPath();
        ctx.moveTo(cx + dx * (off + w0) + px * t0 * reach, cy + dy * (off + w0) + py * t0 * reach);
        ctx.lineTo(cx + dx * (off + w1) + px * t1 * reach, cy + dy * (off + w1) + py * t1 * reach);
        ctx.stroke();
      }
    }
    ctx.restore();

    // Shimmering sun glint in the upper-left, matching the scene light.
    const gx = lake.x + lake.width * 0.32;
    const gy = lake.y + lake.height * 0.24;
    const gr = Math.max(lake.width, lake.height) * 0.55;
    const glint = ctx.createRadialGradient(gx, gy, 0, gx, gy, gr);
    const gi = 0.1 + 0.03 * Math.sin(this.phase * 0.9);
    glint.addColorStop(0, `rgba(255, 244, 210, ${gi})`);
    glint.addColorStop(0.6, 'rgba(255, 244, 210, 0.03)');
    glint.addColorStop(1, 'rgba(255, 244, 210, 0)');
    ctx.fillStyle = glint;
    ctx.fillRect(lake.x, lake.y, lake.width, lake.height);

    // Depth vignette: darken the edges of the view so the centre reads closer.
    const vr = reach * 1.1;
    const vignette = ctx.createRadialGradient(cx, cy, vr * 0.45, cx, cy, vr);
    vignette.addColorStop(0, 'rgba(3, 18, 30, 0)');
    vignette.addColorStop(1, 'rgba(3, 16, 26, 0.45)');
    ctx.fillStyle = vignette;
    ctx.fillRect(lake.x, lake.y, lake.width, lake.height);
  }

  /**
   * A frozen lake: no wavelets, the raster's ice colours with cracks and
   * wind-blown snow drifts over them (anchored to the world) and a pale sheen;
   * the land layer drawn next covers it on the shore.
   */
  private drawIce(ctx: CanvasRenderingContext2D, lake: LakeRect, view: WorldView2D): void {
    if (!this.raster) {
      ctx.fillStyle = ICE_COLOR; // until the terrain image is ready
      ctx.fillRect(lake.x, lake.y, lake.width, lake.height);
    }
    if (this.icePattern === undefined) {
      this.icePattern = makeIcePattern(ctx);
    }
    drawIceSheet(ctx, view, this.icePattern);
  }

  // Soft cast shadow under a hull (sized to the vessel), offset toward the scene light direction.
  private drawBoatShadow(
    ctx: CanvasRenderingContext2D,
    x: number,
    y: number,
    scale: number,
    headingDeg: number,
    sunk: boolean,
    layout: VesselLayout2D,
    offsetK = 1,
    sizeK = 1,
    alpha = -1,
  ): void {
    const off = layout.shadowOffset * scale * offsetK;
    ctx.save();
    ctx.translate(x + this.shadowDir.x * off, y + this.shadowDir.y * off);
    ctx.rotate((headingDeg * Math.PI) / 180);
    ctx.scale(scale * sizeK, scale * sizeK);
    const grad = ctx.createRadialGradient(0, 0, 2, 0, 0, layout.shadowRadius);
    const base = alpha >= 0 ? alpha : sunk ? 0.16 : 0.3;
    grad.addColorStop(0, `rgba(3, 12, 22, ${base})`);
    grad.addColorStop(1, 'rgba(3, 12, 22, 0)');
    ctx.fillStyle = grad;
    ctx.beginPath();
    ctx.ellipse(0, 0, layout.shadowLength, layout.shadowBeam, 0, 0, Math.PI * 2);
    ctx.fill();
    ctx.restore();
  }

  private drawWindParticles(ctx: CanvasRenderingContext2D, lake: LakeRect): void {
    const wind = windVector(this.windDirection);
    const gust = windGust(this.windStrength);
    ctx.lineCap = 'round';
    ctx.lineWidth = 1.1;
    for (const p of this.windParticles) {
      const sx = this.mapWorldX(p.x, lake);
      const sy = this.mapWorldY(p.y, lake);
      // Streak length in screen pixels (consistent at any zoom); gusts + venturi
      // lengthen/brighten it, island lee shadows shorten/dim it.
      const len = (7 + 7 * gust) * (0.4 + 0.6 * p.local) * p.length;
      const bright = (0.18 + 0.24 * gust) * (p.local > 1.05 ? 1.5 : 1) * (p.local < 0.6 ? 0.4 : 1);
      const a = clamp(bright * p.alpha, 0, 0.85);
      ctx.strokeStyle = `rgba(226, 247, 255, ${a})`;
      ctx.beginPath();
      ctx.moveTo(sx - wind.x * len, sy - wind.y * len);
      ctx.lineTo(sx, sy);
      ctx.stroke();
    }
  }

  private drawPlaceholderBoat(ctx: CanvasRenderingContext2D, lake: LakeRect, scale: number): void {
    const pos: Point = { x: lake.x + lake.width * 0.5, y: lake.y + lake.height * 0.5 };
    const idle: SailControl = { deploy: 0, sheet: 0, side: 0 };
    this.drawBoat(ctx, {
      key: PLACEHOLDER_KEY,
      vessel: 'sloop',
      pos,
      scale,
      headingDeg: 270,
      windDirection: this.windDirection,
      speed: 0.05,
      main: this.controls?.main ?? idle,
      jib: this.controls?.jib ?? idle,
      rudder: this.controls?.rudder ?? 0,
      isPlayer: true,
      mainState: 'luff',
      jibState: 'down',
      heel: 0,
      color: this.boatColor('player'),
      sailsDown: false,
      sunk: false,
      capsized: false,
      planing: false,
      kiteUp: true,
      kiteAngle: NaN,
      kiteElevation: NaN,
      kiteZenith: false,
      rigDown: null,
      rake: 0,
      airborne: false,
      pitch: 0,
      edge: 0,
      ramp: 0,
      walking: false,
      ashore: false,
      kiteHeading: NaN,
      kiteSteer: 0,
      gearSize: 0,
      gearFoil: false,
      engineDown: false,
      engineOn: false,
      throttle: 0,
    });

    ctx.fillStyle = 'rgba(255, 255, 255, 0.85)';
    ctx.font = `${Math.max(11, 13 * scale)}px Segoe UI`;
    ctx.fillText('Dolaczanie do akwenu...', pos.x + 28 * scale, pos.y - 12 * scale);
  }

  private drawLakeBorder(ctx: CanvasRenderingContext2D, lake: LakeRect): void {
    // Subtle dark rim just to seat the water in its frame (no green shore).
    ctx.strokeStyle = 'rgba(6, 20, 30, 0.55)';
    ctx.lineWidth = 2;
    roundRectPath(ctx, lake.x, lake.y, lake.width, lake.height, lake.radius);
    ctx.stroke();
  }

  private clipLake(ctx: CanvasRenderingContext2D, lake: LakeRect): void {
    roundRectPath(ctx, lake.x, lake.y, lake.width, lake.height, lake.radius);
    ctx.clip();
  }
}
