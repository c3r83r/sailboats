import * as THREE from 'three';
import { Waterway } from '../../../../store/simulation/simulation.models';
import { isRedCan } from '../sim-render-utils';
import { FrameContext } from './scene-types';

const CAN_RADIUS = 0.13;
const CAN_HEIGHT = 0.38;
const CONE_RADIUS = 0.17;
const CONE_HEIGHT = 0.44;
const DRAFT = 0.1; // how deep the marks float
const ROLL = 0.07; // rad of rocking on the swell
const RED = '#cf3329';
const GREEN = '#2a9a4c';

const EULER = new THREE.Euler();

/**
 * Lateral marks along the waterways, Polish inland system (see
 * {@link isRedCan}): red cans on the right-hand boundary, green cones on the
 * left, riding and rocking on the waves. Two InstancedMeshes for the whole
 * lake; matrices refreshed every frame.
 */
export class ChannelMarks {
  private readonly canGeo: THREE.CylinderGeometry;
  private readonly coneGeo: THREE.ConeGeometry;
  private readonly redMat = new THREE.MeshStandardMaterial({
    color: new THREE.Color(RED),
    roughness: 0.5,
    emissive: new THREE.Color(RED),
    emissiveIntensity: 0.18,
  });
  private readonly greenMat = new THREE.MeshStandardMaterial({
    color: new THREE.Color(GREEN),
    roughness: 0.5,
    emissive: new THREE.Color(GREEN),
    emissiveIntensity: 0.18,
  });
  private cans: THREE.InstancedMesh | null = null;
  private cones: THREE.InstancedMesh | null = null;
  private canSpots: number[] = [];
  private coneSpots: number[] = [];

  private readonly m = new THREE.Matrix4();
  private readonly q = new THREE.Quaternion();
  private readonly p = new THREE.Vector3();
  private readonly s = new THREE.Vector3(1, 1, 1);

  constructor(private readonly scene: THREE.Scene) {
    this.canGeo = new THREE.CylinderGeometry(CAN_RADIUS, CAN_RADIUS, CAN_HEIGHT, 14);
    this.canGeo.translate(0, CAN_HEIGHT / 2, 0);
    this.coneGeo = new THREE.ConeGeometry(CONE_RADIUS, CONE_HEIGHT, 14);
    this.coneGeo.translate(0, CONE_HEIGHT / 2, 0);
  }

  build(waterways: readonly Waterway[]): void {
    this.clear();
    for (const w of waterways) {
      for (const mark of w.marks ?? []) {
        (isRedCan(mark) ? this.canSpots : this.coneSpots).push(mark.x, mark.y);
      }
    }
    if (this.canSpots.length) {
      this.cans = this.addMesh(this.canGeo, this.redMat, this.canSpots.length / 2);
    }
    if (this.coneSpots.length) {
      this.cones = this.addMesh(this.coneGeo, this.greenMat, this.coneSpots.length / 2);
    }
  }

  update(frame: FrameContext): void {
    this.place(this.cans, this.canSpots, frame, 0);
    this.place(this.cones, this.coneSpots, frame, 100);
  }

  clear(): void {
    for (const mesh of [this.cans, this.cones]) {
      if (mesh) {
        this.scene.remove(mesh);
        mesh.dispose();
      }
    }
    this.cans = null;
    this.cones = null;
    this.canSpots = [];
    this.coneSpots = [];
  }

  dispose(): void {
    this.clear();
    this.canGeo.dispose();
    this.coneGeo.dispose();
    this.redMat.dispose();
    this.greenMat.dispose();
  }

  private addMesh(geo: THREE.BufferGeometry, mat: THREE.Material, count: number): THREE.InstancedMesh {
    const mesh = new THREE.InstancedMesh(geo, mat, count);
    mesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    mesh.frustumCulled = false; // bobbing every frame; a few dozen tiny meshes
    mesh.castShadow = true;
    this.scene.add(mesh);
    return mesh;
  }

  private place(mesh: THREE.InstancedMesh | null, spots: number[], frame: FrameContext, seed: number): void {
    if (!mesh) {
      return;
    }
    const { t, waves } = frame;
    for (let i = 0; i < spots.length; i += 2) {
      const x = spots[i];
      const z = spots[i + 1];
      const k = seed + i;
      EULER.set(Math.sin(t * 1.3 + k * 0.7) * ROLL, 0, Math.cos(t * 1.1 + k * 1.3) * ROLL);
      this.q.setFromEuler(EULER);
      this.m.compose(this.p.set(x, waves.height(x, z, t) - DRAFT, z), this.q, this.s);
      mesh.setMatrixAt(i / 2, this.m);
    }
    mesh.instanceMatrix.needsUpdate = true;
  }
}
