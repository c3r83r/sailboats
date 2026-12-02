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
import * as THREE from 'three';
import {
  BoatState,
  Buoy,
  GraphicsQuality,
  HelmControlState,
  Island,
  LightningStrike,
  Mark,
  Port,
  Projectile,
  Season,
  WaveSystem,
  WeatherState,
  WorldMap,
} from '../../../../store/simulation/simulation.models';
import { visibleMarks } from '../../marks/player-marks';
import { BoatInterpolator, BoatPose } from '../../render/boat-interpolator';
import { BoatModelFactory, BoatVisual, RigParams, createRigParams } from '../../render/scene3d/boat-model-factory';
import { VESSEL_FRAMING, vesselWorldLength } from '../../render/scene3d/boat-visual';
import { vesselOf } from '../../vessels/vessel-catalog';
import { BuoyLayer } from '../../render/scene3d/buoy-layer';
import { CrewFigures, pickBoat } from '../../render/scene3d/crew-figures';
import { TapDetector } from '../../crew/crew';
import { ChaseCamera, CULL_DISTANCE } from '../../render/scene3d/chase-camera';
import { CompassOverlay, viewHeadingDeg } from '../../render/scene3d/compass-overlay';
import { LakeShore } from '../../render/scene3d/lake-shore';
import { LocalsLayer } from '../../render/scene3d/locals-layer';
import { LabelInfo, NameLabels } from '../../render/scene3d/name-labels';
import { MarkLayer } from '../../render/scene3d/mark-layer';
import { ProjectileLayer } from '../../render/scene3d/projectile-layer';
import { FrameContext, SceneModule, VIEW_RADIUS } from '../../render/scene3d/scene-types';
import { SkyDome } from '../../render/scene3d/sky-dome';
import { disposeObjectTree } from '../../render/scene3d/three-dispose';
import { WakeEffect } from '../../render/scene3d/wake-effect';
import { WaterSurface } from '../../render/scene3d/water-surface';
import { SHOAL_GAIN, WaveField } from '../../render/scene3d/wave-field';
import { WindStreaks } from '../../render/scene3d/wind-streaks';
import { WorldLayer } from '../../render/scene3d/world-layer';
import { QualityProfile, qualityProfile } from '../../render/scene3d/quality';
import { RenderPipeline } from '../../render/scene3d/render-pipeline';
import { setAlbedoCorrection } from '../../render/scene3d/pbr-albedo';
import { CloudLayer } from '../../render/scene3d/cloud-layer';
import { LightningLayer } from '../../render/scene3d/lightning-layer';
import { RainLayer } from '../../render/scene3d/rain-layer';
import { IceSurface } from '../../render/scene3d/ice-surface';
import { SnowLayer } from '../../render/scene3d/snow-layer';
import { BirdLayer } from '../../render/scene3d/bird-layer';
import {
  SailVisualState,
  ThrottledErrorLog,
  deriveRemoteSail,
  devicePixelRatio,
  isEditableTarget,
  windGust,
} from '../../render/sim-render-utils';
import { RAD2DEG, clamp01, deg2rad, pointOfSailBeta, smoothingFactor } from '../../shared/sim-math';
import { boomSide } from '../../helm/helm-model';
import { LightningTracker, computeEnvironment, createEnvironment, weatherAge } from '../../render/weather-visuals';
import { applyNightSky } from '../../render/night-sky';

const MAX_FRAME_DT = 0.05; // s — clamp after a hidden tab / long frame

/** Upper bound on drawing-buffer pixels on hi-DPI screens (never below 1x). */

const FLASH_DECAY = 0.12; // s — lightning flash fade

const HEEL_EASE_RATE = 9.75; // 1/s — the old 0.15-per-frame easing at 60 fps
const CAPSIZE_HEEL_DEG = 82; // a capsized hull lies almost flat
const SINK_RATE = 0.9; // 1/s — how fast a sunk boat settles
const SINK_DEPTH = 1.1; // world units the hull settles below the surface
const SINK_PITCH = 0.35; // rad, bow-up as the stern goes first
const SINK_ROLL = 0.45; // rad of extra list while sinking
const METRES_PER_UNIT = 5; // server jump heights are in metres; 1 world unit ~ 5 m
/** Camera turn per pixel of a left-button drag (rad): a drag across ~800 px swings it half way round. */
const DRAG_RAD_PER_PX = 0.004;
const PLACE_LABEL_Y = 0.55; // lagoon name above the water
const JUMP_EASE_RATE = 12; // 1/s — smooths the jump height / pitch between snapshots
const CANNON_RELOAD_S = 2.0; // matches server FIRE_COOLDOWN_MS
const CANNON_MAX_ELEV = 0.22; // rad the muzzles lift mid-reload
const CANNON_EASE_RATE = 10; // 1/s
/** The yacht's hull length in world units: the wake is sized relative to it. */
const SLOOP_WORLD_LENGTH = vesselWorldLength('sloop');
/** Lakes wider than a LARGE one (280) get harbour bearings on the compass. */
const COMPASS_HARBOURS_FROM_WIDTH = 300;
const NO_PORTS: readonly Port[] = [];

const X_AXIS = new THREE.Vector3(1, 0, 0);
const Y_AXIS = new THREE.Vector3(0, 1, 0);
const Z_AXIS = new THREE.Vector3(0, 0, 1);

/**
 * WebGL (Three.js) "3D" view of the same server-authoritative simulation that
 * the flat {@code WaterCanvasComponent} renders in 2D. It consumes the identical
 * inputs and reads the live boat list every frame — purely a second way to look
 * at the world. Boats have a standing mast, heel with the server's {@code heel},
 * lie flat when {@code capsized} and settle under water when {@code sunk}.
 *
 * The component only owns the lifecycle, input and per-frame orchestration; the
 * scene itself is built from modules in {@code render/scene3d/}. Per-frame
 * modules (sky + lights, water, wind, the lake's geography from `map` — later
 * clouds, rain, lightning) all implement {@link SceneModule} and are driven
 * through one list; everything is lit by the SkyDome's lights, so weather and
 * time of day will reach terrain and towns through them.
 *
 * The render loop and all DOM listeners run outside the Angular zone, so frames
 * never trigger change detection.
 */
