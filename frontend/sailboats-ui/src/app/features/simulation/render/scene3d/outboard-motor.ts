import * as THREE from 'three';
import { RigParams } from './boat-visual';
import { ModelResources } from './model-resources';

/** Where a class carries its outboard (model units, boat body space: +X bow, +Y up, +Z port). */
export interface OutboardMount {
  /** Transom bracket (the tilt hinge). */
  x: number;
  y: number;
  /** Offset to one side of the rudder. */
  z: number;
  /** Motor size relative to the yacht's. */
  scale: number;
  /** White masthead (steaming) light for when the engine runs at night. */
  light: THREE.Vector3;
}

const TILT_UP = -1.2; // rad: leg swung aft and up out of the water
const TILT_RATE = 2.2; // 1/s
const PROP_SPIN = 38; // rad/s at full throttle
const PUFF_PERIOD = 0.9; // s per exhaust puff
const WASH_FADE = 3; // 1/s
/** Leg length below the hinge: the yacht's bracket sits 0.3 above the water, the prop ~0.16 under it. */
const LEG = 0.46;

/**
 * Shared parts of a class's outboard: geometry, materials and the small canvas
 * textures for the prop wash, exhaust puff and the masthead light's glow.
 */
export class OutboardKit {
  private readonly cowlGeo: THREE.BufferGeometry;
  private readonly bandGeo: THREE.BufferGeometry;
  private readonly legGeo: THREE.BufferGeometry;
  private readonly plateGeo: THREE.BufferGeometry;
  private readonly gearGeo: THREE.BufferGeometry;
  private readonly bladeGeo: THREE.BufferGeometry;
  private readonly bracketGeo: THREE.BufferGeometry;
  private readonly tillerGeo: THREE.BufferGeometry;
  private readonly washGeo: THREE.BufferGeometry;
  private readonly lampGeo: THREE.BufferGeometry;
  private readonly cowlMat: THREE.Material;
  private readonly bandMat: THREE.Material;
  private readonly legMat: THREE.Material;
  private readonly washMat: THREE.MeshBasicMaterial;
  private readonly puffMat: THREE.SpriteMaterial;
  private readonly lampMat: THREE.MeshBasicMaterial;
  private readonly glowMat: THREE.SpriteMaterial;

  constructor(
    res: ModelResources,
    readonly mount: OutboardMount,
  ) {
    const k = mount.scale;
    this.cowlGeo = res.geo(new THREE.SphereGeometry(1, 12, 9).scale(0.085 * k, 0.075 * k, 0.06 * k));
    this.bandGeo = res.geo(new THREE.CylinderGeometry(0.062 * k, 0.062 * k, 0.018 * k, 12).scale(1.35, 1, 1));
    this.legGeo = res.geo(new THREE.BoxGeometry(0.038 * k, LEG * k, 0.026 * k).translate(0, (-LEG / 2) * k, 0));
    this.plateGeo = res.geo(new THREE.BoxGeometry(0.1 * k, 0.008 * k, 0.055 * k));
    this.gearGeo = res.geo(new THREE.CylinderGeometry(0.022 * k, 0.018 * k, 0.1 * k, 8).rotateZ(Math.PI / 2));
    this.bladeGeo = res.geo(new THREE.BoxGeometry(0.008 * k, 0.075 * k, 0.03 * k).translate(0, 0.037 * k, 0));
    this.bracketGeo = res.geo(new THREE.BoxGeometry(0.045 * k, 0.09 * k, 0.07 * k));
    this.tillerGeo = res.geo(new THREE.BoxGeometry(0.15 * k, 0.016 * k, 0.016 * k).translate(0.075 * k, 0, 0));
    this.washGeo = res.geo(new THREE.CircleGeometry(0.5, 20).rotateX(-Math.PI / 2));
    this.lampGeo = res.geo(new THREE.SphereGeometry(0.028, 8, 6));
    this.cowlMat = res.mat(new THREE.MeshStandardMaterial({ color: new THREE.Color('#2a2f36'), roughness: 0.35, metalness: 0.1 }), 0.9);
    this.bandMat = res.mat(new THREE.MeshStandardMaterial({ color: new THREE.Color('#d94a2b'), roughness: 0.4 }), 0.6);
    this.legMat = res.mat(new THREE.MeshStandardMaterial({ color: new THREE.Color('#9aa3ab'), roughness: 0.4, metalness: 0.4 }), 0.9);
    this.washMat = res.mat(
      new THREE.MeshBasicMaterial({ color: 0xf4fbff, alphaMap: res.tex(makeWashTexture()), transparent: true, opacity: 0.85, depthWrite: false }),
    );
    this.puffMat = res.mat(new THREE.SpriteMaterial({ map: res.tex(makeSoftDot('rgba(120, 124, 130, 1)')), transparent: true, opacity: 0.28, depthWrite: false }));
    this.lampMat = res.mat(new THREE.MeshBasicMaterial({ color: 0xffffff }));
    this.glowMat = res.mat(
      new THREE.SpriteMaterial({ map: res.tex(makeSoftDot('rgba(255, 250, 235, 1)')), transparent: true, depthWrite: false, blending: THREE.AdditiveBlending, opacity: 0.9 }),
    );
  }

