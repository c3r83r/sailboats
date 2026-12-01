import { outboardThrottleShort, outboardThrottleText, stepOutboardThrottle } from './outboard-helm';

describe('outboard lever', () => {
  /** Presses R (up) / V (down) in turn from `from`, returning the lever after each press. */
  const press = (from: number | undefined, keys: string): number[] => {
    const seen: number[] = [];
    let t = from;
    for (const key of keys) {
      t = stepOutboardThrottle(t, key === 'R');
      seen.push(t);
    }
    return seen;
  };

  it('V from neutral gives half astern, then full astern, and stops there', () => {
    expect(press(0, 'VVV')).toEqual([-0.5, -1, -1]);
  });

  it('R steps it back up through neutral to full ahead, and stops there', () => {
    expect(press(-1, 'RRRRR')).toEqual([-0.5, 0, 0.5, 1, 1]);
    expect(press(1, 'VVVV')).toEqual([0.5, 0, -0.5, -1]);
  });

  it('a fresh helm (no throttle yet) or a broken value counts as neutral', () => {
    expect(press(undefined, 'V')).toEqual([-0.5]);
    expect(press(undefined, 'R')).toEqual([0.5]);
    expect(press(Number.NaN, 'V')).toEqual([-0.5]);
    expect(press(5, 'V')).toEqual([0.5]); // clamped to full ahead first
  });

  it('from between two notches goes to the next one that way, and never gives a negative zero', () => {
    expect(stepOutboardThrottle(0.3, false)).toBe(0);
    expect(stepOutboardThrottle(0.3, true)).toBe(0.5);
    expect(stepOutboardThrottle(-0.7, true)).toBe(-0.5);
    expect(stepOutboardThrottle(-0.7, false)).toBe(-1);
    expect(Object.is(stepOutboardThrottle(-0.5, true), 0)).toBe(true);
    expect(Object.is(stepOutboardThrottle(0.5, false), 0)).toBe(true);
  });

  it('names the lever positions: WSTECZ astern, as on the jet ski', () => {
    expect([-1, -0.5, 0, 0.5, 1].map(outboardThrottleText)).toEqual(['CAŁA WSTECZ', 'PÓŁ WSTECZ', 'LUZ', 'PÓŁ NAPRZÓD', 'CAŁA NAPRZÓD']);
    expect([-1, -0.5, 0, 0.5, 1].map(outboardThrottleShort)).toEqual(['WSTECZ', 'WSTECZ', 'LUZ', 'PÓŁ', 'CAŁA']);
    expect(outboardThrottleText(Number.NaN)).toBe('LUZ');
    expect(outboardThrottleShort(Number.NaN)).toBe('LUZ');
  });
});
