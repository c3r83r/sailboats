// Keyboard: what the mark keys do. Pure functions (the game shell dispatches
// the action they return).

import { Action } from '@ngrx/store';
import { SimulationActions } from '../../../store/simulation/simulation.actions';
import { Mark } from '../../../store/simulation/simulation.models';
import { MARK_REMOVE_RADIUS, nearestOwnMark } from './player-marks';

/** What a mark key asks for (keys named by `gameKey`). */
export type MarkKeyAction =
  | { kind: 'place'; shared: boolean }
  | { kind: 'removeNearest' }
  | { kind: 'clearPrivate' };

/**
 * B drops a private mark over the side of the boat, Shift+B a shared one;
 * N removes our own mark nearest to the boat, Shift+N all our private marks.
 * Null for any other key.
 */
export function markKeyAction(key: string, shift: boolean): MarkKeyAction | null {
  switch (key) {
    case 'b':
      return { kind: 'place', shared: shift };
    case 'n':
      return shift ? { kind: 'clearPrivate' } : { kind: 'removeNearest' };
    default:
      return null;
  }
}

/**
 * The store action for a mark key, or null when there is nothing to do (N
 * with none of our marks within {@link MARK_REMOVE_RADIUS} of the boat).
 * `marks` are the ones the player sees (everyone's shared ones and their own
 * private ones); (x, y) is where the boat is.
 */
export function markCommand(
  action: MarkKeyAction,
  marks: readonly Mark[],
  playerBoatId: string | null,
  x: number,
  y: number,
): Action | null {
  switch (action.kind) {
    case 'place':
      return SimulationActions.placeMark({ shared: action.shared }); // no spot: over the side
    case 'removeNearest': {
      const mark = nearestOwnMark(marks, playerBoatId, x, y, MARK_REMOVE_RADIUS);
      return mark ? SimulationActions.removeMark({ id: mark.id }) : null;
    }
    case 'clearPrivate':
      return SimulationActions.clearMarks({ shared: false });
  }
}