  /** A boat's motor (add its group to the boat's body). */
  create(): OutboardMotor {
    const m = this.mount;
    const k = m.scale;
    const group = new THREE.Group();
    const pivot = new THREE.Group();
    pivot.position.set(m.x, m.y, m.z);
    const bracket = new THREE.Mesh(this.bracketGeo, this.legMat);
    bracket.position.set(0.012 * k, -0.02 * k, 0);
    const cowl = new THREE.Mesh(this.cowlGeo, this.cowlMat);
    cowl.position.set(-0.06 * k, 0.07 * k, 0);
    const band = new THREE.Mesh(this.bandGeo, this.bandMat);
    band.position.set(-0.06 * k, 0.03 * k, 0);
    const leg = new THREE.Mesh(this.legGeo, this.legMat);
    leg.position.set(-0.05 * k, 0.02 * k, 0);
    const plate = new THREE.Mesh(this.plateGeo, this.legMat);
    plate.position.set(-0.06 * k, (0.02 - LEG + 0.05) * k, 0);
    const gear = new THREE.Mesh(this.gearGeo, this.legMat);
    gear.position.set(-0.055 * k, (0.02 - LEG + 0.02) * k, 0);
    const prop = new THREE.Group();
    prop.position.set(-0.11 * k, (0.02 - LEG + 0.02) * k, 0);
    for (let b = 0; b < 3; b++) {
      const blade = new THREE.Mesh(this.bladeGeo, this.cowlMat);
      blade.rotation.x = (b * Math.PI * 2) / 3;
      prop.add(blade);
    }
    const tiller = new THREE.Mesh(this.tillerGeo, this.cowlMat);
    tiller.position.set(-0.01 * k, 0.05 * k, 0);
    pivot.add(bracket, cowl, band, leg, plate, gear, prop, tiller);

    // Prop wash on the water astern, exhaust puffs above the cowling.
    const wash = new THREE.Mesh(this.washGeo, this.washMat);
    wash.position.set(m.x - 0.3 * k, 0.012, m.z);
    wash.renderOrder = 3;
    wash.userData['noShadow'] = true;
    const puffs = [new THREE.Sprite(this.puffMat), new THREE.Sprite(this.puffMat)];
    // White masthead light, with a soft glow.
    const lamp = new THREE.Mesh(this.lampGeo, this.lampMat);
    lamp.position.copy(m.light);
    lamp.userData['noShadow'] = true;
    const glow = new THREE.Sprite(this.glowMat);
    glow.position.copy(m.light);
    group.add(pivot, wash, ...puffs, lamp, glow);
    return new OutboardMotor(group, pivot, prop, wash, puffs, lamp, glow, m);
  }
}

/** One boat's outboard: tilt, prop, wash, exhaust and the masthead light. */
export class OutboardMotor {
  private tilt = TILT_UP;
  private wash = 0;
  private spin = 0;

  constructor(
    readonly group: THREE.Group,
    private readonly pivot: THREE.Group,
    private readonly prop: THREE.Group,
    private readonly washMesh: THREE.Mesh,
    private readonly puffs: THREE.Sprite[],
    private readonly lamp: THREE.Mesh,
    private readonly glow: THREE.Sprite,
    private readonly mount: OutboardMount,
  ) {
    pivot.rotation.z = TILT_UP;
    washMesh.visible = false;
    lamp.visible = false;
    glow.visible = false;
    for (const p of puffs) {
      p.visible = false;
    }
  }

