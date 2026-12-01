import { Mark } from '../../../store/simulation/simulation.models';
import { SimulationActions } from '../../../store/simulation/simulation.actions';
import { gameKey } from '../helm/game-keys';
import { markCommand, markKeyAction } from './mark-keys';
import { MARK_REMOVE_RADIUS, isOwnMark, markLabel, markNumeral, nearestOwnMark, romanNumeral, visibleMarks } from './player-marks';

const ME = 'user-1';

const mark = (id: string, x: number, y: number, shared = false, ownerId = ME, number = 1): Mark => ({
  id,
  ownerId,
  ownerName: ownerId === ME ? 'Ala' : 'Ola',
  x,
  y,
  number,
  shared,
});

describe('player marks: names and labels', () => {
  it('numbers shared marks in Roman numerals', () => {
    expect([1, 2, 3].map(romanNumeral)).toEqual(['I', 'II', 'III']);
    expect(romanNumeral(4)).toBe('IV');
    expect(romanNumeral(9)).toBe('IX');
    expect(romanNumeral(14)).toBe('XIV');
    expect(romanNumeral(0)).toBe('0');
    expect(romanNumeral(2.5)).toBe('2.5');
  });

  it('labels a shared mark with its numeral and who placed it, a private one with its number', () => {
    expect(markLabel(mark('a', 0, 0, true, ME, 2))).toBe('II · Ala');
    expect(markLabel(mark('b', 0, 0, true, 'user-2', 3))).toBe('III · Ola');
    expect(markLabel({ ...mark('c', 0, 0, true), ownerName: '  ' })).toBe('I');
    expect(markLabel(mark('d', 0, 0, false, ME, 10))).toBe('10');
    expect(markNumeral(mark('e', 0, 0, false, ME, 3))).toBe('3');
  });

  it('shows the shared marks first and the private ones on top', () => {
    const shared = [mark('s', 0, 0, true)];
    const mine = [mark('p', 0, 0)];
    expect(visibleMarks(shared, mine).map((m) => m.id)).toEqual(['s', 'p']);
  });
});

describe('player marks: which one N removes', () => {
  const marks = [
    mark('far', 10, 10),
    mark('near', 1.5, 0),
    mark('nearer-but-not-mine', 0.5, 0, true, 'user-2'),
    mark('my-shared', 2, 1, true),
  ];

  it('picks our own nearest mark, private or shared, never someone else\'s', () => {
    expect(nearestOwnMark(marks, ME, 0, 0)?.id).toBe('near');
    expect(nearestOwnMark(marks, ME, 2.1, 1.1)?.id).toBe('my-shared');
    expect(isOwnMark(marks[2], ME)).toBe(false);
  });

  it('reaches about 15 m (3 units) and no further', () => {
    expect(nearestOwnMark([mark('m', MARK_REMOVE_RADIUS - 0.01, 0)], ME, 0, 0)?.id).toBe('m');
    expect(nearestOwnMark([mark('m', MARK_REMOVE_RADIUS + 0.01, 0)], ME, 0, 0)).toBeNull();
    expect(nearestOwnMark(marks, ME, Number.NaN, 0)).toBeNull();
    expect(nearestOwnMark(marks, null, 0, 0)).toBeNull();
  });
});

describe('mark keys', () => {
  const press = (code: string, shift = false) => markKeyAction(gameKey({ code, key: code.slice(3).toLowerCase() }), shift);

  it('maps B / Shift+B / N / Shift+N and nothing else', () => {
    expect(press('KeyB')).toEqual({ kind: 'place', shared: false });
    expect(press('KeyB', true)).toEqual({ kind: 'place', shared: true });
    expect(press('KeyN')).toEqual({ kind: 'removeNearest' });
    expect(press('KeyN', true)).toEqual({ kind: 'clearPrivate' });
    for (const code of ['KeyG', 'KeyF', 'KeyK', 'KeyM', 'KeyV']) {
      expect(press(code)).toBeNull();
      expect(press(code, true)).toBeNull();
    }
  });

  it('turns them into the store actions that reach the server', () => {
    const marks = [mark('mine', 1, 1), mark('theirs', 0.2, 0.2, true, 'user-2')];
    expect(markCommand({ kind: 'place', shared: false }, marks, ME, 0, 0)).toEqual(SimulationActions.placeMark({ shared: false }));
    expect(markCommand({ kind: 'place', shared: true }, marks, ME, 0, 0)).toEqual(SimulationActions.placeMark({ shared: true }));
    expect(markCommand({ kind: 'removeNearest' }, marks, ME, 0, 0)).toEqual(SimulationActions.removeMark({ id: 'mine' }));
    expect(markCommand({ kind: 'removeNearest' }, marks, ME, 20, 20)).toBeNull();
    expect(markCommand({ kind: 'clearPrivate' }, marks, ME, 0, 0)).toEqual(SimulationActions.clearMarks({ shared: false }));
  });
});
