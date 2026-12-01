// Client-side catalogue of vessel classes: names, UI stats and render sizes.
// Physics lives on the server (simulation-service VesselClass); keep the ids
// in sync. No Angular, no three.js.
import { VesselClass } from '../../../store/simulation/simulation.models';

export interface VesselSpec {
  id: VesselClass;
  name: string;
  short: string;
  description: string;
  /** Hull length in world units (renderers scale models to this). */
  length: number;
  /** Beam (width) in world units. */
  beam: number;
  /** Masts: 0 = board/kite rig or none (jet ski), 1 = sloop/dinghy, 2 = schooner. */
  masts: 0 | 1 | 2;
  /** Has a jib/foresail the player trims separately (F / E / Q keys). */
  hasJib: boolean;
  /** Small outboard (lower / raise, start / stop, throttle). */
  engine: boolean;
  /** Engine-only craft (jet ski): W/S throttle, no sails, the wind does not drive it. */
  motor?: boolean;
  /** Heel at which it capsizes (deg); none = ballasted keelboat, rounds up instead. */
  capsizeDeg?: number;
  /** Edge of the no-go zone, deg off the wind (= the server polar's first non-zero angle). */
  noGoDeg: number;
  /** Cannons per side (0 = unarmed). */
  gunsPerSide: number;
  /** Minimum true wind in display knots to sail at all (kite), else 0. */
  minWindKnots: number;
  /** Planes (jumps in speed) above this display-knot wind, else 0. */
  planingKnots: number;
  /** 1..5 ratings for the picker. */
  stats: { speed: number; agility: number; toughness: number; firepower: number };
}

export const VESSELS: Record<VesselClass, VesselSpec> = {
  sloop: {
    id: 'sloop',
    noGoDeg: 28,
    name: 'Jacht',
    short: 'Jacht',
    description: 'Uniwersalny slup z grotem i fokiem. Dobry na każdą pogodę, dwie armaty na burtę.',
    length: 1.5,
    beam: 0.55,
    masts: 1,
    hasJib: true,
    engine: true,
    gunsPerSide: 2,
    minWindKnots: 0,
    planingKnots: 0,
    stats: { speed: 3, agility: 3, toughness: 3, firepower: 3 },
  },
  schooner: {
    id: 'schooner',
    noGoDeg: 32,
    name: 'Dwumasztowiec',
    short: 'Szkuner',
    description:
      'Ciężki szkuner z dwoma masztami. Wolno przyspiesza i ciężko skręca, ale w mocnym wietrze jest najszybszym kadłubem, wytrzyma najwięcej i ma trzy armaty na burtę.',
    length: 2.4,
    beam: 0.8,
    masts: 2,
    hasJib: true,
    engine: true,
    gunsPerSide: 3,
    minWindKnots: 0,
    planingKnots: 0,
    stats: { speed: 4, agility: 1, toughness: 5, firepower: 5 },
  },
  omega: {
    id: 'omega',
    noGoDeg: 30,
    capsizeDeg: 46,
    name: 'Omega',
    short: 'Omega',
    description:
      'Lekka łódka mieczowa: bardzo zwrotna, w bryzie wchodzi w ślizg, ale łatwo się wywraca i niewiele wytrzyma. Jedno lekkie działo na burtę.',
    length: 1.0,
    beam: 0.42,
    masts: 1,
    hasJib: true,
    engine: true,
    gunsPerSide: 1,
    minWindKnots: 0,
    planingKnots: 16,
    stats: { speed: 2, agility: 5, toughness: 2, firepower: 1 },
  },
  windsurf: {
    id: 'windsurf',
    noGoDeg: 40,
    capsizeDeg: 50,
    name: 'Windsurfing',
    short: 'Windsurf',
    description:
      'Deska z żaglem. Od ok. 10 kn wchodzi w ślizg i mknie najszybciej z jednostek z żaglem. Bez uzbrojenia — boty jej nie zaczepiają, dopóki sama nie zaatakuje.',
    length: 0.6,
    beam: 0.18,
    masts: 0,
    hasJib: false,
    engine: false,
    gunsPerSide: 0,
    minWindKnots: 0,
    planingKnots: 10,
    stats: { speed: 4, agility: 5, toughness: 1, firepower: 0 },
  },
  kite: {
    id: 'kite',
    noGoDeg: 34,
    capsizeDeg: 55,
    name: 'Kitesurfing',
    short: 'Kite',
    description:
      'Deska z latawcem. Rusza dopiero od ok. 15 kn, ale jest najszybsza i świetnie idzie na wiatr. W szkwale trzeba odpuścić latawiec, inaczej nim rzuci. Bez uzbrojenia.',
    length: 0.55,
    beam: 0.16,
    masts: 0,
    hasJib: false,
    engine: false,
    gunsPerSide: 0,
    minWindKnots: 15,
    planingKnots: 0,
    stats: { speed: 5, agility: 4, toughness: 1, firepower: 0 },
  },
  jetski: {
    id: 'jetski',
    noGoDeg: 0,
    name: 'Skuter wodny',
    short: 'Skuter',
    description:
      'Mocny silnik i żadnych żagli — wiatr nie jest mu do niczego potrzebny. Najszybszy na płaskiej wodzie, na fali skacze i zwalnia. Płytkie zanurzenie: wpływa do lagun. Kruchy i bez uzbrojenia.',
    length: 0.66,
    beam: 0.26,
    masts: 0,
    hasJib: false,
    engine: false,
    motor: true,
    gunsPerSide: 0,
    minWindKnots: 0,
    planingKnots: 0,
    stats: { speed: 5, agility: 5, toughness: 1, firepower: 0 },
  },
};

export const VESSEL_ORDER: VesselClass[] = ['sloop', 'schooner', 'omega', 'windsurf', 'kite', 'jetski'];

export function vesselOf(id: string | undefined | null): VesselSpec {
  return (id && (VESSELS as Record<string, VesselSpec>)[id]) || VESSELS.sloop;
}
