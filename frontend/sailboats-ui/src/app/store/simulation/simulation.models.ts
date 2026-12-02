/** Headsails of the keelboats and the big multihulls (features/simulation/helm/foresails.ts). */
export type ForesailKind = 'jib' | 'genoa' | 'code0' | 'gennaker' | 'spinnaker';

export interface BoatState {
  boatId: string;
  name?: string;
  x: number;
  y: number;
  heading: number;
  /** World units per second (the jet ski reaches about 6.5, the trimaran 11, the motor yacht 13.5). */
  speed: number;
  /** Helm -1 (port) .. +1 (starboard): the rudder, or the jet ski's handlebars and nozzle. */
  rudder: number;
  sailTrim: number;
  /** At anchor (jet ski: engine idling, it sits still). */
  anchored?: boolean;
  health?: number;
  sunk?: boolean;
  kills?: number;
  deaths?: number;
  bot?: boolean;
  /**
   * Server-computed heel in degrees, + = toward starboard, and the capsize
   * (knockdown) flag. Sail boats heel to leeward; on a windsurf it is the rig
   * load, signed to leeward too (the rig itself is drawn raked to windward);
   * the jet ski leans INTO its turns.
   */
  heel?: number;
  capsized?: boolean;
  /** True wind at this boat (direction it blows toward, knots): gusts, storm outflow, terrain shelter. */
  windDir?: number;
  windKnots?: number;
  /** Anchored at a harbour quay: the hull is being repaired. */
  repairing?: boolean;
  /** Vessel class (see features/simulation/vessels/vessel-catalog.ts). Missing = 'sloop'. */
  vessel?: VesselClass;
  /** Windsurf / dinghy / jet ski (above ~2.4 units/s) is planing (speed jump, spray). */
  planing?: boolean;
  /** Kite is in the air (false = kite down: too little wind or crashed). */
  kiteUp?: boolean;
  /** Milliseconds until this boat may switch vessel (0 = allowed). */
  vesselLockMs?: number;
  /**
   * Kite position on its wind window - a quarter sphere downwind of the rider
   * (radius = line length). Azimuth in degrees relative to the downwind
   * direction (`windDir`), + = clockwise seen from above, about ±90 at the
   * window edge; elevation 0..90 (90 = zenith).
   */
  kiteAngle?: number;
  kiteElevation?: number;
  /** Kite parked overhead (elevation >= ~80): almost no power. */
  kiteZenith?: boolean;
  /** Windsurf rig / kite lying in the water (boards have no anchor). */
  rigDown?: boolean;
  /** Windsurf rig rake -1..1: + = mast tilted toward the stern (luff up), - = toward the bow (bear away). */
  rake?: number;
  /** Board in the air (kite: sent through the zenith; windsurf: popped off a wave). */
  airborne?: boolean;
  /** Height above the water in metres (1 world unit ~ 5 m). */
  jumpHeight?: number;
  /** Board pitch in the air, degrees, + = nose up (windsurf). */
  jumpPitch?: number;
  /** Windsurf: wave face ahead 0..1 (pop now for a ramp jump). */
  ramp?: number;
  /** Kite: edge tension 0..1 (loaded edge = higher pop). */
  edge?: number;
  /** Landing verdict for a few seconds after touchdown, else null. */
  landing?: LandingKind | null;
  lastJumpHeight?: number;
  lastJumpAir?: number;
  /** Best landed jump of this life, metres. */
  bestJump?: number;
  /** Board rider on foot (rig down, standing in the shallows or on a beach). */
  walking?: boolean;
  /** On the sand (not in the water). */
  ashore?: boolean;
  /** Board rider swimming the board in deep water (rig / kite down). */
  swimming?: boolean;
  /**
   * Kite flight on the window seen from behind the rider (looking downwind):
   * where its leading edge points, degrees (0 = up to the zenith, +90 = to the
   * rider's right, ±180 = down to the water).
   */
  kiteHeading?: number;
  /** Bar tilt -1 (left end pulled) .. +1 (right end pulled). */
  kiteSteer?: number;
  /** Window turned by the apparent wind, degrees (+ = to the right). */
  kiteWindowShift?: number;
  /**
   * Outboard (keelboats): lowered into the water, running, throttle -1 (full
   * astern) .. 0 (neutral) .. 1 (full ahead), sent while it runs.
   * Jet ski: only `throttle`, -1 (full astern) .. 1 (full ahead), every tick.
   */
  engineDown?: boolean;
  engineOn?: boolean;
  throttle?: number;
  /** Going astern (outboard, jet ski): the hull moves stern first, `speed` stays positive. Omitted otherwise. */
  reversing?: boolean;
  /** Players aboard as crew (besides the captain), in boarding order; omitted when none. */
  crew?: CrewMember[];
  /** Milliseconds until the guns fire again: the boat's one reload, shared by everyone aboard (omitted when ready). */
  reloadMs?: number;
  /** The headsail set when it is not the working jib (genoa, code0, gennaker, spinnaker). */
  foresail?: ForesailKind;
  /** Wing on wing: the jib poled out opposite the main. */
  winged?: boolean;
  /** Kite: riding switch (toeside). */
  switchStance?: boolean;
  /**
   * Aircraft only: height above the ground or water below (m), vertical speed
   * (m/s, + = climbing), airspeed along the nose (units/s; x10 = HUD knots, the
   * wind's scale), in the air, afloat on its floats, rotor / engine / burner
   * power (0..1), nose pitch (deg, + = up), a stalled wing, the balloon's
   * envelope heat (0..1), the paraglider wing's inflation (0..1).
   */
  altitude?: number;
  climb?: number;
  airspeed?: number;
  flying?: boolean;
  onWater?: boolean;
  power?: number;
  pitch?: number;
  stalled?: boolean;
  heat?: number;
  wing?: number;
  /** Kites and windsurf rigs: the size picked (Gear table index, area in m2) and a ram-air foil kite. */
  gearIdx?: number;
  gearSize?: number;
  gearFoil?: boolean;
  /**
   * Surfers: paddle | riding | wipeout, the position on the wave face (0 crest .. 1 trough;
   * missing without a swell), the swell's height (m), how ready the pop-up is (0..1), the
   * foil's ride height (m), the last verdict (small, early, late, slow, wipeout, up, lost, back,
   * down) and the last pump stroke's quality (0..1).
   */
  surf?: SurfState;
  surfWave?: number;
  surfHeight?: number;
  surfCatch?: number;
  foilHeight?: number;
  surfNote?: string;
  surfPump?: number;
  /** Surfers: where the swell travels relative to the board's nose (deg, + = right; 0 = from behind). */
  surfDir?: number;
  /** A few seconds after a craft change asked for in place: 'here' (done) or 'harbour' (did not fit: from port). */
  vesselNote?: 'here' | 'harbour';
  /**
   * Foiling craft only: up on the foil (omitted when not), the hull's / board's
   * height above the water (m, omitted at 0), the splash-down that just ended a
   * flight (shown for a moment) and a pump stroke in progress (every foil but the big trimaran).
   */
  foiling?: boolean;
  rideHeight?: number;
  splashdown?: SplashdownKind;
  pumping?: boolean;
  /** Wingfoil: the hand-held wing's size (m2, 3..7), picked for the wind. */
  wingSize?: number;
}

