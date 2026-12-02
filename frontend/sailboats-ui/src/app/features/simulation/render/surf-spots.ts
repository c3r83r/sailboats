// Surf spots: round reefs the swell piles up on and breaks across. Keep in sync
// with the server's SeaState.spotAt (the waves are one surface for both).
// Pure functions, no three.js, no Angular.
import { SurfSpot } from '../../../store/simulation/simulation.models';

/** Swell added over a reef (surface x (1 + this) there), fading to nothing at SPOT_REACH x radius. */
export const SPOT_BOOST = 2;
export const SPOT_REACH = 1.6;
/** The reef's depth (scene units) at its top and at its rim, and the share of the radius the top covers. */
export const SPOT_TOP_DEPTH = 0.12;
export const SPOT_RIM_DEPTH = 4;
export const SPOT_TOP_SHARE = 0.35;

export interface SpotEffect {
  /** Swell multiplier (1 = none) and its gradient per world unit. */
  boost: number;
  boostX: number;
  boostY: number;
  /** The reef's depth (Infinity = no reef here). */
  reefDepth: number;
}

function smooth(u: number): number {
  const c = Math.min(1, Math.max(0, u));
  return c * c * (3 - 2 * c);
}

/** What the surf spots do to the sea at world (x, y); `out` is reused. */
export function spotEffect(spots: readonly SurfSpot[], x: number, y: number, out: SpotEffect): SpotEffect {
  out.boost = 1;
  out.boostX = 0;
  out.boostY = 0;
  out.reefDepth = Infinity;
  for (let i = 0; i < spots.length; i++) {
    const s = spots[i];
    const dx = x - s.x;
    const dy = y - s.y;
    const dist = Math.hypot(dx, dy);
    const r = dist / s.radius;
    if (r >= SPOT_REACH) {
      continue;
    }
    const u = Math.min(1, Math.max(0, (r - 1) / (SPOT_REACH - 1)));
    const boost = 1 + SPOT_BOOST * (1 - smooth(u));
    if (boost > out.boost) {
      out.boost = boost;
      // d boost / d r = -BOOST x 6u(1-u) / (REACH - 1); r = dist / radius.
      const dr = r > 1 && dist > 1e-9 ? (-SPOT_BOOST * 6 * u * (1 - u)) / (SPOT_REACH - 1) / s.radius / dist : 0;
      out.boostX = dr * dx;
      out.boostY = dr * dy;
    }
    if (r < 1) {
      const d = SPOT_TOP_DEPTH + (SPOT_RIM_DEPTH - SPOT_TOP_DEPTH) * smooth((r - SPOT_TOP_SHARE) / (1 - SPOT_TOP_SHARE));
      out.reefDepth = Math.min(out.reefDepth, d);
    }
  }
  return out;
}

/** How much of a reef's colour (0..1) a world point has: full on the bank, fading out past the rim. */
export function reefShare(spots: readonly SurfSpot[], x: number, y: number): number {
  let best = 0;
  for (let i = 0; i < spots.length; i++) {
    const s = spots[i];
    const r = Math.hypot(x - s.x, y - s.y) / s.radius;
    if (r < 1.15) {
      best = Math.max(best, 1 - smooth((r - 0.75) / 0.4));
    }
  }
  return best;
}

/** Name of a spot's kind in Polish, for the map label. */
export function spotKindName(kind: string): string {
  return kind === 'point' ? 'cypel' : kind === 'beach' ? 'plaża' : 'rafa';
}
