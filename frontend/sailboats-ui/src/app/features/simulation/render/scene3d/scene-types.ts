import type { PerspectiveCamera } from 'three';
import { GraphicsQuality, LightningStrike, Season, WeatherState } from '../../../../store/simulation/simulation.models';
import { Environment } from '../weather-visuals';
import type { QualityProfile } from './quality';
import { WaveField } from './wave-field';

// Shared contract and constants for the 3D scene modules. World (x, y) maps to
// scene (x, 0, y): the lake lies on the XZ ground plane, +Y is up.

/** Colour shared by the fog, the sky dome's horizon band and the background. */
export const HORIZON_COLOR = '#bcd7e8';
export const SKY_TOP_COLOR = '#5b93c7';
/** Distance at which the fog turns fully opaque — the circle of visibility. */
export const VIEW_RADIUS = 66;
/** Fog starts this fraction of VIEW_RADIUS away from the camera. */
export const FOG_NEAR_FRACTION = 0.35;

/**
 * Visual scale of the 3D boat model, tuned so the hull's world-space length
 * (~1.23 units) matches the 2D view (about a third of a typical island). The
 * chase camera, wake and bow-wave sizes are all tuned around this scale.
 */
export const BOAT_SCALE = 0.47;

/**
 * Per-frame data handed to every scene module. One instance is reused by the
 * component and mutated each frame (no per-frame allocation).
 */
export interface FrameContext {
  /** Seconds since the scene started. */
  t: number;
  /** Seconds since the previous frame (clamped). */
  dt: number;
  /** World point the view is centred on (the player's smoothed position). */
  focusX: number;
  focusY: number;
  /** Direction the wind blows TOWARD (degrees, backend convention). */
  windDirection: number;
  /** Live (gusted) wind strength. */
  windStrength: number;
  /** Sea surface for this frame (wind already applied). */
  waves: WaveField;
  /** Light, sky and atmosphere for this frame (time of day + weather). */
  env: Environment;
  /** Latest weather from the server (null before the first update). */
  weather: WeatherState | null;
  /** Seconds since `weather` arrived — extrapolate cloud drift by this much. */
  cloudAge: number;
  /** Lightning strikes that appeared this frame. */
  newStrikes: readonly LightningStrike[];
  /** Detail level chosen by the player. */
  quality: GraphicsQuality;
  /** Lake width (world units); clouds scale with the lake like on the server. */
  worldWidth: number;
  /** The chase camera, already placed for this frame. */
  camera: PerspectiveCamera;
  /** Season of the lake (missing = summer): in winter it is frozen and snowy. */
  season?: Season;
}

/** A frozen (winter) lake this frame. */
export function frozenLake(frame: Pick<FrameContext, 'season'>): boolean {
  return frame.season === 'winter';
}

/**
 * A self-contained piece of the scene (sky, water, wind, ...). The component
 * drives every ambient module through this interface, so new ones (clouds,
 * rain, lightning, towns) only need to be constructed and pushed onto the list.
 */
export interface SceneModule {
  update(frame: FrameContext): void;
  /**
   * Switches the module's materials / detail to a graphics quality level
   * (called once on start and whenever the player changes the setting).
   */
  setQuality?(profile: QualityProfile): void;
  /** Removes the module's objects from the scene and frees its GPU resources. */
  dispose(): void;
}
