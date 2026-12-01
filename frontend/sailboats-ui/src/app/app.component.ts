import { AsyncPipe, CommonModule } from '@angular/common';
import { HttpErrorResponse } from '@angular/common/http';
import { Component, DestroyRef, HostListener, NgZone, OnDestroy, OnInit, inject } from '@angular/core';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import { FormsModule } from '@angular/forms';
import { RouterLink } from '@angular/router';
import { Store } from '@ngrx/store';
import { combineLatest } from 'rxjs';
import { ControlPanelComponent } from './features/simulation/components/control-panel/control-panel.component';
import { WaterCanvasComponent } from './features/simulation/components/water-canvas/water-canvas.component';
import { Scene3dComponent } from './features/simulation/components/scene-3d/scene-3d.component';
import { WeatherPanelComponent } from './features/simulation/components/weather-panel/weather-panel.component';
import { LoginComponent } from './features/auth/login.component';
import {
  PACE_LABELS,
  PACE_ORDER,
  REGIME_ICONS,
  REGIME_LABELS,
  REGIME_ORDER,
  displayKnots,
  settingsLabel,
} from './features/simulation/weather/weather-format';
import {
  KNOTS_PER_UNIT,
  MAX_RUDDER_DEG,
  PointOfSail,
  SailVisualState,
  computeDrive,
  freshControls,
  stepHelm,
  toggleJibWing,
  visualHeel,
} from './features/simulation/helm/helm-model';
import { clamp, deg2rad } from './features/simulation/shared/sim-math';
import { AuthService } from './core/services/auth.service';
import { PublicStatsService } from './core/services/public-stats.service';
import { SimulationWsService } from './core/services/simulation-ws.service';
import { SimulationActions } from './store/simulation/simulation.actions';
import {
  selectBoats,
  selectBuoys,
  selectConnected,
  selectControls,
  selectIslands,
  selectLake,
  selectLakes,
  selectPlayerBoatId,
  selectProjectiles,
  selectWind,
  selectWorld,
  selectWorldMap,
  selectWeather,
  selectForecast,
  selectLightning,
  selectWeatherReceivedAt,
  selectServerTime,
} from './store/simulation/simulation.selectors';
import {
  BoatState,
  FireSide,
  GraphicsQuality,
  HelmControlState,
  LakeSize,
  LakeSummary,
  WeatherPace,
  WeatherRegime,
  WeatherSettings,
} from './store/simulation/simulation.models';

export type { PointOfSail, SailVisualState } from './features/simulation/helm/helm-model';

type ConnectionState = 'offline' | 'connecting' | 'live';

@Component({
  selector: 'app-game',
  standalone: true,
  imports: [
    CommonModule,
    AsyncPipe,
    FormsModule,
    RouterLink,
    ControlPanelComponent,
    WaterCanvasComponent,
    Scene3dComponent,
    WeatherPanelComponent,
    LoginComponent,
  ],
  templateUrl: './app.component.html',
  styleUrl: './app.component.css',
})
export class AppComponent implements OnInit, OnDestroy {
  private readonly store = inject(Store);
  private readonly destroyRef = inject(DestroyRef);
  private readonly zone = inject(NgZone);
  private readonly auth = inject(AuthService);
  private readonly publicStats = inject(PublicStatsService);
  private readonly ws = inject(SimulationWsService);

  controls: HelmControlState = freshControls();
  playerBoatId: string | null = null;

  // Welcome screen: the player logs in or registers before the world connects.
  started = false;
  connectionState: ConnectionState = 'offline';
  // Fullscreen mode: lake fills the screen, side panels float over it.
  fullscreen = false;
  // Rendering view: flat top-down 2D canvas or the WebGL 3D scene (toggle).
  viewMode: '2d' | '3d' = '2d';
  viewNotice = '';
  // Renderer detail level, remembered per browser.
  graphicsQuality: GraphicsQuality = loadQuality();
  readonly qualityOptions: { value: GraphicsQuality; label: string }[] = [
    { value: 'low', label: 'Grafika: niska' },
    { value: 'medium', label: 'Grafika: średnia' },
    { value: 'high', label: 'Grafika: wysoka' },
  ];
  publicStats$ = this.publicStats.stats$;
  // Shown on the login card (e.g. after the session expired while reconnecting).
  authNotice = '';