@Component({
  selector: 'app-scene-3d',
  standalone: true,
  template: `
    <div #host class="scene-host" [class.fill]="fill">
      <div #fallback class="webgl-fallback" hidden>
        Widok 3D jest niedostępny w tej przeglądarce (brak obsługi WebGL). Wracam do widoku 2D…
      </div>
    </div>
  `,
  styles: [
    `
    .scene-host {
      position: relative;
      width: 100%;
      max-width: calc(82vh * 1.78);
      aspect-ratio: 16 / 9;
      margin: 0 auto;
      border-radius: 18px;
      overflow: hidden;
      box-shadow: 0 18px 40px rgba(0, 0, 0, 0.28);
    }
    .scene-host.fill {
      max-width: none;
      aspect-ratio: auto;
      height: 100%;
      margin: 0;
      border-radius: 0;
      box-shadow: none;
    }
    .webgl-fallback {
      position: absolute;
      inset: 0;
      display: flex;
      align-items: center;
      justify-content: center;
      padding: 24px;
      text-align: center;
      color: #d8f4ff;
      background: #0a1e2b;
      font-weight: 600;
    }
    .webgl-fallback[hidden] {
      display: none;
    }
    `,
  ],
})
export class Scene3dComponent implements AfterViewInit, OnChanges, OnDestroy {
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
  @Input() worldWidth = 28;
  @Input() worldHeight = 15.75;
  @Input() windDirection = 90;
  @Input() windStrength = 5;
  @Input() fill = false;
  /** False while overlays/forms are open: the view ignores the keyboard entirely. */
  @Input() keyboardEnabled = true;
  /** Lake geography (height map, ports, waterways, landmarks); sent once per lake. */
  @Input() map: WorldMap | null = null;
  /** Weather (~1 Hz): time of day, clouds, rain, fog, sea state. */
  @Input() weather: WeatherState | null = null;
  /** Client time (ms) the weather arrived, to extrapolate cloud drift. */
  @Input() weatherReceivedAt = 0;
  /** The lake's waves as the server simulates them (null = an older server: the local sea). */
  @Input() sea: WaveSystem[] | null = null;
  /** Latest lightning strikes (new ids flash). */
  @Input() lightning: LightningStrike[] = [];
  /** Detail level (pixel ratio, clouds, rain). */
  @Input() quality: GraphicsQuality = 'high';
  /** Player marks: everyone's shared ones and the player's own private ones (dropped with B / Shift+B). */
  @Input() sharedMarks: Mark[] = [];
  @Input() myMarks: Mark[] = [];
  /** Season of the lake: in winter it is frozen (ice, snow, ice craft). */
  @Input() season: Season = 'summer';
  /** The boat the camera follows when not our own: the one we ride as crew. */
  @Input() focusBoatId: string | null = null;
  /** The boat under the pointer changed (null = none); a click (not a camera drag) on one. */
  @Output() readonly boatHover = new EventEmitter<string | null>();
  @Output() readonly boatClick = new EventEmitter<string>();
  /** Emitted (asynchronously) when a WebGL context can't be created. */
  @Output() readonly webglUnavailable = new EventEmitter<void>();
  /** Emitted (with 'low') when the chosen quality can't run here (no WebGL2, shader error). */
  @Output() readonly qualityFallback = new EventEmitter<GraphicsQuality>();

  @ViewChild('host') hostRef?: ElementRef<HTMLDivElement>;
  @ViewChild('fallback') fallbackRef?: ElementRef<HTMLDivElement>;

  private readonly zone = inject(NgZone);

  private renderer?: THREE.WebGLRenderer;
  private scene?: THREE.Scene;
  private chase?: ChaseCamera;
  private resizeObserver?: ResizeObserver;
  private frameId: number | null = null;
  private destroyed = false;
  private readonly clock = new THREE.Clock();
  private lastTime = 0;
  private lastDpr = 0;
  /** Canvas height in CSS px (on-screen size of the name labels). */
  private viewHeight = 0;
  private readonly frameErrors = new ThrottledErrorLog('scene-3d');

  // Scene modules.
  private readonly waves = new WaveField();
  private ambient: SceneModule[] = [];
  private wake?: WakeEffect;
  private boatFactory?: BoatModelFactory;
  private crewFigures?: CrewFigures;
  /** The towns' windsurfers and kiters (scenery, on the boats' own models). */
  private locals?: LocalsLayer;
  private labels?: NameLabels;
  private water?: WaterSurface;
  /** The frozen lake's ice sheet (winter only). */
  private ice?: IceSurface;
  private world?: WorldLayer;
  private shore?: LakeShore;
  private buoyLayer?: BuoyLayer;
  private markLayer?: MarkLayer;
  /** Every mark the player sees (shared first, private on top). */
  private marks: Mark[] = [];
  private projectileLayer?: ProjectileLayer;
  private compass?: CompassOverlay;
  /** Scratch: the camera's view direction (the compass is centred on it). */
  private readonly viewDir = new THREE.Vector3();
  private sky?: SkyDome;
  private pipeline?: RenderPipeline;
  /** Quality actually in use (may be lower than requested after a fallback). */
  private profile: QualityProfile = qualityProfile('low');
  private shaderFailed = false;

  private readonly frame: FrameContext = {
    t: 0,
    dt: 0,
    focusX: 0,
    focusY: 0,
    windDirection: 90,
    windStrength: 5,
    waves: this.waves,
    env: createEnvironment(),
    weather: null,
    cloudAge: 0,
    newStrikes: [],
    quality: 'high',
    worldWidth: 28,
    camera: new THREE.PerspectiveCamera(), // replaced by the chase camera on init
  };
  private readonly lightningTracker = new LightningTracker();

  private readonly interp = new BoatInterpolator();
  /** The side each boat's boom was out on last frame (hysteresis dead downwind). */
  private readonly booms = new Map<string, number>();
  private readonly boatVisuals = new Map<string, BoatVisual>();
  private readonly seenBoats = new Set<string>();
  /** The player's hull length relative to the yacht, and planing (sizes the wake). */
  private playerSize = 1;
  private playerPlaning = false;
  private playerAirborne = false;
  /** The player's smoothed jump height (world units): the camera rises part of the way. */
  private playerLift = 0;
  /** The player's aircraft: the height the camera follows it at (world units), null for anything that floats. */
  private playerAirY: number | null = null;
  private readonly qYaw = new THREE.Quaternion();
  private readonly qPitch = new THREE.Quaternion();
  private readonly qRoll = new THREE.Quaternion();
  private readonly vFocus = new THREE.Vector3();
  private readonly labelInfo: LabelInfo = { anchored: false, health: 100, sunk: false, capsized: false };
  private readonly rigParams: RigParams = createRigParams();

