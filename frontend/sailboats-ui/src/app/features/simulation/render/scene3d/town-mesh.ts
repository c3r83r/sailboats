import * as THREE from 'three';
import { TerrainField } from '../terrain-field';
import { ROOF_OVERHANG, STOREY_HEIGHT, TownHouse, TownLayout, WINDOW_SPOTS, houseCorners } from '../town-layout';
import { Environment } from '../weather-visuals';
import { enhanceAlbedo } from './pbr-albedo';
import { setSrgb } from './three-color';
import { TerrainRelief } from './terrain-mesh';

// Houses are drawn at their layout size (one world unit ~ 5 m: a rider is
// ~0.4 units tall), with doors and windows sized for people: a door of
// 1 x 2.1 m, windows of 1 x 1.1 m with the sill a metre up.
/** Snow lying on the roofs in winter (the roof's own colour shows a little at the eaves). */
const ROOF_SNOW = new THREE.Color('#f2f6fa');
const WINDOW_WIDTH = 0.2;
const WINDOW_HEIGHT = 0.22;
const WINDOW_SILL = 0.2;
const WINDOW_DEPTH = 0.03;
const DOOR_WIDTH = 0.2;
const DOOR_HEIGHT = 0.42;
const CHIMNEY_SIZE = 0.13;
const CHIMNEY_ABOVE_RIDGE = 0.1;
const WINDOW_DARK = [0.16, 0.19, 0.23] as const;
const WINDOW_LIT = [1, 0.8, 0.48] as const;
/** Share of windows that light up at night. */
const LIT_SHARE = 0.7;
const WALL_BURY = 0.08; // walls start a little below the lowest corner (no floating on slopes)
const PLAZA_LIFT = 0.012;
/** The plaza is a low terrace: its paving reaches this far down where the ground falls away. */
const PLAZA_DEPTH = 0.4;
const PIER_DECK_Y = 0.2;
const PIER_DECK_THICKNESS = 0.06;
const PIER_POST_SPACING = 0.6;
const PIER_POST_RADIUS = 0.04;
const PIER_POST_BOTTOM = -0.85;

/** Windows of a house: one row per floor on both long walls, less the front door. */
function windowCount(h: TownHouse): number {
  return h.storeys * WINDOW_SPOTS.length * 2 - 1;
}

const Y_AXIS = new THREE.Vector3(0, 1, 0);

/**
 * Port towns in 3D: every house wall, gable roof, chimney, window, door,
 * plaza, pier deck and pier post of the whole lake is drawn with one
 * InstancedMesh per part (eight draw calls in total), from the deterministic
 * {@link TownLayout}s. Built once per map and freed on the next map / destroy.
 * Lit by the scene lights; the windows light up after dusk ({@link update}).
 */
export class TownMesh {
  private readonly boxGeo: THREE.BoxGeometry;
  private readonly wallGeo: THREE.BoxGeometry;
  private readonly roofGeo: THREE.BufferGeometry;
  private readonly plazaGeo: THREE.CylinderGeometry;
  private readonly postGeo: THREE.CylinderGeometry;
  private readonly wallMat = enhanceAlbedo(new THREE.MeshStandardMaterial({ color: 0xffffff, roughness: 0.85, envMapIntensity: 0.5 }), 'walls');
  private readonly roofMat = enhanceAlbedo(new THREE.MeshStandardMaterial({ color: 0xffffff, roughness: 0.7, envMapIntensity: 0.5 }), 'roofs');
  private readonly plazaMat = new THREE.MeshStandardMaterial({ color: new THREE.Color('#cbbf9f'), roughness: 1 });
  private readonly deckMat = new THREE.MeshStandardMaterial({ color: new THREE.Color('#8a6a44'), roughness: 0.9 });
  private readonly postMat = new THREE.MeshStandardMaterial({ color: new THREE.Color('#4e3a22'), roughness: 0.9 });
  private readonly doorMat = new THREE.MeshStandardMaterial({ color: new THREE.Color('#5a3d28'), roughness: 0.8 });
  private readonly chimneyMat = new THREE.MeshStandardMaterial({ color: new THREE.Color('#8d5a48'), roughness: 0.9 });
  /** Unlit material: dark glass by day, warm light after dusk (set per frame). */
  private readonly windowMat = new THREE.MeshBasicMaterial({ color: 0x2a3340 });
  private readonly windowColor: [number, number, number] = [0, 0, 0];
  private meshes: THREE.InstancedMesh[] = [];