  // Lake browser overlay.
  showLakeBrowser = false;
  showCreatePanel = false;
  createSize: LakeSize = 'SMALL';
  createBots = true;
  createName = '';
  lakes: LakeSummary[] = [];
  currentLakeId: string | null = null;
  readonly sizeColumns: { size: LakeSize; label: string }[] = [
    { size: 'SMALL', label: 'Małe' },
    { size: 'MEDIUM', label: 'Średnie' },
    { size: 'LARGE', label: 'Duże' },
  ];
  createWind: number | null = null;
  // Weather of a new lake: evolving at a pace, or fixed to one regime.
  createWeatherMode: 'dynamic' | 'fixed' = 'dynamic';
  createWeatherPace: WeatherPace = 'dynamic';
  createWeatherRegime: WeatherRegime = 'fair';
  readonly weatherPaceOptions = PACE_ORDER.map((value) => ({ value, label: PACE_LABELS[value] }));
  readonly weatherRegimeOptions = REGIME_ORDER.map((value) => ({
    value,
    label: `${REGIME_ICONS[value]} ${REGIME_LABELS[value]}`,
  }));
  readonly windOptions: { label: string; value: number | null }[] = [
    { label: 'Losowy', value: null },
    { label: 'Płn (N)', value: 90 },
    { label: 'Płn-wsch (NE)', value: 135 },
    { label: 'Wsch (E)', value: 180 },
    { label: 'Płd-wsch (SE)', value: 225 },
    { label: 'Płd (S)', value: 270 },
    { label: 'Płd-zach (SW)', value: 315 },
    { label: 'Zach (W)', value: 0 },
    { label: 'Płn-zach (NW)', value: 45 },
  ];
  // Live wind of the current lake (each lake can differ / be random).
  windDirection = 0;
  windStrength = 5;
  // Human players sorted for the scoreboard (recomputed per snapshot, not per CD).
  players: BoatState[] = [];

  // Live readouts for the control deck.
  mainThrust = 0;
  jibThrust = 0;
  rudderWork = 0;
  rudderBraking = false;
  mainState: SailVisualState = 'down';
  jibState: SailVisualState = 'down';
  pointOfSail: PointOfSail = 'irons';
  heel = 0; // -1..+1, positive = lean to starboard (player frame) — drives 2D visuals
  playerHeelDeg = 0; // server-computed heel angle in degrees (signed) — control deck readout
  autoTrim = false; // T key: auto-trim assist keeps both sheets at the optimum
  playerHealth = 100;
  playerRepairing = false;

  // Gunnery: charge a side while its key is held, fire on release, then cool down.
  chargingSide: FireSide | null = null;
  chargeLevel = 0;
  private chargeStart = 0;
  private fireReadyAt = 0;
  private readonly CHARGE_TIME_MS = 1300;
  private readonly FIRE_COOLDOWN_MS = 2000;

  connected$ = this.store.select(selectConnected);
  boats$ = this.store.select(selectBoats);
  projectiles$ = this.store.select(selectProjectiles);
  buoys$ = this.store.select(selectBuoys);
  islands$ = this.store.select(selectIslands);
  wind$ = this.store.select(selectWind);
  lake$ = this.store.select(selectLake);
  world$ = this.store.select(selectWorld);
  worldMap$ = this.store.select(selectWorldMap);
  weather$ = this.store.select(selectWeather);
  forecast$ = this.store.select(selectForecast);
  lightning$ = this.store.select(selectLightning);
  weatherReceivedAt$ = this.store.select(selectWeatherReceivedAt);
  serverTime$ = this.store.select(selectServerTime);

  // Persistent side the jib is poled out to on a run (-1/+1), 0 = self-tacking.
  private jibWing = 0;
  private playerHeading = 90;
  private playerSpeed = 0;
  // True wind at the player's boat (gusts, storm outflow, island shelter).
  playerWindDir: number | null = null;
  playerWindKnots: number | null = null;
  private playerWasSunk = false;

