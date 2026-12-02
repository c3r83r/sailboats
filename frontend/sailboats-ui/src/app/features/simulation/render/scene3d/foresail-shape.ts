import * as THREE from 'three';
import { ForesailKind } from '../../../../store/simulation/simulation.models';
import { foresailOf } from '../../helm/foresails';

/**
 * How each headsail is cut, relative to the model's working jib:
 * - head: share of the way from the jib's head up to the masthead;
 * - foot: x the jib's foot length;
 * - clewRise: clew lifted by this share of the luff;
 * - tack: tack moved forward by this share of the foot (a bowsprit or the bow);
 * - pole: tack moved out to windward by this share of the foot (the spinnaker pole);
 * - spread: clew flown out to leeward by this share of the foot;
 * - belly: x the jib's camber.
 */
interface Cut {
  head: number;
  foot: number;
  clewRise: number;
  tack: number;
  pole: number;
  spread: number;
  belly: number;
}

const CUTS: Record<ForesailKind, Cut> = {
  jib: { head: 0, foot: 1, clewRise: 0, tack: 0, pole: 0, spread: 0, belly: 1 },
  genoa: { head: 0.05, foot: 1.55, clewRise: -0.03, tack: 0, pole: 0, spread: 0.05, belly: 1.1 },
  code0: { head: 0.9, foot: 1.45, clewRise: 0.08, tack: 0.25, pole: 0, spread: 0.15, belly: 0.9 },
  gennaker: { head: 0.92, foot: 1.75, clewRise: 0.14, tack: 0.25, pole: 0, spread: 0.45, belly: 1.9 },
  spinnaker: { head: 0.95, foot: 1.5, clewRise: 0.28, tack: 0.15, pole: 0.45, spread: 0.75, belly: 2.3 },
};

/** Colours of the nylon sails (the jib and the genoa are white dacron). */
const NYLON: Partial<Record<ForesailKind, string>> = {
  code0: '#3b4048',
  gennaker: '#d9473b',
  spinnaker: '#2f6fd1',
};

/**
 * Reshapes a model's jib triangle (boat frame: +x forward, +y up, +z
 * starboard) into the headsail set: the head hoisted up the extended luff to
 * the masthead, the tack forward (and, for a spinnaker, out to windward on its
 * pole), a longer foot, the clew lifted and flown out to leeward (`side` = the
 * jib's sheeted side). Writes into `tack` (a scratch copy), `head` and `clew`
 * and returns the camber multiplier.
 */
export function shapeForesail(
  kind: ForesailKind | undefined,
  tack: THREE.Vector3,
  head: THREE.Vector3,
  clew: THREE.Vector3,
  mastTopY: number,
  side: number,
): number {
  const c = CUTS[kind ?? 'jib'] ?? CUTS.jib;
  if (c === CUTS.jib) {
    return 1;
  }
  const footX = clew.x - tack.x;
  const footZ = clew.z - tack.z;
  const foot = Math.hypot(footX, footZ, clew.y - tack.y);
  // Up the luff, extended, toward the masthead.
  const rise = head.y - tack.y;
  if (rise > 1e-6 && c.head > 0) {
    const target = head.y + (mastTopY - head.y) * c.head;
    const k = (target - tack.y) / rise;
    head.set(tack.x + (head.x - tack.x) * k, target, tack.z + (head.z - tack.z) * k);
  }
  const luff = head.distanceTo(tack);
  // The foot, longer, from a tack further forward (and out on the pole).
  const s = side >= 0 ? 1 : -1;
  const tx = tack.x + c.tack * foot;
  const tz = tack.z - s * c.pole * foot;
  clew.set(tx + footX * c.foot, clew.y + c.clewRise * luff, tz + footZ * c.foot + s * c.spread * foot);
  tack.set(tx, tack.y, tz);
  return c.belly;
}

/** Bright nylon for the code zero, the gennaker and the spinnaker (one material per kind, per model). */
export function nylonMaterials(track: (m: THREE.Material) => THREE.Material): Partial<Record<ForesailKind, THREE.Material>> {
  const out: Partial<Record<ForesailKind, THREE.Material>> = {};
  for (const [kind, colour] of Object.entries(NYLON) as [ForesailKind, string][]) {
    out[kind] = track(new THREE.MeshStandardMaterial({ color: new THREE.Color(colour), roughness: 0.6, side: THREE.DoubleSide }));
  }
  return out;
}

/** The material a headsail is drawn with: its nylon, or the model's own jib cloth. */
export function foresailMaterial(kind: ForesailKind | undefined, nylon: Partial<Record<ForesailKind, THREE.Material>>, jib: THREE.Material): THREE.Material {
  return (foresailOf(kind).coloured && nylon[kind as ForesailKind]) || jib;
}
