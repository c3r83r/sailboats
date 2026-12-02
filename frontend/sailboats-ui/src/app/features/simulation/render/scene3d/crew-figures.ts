import * as THREE from 'three';
import { VesselClass } from '../../../../store/simulation/simulation.models';
import { crewSeats } from '../../crew/crew';
import { VESSELS } from '../../vessels/vessel-catalog';
import { BoatVisual, vesselModelLength } from './boat-visual';

/** Where the crew sit, model units above the waterline: the yacht's coaming, the schooner's deck, the saddle. */
const SEAT_Y: Partial<Record<VesselClass, number>> = {
  sloop: 0.28,
  schooner: 0.5,
  omega: 0.215,
  jetski: 0.21,
  catamaran: 0.16,
  luxcat: 0.45,
  trimaran: 0.35,
  motoryacht: 0.4,
};

/**
 * Crew seated on deck: one small figure (a jacket and a head) shared by every
 * boat, placed at the vessel's seats in boarding order and heeling with the
 * hull (it rides in the boat's body).
 */
export class CrewFigures {
  private readonly torsoGeo = new THREE.CylinderGeometry(0.06, 0.08, 0.3, 8).translate(0, 0.15, 0);
  private readonly headGeo = new THREE.SphereGeometry(0.07, 10, 8).translate(0, 0.38, 0);
  private readonly jacketMat = new THREE.MeshStandardMaterial({ color: new THREE.Color('#d9482b'), roughness: 0.7 });
  private readonly skinMat = new THREE.MeshStandardMaterial({ color: new THREE.Color('#d6a47a'), roughness: 0.7 });
  private readonly seated = new WeakMap<THREE.Object3D, THREE.Object3D[]>();

  /** Shows `count` crew on a boat's body (as many as it has seats); returns how many sit there now. */
  sync(body: THREE.Object3D, vessel: VesselClass, count: number): number {
    const seats = crewSeats(vessel, count);
    let figures = this.seated.get(body);
    if (!figures) {
      if (!seats.length) {
        return 0;
      }
      figures = [];
      this.seated.set(body, figures);
    }
    const half = vesselModelLength(vessel) / 2;
    const halfBeam = (half * VESSELS[vessel].beam) / VESSELS[vessel].length;
    const y = SEAT_Y[vessel] ?? 0.3;
    seats.forEach(([along, across], i) => {
      let figure = figures![i];
      if (!figure) {
        figure = new THREE.Group().add(new THREE.Mesh(this.torsoGeo, this.jacketMat), new THREE.Mesh(this.headGeo, this.skinMat));
        figures!.push(figure);
        body.add(figure);
      }
      figure.position.set(along * half, y, across * halfBeam);
      figure.visible = true;
    });
    for (let i = seats.length; i < figures.length; i++) {
      figures[i].visible = false;
    }
    return seats.length;
  }

  dispose(): void {
    this.torsoGeo.dispose();
    this.headGeo.dispose();
    this.jacketMat.dispose();
    this.skinMat.dispose();
  }
}

/** Generous pick box around hull and rig (world units): small boats stay easy to click. */
const PICK_MARGIN = 0.15;
const box = new THREE.Box3();
const hit = new THREE.Vector3();

/**
 * The boat under a ray (hull and rig, not the kite), nearest to the camera;
 * `skip` (our own boat, the one we ride) never counts.
 */
export function pickBoat(ray: THREE.Ray, visuals: ReadonlyMap<string, BoatVisual>, skip: readonly (string | null)[]): string | null {
  let best: string | null = null;
  let bestDistance = Infinity;
  for (const [id, visual] of visuals) {
    if (!visual.group.visible || skip.includes(id)) {
      continue;
    }
    box.setFromObject(visual.body).expandByScalar(PICK_MARGIN);
    if (ray.intersectBox(box, hit)) {
      const d = hit.distanceTo(ray.origin);
      if (d < bestDistance) {
        bestDistance = d;
        best = id;
      }
    }
  }
  return best;
}
