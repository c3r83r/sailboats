import { SurfSpot } from '../../../store/simulation/simulation.models';
import { SPOT_BOOST, SPOT_REACH, SPOT_RIM_DEPTH, SPOT_TOP_DEPTH, SpotEffect, reefShare, spotEffect, spotKindName } from './surf-spots';

const SPOTS: SurfSpot[] = [{ id: 'surf-1', name: 'Rafa', kind: 'reef', x: 100, y: 50, radius: 10 }];
const fx = (): SpotEffect => ({ boost: 1, boostX: 0, boostY: 0, reefDepth: Infinity });

describe('surf spots', () => {
  it('leave the sea unchanged away from a spot', () => {
    const e = spotEffect(SPOTS, 100 + 10 * SPOT_REACH + 1, 50, fx());
    expect(e.boost).toBe(1);
    expect(e.reefDepth).toBe(Infinity);
    expect(e.boostX).toBe(0);
  });

  it('boost the swell over the reef and shoal it from the rim to a shallow top', () => {
    const top = spotEffect(SPOTS, 100, 50, fx());
    expect(top.boost).toBeCloseTo(1 + SPOT_BOOST, 6);
    expect(top.reefDepth).toBeCloseTo(SPOT_TOP_DEPTH, 6);
    const rim = spotEffect(SPOTS, 100 + 9.99, 50, fx());
    expect(rim.reefDepth).toBeGreaterThan(SPOT_RIM_DEPTH * 0.95);
    const outside = spotEffect(SPOTS, 100 + 13, 50, fx());
    expect(outside.reefDepth).toBe(Infinity);
    expect(outside.boost).toBeGreaterThan(1);
    expect(outside.boost).toBeLessThan(1 + SPOT_BOOST);
    // The boost falls off outward: its gradient points back at the spot.
    expect(outside.boostX).toBeLessThan(0);
  });

  it('tints the bank and names the kind', () => {
    expect(reefShare(SPOTS, 100, 50)).toBe(1);
    expect(reefShare(SPOTS, 140, 50)).toBe(0);
    expect(spotKindName('reef')).toBe('rafa');
    expect(spotKindName('point')).toBe('cypel');
    expect(spotKindName('beach')).toBe('plaża');
  });
});
