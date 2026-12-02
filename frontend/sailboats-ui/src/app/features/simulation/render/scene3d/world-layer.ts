import * as THREE from 'three';
import { Island, Lagoon, WorldMap } from '../../../../store/simulation/simulation.models';
import { TerrainField } from '../terrain-field';
import { buildTownLayouts } from '../town-layout';
import { ChannelMarks } from './channel-marks';
import { LAGOON_MAX_DEPTH, LAGOON_WAVE_DEPTH, lagoonFactor } from './lagoon-zones';
import { bankDepth } from './lake-shore';
import { AirfieldLayer } from './airfield-layer';
import { LighthouseLayer } from './lighthouse-layer';
import { QualityProfile } from './quality';
import { FrameContext, SceneModule } from './scene-types';
import { TerrainMesh, TerrainRelief } from './terrain-mesh';
import { TownMesh } from './town-mesh';
import { SurfSpot } from '../../../../store/simulation/simulation.models';
import { SpotEffect, spotEffect } from '../surf-spots';

const SPOT_FX: SpotEffect = { boost: 1, boostX: 0, boostY: 0, reefDepth: Infinity };
import { Bathymetry } from './wave-field';

/** The wave bathymetry reaches this far (world units) past the lake rectangle, over the bank. */
const BANK_MARGIN = 3;

/**
 * The lake's geography in 3D: terrain, towns and piers, lighthouses and the
 * waterway marks. Rebuilt whenever a new map arrives (lake change); the static
 * parts cost nothing per frame, only the beams, the marks and their night
 * lights animate.
 */
export class WorldLayer implements SceneModule {
  private readonly terrainMesh: TerrainMesh;
  private readonly towns: TownMesh;
  private readonly lighthouses: LighthouseLayer;
  private readonly airfields: AirfieldLayer;
  private readonly marks: ChannelMarks;
  private mapRef: WorldMap | null = null;
  private islandsRef: readonly Island[] | null = null;
  private built = false;
  private winter = false;
  private field: TerrainField | null = null;
  private relief: TerrainRelief | null = null;
  private waveBed: Bathymetry | null = null;
  private waveBedW = 0;
  private waveBedH = 0;

  constructor(scene: THREE.Scene) {
    this.terrainMesh = new TerrainMesh(scene);
    this.towns = new TownMesh(scene);
    this.lighthouses = new LighthouseLayer(scene);
    this.airfields = new AirfieldLayer(scene);
    this.marks = new ChannelMarks(scene);
  }

  /** Height field of the current map (null before a map arrives). */
  get terrain(): TerrainField | null {
    return this.field;
  }

  /** Scene Y of the ground at world (x, y), or null without a map. */
  groundY(x: number, y: number): number | null {
    return this.field && this.relief ? this.relief.yAt(x, y) : null;
  }

  /**
   * The lake bed as the waves feel it (see {@link WaveField.setBathymetry}):
   * the seabed of the height map, lagoons counted shallower (sheltered), and
   * the bank around the lake rectangle. Cached per map and lake size; null
   * without a height map (the sea is then open water everywhere).
   */
  bathymetry(lakeWidth: number, lakeHeight: number): Bathymetry | null {
    if (!this.field || !this.relief || !(lakeWidth > 0) || !(lakeHeight > 0)) {
      return null;
    }
    if (!this.waveBed || this.waveBedW !== lakeWidth || this.waveBedH !== lakeHeight) {
      this.waveBed = buildBathymetry(this.field, this.relief, this.mapRef?.lagoons ?? [], lakeWidth, lakeHeight, this.mapRef?.surfSpots ?? []);
      this.waveBedW = lakeWidth;
      this.waveBedH = lakeHeight;
    }
    return this.waveBed;
  }

