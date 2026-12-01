import {
  AfterViewInit,
  Component,
  ElementRef,
  Input,
  NgZone,
  OnChanges,
  OnDestroy,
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
  LightningStrike,
  Projectile,
  SailControl,
  WeatherState,
  WorldMap,
} from '../../../../store/simulation/simulation.models';
import { BoatInterpolator } from '../../render/boat-interpolator';
import { TerrainField, terrainWindFactor } from '../../render/terrain-field';
import { TownLayout, buildTownLayouts } from '../../render/town-layout';
import { TerrainRaster } from '../../render/world2d/terrain-raster';
import { Weather2D } from '../../render/world2d/weather-2d';
import { computeEnvironment, createEnvironment, weatherAge } from '../../render/weather-visuals';
import {
  WorldView2D,
  drawChannelMarks,
  drawLighthouseLights,
  drawLighthouses,
  drawPortNames,
  drawTowns,
  drawWaterways,
} from '../../render/world2d/world-features-2d';
import {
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
import { RAD2DEG, clamp, deg2rad, hashId, windVector } from '../../shared/sim-math';

type LakeRect = { x: number; y: number; width: number; height: number; radius: number };
type WindParticle = { x: number; y: number; speed: number; length: number; alpha: number; local: number; life: number };
type Point = { x: number; y: number };
type BoatColor = { light: string; dark: string; edge: string; flag: string };
type WorldRect = { minX: number; minY: number; maxX: number; maxY: number; ppu: number };

/** Everything needed to draw one hull + rig in the boat's local frame. */
interface BoatDrawSpec {
  /** Key for per-boat visual state (rig-side hysteresis). */
  key: string;
  pos: Point;
  scale: number;
  headingDeg: number;
  /** Wind (deg, blowing toward) used for this boat's sails and flag. */
  windDirection: number;
  speed: number;
  main: SailControl;
  jib: SailControl;
  rudder: number;
  isPlayer: boolean;
  mainState: SailVisualState;
  jibState: SailVisualState;
  /** -1.2 .. 1.2 (1 = HEEL_FULL_SCALE_DEG). */
  heel: number;
  color: BoatColor;
  /** Anchored, sunk or capsized: sails down, no way on. */
  sailsDown: boolean;
}

/** World units shown across the canvas width at zoom 1 (= small lake width). */
const VIEW_SPAN = 28;
const MAX_ZOOM = 4;
const ZOOM_STEP = 1.12;
/** Boat sprites are drawn in local units: this many per world unit. */
const SPRITE_UNITS_PER_WORLD_UNIT = 30;
/** Heel (degrees) drawn as a "full" lean of the 2D rig. */
const HEEL_FULL_SCALE_DEG = 35;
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
const WAKE_MAX_POINTS = 80;
const WAKE_MIN_SPEED = 0.15;
const PLACEHOLDER_KEY = '__placeholder__';
/** Time per frame spent building the terrain raster after a lake change. */
const RASTER_BUDGET_MS = 6;
/** Plain land colour used until the terrain raster exists (or without a map). */
const FALLBACK_LAND = '#86a860';

/**
 * Flat top-down (2.5D) canvas view of the simulation. Boats are drawn at
 * interpolated poses (shared {@link BoatInterpolator}), the camera follows the
 * player and can be dragged / panned with the arrows (C returns to following).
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
  // Arrow-key pan direction (-1/0/+1 per axis) while held.
  private panX = 0;
  private panY = 0;

  // Fixed scene light for the 2.5D look: sun sits high on the upper-left, so
  // every cast shadow falls toward the lower-right by this screen-space offset.
  private readonly shadowDir = { x: 0.62, y: 0.78 };

  private readonly wakeTrails = new Map<string, { x: number; y: number; born: number }[]>();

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
    if (changes['map']) {
      this.syncMap();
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
    }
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
    if (this.cssWidth > 0) {
      this.weather2d.update(dt, Date.now(), this.lightning, this.updateView(this.getLakeRect(this.cssWidth, this.cssHeight)));
    }
    if (this.raster && !this.raster.done) {
      this.raster.step(RASTER_BUDGET_MS); // build the terrain image a slice per frame
    }
    this.interp.update(this.boats, dt, this.serverTime);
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
    const factor = event.deltaY < 0 ? ZOOM_STEP : 1 / ZOOM_STEP;
    this.zoom = clamp(this.zoom * factor, this.minZoom(), MAX_ZOOM);
    this.clampCamera();
  };

  private readonly onPointerDown = (event: PointerEvent): void => {
    this.setDragging(true);
    this.lastPointerX = event.clientX;
    this.lastPointerY = event.clientY;
    this.enterFreeLook();
    (event.target as Element | null)?.setPointerCapture?.(event.pointerId);
  };

  private readonly onPointerMove = (event: PointerEvent): void => {
    if (!this.dragging) {
      return;
    }
    const ppu = this.pixelsPerUnit(this.cssWidth);
    // Grab-and-pull: dragging right shifts the view right (camera moves left).
    this.camX -= (event.clientX - this.lastPointerX) / ppu;
    this.camY -= (event.clientY - this.lastPointerY) / ppu;
    this.lastPointerX = event.clientX;
    this.lastPointerY = event.clientY;
    this.clampCamera();
  };

  private readonly onPointerUp = (): void => {
    this.setDragging(false);
  };

  // Double-click: snap back to following the player at the default zoom.
  private readonly onDoubleClick = (): void => {
    this.followMode = true;
    this.zoom = clamp(1, this.minZoom(), MAX_ZOOM);
  };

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
    const pose = this.playerBoatId ? this.interp.get(this.playerBoatId) : undefined;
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
  }

  // ---- terrain & wind field -------------------------------------------------

  // New lake geography: decode the height map (shared with the 3D view), start
  // the time-sliced terrain raster and lay out the towns.
  private syncMap(): void {
    const map = this.map;
    const field = TerrainField.fromGrid(map?.grid);
    if (field === this.terrain && map === this.mapRef) {
      return;
    }
    this.mapRef = map;
    if (field !== this.terrain) {
      this.raster?.dispose();
      this.raster = field ? new TerrainRaster(field, this.shadowDir.x, this.shadowDir.y) : null;
      this.terrain = field;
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
    this.drawWater(ctx, lake);
    this.drawLand(ctx, view);
    const map = this.map;
    if (map) {
      drawWaterways(ctx, map.waterways ?? [], view);
    }
    drawTowns(ctx, this.towns, view);
    if (map) {
      drawLighthouses(ctx, map.landmarks ?? [], view);
    }
    // Wind blows over the islands too, so draw the particles on top of them.
    this.drawWindParticles(ctx, lake);

    if (this.boats.length) {
      const wakeNow = performance.now();
      this.updateWakeTrails(wakeNow);
      this.drawWakeTrails(ctx, lake, scale, wakeNow);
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
    const focus = this.playerFocus();
    this.weather2d.drawFogVeil(ctx, view, focus.x, focus.y, env);
    this.weather2d.drawTint(ctx, view, env);

    // 3. Lights, then everything the player must read or aim at — channel
    //    marks, health buoys, cannonballs, names — on top of the tint and fog
    //    so night and storms never hide them.
    this.weather2d.drawWindows(ctx, view, this.towns, env);
    if (map) {
      drawLighthouseLights(ctx, map.landmarks ?? [], view, env.lampsOn);
    }
    if (map) {
      drawChannelMarks(ctx, map.waterways ?? [], view);
    }
    this.drawBuoys(ctx, lake, scale);
    this.drawProjectiles(ctx, lake, scale);
    drawPortNames(ctx, this.towns, view);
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

  // Hull, rig and shadow of one boat (part of the lit world).
  private drawBoatBody(ctx: CanvasRenderingContext2D, boat: BoatState, lake: LakeRect, scale: number): void {
    const { x, y, headingDeg } = this.boatScreen(boat, lake);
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

    this.drawBoatShadow(ctx, x, y, scale, headingDeg, sunk || capsized);
    this.drawBoat(ctx, {
      key: boat.boatId,
      pos: { x, y },
      scale,
      headingDeg,
      windDirection: windDir,
      speed: boat.speed,
      main: helm ? helm.main : remote!.control,
      jib: helm ? helm.jib : remote!.control,
      rudder: helm ? helm.rudder : boat.rudder,
      isPlayer,
      mainState: isPlayer ? this.mainState : remote!.state,
      jibState: isPlayer ? this.jibState : remote!.state,
      heel: clamp(heelDeg / HEEL_FULL_SCALE_DEG, -1.2, 1.2),
      color: this.boatColor(boat.boatId),
      // Sunk hulls drop their sails like an anchored boat (no canvas, no way on).
      sailsDown: !!boat.anchored || sunk || capsized,
    });
  }

  // Badges, health bar and name: drawn after the night tint so they stay readable.
  private drawBoatOverlay(ctx: CanvasRenderingContext2D, boat: BoatState, lake: LakeRect, scale: number): void {
    const { x, y, headingDeg } = this.boatScreen(boat, lake);
    const isPlayer = this.playerBoatId === boat.boatId;
    const sunk = !!boat.sunk;
    const capsized = !!boat.capsized;
    if (boat.anchored && !sunk && !capsized) {
      this.drawAnchorBadge(ctx, x, y, scale, headingDeg);
    }
    this.drawHealthBar(ctx, x, y, scale, boat.health ?? 100, sunk);
    if (capsized && !sunk) {
      ctx.fillStyle = 'rgba(255, 209, 102, 0.95)';
      ctx.font = `${Math.max(9, 11 * scale)}px Segoe UI`;
      ctx.textAlign = 'center';
      ctx.fillText('WYWRÓCONA', x, y - 24 * scale);
      ctx.textAlign = 'left';
    }
    ctx.fillStyle = isPlayer ? '#ffe19a' : boat.bot ? 'rgba(255, 180, 180, 0.92)' : 'rgba(248, 251, 255, 0.92)';
    ctx.font = `${Math.max(10, 13 * scale)}px Segoe UI`;
    ctx.fillText(boat.name ?? boat.boatId, x + 14 * scale, y - 14 * scale);
  }

  private drawBoat(ctx: CanvasRenderingContext2D, spec: BoatDrawSpec): void {
    const { pos, scale, headingDeg, isPlayer, color, heel } = spec;
    const sailsDown = spec.sailsDown;
    ctx.save();
    ctx.translate(pos.x, pos.y);
    ctx.rotate((headingDeg * Math.PI) / 180);
    ctx.scale(scale, scale);

    if (isPlayer) {
      ctx.beginPath();
      ctx.arc(0, 0, 26, 0, Math.PI * 2);
      ctx.fillStyle = 'rgba(255, 209, 102, 0.12)';
      ctx.fill();
    }

    // Anchored / sunk / capsized boats sit with sails dropped: the hull just
    // weather-vanes in the wind without any canvas above the deck.
    const renderMain: SailControl = sailsDown ? { deploy: 0, sheet: 0, side: 0 } : spec.main;
    const renderJib: SailControl = sailsDown ? { deploy: 0, sheet: 0, side: 0 } : spec.jib;
    const renderMainState: SailVisualState = sailsDown ? 'luff' : spec.mainState;
    const renderJibState: SailVisualState = sailsDown ? 'down' : spec.jibState;
    const renderSpeed = sailsDown ? 0 : spec.speed;

    // Which side is leeward in the boat's local frame (+1 starboard / -1 port)
    // and which direction the wind is blowing TO in that same frame.
    const windAngleLocal = ((spec.windDirection - headingDeg) * Math.PI) / 180;
    const lateral = Math.sin(windAngleLocal);
    // Hysteresis (per boat) so the rig doesn't flip sides while running dead downwind.
    let leewardSign = this.leewardHysteresis.get(spec.key) ?? (lateral < 0 ? -1 : 1);
    if (lateral > 0.08) {
      leewardSign = 1;
    } else if (lateral < -0.08) {
      leewardSign = -1;
    }
    this.leewardHysteresis.set(spec.key, leewardSign);

    this.drawHull(ctx, isPlayer, color);
    this.drawCannons(ctx);
    this.drawRudder(ctx, sailsDown ? 0 : spec.rudder);

    // Wing-on-wing ("na motyla"): the jib carries a side it has been thrown to
    // with M and held by the whisker pole. It is winged (filling) when that side
    // is to windward, opposite the leeward main. On a gybe only the main swaps
    // sides, so the fixed-side jib ends up to leeward and just luffs until it is
    // re-winged. Other boats report no side, so they never goose-wing.
    const runZone = Math.cos(windAngleLocal) > Math.cos(BUTTERFLY_ARC);
    const jibDeployed = renderJib.deploy >= 0.05;
    const jibSide = renderJib.side;
    const butterfly = !sailsDown && jibDeployed && runZone && jibSide !== 0 && jibSide === -leewardSign;

    let jibToDraw = renderJib;
    let jibStateToDraw = renderJibState;
    if (butterfly) {
      // Winged to windward on the whisker pole, eased well out and filled.
      jibToDraw = { ...renderJib, sheet: 0.22, side: jibSide };
      jibStateToDraw = 'trim';
    } else if (!sailsDown && jibDeployed && runZone) {
      // Blanketed by the main on a run: luff on the leeward side, don't furl.
      jibToDraw = { ...renderJib, side: leewardSign };
      jibStateToDraw = 'luff';
    }

    // Heeled boats lean their rig to leeward; modelled with a small y-shear.
    ctx.save();
    const shear = clamp(heel, -1, 1) * 0.18;
    ctx.transform(1, 0, shear, 1, 0, 0);
    this.drawJibSail(ctx, jibToDraw, renderSpeed, leewardSign, jibStateToDraw, windAngleLocal, butterfly);
    this.drawMainSail(ctx, renderMain, renderSpeed, leewardSign, renderMainState, windAngleLocal);
    this.drawMast(ctx);
    ctx.restore();

    // Colourful identity flag at the masthead (drawn unsheared, in boat frame).
    this.drawFlag(ctx, windAngleLocal, color.flag);

    ctx.restore();
  }

  private drawAnchorBadge(ctx: CanvasRenderingContext2D, x: number, y: number, scale: number, headingDeg: number): void {
    // Anchor glyph dropped at the bow (boats weather-vane bow-into-wind at anchor).
    const rad = (headingDeg * Math.PI) / 180;
    const bow = 20 * scale;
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

  private drawCannons(ctx: CanvasRenderingContext2D): void {
    // Two guns per broadside (port and starboard); no bow/stern chasers.
    ctx.fillStyle = '#241606';
    for (const [gx, gy] of [[4, -5], [-6, -5], [4, 5], [-6, 5]]) {
      ctx.beginPath();
      ctx.arc(gx, gy, 1.1, 0, Math.PI * 2);
      ctx.fill();
    }
  }

  private drawHealthBar(ctx: CanvasRenderingContext2D, x: number, y: number, scale: number, health: number, sunk: boolean): void {
    // Painted in screen space (no rotation) above the hull.
    if (health >= 100 && !sunk) {
      return;
    }
    const w = 26 * scale;
    const h = 4 * scale;
    const bx = x - w / 2;
    const by = y - 30 * scale;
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

      // Glow halo to flag the health pickup.
      ctx.beginPath();
      ctx.arc(x, y, r * 2.4, 0, Math.PI * 2);
      ctx.fillStyle = `rgba(64, 224, 132, ${0.16 * pulse})`;
      ctx.fill();

      // Buoy body.
      const body = ctx.createRadialGradient(x - r * 0.3, y - r * 0.3, r * 0.2, x, y, r);
      body.addColorStop(0, '#7bf7a8');
      body.addColorStop(1, '#1f9d52');
      ctx.beginPath();
      ctx.arc(x, y, r, 0, Math.PI * 2);
      ctx.fillStyle = body;
      ctx.fill();
      ctx.strokeStyle = 'rgba(8, 40, 22, 0.85)';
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
    const flagHue = hash % 360;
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
      const moving = !boat.sunk && !boat.anchored && (boat.speed ?? 0) >= WAKE_MIN_SPEED;
      if (moving) {
        if (!trail) {
          trail = [];
          this.wakeTrails.set(boat.boatId, trail);
        }
        const head = trail[trail.length - 1];
        if (head && Math.hypot(bx - head.x, by - head.y) > TELEPORT_SNAP_DIST) {
          // Teleport (lake change / respawn): drop the old path and start fresh.
          trail.length = 0;
        }
        const tail = trail[trail.length - 1];
        if (!tail || Math.hypot(bx - tail.x, by - tail.y) >= WAKE_SPACING) {
          trail.push({ x: bx, y: by, born: now });
          if (trail.length > WAKE_MAX_POINTS) {
            trail.shift();
          }
        }
      }
      // Age points out by time regardless of speed, so a stopped or slowing boat's
      // wake keeps fading evenly instead of freezing or snapping away.
      if (trail) {
        while (trail.length && now - trail[0].born > WAKE_LIFETIME_MS) {
          trail.shift();
        }
        if (!trail.length) {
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

  // Fading, widening foam trail astern of each boat.
  private drawWakeTrails(ctx: CanvasRenderingContext2D, lake: LakeRect, scale: number, now: number): void {
    if (!this.wakeTrails.size) {
      return;
    }
    ctx.save();
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';
    for (const trail of this.wakeTrails.values()) {
      const n = trail.length;
      if (n < 2) {
        continue;
      }
      for (let i = 1; i < n; i++) {
        const p = trail[i];
        const age = Math.min(1, (now - p.born) / WAKE_LIFETIME_MS); // 0 = fresh, 1 = gone
        const fade = 1 - age; // linear in time => even fade as the foam dissipates
        // Fresh foam at the stern is bright + narrow; it spreads and fades with age.
        ctx.strokeStyle = `rgba(214, 236, 255, ${0.42 * fade})`;
        ctx.lineWidth = (2 + 13 * age) * scale;
        ctx.beginPath();
        ctx.moveTo(this.mapWorldX(trail[i - 1].x, lake), this.mapWorldY(trail[i - 1].y, lake));
        ctx.lineTo(this.mapWorldX(p.x, lake), this.mapWorldY(p.y, lake));
        ctx.stroke();
      }
    }
    ctx.restore();
  }

  private drawMast(ctx: CanvasRenderingContext2D): void {
    // Maszt: wyrazny pierscien na wysokosci masztu (zgadza sie z mast.x w drawMainSail).
    ctx.fillStyle = '#3a2a12';
    ctx.strokeStyle = '#1a1208';
    ctx.lineWidth = 0.5;
    ctx.beginPath();
    ctx.arc(5, 0, 2.2, 0, Math.PI * 2);
    ctx.fill();
    ctx.stroke();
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
  // so a zoomed-in view never scales the whole lake image).
  private drawTerrainLayer(ctx: CanvasRenderingContext2D, v: WorldView2D, layer: 'water' | 'land'): void {
    const r = this.raster;
    if (!r) {
      return;
    }
    const t = r.pxPerUnit;
    const rw = r.pixelWidth / t;
    const rh = r.pixelHeight / t;
    const x0 = Math.max(0, -v.ox / v.ppu);
    const y0 = Math.max(0, -v.oy / v.ppu);
    const x1 = Math.min(rw, (v.width - v.ox) / v.ppu);
    const y1 = Math.min(rh, (v.height - v.oy) / v.ppu);
    if (!(x1 > x0 && y1 > y0)) {
      return;
    }
    ctx.drawImage(
      layer === 'water' ? r.water : r.land,
      x0 * t,
      y0 * t,
      (x1 - x0) * t,
      (y1 - y0) * t,
      v.ox + x0 * v.ppu,
      v.oy + y0 * v.ppu,
      (x1 - x0) * v.ppu,
      (y1 - y0) * v.ppu,
    );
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

  // Soft cast shadow under a hull, offset toward the scene light direction.
  private drawBoatShadow(ctx: CanvasRenderingContext2D, x: number, y: number, scale: number, headingDeg: number, sunk: boolean): void {
    const off = 7 * scale;
    ctx.save();
    ctx.translate(x + this.shadowDir.x * off, y + this.shadowDir.y * off);
    ctx.rotate((headingDeg * Math.PI) / 180);
    ctx.scale(scale, scale);
    const grad = ctx.createRadialGradient(0, 0, 2, 0, 0, 24);
    const base = sunk ? 0.16 : 0.3;
    grad.addColorStop(0, `rgba(3, 12, 22, ${base})`);
    grad.addColorStop(1, 'rgba(3, 12, 22, 0)');
    ctx.fillStyle = grad;
    ctx.beginPath();
    ctx.ellipse(0, 0, 23, 10, 0, 0, Math.PI * 2);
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

  private drawHull(ctx: CanvasRenderingContext2D, isPlayer: boolean, color: BoatColor): void {
    const deck = ctx.createLinearGradient(0, -8, 0, 8);
    deck.addColorStop(0, color.light);
    deck.addColorStop(0.5, color.light);
    deck.addColorStop(1, color.dark);
    ctx.save();
    ctx.fillStyle = deck;
    ctx.strokeStyle = color.edge;
    ctx.lineWidth = 1.4;
    ctx.beginPath();
    ctx.moveTo(20, 0);
    ctx.quadraticCurveTo(10, -8, -10, -7);
    ctx.quadraticCurveTo(-16, -6, -17, 0);
    ctx.quadraticCurveTo(-16, 6, -10, 7);
    ctx.quadraticCurveTo(10, 8, 20, 0);
    ctx.closePath();
    ctx.fill();
    ctx.stroke();

    // Wooden planking: subtle fore-aft lines clipped to the hull.
    ctx.clip();
    ctx.strokeStyle = 'rgba(74, 48, 20, 0.22)';
    ctx.lineWidth = 0.5;
    for (const off of [-4, -1.5, 1.5, 4]) {
      ctx.beginPath();
      ctx.moveTo(19, off * 0.2);
      ctx.quadraticCurveTo(-2, off, -16, off * 0.6);
      ctx.stroke();
    }
    ctx.restore();

    // Cockpit, a darker wooden well.
    ctx.fillStyle = 'rgba(58, 38, 16, 0.55)';
    ctx.strokeStyle = 'rgba(36, 23, 10, 0.6)';
    ctx.lineWidth = 0.6;
    ctx.beginPath();
    ctx.ellipse(-7, 0, 4.5, 3.2, 0, 0, Math.PI * 2);
    ctx.fill();
    ctx.stroke();

    if (isPlayer) {
      // A small white bow marker so the player can always pick out their boat.
      ctx.fillStyle = 'rgba(255, 255, 255, 0.9)';
      ctx.beginPath();
      ctx.arc(15, 0, 1.8, 0, Math.PI * 2);
      ctx.fill();
    }
  }

  private drawFlag(ctx: CanvasRenderingContext2D, windAngleLocal: number, flag: string): void {
    // Colourful burgee at the masthead, streaming downwind for boat identity.
    const mx = 5;
    const my = 0;
    const len = 8;
    const wob = Math.sin(this.phase * 3) * 0.2;
    const ang = windAngleLocal + wob;
    const dx = Math.cos(ang);
    const dy = Math.sin(ang);
    const px = Math.cos(ang + Math.PI / 2);
    const py = Math.sin(ang + Math.PI / 2);
    const w = 2.8;

    ctx.beginPath();
    ctx.moveTo(mx + px * w * 0.5, my + py * w * 0.5);
    ctx.quadraticCurveTo(
      mx + dx * len * 0.5 + px * (w * 0.5 + wob * 2.5),
      my + dy * len * 0.5 + py * (w * 0.5 + wob * 2.5),
      mx + dx * len,
      my + dy * len,
    );
    ctx.lineTo(mx - px * w * 0.5, my - py * w * 0.5);
    ctx.closePath();
    ctx.fillStyle = flag;
    ctx.fill();
    ctx.strokeStyle = 'rgba(0, 0, 0, 0.3)';
    ctx.lineWidth = 0.35;
    ctx.stroke();

    // Masthead cap.
    ctx.beginPath();
    ctx.arc(mx, my, 1.0, 0, Math.PI * 2);
    ctx.fillStyle = '#2a1c0c';
    ctx.fill();
  }

  private drawMainSail(
    ctx: CanvasRenderingContext2D,
    sail: SailControl,
    speed: number,
    leewardSign: number,
    state: SailVisualState,
    windAngleLocal: number,
  ): void {
    const deploy = clamp(sail.deploy, 0, 1);
    if (deploy < 0.05 || state === 'down') {
      return;
    }
    // Maszt w przednim trzecim kadlubie (kadlub: bow=+20, stern=-17, srodek=+1.5).
    const mast: Point = { x: 5, y: 0 };
    // Bom musi zmiescic sie w kadlubie: od masztu do rufy mamy 22 jednostki,
    // wiec maksymalny foot = ~19 dla pelnego wzniesienia.
    const footLen = 5 + 14 * deploy;

    if (state === 'luff') {
      // Luffing: the sail has no wind pressure and streams downwind, aligning
      // with the wind line, confined to the aft arc so it never pokes ahead of the mast.
      const trail = this.luffTrailAngle(windAngleLocal);
      const clew: Point = {
        x: mast.x + Math.cos(trail) * footLen,
        y: mast.y + Math.sin(trail) * footLen,
      };
      this.drawBoom(ctx, mast, clew);
      this.drawLuffingSail(ctx, mast, clew, deploy, 7, 'rgba(255, 255, 255, 0.97)', 'rgba(255, 255, 255, 0.97)');
      return;
    }

    // Eased sheet => boom swings wide to leeward; sheeted in => boom near centreline.
    const boomAngle = 0.12 + (1 - sail.sheet) * 0.95;
    const clew: Point = {
      x: mast.x - Math.cos(boomAngle) * footLen,
      y: leewardSign * Math.sin(boomAngle) * footLen,
    };
    this.drawBoom(ctx, mast, clew);

    const stalled = state === 'stall';
    const fillPower = stalled ? 0.35 : clamp(sail.sheet, 0, 1);
    const belly = footLen * 0.22 * (0.4 + 0.6 * deploy) * (0.45 + 0.55 * fillPower);
    const flutter = stalled ? 0 : Math.sin(this.phase * 3 + speed * 2) * footLen * 0.03 * (1 - fillPower);
    const fill = stalled ? 'rgba(255, 232, 196, 0.97)' : '#ffffff';
    // Draft biased aft (bliziej clew / boom-tip).
    this.drawCamberedSail(ctx, mast, clew, belly + Math.abs(flutter), leewardSign, fill, fill, 0.62);
  }

  private drawJibSail(
    ctx: CanvasRenderingContext2D,
    sail: SailControl,
    speed: number,
    leewardSign: number,
    state: SailVisualState,
    windAngleLocal: number,
    goosewing: boolean = false,
  ): void {
    const deploy = clamp(sail.deploy, 0, 1);
    if (deploy < 0.02 || state === 'down') {
      return; // furled on the roller
    }

    // Hals (tack) tuz przy dziobie. Luff (cieciwa) tak dlugi by clew
    // sheeted-in wladowal sie tuz przy maszcie, a eased ladnie wyszedl
    // na trawers w okolicy reling.
    const tack: Point = { x: 15, y: 0 };
    const luffLen = 4 + 10 * deploy;

    // Forestay od dziobu do masztu (zawsze rysowany przy wystawionym foku).
    ctx.strokeStyle = 'rgba(40, 40, 40, 0.35)';
    ctx.lineWidth = 0.8;
    ctx.beginPath();
    ctx.moveTo(tack.x, tack.y);
    ctx.lineTo(5, 0);
    ctx.stroke();

    if (state === 'luff') {
      // Luffing jib streams downwind from the tack, aligned with the wind line.
      const trail = this.luffTrailAngle(windAngleLocal);
      const clew: Point = {
        x: tack.x + Math.cos(trail) * luffLen,
        y: tack.y + Math.sin(trail) * luffLen,
      };
      this.drawLuffingSail(ctx, tack, clew, deploy, 6, 'rgba(255, 255, 255, 0.95)', 'rgba(255, 255, 255, 0.95)');
      return;
    }

    const backwinded = state === 'back';
    const stalled = state === 'stall';
    // Draw the jib on the side it is actually sheeted (sail.side), so a
    // goose-winged (butterfly) jib appears on the opposite side to the main.
    const sideSign = sail.side !== 0 ? sail.side : leewardSign;
    const bellySign = backwinded ? -sideSign : sideSign;
    // Wybrany szot (sheet=1) => maly kat -> clew blisko osi lodki, sail plaski.
    // Wyluzowany (sheet=0) => szeroki kat -> clew wachluje na burte (do ~70 deg).
    const sheetAngle = 0.18 + (1 - sail.sheet) * 1.0;
    const clew: Point = {
      x: tack.x - Math.cos(sheetAngle) * luffLen,
      y: sideSign * Math.sin(sheetAngle) * luffLen,
    };

    const power = stalled ? 0.35 : clamp(sail.sheet, 0, 1);
    const belly = luffLen * 0.26 * (0.4 + 0.6 * deploy) * (0.4 + 0.6 * power);
    const flutter = stalled ? 0 : Math.cos(this.phase * 3.4 + speed * 2.4) * luffLen * 0.04 * (1 - power);
    const fill = backwinded ? 'rgba(255, 198, 198, 0.97)' : stalled ? 'rgba(255, 232, 196, 0.97)' : '#ffffff';

    if (goosewing) {
      // Whisker pole bracing the goose-winged jib out to windward (butterfly).
      ctx.strokeStyle = 'rgba(58, 42, 18, 0.95)';
      ctx.lineWidth = 1.3;
      ctx.beginPath();
      ctx.moveTo(5, 0);
      ctx.lineTo(clew.x, clew.y);
      ctx.stroke();
    }

    this.drawCamberedSail(ctx, tack, clew, belly + Math.abs(flutter), bellySign, fill, fill, 0.6);
  }

  private drawBoom(ctx: CanvasRenderingContext2D, mast: Point, clew: Point): void {
    ctx.strokeStyle = 'rgba(58, 42, 18, 0.9)';
    ctx.lineWidth = 1.4;
    ctx.beginPath();
    ctx.moveTo(mast.x, mast.y);
    ctx.lineTo(clew.x, clew.y);
    ctx.stroke();
  }

  // Renders a sail that has lost its trim: a wavy, fluttering ribbon with no
  // consistent belly side. Used for both luffing and dumped sheets.
  private drawLuffingSail(
    ctx: CanvasRenderingContext2D,
    a: Point,
    b: Point,
    deploy: number,
    waves: number,
    fill: string,
    stroke: string,
  ): void {
    const dx = b.x - a.x;
    const dy = b.y - a.y;
    const len = Math.hypot(dx, dy);
    if (len < 0.5) {
      return;
    }
    const px = -dy / len;
    const py = dx / len;

    const amplitude = len * 0.18 * deploy;
    const segments = 24;
    const speedPhase = this.phase * 7;

    // Front edge out, back edge returning: one closed ribbon path.
    ctx.beginPath();
    for (let i = 0; i <= segments; i++) {
      const t = i / segments;
      const taper = Math.sin(t * Math.PI); // flutter tapers to zero at both attachments
      const w1 = Math.sin(t * Math.PI * waves + speedPhase) * amplitude * taper;
      const x = a.x + dx * t + px * w1;
      const y = a.y + dy * t + py * w1;
      if (i === 0) {
        ctx.moveTo(x, y);
      } else {
        ctx.lineTo(x, y);
      }
    }
    for (let i = segments; i >= 0; i--) {
      const t = i / segments;
      const taper = Math.sin(t * Math.PI);
      const w2 = Math.cos(t * Math.PI * waves * 0.85 + speedPhase + 1.7) * amplitude * 0.55 * taper;
      ctx.lineTo(a.x + dx * t - px * w2, a.y + dy * t - py * w2);
    }
    ctx.closePath();

    ctx.fillStyle = fill;
    ctx.fill();
    ctx.strokeStyle = stroke;
    ctx.lineWidth = 0.6;
    ctx.stroke();
  }

  // Direction (local frame) a luffing sail should trail so it lines up with the
  // wind. windAngleLocal points the way the wind blows TO; the sail streams that
  // way, but is confined to the aft arc (dead-astern +/- SPREAD) so it can never
  // point ahead of its attachment and poke past the bow.
  private luffTrailAngle(windAngleLocal: number): number {
    const SPREAD = (60 * Math.PI) / 180;
    const aft = Math.PI; // dead astern in the local frame
    let d = windAngleLocal - aft;
    while (d > Math.PI) d -= 2 * Math.PI;
    while (d < -Math.PI) d += 2 * Math.PI;
    d = Math.max(-SPREAD, Math.min(SPREAD, d));
    const wobble = Math.sin(this.phase * 1.4) * 0.06;
    return aft + d + wobble;
  }

  // Draws a sail as a thin cambered crescent (an airfoil seen from above)
  // bulging toward the requested leeward side between two attachment points.
  // draftPosition (0..1) shifts the peak of the bulge along the chord; 0.5 =
  // centre, 0.6 = biased aft toward the clew (most depth near the boom).
  private drawCamberedSail(
    ctx: CanvasRenderingContext2D,
    a: Point,
    b: Point,
    belly: number,
    leewardSign: number,
    fill: string,
    stroke: string,
    draftPosition: number = 0.5,
  ): void {
    const dx = b.x - a.x;
    const dy = b.y - a.y;
    const len = Math.hypot(dx, dy) || 1;

    // Perpendicular to the chord, flipped so the belly bulges to leeward.
    let px = -dy / len;
    let py = dx / len;
    if ((py >= 0 ? 1 : -1) !== leewardSign) {
      px = -px;
      py = -py;
    }

    const peak = clamp(draftPosition, 0.15, 0.85);
    const sigma = 0.22;
    const outerAmp = Math.abs(belly);
    const innerAmp = outerAmp * 0.5;
    const segments = 16;
    const innerSigma = sigma * 1.15;

    // A stable cambered ribbon sampled along the chord (avoids bezier
    // self-intersections that could throw the belly ahead of the bow).
    ctx.beginPath();
    for (let i = 0; i <= segments; i++) {
      const t = i / segments;
      const g = Math.exp(-Math.pow(t - peak, 2) / (2 * sigma * sigma));
      const x = a.x + dx * t + px * outerAmp * g;
      const y = a.y + dy * t + py * outerAmp * g;
      if (i === 0) {
        ctx.moveTo(x, y);
      } else {
        ctx.lineTo(x, y);
      }
    }
    for (let i = segments; i >= 0; i--) {
      const t = i / segments;
      const gInner = Math.exp(-Math.pow(t - (peak - 0.03), 2) / (2 * innerSigma * innerSigma));
      ctx.lineTo(a.x + dx * t + px * innerAmp * gInner, a.y + dy * t + py * innerAmp * gInner);
    }
    ctx.closePath();

    ctx.fillStyle = fill;
    ctx.fill();
    ctx.strokeStyle = stroke;
    ctx.lineWidth = 0.6;
    ctx.stroke();
  }

  private drawRudder(ctx: CanvasRenderingContext2D, rudder: number): void {
    // Klawisz A (rudder < 0) wychyla pioro na bakburte (port, -y w lokalnej
    // ramie lodki), dzieki czemu lodka skreca w lewo. Klawisz D - analogicznie
    // w prawo. Stad odwrocony znak: blade angle = -rudder.
    const angle = -rudder * 0.85;
    ctx.save();
    ctx.translate(-17, 0);
    ctx.rotate(angle);
    ctx.strokeStyle = '#241803';
    ctx.lineWidth = 2.2;
    ctx.lineCap = 'round';
    ctx.beginPath();
    ctx.moveTo(0, 0);
    ctx.lineTo(-8, 0);
    ctx.stroke();
    ctx.restore();
  }

  private clipLake(ctx: CanvasRenderingContext2D, lake: LakeRect): void {
    roundRectPath(ctx, lake.x, lake.y, lake.width, lake.height, lake.radius);
    ctx.clip();
  }
}