/** What ended a flight on the foil: too high, too hard a turn, the bottom, the big trimaran's bows dug in. */
export type SplashdownKind = 'breach' | 'ventilated' | 'grounded' | 'nosedive';


export type SurfState = 'paddle' | 'riding' | 'wipeout';

/** A player riding another player's boat; their own boat is out of the water meanwhile. */
export interface CrewMember {
  id: string;
  name: string;
  kills?: number;
  deaths?: number;
}

/** A boarding request: the other player (requester, or the captain asked) and the time left to answer. */
export interface BoardingRequest {
  id: string;
  name?: string;
  expiresInMs: number;
}

/**
 * What the player sees of boarding (sent only to them, only while there is
 * something): requests to come aboard their boat, their own request waiting
 * for a captain, and the latest outcome (`seq` grows with every new one; the
 * `code` is worded by the client, `name` is the other player).
 */
export interface CrewView {
  requests?: BoardingRequest[];
  outgoing?: BoardingRequest;
  notice?: { seq: number; code: string; name?: string };
}

export type LandingKind = 'clean' | 'stall' | 'flat' | 'hard' | 'crash' | 'catapult';

export type VesselClass =
  | 'sloop'
  | 'schooner'
  | 'omega'
  | 'windsurf'
  | 'kite'
  | 'jetski'
  | 'catamaran'
  | 'luxcat'
  | 'trimaran'
  | 'motoryacht'
  // Winter (a frozen lake): iceboats (bojery) for one, two and a whole crew, and boards on skates.
  | 'iceboat_dn'
  | 'iceboat_duo'
  | 'iceboat_classic'
  | 'ice_windsurf'
  | 'ice_kite'
  // Aircraft (open water lakes): they fly, start from their own landing sites and float on floats.
  | 'helicopter'
  | 'floatplane'
  | 'paraglider'
  | 'paramotor'
  | 'balloon'
  // Surfers (open water): a surfboard and a foil board; paddle, catch a wave, ride it.
  | 'surfing'
  | 'foilsurfing'
  // Foiling craft (summer): they rise on a hydrofoil and fly over the water.
  | 'windfoil'
  | 'kitefoil'
  | 'wingfoil'
  | 'moth'
  | 'foilcat'
  | 'foiltri';