  private readonly pressed = new Set<string>();
  private loopHandle: ReturnType<typeof setInterval> | null = null;
  private lastSent = { rudder: 0, sailTrim: 0, heelLoad: 0, anchored: true, at: 0 };
  // The server keeps no memory of "what the client meant": re-send the helm at
  // least this often so a lost/overridden value (respawn, capsize) self-heals.
  private readonly CONTROLS_HEARTBEAT_MS = 1000;

  // Disconnect a player who leaves the page (tab hidden) for too long.
  private awayTimer: ReturnType<typeof setTimeout> | null = null;
  private awayDisconnected = false;
  private readonly AWAY_TIMEOUT_MS = 45000;

  // Automatic reconnect after an unexpected WebSocket drop (deploy, network blip).
  private reconnectTimer: ReturnType<typeof setTimeout> | null = null;
  private reconnectAttempt = 0;
  private loggingOut = false;
  private readonly RECONNECT_MAX_DELAY_MS = 15000;

  get speedKnots(): number {
    return this.playerSpeed * KNOTS_PER_UNIT;
  }

  get cannonCharge(): number {
    return this.chargingSide ? this.chargeLevel : 0;
  }

  get cannonCooldown(): number {
    return clamp((this.fireReadyAt - performance.now()) / this.FIRE_COOLDOWN_MS, 0, 1);
  }

  /** Wind the helm works with: the local wind at our boat, else the lake wind. */
  get helmWindDir(): number {
    return this.playerWindDir ?? this.windDirection;
  }

  /** Wind speed shown on the control deck, in display knots. */
  get deckWindKnots(): number {
    return displayKnots(this.playerWindKnots ?? this.windStrength);
  }

  lakeWeatherLabel(lake: LakeSummary): string {
    return settingsLabel(lake.weather);
  }

  get keyboardEnabled(): boolean {
    return this.started && !this.showLakeBrowser;
  }

  ngOnInit(): void {
    // Try to resume an existing session from the HttpOnly refresh cookie so a
    // page reload / new tab drops the player straight back onto their boat.
    this.auth.refresh().subscribe({
      next: () => this.enterGame(true),
      error: () => {
        /* No valid session: stay on the login screen. */
      },
    });

    this.store
      .select(selectControls)
      .pipe(takeUntilDestroyed(this.destroyRef))
      .subscribe((controls) => (this.controls = controls));

    this.store
      .select(selectLakes)
      .pipe(takeUntilDestroyed(this.destroyRef))
      .subscribe((lakes) => (this.lakes = lakes));

    this.lake$.pipe(takeUntilDestroyed(this.destroyRef)).subscribe((lake) => (this.currentLakeId = lake.id));

    this.wind$.pipe(takeUntilDestroyed(this.destroyRef)).subscribe((wind) => {
      this.windDirection = wind.direction;
      this.windStrength = wind.strength;
    });

    combineLatest([this.boats$, this.store.select(selectPlayerBoatId)])
      .pipe(takeUntilDestroyed(this.destroyRef))
      .subscribe(([boats, playerBoatId]) => this.onSnapshot(boats, playerBoatId));

    this.ws
      .status$()
      .pipe(takeUntilDestroyed(this.destroyRef))
      .subscribe((status) => this.onConnectionStatus(status));

    // Continuous helm loop (ramps rudder, trims sails, re-sends controls). It
    // runs outside Angular: snapshots (20 Hz) and key events already refresh
    // the view, so the loop itself must not trigger change detection 25x/s.
    this.zone.runOutsideAngular(() => {
      let lastHelm = performance.now();
      this.loopHandle = setInterval(() => {
        const now = performance.now();
        const dt = Math.min(0.1, (now - lastHelm) / 1000);
        lastHelm = now;
        this.tickControls(dt);
      }, 40);
    });
  }

