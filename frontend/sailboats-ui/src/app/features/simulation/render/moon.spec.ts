import {
  MOON_CYCLE_DAYS,
  daysToFullMoon,
  moonIllumination,
  moonPhase,
  moonPhaseLabel,
  moonPosition,
  moonlight,
  moonWaxing,
} from './moon';

describe('moon', () => {
  it('runs an 8-game-day cycle, deterministic per lake', () => {
    const a = moonPhase(0, 42);
    expect(moonPhase(MOON_CYCLE_DAYS * 24 * 60, 42)).toBeCloseTo(a, 9);
    expect(moonPhase(4 * 24 * 60, 42)).toBeCloseTo((a + 0.5) % 1, 9);
    expect(moonPhase(0, 43)).not.toBeCloseTo(a, 3);
    expect(Number.isFinite(moonPhase(Number.NaN, 1))).toBe(true);
  });

  it('is dark at new moon and fully lit at full moon', () => {
    expect(moonIllumination(0)).toBeCloseTo(0);
    expect(moonIllumination(0.5)).toBeCloseTo(1);
    expect(moonIllumination(0.25)).toBeCloseTo(0.5);
    expect(moonWaxing(0.2)).toBe(true);
    expect(moonWaxing(0.7)).toBe(false);
  });

  it('a full moon is up at night and down at noon, a new moon follows the sun', () => {
    expect(moonPosition(1, 0.5).elevation).toBeGreaterThan(0.5);
    expect(moonPosition(13, 0.5).elevation).toBeLessThan(0);
    expect(moonPosition(13, 0).elevation).toBeGreaterThan(0.5);
  });

  it('gives no light by day, below the horizon or at new moon, less under cloud', () => {
    expect(moonlight(0.5, 0.8, 0, 0)).toBe(0);
    expect(moonlight(0.5, -0.1, 0, 1)).toBe(0);
    expect(moonlight(0, 0.8, 0, 1)).toBeCloseTo(0);
    expect(moonlight(0.5, 0.8, 0.9, 1)).toBeLessThan(moonlight(0.5, 0.8, 0, 1));
  });

  it('names the phases and counts down to the full moon', () => {
    expect(moonPhaseLabel(0).name).toBe('nów');
    expect(moonPhaseLabel(0.5).name).toBe('pełnia');
    expect(moonPhaseLabel(0.25).name).toBe('pierwsza kwadra');
    expect(daysToFullMoon(0.25)).toBeCloseTo(2);
    expect(daysToFullMoon(0.5)).toBeCloseTo(0);
  });
});
