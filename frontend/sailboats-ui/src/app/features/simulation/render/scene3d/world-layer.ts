import * as THREE from 'three';
import { Island, WorldMap } from '../../../../store/simulation/simulation.models';
import { TerrainField } from '../terrain-field';
import { buildTownLayouts } from '../town-layout';
import { ChannelMarks } from './channel-marks';
import { LighthouseLayer } from './lighthouse-layer';
import { QualityProfile } from './quality';
import { FrameContext, SceneModule } from './scene-types';
import { TerrainMesh, TerrainRelief } from './terrain-mesh';
import { TownMesh } from './town-mesh';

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
  private readonly marks: ChannelMarks;
  private mapRef: WorldMap | null = null;
  private islandsRef: readonly Island[] | null = null;
  private built = false;
  private field: TerrainField | null = null;
  private relief: TerrainRelief | null = null;

  constructor(scene: THREE.Scene) {
    this.terrainMesh = new TerrainMesh(scene);
    this.towns = new TownMesh(scene);
    this.lighthouses = new LighthouseLayer(scene);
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
   * Rebuilds when the map (or, without a map, the island set) changes.
   * Returns true if anything was rebuilt.
   */
  sync(map: WorldMap | null, islands: readonly Island[] | null): boolean {
    const field = TerrainField.fromGrid(map?.grid);
    if (this.built && map === this.mapRef && (field || islands === this.islandsRef)) {
      return false;
    }
    this.built = true;
    this.mapRef = map;
    this.islandsRef = islands;
    this.field = field;
    if (map && field) {
      this.relief = new TerrainRelief(field);
      this.terrainMesh.build(field, this.relief, map.lagoons ?? []);
      this.towns.build(buildTownLayouts(map, field), field, this.relief);
      this.lighthouses.build(map.landmarks ?? [], this.relief, map.seed);
      this.marks.build(map.waterways ?? [], map.seed);
    } else {
      this.relief = null;
      this.terrainMesh.buildFallback(islands ?? []);
      this.towns.clear();
      this.lighthouses.clear();
      this.marks.build(map?.waterways ?? [], map?.seed);
    }
    return true;
  }

  setQuality(profile: QualityProfile): void {
    this.terrainMesh.setQuality(profile);
  }

  update(frame: FrameContext): void {
    this.towns.update(frame.env);
    this.lighthouses.update(frame);
    this.marks.update(frame);
  }

  dispose(): void {
    this.terrainMesh.dispose();
    this.towns.dispose();
    this.lighthouses.dispose();
    this.marks.dispose();
  }
}