  update(p: RigParams): void {
    const k = this.mount.scale;
    const afloat = !p.sunk && !p.capsized;
    const down = p.engineDown && afloat;
    const running = p.engineOn && down;
    const throttle = running ? Math.min(1, Math.max(0, p.throttle)) : 0;
    // Tilt: leg vertical in the water when lowered, swung up aft otherwise.
    const target = down ? 0 : TILT_UP;
    const step = TILT_RATE * p.dt;
    this.tilt = this.tilt < target ? Math.min(target, this.tilt + step) : Math.max(target, this.tilt - step);
    this.pivot.rotation.z = this.tilt;
    // Prop turns at idle too; wash grows with the throttle.
    if (running) {
      this.spin = (this.spin + (6 + PROP_SPIN * throttle) * p.dt) % (Math.PI * 2);
      this.prop.rotation.x = this.spin;
    }
    const washTarget = running ? 0.25 + 0.75 * throttle : 0;
    this.wash += (washTarget - this.wash) * Math.min(1, WASH_FADE * p.dt);
    const w = this.wash;
    this.washMesh.visible = w > 0.02;
    if (this.washMesh.visible) {
      const flick = 1 + 0.08 * Math.sin(p.t * 23) + 0.05 * Math.sin(p.t * 37);
      this.washMesh.scale.set((0.35 + 0.65 * w) * 2.1 * k * flick, 1, (0.35 + 0.65 * w) * 0.9 * k);
      this.washMesh.position.x = this.mount.x - (0.18 + 0.32 * w) * k;
    }
    // Exhaust: two alternating soft puffs (medium/high only).
    const puffsOn = running && p.richFx;
    for (let i = 0; i < this.puffs.length; i++) {
      const puff = this.puffs[i];
      puff.visible = puffsOn;
      if (puffsOn) {
        const f = (((p.t + i * PUFF_PERIOD * 0.5) / PUFF_PERIOD) % 1 + 1) % 1;
        puff.position.set(this.mount.x - (0.1 + 0.12 * f) * k, this.mount.y + (0.12 + 0.2 * f) * k, this.mount.z);
        puff.scale.setScalar((0.06 + 0.16 * f) * k * Math.sin(Math.PI * f) * (0.7 + 0.5 * throttle));
      }
    }
    // Power-driven at night: white masthead light.
    const lit = p.engineOn && afloat && p.lamps > 0.15;
    this.lamp.visible = lit;
    this.glow.visible = lit;
    if (lit) {
      this.glow.scale.setScalar(0.55 * Math.min(1, p.lamps * 1.4));
    }
  }
}

// Churned water: a dense white core breaking into blotches toward the rim (alpha, green channel).
function makeWashTexture(): THREE.CanvasTexture {
  const c = document.createElement('canvas');
  c.width = 64;
  c.height = 64;
  const ctx = c.getContext('2d');
  if (ctx) {
    ctx.fillStyle = '#000000';
    ctx.fillRect(0, 0, 64, 64);
    const g = ctx.createRadialGradient(32, 32, 2, 32, 32, 30);
    g.addColorStop(0, 'rgba(255, 255, 255, 0.95)');
    g.addColorStop(0.5, 'rgba(255, 255, 255, 0.45)');
    g.addColorStop(1, 'rgba(255, 255, 255, 0)');
    ctx.fillStyle = g;
    ctx.fillRect(0, 0, 64, 64);
    let seed = 11;
    const rnd = () => {
      seed = (seed * 16807) % 2147483647;
      return seed / 2147483647;
    };
    ctx.fillStyle = 'rgba(255, 255, 255, 0.6)';
    for (let i = 0; i < 40; i++) {
      const a = rnd() * Math.PI * 2;
      const r = 6 + rnd() * 22;
      ctx.beginPath();
      ctx.arc(32 + Math.cos(a) * r, 32 + Math.sin(a) * r, 1 + rnd() * 3, 0, Math.PI * 2);
      ctx.fill();
    }
  }
  return new THREE.CanvasTexture(c);
}

// A soft round dot of one colour (exhaust puff, light glow).
function makeSoftDot(color: string): THREE.CanvasTexture {
  const c = document.createElement('canvas');
  c.width = 64;
  c.height = 64;
  const ctx = c.getContext('2d');
  if (ctx) {
    const g = ctx.createRadialGradient(32, 32, 0, 32, 32, 32);
    g.addColorStop(0, color);
    g.addColorStop(1, color.replace(/,\s*1\)$/, ', 0)'));
    ctx.fillStyle = g;
    ctx.fillRect(0, 0, 64, 64);
  }
  return new THREE.CanvasTexture(c);
}
