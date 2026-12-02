// Crew aboard other players' boats: places and seats per vessel, the same
// boarding check the server makes (for the hover hint and the click), the
// Polish wording of the outcomes, the shared gun reload, and telling a click
// from a camera drag. The server (simulation-service Crew) decides; keep the
// numbers in sync. No Angular, no three.js.
import { BoatState, VesselClass } from '../../../store/simulation/simulation.models';
import { vesselOf } from '../vessels/vessel-catalog';

/** Places for crew besides the captain (server: Crew.PLACES); a class not listed takes nobody. */
const PLACES: Partial<Record<VesselClass, number>> = {
  schooner: 5,
  sloop: 3,
  omega: 2,
  jetski: 1,
  catamaran: 1,
  luxcat: 6,
  trimaran: 8,
  motoryacht: 6,
  iceboat_duo: 1,
  iceboat_classic: 4,
};

/** Places for crew on a vessel (a missing id is the sloop's, as everywhere; one not listed takes nobody). */
export function crewPlaces(vessel: string | undefined | null): number {
  return PLACES[(vessel ?? 'sloop') as VesselClass] ?? 0;
}

/** Boarding range hull to hull, world units (1 ~ 5 m): about 20 m. */
export const BOARD_RANGE = 4;
/** Each boat at most this fast (units/s; x4 = knots on the HUD: 6 kn), and within this of each other (3 kn). */
export const BOARD_MAX_SPEED = 1.5;
export const BOARD_MAX_RELATIVE_SPEED = 0.75;
/** The guns' reload with nobody aboard to help (server: FIRE_COOLDOWN_MS). */
export const BASE_RELOAD_MS = 2000;

/** Reload time factor of a battery manned by `hands` crew: -10% each, at most -30%. */
export function reloadFactor(hands: number): number {
  return 1 - Math.min(0.3, 0.1 * Math.max(0, hands));
}

/** The boat the player rides as crew, or undefined. */
export function carrierOf(boats: readonly BoatState[], playerId: string | null): BoatState | undefined {
  return playerId ? boats.find((b) => b.crew?.some((c) => c.id === playerId)) : undefined;
}

/** The boat the views follow: our own, or the one we ride as crew. */
export function focusBoatId(boats: readonly BoatState[], playerId: string | null): string | null {
  return carrierOf(boats, playerId)?.boatId ?? playerId;
}

/**
 * Why `me` cannot board `target` now (null = it can), checked in the server's
 * order. `aboard`: we already ride a boat as crew.
 */
export function boardingRefusal(me: BoatState | undefined, target: BoatState, aboard: boolean): string | null {
  if (aboard) return 'alreadyCrew';
  if (!me) return 'notNow';
  if (target.bot) return 'bot';
  const places = crewPlaces(target.vessel);
  if (!places) return 'noPlaces';
  if ((target.crew?.length ?? 0) >= places) return 'full';
  if (me.crew?.length) return 'hasCrew';
  if (troubled(me) || troubled(target)) return 'notNow';
  if ((me.vesselLockMs ?? 0) > 0 || (target.vesselLockMs ?? 0) > 0) return 'combat';
  const hulls = Math.hypot(target.x - me.x, target.y - me.y) - radius(me) - radius(target);
  if (hulls > BOARD_RANGE) return 'far';
  if (me.speed > BOARD_MAX_SPEED || target.speed > BOARD_MAX_SPEED) return 'fast';
  const [ax, ay] = velocity(me);
  const [bx, by] = velocity(target);
  return Math.hypot(ax - bx, ay - by) > BOARD_MAX_RELATIVE_SPEED ? 'fast' : null;
}

function troubled(b: BoatState): boolean {
  return !!b.sunk || !!b.capsized || !!b.airborne;
}

// About the server's collision radius (half the hull length).
function radius(b: BoatState): number {
  return vesselOf(b.vessel).length / 2;
}

function velocity(b: BoatState): [number, number] {
  const h = (b.heading * Math.PI) / 180;
  const v = b.reversing ? -b.speed : b.speed;
  return [Math.cos(h) * v, Math.sin(h) * v];
}