  // Camera keys: 9 / 0 or left/right orbit, up/down tilt, C back to the default view.
  private readonly onKeyDown = (e: KeyboardEvent): void => {
    const chase = this.chase;
    if (!chase || !this.keyboardEnabled || isEditableTarget(e.target) || e.ctrlKey || e.metaKey || e.altKey) {
      return;
    }
    switch (e.key) {
      case '9': case 'ArrowLeft': chase.orbitDir = -1; break;
      case '0': case 'ArrowRight': chase.orbitDir = 1; break;
      case 'ArrowUp': chase.pitchDir = 1; break;
      case 'ArrowDown': chase.pitchDir = -1; break;
      case 'c': case 'C': chase.resetView(); return;
      default: return;
    }
    if (e.key.startsWith('Arrow')) {
      e.preventDefault();
    }
  };

  // Releases are always honoured (even from a text field) so a key can't stick.
  private readonly onKeyUp = (e: KeyboardEvent): void => {
    const chase = this.chase;
    if (!chase) {
      return;
    }
    switch (e.key) {
      case '9': case 'ArrowLeft': if (chase.orbitDir === -1) chase.orbitDir = 0; break;
      case '0': case 'ArrowRight': if (chase.orbitDir === 1) chase.orbitDir = 0; break;
      case 'ArrowUp': if (chase.pitchDir === 1) chase.pitchDir = 0; break;
      case 'ArrowDown': if (chase.pitchDir === -1) chase.pitchDir = 0; break;
    }
  };

  // Alt-tab / click outside while holding a key: the keyup never arrives.
  private readonly onBlur = (): void => {
    this.chase?.stopInput();
  };

  // Mouse wheel zooms the chase camera in/out.
  private readonly onWheel = (e: WheelEvent): void => {
    e.preventDefault();
    this.chase?.zoom(e.deltaY);
  };

  // Left-button drag (or a finger) orbits and tilts the chase camera.
  private drag: { id: number; x: number; y: number } | null = null;

  // A short, still press is a click on a boat (asks to board it), not a drag.
  private readonly tap = new TapDetector();
  private readonly raycaster = new THREE.Raycaster();
  private readonly pointerNdc = new THREE.Vector2();
  private hoverId: string | null = null;
  private hoverAt = 0;

  private readonly onPointerDown = (e: PointerEvent): void => {
    if (e.button !== 0 || !this.chase || this.drag) {
      return;
    }
    this.tap.down(e.clientX, e.clientY, performance.now());
    this.drag = { id: e.pointerId, x: e.clientX, y: e.clientY };
    const canvas = this.renderer?.domElement;
    if (canvas) {
      canvas.setPointerCapture?.(e.pointerId);
      canvas.style.cursor = 'grabbing';
    }
    e.preventDefault();
  };

  private readonly onPointerMove = (e: PointerEvent): void => {
    const drag = this.drag;
    if (!drag) {
      // Pointer over the lake: tell which boat is under it (a few times a second).
      if (performance.now() - this.hoverAt > 80) {
        this.hoverAt = performance.now();
        this.setHover(this.boatUnder(e.clientX, e.clientY));
      }
      return;
    }
    if (e.pointerId !== drag.id) {
      return;
    }
    this.tap.move(e.clientX, e.clientY);
    const dx = e.clientX - drag.x;
    const dy = e.clientY - drag.y;
    drag.x = e.clientX;
    drag.y = e.clientY;
    this.chase?.drag(dx * DRAG_RAD_PER_PX, dy * DRAG_RAD_PER_PX);
  };

  private readonly onPointerUp = (e: PointerEvent): void => {
    if (!this.drag || e.pointerId !== this.drag.id) {
      return;
    }
    this.drag = null;
    const canvas = this.renderer?.domElement;
    if (canvas) {
      if (canvas.hasPointerCapture?.(e.pointerId)) {
        canvas.releasePointerCapture(e.pointerId);
      }
      canvas.style.cursor = this.hoverId ? 'pointer' : 'grab';
    }
    if (this.tap.up(e.clientX, e.clientY, performance.now()) && e.type === 'pointerup') {
      const id = this.boatUnder(e.clientX, e.clientY);
      if (id) {
        this.zone.run(() => this.boatClick.emit(id));
      }
    }
  };

  private readonly onPointerLeave = (): void => {
    if (!this.drag) {
      this.setHover(null);
    }
  };

  // Another player's boat under the pointer (hull and rig), not ours or the one we ride.
  private boatUnder(clientX: number, clientY: number): string | null {
    const canvas = this.renderer?.domElement;
    if (!canvas || !this.chase) {
      return null;
    }
    const rect = canvas.getBoundingClientRect();
    if (!rect.width || !rect.height) {
      return null;
    }
    this.pointerNdc.set(((clientX - rect.left) / rect.width) * 2 - 1, -((clientY - rect.top) / rect.height) * 2 + 1);
    this.raycaster.setFromCamera(this.pointerNdc, this.chase.camera);
    return pickBoat(this.raycaster.ray, this.boatVisuals, [this.playerBoatId, this.focusBoatId]);
  }

  private setHover(id: string | null): void {
    if (id === this.hoverId) {
      return;
    }
    this.hoverId = id;
    const canvas = this.renderer?.domElement;
    if (canvas && !this.drag) {
      canvas.style.cursor = id ? 'pointer' : 'grab';
    }
    this.zone.run(() => this.boatHover.emit(id));
  }

  // Terrain height under a point (keeps the chase camera out of the hills).
  private readonly groundAt = (x: number, z: number): number | null => this.world?.groundY(x, z) ?? null;

  private readonly loop = (): void => {
    if (this.destroyed) {
      return;
    }
    // Schedule first, so one bad frame can't stop the render loop for good.
    this.frameId = requestAnimationFrame(this.loop);
    try {
      this.update();
    } catch (err) {
      this.frameErrors.report(err);
    }
  };

