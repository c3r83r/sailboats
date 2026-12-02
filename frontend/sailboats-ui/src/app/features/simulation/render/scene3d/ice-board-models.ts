import * as THREE from 'three';
import { hashId } from '../../shared/sim-math';
import { WindsurfKit } from './board-models';
import { BoatVisual, RigParams, VesselDriver, createRigParams, vesselModelLength } from './boat-visual';
import { IceDust, IceDustLayout, iceDustKitFor } from './ice-dust';
import { KITE_SPAN, KiteKit } from './kite-model';
import { ModelResources } from './model-resources';
import { SprayKit } from './planing-spray';
import { SailShaper } from './sail-shaper';
import { BOAT_SCALE } from './scene-types';

/** A skate blade under the board: its steel edge and the holder between edge and board (model units). */
interface BladeLayout {
  /** Fore-and-aft centre and length of the blades, and how far off the centreline they run. */
  x: number;
  length: number;
  z: number;
  /** Underside of the board above the blades, and the holder's height down to the steel. */
  boardBottom: number;
  holder: number;
}

const STEEL_H = 0.014;
/**
 * A kite lying down: depth of its open-C canopy, leading edge to wingtips
 * (world units; kite-model's arc of 2 x 1.05 rad over the span). On water it
 * floats with the tips in; on the ice it rests on them.
 */
const KITE_DOME_DEPTH = (KITE_SPAN / (2 * Math.sin(1.05))) * (1 - Math.cos(1.05));

/** What the water boards' drivers show of their rig (read structurally): the windsurf rig, the kite. */
interface BoardRig {
  readonly rigPivot?: THREE.Object3D;
  readonly lean?: number;
  readonly kite?: THREE.Object3D;
}

/**
 * Swaps a board's fins for two skate blades: drops the meshes hanging below
 * `finBelow` (the fins) from the board template and its player-glow twin, and
 * hangs the blades (holder + steel edge named 'blade') under both. Returns the
 * steel's running edge (both ends of both blades, board units): the points
 * that stand on the ice.
 */
function fitBlades(res: ModelResources, hull: THREE.Group, glow: THREE.Group, finBelow: number, b: BladeLayout): THREE.Vector3[] {
  const fins = new Set<THREE.BufferGeometry>();
  for (const child of [...hull.children]) {
    const mesh = child as THREE.Mesh;
    if (!mesh.isMesh) {
      continue;
    }
    mesh.geometry.computeBoundingBox();
    const box = mesh.geometry.boundingBox;
    if (box && box.min.y + mesh.position.y < finBelow) {
      fins.add(mesh.geometry);
      hull.remove(mesh);
    }
  }
  for (const child of [...glow.children]) {
    if ((child as THREE.Mesh).isMesh && fins.has((child as THREE.Mesh).geometry)) {
      glow.remove(child);
    }
  }
  const holderMat = res.mat(new THREE.MeshStandardMaterial({ color: new THREE.Color('#2b3038'), roughness: 0.45, metalness: 0.3 }), 0.6);
  const steelMat = res.mat(new THREE.MeshStandardMaterial({ color: new THREE.Color('#d5dce3'), roughness: 0.2, metalness: 0.9 }), 1);
  const holderGeo = res.geo(new THREE.BoxGeometry(b.length * 0.9, b.holder, 0.022));
  const steelGeo = res.geo(new THREE.BoxGeometry(b.length, STEEL_H, 0.008));
  const blades = new THREE.Group();
  const steelY = b.boardBottom - b.holder - STEEL_H / 2;
  for (const side of [1, -1]) {
    const holder = new THREE.Mesh(holderGeo, holderMat);
    holder.name = 'bladeHolder';
    holder.position.set(b.x, b.boardBottom - b.holder / 2, side * b.z);
    const steel = new THREE.Mesh(steelGeo, steelMat);
    steel.name = 'blade';
    steel.position.set(b.x, steelY, side * b.z);
    blades.add(holder, steel);
  }
  hull.add(blades);
  glow.add(res.glowHull(blades));
  const edge = steelY - STEEL_H / 2;
  const half = b.length / 2;
  return [
    new THREE.Vector3(b.x - half, edge, b.z),
    new THREE.Vector3(b.x + half, edge, b.z),
    new THREE.Vector3(b.x - half, edge, -b.z),
    new THREE.Vector3(b.x + half, edge, -b.z),
  ];
}

