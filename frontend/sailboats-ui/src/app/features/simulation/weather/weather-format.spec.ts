import { beaufort, clock, displayKnots, settingsLabel, windFromName } from './weather-format';

describe('weather format', () => {
  it('maps knots to the Beaufort scale', () => {
    expect(beaufort(0)).toBe(0);
    expect(beaufort(10)).toBe(3);
    expect(beaufort(15)).toBe(4);
    expect(beaufort(displayKnots(14.5))).toBe(8); // a game "gale" is a real 8 B gale (podręcznik s. 145)
    expect(beaufort(70)).toBe(12);
  });

  it('names where the wind comes from', () => {
    // Simulation heading 90 = blowing down the screen (south), i.e. FROM the north.
    expect(windFromName(90)).toBe('N');
    expect(windFromName(270)).toBe('S');
    expect(windFromName(0)).toBe('W'); // blowing east, from the west
    expect(windFromName(180)).toBe('E');
  });

  it('formats the game clock', () => {
    expect(clock(9.5)).toBe('09:30');
    expect(clock(25.25)).toBe('01:15');
  });

  it('describes lake weather settings', () => {
    expect(settingsLabel({ mode: 'fixed', regime: 'thunderstorm' })).toContain('burza');
    expect(settingsLabel({ mode: 'dynamic', pace: 'very_dynamic' })).toContain('bardzo dynamiczna');
    expect(settingsLabel(undefined)).toBe('');
  });
});
