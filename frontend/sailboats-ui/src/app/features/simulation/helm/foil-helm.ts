// Foiling craft on the deck (server: Foils): how close the foil is to lifting
// the craft, how high it flies against where the foil breaks the surface, and
// what to do about it. Pure functions, no Angular.
import { BoatState, SplashdownKind } from '../../../store/simulation/simulation.models';
import { VesselSpec, foilLift } from '../vessels/vessel-catalog';
import { KNOTS_PER_UNIT } from './helm-model';

/** The foil's readouts for the control deck, from the latest snapshot. */
export interface FoilDeckInfo {
  foiling: boolean;
  /** Height above the water now and flying level (m), and where the foil breaks the surface. */
  height: number;
  rideHeight: number;
  breach: number;
  /** Share of the weight on the foil at this speed (1 = take-off). */
  lift: number;
  /** Take-off and touchdown speeds as the HUD shows them (knots). */
  takeoffKnots: number;
  touchdownKnots: number;
  /** The splash-down that just ended a flight (shown for a moment), else null. */
  splashdown: SplashdownKind | null;
  /** Pumped onto the foil (Space): windfoil, wingfoil; a stroke in progress. */
  pumps: boolean;
  pumping: boolean;
  /** Wingfoil: the wing in hand (m2), null until one is picked (or any other craft). */
  wingSize: number | null;
}

/** Deck readouts of a foiling craft, or null for any other. */
export function foilDeckInfo(spec: VesselSpec, boat: BoatState | null | undefined): FoilDeckInfo | null {
  const foil = spec.foil;
  if (!foil) {
    return null;
  }
  const height = Number.isFinite(boat?.rideHeight) ? Math.max(0, boat!.rideHeight as number) : 0;
  return {
    foiling: boat?.foiling === true,
    height,
    rideHeight: foil.rideHeightM,
    breach: foil.breachM,
    lift: foilLift(spec, boat?.speed),
    takeoffKnots: foil.takeoff * KNOTS_PER_UNIT,
    touchdownKnots: foil.touchdown * KNOTS_PER_UNIT,
    splashdown: boat?.splashdown ?? null,
    pumps: !!foil.pumps,
    pumping: boat?.pumping === true,
    wingSize: Number.isFinite(boat?.wingSize) && (boat!.wingSize as number) > 0 ? (boat!.wingSize as number) : null,
  };
}

/**
 * Up on the foil a sailboat (Moth, cat, trimaran) sails in its own wind: the
 * apparent wind comes from far forward, and the hard-sheeted sails flog only
 * closer to the bow than this (deg), not at the boat's no-go angle.
 */
export const FOIL_LUFF_DEG = 12;

/** Flying too close to where the foil breaks the surface. */
export function foilTooHigh(info: FoilDeckInfo): boolean {
  return info.foiling && info.height > info.rideHeight + 0.6 * (info.breach - info.rideHeight);
}

/** How the rider (or the helm) takes power off: board, kite or sails. */
export type FoilControl = 'rig' | 'kite' | 'sails';

/** What just happened to a flight, in words for the deck. */
export function splashdownText(kind: SplashdownKind | null | undefined, control: FoilControl): string {
  switch (kind) {
    case 'breach':
      return control === 'sails'
        ? 'Za wysoko — foil wyszedł z wody i łódź runęła. W podmuchu luzuj grota (S) i odpadaj łagodniej.'
        : control === 'kite'
          ? 'Za wysoko — foil wyskoczył z wody i spadłeś. W podmuchu i w pętli odpuść bar (S).'
          : 'Za wysoko — foil wyskoczył z wody i spadłeś. W podmuchu luzuj (S), dziób w dół (Q).';
    case 'ventilated':
      return 'Za ostry skręt w locie — foil złapał powietrze i puścił. Na foilu skręcaj łagodnie, krótkimi ruchami A/D.';
    case 'grounded':
      return 'Za płytko na foil — uderzył w dno. Na płyciźnie płyń w wodzie, na foil wchodź na głębokiej.';
    case 'nosedive':
      return 'Dziób wbił się w wodę — trimaran wytracił prędkość. W podmuchach luzuj szoty, odpadaj łagodnie.';
    default:
      return '';
  }
}

/** Deck hint for a foiling craft ('' when there is nothing to say). */
export function foilHint(info: FoilDeckInfo, control: FoilControl): string {
  if (info.splashdown) {
    return splashdownText(info.splashdown, control);
  }
  const take = info.takeoffKnots.toFixed(1).replace('.', ',');
  if (info.foiling) {
    if (foilTooHigh(info)) {
      return control === 'sails'
        ? 'Za wysoko! Luzuj grota (S), zanim foil wyjdzie z wody.'
        : control === 'kite'
          ? 'Za wysoko! Odpuść bar (S) i trzymaj latawiec niżej, zanim foil wyskoczy.'
          : 'Za wysoko! Luzuj (S) albo dociśnij dziób (Q), zanim foil wyskoczy z wody.';
    }
    return '';
  }
  if (info.lift >= 0.5) {
    return `Foil już niesie (${Math.round(Math.min(1, info.lift) * 100)}%) — jeszcze trochę prędkości do startu przy ${take} kn.`;
  }
  return info.pumps
    ? `Pompuj krótko kilka razy (Spacja), żeby wejść na foil — start od ok. ${take} kn prędkości.`
    : `Start na foil od ok. ${take} kn prędkości: półwiatr i dociągnięte szoty.`;
}