  ngOnDestroy(): void {
    if (this.loopHandle !== null) {
      clearInterval(this.loopHandle);
    }
    this.clearReconnectTimer();
    if (this.awayTimer !== null) {
      clearTimeout(this.awayTimer);
      this.awayTimer = null;
    }
  }

  private onSnapshot(boats: BoatState[], playerBoatId: string | null): void {
    this.playerBoatId = playerBoatId;
    this.players = boats
      .filter((boat) => !boat.bot)
      .sort((a, b) => (b.kills ?? 0) - (a.kills ?? 0) || (a.deaths ?? 0) - (b.deaths ?? 0));
    const player = playerBoatId ? boats.find((b) => b.boatId === playerBoatId) : undefined;
    if (!player) {
      return;
    }
    this.playerHeading = player.heading;
    this.playerSpeed = player.speed;
    this.playerHealth = player.health ?? 100;
    this.playerRepairing = player.repairing ?? false;
    this.playerHeelDeg = player.heel ?? 0;
    this.playerWindDir = player.windDir ?? null;
    this.playerWindKnots = player.windKnots ?? null;
    const sunk = player.sunk ?? false;
    if (this.playerWasSunk && !sunk) {
      // Respawned: the server put the boat back at anchor with sails down.
      this.resetControls();
    }
    this.playerWasSunk = sunk;
  }

  // ---- Keyboard ---------------------------------------------------------------

  @HostListener('window:keydown', ['$event'])
  onKeyDown(event: KeyboardEvent): void {
    // Let text fields keep their own keystrokes.
    if (this.isTextInput(event.target)) {
      return;
    }
    const key = event.key.toLowerCase();
    // Arrows/space must never scroll the page during play.
    if (this.started && ['arrowup', 'arrowdown', 'arrowleft', 'arrowright', ' '].includes(key)) {
      event.preventDefault();
    }
    if (!this.keyboardEnabled) {
      return;
    }

    // Guns: 1 = port broadside, 2 = starboard. Charge while held, fire on release.
    const side = this.fireKeyToSide(key);
    if (side) {
      if (this.chargingSide === null && performance.now() >= this.fireReadyAt) {
        this.chargingSide = side;
        this.chargeStart = performance.now();
        this.chargeLevel = 0;
      }
      return;
    }

    switch (key) {
      case 'x': // dump the mainsheet completely and instantly
        this.controls = { ...this.controls, main: { ...this.controls.main, sheet: 0 } };
        this.recomputeAndDispatch();
        return;
      case 'k': // toggle the anchor
        event.preventDefault();
        this.controls = { ...this.controls, anchored: !this.controls.anchored };
        this.recomputeAndDispatch();
        return;
      case 't': // auto-trim assist
        this.autoTrim = !this.autoTrim;
        return;
      case 'm': {
        // Throw the jib across ("na motyla") on a run.
        const wing = toggleJibWing(this.controls, this.playerHeading, this.helmWindDir, this.jibWing);
        if (wing !== null) {
          this.jibWing = wing;
          this.controls = { ...this.controls, jib: { ...this.controls.jib, side: wing } };
          this.recomputeAndDispatch();
        }
        return;
      }
      default:
        this.pressed.add(key);
    }
  }

  @HostListener('window:keyup', ['$event'])
  onKeyUp(event: KeyboardEvent): void {
    const key = event.key.toLowerCase();
    // Always release held keys (even from a text field) so nothing sticks.
    this.pressed.delete(key);
    if (!this.started) {
      return;
    }
    const side = this.fireKeyToSide(key);
    if (side && this.chargingSide === side) {
      this.fireSalvo();
    }
  }

  @HostListener('window:blur')
  onBlur(): void {
    this.pressed.clear();
    this.chargingSide = null;
    this.chargeLevel = 0;
  }

  // True when focus is in a text field, so we don't steal its keystrokes.
  private isTextInput(target: EventTarget | null): boolean {
    const el = target as HTMLElement | null;
    if (!el || !el.tagName) {
      return false;
    }
    const tag = el.tagName;
    return tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT' || el.isContentEditable;
  }