  /**
   * Rebuilds when the map (or, without a map, the island set) changes.
   * Returns true if anything was rebuilt.
   */
  sync(map: WorldMap | null, islands: readonly Island[] | null, winter = false): boolean {
    const field = TerrainField.fromGrid(map?.grid);
    if (this.built && map === this.mapRef && (field || islands === this.islandsRef) && winter === this.winter) {
      return false;
    }
    this.built = true;
    this.mapRef = map;
    this.islandsRef = islands;
    this.winter = winter;
    this.field = field;
    this.waveBed = null;
    if (map && field) {
      this.relief = new TerrainRelief(field);
      // Winter: snow over the land, the forests and the roofs.
      this.terrainMesh.build(field, this.relief, map.lagoons ?? [], winter);
      this.towns.build(buildTownLayouts(map, field), field, this.relief, winter);
      this.lighthouses.build(map.landmarks ?? [], this.relief, map.seed);
      this.airfields.build(map.airfields ?? [], this.relief);
      this.marks.build(map.waterways ?? [], map.seed);
    } else {
      this.relief = null;
      this.terrainMesh.buildFallback(islands ?? []);
      this.towns.clear();
      this.lighthouses.clear();
      this.airfields.clear();
      this.marks.build(map?.waterways ?? [], map?.seed);
    }
    return true;
  }

  setQuality(profile: QualityProfile): void {
    this.terrainMesh.setQuality(profile);
  }

  update(frame: FrameContext): void {
    // Mega / giga lakes: only the terrain chunks around the player are drawn.
    this.terrainMesh.updateVisibility(frame.focusX, frame.focusY);
    this.towns.update(frame.env);
    this.lighthouses.update(frame);
    this.airfields.update(frame);
    this.marks.update(frame);
  }

  dispose(): void {
    this.terrainMesh.dispose();
    this.towns.dispose();
    this.lighthouses.dispose();
    this.airfields.dispose();
    this.marks.dispose();
  }
}

/**
 * Water depths for the waves on the terrain's own grid, extended by a margin
 * over the bank: node (i, j) at (x0 + i * cell, z0 + j * cell). Inside the
 * lake the smoothed seabed of the 3D terrain (0 on land), lagoon basins
 * scaled by LAGOON_WAVE_DEPTH; on and beyond the lake's edge the bank.
 */
export function buildBathymetry(
  field: TerrainField,
  relief: TerrainRelief,
  lagoons: readonly Lagoon[],
  lakeWidth: number,
  lakeHeight: number,
  surfSpots: readonly SurfSpot[] = [],
): Bathymetry {
  const cell = field.cell;
  const pad = Math.max(2, Math.ceil(BANK_MARGIN / cell));
  // Cover the lake rectangle even where the height map is a little short of it.
  const coverX = Math.max(field.cols, Math.ceil(lakeWidth / cell) + 1);
  const coverZ = Math.max(field.rows, Math.ceil(lakeHeight / cell) + 1);
  const cols = coverX + 2 * pad;
  const rows = coverZ + 2 * pad;
  const depth = new Float32Array(cols * rows);
  for (let J = 0; J < rows; J++) {
    const j = J - pad;
    const z = j * cell;
    for (let I = 0; I < cols; I++) {
      const i = I - pad;
      const x = i * cell;
      const outside = Math.max(-x, x - lakeWidth, -z, z - lakeHeight);
      let d: number;
      if (outside >= 0 || i >= field.cols || j >= field.rows) {
        d = bankDepth(outside);
      } else {
        const h = field.node(i, j);
        d = h < 0 ? Math.max(0, -relief.nodeY(i, j)) : 0;
        if (d > 0 && lagoons.length && -h < LAGOON_MAX_DEPTH) {
          d *= 1 - (1 - LAGOON_WAVE_DEPTH) * lagoonFactor(lagoons, x, z);
        }
      }
      if (d > 0 && surfSpots.length) {
        // A surf spot's reef is shallower than the lake bed; its swell boost counts as more water (SeaState.surfaceFactor).
        const fx = spotEffect(surfSpots, x, z, SPOT_FX);
        d = Math.min(d, fx.reefDepth) / fx.boost;
      }
      depth[J * cols + I] = d;
    }
  }
  return { cols, rows, cell, x0: -pad * cell, z0: -pad * cell, depth };
}
