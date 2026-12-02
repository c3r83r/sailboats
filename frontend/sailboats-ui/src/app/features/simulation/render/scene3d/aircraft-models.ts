import * as THREE from 'three';
import { AircraftKind, VESSELS } from '../../vessels/vessel-catalog';
import { hueFromId } from '../../shared/sim-math';
import { BoatVisual, RigParams, SLOOP_MODEL_LENGTH, VesselDriver } from './boat-visual';
import { ModelResources } from './model-resources';
import { VesselKit, designTexture, identityMaterial } from './vessel-parts';

// Low-poly aircraft (server: Aircraft), in the boat body's model units (+X nose,
// +Y up, +Z starboard), sized from the catalogue like every vessel: the hull
// group is the craft's own length (fuselage, harness, basket), the rotor, the
// wing, the canopy and the envelope reach out to its span. All of them stand
// on floats. The scene places the whole group at its height (scene-3d).

/** Model units per catalogue world unit (the yacht's model / catalogue length). */
const K = SLOOP_MODEL_LENGTH / VESSELS.sloop.length;
const TAU = Math.PI * 2;
/** Visual spin (rad/s at full power): fast enough to read as a blur with the disc. */
const ROTOR_SPIN = 26;
const PROP_SPIN = 40;
const RIPPLE_SEGMENTS = 28;

const len = (kind: AircraftKind): number => K * VESSELS[kind].length;
const span = (kind: AircraftKind): number => K * (VESSELS[kind].span ?? VESSELS[kind].beam);

