import * as THREE from 'three';
import { clamp, smoothingFactor } from '../../shared/sim-math';
import { ModelResources } from './model-resources';

/** Where an ice craft throws up snow (world units, boat frame: +X bow, +Z starboard). */
export interface IceDustLayout {
  /** The runners / blades where they cut the ice: [x, z] pairs. */
  points: readonly (readonly [number, number])[];
  /** Size of a puff at full speed (world units). */
  size: number;
  /** How far aft a puff drifts before it is gone (world units, at full speed). */
  reach: number;
}

/** Puffs per runner / blade. */
const PUFFS = 3;
/** Speed (world units / s) below which nothing is thrown up, and at which the dust is at its fullest. */
const DUST_FROM = 1;
const DUST_FULL = 8;
/** The dust builds up / settles at this rate (1/s). */
const DUST_RATE = 4;

/**
 * Shared parts of the ice dust: one low-poly puff and one translucent,
 * faintly blue snow material for every ice craft of a factory.
 */
export class IceDustKit {
  readonly puffGeo: THREE.BufferGeometry;
  readonly material: THREE.MeshLambertMaterial;

  constructor(res: ModelResources) {
    this.puffGeo = res.geo(new THREE.IcosahedronGeometry(1, 0));
    this.material = res.mat(
      new THREE.MeshLambertMaterial({
        color: new THREE.Color('#f3f8ff'),
        emissive: new THREE.Color('#4f5d6b'),
        transparent: true,
        opacity: 0.55,
        depthWrite: false,
      }),
    );
  }
}

/** One kit per factory (its resources free it with everything else). */
const kits = new WeakMap<ModelResources, IceDustKit>();

export function iceDustKitFor(res: ModelResources): IceDustKit {
  let kit = kits.get(res);
  if (!kit) {
    kit = new IceDustKit(res);
    kits.set(res, kit);
  }
  return kit;
}

/**
 * Snow and ice dust kicked up behind one craft's runners or skate blades
 * instead of a planing hull's spray: a few puffs per runner that are born at
 * the blade, drift aft and up, swell and fade (shrink) away, more and bigger
 * the faster it goes - nothing below a walking pace. Lives in the boat's
 * un-heeled frame (world units); owns only its small meshes (geometry and
 * material are the kit's).
 */
export class IceDust {
  readonly group = new THREE.Group();
  private readonly puffs: THREE.Mesh[] = [];
  private amount = 0;

  constructor(
    kit: IceDustKit,
    private readonly layout: IceDustLayout,
    private readonly seed: number,
  ) {
    this.group.name = 'iceDust';
    for (let i = 0; i < layout.points.length * PUFFS; i++) {
      const puff = new THREE.Mesh(kit.puffGeo, kit.material);
      puff.userData['noShadow'] = true;
      puff.renderOrder = 3;
      this.puffs.push(puff);
      this.group.add(puff);
    }
    this.group.visible = false;
  }

  /** Grows the dust with the speed while `active` (on the ice, upright), lets it settle otherwise. */
  update(active: boolean, speed: number, t: number, dt: number): void {
    const target = active ? clamp((speed - DUST_FROM) / (DUST_FULL - DUST_FROM), 0, 1) : 0;
    this.amount += (target - this.amount) * smoothingFactor(DUST_RATE, dt);
    const a = this.amount;
    this.group.visible = a > 0.02;
    if (!this.group.visible) {
      return;
    }
    const { points, size, reach } = this.layout;
    const pace = 0.9 + 0.9 * a;
    let i = 0;
    for (let j = 0; j < points.length; j++) {
      const px = points[j][0];
      const pz = points[j][1];
      for (let k = 0; k < PUFFS; k++, i++) {
        const puff = this.puffs[i];
        // Each puff loops: born at the blade, swelling as it drifts aft, then gone.
        const f = fract(t * pace + k / PUFFS + this.seed + i * 0.37);
        const r = size * (0.35 + 0.65 * a) * Math.sin(Math.PI * f) * (0.55 + 0.45 * f);
        puff.visible = r > 1e-3;
        // Flattened puffs sitting on the ice (their underside just above it).
        puff.position.set(px - reach * a * f, r * 0.7, pz + Math.sin(f * 5 + i) * 0.04 * a);
        puff.scale.set(r * 1.5, r * 0.65, r);
      }
    }
  }
}

function fract(v: number): number {
  return v - Math.floor(v);
}