  ngOnChanges(changes: SimpleChanges): void {
    if (changes['quality'] && !changes['quality'].firstChange) {
      this.applyQuality(this.quality);
    }
    if (changes['keyboardEnabled'] && !this.keyboardEnabled) {
      this.chase?.stopInput();
    }
    if (changes['sharedMarks'] || changes['myMarks']) {
      this.marks = visibleMarks(this.sharedMarks ?? [], this.myMarks ?? []);
    }
  }

  ngAfterViewInit(): void {
    const host = this.hostRef?.nativeElement;
    if (!host) {
      return;
    }

    let renderer: THREE.WebGLRenderer;
    try {
      renderer = new THREE.WebGLRenderer({ antialias: true });
    } catch (err) {
      console.error('[scene-3d] WebGL is unavailable', err);
      this.showFallback();
      // Emit after the current change-detection pass (the parent switches views).
      this.zone.run(() => setTimeout(() => this.webglUnavailable.emit(), 0));
      return;
    }
    renderer.shadowMap.enabled = false;
    // A shader that fails to compile (old GPU / driver) drops the view to low.
    renderer.debug.onShaderError = (gl, program, vs, fs) => {
      console.error('[scene-3d] shader compile error', gl.getProgramInfoLog(program), gl.getShaderInfoLog(vs), gl.getShaderInfoLog(fs));
      this.shaderFailed = true;
    };
    renderer.domElement.style.display = 'block';
    host.appendChild(renderer.domElement);
    this.renderer = renderer;

    const scene = new THREE.Scene();
    this.scene = scene;
    this.chase = new ChaseCamera();
    this.frame.camera = this.chase.camera;
    this.compass = new CompassOverlay(host);
    this.water = new WaterSurface(scene);
    this.ice = new IceSurface(scene);
    this.world = new WorldLayer(scene);
    // Every per-frame scene module; future weather (clouds, rain, lightning)
    // and towns-at-night plug in here.
    this.sky = new SkyDome(scene);
    this.sky.setRenderer(renderer);
    this.ambient = [
      this.sky,
      this.water,
      this.ice,
      new WindStreaks(scene),
      this.world,
      new CloudLayer(scene),
      new RainLayer(scene),
      new SnowLayer(scene),
      new LightningLayer(scene),
      new BirdLayer(scene, this.groundAt, this), // the lake's size: this view's worldWidth / worldHeight
    ];
    this.wake = new WakeEffect(scene);
    this.boatFactory = new BoatModelFactory();
    this.crewFigures = new CrewFigures();
    this.locals = new LocalsLayer(scene, this.boatFactory, this.groundAt);
    this.labels = new NameLabels(scene);
    this.shore = new LakeShore(scene);
    this.buoyLayer = new BuoyLayer(scene);
    this.markLayer = new MarkLayer(scene);
    this.projectileLayer = new ProjectileLayer(scene);
    this.pipeline = new RenderPipeline(renderer, scene, this.chase.camera);
    this.applyQuality(this.quality);

    this.zone.runOutsideAngular(() => {
      this.resizeObserver = new ResizeObserver(() => this.resize());
      this.resizeObserver.observe(host);
      window.addEventListener('keydown', this.onKeyDown);
      window.addEventListener('keyup', this.onKeyUp);
      window.addEventListener('blur', this.onBlur);
      renderer.domElement.addEventListener('wheel', this.onWheel, { passive: false });
      renderer.domElement.addEventListener('pointerdown', this.onPointerDown);
      renderer.domElement.addEventListener('pointermove', this.onPointerMove);
      renderer.domElement.addEventListener('pointerup', this.onPointerUp);
      renderer.domElement.addEventListener('pointercancel', this.onPointerUp);
      renderer.domElement.addEventListener('pointerleave', this.onPointerLeave);
      // Drags turn the camera, not the page; the cursor shows it can be grabbed.
      renderer.domElement.style.touchAction = 'none';
      renderer.domElement.style.cursor = 'grab';
      this.resize();
      this.clock.start();
      this.frameId = requestAnimationFrame(this.loop);
    });
  }

  ngOnDestroy(): void {
    this.destroyed = true;
    if (this.frameId !== null) {
      cancelAnimationFrame(this.frameId);
      this.frameId = null;
    }
    window.removeEventListener('keydown', this.onKeyDown);
    window.removeEventListener('keyup', this.onKeyUp);
    window.removeEventListener('blur', this.onBlur);
    this.renderer?.domElement.removeEventListener('wheel', this.onWheel);
    this.renderer?.domElement.removeEventListener('pointerdown', this.onPointerDown);
    this.renderer?.domElement.removeEventListener('pointermove', this.onPointerMove);
    this.renderer?.domElement.removeEventListener('pointerup', this.onPointerUp);
    this.renderer?.domElement.removeEventListener('pointercancel', this.onPointerUp);
    this.renderer?.domElement.removeEventListener('pointerleave', this.onPointerLeave);
    this.resizeObserver?.disconnect();

    for (const visual of this.boatVisuals.values()) {
      this.scene?.remove(visual.group);
      visual.dispose();
    }
    this.boatVisuals.clear();
    this.labels?.dispose();
    this.locals?.dispose();
    this.boatFactory?.dispose();
    this.crewFigures?.dispose();
    this.buoyLayer?.dispose();
    this.markLayer?.dispose();
    this.projectileLayer?.dispose();
    this.shore?.dispose();
    this.wake?.dispose();
    this.ambient.forEach((m) => m.dispose());
    this.ambient = [];
    this.compass?.dispose();
    this.pipeline?.dispose();
    if (this.scene) {
      disposeObjectTree(this.scene); // final sweep for anything left behind
    }

    const renderer = this.renderer;
    if (renderer) {
      renderer.dispose();
      try {
        // Release the GL context now instead of waiting for GC (browsers cap the
        // number of live contexts; every 2D/3D toggle creates a new one).
        renderer.forceContextLoss();
      } catch {
        /* WEBGL_lose_context unsupported: GC will reclaim it. */
      }
      renderer.domElement.remove();
    }
    this.renderer = undefined;
    this.scene = undefined;
  }