  // Scratch objects for composing instance matrices.
  private readonly m = new THREE.Matrix4();
  private readonly q = new THREE.Quaternion();
  private readonly p = new THREE.Vector3();
  private readonly s = new THREE.Vector3();
  private readonly c = new THREE.Color();

  constructor(private readonly scene: THREE.Scene) {
    this.wallGeo = new THREE.BoxGeometry(1, 1, 1);
    this.wallGeo.translate(0, 0.5, 0); // base at y = 0
    this.boxGeo = new THREE.BoxGeometry(1, 1, 1); // centred (pier decks)
    this.roofGeo = makeGableRoof();
    this.plazaGeo = new THREE.CylinderGeometry(1, 1, PLAZA_DEPTH, 24);
    this.plazaGeo.translate(0, -PLAZA_DEPTH / 2, 0); // top face at y = 0
    this.postGeo = new THREE.CylinderGeometry(PIER_POST_RADIUS, PIER_POST_RADIUS, 1, 6);
  }

  /** `winter`: the roofs under snow. */
  build(towns: readonly TownLayout[], field: TerrainField, relief: TerrainRelief, winter = false): void {
    this.clear();
    this.plazaMat.color.set(winter ? '#eef3f8' : '#cbbf9f');
    const houses = towns.reduce((n, t) => n + t.houses.length, 0);
    const piers = towns.filter((t) => t.pier).length;

    if (houses > 0) {
      const walls = new THREE.InstancedMesh(this.wallGeo, this.wallMat, houses);
      const roofs = new THREE.InstancedMesh(this.roofGeo, this.roofMat, houses);
      const chimneys = new THREE.InstancedMesh(this.wallGeo, this.chimneyMat, houses);
      const doors = new THREE.InstancedMesh(this.boxGeo, this.doorMat, houses);
      const windows = new THREE.InstancedMesh(
        this.boxGeo,
        this.windowMat,
        towns.reduce((n, t) => n + t.houses.reduce((m, h) => m + windowCount(h), 0), 0),
      );
      let k = 0;
      let w = 0;
      for (const town of towns) {
        for (const h of town.houses) {
          // Ground under the footprint: walls reach from just below the lowest
          // corner to the wall height above the highest one (the floor level).
          const corners = houseCorners(h);
          let lo = Infinity;
          let hi = -Infinity;
          for (let n = 0; n < corners.length; n += 2) {
            const y = relief.yAt(corners[n], corners[n + 1]);
            lo = Math.min(lo, y);
            hi = Math.max(hi, y);
          }
          const base = lo - WALL_BURY;
          const top = hi + h.wallHeight;
          this.q.setFromAxisAngle(Y_AXIS, -h.angle);
          this.m.compose(this.p.set(h.x, base, h.y), this.q, this.s.set(h.length, top - base, h.width));
          walls.setMatrixAt(k, this.m);
          walls.setColorAt(k, this.c.set(h.wallColor));
          this.m.compose(
            this.p.set(h.x, top, h.y),
            this.q,
            this.s.set(h.length + ROOF_OVERHANG * 2, h.roofHeight, h.width + ROOF_OVERHANG * 2),
          );
          roofs.setMatrixAt(k, this.m);
          roofs.setColorAt(k, winter ? this.c.set(h.roofColor).lerp(ROOF_SNOW, 0.88) : this.c.set(h.roofColor));
          // Along the ridge (ux, uy) and out of the long walls (nx, ny).
          const ux = Math.cos(h.angle);
          const uy = Math.sin(h.angle);
          const nx = -uy;
          const ny = ux;
          // A brick chimney through one roof plane, near a gable.
          const chimneySide = fract(Math.sin(h.x * 4.31 + h.y * 9.17) * 1531.7) < 0.5 ? 1 : -1;
          const cx = h.x + ux * h.length * 0.28 * chimneySide + nx * h.width * 0.18;
          const cy = h.y + uy * h.length * 0.28 * chimneySide + ny * h.width * 0.18;
          const chimneyBase = top + h.roofHeight * 0.35;
          this.m.compose(
            this.p.set(cx, chimneyBase, cy),
            this.q,
            this.s.set(CHIMNEY_SIZE, top + h.roofHeight + CHIMNEY_ABOVE_RIDGE - chimneyBase, CHIMNEY_SIZE),
          );
          chimneys.setMatrixAt(k, this.m);
          // Doors and windows keep their size on a small hut, as long as they fit the wall.
          const out = h.width / 2 + WINDOW_DEPTH * 0.3;
          const floor = Math.min(STOREY_HEIGHT, h.wallHeight / h.storeys);
          const doorHeight = Math.min(DOOR_HEIGHT, floor * 0.82);
          const windowHeight = Math.min(WINDOW_HEIGHT, floor * 0.45);
          const sill = Math.min(WINDOW_SILL, floor * 0.38);
          const windowWidth = Math.min(WINDOW_WIDTH, h.length * 0.16);
          // The front door: middle of the ground floor on the +normal wall.
          this.m.compose(
            this.p.set(h.x + nx * out, hi + doorHeight / 2, h.y + ny * out),
            this.q,
            this.s.set(Math.min(DOOR_WIDTH, h.length * 0.18), doorHeight, WINDOW_DEPTH),
          );
          doors.setMatrixAt(k, this.m);
          // A row of windows per floor on both long walls.
          for (let level = 0; level < h.storeys; level++) {
            const wy = hi + level * floor + sill + windowHeight / 2;
            for (const side of [1, -1]) {
              for (const spot of WINDOW_SPOTS) {
                if (level === 0 && side === 1 && spot === 0) {
                  continue; // the door
                }
                const along = spot * h.length;
                this.m.compose(
                  this.p.set(h.x + ux * along + nx * out * side, wy, h.y + uy * along + ny * out * side),
                  this.q,
                  this.s.set(windowWidth, windowHeight, WINDOW_DEPTH),
                );
                windows.setMatrixAt(w, this.m);
                // Not every window is lit: a fixed pattern from the house position.
                const on = fract(Math.sin(h.x * 12.9898 + h.y * 78.233 + w * 3.7) * 43758.5453) < LIT_SHARE;
                windows.setColorAt(w, this.c.setRGB(on ? 1 : 0.28, on ? 1 : 0.28, on ? 1 : 0.28));
                w++;
              }
            }
          }
          k++;
        }
      }
      walls.castShadow = walls.receiveShadow = true;
      roofs.castShadow = roofs.receiveShadow = true;
      chimneys.castShadow = true;
      this.add(walls, roofs, chimneys, doors, windows);
    }

    if (towns.length > 0) {
      const plazas = new THREE.InstancedMesh(this.plazaGeo, this.plazaMat, towns.length);
      towns.forEach((t, i) => {
        const y = relief.yAt(t.plazaX, t.plazaY) + PLAZA_LIFT;
        this.q.identity();
        this.m.compose(this.p.set(t.plazaX, y, t.plazaY), this.q, this.s.set(t.plazaRadius, 1, t.plazaRadius));
        plazas.setMatrixAt(i, this.m);
      });
      plazas.receiveShadow = true;
      this.add(plazas);
    }

    if (piers > 0) {
      const decks = new THREE.InstancedMesh(this.boxGeo, this.deckMat, piers * 2);
      const postSpots: number[] = [];
      let d = 0;
      for (const town of towns) {
        const pier = town.pier;
        if (!pier) {
          continue;
        }
        const dx = pier.x1 - pier.x0;
        const dy = pier.y1 - pier.y0;
        const len = Math.hypot(dx, dy);
        const ang = Math.atan2(dy, dx);
        this.q.setFromAxisAngle(Y_AXIS, -ang);
        // Walkway from the shore out to the quay…
        this.m.compose(
          this.p.set(pier.x0 + dx / 2, PIER_DECK_Y, pier.y0 + dy / 2),
          this.q,
          this.s.set(len, PIER_DECK_THICKNESS, pier.width),
        );
        decks.setMatrixAt(d++, this.m);
        // …and the T-head across its end.
        const ux = dx / Math.max(1e-6, len);
        const uy = dy / Math.max(1e-6, len);
        const hx = pier.x1 - ux * pier.width * 0.5;
        const hy = pier.y1 - uy * pier.width * 0.5;
        this.m.compose(this.p.set(hx, PIER_DECK_Y, hy), this.q, this.s.set(pier.width, PIER_DECK_THICKNESS, pier.headLength));
        decks.setMatrixAt(d++, this.m);
        // Posts along both edges, only where they stand in the water.
        for (let t = PIER_POST_SPACING; t <= len; t += PIER_POST_SPACING) {
          for (const side of [-1, 1]) {
            const px = pier.x0 + ux * t - uy * side * pier.width * 0.45;
            const py = pier.y0 + uy * t + ux * side * pier.width * 0.45;
            if (field.heightAt(px, py) < 0) {
              postSpots.push(px, py);
            }
          }
        }
      }
      decks.castShadow = decks.receiveShadow = true;
      this.add(decks);
      if (postSpots.length) {
        const posts = new THREE.InstancedMesh(this.postGeo, this.postMat, postSpots.length / 2);
        const postLen = PIER_DECK_Y - PIER_POST_BOTTOM;
        this.q.identity();
        for (let i = 0; i < postSpots.length; i += 2) {
          this.m.compose(this.p.set(postSpots[i], PIER_POST_BOTTOM + postLen / 2, postSpots[i + 1]), this.q, this.s.set(1, postLen, 1));
          posts.setMatrixAt(i / 2, this.m);
        }
        posts.castShadow = true;
        this.add(posts);
      }
    }
  }