/**
 * A board on skates, decorated around the water board's driver: on the ice
 * nobody wades or swims - on foot the rider stands on the ice, and thrown off
 * the board he is up again beside the dropped rig - nothing planes or throws
 * spray (snow dust flies from the blades instead), and riding, the board
 * stands on its blades: the lowest point of their steel on the ice, however
 * the board is edged or heeled. Works on its own copy of the rig parameters.
 */
class IceBoardDriver implements VesselDriver {
  private readonly q: RigParams = createRigParams();
  private readonly v = new THREE.Vector3();
  private readonly rig: BoardRig;
  /** How far the windsurf rig's spars stand out of the sail's plane (rig units): lying flat it rests on them. */
  private rigThickness = -1;

  constructor(
    private readonly inner: VesselDriver,
    private readonly visual: BoatVisual,
    /** The board group (it carries the hull, swapped when highlighted, at its origin). */
    private readonly board: THREE.Object3D,
    /** The blades' running edges, board units. */
    private readonly edges: readonly THREE.Vector3[],
    private readonly dust: IceDust,
  ) {
    this.rig = inner as BoardRig;
  }

  update(p: RigParams): void {
    const q = Object.assign(this.q, p);
    if (q.capsized || q.sunk) {
      // Thrown onto the ice: on his feet again beside the board, the rig / kite down.
      q.walking = true;
      q.capsized = false;
      q.sunk = false;
      q.sailsHidden = false;
      q.sparsHidden = false;
      q.stowed = false;
      q.speed = 0;
    }
    if (q.walking) {
      q.ashore = true; // on the ice, not knee-deep in water
    }
    q.planing = false;
    const body = this.visual.body;
    if (q.walking) {
      // On his feet on the ice: upright (not the capsize heel the scene still
      // gives a crash) and the soles on the ice - before the rider is posed,
      // as the kite's lines are hung from the body.
      body.position.y = 0;
      body.quaternion.identity();
    }
    this.inner.update(q);
    if (!q.walking) {
      // Riding: the lowest point of the steel on the ice (on foot the rider's soles are).
      let low = Number.POSITIVE_INFINITY;
      for (let i = 0; i < this.edges.length; i++) {
        const y = this.v.copy(this.edges[i]).applyQuaternion(this.board.quaternion).add(this.board.position)
          .multiplyScalar(BOAT_SCALE).applyQuaternion(body.quaternion).y;
        low = Math.min(low, y);
      }
      body.position.y = -low;
    } else {
      this.restOnTheIce();
    }
    this.dust.update(!q.walking && !q.airborne, q.speed, q.t, q.dt);
  }

  /**
   * The rig / kite laid down beside a rider on foot rests on the ice instead
   * of floating half under like on water: the windsurf rig on its wishbone,
   * the kite on its wingtips.
   */
  private restOnTheIce(): void {
    const { rigPivot, lean, kite } = this.rig;
    if (rigPivot && lean !== undefined) {
      rigPivot.position.y += this.spars(rigPivot) * Math.abs(Math.sin(lean));
    }
    if (kite) {
      const up = this.v.set(0, 1, 0).applyQuaternion(kite.quaternion).y;
      kite.position.y += Math.max(0, KITE_DOME_DEPTH * up - kite.position.y);
    }
  }

