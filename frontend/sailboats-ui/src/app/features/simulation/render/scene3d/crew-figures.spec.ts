import * as THREE from 'three';
import { VesselClass } from '../../../../store/simulation/simulation.models';
import { crewPlaces } from '../../crew/crew';
import { BoatVisual } from './boat-visual';
import { CrewFigures, pickBoat } from './crew-figures';

const shown = (body: THREE.Object3D): number => body.children.filter((c) => c.visible).length;

describe('CrewFigures', () => {
  it('seats a figure per crew member, as many as the boat has places', () => {
    const figures = new CrewFigures();
    for (const vessel of ['schooner', 'sloop', 'omega', 'jetski'] as VesselClass[]) {
      const body = new THREE.Group();
      for (let n = 0; n <= crewPlaces(vessel) + 1; n++) {
        expect(figures.sync(body, vessel, n)).toBe(Math.min(n, crewPlaces(vessel)));
        expect(shown(body)).toBe(Math.min(n, crewPlaces(vessel)));
      }
      // Fewer aboard: the extra figures go, without new ones being built.
      const built = body.children.length;
      figures.sync(body, vessel, 1);
      expect(shown(body)).toBe(1);
      expect(body.children).toHaveLength(built);
      // Seats sit on the deck, apart from each other.
      figures.sync(body, vessel, crewPlaces(vessel));
      const spots = new Set(body.children.map((c) => `${c.position.x.toFixed(2)},${c.position.z.toFixed(2)}`));
      expect(spots.size).toBe(crewPlaces(vessel));
    }
    figures.dispose();
  });

  it('puts nobody on a board', () => {
    const figures = new CrewFigures();
    const body = new THREE.Group();
    expect(figures.sync(body, 'kite', 3)).toBe(0);
    expect(body.children).toHaveLength(0);
  });
});

describe('pickBoat', () => {
  const visual = (x: number): BoatVisual => {
    const v = new BoatVisual('sloop', new THREE.Group().add(new THREE.Mesh(new THREE.BoxGeometry(1, 0.5, 0.5))), false, 1, 1);
    v.group.position.set(x, 0, 0);
    v.group.updateMatrixWorld(true);
    return v;
  };

  it('picks the boat under the ray, nearest first, never the skipped ones', () => {
    const visuals = new Map([
      ['near', visual(5)],
      ['far', visual(10)],
    ]);
    const ray = new THREE.Ray(new THREE.Vector3(0, 0.1, 0), new THREE.Vector3(1, 0, 0));
    expect(pickBoat(ray, visuals, [])).toBe('near');
    expect(pickBoat(ray, visuals, ['near', null])).toBe('far');
    const up = new THREE.Ray(new THREE.Vector3(0, 0.1, 0), new THREE.Vector3(0, 1, 0));
    expect(pickBoat(up, visuals, [])).toBeNull();
  });
});
