import * as THREE from 'three';
import { Airfield } from '../../../../store/simulation/simulation.models';
import { FrameContext } from './scene-types';
import { TerrainRelief } from './terrain-mesh';

const TAU = Math.PI * 2;
/** Draped ground patches stand this far (scene units) above the terrain so they never flicker into it. */
const LIFT = 0.035;
const SOCK_POLE = 0.95;

/**
 * The aircraft's landing sites in 3D (server: Airfields), built once per map
 * on the same relief as the terrain: the helipad (a concrete pad on a plinth,
 * its white ring and H), the grass field (a mown meadow draped on the ground
 * with the balloon's launch cross), the hill launch (a cleared strip down the
 * slope) and the seaplane slipway (a concrete ramp into the water, a jetty on
 * posts and a hangar). A windsock by each turns with the wind every frame.
 */
export class AirfieldLayer {
  private readonly group = new THREE.Group();
  private readonly geos: THREE.BufferGeometry[] = [];
  /** The windsocks (turned to the wind every frame). */
  readonly socks: THREE.Object3D[] = [];
  private readonly mats = {
    concrete: new THREE.MeshStandardMaterial({ color: new THREE.Color('#9aa1a6'), roughness: 0.9 }),
    marking: new THREE.MeshStandardMaterial({ color: new THREE.Color('#f4f5ef'), roughness: 0.7 }),
    meadow: new THREE.MeshStandardMaterial({ color: new THREE.Color('#7fb055'), roughness: 1 }),
    mat: new THREE.MeshStandardMaterial({ color: new THREE.Color('#c7b385'), roughness: 1 }),
    wood: new THREE.MeshStandardMaterial({ color: new THREE.Color('#7b5c3a'), roughness: 0.9 }),
    wall: new THREE.MeshStandardMaterial({ color: new THREE.Color('#d9d4c7'), roughness: 0.85 }),
    roof: new THREE.MeshStandardMaterial({ color: new THREE.Color('#9b3b2f'), roughness: 0.8 }),
    pole: new THREE.MeshStandardMaterial({ color: new THREE.Color('#e6e6e6'), roughness: 0.5, metalness: 0.4 }),
    sock: new THREE.MeshStandardMaterial({ color: new THREE.Color('#ff7a2f'), roughness: 0.8, side: THREE.DoubleSide }),
  };

  constructor(scene: THREE.Scene) {
    this.group.name = 'airfields';
    scene.add(this.group);
  }

  /** Number of sites built (tests). */
  get siteCount(): number {
    return this.group.children.length;
  }

  build(airfields: readonly Airfield[], relief: TerrainRelief): void {
    this.clear();
    for (const a of airfields) {
      if (!Number.isFinite(a.x) || !Number.isFinite(a.y) || !(a.size > 0)) {
        continue;
      }
      const site = new THREE.Group();
      site.name = a.kind + ':' + a.id;
      switch (a.kind) {
        case 'helipad':
          this.helipad(site, a, relief);
          break;
        case 'field':
          this.field(site, a, relief);
          break;
        case 'launch':
          this.launch(site, a, relief);
          break;
        case 'seaplane':
          this.slipway(site, a, relief);
          break;
        default:
          continue;
      }
      this.group.add(site);
    }
  }

  /** Windsocks stream downwind. */
  update(frame: FrameContext): void {
    const yaw = -(frame.windDirection * Math.PI) / 180;
    const flutter = Math.sin(frame.t * 3.3) * 0.08;
    for (const s of this.socks) {
      s.rotation.y = yaw + flutter;
    }
  }

  clear(): void {
    this.group.clear();
    this.socks.length = 0;
    for (const g of this.geos) {
      g.dispose();
    }
    this.geos.length = 0;
  }

  dispose(): void {
    this.clear();
    this.group.removeFromParent();
    for (const m of Object.values(this.mats)) {
      m.dispose();
    }
  }

  // ---- sites ------------------------------------------------------------------

  private helipad(site: THREE.Group, a: Airfield, relief: TerrainRelief): void {
    // The top just above the ground the helicopter stands on (scene-3d puts it on the relief).
    const top = relief.yAt(a.x, a.y) + 0.015;
    let low = top;
    for (let k = 0; k < 8; k++) {
      const ang = (k / 8) * TAU;
      low = Math.min(low, relief.yAt(a.x + Math.cos(ang) * a.size, a.y + Math.sin(ang) * a.size));
    }
    // A levelled pad: its plinth reaches down to the lowest ground under it.
    const h = Math.max(0.1, top - low + 0.08);
    const pad = this.mesh(new THREE.CylinderGeometry(a.size, a.size * 1.02, h, 28), this.mats.concrete);
    pad.position.set(a.x, top - h / 2, a.y);
    site.add(pad);
    const ring = this.mesh(new THREE.RingGeometry(a.size * 0.72, a.size * 0.82, 32).rotateX(-Math.PI / 2), this.mats.marking);
    ring.position.set(a.x, top + 0.006, a.y);
    site.add(ring);
    const bar = new THREE.BoxGeometry(0.1, 0.012, a.size * 0.8);
    this.geos.push(bar);
    for (const dx of [-0.24, 0.24]) {
      const m = new THREE.Mesh(bar, this.mats.marking);
      m.position.set(a.x + dx * a.size, top + 0.008, a.y);
      site.add(m);
    }
    const cross = this.mesh(new THREE.BoxGeometry(a.size * 0.48, 0.012, 0.1), this.mats.marking);
    cross.position.set(a.x, top + 0.008, a.y);
    site.add(cross);
    this.windsock(site, a.x + a.size * 1.3, a.y - a.size * 0.6, relief);
  }

