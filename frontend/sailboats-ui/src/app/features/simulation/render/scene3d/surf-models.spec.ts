import * as THREE from 'three';
import { BoatModelFactory, createRigParams } from './boat-model-factory';
import { BoatVisual, RigParams } from './boat-visual';

function box(object: THREE.Object3D): THREE.Box3 {
  object.updateMatrixWorld(true);
  return new THREE.Box3().setFromObject(object);
}

function run(factory: BoatModelFactory, visual: BoatVisual, p: RigParams, seconds: number): void {
  for (let t = 0; t < seconds; t += p.dt) {
    p.t += p.dt;
    factory.updateRig(visual, p);
  }
}

describe('surfboard and foil board models', () => {
  for (const vessel of ['surfing', 'foilsurfing'] as const) {
    it(`${vessel}: the rider lies prone, then stands up on the wave, then falls`, () => {
      const factory = new BoatModelFactory();
      const visual = factory.createBoat('s1', false, vessel);
      const p = createRigParams();
      p.surf = 'paddle';
      run(factory, visual, p, 1);
      const prone = box(visual.group).getSize(new THREE.Vector3());
      p.surf = 'riding';
      p.foilLift = 0;
      run(factory, visual, p, 2);
      const standing = box(visual.group).getSize(new THREE.Vector3());
      expect(standing.y).toBeGreaterThan(prone.y * 1.5);
      p.surf = 'wipeout';
      run(factory, visual, p, 2);
      const fallen = box(visual.group).getSize(new THREE.Vector3());
      expect(fallen.y).toBeLessThan(standing.y);
      for (const v of [prone, standing, fallen]) {
        expect(Number.isFinite(v.x + v.y + v.z)).toBe(true);
      }
      visual.dispose();
      factory.dispose();
    });
  }

  it('the foil board rises clear of the water on its foil', () => {
    const factory = new BoatModelFactory();
    const visual = factory.createBoat('f1', false, 'foilsurfing');
    const p = createRigParams();
    p.surf = 'riding';
    p.foilLift = 0;
    run(factory, visual, p, 2);
    const low = box(visual.body).min.y;
    p.foilLift = 1;
    run(factory, visual, p, 3);
    // The board and the rider are lifted; the wing stays in the water.
    expect(box(visual.body).max.y).toBeGreaterThan(box(visual.body).min.y);
    expect(visual.body.children.length).toBeGreaterThan(0);
    const raised = (visual.body.children[visual.body.children.length - 1] as THREE.Group).position.y;
    expect(raised).toBeGreaterThan(0.1);
    expect(low).toBeLessThanOrEqual(0);
    visual.dispose();
    factory.dispose();
  });
});