  /**
   * Switches every part of the scene to a quality level, live: renderer tone
   * mapping and shadows, post-processing, sky, water and terrain materials.
   * Medium/high need WebGL2; without it the view stays on low.
   */
  private applyQuality(requested: GraphicsQuality): void {
    const renderer = this.renderer;
    const scene = this.scene;
    if (!renderer || !scene) {
      return;
    }
    let profile = qualityProfile(requested);
    if (profile.pbr && !renderer.capabilities.isWebGL2) {
      console.warn('[scene-3d] WebGL2 unavailable: graphics quality falls back to low');
      profile = qualityProfile('low');
      this.zone.run(() => setTimeout(() => this.qualityFallback.emit('low'), 0));
    }
    this.profile = profile;
    this.pipeline?.apply(profile);
    setAlbedoCorrection(profile.pbr);
    for (const module of this.ambient) {
      module.setQuality?.(profile);
    }
    this.wake?.setQuality(profile);
    this.boatFactory?.setQuality(profile);
    // Tone mapping, shadows and the environment map are baked into programs.
    scene.traverse((o) => {
      const mat = (o as THREE.Mesh).material as THREE.Material | THREE.Material[] | undefined;
      if (Array.isArray(mat)) {
        mat.forEach((m) => (m.needsUpdate = true));
      } else if (mat) {
        mat.needsUpdate = true;
      }
    });
    this.resize();
  }

  private fallBackToLow(reason: string): void {
    console.warn(`[scene-3d] ${reason}: graphics quality falls back to low`);
    this.applyQuality('low');
    this.zone.run(() => setTimeout(() => this.qualityFallback.emit('low'), 0));
  }

  private showFallback(): void {
    const el = this.fallbackRef?.nativeElement;
    if (el) {
      el.hidden = false;
    }
  }

  private resize(): void {
    const host = this.hostRef?.nativeElement;
    const renderer = this.renderer;
    if (!host || !renderer || !this.chase) {
      return;
    }
    const w = host.clientWidth;
    const h = host.clientHeight;
    if (w === 0 || h === 0) {
      return;
    }
    const dpr = devicePixelRatio();
    this.lastDpr = dpr;
    // Hi-DPI cap: keep the drawing buffer under MAX_RENDER_PIXELS, but never
    // drop below one buffer pixel per CSS pixel.
    const profile = this.profile;
    const pixelCap = Math.max(1, Math.sqrt(profile.maxRenderPixels / (w * h)));
    const pixelRatio = Math.min(dpr, profile.maxPixelRatio, pixelCap);
    renderer.setPixelRatio(pixelRatio);
    renderer.setSize(w, h); // updateStyle=true keeps the canvas CSS size in sync with the host
    this.pipeline?.setSize(w, h, pixelRatio);
    this.chase.setAspect(w / h);
    this.compass?.resize(w, dpr);
    this.viewHeight = h;
  }

  private update(): void {
    const renderer = this.renderer;
    const scene = this.scene;
    const chase = this.chase;
    if (!renderer || !scene || !chase || !this.wake || !this.compass) {
      return;
    }
    // Moving the window to another monitor / browser zoom changes the DPR
    // without resizing the host.
    if (devicePixelRatio() !== this.lastDpr) {
      this.resize();
    }

    const t = this.clock.getElapsedTime();
    const dt = this.lastTime ? Math.min(MAX_FRAME_DT, t - this.lastTime) : 1 / 60;
    this.lastTime = t;

    const frame = this.frame;
    frame.t = t;
    frame.dt = dt;
    frame.windDirection = this.windDirection;
    frame.windStrength = this.windStrength;
    const winter = this.season === 'winter';
    frame.season = this.season;
    this.updateWeather(frame, dt);
    // A frozen lake: no waves at all (boats, buoys and marks sit on the flat ice).
    this.waves.setFrozen(winter);
    this.waves.setWind(this.windDirection, this.windStrength);
    this.waves.setSea(this.weather?.waveHeight, this.weather?.wavePeriod);

    this.interp.update(this.boats, dt, this.serverTime);
    // The camera follows our boat, or the one we ride as crew.
    const focusId = this.focusBoatId ?? this.playerBoatId;
    const playerPose = focusId ? this.interp.get(focusId) : undefined;
    frame.focusX = playerPose ? playerPose.x : this.worldWidth / 2;
    frame.focusY = playerPose ? playerPose.y : this.worldHeight / 2;
    if (this.sea) {
      // The server's sea, at the moment the boats are shown: they ride the waves that carry them.
      this.waves.setServerSea(this.sea, t, this.interp.clockMs, dt);
    } else {
      // An older server: the local sea eases into each weather update (see WaveField.step).
      this.waves.step(t, frame.focusX, frame.focusY);
    }
    if (playerPose?.snapped) {
      // Teleport (respawn / lake change): jump the camera, don't smear a wake.
      chase.snapNextFrame();
      this.wake.reset();
    }

    if (this.world?.sync(this.map, this.islands, winter)) {
      this.water?.setTerrain(this.world.terrain);
      this.water?.setLagoons(this.map?.lagoons);
      this.water?.setSurfSpots(this.map?.surfSpots);
      this.waves.setSurfSpots(this.map?.surfSpots);
      this.ice?.setTerrain(this.world.terrain);
      this.syncPlaceLabels();
    }
    // The waves feel the lake bed: they shoal and die out at the shores (cached per map and lake size).
    this.waves.setBathymetry(this.world?.bathymetry(this.worldWidth, this.worldHeight) ?? null);
    this.shore?.sync(this.worldWidth, this.worldHeight, winter);
    this.syncBoats(frame);
    this.locals?.update(frame, this.map, this.boats); // winter: on skates, on the ice (see LocalsLayer)
    this.buoyLayer?.sync(this.buoys, this.waves, t);
    this.projectileLayer?.sync(this.projectiles, this.waves, t);

    // Wake and chase camera follow the player's smoothed pose (on the surface,
    // even while the hull itself is sinking). The camera is placed before the
    // ambient modules: clouds face it and rain falls around it.
    const headRad = playerPose ? playerPose.headingRad : deg2rad(90);
    const bx = frame.focusX;
    const bz = frame.focusY;
    // In a jump the camera rises part of the way with the rider; an aircraft it follows all the way up.
    const by = this.playerAirY ?? this.waves.height(bx, bz, t) + this.playerLift * 0.6;
    this.wake.setVessel(this.playerSize, this.playerPlaning, this.playerAirborne);
    // No water, no wake on the ice (the runners throw ice dust instead, see the ice craft).
    this.wake.setHidden(winter);
    if (winter) {
      this.wake.reset();
    } else {
      this.wake.update(frame, bx, bz, headRad);
    }
    chase.update(dt, bx, by, bz, headRad, this.groundAt, this.waves.amplitude * (1 + SHOAL_GAIN));

    for (const module of this.ambient) {
      module.update(frame);
    }

    // Player marks after the camera: their labels are sized for this view.
    this.markLayer?.update(this.marks, frame, this.viewHeight);
    this.labels?.fitToCamera(chase.camera, this.viewHeight);
    if (this.shaderFailed) {
      this.shaderFailed = false;
      if (this.profile.quality !== 'low') {
        this.fallBackToLow('a shader failed to compile');
        return;
      }
    }
    this.pipeline?.setNight(frame.env.lampsOn);
    if (this.pipeline) {
      this.pipeline.render(dt);
    } else {
      renderer.render(scene, chase.camera);
    }
    // The compass turns with the view (where the camera looks), the bow marked on it.
    chase.camera.getWorldDirection(this.viewDir);
    this.compass.draw(
      playerPose
        ? {
            x: playerPose.x,
            y: playerPose.y,
            headingDeg: viewHeadingDeg(this.viewDir.x, this.viewDir.z),
            bowDeg: playerPose.headingRad * RAD2DEG,
          }
        : undefined,
      this.boats,
      this.buoys,
      focusId,
      this.marks,
      // Mega / giga lakes: the next harbours lie far beyond the haze, show their bearings.
      this.worldWidth > COMPASS_HARBOURS_FROM_WIDTH ? this.map?.ports ?? NO_PORTS : NO_PORTS,
    );
  }