/**
 * Season of a lake, chosen when it is created. Summer: open water. Winter:
 * the lake is frozen (no waves, ice craft only), it is cold and it snows.
 */
export type Season = 'summer' | 'winter';

export type FireSide = 'port' | 'starboard';

/** MEGA is 9 x LARGE in area, GIGA 9 x MEGA (archipelagos: a few big round islands, open water). */
export type LakeSize = 'SMALL' | 'MEDIUM' | 'LARGE' | 'MEGA' | 'GIGA';

export type WeatherRegime =
  | 'calm'
  | 'fair'
  | 'breezy'
  | 'overcast'
  | 'showers'
  | 'thunderstorm'
  | 'gale'
  | 'hurricane'
  | 'fog';
export type WeatherPace = 'slow' | 'dynamic' | 'very_dynamic';

/**
 * Weather chosen when creating a lake: evolving (with a pace) or fixed to one
 * regime. For evolving weather `regime` is the weather it starts with (none: a
 * friendly random start).
 */
export interface WeatherSettings {
  mode: 'dynamic' | 'fixed';
  regime?: WeatherRegime | null;
  pace?: WeatherPace | null;
}

export interface LakeSummary {
  id: string;
  name: string;
  size: LakeSize;
  boats: number;
  capacity: number;
  bots: boolean;
  weather?: WeatherSettings;
  /** Missing = summer (older servers). */
  season?: Season;
}

export interface CloudCell {
  id: string;
  type: 'cumulus' | 'congestus' | 'cumulonimbus';
  x: number;
  y: number;
  r: number;
  /** Cloud base / top height in world units. */
  base: number;
  top: number;
  /** Drift in world units per real second (extrapolate between updates). */
  vx: number;
  vy: number;
  rain: number;
  life: number;
}

/** Clouds the server names in the sky (`WeatherState.sky`): genera, and congestus (towering cumulus). */
export type CloudGenus =
  | 'cumulonimbus'
  | 'nimbostratus'
  | 'congestus'
  | 'cirrocumulus'
  | 'altostratus'
  | 'cirrostratus'
  | 'cirrus'
  | 'stratocumulus'
  | 'stratus'
  | 'cumulus';