  private fireKeyToSide(key: string): FireSide | null {
    switch (key) {
      case '1':
        return 'port';
      case '2':
        return 'starboard';
      default:
        return null;
    }
  }

  private fireSalvo(): void {
    const side = this.chargingSide;
    if (!side) {
      return;
    }
    const power = this.chargeLevel;
    this.chargingSide = null;
    this.chargeLevel = 0;
    this.fireReadyAt = performance.now() + this.FIRE_COOLDOWN_MS;
    this.store.dispatch(SimulationActions.fire({ side, power }));
  }

  // ---- Lake browser -------------------------------------------------------------

  openLakeBrowser(): void {
    this.showLakeBrowser = true;
    this.showCreatePanel = false;
    this.pressed.clear();
    // Drop focus off the button so arrow/space keys can't re-trigger it.
    (document.activeElement as HTMLElement | null)?.blur();
  }

  closeLakeBrowser(): void {
    this.showLakeBrowser = false;
    this.showCreatePanel = false;
  }

  lakesOf(size: LakeSize): LakeSummary[] {
    return this.lakes.filter((lake) => lake.size === size);
  }

  // Keeps <li> DOM nodes stable across lake-list refreshes, so a click's
  // mousedown/mouseup pair is not interrupted by the element being recreated.
  trackByLakeId(_index: number, lake: LakeSummary): string {
    return lake.id;
  }

  joinLake(lakeId: string): void {
    if (lakeId !== this.currentLakeId) {
      this.store.dispatch(SimulationActions.joinLake({ lakeId }));
      this.resetControls();
    }
    this.closeLakeBrowser();
  }

  openCreatePanel(size: LakeSize): void {
    this.createSize = size;
    this.createBots = true;
    this.createWind = null;
    this.createName = '';
    this.createWeatherMode = 'dynamic';
    this.createWeatherPace = 'dynamic';
    this.createWeatherRegime = 'fair';
    this.showCreatePanel = true;
  }

  backToBrowser(): void {
    this.showCreatePanel = false;
  }

  createLake(): void {
    this.store.dispatch(
      SimulationActions.createLake({
        size: this.createSize,
        bots: this.createBots,
        windDirection: this.createWind,
        name: this.createName.trim(),
        weather: this.createWeatherSettings(),
      }),
    );
    this.resetControls();
    this.closeLakeBrowser();
  }

  private createWeatherSettings(): WeatherSettings {
    return this.createWeatherMode === 'fixed'
      ? { mode: 'fixed', regime: this.createWeatherRegime }
      : { mode: 'dynamic', pace: this.createWeatherPace };
  }

  get createSizeLabel(): string {
    return this.sizeColumns.find((col) => col.size === this.createSize)?.label ?? '';
  }

  // ---- Auth ---------------------------------------------------------------------

  onAuthenticated(): void {
    this.authNotice = '';
    this.enterGame(true);
  }

  logout(): void {
    this.loggingOut = true;
    this.clearReconnectTimer();
    this.auth.logout().subscribe({
      next: () => window.location.reload(),
      error: () => window.location.reload(),
    });
  }

  // ---- View ---------------------------------------------------------------------

  toggleFullscreen(): void {
    this.fullscreen = !this.fullscreen;
    try {
      if (this.fullscreen && !document.fullscreenElement) {
        document.documentElement.requestFullscreen?.()?.catch(() => undefined);
      } else if (!this.fullscreen && document.fullscreenElement) {
        document.exitFullscreen?.()?.catch(() => undefined);
      }
    } catch {
      /* Fullscreen API unavailable: the CSS fullscreen layout still applies. */
    }
    (document.activeElement as HTMLElement | null)?.blur();
  }

  toggleViewMode(): void {
    this.viewMode = this.viewMode === '2d' ? '3d' : '2d';
    this.viewNotice = '';
    (document.activeElement as HTMLElement | null)?.blur();
  }

  setGraphicsQuality(quality: GraphicsQuality): void {
    this.graphicsQuality = quality;
    try {
      localStorage.setItem(QUALITY_KEY, quality);
    } catch {
      /* storage unavailable (private mode): keep it for this session only */
    }
    (document.activeElement as HTMLElement | null)?.blur();
  }