  // Lagoon names (subtle place labels) just above the water at each lagoon.
  private syncPlaceLabels(): void {
    const lagoons = this.map?.lagoons ?? [];
    this.labels?.setPlaces(
      lagoons.map((l) => ({ id: l.id, name: l.name, x: l.x, y: Math.max(0, this.world?.groundY(l.x, l.y) ?? 0) + PLACE_LABEL_Y, z: l.y })),
    );
  }

  // Time of day, weather and lightning for this frame (shared by every module).
  private updateWeather(frame: FrameContext, dt: number): void {
    const nowMs = Date.now();
    frame.weather = this.weather;
    frame.cloudAge = weatherAge(this.weatherReceivedAt, nowMs);
    frame.quality = this.profile.quality;
    frame.worldWidth = this.worldWidth;
    const env = frame.env;
    env.flash *= Math.exp(-dt / FLASH_DECAY);
    const fresh = this.lightningTracker.ingest(this.lightning, nowMs);
    frame.newStrikes = fresh;
    for (const s of fresh) {
      if (this.lightningTracker.allowFlash(nowMs)) {
        // Nearby strikes light the scene more than distant ones.
        const d = Math.hypot(s.x - frame.focusX, s.y - frame.focusY);
        const near = Math.max(0.25, Math.min(1, 1 - d / 120));
        env.flash = Math.min(1, Math.max(env.flash, 0.6 * Math.max(0.3, s.strength) * near));
      }
    }
    computeEnvironment(this.weather, env, VIEW_RADIUS);
    applyNightSky(env, this.weather, this.map?.seed ?? 0);
  }

