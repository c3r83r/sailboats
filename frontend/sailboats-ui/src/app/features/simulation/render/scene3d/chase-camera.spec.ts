import * as THREE from 'three';
import { KITE_LINE_LENGTH } from '../sim-render-utils';
import { VESSEL_FRAMING } from './boat-visual';
import { ChaseCamera, raiseLook } from './chase-camera';

const DT = 1 / 60;

/** Runs the camera for `seconds` behind a boat at (x, y, z) heading `head` (rad). */
function run(cam: ChaseCamera, seconds: number, x: number, y: number, z: number, head: number, each?: () => void): void {
  for (let t = 0; t < seconds; t += DT) {
    cam.update(DT, x, y, z, head);
    each?.();
  }
}

/** Shortest distance from `p` to the camera's line of sight (a ray from the camera). */
function missDistance(cam: ChaseCamera, p: THREE.Vector3): number {
  const origin = cam.camera.position;
  const dir = cam.camera.getWorldDirection(new THREE.Vector3());
  const along = p.clone().sub(origin).dot(dir);
  return along < 0 ? Infinity : origin.clone().addScaledVector(dir, along).distanceTo(p);
}

describe('ChaseCamera', () => {
  it('snaps astern of the boat on the first frame and looks at it', () => {
    const cam = new ChaseCamera();
    cam.update(DT, 40, 0, 30, 0); // bow along +X
    const p = cam.camera.position;
    expect(p.x).toBeLessThan(40 - 3); // astern
    expect(p.z).toBeCloseTo(30, 6);
    expect(p.y).toBeGreaterThan(0.6); // above the water
    expect(missDistance(cam, new THREE.Vector3(40, 0, 30))).toBeLessThan(2);
  });

  it('follows the boat as it sails and turns, staying astern at the chase distance', () => {
    const cam = new ChaseCamera();
    cam.update(DT, 0, 0, 0, 0);
    const start = cam.camera.position.distanceTo(new THREE.Vector3(0, 0, 0));

    // Sail 20 units to +X: the camera trails and settles at the same distance.
    run(cam, 4, 20, 0, 0, 0);
    const boat = new THREE.Vector3(20, 0, 0);
    expect(cam.camera.position.x).toBeLessThan(20);
    expect(cam.camera.position.distanceTo(boat)).toBeCloseTo(start, 1);
    expect(missDistance(cam, boat)).toBeLessThan(2);

    // Turn to +Z (south on the map): the camera swings round astern, to -Z.
    run(cam, 4, 20, 0, 0, Math.PI / 2);
    expect(cam.camera.position.z).toBeLessThan(-3);
    expect(Math.abs(cam.camera.position.x - 20)).toBeLessThan(0.5);
    expect(missDistance(cam, boat)).toBeLessThan(2);
  });

  it('turns round the boat and tilts with a mouse drag, as with the arrow keys, until C resets it', () => {
    const boat = new THREE.Vector3(0, 0, 0);
    const keys = new ChaseCamera();
    keys.update(DT, 0, 0, 0, 0);
    keys.orbitDir = 1; // right arrow held for half a second
    let steps = 0;
    run(keys, 0.5, 0, 0, 0, 0, () => steps++);
    keys.orbitDir = 0;
    run(keys, 3, 0, 0, 0, 0);

    const dragged = new ChaseCamera();
    dragged.update(DT, 0, 0, 0, 0);
    dragged.drag(1.8 * DT * steps, 0); // the same turn (1.8 rad/s held), dragged to the right
    run(dragged, 3, 0, 0, 0, 0);
    expect(dragged.camera.position.distanceTo(keys.camera.position)).toBeLessThan(0.05);
    expect(missDistance(dragged, boat)).toBeLessThan(2);

    // Dragged down: higher, looking down at the boat; never below the floor or over the top.
    const before = dragged.camera.position.y;
    dragged.drag(0, 0.5);
    run(dragged, 3, 0, 0, 0, 0);
    expect(dragged.camera.position.y).toBeGreaterThan(before + 0.5);
    dragged.drag(0, 50);
    run(dragged, 3, 0, 0, 0, 0);
    expect(Math.hypot(dragged.camera.position.x, dragged.camera.position.z)).toBeGreaterThan(0.5); // not straight overhead
    dragged.drag(NaN, NaN); // a broken event changes nothing
    expect(Number.isFinite(dragged.camera.position.y)).toBe(true);

    dragged.resetView();
    run(dragged, 4, 0, 0, 0, 0);
    expect(dragged.camera.position.x).toBeLessThan(-3); // astern again
  });

  it('eases instead of snapping once it has a first frame', () => {
    const cam = new ChaseCamera();
    cam.update(DT, 0, 0, 0, 0);
    const before = cam.camera.position.clone();
    cam.update(DT, 10, 0, 0, 0);
    const moved = cam.camera.position.distanceTo(before);
    expect(moved).toBeGreaterThan(0);
    expect(moved).toBeLessThan(2); // one frame covers a fraction of the 10-unit jump
    // A teleport jumps the camera right behind the boat instead.
    cam.snapNextFrame();
    cam.update(DT, 60, 0, 60, 0);
    expect(cam.camera.position.distanceTo(new THREE.Vector3(60, 0, 60))).toBeLessThan(10);
  });

  it('frames the rider and his kite on 25 m (5-unit) lines anywhere on the window', () => {
    const boat = new THREE.Vector3(50, 0, 40);
    const framing = VESSEL_FRAMING.kite;
    for (const elevDeg of [15, 40, 70]) {
      for (const azDeg of [-60, 0, 60]) {
        const cam = new ChaseCamera();
        cam.setFraming(framing.radius, framing.look);
        // Heading +X, the wind blowing toward +Z: the kite downwind of the rider, on the lines' sphere.
        const e = (elevDeg * Math.PI) / 180;
        const a = (azDeg * Math.PI) / 180;
        const kite = boat.clone().add(new THREE.Vector3(-Math.sin(a) * Math.cos(e), Math.sin(e), Math.cos(a) * Math.cos(e)).multiplyScalar(KITE_LINE_LENGTH));
        cam.update(DT, boat.x, boat.y, boat.z, 0);
        cam.setSubject(kite.x, kite.y, kite.z, true);
        run(cam, 4, boat.x, boat.y, boat.z, 0);
        cam.camera.updateMatrixWorld(true);
        for (const p of [boat, kite]) {
          const ndc = p.clone().project(cam.camera);
          expect(Math.abs(ndc.x)).toBeLessThan(0.95);
          expect(Math.abs(ndc.y)).toBeLessThan(0.95);
          expect(ndc.z).toBeLessThan(1); // in front of the camera
        }
      }
    }
  });

  it('keeps a flying kite in frame, then eases back without swinging toward the origin when it falls', () => {
    const boat = new THREE.Vector3(50, 0, 40);
    // A kite on its 5-unit lines, downwind (+Z) and to the side, ~35 deg up.
    const kite = new THREE.Vector3(52.2, 2.87, 43.4);

    // The same session twice: the kite falls in both, but one reports it at the
    // origin when it goes inactive (as the snapshot does once the kite is down).
    const fallsToOrigin = new ChaseCamera();
    const keepsKite = new ChaseCamera();
    for (const cam of [fallsToOrigin, keepsKite]) {
      cam.update(DT, boat.x, boat.y, boat.z, 0);
      cam.setSubject(kite.x, kite.y, kite.z, true);
    }
    run(fallsToOrigin, 3, boat.x, boat.y, boat.z, 0);
    run(keepsKite, 3, boat.x, boat.y, boat.z, 0);
    // With the kite up the camera has swung away from it (kite to +Z: camera to -Z) and backed off.
    expect(fallsToOrigin.camera.position.z).toBeLessThan(boat.z - 0.5);

    fallsToOrigin.setSubject(0, 0, 0, false);
    keepsKite.setSubject(kite.x, kite.y, kite.z, false);
    const toOrigin = new THREE.Vector3().sub(boat).setY(0).normalize();
    const view = new THREE.Vector3();
    for (let t = 0; t < 4; t += DT) {
      fallsToOrigin.update(DT, boat.x, boat.y, boat.z, 0);
      keepsKite.update(DT, boat.x, boat.y, boat.z, 0);
      // The fading subject is the last kite position, not the origin.
      expect(fallsToOrigin.camera.position.equals(keepsKite.camera.position)).toBe(true);
      expect(fallsToOrigin.camera.quaternion.equals(keepsKite.camera.quaternion)).toBe(true);
      // It keeps looking at the rider, and never toward the lake corner at (0, 0).
      expect(missDistance(fallsToOrigin, boat)).toBeLessThan(5);
      fallsToOrigin.camera.getWorldDirection(view).setY(0).normalize();
      expect(view.dot(toOrigin)).toBeLessThan(0);
    }
    // Back to the plain astern view.
    expect(fallsToOrigin.camera.position.x).toBeLessThan(boat.x - 3);
    expect(Math.abs(fallsToOrigin.camera.position.z - boat.z)).toBeLessThan(0.5);
  });

  it('looks up into the sky when tilted past its lowest orbit, staying above the water, until C resets it', () => {
    const boat = new THREE.Vector3(0, 0, 0);
    const plain = new ChaseCamera();
    run(plain, 3, 0, 0, 0, 0);
    const view = new THREE.Vector3();
    const defaultPitch = plain.camera.getWorldDirection(view).y;
    expect(defaultPitch).toBeLessThan(0); // the default view looks down at the boat, as before

    const cam = new ChaseCamera();
    run(cam, 1, 0, 0, 0, 0);
    cam.drag(0, -10); // far past the lowest orbit (a drag up)
    run(cam, 3, 0, 0, 0, 0);
    cam.camera.getWorldDirection(view);
    expect(view.y).toBeGreaterThan(Math.sin(1.3)); // near the zenith...
    expect(view.y).toBeLessThan(0.999); // ...never exactly vertical
    expect(view.x).toBeGreaterThan(0); // still facing ahead, over the bow
    expect(cam.camera.position.y).toBeGreaterThan(0.5); // above the water
    expect(cam.camera.position.x).toBeLessThan(-3); // astern, as on the lowest orbit

    // A drag back down lowers the view again; C goes back to the default view.
    cam.drag(0, 1.2);
    run(cam, 3, 0, 0, 0, 0);
    expect(cam.camera.getWorldDirection(view).y).toBeLessThan(0.3);
    cam.resetView();
    run(cam, 4, 0, 0, 0, 0);
    expect(cam.camera.getWorldDirection(view).y).toBeCloseTo(defaultPitch, 3);
    expect(missDistance(cam, boat)).toBeLessThan(2);
  });

  it('raises the look point by an angle, as far away and never past the steepest pitch', () => {
    const eye = new THREE.Vector3(0, 1, 0);
    const look = new THREE.Vector3(10, 1, 0);
    const out = new THREE.Vector3();
    expect(raiseLook(eye, look, 0, 1.38, out).equals(look)).toBe(true);
    raiseLook(eye, look, Math.PI / 6, 1.38, out);
    expect(out.distanceTo(eye)).toBeCloseTo(10, 6);
    expect(Math.atan2(out.y - eye.y, out.x - eye.x)).toBeCloseTo(Math.PI / 6, 6);
    raiseLook(eye, look, 3, 1.38, out);
    expect(Math.atan2(out.y - eye.y, out.x - eye.x)).toBeCloseTo(1.38, 6);
    expect(out.z).toBeCloseTo(0, 9);
  });
});
