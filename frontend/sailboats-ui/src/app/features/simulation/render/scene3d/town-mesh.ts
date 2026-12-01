import * as THREE from 'three';
import { TerrainField } from '../terrain-field';
import { TownLayout, houseCorners } from '../town-layout';
import { Environment } from '../weather-visuals';
import { enhanceAlbedo } from './pbr-albedo';
import { setSrgb } from './three-color';
import { TerrainRelief } from './terrain-mesh';

/**
 * 3D houses are drawn smaller than their layout footprint: next to the 3D
 * yacht (mast ~1.8 units) full-size cottages read as too big. Positions stay
 * the layout's, so the town plan matches the 2D view.
 */
const HOUSE_SCALE = 0.65;
const ROOF_OVERHANG = 0.035;
const WINDOW_WIDTH = 0.09;
const WINDOW_HEIGHT = 0.075;
const WINDOW_DEPTH = 0.02;
const WINDOW_DARK = [0.16, 0.19, 0.23] as const;
const WINDOW_LIT = [1, 0.8, 0.48] as const;
/** Share of windows that light up at night. */
const LIT_SHARE = 0.75;
const WALL_BURY = 0.06; // walls start a little below the lowest corner (no floating on slopes)
const PLAZA_LIFT = 0.012;
const PIER_DECK_Y = 0.16;
const PIER_DECK_THICKNESS = 0.05;
const PIER_POST_SPACING = 0.38;
const PIER_POST_RADIUS = 0.028;
const PIER_POST_BOTTOM = -0.85;

const Y_AXIS = new THREE.Vector3(0, 1, 0);

/**
 * Port towns in 3D: every house wall, gable roof, window, plaza, pier deck and
 * pier post of the whole lake is drawn with one InstancedMesh per part (six
 * draw calls in total), from the deterministic {@link TownLayout}s. Built once
 * per map and freed on the next map / destroy. Lit by the scene lights; the
 * windows light up after dusk ({@link update}).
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
    this.plazaGeo = new THREE.CylinderGeometry(1, 1, 0.05, 24);
    this.postGeo = new THREE.CylinderGeometry(PIER_POST_RADIUS, PIER_POST_RADIUS, 1, 6);
  }

  build(towns: readonly TownLayout[], field: TerrainField, relief: TerrainRelief): void {
    this.clear();
    const houses = towns.reduce((n, t) => n + t.houses.length, 0);
    const piers = towns.filter((t) => t.pier).length;

    if (houses > 0) {
      const walls = new THREE.InstancedMesh(this.wallGeo, this.wallMat, houses);
      const roofs = new THREE.InstancedMesh(this.roofGeo, this.roofMat, houses);
      const windows = new THREE.InstancedMesh(this.boxGeo, this.windowMat, houses * 2);
      let k = 0;
      for (const town of towns) {
        for (const layoutHouse of town.houses) {
          const h = {
            ...layoutHouse,
            length: layoutHouse.length * HOUSE_SCALE,
            width: layoutHouse.width * HOUSE_SCALE,
            wallHeight: layoutHouse.wallHeight * HOUSE_SCALE,
            roofHeight: layoutHouse.roofHeight * HOUSE_SCALE,
          };
          // Ground under the footprint: walls reach from just below the lowest
          // corner to the wall height above the highest one.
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
          roofs.setColorAt(k, this.c.set(h.roofColor));
          // One window on each long wall, a little above mid-height.
          const nx = -Math.sin(h.angle) * (h.width / 2 + WINDOW_DEPTH * 0.3);
          const ny = Math.cos(h.angle) * (h.width / 2 + WINDOW_DEPTH * 0.3);
          for (const side of [1, -1]) {
            this.m.compose(
              this.p.set(h.x + nx * side, hi + h.wallHeight * 0.55, h.y + ny * side),
              this.q,
              this.s.set(WINDOW_WIDTH, WINDOW_HEIGHT, WINDOW_DEPTH),
            );
            windows.setMatrixAt(k * 2 + (side > 0 ? 0 : 1), this.m);
            // Not every window is lit: a fixed pattern from the house position.
            const on = fract(Math.sin(h.x * 12.9898 + h.y * 78.233 + side) * 43758.5453) < LIT_SHARE;
            windows.setColorAt(k * 2 + (side > 0 ? 0 : 1), this.c.setRGB(on ? 1 : 0.28, on ? 1 : 0.28, on ? 1 : 0.28));
          }
          k++;
        }
      }
      walls.castShadow = walls.receiveShadow = true;
      roofs.castShadow = roofs.receiveShadow = true;
      this.add(walls, roofs, windows);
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
