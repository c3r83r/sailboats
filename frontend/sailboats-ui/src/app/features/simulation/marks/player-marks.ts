// Player marks (buoys a player drops as navigation aids): what they are
// called, how they look and which of them a player may remove. Pure functions
// shared by the game shell, the 2D canvas, the 3D view and the compass strip -
// no Angular, no three.js.

import { Mark } from '../../../store/simulation/simulation.models';

/** Shared marks: yellow spar buoys with an X top mark, like a special mark. */
export const SHARED_MARK_COLOR = '#ffd21f';
export const SHARED_MARK_EDGE = '#5c4700';
/** Private marks: smaller and violet, so they never pass for someone else's. */
export const PRIVATE_MARK_COLOR = '#a46bff';
export const PRIVATE_MARK_EDGE = '#2e1466';
/** Their lamps at night (r, g, b). */
export const SHARED_MARK_LIGHT = '255, 214, 60';
export const PRIVATE_MARK_LIGHT = '186, 140, 255';

/** N removes our own mark nearest to the boat within this many world units (~15 m). */
export const MARK_REMOVE_RADIUS = 3;

const ROMAN: readonly [number, string][] = [
  [10, 'X'],
  [9, 'IX'],
  [5, 'V'],
  [4, 'IV'],
  [1, 'I'],
];

/** 1 -> "I", 2 -> "II", 3 -> "III" (up to 39; anything else as digits). */
export function romanNumeral(n: number): string {
  if (!Number.isInteger(n) || n < 1 || n > 39) {
    return String(n);
  }
  let rest = n;
  let out = '';
  for (const [value, glyph] of ROMAN) {
    while (rest >= value) {
      out += glyph;
      rest -= value;
    }
  }
  return out;
}

/** What a mark is called on the map: "II" for a shared one, "3" for a private one. */
export function markNumeral(mark: Pick<Mark, 'number' | 'shared'>): string {
  return mark.shared ? romanNumeral(mark.number) : String(mark.number);
}

/** Its label: "I · Ala" for a shared mark (who placed it), the number alone for a private one. */
export function markLabel(mark: Pick<Mark, 'number' | 'shared' | 'ownerName'>): string {
  const numeral = markNumeral(mark);
  const owner = (mark.ownerName ?? '').trim();
  return mark.shared && owner ? `${numeral} · ${owner}` : numeral;
}

/** True if the player placed this mark (a shared mark of theirs, or one of their private ones). */
export function isOwnMark(mark: Mark, playerBoatId: string | null): boolean {
  return !!playerBoatId && mark.ownerId === playerBoatId;
}

/**
 * Our own mark (private, or a shared one of ours) nearest to (x, y) within
 * `maxDistance` world units, or null.
 */
export function nearestOwnMark(
  marks: readonly Mark[],
  playerBoatId: string | null,
  x: number,
  y: number,
  maxDistance = MARK_REMOVE_RADIUS,
): Mark | null {
  if (!Number.isFinite(x) || !Number.isFinite(y)) {
    return null;
  }
  let best: Mark | null = null;
  let bestD = maxDistance;
  for (const m of marks) {
    if (!isOwnMark(m, playerBoatId)) {
      continue;
    }
    const d = Math.hypot(m.x - x, m.y - y);
    if (d <= bestD) {
      best = m;
      bestD = d;
    }
  }
  return best;
}

/** Everything one player sees: every shared mark, then their private ones (drawn on top). */
export function visibleMarks(shared: readonly Mark[], mine: readonly Mark[]): Mark[] {
  return [...shared, ...mine];
}