  /** Windows: dark glass by day, warm light when the lamps come on. */
  update(env: Environment): void {
    const on = env.lampsOn;
    for (let i = 0; i < 3; i++) {
      this.windowColor[i] = WINDOW_DARK[i] + (WINDOW_LIT[i] - WINDOW_DARK[i]) * on;
    }
    setSrgb(this.windowMat.color, this.windowColor);
  }

  clear(): void {
    for (const mesh of this.meshes) {
      this.scene.remove(mesh);
      mesh.dispose();
    }
    this.meshes = [];
  }

  dispose(): void {
    this.clear();
    this.boxGeo.dispose();
    this.wallGeo.dispose();
    this.roofGeo.dispose();
    this.plazaGeo.dispose();
    this.postGeo.dispose();
    this.wallMat.dispose();
    this.roofMat.dispose();
    this.plazaMat.dispose();
    this.deckMat.dispose();
    this.postMat.dispose();
    this.doorMat.dispose();
    this.chimneyMat.dispose();
    this.windowMat.dispose();
  }

  private add(...meshes: THREE.InstancedMesh[]): void {
    for (const mesh of meshes) {
      mesh.instanceMatrix.needsUpdate = true;
      if (mesh.instanceColor) {
        mesh.instanceColor.needsUpdate = true;
      }
      mesh.computeBoundingSphere(); // static instances: cull the whole set as one
      this.scene.add(mesh);
      this.meshes.push(mesh);
    }
  }
}

function fract(v: number): number {
  return v - Math.floor(v);
}

/**
 * Unit gable roof: footprint -0.5..0.5 in x (along the ridge) and z, eaves at
 * y = 0, ridge at y = 1 along x. Non-indexed so each face gets a flat normal.
 */
function makeGableRoof(): THREE.BufferGeometry {
  const a = [-0.5, 0, -0.5];
  const b = [0.5, 0, -0.5];
  const c = [0.5, 0, 0.5];
  const d = [-0.5, 0, 0.5];
  const e = [-0.5, 1, 0]; // ridge ends
  const f = [0.5, 1, 0];
  const tris = [
    // Two roof planes (counter-clockwise seen from outside).
    a, e, f, a, f, b,
    d, c, f, d, f, e,
    // Gable ends.
    a, d, e,
    b, f, c,
    // Underside (seen from below the eaves).
    a, b, c, a, c, d,
  ];
  const pos = new Float32Array(tris.length * 3);
  tris.forEach((v, i) => pos.set(v, i * 3));
  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.BufferAttribute(pos, 3));
  geo.computeVertexNormals();
  return geo;
}