  private syncBoats(frame: FrameContext): void {
    const factory = this.boatFactory;
    const labels = this.labels;
    const scene = this.scene;
    if (!factory || !labels || !scene) {
      return;
    }
    const { t, dt, waves } = frame;
    const heelK = smoothingFactor(HEEL_EASE_RATE, dt);
    const sinkK = smoothingFactor(SINK_RATE, dt);
    const jumpK = smoothingFactor(JUMP_EASE_RATE, dt);
    const cannonK = smoothingFactor(CANNON_EASE_RATE, dt);
    const gust = windGust(this.windStrength);
    this.seenBoats.clear();
    this.playerAirY = null;
    let subjectSet = false;

    for (const boat of this.boats) {
      const pose = this.interp.get(boat.boatId);
      if (!pose) {
        continue;
      }
      this.seenBoats.add(boat.boatId);
      const isPlayer = boat.boatId === this.playerBoatId;
      const isFocus = boat.boatId === (this.focusBoatId ?? this.playerBoatId);
      const vessel = vesselOf(boat.vessel).id;
      // Aircraft: at their height above the ground or the still water (on the water they ride the waves).
      const air = !!vesselOf(boat.vessel).air;
      const aloft = air && boat.onWater !== true;
      if (isFocus) {
        const framing = VESSEL_FRAMING[vessel];
        this.chase?.setFraming(framing.radius, framing.look);
        this.playerSize = (vesselWorldLength(vessel) / SLOOP_WORLD_LENGTH) * framing.wake;
        this.playerPlaning = !!boat.planing && !boat.sunk && !boat.capsized;
        this.playerAirborne = !!boat.airborne || aloft;
      }
      let visual = this.boatVisuals.get(boat.boatId);
      if (visual && visual.vessel !== vessel) {
        // Switched vessel class: rebuild the model (keeping the attitude).
        const old = visual;
        visual = factory.createBoat(boat.boatId, isPlayer, vessel);
        visual.heelRad = old.heelRad;
        visual.sink = old.sink;
        scene.remove(old.group);
        old.dispose();
        this.boatVisuals.set(boat.boatId, visual);
        scene.add(visual.group);
      } else if (!visual) {
        visual = factory.createBoat(boat.boatId, isPlayer, vessel);
        this.boatVisuals.set(boat.boatId, visual);
        scene.add(visual.group);
      } else if (visual.highlighted !== isPlayer) {
        factory.setHighlighted(visual, isPlayer);
      }

      const sunk = !!boat.sunk;
      const capsized = !!boat.capsized;
      const heelDeg = capsized ? CAPSIZE_HEEL_DEG * Math.sign(boat.heel || 1) : boat.heel ?? 0;
      visual.heelRad += (deg2rad(heelDeg) - visual.heelRad) * heelK;
      // Jumps: height (metres -> world units) and nose-up pitch, eased between snapshots.
      const airborne = !!boat.airborne && !sunk;
      const liftTarget = air
        ? Math.max(0, finiteOr(boat.altitude, 0)) / METRES_PER_UNIT
        : airborne ? Math.max(0, finiteOr(boat.jumpHeight, 0)) / METRES_PER_UNIT
        // On a foil: the hull / board flies its ride height above the water.
        : Math.max(0, finiteOr(boat.rideHeight, 0)) / METRES_PER_UNIT;
      const pitchTarget = air ? deg2rad(finiteOr(boat.pitch, 0)) : airborne ? deg2rad(finiteOr(boat.jumpPitch, 0)) : 0;
      if (pose.snapped) {
        // First sighting or respawn elsewhere: start in the final state instead
        // of animating a sink (or a rise out of the water at the new spot).
        visual.sink = sunk ? 1 : 0;
        visual.lift = liftTarget;
        visual.jumpPitch = pitchTarget;
      } else {
        visual.sink += ((sunk ? 1 : 0) - visual.sink) * sinkK;
        visual.lift += (liftTarget - visual.lift) * jumpK;
        visual.jumpPitch += (pitchTarget - visual.jumpPitch) * jumpK;
      }
      if (isFocus) {
        this.playerLift = visual.lift;
      }

      // Float on the wave surface at the smoothed position; yaw to the heading,
      // pitch/list while sinking, then roll to the heel angle. A rider on the
      // beach stands on the sand.
      let wy = waves.height(pose.x, pose.y, t);
      // Flying on its foil the hull no longer rides the waves under it.
      const foil = vesselOf(boat.vessel).foil;
      if (foil && visual.lift > 0) {
        wy *= 1 - 0.85 * clamp01((visual.lift * METRES_PER_UNIT) / foil.rideHeightM);
      }
      if (boat.ashore) {
        wy = Math.max(wy, this.world?.groundY(pose.x, pose.y) ?? wy);
      }
      if (aloft) {
        wy = Math.max(0, this.world?.groundY(pose.x, pose.y) ?? 0);
      }
      const g = visual.group;
      // On the ice nothing sinks: a wreck lies where it broke up (listed, not under); nor an aircraft wrecked ashore.
      const onIce = frame.season === 'winter' || aloft;
      g.position.set(pose.x, wy + visual.lift - (onIce ? 0 : SINK_DEPTH * visual.sink), pose.y);
      if (isFocus) {
        this.playerAirY = air ? g.position.y : null;
      }
      const listSign = visual.heelRad >= 0 ? 1 : -1;
      this.qYaw.setFromAxisAngle(Y_AXIS, -pose.headingRad);
      this.qPitch.setFromAxisAngle(Z_AXIS, (onIce ? 0 : SINK_PITCH * visual.sink) + visual.jumpPitch);
      this.qRoll.setFromAxisAngle(X_AXIS, visual.hullRoll * visual.heelRad + SINK_ROLL * visual.sink * listSign);
      // The group only turns with the heading (kites and spray stay level);
      // the body pitches / heels inside it.
      g.quaternion.copy(this.qYaw);
      visual.body.quaternion.copy(this.qPitch).multiply(this.qRoll);

      // Beyond the fog nothing is visible: skip the rig work entirely.
      const visible = Math.hypot(pose.x - frame.focusX, pose.y - frame.focusY) <= CULL_DISTANCE;
      g.visible = visible;
      const info = this.labelInfo;
      info.name = boat.name;
      info.anchored = !!boat.anchored && !sunk;
      info.health = boat.health ?? 100;
      info.sunk = sunk;
      info.capsized = capsized;
      labels.sync(boat.boatId, info, pose.x, wy + visual.lift + visual.labelY, pose.y, visible);
      if (!visible) {
        continue;
      }

      // Sails and burgee follow the true wind at the boat when the server sends it.
      const windDir = boat.windDir ?? this.windDirection;
      this.updateRig(boat, visual, isPlayer, heelDeg, sunk, capsized, gust, t, dt, windDir, pose);
      this.crewFigures?.sync(visual.body, vessel, boat.crew?.length ?? 0);
      if (isFocus && visual.focusActive) {
        // Keep the player's kite in frame.
        const f = this.vFocus.copy(visual.focus).applyQuaternion(g.quaternion).add(g.position);
        this.chase?.setSubject(f.x, f.y, f.z, true);
        subjectSet = true;
      }

      // Masthead burgee streaming downwind (the fly models -x, so add PI).
      const flag = visual.flag;
      if (flag) {
        flag.rotation.y = Math.PI + pose.headingRad - deg2rad(windDir);
        flag.rotation.z = Math.sin(t * 6 + boat.x) * 0.07;
      }

      // Cannons sit level when ready and lift while reloading.
      const firedAt = this.projectileLayer?.firedAt(boat.boatId);
      let elev = 0;
      if (firedAt !== undefined) {
        const progress = (t - firedAt) / CANNON_RELOAD_S;
        if (progress < 1) {
          elev = CANNON_MAX_ELEV * Math.sin(Math.PI * progress);
        }
      }
      for (const pv of visual.cannonPivots) {
        pv.rotation.z += (elev - pv.rotation.z) * cannonK;
      }
    }

    if (!subjectSet) {
      this.chase?.setSubject(0, 0, 0, false);
    }

    // Remove boats that left, freeing what they own.
    for (const [id, visual] of this.boatVisuals) {
      if (!this.seenBoats.has(id)) {
        scene.remove(visual.group);
        visual.dispose();
        this.boatVisuals.delete(id);
        labels.remove(id);
        this.projectileLayer?.forgetOwner(id);
      }
    }
  }