/**
 * Cover 0..1 of the layered decks: low (`stratus`: stratus, stratocumulus or
 * nimbostratus), mid (`altostratus`), high (`cirrus`, a thick veil of it is
 * cirrostratus). `stratocumulus` / `cirrocumulus` are the parts of the low /
 * high deck broken into cells (missing from an older server: smooth decks).
 */
export interface CloudLayers {
  stratus: number;
  altostratus: number;
  cirrus: number;
  stratocumulus?: number;
  cirrocumulus?: number;
}

export interface WeatherState {
  gameMinutes: number;
  timeOfDay: number;
  regime: WeatherRegime;
  windDirection: number;
  windKnots: number;
  gustKnots: number;
  pressure: number;
  /** hPa per game hour; strongly negative = weather deteriorating. */
  pressureTrend: number;
  temperature: number;
  cloudCover: number;
  rain: number;
  fog: number;
  visibility: number;
  waveHeight: number;
  wavePeriod: number;
  layers: CloudLayers;
  clouds: CloudCell[];
  warnings: ('thunderstorm' | 'gale' | 'hurricane' | 'fog')[];
  /** What `rain` (precipitation 0..1) falls as: rain, or snow on a winter lake. Missing = rain. */
  precipitation?: 'rain' | 'snow';
  /** The clouds seen from the lake, the most telling first; empty = a clear sky. Missing from an older server. */
  sky?: CloudGenus[];
}

export interface ForecastEntry {
  fromMinutes: number;
  toMinutes: number;
  regime: WeatherRegime;
  windDirection: number;
  windKnots: number;
  gustKnots: number;
  precipProbability: number;
  stormProbability: number;
  fogProbability: number;
  confidence: number;
}

export interface Forecast {
  issuedAtMinutes: number;
  entries: ForecastEntry[];
}

export interface LightningStrike {
  id: string;
  x: number;
  y: number;
  strength: number;
}

export interface Projectile {
  id: string;
  ownerId: string;
  x: number;
  y: number;
}

export interface Buoy {
  id: string;
  x: number;
  y: number;
}

/**
 * A buoy a player dropped as a navigation aid (no physics; separate from the
 * health buoys). Shared marks (up to 3 per player, numbered 1..3 = I, II, III)
 * are seen by everyone on the lake with the owner's name; private ones (up to
 * 10, numbered 1..10) only by their owner. They go when the owner leaves the lake.
 */
export interface Mark {
  id: string;
  /** Boat id of the player who placed it. */
  ownerId: string;
  ownerName: string;
  x: number;
  y: number;
  number: number;
  shared: boolean;
}

/** Player marks, sent only in a frame where they changed (and on joining a lake). */
export interface MarksUpdate {
  /** Every shared mark on the lake (the player's own included). */
  shared: Mark[];
  /** The player's own private marks. */
  mine: Mark[];
}

export interface IslandPoint {
  x: number;
  y: number;
}

export interface Island {
  id: string;
  points: IslandPoint[];
}

/** Static geography of a lake (sent once per lake, with `islands`). */
export interface TerrainGrid {
  cols: number;
  rows: number;
  /** Node spacing in world units; node (i, j) sits at (i * cell, j * cell). */
  cell: number;
  /** base64 bytes, row-major: 0 = deepest water, 128 = sea level, 255 = highest peak. */
  heights: string;
}

export interface Port {
  id: string;
  name: string;
  kind: 'village' | 'town';
  /** Quay, on the water. */
  x: number;
  y: number;
  /** Town centre, on land. */
  landX: number;
  landY: number;
  /** Heading (deg, simulation convention) from the town toward the water. */
  facing: number;
  size: 1 | 2 | 3;
  /** Seed for the client-side building layout (identical for every player). */
  seed: number;
}

export interface WaterwayMark {
  x: number;
  y: number;
  /**
   * Side of the fairway seen in the buoyage direction (south to north, or east to west), Polish
   * inland system: 'starboard' = right-hand boundary, red can; 'port' = left-hand, green cone.
   */
  side: 'port' | 'starboard';
}

export interface Waterway {
  id: string;
  from: string;
  to: string;
  points: IslandPoint[];
  marks: WaterwayMark[];
}