  onWebglUnavailable(): void {
    this.viewMode = '2d';
    this.viewNotice = 'Widok 3D jest niedostępny w tej przeglądarce (brak WebGL) — wróciliśmy do 2D.';
  }

  @HostListener('document:fullscreenchange')
  onFullscreenChange(): void {
    // Keep state in sync when the user exits fullscreen via Esc / browser UI.
    if (!document.fullscreenElement && this.fullscreen) {
      this.fullscreen = false;
    }
  }

  // ---- Connection lifecycle -----------------------------------------------------

  // Disconnect players who leave the page (hidden tab) for longer than the grace
  // window, so they free their boat/slot; rejoin automatically on return.
  @HostListener('document:visibilitychange')
  onVisibilityChange(): void {
    if (document.hidden) {
      if (this.started && this.awayTimer === null) {
        this.awayTimer = setTimeout(() => this.handleIdleTimeout(), this.AWAY_TIMEOUT_MS);
      }
      return;
    }
    if (this.awayTimer !== null) {
      clearTimeout(this.awayTimer);
      this.awayTimer = null;
    }
    if (this.awayDisconnected) {
      this.awayDisconnected = false;
      this.reconnect(true);
    }
  }

  private handleIdleTimeout(): void {
    this.awayTimer = null;
    if (!this.started) {
      return;
    }
    this.awayDisconnected = true;
    this.clearReconnectTimer();
    this.ws.disconnect();
    this.store.dispatch(SimulationActions.disconnected());
    // Give the server a moment to drop the session, then reflect it in the counter.
    setTimeout(() => this.publicStats.refresh(), 500);
  }

  private onConnectionStatus(status: 'connected' | 'disconnected'): void {
    if (status === 'connected') {
      this.connectionState = 'live';
      this.reconnectAttempt = 0;
      this.clearReconnectTimer();
      // Make sure the server has our current helm right away.
      this.lastSent.at = 0;
      return;
    }
    this.connectionState = 'offline';
    if (this.started && !this.awayDisconnected && !this.loggingOut) {
      this.scheduleReconnect();
    }
  }

  private scheduleReconnect(): void {
    if (this.reconnectTimer !== null) {
      return;
    }
    // Exponential backoff with jitter: 1 s, 2 s, 4 s ... capped at 15 s.
    const base = Math.min(this.RECONNECT_MAX_DELAY_MS, 1000 * 2 ** this.reconnectAttempt);
    const delay = base * (0.75 + Math.random() * 0.5);
    this.reconnectAttempt++;
    this.connectionState = 'connecting';
    this.reconnectTimer = setTimeout(() => {
      this.reconnectTimer = null;
      this.reconnect(false);
    }, delay);
  }

  private clearReconnectTimer(): void {
    if (this.reconnectTimer !== null) {
      clearTimeout(this.reconnectTimer);
      this.reconnectTimer = null;
    }
  }

  // The access token lives 15 minutes, so always refresh before reconnecting.
  private reconnect(resetHelm: boolean): void {
    this.connectionState = 'connecting';
    this.auth.refresh().subscribe({
      next: () => this.enterGame(resetHelm),
      error: (err: HttpErrorResponse) => {
        if (err?.status === 401) {
          // Session is gone (logged out elsewhere / revoked): back to login.
          this.started = false;
          this.connectionState = 'offline';
          this.authNotice = 'Sesja wygasła — zaloguj się ponownie.';
          return;
        }
        // Network or server error: keep trying with backoff.
        this.scheduleReconnect();
      },
    });
  }

  // Connect to the simulation once we hold a valid access token.
  private enterGame(resetHelm: boolean): void {
    const token = this.auth.token;
    if (!token) {
      return;
    }
    this.started = true;
    this.connectionState = 'connecting';
    this.store.dispatch(SimulationActions.connect({ token }));
    if (resetHelm) {
      // Fresh start: sails down + anchor (on login or return from idle).
      this.resetControls();
    }
    // Give the WS handshake a moment to register, then reflect the join in the counter.
    setTimeout(() => this.publicStats.refresh(), 500);
  }