  private field(site: THREE.Group, a: Airfield, relief: TerrainRelief): void {
    const disc = new THREE.CircleGeometry(a.size * 1.12, 28).rotateX(-Math.PI / 2);
    this.drape(disc, a.x, a.y, relief);
    site.add(this.mesh(disc, this.mats.meadow));
    const y = relief.yAt(a.x, a.y) + LIFT + 0.01;
    for (const r of [Math.PI / 4, -Math.PI / 4]) {
      const bar = this.mesh(new THREE.BoxGeometry(a.size * 0.5, 0.012, 0.1), this.mats.marking);
      bar.position.set(a.x, y, a.y);
      bar.rotation.y = r;
      site.add(bar);
    }
    this.windsock(site, a.x + a.size * 1.1, a.y - a.size * 1.1, relief);
  }

  private launch(site: THREE.Group, a: Airfield, relief: TerrainRelief): void {
    const h = (a.heading * Math.PI) / 180;
    const length = a.size + 1.2;
    const strip = new THREE.PlaneGeometry(length, 1.3, 6, 2).rotateX(-Math.PI / 2).translate(length / 2 - 0.9, 0, 0).rotateY(-h);
    this.drape(strip, a.x, a.y, relief);
    site.add(this.mesh(strip, this.mats.mat));
    this.windsock(site, a.x - Math.sin(h) * 1.0, a.y + Math.cos(h) * 1.0, relief);
  }

  private slipway(site: THREE.Group, a: Airfield, relief: TerrainRelief): void {
    const h = (a.heading * Math.PI) / 180;
    const nx = Math.cos(h);
    const ny = Math.sin(h);
    // From the shore behind the mooring down into the water.
    const backD = a.size + 1.4;
    const bx = a.x - nx * backD;
    const by = a.y - ny * backD;
    const ex = a.x - nx * 0.55;
    const ey = a.y - ny * 0.55;
    const y0 = Math.max(0.02, relief.yAt(bx, by)) + 0.04;
    const y1 = -0.18;
    const run = Math.hypot(ex - bx, ey - by);
    const ramp = this.mesh(new THREE.BoxGeometry(Math.hypot(run, y0 - y1), 0.08, 0.84), this.mats.concrete);
    ramp.position.set((bx + ex) / 2, (y0 + y1) / 2, (by + ey) / 2);
    ramp.rotation.order = 'YZX';
    ramp.rotation.y = -h;
    ramp.rotation.z = -Math.atan2(y0 - y1, run);
    site.add(ramp);
    // A jetty on posts beside the ramp.
    const sx = -ny;
    const sy = nx;
    const jetty = this.mesh(new THREE.BoxGeometry(backD * 0.9, 0.06, 0.32), this.mats.wood);
    const jx = a.x - nx * backD * 0.45 + sx * 0.9;
    const jy = a.y - ny * backD * 0.45 + sy * 0.9;
    jetty.position.set(jx, 0.22, jy);
    jetty.rotation.y = -h;
    site.add(jetty);
    const post = new THREE.CylinderGeometry(0.04, 0.04, 0.9, 6);
    this.geos.push(post);
    for (const t of [-0.4, 0, 0.4]) {
      const p = new THREE.Mesh(post, this.mats.wood);
      p.position.set(jx + nx * t * backD, -0.2, jy + ny * t * backD);
      site.add(p);
    }
    // The hangar on the shore.
    const hx = bx - nx * 1.0;
    const hy = by - ny * 1.0;
    const ground = Math.max(0.03, relief.yAt(hx, hy));
    const wall = this.mesh(new THREE.BoxGeometry(1.2, 0.7, 1.4), this.mats.wall);
    wall.position.set(hx, ground + 0.35, hy);
    wall.rotation.y = -h;
    site.add(wall);
    const roof = this.mesh(new THREE.BoxGeometry(1.3, 0.12, 1.5), this.mats.roof);
    roof.position.set(hx, ground + 0.76, hy);
    roof.rotation.y = -h;
    site.add(roof);
    this.windsock(site, bx + sx * 1.6, by + sy * 1.6, relief);
  }

  // ---- helpers ----------------------------------------------------------------

  private windsock(site: THREE.Group, x: number, y: number, relief: TerrainRelief): void {
    const ground = Math.max(0.02, relief.yAt(x, y));
    const pole = this.mesh(new THREE.CylinderGeometry(0.02, 0.025, SOCK_POLE, 6), this.mats.pole);
    pole.position.set(x, ground + SOCK_POLE / 2, y);
    site.add(pole);
    const sock = new THREE.Group();
    sock.position.set(x, ground + SOCK_POLE - 0.06, y);
    // The cone streams along +X of its group (turned to the wind in update).
    const cone = this.mesh(new THREE.ConeGeometry(0.08, 0.42, 8, 1, true).rotateZ(Math.PI / 2).translate(0.23, 0, 0), this.mats.sock);
    sock.add(cone);
    site.add(sock);
    this.socks.push(sock);
  }

  /** Lays a flat (XZ) geometry centred at (x, y) onto the terrain, just above it. */
  private drape(geo: THREE.BufferGeometry, x: number, y: number, relief: TerrainRelief): void {
    const pos = geo.getAttribute('position') as THREE.BufferAttribute;
    for (let i = 0; i < pos.count; i++) {
      const px = pos.getX(i) + x;
      const pz = pos.getZ(i) + y;
      pos.setXYZ(i, px, Math.max(0.01, relief.yAt(px, pz)) + LIFT, pz);
    }
    pos.needsUpdate = true;
    geo.computeVertexNormals();
  }

  private mesh(geo: THREE.BufferGeometry, mat: THREE.Material): THREE.Mesh {
    this.geos.push(geo);
    const m = new THREE.Mesh(geo, mat);
    m.receiveShadow = true;
    return m;
  }
}
