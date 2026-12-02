// The headsails of the keelboats and the big multihulls (keep in sync with
// the server's model/Foresail.java). The working jib does every course; the
// bigger sails add drive in their own window of courses and collapse outside
// it, and they load the rig harder, so in a breeze they overpower the boat.
import { ForesailKind, VesselClass } from '../../../store/simulation/simulation.models';

export type { ForesailKind };

export interface ForesailSpec {
  id: ForesailKind;
  /** Polish name for the deck. */
  name: string;
  /** Drive of the sail drawing, x the working jib's (the server allows 1 + 0.4 x (drive - 1) in all). */
  drive: number;
  /** Load (heel, leeway), x the jib's. */
  heel: number;
  /** Window of courses (deg off the wind) where it draws; it fades out over EDGE_DEG beyond. */
  from: number;
  to: number;
  /** Above this wind (HUD knots) it overpowers the boat: the deck warns. */
  maxWindKnots: number;
  /** A jib or a genoa goes on the whisker pole, wing on wing; the others never. */
  poled: boolean;
  /** Bright nylon instead of white dacron. */
  coloured: boolean;
}

/** Degrees over which a sail's drive fades at the edges of its window (server Foresail.EDGE_DEG). */
export const EDGE_DEG = 10;

export const FORESAILS: Record<ForesailKind, ForesailSpec> = {
  jib: { id: 'jib', name: 'Fok', drive: 1, heel: 1, from: 0, to: 180, maxWindKnots: Infinity, poled: true, coloured: false },
  genoa: { id: 'genoa', name: 'Genua', drive: 1.15, heel: 1.25, from: 38, to: 150, maxWindKnots: 16, poled: true, coloured: false },
  code0: { id: 'code0', name: 'Code zero', drive: 1.3, heel: 1.4, from: 55, to: 125, maxWindKnots: 14, poled: false, coloured: true },
  gennaker: { id: 'gennaker', name: 'Gennaker', drive: 1.45, heel: 1.3, from: 95, to: 168, maxWindKnots: 20, poled: false, coloured: true },
  spinnaker: { id: 'spinnaker', name: 'Spinaker', drive: 1.6, heel: 1.2, from: 120, to: 180, maxWindKnots: 18, poled: false, coloured: true },
};

const WARDROBES: Partial<Record<VesselClass, readonly ForesailKind[]>> = {
  sloop: ['jib', 'genoa', 'gennaker', 'spinnaker'],
  schooner: ['jib', 'genoa', 'code0', 'spinnaker'],
  luxcat: ['jib', 'genoa', 'code0', 'gennaker'],
  trimaran: ['jib', 'code0', 'gennaker'],
  foiltri: ['jib', 'code0', 'gennaker'],
};

/** The headsails a class carries (the jib only when it has no other). */
export function wardrobe(vessel: VesselClass | string | null | undefined): readonly ForesailKind[] {
  return (vessel && WARDROBES[vessel as VesselClass]) || ['jib'];
}

export function foresailOf(kind: string | null | undefined): ForesailSpec {
  return (kind && FORESAILS[kind as ForesailKind]) || FORESAILS.jib;
}

/** 1 inside the sail's window of courses, fading to 0 over EDGE_DEG beyond it. */
export function foresailWindow(kind: ForesailKind | undefined, beta: number): number {
  const s = foresailOf(kind);
  const b = Math.abs(beta);
  if (b >= s.from && b <= s.to) {
    return 1;
  }
  const off = b < s.from ? s.from - b : b - s.to;
  return Math.max(0, 1 - off / EDGE_DEG);
}

/** The next headsail in the wardrobe (the G key). */
export function nextForesail(sails: readonly ForesailKind[], current: ForesailKind | undefined): ForesailKind {
  const i = sails.indexOf(current ?? 'jib');
  return sails[(i + 1) % sails.length] ?? 'jib';
}

/** The big headsail on each F+digit combination (F+1 genoa .. F+4 spinnaker). */
export const HEADSAIL_KEYS: Readonly<Record<string, ForesailKind>> = { '1': 'genoa', '2': 'code0', '3': 'gennaker', '4': 'spinnaker' };

/** The F+digit combinations a class can use, e.g. "F+1 genua · F+3 gennaker". */
export function headsailKeysHint(vessel: VesselClass | string | null | undefined): string {
  const sails = wardrobe(vessel);
  return Object.entries(HEADSAIL_KEYS)
    .filter(([, k]) => sails.includes(k))
    .map(([d, k]) => `F+${d} ${FORESAILS[k].name.toLowerCase()}`)
    .join(' · ');
}
