import { Lagoon } from '../../../../store/simulation/simulation.models';

/** Inside this share of the radius a point is fully "lagoon"; it fades out by LAGOON_OUTER. */
const LAGOON_INNER = 0.8;
const LAGOON_OUTER = 1.12;
/** Only water shallower than this (normalised terrain units) counts as lagoon water. */
export const LAGOON_MAX_DEPTH = 0.07;

/**
 * How much a world point belongs to one of the map's lagoons (0..1): full
 * inside ~80% of the radius, fading to nothing just past the rim. Used by
 * the water (turquoise over sand, no surf across the basin) and the terrain
 * (sandy lagoon floor). Cheap enough for per-vertex use at build / step time.
 */
export function lagoonFactor(lagoons: readonly Lagoon[], x: number, y: number): number {
  let best = 0;
  for (let i = 0; i < lagoons.length; i++) {
    const l = lagoons[i];
    const r = l.radius;
    if (!(r > 0)) {
      continue;
    }
    const d = Math.hypot(x - l.x, y - l.y) / r;
    if (d >= LAGOON_OUTER) {
      continue;
    }
    const t = Math.min(1, Math.max(0, (LAGOON_OUTER - d) / (LAGOON_OUTER - LAGOON_INNER)));
    const f = t * t * (3 - 2 * t);
    if (f > best) {
      best = f;
    }
  }
  return best;
}