export interface Landmark {
  id: string;
  kind: 'lighthouse';
  x: number;
  y: number;
}

export interface WorldMap {
  seed: number;
  grid: TerrainGrid;
  ports: Port[];
  waterways: Waterway[];
  landmarks: Landmark[];
  /** Shallow lagoons behind sand spits: board spots, keelboats ground on the bar. */
  lagoons?: Lagoon[];
  /** The aircraft's landing sites (missing from an older server). */
  airfields?: Airfield[];
  /** Surf spots: reefs where the swell grows and breaks (missing from an older server). */
  surfSpots?: SurfSpot[];
}

/**
 * A landing site: a helipad, a grass field (balloon, paramotor), a hill launch
 * (paraglider) or a seaplane slipway (the floatplane waits on the water at x, y).
 * `heading` (deg, the simulation's convention): the launch's run-off direction
 * down the slope, the slipway's way out to open water; `size`: the pad's /
 * field's radius, the launch's length, the distance from the coast to the
 * plane's mooring (world units).
 */
export interface Airfield {
  id: string;
  kind: AirfieldKind;
  x: number;
  y: number;
  heading: number;
  size: number;
}

export type AirfieldKind = 'helipad' | 'field' | 'launch' | 'seaplane';

export interface SurfSpot {
  id: string;
  name: string;
  kind: 'reef' | 'point' | 'beach';
  x: number;
  y: number;
  radius: number;
}

export interface Lagoon {
  id: string;
  name: string;
  x: number;
  y: number;
  radius: number;
}

/** Renderer detail level (rain particles, cloud detail, pixel ratio). */
export type GraphicsQuality = 'low' | 'medium' | 'high';

export type SailSlot = 'jib' | 'main';

export interface SailControl {
  deploy: number; // 0 = furled/down, 1 = fully set
  sheet: number; // 0 = eased/luffing, 1 = sheeted hard
  side: number; // -1 port sheet, 0 none, +1 starboard sheet (main: the boom's side)
  /** The big headsail's kind (HelmControlState.extra only): helm/foresails.ts. */
  kind?: ForesailKind;
  /** Big headsail being changed to (null = coming down): the one set comes down first, then this goes up. */
  next?: ForesailKind | null;
}

export interface HelmControlState {
  rudder: number; // -1 = full left (A), +1 = full right (D)
  sailTrim: number; // computed forward drive 0..1 sent to the backend
  heelLoad?: number; // how hard the sails are sheeted/loaded 0..1 (drives heel)
  jib: SailControl;
  main: SailControl;
  /** The big headsail set beside the jib (F+1..4: genoa, code zero, gennaker, spinnaker); missing = none. */
  extra?: SailControl;
  anchored: boolean; // K key: anchor down -> boat held bow-into-wind (keelboats only)
  /** Wing on wing ("na motyla"): the jib poled out on the side opposite the main. */
  winged?: boolean;
  /** Kite: riding switch (toeside, back to the kite) instead of heelside (M). */
  switchStance?: boolean;
  /** Kite / windsurf: the wanted size (Gear table index); applied by the server only while stopped. */
  gearIdx?: number;
  /** Windsurf: rig rake -1..1 (+ aft = luff up, - forward = bear away). */
  rake?: number;
  /** Kite: target position across the wind window -1..1 (- = left edge, + = right edge, seen downwind). */
  kitePos?: number;
  /** Kite: bar position 0..1 (1 = sheeted in, full power; 0 = depowered). */
  bar?: number;
  /** Boards: rig / kite in the water (stopped). */
  rigDown?: boolean;
  /** Kite: parked in the zenith. */
  zenith?: boolean;
  /** Boards: jump key held (kite: send to 12 and hold; windsurf: pop). */
  jump?: boolean;
  /** Boards on foot: -1 step back .. +1 walk forward (W/S). */
  walk?: number;
  /** Kite: bar tilt -1 (pull left) .. +1 (pull right) — turns the kite. */
  kiteSteer?: number;
  /** Kite: autopilot keeps it in the power zone (T). */
  kiteAuto?: boolean;
  /** Outboard: lowered (O), running (P), throttle -1 / -0.5 (astern) / 0 / 0.5 / 1 (R/V). */
  engineDown?: boolean;
  engineOn?: boolean;
  throttle?: number;
  /**
   * Aircraft: the up/down control -1..1 (Space / Shift): the helicopter's
   * collective, the floatplane's elevator, the balloon's burner (+) / vent (-),
   * the paraglider's big ears (-), the paramotor's throttle lever 0..1.
   */
  lift?: number;
}