/** The words for a boarding refusal or outcome (`name`: the other player). */
export function crewMessage(code: string, name?: string): string {
  const who = name || 'kapitan';
  switch (code) {
    case 'far': return 'Podpłyń bliżej (do ok. 20 m)';
    case 'fast': return 'Za szybko — obie łodzie muszą płynąć wolno (do ok. 6 kn, względem siebie do ok. 3 kn)';
    case 'full': return 'Brak miejsc na pokładzie';
    case 'noPlaces': return 'Ta jednostka nie zabiera załogi';
    case 'bot': return 'Boty nie zabierają załogi';
    case 'combat': return 'W trakcie walki nie da się przesiąść';
    case 'notNow': return 'Teraz nie da się wejść na pokład';
    case 'hasCrew': return 'Masz załogę na pokładzie — najpierw ją wysadź';
    case 'alreadyCrew': return 'Jesteś już załogą — najpierw wysiądź';
    case 'cooldown': return 'Odmowa przed chwilą — spróbuj ponownie za kilka sekund';
    case 'busy': return `Do łodzi ${who} czeka już kilka próśb — spróbuj za chwilę`;
    case 'gone': return `Łódź ${who} jest już niedostępna`;
    case 'declined': return `Odmowa: ${who} nie zabiera cię na pokład`;
    case 'timeout': return `Brak odpowiedzi od ${who}`;
    case 'welcome': return `Jesteś na pokładzie łodzi ${who}`;
    case 'joined': return `Nowa załoga na pokładzie: ${who}`;
    case 'left': return `Zejście z pokładu: ${who}`;
    case 'failed': return `${who} nie może teraz wejść na pokład`;
    case 'putOff': return `Kapitan ${who} wysadza cię z pokładu — płyniesz swoją łodzią`;
    case 'captainLeft': return `Łódź ${who} opuściła akwen — płyniesz swoją łodzią`;
    case 'sunk': return `Łódź ${who} zatonęła — wracasz swoją łodzią z portu`;
    case 'noRoom': return `Na nowej łodzi ${who} zabrakło miejsca — płyniesz swoją`;
    default: return '';
  }
}

/** A seat on deck: along the hull (-1 stern .. 1 bow) and across (-1 port .. 1 starboard), shares of half length / beam. */
export type CrewSeat = readonly [along: number, across: number];

/** Where crew sit, first aboard first seated: the cockpit, the side decks, the pillion seat. */
export const CREW_SEATS: Partial<Record<VesselClass, readonly CrewSeat[]>> = {
  sloop: [[-0.62, 0.38], [-0.62, -0.38], [0, 0.5]],
  schooner: [[-0.6, 0.5], [-0.6, -0.5], [-0.2, 0.55], [0.25, -0.55], [0.6, 0.45]],
  omega: [[-0.4, 0.75], [-0.4, -0.75]],
  jetski: [[-0.55, 0]],
  catamaran: [[-0.35, -0.5]],
  luxcat: [[-0.7, 0.4], [-0.7, -0.4], [-0.45, 0.6], [-0.45, -0.6], [0.55, 0.3], [0.55, -0.3]],
  trimaran: [[-0.5, 0.08], [-0.5, -0.08], [-0.35, 0.08], [-0.35, -0.08], [-0.2, 0.08], [-0.2, -0.08], [0.1, 0.12], [0.1, -0.12]],
  motoryacht: [[-0.75, 0.35], [-0.75, -0.35], [-0.55, 0.4], [-0.55, -0.4], [0.5, 0.25], [0.5, -0.25]],
  // The iceboats' own models already show their whole crew aboard: no extra figures.
};

/** The seats of the first `count` crew (as many as the vessel has). */
export function crewSeats(vessel: string | undefined | null, count: number): readonly CrewSeat[] {
  return (CREW_SEATS[(vessel ?? 'sloop') as VesselClass] ?? []).slice(0, Math.max(0, count));
}

/** A press that wanders less than this (px) and ends within this (ms) is a click, not a camera drag. */
export const CLICK_MAX_MOVE_PX = 6;
export const CLICK_MAX_MS = 400;

/** One press: a click when short and still (the 3D view turns the camera on a drag). */
export class TapDetector {
  private start: { x: number; y: number; t: number } | null = null;
  private moved = 0;

  down(x: number, y: number, t: number): void {
    this.start = { x, y, t };
    this.moved = 0;
  }

  move(x: number, y: number): void {
    if (this.start) {
      this.moved = Math.max(this.moved, Math.hypot(x - this.start.x, y - this.start.y));
    }
  }

  /** The press ended: true if it was a click. */
  up(x: number, y: number, t: number): boolean {
    const s = this.start;
    if (!s) {
      return false;
    }
    this.move(x, y);
    this.start = null;
    return this.moved <= CLICK_MAX_MOVE_PX && t - s.t <= CLICK_MAX_MS;
  }

  reset(): void {
    this.start = null;
  }
}