  // ---- Helm ---------------------------------------------------------------------

  private tickControls(dt: number): void {
    // Cannons charge up the longer their key is held.
    if (this.chargingSide) {
      this.chargeLevel = clamp((performance.now() - this.chargeStart) / this.CHARGE_TIME_MS, 0, 1);
    }
    if (!this.keyboardEnabled && this.pressed.size > 0) {
      this.pressed.clear();
    }
    const step = stepHelm(
      this.controls,
      {
        left: this.pressed.has('a'),
        right: this.pressed.has('d'),
        deployMain: this.pressed.has('g'),
        deployJib: this.pressed.has('f'),
        reef: this.pressed.has('shift'),
        mainIn: this.pressed.has('w'),
        mainOut: this.pressed.has('s'),
        jibIn: this.pressed.has('e'),
        jibOut: this.pressed.has('q'),
      },
      {
        dt,
        headingDeg: this.playerHeading,
        windDirectionDeg: this.helmWindDir,
        autoTrim: this.autoTrim,
        jibWing: this.jibWing,
      },
    );
    this.jibWing = step.jibWing;
    this.controls = step.controls;
    this.recomputeAndDispatch();
  }

  private recomputeAndDispatch(): void {
    const drive = computeDrive(this.controls, this.playerHeading, this.helmWindDir);
    this.mainThrust = drive.mainThrust;
    this.jibThrust = drive.jibThrust;
    this.mainState = drive.mainState;
    this.jibState = drive.jibState;
    this.pointOfSail = drive.pointOfSail;

    const rudderRad = deg2rad(this.controls.rudder * MAX_RUDDER_DEG);
    const flow = Math.min(1, this.playerSpeed / 0.8);
    this.rudderWork = Math.abs(Math.sin(2 * rudderRad)) * flow;
    this.rudderBraking = Math.abs(this.controls.rudder) > 0.78;
    this.heel = visualHeel(drive, this.playerHeading, this.helmWindDir);

    const controls: HelmControlState = { ...this.controls, sailTrim: drive.sailTrim, heelLoad: drive.heelLoad };
    this.controls = controls;

    // Push to the store/WS when something meaningfully changed, and as a
    // heartbeat once a second (keeps the server in sync and the socket alive).
    const now = performance.now();
    const changed =
      Math.abs(controls.rudder - this.lastSent.rudder) > 0.004 ||
      Math.abs(controls.sailTrim - this.lastSent.sailTrim) > 0.004 ||
      Math.abs((controls.heelLoad ?? 0) - this.lastSent.heelLoad) > 0.004 ||
      controls.anchored !== this.lastSent.anchored;
    if (changed || now - this.lastSent.at >= this.CONTROLS_HEARTBEAT_MS) {
      this.lastSent = {
        rudder: controls.rudder,
        sailTrim: controls.sailTrim,
        heelLoad: controls.heelLoad ?? 0,
        anchored: controls.anchored,
        at: now,
      };
      this.store.dispatch(SimulationActions.controlsChanged({ controls }));
    }
  }

  // Reset the helm to the start-of-game state (sails down, anchored). Called on
  // login, on every lake change and after a respawn so client and server agree.
  private resetControls(): void {
    const fresh = freshControls();
    this.controls = fresh;
    this.autoTrim = false;
    this.jibWing = 0;
    this.lastSent = { rudder: 0, sailTrim: 0, heelLoad: 0, anchored: true, at: performance.now() };
    this.store.dispatch(SimulationActions.controlsChanged({ controls: fresh }));
  }
}

const QUALITY_KEY = 'sailboats.graphicsQuality';

function loadQuality(): GraphicsQuality {
  try {
    const saved = localStorage.getItem(QUALITY_KEY);
    if (saved === 'low' || saved === 'medium' || saved === 'high') {
      return saved;
    }
  } catch {
    /* ignore */
  }
  // Phones and small screens start on medium detail.
  return window.matchMedia?.('(max-width: 900px)').matches ? 'medium' : 'high';
}