  // How far the rig's fixed spars (the wishbone's bow) stand out of the sail's plane.
  private spars(rigPivot: THREE.Object3D): number {
    if (this.rigThickness < 0) {
      let z = 0;
      for (const child of rigPivot.children) {
        const mesh = child as THREE.Mesh;
        const pos = mesh.isMesh ? (mesh.geometry.attributes['position'] as THREE.BufferAttribute) : null;
        if (pos && pos.usage !== THREE.DynamicDrawUsage) {
          mesh.geometry.computeBoundingBox();
          const box = mesh.geometry.boundingBox as THREE.Box3;
          z = Math.max(z, Math.abs(box.min.z + mesh.position.z), Math.abs(box.max.z + mesh.position.z));
        }
      }
      this.rigThickness = z;
    }
    return this.rigThickness;
  }

  dispose(): void {
    this.inner.dispose();
  }
}

/** Dust from the blades' heels (world units, boat frame). */
function bladeDust(b: BladeLayout): IceDustLayout {
  const heel = (b.x - b.length * 0.45) * BOAT_SCALE;
  return { points: [[heel, b.z * BOAT_SCALE], [heel, -b.z * BOAT_SCALE]], size: 0.12, reach: 0.7 };
}

const WS_LENGTH = vesselModelLength('ice_windsurf');
const WS_BLADES: BladeLayout = { x: -WS_LENGTH * 0.05, length: WS_LENGTH * 0.62, z: 0.075, boardBottom: -0.016, holder: 0.045 };

/**
 * Windsurfing on the ice: the windsurf rig on a board standing on two long
 * skate blades instead of a fin.
 */
export class IceWindsurfKit extends WindsurfKit {
  private readonly edges: THREE.Vector3[];
  private readonly dustLayout = bladeDust(WS_BLADES);

  constructor(
    private readonly iceRes: ModelResources,
    shaper: SailShaper,
    sprayKit: SprayKit,
  ) {
    super(iceRes, shaper, sprayKit, undefined, 'ice_windsurf');
    this.edges = fitBlades(iceRes, this.hull, this.hullGlow, -0.06, WS_BLADES);
  }

  override create(boatId: string, highlighted: boolean): BoatVisual {
    return onSkates(super.create(boatId, highlighted), this.edges, this.iceRes, this.dustLayout, boatId);
  }
}

const KB_LENGTH = vesselModelLength('ice_kite');
const KB_BLADES: BladeLayout = { x: 0, length: KB_LENGTH * 0.7, z: 0.08, boardBottom: -0.004, holder: 0.046 };

/**
 * Kiting on the ice: the kite, bar and harness of the kiteboard, the board on
 * two skate blades instead of fins.
 */
export class IceKiteKit extends KiteKit {
  private readonly edges: THREE.Vector3[];
  private readonly dustLayout = bladeDust(KB_BLADES);

  constructor(
    private readonly iceRes: ModelResources,
    shaper: SailShaper,
    sprayKit: SprayKit,
  ) {
    super(iceRes, shaper, sprayKit, 'ice_kite');
    this.edges = fitBlades(iceRes, this.hull, this.hullGlow, -0.03, KB_BLADES);
  }

  override create(boatId: string, highlighted: boolean): BoatVisual {
    return onSkates(super.create(boatId, highlighted), this.edges, this.iceRes, this.dustLayout, boatId);
  }
}

/** Puts a water board's visual on its blades: the ice driver around its own, and the dust. */
function onSkates(visual: BoatVisual, edges: readonly THREE.Vector3[], res: ModelResources, dust: IceDustLayout, boatId: string): BoatVisual {
  const fx = new IceDust(iceDustKitFor(res), dust, (hashId(boatId) % 100) * 0.0137);
  visual.group.add(fx.group);
  // The board group carries the hull (the hull itself is swapped when highlighted).
  const board = visual.hull.parent ?? visual.body;
  let low = 0;
  for (const e of edges) {
    low = Math.min(low, e.y);
  }
  visual.body.position.y = -low * BOAT_SCALE;
  visual.driver = new IceBoardDriver(visual.driver as VesselDriver, visual, board, edges, fx);
  return visual;
}