  // Resolve the sail set-up (player: live helm state; others: estimated from
  // their drive ratio) and hand it to the model.
  private updateRig(
    boat: BoatState,
    visual: BoatVisual,
    isPlayer: boolean,
    heelDeg: number,
    sunk: boolean,
    capsized: boolean,
    gust: number,
    t: number,
    dt: number,
    windDir: number,
    pose: BoatPose,
  ): void {
    const headingRad = pose.headingRad;
    const c = isPlayer ? this.controls : null;
    // Other boats only report sailTrim (near zero while luffing), so a sailing
    // boat (not anchored/sunk) is assumed to have both sails hoisted and the
    // trim only decides sheet and drawing vs luffing — never visibility.
    const remote = c ? null : deriveRemoteSail(boat.sailTrim, boat.heading, windDir);
    const hoisted = !boat.anchored && !sunk;
    const p = this.rigParams;
    p.mainDeploy = c ? clamp01(c.main.deploy) : hoisted ? 1 : 0;
    p.jibDeploy = c ? clamp01(c.jib.deploy) : hoisted ? 1 : 0;
    p.mainSheet = c ? clamp01(c.main.sheet) : remote?.control.sheet ?? 0;
    p.jibSheet = c ? clamp01(c.jib.sheet) : remote?.control.sheet ?? 0;
    p.mainLuff = isPlayer ? this.mainState === 'luff' || this.mainState === 'down' : p.mainDeploy > 0 && remote?.state === 'luff';
    p.jibLuff = isPlayer ? this.jibState === 'luff' || this.jibState === 'down' : p.jibDeploy > 0 && remote?.state === 'luff';
    // The boom's side: our helm's; the others' from the wind, kept a few degrees by the lee on a run
    // (not the heel's sign: dead downwind the heel is ~0 and the main would flip at random).
    const prevBoom = this.booms.get(boat.boatId) ?? 0;
    p.lee = c && c.main.side ? c.main.side : boomSide(prevBoom, boat.heading, windDir);
    this.booms.set(boat.boatId, p.lee);
    // Wing on wing the jib is poled out on the side opposite the main, never with it.
    const winged = c ? !!c.winged : !!boat.winged;
    p.jibSide = c && c.jib.side ? c.jib.side : winged ? -p.lee : p.lee;
    // The big headsail beside the jib: ours from the helm, the others' from the server (set = full).
    const extra = c?.extra;
    p.extraKind = c ? (extra?.kind && extra.deploy > 0.02 ? extra.kind : null) : boat.foresail && hoisted ? boat.foresail : null;
    p.extraDeploy = c ? clamp01(extra?.deploy ?? 0) : p.extraKind ? 1 : 0;
    p.extraSheet = c ? clamp01(extra?.sheet ?? 0) : remote?.control.sheet ?? 0;
    p.extraLuff = c ? this.extraState === 'luff' : p.extraKind !== null && remote?.state === 'luff';
    p.switchStance = c ? !!c.switchStance : !!boat.switchStance;
    p.gearSize = boat.gearSize ?? 0;
    p.gearFoil = !!boat.gearFoil;
    p.gust = gust;
    // Sails are fuller the deeper the course and flatter close to the wind.
    p.camberScale = 0.35 + 0.85 * (pointOfSailBeta(boat.heading, windDir) / 180);
    p.sailsHidden = capsized || sunk;
    p.sparsHidden = capsized;
    p.t = t;
    p.dt = dt;
    p.heelRad = visual.heelRad;
    p.windLocal = deg2rad(windDir) - headingRad;
    p.mainDown = c ? c.main.deploy < 0.05 || (isPlayer && this.mainState === 'down') : !hoisted;
    p.anchored = !!boat.anchored;
    p.capsized = capsized;
    p.sunk = sunk;
    p.planing = !!boat.planing;
    p.kiteUp = boat.kiteUp ?? true;
    p.rigDown = boat.rigDown ?? null;
    p.rake = finiteOr(boat.rake, 0);
    // The kite on the hull's timeline (interpolated between snapshots), else as sent.
    const kiteAngle = Number.isFinite(pose.kiteAngle) ? pose.kiteAngle : boat.kiteAngle;
    const kiteElevation = Number.isFinite(pose.kiteElevation) ? pose.kiteElevation : boat.kiteElevation;
    const kiteHeading = Number.isFinite(pose.kiteHeading) ? pose.kiteHeading : boat.kiteHeading;
    p.kiteAngle = Number.isFinite(kiteAngle) ? (kiteAngle as number) : null;
    p.kiteElevation = Number.isFinite(kiteElevation) ? (kiteElevation as number) : null;
    p.kiteZenith = !!boat.kiteZenith;
    p.airborne = !!boat.airborne && !sunk;
    p.lift = visual.lift;
    p.landing = boat.landing ?? null;
    p.edge = clamp01(finiteOr(boat.edge, 0));
    p.ramp = clamp01(finiteOr(boat.ramp, 0));
    p.richFx = this.profile.pbr;
    p.walking = !!boat.walking;
    p.ashore = !!boat.ashore;
    p.speed = finiteOr(boat.speed, 0);
    p.kiteHeading = Number.isFinite(kiteHeading) ? (kiteHeading as number) : null;
    p.kiteSteer = clamp01((finiteOr(boat.kiteSteer, 0) + 1) / 2) * 2 - 1;
    p.engineDown = !!boat.engineDown;
    p.engineOn = !!boat.engineOn;
    // Throttle -1 (astern) .. 1, outboards and jet ski alike; the jet ski steers
    // with its handlebars (the player's own helm turns them at once, as in 2D).
    p.throttle = Math.max(-1, Math.min(1, finiteOr(boat.throttle, 0)));
    p.rudder = Math.max(-1, Math.min(1, finiteOr(c ? c.rudder : boat.rudder, 0)));
    p.lamps = this.frame.env.lampsOn;
    // Aircraft: rotor / engine / burner, the wing coming up, in the air or sitting on the water.
    p.pumping = boat.pumping === true;
    p.wingSize = finiteOr(boat.wingSize, 5);
    p.airPower = clamp01(finiteOr(boat.power, 0));
    p.airWing = clamp01(finiteOr(boat.wing, 0));
    p.airFlying = boat.flying === true;
    p.airAfloat = boat.onWater === true && boat.flying !== true;
    p.surf = boat.surf ?? null;
    p.foilLift = clamp01(finiteOr(boat.foilHeight, 0) / 0.5);
    // Light sectors: where the camera stands, as a bearing off this boat's bow
    // (+ toward starboard; last frame's camera, a frame of lag is invisible).
    const cam = this.chase?.camera.position;
    const at = visual.group.position;
    p.viewBearing = cam ? Math.atan2(cam.z - at.z, cam.x - at.x) - headingRad : 0;
    this.boatFactory?.updateRig(visual, p);
  }
}

function finiteOr(v: number | undefined, fallback: number): number {
  return v !== undefined && Number.isFinite(v) ? v : fallback;
}
