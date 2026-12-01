import * as THREE from 'three';
import { Buoy } from '../../../../store/simulation/simulation.models';
import { HEALTH_BUOY_ORANGE } from '../sim-render-utils';
import { WaveField } from './wave-field';

/** Matches the 2D buoy footprint (~0.23 world-unit radius) at true boat scale. */
const BUOY_SCALE = 0.55;
const BUOY_DRAFT = 0.07; // how deep the buoy floats
const SPIN_RATE = 0.5; // rad/s — slow spin keeps the "+" readable

/**
 * Orange health buoys carrying a white "+" (matching the 2D pickup and the
 * compass strip). Never green: a green buoy reads as a lateral mark.
 * The model is built once; every buoy is a clone sharing its geometry and
 * materials, so buoys that come and go (a new id each spawn) cost nothing on
 * the GPU and need no per-buoy disposal.
 */
export class BuoyLayer {
  private readonly template: THREE.Group;
  private readonly geometries: THREE.BufferGeometry[] = [];
  private readonly materials: THREE.Material[] = [];
  private readonly buoys = new Map<string, THREE.Object3D>();
  private readonly seen = new Set<string>();

  constructor(private readonly scene: THREE.Scene) {
    this.template = this.buildTemplate();
  }

  sync(buoys: readonly Buoy[], waves: WaveField, t: number): void {
    this.seen.clear();
    for (const buoy of buoys) {
      this.seen.add(buoy.id);
      let g = this.buoys.get(buoy.id);
      if (!g) {
        g = this.template.clone();
        g.scale.setScalar(BUOY_SCALE);
        this.buoys.set(buoy.id, g);
        this.scene.add(g);
      }
      g.position.set(buoy.x, waves.height(buoy.x, buoy.y, t) - BUOY_DRAFT, buoy.y);
      g.rotation.y = t * SPIN_RATE;
    }
    for (const [id, g] of this.buoys) {
      if (!this.seen.has(id)) {
        this.scene.remove(g);
        this.buoys.delete(id);
      }
    }
  }

  dispose(): void {
    for (const g of this.buoys.values()) {
      this.scene.remove(g);
    }
    this.buoys.clear();
    this.geometries.forEach((g) => g.dispose());
    this.materials.forEach((m) => m.dispose());
  }

  private geo<T extends THREE.BufferGeometry>(g: T): T {
    this.geometries.push(g);
    return g;
  }

  private buildTemplate(): THREE.Group {
    const grp = new THREE.Group();
    const bodyMat = new THREE.MeshStandardMaterial({
      color: new THREE.Color(HEALTH_BUOY_ORANGE),
      roughness: 0.45,
      metalness: 0.1,
      emissive: 0x6a2c06,
      emissiveIntensity: 0.5,
    });
    const whiteMat = new THREE.MeshStandardMaterial({ color: 0xffffff, roughness: 0.55, emissive: 0x4a3a2c, emissiveIntensity: 0.25 });
    this.materials.push(bodyMat, whiteMat);

    const body = new THREE.Mesh(this.geo(new THREE.CylinderGeometry(0.34, 0.44, 0.78, 14)), bodyMat);
    body.position.y = 0.42;
    grp.add(body);
    const cap = new THREE.Mesh(this.geo(new THREE.SphereGeometry(0.34, 14, 8, 0, Math.PI * 2, 0, Math.PI / 2)), bodyMat);
    cap.position.y = 0.81;
    grp.add(cap);
    const band = new THREE.Mesh(this.geo(new THREE.CylinderGeometry(0.36, 0.36, 0.16, 14)), whiteMat);
    band.position.y = 0.55;
    grp.add(band);

    // White "+" painted flat on the buoy: one on each of the four sides of the
    // body so it reads from any angle, plus one on top for the bird's-eye view.
    const barVGeo = this.geo(new THREE.BoxGeometry(0.1, 0.34, 0.05));
    const barHGeo = this.geo(new THREE.BoxGeometry(0.34, 0.1, 0.05));
    for (const angle of [0, Math.PI / 2, Math.PI, -Math.PI / 2]) {
      const g = new THREE.Group();
      g.add(new THREE.Mesh(barVGeo, whiteMat), new THREE.Mesh(barHGeo, whiteMat));
      g.position.set(0, 0.42, 0);
      g.rotation.y = angle;
      g.translateZ(0.42);
      grp.add(g);
    }
    const topV = new THREE.Mesh(this.geo(new THREE.BoxGeometry(0.09, 0.05, 0.3)), whiteMat);
    topV.position.y = 1.13;
    grp.add(topV);
    const topH = new THREE.Mesh(this.geo(new THREE.BoxGeometry(0.3, 0.05, 0.09)), whiteMat);
    topH.position.y = 1.13;
    grp.add(topH);
    grp.traverse((o) => {
      o.castShadow = true; // only rendered into the shadow map on medium/high
    });
    return grp;
  }
}
