import {
  COMPASS_BUOY_RANGE,
  COMPASS_FAR_RANGE,
  COMPASS_HARBOURS,
  COMPASS_HARBOUR_MIN,
  COMPASS_NEAR_RANGE,
  compassFade,
  compassHarbours,
} from './compass-overlay';

describe('compass on big lakes', () => {
  it('leaves every boat of a lake up to LARGE (diagonal ~322 units) as it was', () => {
    expect(Math.hypot(280, 157.5)).toBeLessThan(COMPASS_NEAR_RANGE);
    for (const d of [0, 10, 150, 322]) {
      expect(compassFade(d)).toEqual({ alpha: 1, size: 1 });
    }
  });

  it('fades and shrinks far boats on a mega / giga lake, never to nothing', () => {
    const near = compassFade(COMPASS_NEAR_RANGE + 100);
    const far = compassFade(COMPASS_FAR_RANGE);
    const farther = compassFade(2900); // across a GIGA lake
    expect(near.alpha).toBeLessThan(1);
    expect(far.alpha).toBeLessThan(near.alpha);
    expect(farther).toEqual(far);
    expect(far.alpha).toBeGreaterThan(0.2);
    expect(far.size).toBeGreaterThan(0.5);
    expect(far.size).toBeLessThan(1);
    expect(COMPASS_BUOY_RANGE).toBeGreaterThan(COMPASS_NEAR_RANGE);
  });

  it('points to the nearest harbours beyond the one the player is at', () => {
    const ports = [
      { id: 'here', x: 1010, y: 500 },
      { id: 'a', x: 1200, y: 500 },
      { id: 'b', x: 700, y: 500 },
      { id: 'c', x: 2400, y: 1300 },
      { id: 'd', x: 1000, y: 900 },
    ];
    const marked = compassHarbours(ports, 1000, 500);
    expect(marked.map((p) => p.id)).toEqual(['a', 'b', 'd']);
    expect(marked).toHaveLength(COMPASS_HARBOURS);
    expect(Math.hypot(1010 - 1000, 0)).toBeLessThan(COMPASS_HARBOUR_MIN); // the harbour you are in is not marked
    expect(compassHarbours([], 0, 0)).toEqual([]);
  });
});
