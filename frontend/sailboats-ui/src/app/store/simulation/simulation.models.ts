export interface BoatState {
  boatId: string;
  name?: string;
  x: number;
  y: number;
  heading: number;
  speed: number;
  rudder: number;
  sailTrim: number;
  anchored?: boolean;
  health?: number;
  sunk?: boolean;
  kills?: number;
  deaths?: number;
  bot?: boolean;
  // Server-computed heel angle in degrees (signed) and capsize (knockdown) flag.
  heel?: number;
  capsized?: boolean;
  /** True wind at this boat (direction it blows toward, knots): gusts, storm outflow, terrain shelter. */
  windDir?: number;
  windKnots?: number;
  /** Anchored at a harbour quay: the hull is being repaired. */
  repairing?: boolean;
}

export type FireSide = 'port' | 'starboard';

export type LakeSize = 'SMALL' | 'MEDIUM' | 'LARGE';

export type WeatherRegime = 'calm' | 'fair' | 'breezy' | 'overcast' | 'showers' | 'thunderstorm' | 'gale' | 'fog';
export type WeatherPace = 'slow' | 'dynamic' | 'very_dynamic';

/** Weather chosen when creating a lake: evolving (with a pace) or fixed to one regime. */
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
  layers: { stratus: number; altostratus: number; cirrus: number };
  clouds: CloudCell[];
  warnings: ('thunderstorm' | 'gale' | 'fog')[];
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
  /** IALA region A: 'port' = red (left toward the nearer harbour), 'starboard' = green. */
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
}

/** Renderer detail level (rain particles, cloud detail, pixel ratio). */
export type GraphicsQuality = 'low' | 'medium' | 'high';

export type SailSlot = 'jib' | 'main';

export interface SailControl {
  deploy: number; // 0 = furled/down, 1 = fully set
  sheet: number; // 0 = eased/luffing, 1 = sheeted hard
  side: number; // -1 port sheet, 0 none, +1 starboard sheet (jib only)
}

export interface HelmControlState {
  rudder: number; // -1 = full left (A), +1 = full right (D)
  sailTrim: number; // computed forward drive 0..1 sent to the backend
  heelLoad?: number; // how hard the sails are sheeted/loaded 0..1 (drives heel)
  jib: SailControl;
  main: SailControl;
  anchored: boolean; // K key: anchor down -> boat held bow-into-wind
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
  yourBoatId?: string;
  worldWidth?: number;
  worldHeight?: number;
  lakeId?: string;
  lakeName?: string;
  lakeBoats?: number;
  lakeCapacity?: number;
  lakeTotal?: number;
  lakes?: LakeSummary[];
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
  forecast: Forecast | null;
  /** Strikes from the latest snapshot that carried any (renderers flash new ids). */
  lightning: LightningStrike[];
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
}
