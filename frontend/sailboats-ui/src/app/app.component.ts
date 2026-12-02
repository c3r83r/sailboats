import { AsyncPipe, CommonModule } from '@angular/common';
import { HttpErrorResponse } from '@angular/common/http';
import { Component, DestroyRef, ElementRef, HostListener, NgZone, OnDestroy, OnInit, ViewChild, inject } from '@angular/core';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import { FormsModule } from '@angular/forms';
import { RouterLink } from '@angular/router';
import { Store } from '@ngrx/store';
import { combineLatest } from 'rxjs';
import { ControlPanelComponent } from './features/simulation/components/control-panel/control-panel.component';
import { AircraftPanelComponent } from './features/simulation/components/aircraft-panel/aircraft-panel.component';
import { AircraftHud, aircraftHint, aircraftHud, neutralAircraft, stepAircraft } from './features/simulation/helm/aircraft-helm';
import { MarkPlacement, WaterCanvasComponent } from './features/simulation/components/water-canvas/water-canvas.component';
import { Scene3dComponent } from './features/simulation/components/scene-3d/scene-3d.component';
import { WeatherPanelComponent } from './features/simulation/components/weather-panel/weather-panel.component';
import { CrewDeckComponent, CrewPromptsComponent } from './features/simulation/components/crew-panel/crew-panel.component';
import {
  BASE_RELOAD_MS,
  boardingRefusal,
  carrierOf,
  crewMessage,
  crewPlaces,
  reloadFactor,
} from './features/simulation/crew/crew';
import { LoginComponent } from './features/auth/login.component';
import { VESSELS, VesselSpec, hullFlying, isMultihull, vesselForSeason, vesselOf, vesselsForSeason } from './features/simulation/vessels/vessel-catalog';
import {
  FOIL_LUFF_DEG,
  FoilControl,
  FoilDeckInfo,
  foilDeckInfo,
  foilHint,
  foilTooHigh,
  pumpUseful,
  splashdownText,
} from './features/simulation/helm/foil-helm';
import { PumpDeck, PumpTracker, beatText, pumpDeck, pumpRhythmOf } from './features/simulation/helm/pump-rhythm';
import {
  PACE_LABELS,
  PACE_ORDER,
  REGIME_ORDER,
  SEASON_HINTS,
  SEASON_ICONS,
  SEASON_LABELS,
  SEASON_ORDER,
  displayKnots,
  regimeIcon,
  regimeLabel,
  seasonLabel,
  settingsLabel,
} from './features/simulation/weather/weather-format';
import { iceboatDrive, stepIceboat } from './features/simulation/helm/iceboat-helm';
import {
  KNOTS_PER_UNIT,
  MAX_RUDDER_DEG,
  PointOfSail,
  SailVisualState,
  betaOf,
  classifyPointOfSail,
  computeDrive,
  freshControls,
  requestHeadsail,
  stepHelm,
  toggleWinged,
  visualHeel,
} from './features/simulation/helm/helm-model';
import { HEADSAIL_KEYS, headsailKeysHint, wardrobe } from './features/simulation/helm/foresails';
import {
  BoardDeckInfo,
  BoardKind,
  DEFAULT_BAR,
  EMPTY_BOARD_INFO,
  boardDrive,
  kiteSideMatch,
  kiteWindowPower,
  relToDownwind,
  stepBoard,
} from './features/simulation/helm/board-helm';
import { gameKey } from './features/simulation/helm/game-keys';
import { stepJetSki } from './features/simulation/helm/jetski-helm';
import { SurfHud, stepSurf, surfHint, surfHud } from './features/simulation/helm/surf-helm';
import { SurfPanelComponent } from './features/simulation/components/surf-panel/surf-panel.component';
import { stepMotorYacht } from './features/simulation/helm/motoryacht-helm';
import { GEAR_STOPPED_SPEED, GearRig, gearHint, gearLabel, stepGear } from './features/simulation/helm/gear';
import { stepOutboardThrottle } from './features/simulation/helm/outboard-helm';
import { markCommand, markKeyAction } from './features/simulation/marks/mark-keys';
import { visibleMarks } from './features/simulation/marks/player-marks';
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
  selectSea,
  selectLobby,
  selectForecast,
  selectLightning,
  selectWeatherReceivedAt,
  selectServerTime,
  selectSharedMarks,
  selectMyMarks,
  selectSeason,
  selectCrewView,
} from './store/simulation/simulation.selectors';
import {
  BoatState,
  CrewMember,
  CrewView,
  ForesailKind,
  FireSide,
  GraphicsQuality,
  HelmControlState,
  LakeSize,
  LakeSummary,
  Mark,
  Season,
  VesselClass,
  WeatherPace,
  WeatherRegime,
  WeatherSettings,
} from './store/simulation/simulation.models';
import { LAKE_SIZE_COLUMNS, LakeSizeColumn } from './store/simulation/lake-sizes';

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
    AircraftPanelComponent,
    SurfPanelComponent,
    WaterCanvasComponent,
    Scene3dComponent,
    WeatherPanelComponent,
    LoginComponent,
    CrewPromptsComponent,
    CrewDeckComponent,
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
  readonly qualityOptions: { value: GraphicsQuality; label: string; hint: string }[] = [
    { value: 'low', label: 'Niska', hint: 'Prosta grafika, najwyższa płynność — słabsze laptopy i telefony.' },
    {
      value: 'medium',
      label: 'Średnia',
      hint: 'Cienie, realistyczna woda z odbiciami nieba, atmosferyczne niebo i materiały PBR.',
    },
    {
      value: 'high',
      label: 'Wysoka',
      hint: 'Do tego ostrzejsze cienie, poświata (bloom) i wygładzanie krawędzi — dla mocnych kart graficznych.',
    },
  ];
  showSettings = false;

  // Vessel: what the player sails now, what they asked for (one choice per
  // season: open water / ice), and the picker (only the current season's craft).
  private readonly vesselsBySeason: Record<Season, VesselSpec[]> = {
    summer: vesselsForSeason('summer'),
    winter: vesselsForSeason('winter'),
  };
  playerVessel: VesselClass = 'sloop';
  preferredVessel: VesselClass = loadVessel(VESSEL_KEY, false) ?? 'sloop';
  preferredIceVessel: VesselClass | null = loadVessel(ICE_VESSEL_KEY, true);
  showVesselPicker = false;
  /** Just in: 'lake' = pick the lake, 'vessel' = then the craft; null once the boat is launched. */
  onboarding: 'lake' | 'vessel' | null = null;
  /** The lake chosen in step 1 (joined or created only after step 2) and its season. */
  private pendingLake: PendingLake | null = null;
  private pendingSeason: Season = 'summer';
  /** Season of the lake we are on (from the snapshots; summer until one says otherwise). */
  season: Season = 'summer';
  /** The lake whose season we last brought our craft in line with. */
  private vesselSyncedLake: string | null = null;
  vesselLockMs = 0;
  private playerKiteUp = true;
  private playerCapsized = false;
  playerPlaning = false;
  // Server: making sternway (outboard or jet ski astern) - the hull moves stern first.
  playerReversing = false;
  // Board (windsurf / kite) readouts from the latest snapshot, for the deck.
  boardInfo: BoardDeckInfo = { ...EMPTY_BOARD_INFO };
  /** Foiling craft: the foil's deck readouts (null for any other craft). */
  foilInfo: FoilDeckInfo | null = null;
  // A quick Space tap is held this long, so it reaches the server's tick.
  private jumpUntil = 0;
  private pumpUntil = 0;
  /** The player's pump strokes, timed for the deck's metronome (the server times them for their effect). */
  private readonly pumpTracker = new PumpTracker();
  /** The pump metronome on the deck while pumping helps (null otherwise). */
  pumpDeck: PumpDeck | null = null;
  /** Surfers: the deck's numbers from the server's surf state. */
  surfHud: SurfHud | null = null;
  private readonly JUMP_TAP_MS = 220;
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
  readonly sizeColumns: readonly LakeSizeColumn[] = LAKE_SIZE_COLUMNS;
  createWind: number | null = null;
  // Weather of a new lake: evolving at a pace (from a chosen start, or a
  // friendly random one), or fixed to one regime.
  createWeatherMode: 'dynamic' | 'fixed' = 'dynamic';
  createWeatherPace: WeatherPace = 'dynamic';
  createWeatherStart: WeatherRegime | null = null;
  createWeatherRegime: WeatherRegime = 'fair';
  // Season of a new lake (summer by default).
  createSeason: Season = 'summer';
  readonly seasonOptions = SEASON_ORDER.map((value) => ({
    value,
    icon: SEASON_ICONS[value],
    label: SEASON_LABELS[value],
    hint: SEASON_HINTS[value],
  }));
  readonly weatherPaceOptions = PACE_ORDER.map((value) => ({ value, label: PACE_LABELS[value] }));
  // Fixed regimes by season: winter has no thunderstorms, and snow names the rest.
  private readonly regimeOptionsBySeason: Record<Season, { value: WeatherRegime; icon: string; name: string }[]> = {
    summer: REGIME_ORDER.map((value) => ({ value, icon: regimeIcon(value), name: regimeLabel(value) })),
    winter: REGIME_ORDER.filter((value) => value !== 'thunderstorm').map((value) => ({
      value,
      icon: regimeIcon(value, true),
      name: regimeLabel(value, true),
    })),
  };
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
  /** The wind choices as a 3 x 3 wind rose (random in the middle) for the create panel. */
  readonly windRose: { short: string; label: string; value: number | null }[] = [
    ['NW', 45], ['N', 90], ['NE', 135],
    ['W', 0], ['?', null], ['E', 180],
    ['SW', 315], ['S', 270], ['SE', 225],
  ].map(([short, value]) => ({
    short: short as string,
    value: value as number | null,
    label: this.windOptions.find((w) => w.value === value)?.label ?? '',
  }));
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
  /** The big headsail's state (deck), 'down' when none is set. */
  extraState: SailVisualState = 'down';
  pointOfSail: PointOfSail = 'irons';
  heel = 0; // -1..+1, positive = lean to starboard (player frame) — drives 2D visuals
  playerHeelDeg = 0; // server-computed heel angle in degrees (signed) — control deck readout
  autoTrim = false; // T key: auto-trim assist keeps both sheets at the optimum
  playerHealth = 100;
  playerRepairing = false;
  /** The player's boat as last sent, and the aircraft panel's read-outs (null when not flying an aircraft). */
  private playerBoat: BoatState | null = null;
  airHud: AircraftHud | null = null;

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
  sea$ = this.store.select(selectSea);
  forecast$ = this.store.select(selectForecast);
  lightning$ = this.store.select(selectLightning);
  weatherReceivedAt$ = this.store.select(selectWeatherReceivedAt);
  serverTime$ = this.store.select(selectServerTime);
  sharedMarks$ = this.store.select(selectSharedMarks);
  myMarks$ = this.store.select(selectMyMarks);
  // Every mark the player sees (N looks for the nearest own one).
  private marks: Mark[] = [];

  // Crew: the boat we ride (null = we sail our own), our crew as captain, the
  // boarding requests / outcomes, the boat under the pointer, a short message.
  aboardBoat: BoatState | null = null;
  myCrew: CrewMember[] = [];
  myPlaces = 0;
  crewView: CrewView | null = null;
  private boats: BoatState[] = [];
  private hoverBoatId: string | null = null;
  private crewToast = '';
  private crewToastTimer: ReturnType<typeof setTimeout> | null = null;
  private lastNoticeSeq = 0;
  private readonly CREW_TOAST_MS = 4000;

  // Wing on wing: the jib poled out on the side opposite the main (auto-trim does it on a run, M by hand).
  private winged = false;
  // F+digit combinations: the jib's deploy when F went down, and whether this F press was a combination.
  private fDownJibDeploy = 0;
  private fCombo = false;
  private playerHeading = 90;
  private playerSpeed = 0;
  // Where the player's boat is (last snapshot; NaN before it appears).
  private playerX = NaN;
  private playerY = NaN;
  // True wind at the player's boat (gusts, storm outflow, island shelter).
  playerWindDir: number | null = null;
  playerWindKnots: number | null = null;
  private playerWasSunk = false;

  private readonly pressed = new Set<string>();
  private loopHandle: ReturnType<typeof setInterval> | null = null;
  private lastSent = { rudder: 0, sailTrim: 0, heelLoad: 0, anchored: true, board: '', at: 0 };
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
  /**
   * Direction the apparent wind blows toward: the true wind minus the boat's own
   * motion (same 0.4 speed scaling as the server's heel model; backing up, the
   * motion is stern first).
   */
  get apparentWindDir(): number {
    const trueDir = this.helmWindDir;
    const w = (this.playerWindKnots ?? this.windStrength) / KNOTS_PER_UNIT;
    const v = 0.4 * this.playerSpeed * (this.playerReversing ? -1 : 1);
    const ax = w * Math.cos(deg2rad(trueDir)) - v * Math.cos(deg2rad(this.playerHeading));
    const ay = w * Math.sin(deg2rad(trueDir)) - v * Math.sin(deg2rad(this.playerHeading));
    if (Math.hypot(ax, ay) < 1e-3) {
      return trueDir;
    }
    return (Math.atan2(ay, ax) * 180) / Math.PI;
  }

  get helmWindDir(): number {
    return this.playerWindDir ?? this.windDirection;
  }

  /** True when the boat carries big headsails besides the jib (F+1..4). */
  get hasForesails(): boolean {
    return this.vessel.hasJib && wardrobe(this.vessel.id).length > 1;
  }

  /** The F+digit combinations this boat can use. */
  get headsailKeys(): string {
    return headsailKeysHint(this.vessel.id);
  }

  /** The big headsails this boat carries besides the jib (deck buttons). */
  get bigSails(): ForesailKind[] {
    return this.vessel.hasJib ? wardrobe(this.vessel.id).filter((k) => k !== 'jib') : [];
  }

  /** F+1..4 / the deck buttons: set that big headsail beside the jib, or take it down. */
  toggleHeadsail(kind: ForesailKind): void {
    if (!this.vessel.hasJib || !wardrobe(this.vessel.id).includes(kind)) {
      return;
    }
    if (this.pressed.has('f') && !this.fCombo) {
      // The F of the combination does not unroll the jib.
      this.fCombo = true;
      this.controls = { ...this.controls, jib: { ...this.controls.jib, deploy: this.fDownJibDeploy } };
    }
    this.controls = { ...this.controls, extra: requestHeadsail(this.controls.extra, kind) };
    this.recomputeAndDispatch();
  }

  /** Wind speed shown on the control deck, in display knots. */
  get deckWindKnots(): number {
    return displayKnots(this.playerWindKnots ?? this.windStrength);
  }

  lakeWeatherLabel(lake: LakeSummary): string {
    return settingsLabel(lake.weather);
  }

  /** "❄️ zima" for a winter lake in the browser (summer, the default, shows nothing). */
  lakeSeasonLabel(lake: LakeSummary): string {
    return seasonLabel(lake.season);
  }

  /**
   * The picker offers only the craft of this lake's season (the aircraft in a
   * group of their own); just in, the season of the lake being chosen.
   */
  get vesselOptions(): VesselSpec[] {
    return this.vesselsBySeason[this.pickerSeason].filter((v) => !v.air && !v.foil);
  }

  /** The foiling craft: a group of their own (summer only). */
  get foilOptions(): VesselSpec[] {
    return this.vesselsBySeason[this.pickerSeason].filter((v) => !!v.foil);
  }

  get aircraftOptions(): VesselSpec[] {
    return this.vesselsBySeason[this.pickerSeason].filter((v) => !!v.air);
  }

  get pickerSeason(): Season {
    return this.onboarding === 'vessel' ? this.pendingSeason : this.season;
  }

  /** Fixed weathers for a new lake of the chosen season. */
  get weatherRegimeOptions(): { value: WeatherRegime; icon: string; name: string }[] {
    return this.regimeOptionsBySeason[this.createSeason];
  }

  get createSeasonHint(): string {
    return SEASON_HINTS[this.createSeason];
  }

  /** On a frozen lake. */
  get winter(): boolean {
    return this.season === 'winter';
  }

  get vessel(): VesselSpec {
    return vesselOf(this.playerVessel);
  }

  /** Context hint on the control deck (kite wind window, kite crash...). */
  get vesselHint(): string {
    const v = this.vessel;
    const kind = this.boardKind;
    const b = this.boardInfo;
    if (this.playerBoat?.vesselNote === 'harbour') {
      return 'Tutaj ta jednostka się nie zmieści (ląd, płycizna dla kila albo wrak) — wystartowała ze swojego miejsca: z portu, brzegu albo lądowiska.';
    }
    if (v.air) {
      return this.airHud ? aircraftHint(v.air, this.airHud) : '';
    }
    if (v.surf) {
      return this.surfHud ? surfHint(this.surfHud, v.surf === 'foil') : '';
    }
    if (v.motor) {
      const throttle = this.controls.throttle ?? 0;
      if (v.id === 'motoryacht') {
        return this.motorYachtHint(throttle);
      }
      if (this.controls.anchored) {
        return 'Skuter stoi na kotwicy — W (gaz) podnosi ją i rusza. Przy nabrzeżu na kotwicy naprawiasz kadłub.';
      }
      if (Math.abs(this.controls.rudder) > 0.5 && throttle < 0.2 && this.playerSpeed > 1) {
        return 'Bez gazu skuter prawie nie skręca — w zakręcie trzymaj gaz (W).';
      }
      if (throttle === 0 && this.playerSpeed < 0.3) {
        return 'W: gaz (trzymaj) · S: hamulec, potem wsteczny · A/D: kierownica · K: kotwica.';
      }
      return '';
    }
    if (v.iceboat) {
      return this.iceboatHint(v);
    }
    const ice = this.winter;
    const foil = this.foilInfo;
    if (foil?.splashdown) {
      return splashdownText(foil.splashdown, this.foilControl);
    }
    if (kind && b.airborne) {
      return kind === 'kite'
        ? 'W powietrzu! Trzymaj Spację — latawiec w zenicie niesie. Puść ją ok. 2 m nad wodą: latawiec skręci w stronę jazdy (Q/E wybiera stronę) i miękko wylądujesz.'
        : 'W powietrzu! Q = maszt do przodu (opuszcza dziób), E = do tyłu (podnosi). Ląduj lekko na rufę, nie na dziób.';
    }
    if (kind === 'kite' && b.landing === 'crash') {
      return 'Przed lądowaniem przekieruj latawiec w stronę jazdy — puść Spację nisko, nie na szczycie skoku.';
    }
    if (kind === 'windsurf' && b.landing === 'catapult') {
      return 'Maszt za długo z przodu — dziób wbił się w wodę. W locie wystarczy krótkie Q.';
    }
    if (kind === 'windsurf' && b.landing === 'crash') {
      return 'Za stromo na rufę — w locie trzymaj deskę bardziej płasko (krótkie Q).';
    }
    if (kind === 'kite' && this.playerCapsized) {
      return 'Latawcem rzuciło — w szkwale odpuść bar (S) albo trzymaj latawiec bliżej krawędzi okna.';
    }
    if (kind && performance.now() < this.gearNoteUntil) {
      return 'Najpierw się zatrzymaj — rozmiar latawca / żagla zmienisz tylko na postoju (jak na plaży).';
    }
    if (kind && b.swimming) {
      const rig = kind === 'kite' ? 'latawiec' : 'pędnik';
      const light = v.minWindKnots > 0 && this.deckWindKnots < v.minWindKnots;
      return light
        ? `Głęboka woda i za słaby wiatr na latawiec: płyń z deską (W/S, A/D obrót) na płyciznę albo w miejsce z lepszym wiatrem.`
        : `Głęboka woda: płyń z deską (W/S, A/D obrót) albo postaw ${rig} klawiszem G.`;
    }
    if (v.minWindKnots > 0 && !this.playerKiteUp) {
      const now = Math.floor(this.deckWindKnots);
      if (this.deckWindKnots < v.minWindKnots) {
        const where = ice ? 'po lodzie' : 'płycizną albo plażą';
        return b.walking
          ? `Za słaby wiatr na latawiec (${now} z min. ${v.minWindKnots} kn) — przejdź ${where} w bardziej otwarte miejsce (W/S idź, A/D obrót).`
          : `Za słaby wiatr na latawiec: potrzeba min. ${v.minWindKnots} kn, teraz ${now} kn.`;
      }
    }
    if (kind === 'kite' && b.walking && b.ashore && b.kiteUp) {
      return 'Na plaży z latawcem w górze: trzymaj go w zenicie (Z albo T), W/S idź, A/D obrót — wejdź do wody i ruszaj.';
    }
    if (kind && b.walking) {
      const rig = kind === 'kite' ? 'latawiec' : 'pędnik';
      if (b.ashore) {
        return ice
          ? `Na brzegu: W/S idź, A/D obrót. Wejdź na lód i postaw ${rig} klawiszem G.`
          : `Na plaży: W/S idź, A/D obrót. Wejdź do wody i postaw ${rig} klawiszem G.`;
      }
      return ice
        ? `Stoisz na lodzie: W/S idziesz, A/D obrót, G stawia ${rig}.`
        : `Stoisz w płytkiej wodzie: W/S brodzisz, A/D obrót, G stawia ${rig}.`;
    }
    if (v.minWindKnots > 0 && !this.playerKiteUp) {
      if (ice) {
        return this.controls.rigDown ? 'Latawiec leży na lodzie — postaw go klawiszem G.' : 'Latawiec startuje z lodu…';
      }
      return this.controls.rigDown ? 'Latawiec leży na wodzie — postaw go klawiszem G.' : 'Latawiec startuje z wody…';
    }
    if (kind === 'windsurf' && this.playerCapsized) {
      return 'Katapulta! Żagiel za mocno dociągnięty na ten wiatr — luzuj szot (S).';
    }
    if (kind === 'windsurf' && b.rigDown) {
      if (ice) {
        return this.controls.rigDown ? 'Pędnik leży na lodzie — postaw go klawiszem G.' : 'Stawiasz pędnik…';
      }
      return this.controls.rigDown
        ? 'Pędnik leży w wodzie — wyciągnij go klawiszem G. Bez kotwicy: na płyciźnie stoisz, na głębokiej wodzie dryfujesz.'
        : 'Wyciągasz pędnik z wody…';
    }
    if (kind === 'kite' && b.kiteUp && b.kiteElevation >= 80 && this.controls.zenith) {
      return ice
        ? 'Latawiec w zenicie — stoisz na lodzie. Z = sprowadź go niżej.'
        : 'Latawiec w zenicie — stoisz (na głębokiej wodzie dryfujesz). Z = sprowadź go niżej.';
    }
    if (kind === 'kite' && b.kiteUp && b.sideMatch < 0.3) {
      return 'Latawiec po złej stronie okna — skręć go barem (Q/E) w górę i przeprowadź nad głową na stronę, w którą płyniesz (T = autopilot).';
    }
    if (kind === 'kite' && b.kiteUp && !this.autoTrim && b.kitePower < 0.35 && b.kiteElevation < 80) {
      return 'Latawiec wysoko — słabo ciągnie. Skręć go barem (Q/E) nosem w dół po stronie jazdy; leci tam, gdzie ma nos, a na krawędzi okna sam staje.';
    }
    if (kind === 'kite' && b.edge > 0.45) {
      return 'Krawędź obciążona — Spacja: poślij latawiec w zenit i wyskocz!';
    }
    if (foil && !this.playerCapsized && !b.rigDown && !b.walking && !b.swimming) {
      const hint = foilHint(foil, this.foilControl);
      if (hint) {
        return hint;
      }
    }
    if (kind === 'windsurf' && b.ramp > 0.55 && this.playerPlaning) {
      return 'Fala przed dziobem — Spacja: wybicie!';
    }
    if (!kind && this.playerCapsized) {
      return 'Wywrotka! Szoty poluzowane — po postawieniu łodzi wybieraj je stopniowo, a w szkwale zrefuj grota (Shift+G).';
    }
    if (isMultihull(v) && v.capsizeDeg !== undefined && Math.abs(this.playerHeelDeg) >= v.capsizeDeg * 0.7) {
      return v.hulls === 3
        ? 'Pływak wysoko w powietrzu — luzuj szoty (S) albo odpadnij, bo trimaran się wywróci!'
        : 'Kadłub wysoko w powietrzu — luzuj grota (S) albo odpadnij, bo się wywrócisz!';
    }
    if (v.engine && !this.controls.engineOn && this.deckWindKnots < 5 && !this.controls.anchored) {
      return this.controls.engineDown || v.inboard
        ? 'Flauta — uruchom silnik (P) i dodaj gazu (R).'
        : 'Flauta — opuść silnik (O), uruchom go (P) i dodaj gazu (R).';
    }
    const lever = this.controls.throttle ?? 0;
    if (v.engine && this.controls.engineOn && lever < 0 && !this.controls.anchored) {
      return this.playerReversing
        ? 'Cofasz: ster działa odwrotnie i słabiej — D kieruje rufę w prawo, A w lewo. R: z powrotem na luz.'
        : 'Wsteczny: najpierw hamuje, potem łódź powoli się cofa. R: z powrotem na luz.';
    }
    if (v.engine && this.controls.engineOn && lever === 0) {
      return 'Silnik pracuje na luzie — R: naprzód, V: wsteczny.';
    }
    const rig = this.gearRig;
    return rig && b.gearIdx >= 0 ? gearHint(rig, b.gearIdx, this.deckWindKnots) : '';
  }

  private motorYachtHint(throttle: number): string {
    if (this.controls.anchored) {
      return 'Motorówka stoi na kotwicy — W (manetka naprzód) podnosi ją i rusza. Przy nabrzeżu na kotwicy naprawiasz kadłub.';
    }
    if (this.playerReversing) {
      return 'Cofasz: ster działa odwrotnie i słabiej — D kieruje rufę w prawo, A w lewo. X: luz.';
    }
    if (throttle < 0 && this.playerSpeed > 0.5) {
      return 'Wsteczny: śruby najpierw mocno hamują, potem jacht powoli się cofa. X: luz.';
    }
    if (Math.abs(this.controls.rudder) > 0.5 && this.playerSpeed > 9) {
      return 'Przy tej prędkości motorówka skręca szerokim łukiem — zwolnij (S), żeby zawrócić ciaśniej.';
    }
    if (throttle === 0 && this.playerSpeed < 0.3) {
      return 'W/S: manetka naprzód / wstecz (zostaje, gdzie ją ustawisz) · X: luz · A/D: ster · K: kotwica.';
    }
    return '';
  }

  /** Iceboat deck hints: parking, the sail, irons, hiking, skidding and how it stops. */
  private iceboatHint(v: VesselSpec): string {
    const capsize = v.capsizeDeg ?? 30;
    if (this.playerCapsized) {
      return 'Bojer się położył! Nawietrzna płoza poszła za wysoko — po postawieniu luzuj szot (S) w szkwałach albo włącz auto-szot (T).';
    }
    if (this.controls.anchored) {
      return 'Bojer stoi na hamulcu postojowym — K go zwalnia. Przy nabrzeżu na hamulcu naprawiasz kadłub.';
    }
    if (this.controls.main.deploy < 0.05) {
      return 'Postaw żagiel (G) i wybierz szot (W). Bojer ruszy tylko z dala od linii wiatru.';
    }
    if (Math.abs(this.playerHeelDeg) > 0.6 * capsize) {
      return 'Nawietrzna płoza w górze! Luzuj szot (S) albo odpadnij, zanim bojer się położy.';
    }
    if (this.playerSpeed > 6 && Math.abs(this.controls.rudder) > 0.45) {
      return 'Przy takiej prędkości płozy łatwo tracą przyczepność — skręcaj łagodnie, inaczej bojer wpada w poślizg.';
    }
    if (this.pointOfSail === 'irons') {
      return this.playerSpeed < 0.6
        ? 'W linii wiatru żagiel łopocze — odpadnij (A/D): stojący bojer załoga obraca powoli.'
        : 'Ostrzysz w linię wiatru: żagiel łopocze i bojer hamuje — tak się zatrzymuje bojer.';
    }
    if (this.controls.main.sheet < 0.08 && this.playerSpeed > 2) {
      return 'Bojer sunie siłą rozpędu — hamujesz tylko ostrząc do wiatru (z wybranym szotem).';
    }
    return '';
  }

  /** How a foiling craft takes power off: its rig (windfoil, wing), the kite's bar, or the sails. */
  get foilControl(): FoilControl {
    const kind = this.boardKind;
    return kind === 'kite' ? 'kite' : kind ? 'rig' : 'sails';
  }

  /** The foil flies too close to breaking the surface (the deck warns). */
  get foilTooHigh(): boolean {
    return !!this.foilInfo && foilTooHigh(this.foilInfo);
  }

  /** The deck's chip while a multihull flies a hull (null otherwise). */
  get playerFlying(): string | null {
    const v = this.vessel;
    if (this.playerCapsized || !hullFlying(v, this.playerHeelDeg) || this.foilInfo?.foiling) {
      return null;
    }
    return v.hulls === 3 ? 'PŁYWAK W GÓRZE' : 'KADŁUB W GÓRZE';
  }

  /** Windsurf / kite (on water or on skates): board controls instead of rudder, jib and anchor. */
  get boardKind(): BoardKind | null {
    const v = this.playerVessel;
    if (v === 'kitefoil') {
      return 'kite';
    }
    if (v === 'windfoil') {
      return 'windsurf';
    }
    if (v === 'wingfoil') {
      return 'wing';
    }
    return v === 'kite' || v === 'ice_kite' ? 'kite' : v === 'windsurf' || v === 'ice_windsurf' ? 'windsurf' : null;
  }

  /** The rig whose size the rider picks (kite, windsurf sail; their foil boards too). The wing has its own sizes. */
  get gearRig(): GearRig | null {
    const kind = this.boardKind;
    return kind === 'kite' || kind === 'windsurf' ? kind : null;
  }

  /** The kite / sail size picked, e.g. "Latawiec 12 m²" (empty until the server reports one). */
  get gearText(): string {
    const rig = this.gearRig;
    const idx = this.boardInfo.gearIdx;
    return rig && idx >= 0 ? gearLabel(rig, idx) : '';
  }

  /** Smaller / bigger kite or sail: only for a stopped rider, else the deck says to stop first. */
  private changeGear(dir: -1 | 1, kind: GearRig): void {
    const idx = this.boardInfo.gearIdx;
    if (idx < 0 || this.boardInfo.airborne) {
      return;
    }
    if (this.playerSpeed > GEAR_STOPPED_SPEED) {
      this.gearNoteUntil = performance.now() + 3000;
      return;
    }
    const next = stepGear(kind, idx, dir);
    if (next === null) {
      return;
    }
    this.controls = { ...this.controls, gearIdx: next };
    this.recomputeAndDispatch();
    // The server applies it on the next tick; do not keep asking (it would swap again once stopped later).
    setTimeout(() => {
      this.controls = { ...this.controls, gearIdx: undefined };
      this.recomputeAndDispatch();
    }, 600);
  }

  private gearNoteUntil = 0;

  get mainSailLabel(): string {
    const kind = this.boardKind;
    if (kind === 'wing') {
      return 'Skrzydło';
    }
    if (kind && this.gearText) {
      return this.gearText;
    }
    return kind === 'kite' ? 'Latawiec' : kind === 'windsurf' || this.vessel.iceboat ? 'Żagiel' : 'Grot';
  }

  get mainSheetLabel(): string {
    const kind = this.boardKind;
    return kind === 'kite' ? 'Moc' : kind === 'windsurf' || kind === 'wing' || this.vessel.iceboat ? 'Szot' : 'Talia';
  }

  get keyboardEnabled(): boolean {
    return this.started && !this.showLakeBrowser && !this.showVesselPicker;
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

    this.store
      .select(selectSeason)
      .pipe(takeUntilDestroyed(this.destroyRef))
      .subscribe((season) => (this.season = season));

    // Just in (no boat yet): first the lake, then the craft, and only then is the boat launched.
    this.store
      .select(selectLobby)
      .pipe(takeUntilDestroyed(this.destroyRef))
      .subscribe((lobby) => {
        if (lobby && this.onboarding === null) {
          this.onboarding = 'lake';
          this.pendingLake = null;
          this.showVesselPicker = false;
          this.openLakeBrowser();
        }
      });

    this.wind$.pipe(takeUntilDestroyed(this.destroyRef)).subscribe((wind) => {
      this.windDirection = wind.direction;
      this.windStrength = wind.strength;
    });

    combineLatest([this.boats$, this.store.select(selectPlayerBoatId)])
      .pipe(takeUntilDestroyed(this.destroyRef))
      .subscribe(([boats, playerBoatId]) => this.onSnapshot(boats, playerBoatId));

    combineLatest([this.sharedMarks$, this.myMarks$])
      .pipe(takeUntilDestroyed(this.destroyRef))
      .subscribe(([shared, mine]) => (this.marks = visibleMarks(shared, mine)));

    this.store
      .select(selectCrewView)
      .pipe(takeUntilDestroyed(this.destroyRef))
      .subscribe((view) => {
        this.crewView = view;
        // A new outcome (seq grows): say it once.
        if (view?.notice && view.notice.seq !== this.lastNoticeSeq) {
          this.lastNoticeSeq = view.notice.seq;
          this.showCrewToast(crewMessage(view.notice.code, view.notice.name));
        }
      });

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
    if (this.crewToastTimer !== null) {
      clearTimeout(this.crewToastTimer);
    }
  }

  private onSnapshot(boats: BoatState[], playerBoatId: string | null): void {
    this.playerBoatId = playerBoatId;
    this.boats = boats;
    // Crew aboard other boats are players too (their own boats are out of the water).
    const crew: BoatState[] = boats.flatMap((b) =>
      (b.crew ?? []).map((m) => ({ boatId: m.id, name: m.name, kills: m.kills, deaths: m.deaths, x: b.x, y: b.y, heading: 0, speed: 0, rudder: 0, sailTrim: 0 })),
    );
    this.players = [...boats.filter((boat) => !boat.bot), ...crew]
      .sort((a, b) => (b.kills ?? 0) - (a.kills ?? 0) || (a.deaths ?? 0) - (b.deaths ?? 0));
    const player = playerBoatId ? boats.find((b) => b.boatId === playerBoatId) : undefined;
    const carrier = carrierOf(boats, playerBoatId) ?? null;
    if (this.aboardBoat && !carrier && player) {
      // Off the boat we rode: ours is back alongside, at rest (sails down, anchored).
      this.resetControls();
    }
    this.aboardBoat = carrier;
    this.myCrew = player?.crew ?? [];
    this.myPlaces = crewPlaces(player?.vessel);
    // The guns' reload is the boat's (whoever fired): follow the server's.
    const gunBoat = carrier ?? player;
    if (gunBoat?.reloadMs) {
      this.fireReadyAt = Math.max(this.fireReadyAt, performance.now() + gunBoat.reloadMs);
    }
    if (!player) {
      return;
    }
    this.playerHeading = player.heading;
    this.playerSpeed = player.speed;
    this.playerX = player.x;
    this.playerY = player.y;
    this.playerHealth = player.health ?? 100;
    this.playerRepairing = player.repairing ?? false;
    this.playerKiteUp = player.kiteUp ?? true;
    const capsized = player.capsized ?? false;
    if (capsized && !this.playerCapsized && !this.boardKind) {
      // Knocked down: let both sheets fly so the boat does not go straight back
      // over once it is righted (the server keeps no memory of the old trim).
      this.controls = {
        ...this.controls,
        main: { ...this.controls.main, sheet: 0 },
        jib: { ...this.controls.jib, sheet: 0 },
      };
      this.recomputeAndDispatch();
    }
    this.playerCapsized = capsized;
    this.playerPlaning = player.planing ?? false;
    this.playerReversing = player.reversing === true;
    this.boardInfo = this.boardInfoOf(player);
    this.foilInfo = foilDeckInfo(vesselOf(player.vessel), player);
    this.vesselLockMs = player.vesselLockMs ?? 0;
    const vessel = (player.vessel ?? 'sloop') as VesselClass;
    if (vessel !== this.playerVessel) {
      this.playerVessel = vessel;
      // New craft launched from a harbour: start from a clean helm.
      this.resetControls();
    }
    this.syncSeasonVessel(vessel);
    this.playerHeelDeg = player.heel ?? 0;
    this.playerWindDir = player.windDir ?? null;
    this.playerWindKnots = player.windKnots ?? null;
    const sunk = player.sunk ?? false;
    if (this.playerWasSunk && !sunk) {
      // Respawned: the server put the boat back at anchor with sails down.
      this.resetControls();
    }
    this.playerWasSunk = sunk;
    this.playerBoat = player;
    this.updateAirHud();
    this.updateSurfHud();
    this.refreshPumpDeck();
  }

  /** The surfer panel's numbers: the server's wave, state and foil. */
  private updateSurfHud(): void {
    const b = this.playerBoat;
    this.surfHud = this.vessel.surf && b
      ? surfHud(b.surf, b.surfHeight, b.surfWave, b.surfCatch, b.foilHeight, b.surfNote, this.vessel.surf === 'foil', b.surfDir)
      : null;
  }

  /** The aircraft panel's numbers: the server's flight state and our own levers. */
  private updateAirHud(): void {
    const air = this.vessel.air;
    this.airHud = air ? aircraftHud(air, this.playerBoat, this.controls) : null;
  }

  /**
   * Once per lake: if the server launched us in another craft than the one
   * we keep for this lake's season (a fresh session lands on a frozen lake
   * with the ice counterpart of the summer choice), ask for ours.
   */
  private syncSeasonVessel(vessel: VesselClass): void {
    const lake = this.currentLakeId;
    if (!lake || lake === this.vesselSyncedLake || this.connectionState !== 'live') {
      return;
    }
    this.vesselSyncedLake = lake;
    const wanted = this.preferredFor(this.season);
    if (wanted !== vessel) {
      this.store.dispatch(SimulationActions.chooseVessel({ vessel: wanted }));
    }
  }

  /** The craft we sail in `season`: the one chosen there, else the counterpart of the other season's choice. */
  preferredFor(season: Season): VesselClass {
    if (season === 'winter') {
      return this.preferredIceVessel ?? vesselForSeason(this.preferredVessel, 'winter');
    }
    return this.preferredVessel;
  }

  private boardInfoOf(p: BoatState): BoardDeckInfo {
    const windDir = p.windDir ?? this.windDirection;
    const kiteAngle = p.kiteAngle ?? 0;
    const kiteElevation = p.kiteElevation ?? 0;
    return {
      kiteAngle,
      kiteElevation,
      kiteUp: p.kiteUp ?? false,
      rigDown: p.rigDown ?? false,
      rake: p.rake ?? 0,
      airborne: p.airborne ?? false,
      jumpHeight: p.jumpHeight ?? 0,
      ramp: p.ramp ?? 0,
      edge: p.edge ?? 0,
      landing: p.landing ?? null,
      lastJumpHeight: p.lastJumpHeight ?? 0,
      lastJumpAir: p.lastJumpAir ?? 0,
      bestJump: p.bestJump ?? 0,
      kitePower: kiteWindowPower(kiteAngle - (p.kiteWindowShift ?? 0), kiteElevation),
      sideMatch: kiteSideMatch(kiteAngle, p.heading, windDir),
      travelSide: relToDownwind(p.heading, windDir) >= 0 ? 1 : -1,
      walking: p.walking ?? false,
      ashore: p.ashore ?? false,
      swimming: p.swimming ?? false,
      kiteHeading: p.kiteHeading ?? 0,
      kiteSteer: p.kiteSteer ?? 0,
      windowShift: p.kiteWindowShift ?? 0,
      gearIdx: p.gearIdx ?? -1,
      gearSize: p.gearSize ?? 0,
      gearFoil: p.gearFoil ?? false,
    };
  }

  // ---- Keyboard ---------------------------------------------------------------

  @HostListener('window:keydown', ['$event'])
  onKeyDown(event: KeyboardEvent): void {
    // Let text fields keep their own keystrokes.
    if (this.isTextInput(event.target)) {
      return;
    }
    const key = gameKey(event);
    // Arrows/space must never scroll the page during play.
    if (this.started && ['arrowup', 'arrowdown', 'arrowleft', 'arrowright', ' '].includes(key)) {
      event.preventDefault();
    }
    if (!this.keyboardEnabled) {
      return;
    }

    // Captain: Enter lets the oldest boarding request aboard, Esc turns it down.
    const request = this.crewView?.requests?.[0];
    if (request && (key === 'enter' || key === 'escape')) {
      event.preventDefault();
      if (!event.repeat) {
        this.answerBoarding({ id: request.id, accept: key === 'enter' });
      }
      return;
    }

    // F+1..4: the big headsails (genoa, code zero, gennaker, spinnaker), set
    // beside the jib or taken down again. With F held the digits are not the guns.
    if (this.pressed.has('f') && HEADSAIL_KEYS[key] && !this.aboardBoat) {
      event.preventDefault();
      if (!event.repeat) {
        this.toggleHeadsail(HEADSAIL_KEYS[key]);
      }
      return;
    }
    if (key === 'f' && !event.repeat && !this.pressed.has('f')) {
      // Where the jib was before this F: a combination puts it back (F alone unrolls it).
      this.fDownJibDeploy = this.controls.jib.deploy;
      this.fCombo = false;
    }

    // Guns: 1 = port broadside, 2 = starboard. Charge while held, fire on release.
    // Crew man the guns of the boat they ride.
    const side = this.fireKeyToSide(key);
    if (side) {
      if (!vesselOf(this.aboardBoat ? this.aboardBoat.vessel : this.playerVessel).gunsPerSide) {
        return; // boards and the jet ski carry no guns
      }
      if (this.chargingSide === null && performance.now() >= this.fireReadyAt) {
        this.chargingSide = side;
        this.chargeStart = performance.now();
        this.chargeLevel = 0;
      }
      return;
    }

    // Crew: no helm, no marks (the server knows no boat of ours); L gets off.
    if (this.aboardBoat) {
      if (key === 'l' && !event.repeat) {
        this.disembark();
      }
      return;
    }

    // Marks, on every vessel: B / Shift+B drop one over the side, N removes our
    // nearest one, Shift+N all our private ones. Once per press, not per repeat.
    const markAction = markKeyAction(key, event.shiftKey || this.pressed.has('shift'));
    if (markAction) {
      const command = event.repeat ? null : markCommand(markAction, this.marks, this.playerBoatId, this.playerX, this.playerY);
      if (command) {
        this.store.dispatch(command);
      }
      return;
    }

    // The pump key (P, "pompuj") on every craft that pumps, in rhythm: a tap is
    // held a moment so it reaches the 20 Hz server; the deck's metronome times
    // it at once. Not Shift: tapped in rhythm it sets off the system's sticky
    // keys. Not Ctrl: with W held it is Ctrl+W, which closes the browser tab.
    // P's other use, the engine, is on no craft that pumps.
    const rhythm = pumpRhythmOf(this.vessel);
    if (key === 'p' && rhythm) {
      if (!event.repeat) {
        this.pumpUntil = performance.now() + this.JUMP_TAP_MS;
        this.pumpStroke();
      }
      this.pressed.add(key);
      return;
    }

    const board = this.boardKind;
    if (board) {
      switch (key) {
        case 'g': // raise / drop the rig, relaunch / drop the kite
          if (!event.repeat) {
            this.controls = { ...this.controls, rigDown: !this.controls.rigDown };
            this.recomputeAndDispatch();
          }
          return;
        case 'z': // kite: park it in the zenith
          if (board === 'kite' && !event.repeat) {
            this.controls = { ...this.controls, zenith: !this.controls.zenith };
            this.recomputeAndDispatch();
          }
          return;
        case ' ': // jump (kite: hold = kite at 12); the windfoil and the wingfoil pump with it too
          if (!event.repeat) {
            this.jumpUntil = performance.now() + this.JUMP_TAP_MS;
            if (board !== 'kite' && rhythm) {
              this.pumpStroke();
            }
          }
          this.pressed.add(key);
          return;
        case 'x': // let the sail go / push the bar all the way out
          this.controls =
            board === 'kite'
              ? { ...this.controls, bar: 0 }
              : { ...this.controls, main: { ...this.controls.main, sheet: 0 } };
          this.recomputeAndDispatch();
          return;
        case 'm': // kite: ride switch (toeside, back to the kite) or heelside again; a windsurf has no jib
          if (board === 'kite' && !event.repeat) {
            this.controls = { ...this.controls, switchStance: !this.controls.switchStance };
            this.recomputeAndDispatch();
          }
          return;
        case ',': // smaller kite / sail (only when stopped)
        case '.': { // bigger kite / sail (the wingfoil's wing has no size keys)
          const rig = this.gearRig;
          if (!event.repeat && rig) {
            this.changeGear(key === ',' ? -1 : 1, rig);
          }
          return;
        }
        case 'k': // no anchor on a board
          return;
      }
    }

    const air = this.vessel.air;
    if (air) {
      switch (key) {
        case 'x': // the levers that stay put back to a hover / idle
          if (!event.repeat) {
            this.controls = neutralAircraft(this.controls, air);
            this.recomputeAndDispatch();
          }
          return;
        case 'k': // nothing of a boat's to work: no anchor, sails, trim, outboard or kite
        case 't':
        case 'm':
        case 'g':
        case 'f':
        case 'q':
        case 'e':
        case 'o':
        case 'p':
        case 'r':
        case 'v':
        case 'z':
          return;
      }
    }

    if (this.vessel.surf) {
      switch (key) {
        case ' ': // pop up
          if (!event.repeat) {
            this.jumpUntil = performance.now() + this.JUMP_TAP_MS;
          }
          this.pressed.add(key);
          return;
        case 'g': // no sails, no anchor, no motor (the foil board pumps with P, above)
        case 'f':
        case 'e':
        case 'q':
        case 'o':
        case 'p':
        case 'r':
        case 'v':
        case 'z':
        case 't':
        case 'm':
        case 'k':
          return;
      }
    }

    if (this.vessel.motor) {
      switch (key) {
        case 'x': // the motor yacht's lever to neutral (the jet ski's springs back by itself)
          if (this.vessel.id === 'motoryacht' && !event.repeat) {
            this.controls = { ...this.controls, throttle: 0 };
            this.recomputeAndDispatch();
          }
          return;
        case 't': // nothing to trim
        case 'm':
          return;
      }
    }

    if (this.vessel.engine) {
      switch (key) {
        case 'o': // lower / raise the outboard (raising it stops it); an inboard has nothing to lower
          if (!event.repeat && !this.vessel.inboard) {
            const down = !this.controls.engineDown;
            this.controls = { ...this.controls, engineDown: down, engineOn: down && !!this.controls.engineOn };
            this.recomputeAndDispatch();
          }
          return;
        case 'p': // start / stop (an outboard only when lowered into the water)
          if (!event.repeat && (this.controls.engineDown || this.vessel.inboard)) {
            this.controls = { ...this.controls, engineOn: !this.controls.engineOn };
            this.recomputeAndDispatch();
          }
          return;
        case 'r': // lever up: full astern -> half astern -> neutral -> half -> full ahead
        case 'v': // lever down (from neutral: half astern, then full astern)
          if (!event.repeat) {
            this.controls = { ...this.controls, throttle: stepOutboardThrottle(this.controls.throttle, key === 'r') };
            this.recomputeAndDispatch();
          }
          return;
      }
    }

    switch (key) {
      case 'x': // dump the mainsheet completely and instantly
        this.controls = { ...this.controls, main: { ...this.controls.main, sheet: 0 } };
        this.recomputeAndDispatch();
        return;
      case 'k': // toggle the anchor
        event.preventDefault();
        // A held key auto-repeats: toggle once per press, not 30 times a second
        // (that flickered the anchor and flooded the server with messages).
        if (!event.repeat) {
          this.controls = { ...this.controls, anchored: !this.controls.anchored };
          this.recomputeAndDispatch();
        }
        return;
      case 't': // auto-trim assist
        if (!event.repeat) {
          this.autoTrim = !this.autoTrim;
        }
        return;
      case 'm': {
        if (event.repeat) {
          return;
        }
        // Pole the jib out on the side opposite the main ("na motyla") on a run, or take it back.
        const wing = toggleWinged(this.controls, this.playerHeading, this.apparentWindDir, this.winged);
        if (wing !== null) {
          this.winged = wing;
          const boom = this.controls.main.side || 1;
          this.controls = { ...this.controls, winged: wing, jib: { ...this.controls.jib, side: wing ? -boom : boom } };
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
    const key = gameKey(event);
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

  /**
   * False while the page has no keyboard focus: the keys go elsewhere (another
   * window, the address bar, a system prompt such as Windows' sticky keys after
   * five Shift presses) and the deck says to click the game, instead of the
   * player thinking the game stopped listening and reloading.
   */
  pageFocused = typeof document === 'undefined' || document.hasFocus();

  @ViewChild('gameArea') private gameArea?: ElementRef<HTMLElement>;

  /**
   * Takes the keyboard for the game: on a press anywhere in the game area, at
   * the end of the onboarding and when a picker closes. The 3D view cancels
   * its presses (a drag orbits the camera), so a click on the lake never moved
   * the focus. In Edge the keys could stay where the login and the pickers
   * left them, and only a reload brought the helm back.
   */
  focusGame(): void {
    if (typeof document === 'undefined') {
      return;
    }
    const active = document.activeElement as HTMLElement | null;
    if (active && active !== document.body && this.isTextInput(active)) {
      active.blur();
    }
    if (!document.hasFocus()) {
      window.focus?.();
    }
    const area = this.gameArea?.nativeElement;
    if (area && document.activeElement !== area) {
      area.focus({ preventScroll: true });
    }
  }

  @HostListener('window:blur')
  onBlur(): void {
    this.pageFocused = false;
    this.releaseKeys();
  }

  @HostListener('window:focus')
  onFocus(): void {
    this.pageFocused = true;
    this.releaseKeys();
  }

  // Alt-tab, a hidden tab, the window regaining focus: a keyup may never have
  // arrived, so forget every held key instead of steering on a stuck one.
  releaseKeys(): void {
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

  // ---- Marks (2D map clicks) ----------------------------------------------------

  /** A click on the 2D map: drop a mark there (Shift: a shared one). */
  onPlaceMark(placement: MarkPlacement): void {
    this.store.dispatch(SimulationActions.placeMark({ shared: placement.shared, x: placement.x, y: placement.y }));
  }

  /** A right click on one of our own marks on the 2D map. */
  onRemoveMark(id: string): void {
    this.store.dispatch(SimulationActions.removeMark({ id }));
  }

  private fireSalvo(): void {
    const side = this.chargingSide;
    if (!side) {
      return;
    }
    const power = this.chargeLevel;
    this.chargingSide = null;
    this.chargeLevel = 0;
    // A manned battery reloads faster (the snapshots then keep it in step with the server).
    const hands = (this.aboardBoat ?? this.boats.find((b) => b.boatId === this.playerBoatId))?.crew?.length ?? 0;
    this.fireReadyAt = performance.now() + BASE_RELOAD_MS * reloadFactor(hands);
    this.store.dispatch(SimulationActions.fire({ side, power }));
  }

  // ---- Crew -----------------------------------------------------------------------

  /** The line over the lake: the latest outcome, else what a click on the boat under the pointer would do. */
  get crewHint(): string {
    if (this.crewToast) {
      return this.crewToast;
    }
    const boat = this.hoverBoatId ? this.boats.find((b) => b.boatId === this.hoverBoatId) : undefined;
    if (!boat) {
      return '';
    }
    const me = this.boats.find((b) => b.boatId === this.playerBoatId);
    const refusal = boardingRefusal(me, boat, !!this.aboardBoat);
    return refusal ? crewMessage(refusal, boat.name) : `Kliknij, aby poprosić o wejście na pokład łodzi ${boat.name ?? ''}`;
  }

  /** Wind at the boat we ride, display knots. */
  get crewWindKnots(): number {
    return displayKnots(this.aboardBoat?.windKnots ?? this.windStrength);
  }

  onBoatHover(boatId: string | null): void {
    this.hoverBoatId = boatId;
  }

  /** A click on another boat: ask to board it, or say why not. */
  onBoatClick(boatId: string): void {
    const boat = this.boats.find((b) => b.boatId === boatId);
    if (!boat) {
      return;
    }
    const refusal = boardingRefusal(this.boats.find((b) => b.boatId === this.playerBoatId), boat, !!this.aboardBoat);
    if (refusal) {
      this.showCrewToast(crewMessage(refusal, boat.name));
      return;
    }
    this.store.dispatch(SimulationActions.requestBoarding({ boatId }));
  }

  answerBoarding(answer: { id: string; accept: boolean }): void {
    this.store.dispatch(SimulationActions.answerBoarding({ boatId: answer.id, accept: answer.accept }));
  }

  cancelBoarding(): void {
    this.store.dispatch(SimulationActions.cancelBoarding());
  }

  putOffCrew(boatId: string): void {
    this.store.dispatch(SimulationActions.putOffCrew({ boatId }));
  }

  disembark(): void {
    this.store.dispatch(SimulationActions.disembark());
  }

  private showCrewToast(text: string): void {
    this.crewToast = text;
    if (this.crewToastTimer !== null) {
      clearTimeout(this.crewToastTimer);
    }
    this.crewToastTimer = setTimeout(() => {
      this.crewToastTimer = null;
      this.crewToast = '';
    }, this.CREW_TOAST_MS);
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
    if (this.onboarding === 'lake') {
      return; // just in: a lake has to be chosen first
    }
    this.showLakeBrowser = false;
    this.showCreatePanel = false;
    this.focusGame();
  }

  /**
   * Onboarding step 1 done: the lake is chosen (to join or to create) and its
   * season decides the craft on offer; step 2 is the picker. Nothing is sent
   * until a craft is picked.
   */
  private pickCraftFor(lake: PendingLake, season: Season): void {
    this.pendingLake = lake;
    this.pendingSeason = season;
    this.onboarding = 'vessel';
    this.showLakeBrowser = false;
    this.showCreatePanel = false;
    this.openVesselPicker();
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
    if (this.onboarding === 'lake') {
      this.pickCraftFor({ join: lakeId }, this.lakes.find((l) => l.id === lakeId)?.season ?? 'summer');
      return;
    }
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
    this.createWeatherStart = null;
    this.createWeatherRegime = 'fair';
    this.createSeason = 'summer';
    this.showCreatePanel = true;
  }

  /** "Pora roku": winter has no thunderstorms to fix the weather to (heavy snow showers instead). */
  setCreateSeason(season: Season): void {
    this.createSeason = season;
    if (season === 'winter' && this.createWeatherRegime === 'thunderstorm') {
      this.createWeatherRegime = 'showers';
    }
  }

  backToBrowser(): void {
    this.showCreatePanel = false;
  }

  createLake(): void {
    const create = {
      size: this.createSize,
      bots: this.createBots,
      windDirection: this.createWind,
      name: this.createName.trim(),
      weather: this.createWeatherSettings(),
      season: this.createSeason,
    };
    if (this.onboarding === 'lake') {
      this.pickCraftFor({ create }, this.createSeason);
      return;
    }
    this.store.dispatch(SimulationActions.createLake(create));
    this.resetControls();
    this.closeLakeBrowser();
  }

  private createWeatherSettings(): WeatherSettings {
    if (this.createWeatherMode === 'fixed') {
      return { mode: 'fixed', regime: this.createWeatherRegime };
    }
    return this.createWeatherStart
      ? { mode: 'dynamic', pace: this.createWeatherPace, regime: this.createWeatherStart }
      : { mode: 'dynamic', pace: this.createWeatherPace };
  }

  get createSizeLabel(): string {
    return this.sizeColumns.find((col) => col.size === this.createSize)?.label ?? '';
  }

  get createSizeHint(): string {
    return this.sizeColumns.find((col) => col.size === this.createSize)?.hint ?? '';
  }

  // ---- Auth ---------------------------------------------------------------------

  onAuthenticated(): void {
    this.authNotice = '';
    this.enterGame(true);
    // The login form goes with its fields: take the keyboard for the game.
    setTimeout(() => this.focusGame());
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

  toggleSettings(): void {
    this.showSettings = !this.showSettings;
    (document.activeElement as HTMLElement | null)?.blur();
  }

  openVesselPicker(): void {
    this.showVesselPicker = true;
    this.pressed.clear();
    (document.activeElement as HTMLElement | null)?.blur();
  }

  closeVesselPicker(): void {
    if (this.onboarding === 'vessel') {
      // Back to step 1: a different lake.
      this.showVesselPicker = false;
      this.onboarding = 'lake';
      this.pendingLake = null;
      this.openLakeBrowser();
      return;
    }
    this.showVesselPicker = false;
    this.focusGame();
  }

  /**
   * A craft picked in the picker: `here` launches it where the player is (the
   * server falls back to the harbour when it does not fit there), `here: false`
   * from the harbour / its landing site (the same craft: back there).
   */
  chooseVessel(vessel: VesselClass, here?: boolean): void {
    if (this.onboarding === 'vessel' && this.pendingLake) {
      // Step 2 done: the craft first (the server only remembers it), then the
      // lake - the boat is launched there with that craft.
      if (VESSELS[vessel]?.ice) {
        this.preferredIceVessel = vessel;
        saveVessel(ICE_VESSEL_KEY, vessel);
      } else {
        this.preferredVessel = vessel;
        saveVessel(VESSEL_KEY, vessel);
      }
      const lake = this.pendingLake;
      this.store.dispatch(SimulationActions.chooseVessel({ vessel }));
      this.store.dispatch('join' in lake ? SimulationActions.joinLake({ lakeId: lake.join }) : SimulationActions.createLake(lake.create));
      this.resetControls();
      this.onboarding = null;
      this.pendingLake = null;
      this.showVesselPicker = false;
      this.focusGame(); // the keys to the helm now, not where the pickers left them
      return;
    }
    // One choice per season: an ice craft is remembered for frozen lakes only.
    if (VESSELS[vessel]?.ice) {
      this.preferredIceVessel = vessel;
      saveVessel(ICE_VESSEL_KEY, vessel);
    } else {
      this.preferredVessel = vessel;
      saveVessel(VESSEL_KEY, vessel);
    }
    const same = vessel === this.playerVessel;
    if (here === true) {
      if (!same) {
        this.store.dispatch(SimulationActions.chooseVessel({ vessel, here: true }));
      }
    } else if (!same || here === false) {
      // A new craft from the harbour, or the same one back to port (an aircraft
      // on the ground: to its landing site), levers home.
      this.store.dispatch(SimulationActions.chooseVessel({ vessel, here: false }));
      if (same) {
        this.resetControls();
      }
    }
    this.showVesselPicker = false;
    this.focusGame();
  }

  /** "Tutaj": another craft, not in a fight, and no wreck (a wreck is towed to port). */
  canLaunchHere(v: VesselSpec): boolean {
    return v.id !== this.playerVessel && !(this.vesselLockMs > 0) && this.playerBoat?.sunk !== true;
  }

  hereTitle(v: VesselSpec): string {
    if (v.id === this.playerVessel) {
      return 'To już twoja jednostka';
    }
    if (this.vesselLockMs > 0) {
      return 'Jesteś w walce — zmiana jednostki za chwilę';
    }
    if (this.playerBoat?.sunk) {
      return 'Wrak wraca do portu — wybierz „W porcie”';
    }
    return 'Nowa jednostka tu, gdzie jesteś, tym samym kursem (gdy się tu nie zmieści: z portu)';
  }

  /** "W porcie": not in a fight; the same craft goes back there, though not out of the sky. */
  canLaunchAtSite(v: VesselSpec): boolean {
    return !(this.vesselLockMs > 0) && !(v.id === this.playerVessel && this.playerBoat?.flying === true);
  }

  siteLabel(v: VesselSpec): string {
    if (v.id === this.playerVessel) {
      return v.air ? 'Na lądowisko' : 'Do portu';
    }
    return v.air ? 'Z lądowiska' : 'W porcie';
  }

  siteTitle(v: VesselSpec): string {
    if (v.id === this.playerVessel) {
      return v.air ? 'Wróć na lądowisko (po wylądowaniu)' : 'Wróć do portu tą samą jednostką';
    }
    return v.air ? 'Start z lądowiska' : 'Wypłyń z portu (deski: z brzegu, surferzy: przy rafie)';
  }

  statDots(value: number): number[] {
    return [1, 2, 3, 4, 5].map((i) => (i <= value ? 1 : 0));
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

  /** The 3D view could not run the chosen quality (shader/WebGL2 failure). */
  onQualityFallback(quality: GraphicsQuality): void {
    this.graphicsQuality = quality;
    this.viewNotice = 'Twoja karta graficzna nie obsłużyła wyższej jakości grafiki — przełączyliśmy na niską.';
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
    this.releaseKeys();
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
      const preferred = this.preferredFor(this.season);
      if (preferred !== this.playerVessel) {
        this.store.dispatch(SimulationActions.chooseVessel({ vessel: preferred }));
      }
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
    if (this.ws.isOpen) {
      // Back from /about or /privacy: the socket stayed open, so no new
      // "connected" event will come - take it as live now.
      this.onConnectionStatus('connected');
    }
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
    if (this.aboardBoat) {
      return; // crew: the captain has the helm
    }
    const air = this.vessel.air;
    if (air) {
      this.controls = stepAircraft(
        this.controls,
        air,
        {
          left: this.pressed.has('a'),
          right: this.pressed.has('d'),
          ahead: this.pressed.has('w'),
          back: this.pressed.has('s'),
          up: this.pressed.has(' '),
          down: this.pressed.has('shift'),
        },
        dt,
      );
      this.recomputeAndDispatch();
      return;
    }
    if (this.vessel.surf) {
      const now = performance.now();
      this.controls = stepSurf(
        this.controls,
        {
          left: this.pressed.has('a'),
          right: this.pressed.has('d'),
          paddle: this.pressed.has('w'),
          stop: this.pressed.has('s'),
          pump: this.pressed.has('p') || now < this.pumpUntil,
        },
        dt,
      );
      const jump = this.pressed.has(' ') || now < this.jumpUntil;
      if (jump !== !!this.controls.jump) {
        this.controls = { ...this.controls, jump };
      }
      this.recomputeAndDispatch();
      return;
    }
    if (this.vessel.motor) {
      const left = this.pressed.has('a');
      const right = this.pressed.has('d');
      this.controls =
        this.vessel.id === 'motoryacht'
          ? stepMotorYacht(this.controls, { left, right, ahead: this.pressed.has('w'), astern: this.pressed.has('s') }, dt)
          : stepJetSki(this.controls, { left, right, gas: this.pressed.has('w'), brake: this.pressed.has('s') }, dt);
      this.recomputeAndDispatch();
      return;
    }
    if (this.vessel.iceboat) {
      const shift = this.pressed.has('shift');
      this.controls = stepIceboat(
        this.controls,
        {
          left: this.pressed.has('a'),
          right: this.pressed.has('d'),
          hoist: this.pressed.has('g') && !shift,
          lower: this.pressed.has('g') && shift,
          sheetIn: this.pressed.has('w'),
          sheetOut: this.pressed.has('s'),
        },
        { dt, autoTrim: this.autoTrim, heelDeg: this.playerHeelDeg, capsizeDeg: this.vessel.capsizeDeg ?? 30 },
      );
      this.recomputeAndDispatch();
      return;
    }
    const board = this.boardKind;
    if (board) {
      this.controls = stepBoard(
        this.controls,
        {
          left: this.pressed.has('a'),
          right: this.pressed.has('d'),
          powerUp: this.pressed.has('w'),
          powerDown: this.pressed.has('s'),
          q: this.pressed.has('q'),
          e: this.pressed.has('e'),
        },
        {
          dt,
          headingDeg: this.playerHeading,
          windDirectionDeg: this.helmWindDir,
          autoTrim: this.autoTrim,
          kind: board,
          walking: this.boardInfo.walking || this.boardInfo.swimming,
          airborne: this.boardInfo.airborne,
        },
      );
      const jump = this.pressed.has(' ') || performance.now() < this.jumpUntil;
      if (jump !== !!this.controls.jump) {
        this.controls = { ...this.controls, jump };
      }
      this.controls = this.withPumpKey(this.controls);
      this.recomputeAndDispatch();
      return;
    }
    const step = stepHelm(
      this.controls,
      {
        left: this.pressed.has('a'),
        right: this.pressed.has('d'),
        deployMain: this.pressed.has('g'),
        deployJib: this.vessel.hasJib && this.pressed.has('f') && !this.fCombo,
        reef: this.pressed.has('shift'),
        mainIn: this.pressed.has('w'),
        mainOut: this.pressed.has('s'),
        jibIn: this.vessel.hasJib && this.pressed.has('e'),
        jibOut: this.vessel.hasJib && this.pressed.has('q'),
      },
      {
        dt,
        headingDeg: this.playerHeading,
        windDirectionDeg: this.apparentWindDir,
        autoTrim: this.autoTrim,
        winged: this.winged,
        wardrobe: this.vessel.hasJib ? wardrobe(this.vessel.id) : undefined,
      },
    );
    this.winged = step.winged;
    this.controls = this.withPumpKey(step.controls);
    this.recomputeAndDispatch();
  }

  /** The pump key held, or a tap still on its way to the server: the lift control of a craft that pumps. */
  private withPumpKey(c: HelmControlState): HelmControlState {
    const lift = pumpRhythmOf(this.vessel) && (this.pressed.has('p') || performance.now() < this.pumpUntil) ? 1 : 0;
    return (c.lift ?? 0) === lift ? c : { ...c, lift };
  }

  /** A pump stroke from the keyboard: timed for the deck's metronome at once. */
  private pumpStroke(): void {
    const rhythm = pumpRhythmOf(this.vessel);
    if (rhythm) {
      this.pumpTracker.press(performance.now(), rhythm);
      this.refreshPumpDeck();
    }
  }

  /** The deck's pump metronome: shown while pumping helps, the same object while nothing changed. */
  private refreshPumpDeck(): void {
    const rhythm = pumpRhythmOf(this.vessel);
    this.pumpDeck = pumpDeck(rhythm && this.pumpHelps() ? rhythm : null, this.pumpTracker, performance.now(), this.pumpDeck);
  }

  /** Before the take-off and flying slowly (riding the foil surfboard: always), with the rig / sails up. */
  private pumpHelps(): boolean {
    if (this.aboardBoat || this.playerCapsized) {
      return false;
    }
    if (this.vessel.surf) {
      return this.surfHud?.state === 'riding';
    }
    const foil = this.foilInfo;
    if (!foil || !pumpUseful(foil)) {
      return false;
    }
    const b = this.boardInfo;
    return this.boardKind ? !b.rigDown && !b.walking && !b.swimming : this.controls.main.deploy > 0.05;
  }

  /** The craft's beat for the keyboard help: " (co ok. 0,6 s)", '' for a craft that does not pump. */
  get pumpBeatHelp(): string {
    const rhythm = pumpRhythmOf(this.vessel);
    return rhythm ? ` (co ok. ${beatText(rhythm)})` : '';
  }

  private recomputeAndDispatch(): void {
    let sailTrim: number;
    let heelLoad: number;
    const board = this.boardKind;
    if (this.vessel.motor || this.vessel.air || this.vessel.surf) {
      // Engine only (or an aircraft): no sails to read out, nothing for the wind to do.
      this.mainThrust = 0;
      this.jibThrust = 0;
      this.mainState = 'down';
      this.jibState = 'down';
      this.pointOfSail = classifyPointOfSail(betaOf(this.playerHeading, this.helmWindDir));
      this.heel = clamp(this.playerHeelDeg / 55, -1, 1);
      sailTrim = 0;
      heelLoad = 0;
    } else if (this.vessel.iceboat) {
      // The server works the sail in the apparent wind: it only needs the sheet.
      const d = iceboatDrive(this.controls, this.playerHeading, this.helmWindDir, this.vessel.noGoDeg);
      this.mainThrust = d.thrust;
      this.jibThrust = 0;
      this.mainState = d.state;
      this.jibState = 'down';
      this.pointOfSail = d.pointOfSail;
      this.heel = clamp(this.playerHeelDeg / (this.vessel.capsizeDeg ?? 30), -1, 1);
      sailTrim = d.sailTrim;
      heelLoad = d.sailTrim;
    } else if (board) {
      const rigUp = !this.controls.rigDown && !this.boardInfo.rigDown;
      const d = boardDrive(this.controls, board, this.playerHeading, this.helmWindDir, rigUp);
      this.mainThrust = d.thrust;
      this.jibThrust = 0;
      this.mainState = d.state;
      this.jibState = 'down';
      this.pointOfSail = d.pointOfSail;
      this.heel = clamp(this.playerHeelDeg / 55, -1, 1);
      sailTrim = d.sailTrim;
      heelLoad = d.heelLoad;
    } else {
      // Sails are trimmed to the wind they feel (apparent); the course name and
      // the polar stay relative to the true wind (podręcznik s. 31).
      // Up on a foil the boat sails in its own wind: at two or three times the
      // wind's speed it comes from far forward, and the hard-sheeted sails still
      // draw there - only much closer to the bow do they flog.
      const luffDeg = this.foilInfo?.foiling ? Math.min(this.vessel.noGoDeg, FOIL_LUFF_DEG) : this.vessel.noGoDeg;
      const drive = computeDrive(this.controls, this.playerHeading, this.apparentWindDir, this.vessel.hasJib, luffDeg);
      this.mainThrust = drive.mainThrust;
      this.jibThrust = drive.jibThrust;
      this.mainState = drive.mainState;
      this.jibState = drive.jibState;
      this.extraState = drive.extraState;
      this.pointOfSail = classifyPointOfSail(betaOf(this.playerHeading, this.helmWindDir), this.vessel.noGoDeg);
      this.heel = visualHeel(drive, this.playerHeading, this.helmWindDir);
      sailTrim = drive.sailTrim;
      heelLoad = drive.heelLoad;
      // Sail balance for the server: main drive minus jib drive (sent as rake).
      const balance = this.vessel.hasJib ? clamp(drive.mainThrust - Math.max(drive.jibThrust, drive.extraThrust), -1, 1) : 0;
      if (Math.abs((this.controls.rake ?? 0) - balance) > 0.01) {
        this.controls = { ...this.controls, rake: balance };
      }
    }

    const rudderRad = deg2rad(this.controls.rudder * MAX_RUDDER_DEG);
    const flow = Math.min(1, this.playerSpeed / 0.8);
    this.rudderWork = Math.abs(Math.sin(2 * rudderRad)) * flow;
    this.rudderBraking = !board && !this.vessel.motor && !this.vessel.iceboat && Math.abs(this.controls.rudder) > 0.78;

    const controls: HelmControlState = { ...this.controls, sailTrim, heelLoad };
    this.controls = controls;
    if (this.vessel.air) {
      this.updateAirHud(); // the levers move between snapshots
    }

    // Push to the store/WS when something meaningfully changed, and as a
    // heartbeat once a second (keeps the server in sync and the socket alive).
    const now = performance.now();
    const changed =
      Math.abs(controls.rudder - this.lastSent.rudder) > 0.004 ||
      Math.abs(controls.sailTrim - this.lastSent.sailTrim) > 0.004 ||
      Math.abs((controls.heelLoad ?? 0) - this.lastSent.heelLoad) > 0.004 ||
      controls.anchored !== this.lastSent.anchored ||
      boardKey(controls) !== this.lastSent.board;
    if (changed || now - this.lastSent.at >= this.CONTROLS_HEARTBEAT_MS) {
      this.lastSent = {
        rudder: controls.rudder,
        sailTrim: controls.sailTrim,
        heelLoad: controls.heelLoad ?? 0,
        anchored: controls.anchored,
        board: boardKey(controls),
        at: now,
      };
      this.store.dispatch(SimulationActions.controlsChanged({ controls }));
    }
  }

  // Reset the helm to the start-of-game state (sails down, anchored). Called on
  // login, on every lake change and after a respawn so client and server agree.
  private resetControls(): void {
    // Boards start with the rig / kite in the water and have no anchor.
    const fresh: HelmControlState = this.boardKind
      ? { ...freshControls(), anchored: false, rigDown: true, bar: DEFAULT_BAR, rake: 0, zenith: false, jump: false }
      : freshControls();
    this.controls = fresh;
    this.autoTrim = false;
    this.winged = false;
    this.pumpUntil = 0;
    this.pumpTracker.reset();
    this.pumpDeck = null;
    this.lastSent = {
      rudder: 0,
      sailTrim: 0,
      heelLoad: 0,
      anchored: fresh.anchored,
      board: boardKey(fresh),
      at: performance.now(),
    };
    this.store.dispatch(SimulationActions.controlsChanged({ controls: fresh }));
  }
}

/** Board fields that must reach the server when they change. */
function boardKey(c: HelmControlState): string {
  return [
    (c.rake ?? 0).toFixed(2),
    (c.kitePos ?? 0).toFixed(2),
    (c.kiteSteer ?? 0).toFixed(2),
    c.kiteAuto ? 1 : 0,
    c.rigDown ? 1 : 0,
    c.zenith ? 1 : 0,
    c.jump ? 1 : 0,
    c.walk ?? 0,
    c.engineDown ? 1 : 0,
    c.engineOn ? 1 : 0,
    (c.throttle ?? 0).toFixed(2),
    (c.lift ?? 0).toFixed(2),
    // The big headsail set and the wing: the server and the other players see them.
    c.extra?.kind && c.extra.deploy >= 0.05 ? c.extra.kind : '-',
    c.winged ? 1 : 0,
    c.switchStance ? 1 : 0,
    c.gearIdx ?? -1,
  ].join('|');
}

/** A lake chosen in the lobby: to join, or to create with these settings. */
type PendingLake = { join: string } | { create: Parameters<typeof SimulationActions.createLake>[0] };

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

/** The player's craft for open water, and for frozen lakes. */
const VESSEL_KEY = 'sailboats.vessel';
const ICE_VESSEL_KEY = 'sailboats.iceVessel';

/** A saved choice of that season (`ice`: an ice craft), or null. */
function loadVessel(key: string, ice: boolean): VesselClass | null {
  try {
    const saved = localStorage.getItem(key);
    if (saved && saved in VESSELS && !!VESSELS[saved as VesselClass].ice === ice) {
      return saved as VesselClass;
    }
  } catch {
    /* ignore */
  }
  return null;
}

function saveVessel(key: string, vessel: VesselClass): void {
  try {
    localStorage.setItem(key, vessel);
  } catch {
    /* storage unavailable: keep for this session only */
  }
}