/** The canopy of a paraglider wing: a strip bent into an arc in the YZ plane, centre `yc` below its top. */
function canopyGeometry(radius: number, half: number, chord: number, yc: number, segments: number): THREE.BufferGeometry {
  const pos: number[] = [];
  const idx: number[] = [];
  for (let i = 0; i <= segments; i++) {
    const a = -half + (2 * half * i) / segments;
    const y = yc + radius * Math.cos(a);
    const z = radius * Math.sin(a);
    pos.push(chord * 0.45, y, z, -chord * 0.55, y - chord * 0.08, z);
    if (i < segments) {
      const k = i * 2;
      idx.push(k, k + 1, k + 2, k + 1, k + 3, k + 2);
    }
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  g.setIndex(idx);
  g.computeVertexNormals();
  return g;
}

function mesh(geo: THREE.BufferGeometry, mat: THREE.Material, x: number, y: number, z: number): THREE.Mesh {
  const m = new THREE.Mesh(geo, mat);
  m.position.set(x, y, z);
  return m;
}

/** A cylinder lying along X (floats, booms, fuselages). */
function alongX(res: ModelResources, rFront: number, rBack: number, length: number, segments = 10): THREE.BufferGeometry {
  return res.geo(new THREE.CylinderGeometry(rFront, rBack, length, segments).rotateZ(-Math.PI / 2));
}

/** Shared parts of one aircraft class; per boat: the moving parts and the owner's colours. */
export class AircraftKit implements VesselKit {
  readonly hull: THREE.Group;
  readonly hullGlow: THREE.Group;
  private readonly bladeGeo: THREE.BufferGeometry | null = null;
  private readonly tailBladeGeo: THREE.BufferGeometry | null = null;
  private readonly discGeo: THREE.BufferGeometry | null = null;
  private readonly propGeo: THREE.BufferGeometry | null = null;
  private readonly accentGeo: THREE.BufferGeometry | null = null;
  private readonly canopyGeo: THREE.BufferGeometry | null = null;
  private readonly envelopeGeo: THREE.BufferGeometry | null = null;
  private readonly flameGeo: THREE.BufferGeometry | null = null;
  private readonly rotorMat: THREE.Material;
  private readonly discMat: THREE.MeshBasicMaterial;
  private readonly flameMat: THREE.MeshBasicMaterial;
  /** Paraglider: where the risers meet the canopy's lines (model units) and the canopy's arc. */
  private readonly pivotY = 0.55;
  private readonly canopyR = 2.4;
  private readonly canopyHalf: number;
  private readonly canopyYc = 0.45;

  constructor(
    private readonly res: ModelResources,
    readonly kind: AircraftKind,
  ) {
    const white = res.mat(new THREE.MeshStandardMaterial({ color: new THREE.Color('#eef1f4'), roughness: 0.4, metalness: 0.15 }), 0.8);
    const grey = res.mat(new THREE.MeshStandardMaterial({ color: new THREE.Color('#5b6672'), roughness: 0.5, metalness: 0.4 }), 0.8);
    const dark = res.mat(new THREE.MeshStandardMaterial({ color: new THREE.Color('#23292f'), roughness: 0.6, metalness: 0.3 }), 0.6);
    const glass = res.mat(new THREE.MeshStandardMaterial({ color: new THREE.Color('#1c3348'), roughness: 0.12, metalness: 0.7 }), 1.2);
    this.rotorMat = dark;
    this.discMat = res.mat(new THREE.MeshBasicMaterial({ color: 0x20262c, transparent: true, opacity: 0, depthWrite: false, side: THREE.DoubleSide }));
    this.flameMat = res.mat(
      new THREE.MeshBasicMaterial({ color: new THREE.Color('#ff9a3c'), transparent: true, opacity: 0.85, depthWrite: false, blending: THREE.AdditiveBlending }),
    );
    const hull = new THREE.Group();
    const L = len(kind);
    const S = span(kind);
    this.canopyHalf = Math.asin(Math.min(0.99, S / 2 / this.canopyR));
    switch (kind) {
      case 'helicopter': {
        const floatGeo = alongX(res, 0.13, 0.13, L * 0.62);
        for (const z of [-0.42, 0.42]) {
          hull.add(mesh(floatGeo, white, L * 0.08, 0.13, z));
        }
        const strut = res.geo(new THREE.BoxGeometry(0.05, 0.36, 0.05));
        for (const x of [L * 0.22, -L * 0.08]) {
          for (const z of [-0.36, 0.36]) {
            hull.add(mesh(strut, grey, x, 0.36, z));
          }
        }
        const cabin = res.geo(new THREE.SphereGeometry(0.55, 14, 10).scale(1.3, 0.95, 0.85));
        hull.add(mesh(cabin, white, L * 0.5 - 0.72, 0.88, 0));
        const canopy = res.geo(new THREE.SphereGeometry(0.45, 12, 8, 0, TAU, 0, Math.PI * 0.6).scale(1.15, 0.85, 0.9).rotateZ(-Math.PI / 2.4));
        hull.add(mesh(canopy, glass, L * 0.5 - 0.5, 0.95, 0));
        hull.add(mesh(alongX(res, 0.07, 0.045, L * 0.6), white, -L * 0.18, 0.98, 0));
        hull.add(mesh(res.geo(new THREE.BoxGeometry(0.32, 0.45, 0.04)), grey, -L * 0.47, 1.16, 0));
        hull.add(mesh(res.geo(new THREE.BoxGeometry(0.2, 0.03, 0.5)), grey, -L * 0.4, 0.98, 0));
        hull.add(mesh(res.geo(new THREE.CylinderGeometry(0.05, 0.06, 0.28, 8)), grey, 0.62, 1.42, 0));
        this.bladeGeo = res.geo(new THREE.BoxGeometry(S, 0.025, 0.11));
        this.tailBladeGeo = res.geo(new THREE.BoxGeometry(0.035, 0.42, 0.05));
        this.discGeo = res.geo(new THREE.CircleGeometry(S / 2, 28).rotateX(-Math.PI / 2));
        this.accentGeo = res.geo(new THREE.BoxGeometry(0.9, 0.12, 0.9));
        break;
      }
      case 'floatplane': {
        const floatGeo = alongX(res, 0.12, 0.09, L * 0.88);
        for (const z of [-0.5, 0.5]) {
          hull.add(mesh(floatGeo, white, 0.02, 0.12, z));
        }
        const strut = res.geo(new THREE.BoxGeometry(0.05, 0.62, 0.05));
        for (const x of [L * 0.2, -L * 0.12]) {
          for (const z of [-0.36, 0.36]) {
            const s = mesh(strut, grey, x, 0.48, z);
            s.rotation.x = z > 0 ? 0.35 : -0.35;
            hull.add(s);
          }
        }
        hull.add(mesh(alongX(res, 0.2, 0.07, L * 0.84), white, -L * 0.07, 0.95, 0));
        hull.add(mesh(alongX(res, 0.2, 0.18, L * 0.1), grey, L * 0.4, 0.95, 0));
        hull.add(mesh(res.geo(new THREE.ConeGeometry(0.07, 0.14, 8).rotateZ(-Math.PI / 2)), dark, L * 0.5 - 0.04, 0.95, 0));
        hull.add(mesh(res.geo(new THREE.BoxGeometry(0.5, 0.16, 0.42)), glass, L * 0.16, 1.08, 0));
        hull.add(mesh(res.geo(new THREE.BoxGeometry(0.52, 0.045, S)), white, L * 0.12, 1.24, 0));
        const wingStrut = res.geo(new THREE.BoxGeometry(0.04, 0.04, 1.05));
        for (const z of [-1, 1]) {
          const s = mesh(wingStrut, grey, L * 0.1, 1.02, z * 0.55);
          s.rotation.x = z * 0.42;
          hull.add(s);
        }
        hull.add(mesh(res.geo(new THREE.BoxGeometry(0.3, 0.03, S * 0.32)), white, -L * 0.43, 1.0, 0));
        hull.add(mesh(res.geo(new THREE.BoxGeometry(0.38, 0.42, 0.03)), white, -L * 0.44, 1.2, 0));
        this.propGeo = res.geo(new THREE.BoxGeometry(0.03, 0.72, 0.07));
        this.discGeo = res.geo(new THREE.CircleGeometry(0.36, 24).rotateY(Math.PI / 2));
        this.accentGeo = res.geo(new THREE.BoxGeometry(0.53, 0.05, S * 0.12));
        break;
      }
      case 'paraglider':
      case 'paramotor': {
        // The harness with its float pod, the pilot sitting in it, legs forward.
        hull.add(mesh(res.geo(new THREE.SphereGeometry(0.35, 12, 8).scale(1, 0.34, 0.46)), white, 0, 0.12, 0));
        hull.add(mesh(res.geo(new THREE.BoxGeometry(0.2, 0.3, 0.22)), dark, -0.04, 0.36, 0));
        hull.add(mesh(res.geo(new THREE.BoxGeometry(0.26, 0.07, 0.14)), dark, 0.14, 0.22, 0));
        hull.add(mesh(res.geo(new THREE.SphereGeometry(0.075, 10, 8)), grey, -0.02, 0.58, 0));
        if (kind === 'paramotor') {
          for (const z of [-0.24, 0.24]) {
            hull.add(mesh(alongX(res, 0.06, 0.05, 0.62), white, 0, 0.05, z));
          }
          hull.add(mesh(res.geo(new THREE.BoxGeometry(0.15, 0.17, 0.17)), grey, -0.14, 0.45, 0));
          hull.add(mesh(res.geo(new THREE.TorusGeometry(0.42, 0.018, 6, 28).rotateY(Math.PI / 2)), grey, -0.24, 0.5, 0));
          this.propGeo = res.geo(new THREE.BoxGeometry(0.02, 0.78, 0.05));
          this.discGeo = res.geo(new THREE.CircleGeometry(0.4, 24).rotateY(Math.PI / 2));
        }
        this.canopyGeo = res.geo(canopyGeometry(this.canopyR, this.canopyHalf, S * 0.27, this.canopyYc, 16));
        break;
      }
      case 'balloon': {
        // Wicker basket on an inflatable float ring, the burner frame above it.
        const wicker = res.mat(new THREE.MeshStandardMaterial({ color: new THREE.Color('#9a6b3b'), roughness: 0.95 }), 0.3);
        hull.add(mesh(res.geo(new THREE.BoxGeometry(L * 0.98, 0.45, L * 0.98)), wicker, 0, 0.26, 0));
        hull.add(mesh(res.geo(new THREE.TorusGeometry(L * 0.46, 0.05, 6, 20).rotateX(Math.PI / 2)), white, 0, 0.05, 0));
        const post = res.geo(new THREE.BoxGeometry(0.03, 0.5, 0.03));
        for (const x of [-1, 1]) {
          for (const z of [-1, 1]) {
            hull.add(mesh(post, grey, x * L * 0.42, 0.74, z * L * 0.42));
          }
        }
        hull.add(mesh(res.geo(new THREE.CylinderGeometry(0.09, 0.07, 0.16, 10)), grey, 0, 1.02, 0));
        const profile = [
          [0.32, 1.45], [0.9, 2.1], [1.9, 3.0], [2.55, 3.9], [2.85, 4.7], [2.92, 5.3],
          [2.75, 6.1], [2.25, 6.9], [1.45, 7.5], [0.55, 7.85], [0.0, 7.92],
        ].map(([r, y]) => new THREE.Vector2(r * (S / 5.9), y));
        this.envelopeGeo = res.geo(new THREE.LatheGeometry(profile, 20));
        this.flameGeo = res.geo(new THREE.ConeGeometry(0.1, 0.5, 8).translate(0, 0.25, 0));
        break;
      }
    }
    this.hull = hull;
    this.hullGlow = res.glowHull(hull);
  }

  create(boatId: string, highlighted: boolean): BoatVisual {
    const kind = this.kind;
    const labelY = kind === 'balloon' ? 3.9 : kind === 'paraglider' || kind === 'paramotor' ? 1.6 : 1.0;
    const visual = new BoatVisual(kind, (highlighted ? this.hullGlow : this.hull).clone(), highlighted, labelY, 1);
    visual.driver = new AircraftDriver(this, visual, boatId);
    return visual;
  }

  /** Builds the per-boat moving parts of one craft into its rig (used by the driver). */
  build(visual: BoatVisual, boatId: string, d: AircraftDriver): void {
    const rig = visual.rig;
    const L = len(this.kind);
    const owner = this.res.styleOwned(identityMaterial(boatId), 0.6);
    d.owned.push(owner);
    switch (this.kind) {
      case 'helicopter': {
        const rotor = new THREE.Group();
        rotor.position.set(0.62, 1.58, 0);
        rotor.add(new THREE.Mesh(this.bladeGeo!, this.rotorMat));
        const blade2 = new THREE.Mesh(this.bladeGeo!, this.rotorMat);
        blade2.rotation.y = Math.PI / 2;
        rotor.add(blade2);
        rig.add(rotor);
        const disc = mesh(this.discGeo!, this.discMat, 0.62, 1.6, 0);
        disc.userData['noShadow'] = true;
        rig.add(disc);
        const tail = new THREE.Group();
        tail.position.set(-L * 0.47, 1.16, 0.06);
        tail.add(new THREE.Mesh(this.tailBladeGeo!, this.rotorMat));
        rig.add(tail);
        // The owner's colour on the cabin's flanks.
        rig.add(mesh(this.accentGeo!, owner, L * 0.5 - 0.78, 0.7, 0));
        d.rotor = rotor;
        d.tailRotor = tail;
        d.disc = disc;
        break;
      }
      case 'floatplane': {
        const prop = new THREE.Group();
        prop.position.set(L * 0.5 + 0.03, 0.95, 0);
        prop.add(new THREE.Mesh(this.propGeo!, this.rotorMat));
        rig.add(prop);
        const disc = mesh(this.discGeo!, this.discMat, L * 0.5 + 0.03, 0.95, 0);
        disc.userData['noShadow'] = true;
        rig.add(disc);
        const S = span(this.kind);
        for (const z of [-1, 1]) {
          rig.add(mesh(this.accentGeo!, owner, L * 0.12, 1.245, z * S * 0.44));
        }
        d.prop = prop;
        d.disc = disc;
        break;
      }
      case 'paraglider':
      case 'paramotor': {
        const canopy = new THREE.Group();
        canopy.position.set(0, this.pivotY, 0);
        const cloth = this.res.styleOwned(identityMaterial(boatId), 0.3);
        cloth.side = THREE.DoubleSide;
        d.owned.push(cloth);
        canopy.add(new THREE.Mesh(this.canopyGeo!, cloth));
        rig.add(canopy);
        d.canopy = canopy;
        // The lines: from the risers to the canopy's lower edge, redrawn as the wing comes up.
        const lineGeo = new THREE.BufferGeometry();
        const positions = new Float32Array(LINE_COUNT * 2 * 3);
        lineGeo.setAttribute('position', new THREE.BufferAttribute(positions, 3).setUsage(THREE.DynamicDrawUsage));
        const lineMat = new THREE.LineBasicMaterial({ color: 0xe8edf2, transparent: true, opacity: 0.6 });
        d.owned.push(lineGeo, lineMat);
        const lines = new THREE.LineSegments(lineGeo, lineMat);
        lines.userData['noShadow'] = true;
        lines.frustumCulled = false;
        rig.add(lines);
        d.lines = lineGeo;
        if (this.kind === 'paramotor') {
          const prop = new THREE.Group();
          prop.position.set(-0.26, 0.5, 0);
          prop.add(new THREE.Mesh(this.propGeo!, this.rotorMat));
          rig.add(prop);
          const disc = mesh(this.discGeo!, this.discMat, -0.26, 0.5, 0);
          disc.userData['noShadow'] = true;
          rig.add(disc);
          d.prop = prop;
          d.disc = disc;
        }
        break;
      }
      case 'balloon': {
        const key = 'balloon-' + Math.round(hueFromId(boatId));
        const tex = this.res.sharedTexture(key, () => balloonTexture(boatId));
        d.sharedKey = key;
        const cloth = this.res.styleOwned(new THREE.MeshStandardMaterial({ map: tex, roughness: 0.75, side: THREE.DoubleSide }), 0.3);
        d.owned.push(cloth);
        rig.add(new THREE.Mesh(this.envelopeGeo!, cloth));
        const flame = mesh(this.flameGeo!, this.flameMat, 0, 1.1, 0);
        flame.userData['noShadow'] = true;
        flame.visible = false;
        rig.add(flame);
        d.flame = flame;
        break;
      }
    }
    // A ring of ripples on the water round a craft sitting on it (its own geometry, moved every frame).
    const rippleGeo = new THREE.BufferGeometry();
    rippleGeo.setAttribute('position', new THREE.BufferAttribute(new Float32Array(RIPPLE_SEGMENTS * 2 * 3), 3).setUsage(THREE.DynamicDrawUsage));
    const rippleMat = new THREE.LineBasicMaterial({ color: 0xeef8ff, transparent: true, opacity: 0 });
    d.owned.push(rippleGeo, rippleMat);
    const ripple = new THREE.LineSegments(rippleGeo, rippleMat);
    ripple.userData['noShadow'] = true;
    ripple.frustumCulled = false;
    ripple.visible = false;
    visual.group.add(ripple);
    d.ripple = ripple;
    d.rippleMat = rippleMat;
    d.rippleRadius = Math.max(0.3, 0.45 * (VESSELS[this.kind].span ?? VESSELS[this.kind].beam));
  }

  /** The canopy's lower edge point `t` (-1 .. 1 across), in the canopy's own frame. */
  canopyEdge(t: number, out: THREE.Vector3): THREE.Vector3 {
    const a = this.canopyHalf * t;
    return out.set(-0.05, this.canopyYc + this.canopyR * Math.cos(a) - 0.05, this.canopyR * Math.sin(a));
  }

  get canopyPivotY(): number {
    return this.pivotY;
  }

  /** One boat less holds the envelope design `key`. */
  releaseTexture(key: string): void {
    this.res.releaseShared(key);
  }
}

const LINE_COUNT = 10;

/** Gores round the envelope: the owner's colour, cream and gold. */
function balloonTexture(boatId: string): THREE.Texture {
  const hue = hueFromId(boatId);
  return designTexture(128, 8, (ctx) => {
    const gores = 16;
    for (let g = 0; g < gores; g++) {
      ctx.fillStyle = g % 2 === 0 ? `hsl(${hue}, 78%, 52%)` : g % 4 === 1 ? '#f4efe2' : '#f2c14e';
      ctx.fillRect((g / gores) * 128, 0, 128 / gores + 1, 8);
    }
  });
}

/** One aircraft's moving parts: rotor and propeller, the wing coming up, the burner, ripples on the water. */
export class AircraftDriver implements VesselDriver {
  rotor: THREE.Group | null = null;
  tailRotor: THREE.Group | null = null;
  prop: THREE.Group | null = null;
  disc: THREE.Mesh | null = null;
  canopy: THREE.Group | null = null;
  lines: THREE.BufferGeometry | null = null;
  flame: THREE.Mesh | null = null;
  ripple: THREE.LineSegments | null = null;
  rippleMat: THREE.LineBasicMaterial | null = null;
  rippleRadius = 1;
  sharedKey: string | null = null;
  readonly owned: { dispose(): void }[] = [];
  private spin = 0;
  private propSpin = 0;
  private ripplePhase = 0;
  /** Smoothed wing inflation (0 lying behind .. 1 overhead). */
  private wingUp = 0;
  private readonly v = new THREE.Vector3();

  constructor(
    private readonly kit: AircraftKit,
    private readonly visual: BoatVisual,
    boatId: string,
  ) {
    kit.build(visual, boatId, this);
  }

  update(p: RigParams): void {
    const dt = Number.isFinite(p.dt) ? Math.max(0, Math.min(0.1, p.dt)) : 0;
    const power = p.sunk ? 0 : Math.max(0, Math.min(1, Number.isFinite(p.airPower) ? p.airPower : 0));
    this.spin = (this.spin + ROTOR_SPIN * power * dt) % TAU;
    this.propSpin = (this.propSpin + PROP_SPIN * power * dt) % TAU;
    if (this.rotor) {
      this.rotor.rotation.y = this.spin;
    }
    if (this.tailRotor) {
      this.tailRotor.rotation.z = this.spin * 2.4;
    }
    if (this.prop) {
      this.prop.rotation.x = this.propSpin;
    }
    if (this.disc) {
      // Spinning fast, the blades read as a blurred disc.
      (this.disc.material as THREE.MeshBasicMaterial).opacity = 0.16 * Math.max(0, (power - 0.5) / 0.5);
      this.disc.visible = power > 0.5;
    }
    if (this.canopy && this.lines) {
      const target = p.sunk ? 0 : p.airFlying ? 1 : Math.max(0, Math.min(1, Number.isFinite(p.airWing) ? p.airWing : 0));
      this.wingUp += (target - this.wingUp) * Math.min(1, dt * 4);
      const down = 1 - this.wingUp;
      // Down, the canopy lies spread behind the pilot; it swings up overhead as the wing fills.
      this.canopy.rotation.z = down * (Math.PI / 2) * 0.96;
      this.canopy.position.y = this.kit.canopyPivotY - 0.4 * down;
      this.canopy.rotation.x = Number.isFinite(p.heelRad) ? -p.heelRad * 0.3 : 0;
      this.updateLines();
    }
    if (this.flame) {
      this.flame.visible = power > 0.1;
      const flicker = 0.85 + 0.15 * Math.sin(p.t * 31) * Math.sin(p.t * 17);
      this.flame.scale.set(1, (0.7 + 0.6 * power) * flicker, 1);
    }
    this.updateRipple(p, dt);
  }

  private updateLines(): void {
    const canopy = this.canopy!;
    const attr = this.lines!.getAttribute('position') as THREE.BufferAttribute;
    const arr = attr.array as Float32Array;
    canopy.updateMatrix();
    for (let i = 0; i < LINE_COUNT; i++) {
      const t = -1 + (2 * i) / (LINE_COUNT - 1);
      const side = t < 0 ? -1 : 1;
      // The risers at the pilot's shoulders.
      arr[i * 6] = -0.02;
      arr[i * 6 + 1] = 0.56;
      arr[i * 6 + 2] = side * 0.1;
      this.kit.canopyEdge(t * 0.92, this.v).applyMatrix4(canopy.matrix);
      arr[i * 6 + 3] = this.v.x;
      arr[i * 6 + 4] = this.v.y;
      arr[i * 6 + 5] = this.v.z;
    }
    attr.needsUpdate = true;
  }

  private updateRipple(p: RigParams, dt: number): void {
    const ripple = this.ripple;
    const mat = this.rippleMat;
    if (!ripple || !mat) {
      return;
    }
    const show = p.airAfloat && !p.sunk;
    ripple.visible = show;
    if (!show) {
      return;
    }
    // The group is in world units (the body carries the model scale): one ring spreading out and fading.
    this.ripplePhase = (this.ripplePhase + dt * (0.45 + 0.6 * Math.min(1, p.airPower))) % 1;
    const r = this.rippleRadius * (1 + 0.8 * this.ripplePhase);
    mat.opacity = 0.45 * (1 - this.ripplePhase);
    const attr = ripple.geometry.getAttribute('position') as THREE.BufferAttribute;
    const arr = attr.array as Float32Array;
    for (let i = 0; i < RIPPLE_SEGMENTS; i++) {
      const a0 = (i / RIPPLE_SEGMENTS) * TAU;
      const a1 = ((i + 1) / RIPPLE_SEGMENTS) * TAU;
      arr[i * 6] = Math.cos(a0) * r;
      arr[i * 6 + 1] = 0.02;
      arr[i * 6 + 2] = Math.sin(a0) * r;
      arr[i * 6 + 3] = Math.cos(a1) * r;
      arr[i * 6 + 4] = 0.02;
      arr[i * 6 + 5] = Math.sin(a1) * r;
    }
    attr.needsUpdate = true;
  }

  dispose(): void {
    for (const o of this.owned) {
      o.dispose();
    }
    this.owned.length = 0;
    if (this.sharedKey) {
      this.kit.releaseTexture(this.sharedKey);
      this.sharedKey = null;
    }
    this.visual.rig.clear();
  }
}