export interface SimulationSnapshot {
  serverTime: number;
  windDirection: number;
  windStrength: number;
  boats: BoatState[];
  projectiles?: Projectile[];
  buoys?: Buoy[];
  islands?: Island[];
  map?: WorldMap;
  weather?: WeatherState;
  forecast?: Forecast;
  lightning?: LightningStrike[];
  /** Present only when the marks changed (keep the last ones otherwise). */
  marks?: MarksUpdate;
  /** Boarding requests / outcomes for this player; absent = nothing pending. */
  crew?: CrewView;
  yourBoatId?: string;
  worldWidth?: number;
  worldHeight?: number;
  lakeId?: string;
  lakeName?: string;
  lakeBoats?: number;
  lakeCapacity?: number;
  lakeTotal?: number;
  lakes?: LakeSummary[];
  /** Season of the lake: sent only when it is not summer (missing = summer). */
  season?: Season;
  /** The lake's wave systems, about once a second (keep the last ones otherwise; [] = flat water or ice). */
  sea?: WaveSystem[];
  /** In the lobby: connected, no boat yet - pick a lake, then a craft (only `lakes` comes with it). */
  lobby?: boolean;
}

/**
 * One wave system of the lake's sea as the server simulates it (simulation-service
 * SeaState): a swell, a cross chop and a ripple travelling toward `direction`, with
 * fixed wavelengths, so its phase is a pure function of the server clock.
 */
export interface WaveSystem {
  /** Server time (ms) its phases count from. */
  epoch: number;
  /** Direction the waves travel toward (deg, world angle: 0 = +x, 90 = +y). */
  direction: number;
  /** Wavenumber multiplier (angular frequency x its square root). */
  kScale: number;
  /** Amplitude multiplier of the swell and the chop (1 = the fair-weather sea). */
  swell: number;
  /** Amplitude multiplier of the ripple. */
  ripple: number;
}

export interface SimulationState {
  connected: boolean;
  controls: HelmControlState;
  boats: BoatState[];
  /** Server clock (ms) of the snapshot `boats` came from (0 before the first one). */
  serverTime: number;
  projectiles: Projectile[];
  buoys: Buoy[];
  islands: Island[];
  map: WorldMap | null;
  weather: WeatherState | null;
  /** Client time (ms) when `weather` arrived, to extrapolate cloud drift. */
  weatherReceivedAt: number;
  /** The lake's waves from the server (null until the first snapshot that carried them). */
  sea: WaveSystem[] | null;
  /** In the lobby (no boat yet): the latest frame was a lobby frame. */
  lobby: boolean;
  forecast: Forecast | null;
  /** Strikes from the latest snapshot that carried any (renderers flash new ids). */
  lightning: LightningStrike[];
  /** Player marks from the last snapshot that carried them: everyone's shared ones and our private ones. */
  sharedMarks: Mark[];
  myMarks: Mark[];
  /** Boarding business from the last snapshot (null = nothing pending). */
  crew: CrewView | null;
  playerBoatId: string | null;
  windDirection: number;
  windStrength: number;
  worldWidth: number;
  worldHeight: number;
  lakeId: string | null;
  lakeName: string | null;
  lakeBoats: number;
  lakeCapacity: number;
  lakeTotal: number;
  lakes: LakeSummary[];
  /** Season of the lake we are on (summer until a snapshot says otherwise). */
  season: Season;
}
