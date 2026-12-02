import { BoatState } from '../../../store/simulation/simulation.models';
import {
  CLICK_MAX_MOVE_PX,
  CLICK_MAX_MS,
  TapDetector,
  boardingRefusal,
  carrierOf,
  crewMessage,
  crewPlaces,
  crewSeats,
  focusBoatId,
  reloadFactor,
} from './crew';

const boat = (boatId: string, extra: Partial<BoatState> = {}): BoatState => ({
  boatId,
  name: boatId.toUpperCase(),
  x: 10,
  y: 10,
  heading: 0,
  speed: 0,
  rudder: 0,
  sailTrim: 0,
  ...extra,
});

describe('crew: a click on a boat, not a camera drag', () => {
  it('takes a short, still press for a click', () => {
    const tap = new TapDetector();
    tap.down(100, 100, 0);
    tap.move(102, 101);
    expect(tap.up(103, 101, 150)).toBe(true);
  });

  it('takes a drag for a drag, even when it ends where it started', () => {
    const tap = new TapDetector();
    tap.down(100, 100, 0);
    tap.move(100 + CLICK_MAX_MOVE_PX + 20, 100);
    expect(tap.up(100, 100, 150)).toBe(false);
  });

  it('takes a long press for no click, and a release without a press for nothing', () => {
    const tap = new TapDetector();
    tap.down(5, 5, 1000);
    expect(tap.up(5, 5, 1000 + CLICK_MAX_MS + 1)).toBe(false);
    expect(tap.up(5, 5, 3000)).toBe(false);
  });
});

describe('crew: who can board what', () => {
  const me = boat('me', { vessel: 'jetski', y: 13 }); // hulls ~1.6 apart from a sloop at y 10
  const sloop = boat('cap', { vessel: 'sloop' });

  it('lets a slow boat alongside ask', () => {
    expect(boardingRefusal(me, sloop, false)).toBeNull();
  });

  it('says why not, in the order the server checks', () => {
    expect(boardingRefusal(me, sloop, true)).toBe('alreadyCrew');
    expect(boardingRefusal(me, { ...sloop, bot: true }, false)).toBe('bot');
    expect(boardingRefusal(me, boat('w', { vessel: 'windsurf', y: 12 }), false)).toBe('noPlaces');
    const full = [1, 2, 3].map((i) => ({ id: `c${i}`, name: `C${i}` }));
    expect(boardingRefusal(me, { ...sloop, crew: full }, false)).toBe('full');
    expect(boardingRefusal({ ...me, crew: [{ id: 'x', name: 'X' }] }, sloop, false)).toBe('hasCrew');
    expect(boardingRefusal(me, { ...sloop, sunk: true }, false)).toBe('notNow');
    expect(boardingRefusal({ ...me, vesselLockMs: 4000 }, sloop, false)).toBe('combat');
    expect(boardingRefusal({ ...me, y: 20 }, sloop, false)).toBe('far');
    expect(boardingRefusal({ ...me, speed: 2 }, sloop, false)).toBe('fast');
    // Both at 1.2 units/s, but crossing: too fast for each other.
    expect(boardingRefusal({ ...me, speed: 1.2, heading: 90 }, { ...sloop, speed: 1.2 }, false)).toBe('fast');
    expect(boardingRefusal({ ...me, speed: 1.2 }, { ...sloop, speed: 1.2 }, false)).toBeNull();
  });

  it('words every outcome in Polish', () => {
    for (const code of ['far', 'fast', 'full', 'noPlaces', 'bot', 'combat', 'declined', 'timeout', 'welcome', 'sunk']) {
      expect(crewMessage(code, 'Ala')).not.toBe('');
    }
    expect(crewMessage('far')).toBe('Podpłyń bliżej (do ok. 20 m)');
    expect(crewMessage('full')).toBe('Brak miejsc na pokładzie');
    expect(crewMessage('welcome', 'Ala')).toContain('Ala');
  });
});

describe('crew: places, seats, guns, the boat we ride', () => {
  it('gives the bigger boats places, and nothing to a class it does not know', () => {
    expect(['schooner', 'sloop', 'omega', 'jetski', 'windsurf', 'kite'].map(crewPlaces)).toEqual([5, 3, 2, 1, 0, 0]);
    expect(crewPlaces('iceboat')).toBe(0);
    expect(crewPlaces(undefined)).toBe(3); // a missing vessel is the sloop
  });

  it('seats as many crew as there are places', () => {
    for (const vessel of ['schooner', 'sloop', 'omega', 'jetski'] as const) {
      for (let n = 0; n <= crewPlaces(vessel) + 1; n++) {
        expect(crewSeats(vessel, n)).toHaveLength(Math.min(n, crewPlaces(vessel)));
      }
    }
    expect(crewSeats('kite', 2)).toEqual([]);
  });

  it('reloads a manned battery up to 30% faster', () => {
    expect([0, 1, 2, 3, 5].map((n) => Math.round(reloadFactor(n) * 100))).toEqual([100, 90, 80, 70, 70]);
  });

  it('follows the boat we ride, else our own', () => {
    const boats = [boat('cap', { crew: [{ id: 'me', name: 'Me' }] }), boat('other')];
    expect(carrierOf(boats, 'me')?.boatId).toBe('cap');
    expect(focusBoatId(boats, 'me')).toBe('cap');
    expect(focusBoatId(boats, 'other')).toBe('other');
    expect(carrierOf(boats, null)).toBeUndefined();
  });
});
