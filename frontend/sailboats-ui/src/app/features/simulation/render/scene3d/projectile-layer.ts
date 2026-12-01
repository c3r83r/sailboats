import * as THREE from 'three';
import { Projectile } from '../../../../store/simulation/simulation.models';
import { WaveField } from './wave-field';

const BALL_RADIUS = 0.06;
const BALL_LIFT = 0.16; // above the wave surface
const LOB_HEIGHT = 0.4;
const LOB_DURATION = 1.1; // ~server projectile life (s)
const FX_LIFE = 0.75; // muzzle flash + smoke lifetime (s)
const FLASH_FRACTION = 0.3; // flash vanishes in the first part of the life

interface MuzzleFx {
  grp: THREE.Group;
  flash: THREE.Mesh;
  flashMat: THREE.MeshBasicMaterial;
  smoke: THREE.Mesh;
  smokeMat: THREE.MeshStandardMaterial;
  born: number;
}

/**
 * Cannonballs in flight plus muzzle flashes. When a projectile with a new id
 * first appears it is treated as a fresh shot: flash + smoke at the muzzle, and
 * {@link firedAt} reports the shot so the shooter's barrels lift while they
 * reload. Ball geometry/material are shared; each effect owns two small
 * materials (their opacity animates independently) freed when it expires.
 */
export class ProjectileLayer {
  private readonly ballGeo = new THREE.SphereGeometry(BALL_RADIUS, 10, 8);
  // A hot iron shot: dark metal with a faint ember glow so it stays readable.
  private readonly ballMat = new THREE.MeshStandardMaterial({
    color: new THREE.Color('#161418'),
    roughness: 0.45,
    metalness: 0.6,
    emissive: new THREE.Color('#ff6a1e'),
    emissiveIntensity: 0.5,
  });
  private readonly fxGeo = new THREE.IcosahedronGeometry(1, 2);
  private readonly balls = new Map<string, THREE.Mesh>();
  /** First-seen time per projectile id (drives the lob arc). */
  private readonly born = new Map<string, number>();
  private readonly lastShot = new Map<string, number>();
  private readonly fx: MuzzleFx[] = [];
  private readonly seen = new Set<string>();

  constructor(private readonly scene: THREE.Scene) {}

  /** Time (scene seconds) the given boat last fired, if ever. */
  firedAt(ownerId: string): number | undefined {
    return this.lastShot.get(ownerId);
  }

  forgetOwner(ownerId: string): void {
    this.lastShot.delete(ownerId);
  }

  sync(projectiles: readonly Projectile[], waves: WaveField, t: number): void {
    this.seen.clear();
    for (const p of projectiles) {
      this.seen.add(p.id);
      let born = this.born.get(p.id);
      if (born === undefined) {
        born = t;
        this.born.set(p.id, t);
        this.lastShot.set(p.ownerId, t);
        this.spawnMuzzleFlash(p.x, p.y, waves, t);
      }
      let m = this.balls.get(p.id);
      if (!m) {
        m = new THREE.Mesh(this.ballGeo, this.ballMat);
        this.balls.set(p.id, m);
        this.scene.add(m);
      }
      // A short lob over the projectile's life so it reads as a fired shot.
      const arc = Math.sin(Math.PI * Math.min(1, (t - born) / LOB_DURATION));
      m.position.set(p.x, waves.height(p.x, p.y, t) + BALL_LIFT + LOB_HEIGHT * arc, p.y);
    }
    for (const [id, m] of this.balls) {
      if (!this.seen.has(id)) {
        this.scene.remove(m);
        this.balls.delete(id);
        this.born.delete(id);
      }
    }
    this.updateFx(t);
  }

  dispose(): void {
    for (const m of this.balls.values()) {
      this.scene.remove(m);
    }
    this.balls.clear();
    this.born.clear();
    for (const fx of this.fx) {
      this.scene.remove(fx.grp);
      fx.flashMat.dispose();
      fx.smokeMat.dispose();
    }
    this.fx.length = 0;
    this.ballGeo.dispose();
    this.ballMat.dispose();
    this.fxGeo.dispose();
  }

  private spawnMuzzleFlash(x: number, y: number, waves: WaveField, t: number): void {
    const grp = new THREE.Group();
    grp.position.set(x, waves.height(x, y, t) + BALL_LIFT, y);
    const flashMat = new THREE.MeshBasicMaterial({
      color: new THREE.Color('#ffdf9e'),
      transparent: true,
      opacity: 1,
      blending: THREE.AdditiveBlending,
      depthWrite: false,
    });
    const flash = new THREE.Mesh(this.fxGeo, flashMat);
    flash.scale.setScalar(0.14);
    grp.add(flash);
    const smokeMat = new THREE.MeshStandardMaterial({ color: new THREE.Color('#e6e6e6'), transparent: true, opacity: 0.55, depthWrite: false, roughness: 1 });
    const smoke = new THREE.Mesh(this.fxGeo, smokeMat);
    smoke.scale.setScalar(0.12);
    grp.add(smoke);
    this.scene.add(grp);
    this.fx.push({ grp, flash, flashMat, smoke, smokeMat, born: t });
  }

  private updateFx(t: number): void {
    for (let i = this.fx.length - 1; i >= 0; i--) {
      const fx = this.fx[i];
      const age = (t - fx.born) / FX_LIFE;
      if (age >= 1) {
        this.scene.remove(fx.grp);
        fx.flashMat.dispose();
        fx.smokeMat.dispose();
        this.fx.splice(i, 1);
        continue;
      }
      // Flash: a bright pop that vanishes early in the life.
      const fa = Math.max(0, 1 - age / FLASH_FRACTION);
      fx.flashMat.opacity = fa;
      fx.flash.visible = fa > 0;
      fx.flash.scale.setScalar(0.14 + age * 0.22);
      // Smoke: expand, drift up and fade over the whole life.
      fx.smokeMat.opacity = 0.5 * (1 - age);
      fx.smoke.scale.setScalar(0.12 + age * 0.5);
      fx.smoke.position.y = age * 0.28;
    }
  }
}
