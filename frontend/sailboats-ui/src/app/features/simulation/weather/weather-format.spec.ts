import {
  CLEAR_SKY_LABEL,
  beaufort,
  clock,
  daysText,
  displayKnots,
  moonPhaseText,
  pressureTendency,
  settingsLabel,
  skyLabels,
  windFromName,
} from './weather-format';

describe('weather format', () => {
  it('maps knots to the Beaufort scale', () => {
    expect(beaufort(0)).toBe(0);
    expect(beaufort(10)).toBe(3);
    expect(beaufort(15)).toBe(4);
    expect(beaufort(displayKnots(14.5))).toBe(8); // a game "gale" is a real 8 B gale (podręcznik s. 145)
    expect(beaufort(displayKnots(26))).toBe(12); // ... and a game hurricane a real hurricane (65 kn)
    expect(beaufort(70)).toBe(12);
  });

  it('names where the wind comes from', () => {
    // Simulation heading 90 = blowing down the screen (south), i.e. FROM the north.
    expect(windFromName(90)).toBe('N');
    expect(windFromName(270)).toBe('S');
    expect(windFromName(0)).toBe('W'); // blowing east, from the west
    expect(windFromName(180)).toBe('E');
  });

  it('reads the barometer tendency on the game scale', () => {
    // An ordinary change of weather (fair -> breezy, ~-6 hPa per game hour) is a plain fall ...
    expect(pressureTendency(-1.5)).toBe('steady');
    expect(pressureTendency(-4.9)).toBe('steady');
    expect(pressureTendency(-6)).toBe('fall');
    // ... while a front ahead of a gale (-16..-27) reads as a fast fall.
    expect(pressureTendency(-12)).toBe('fast_fall');
    expect(pressureTendency(-22)).toBe('fast_fall');
    expect(pressureTendency(5)).toBe('rise');
    expect(pressureTendency(15)).toBe('fast_rise');
    expect(pressureTendency(NaN)).toBe('steady');
  });

  it('formats the game clock', () => {
    expect(clock(9.5)).toBe('09:30');
    expect(clock(25.25)).toBe('01:15');
  });

  it('describes lake weather settings', () => {
    expect(settingsLabel({ mode: 'fixed', regime: 'thunderstorm' })).toContain('burza');
    expect(settingsLabel({ mode: 'fixed', regime: 'hurricane' })).toBe('🌀 stała: huragan');
    expect(settingsLabel({ mode: 'dynamic', pace: 'very_dynamic' })).toBe('🔄 zmienna (bardzo dynamiczna)');
    // Changing weather that starts from a chosen regime.
    expect(settingsLabel({ mode: 'dynamic', pace: 'slow', regime: 'hurricane' })).toBe('🔄 zmienna (powolna), od: 🌀 huragan');
    // An unknown regime (a newer server) is left out rather than shown as "undefined".
    expect(settingsLabel({ mode: 'dynamic', pace: 'dynamic', regime: 'tornado' as never })).toBe('🔄 zmienna (dynamiczna)');
    expect(settingsLabel(undefined)).toBe('');
  });

  it('describes the moon phase with a countdown to the full moon', () => {
    expect(moonPhaseText(0.32)).toBe('🌔 przybywający garb · pełnia za 1,5 dnia');
    expect(moonPhaseText(0.5)).toBe('🌕 pełnia');
    expect(moonPhaseText(0.47)).toBe('🌕 pełnia');
    expect(moonPhaseText(0)).toBe('🌑 nów · pełnia za 4 dni');
    expect(moonPhaseText(0.75)).toBe('🌗 ostatnia kwadra · pełnia za 6 dni');
    expect(moonPhaseText(0.375)).toBe('🌔 przybywający garb · pełnia za 1 dzień');
  });

  it('counts days in Polish, to half a day', () => {
    expect(daysText(1)).toBe('1 dzień');
    expect(daysText(3)).toBe('3 dni');
    expect(daysText(1.5)).toBe('1,5 dnia');
    expect(daysText(0.3)).toBe('0,5 dnia');
    expect(daysText(7.9)).toBe('8 dni');
  });

  it('names the clouds in the sky, the most telling first, as the server lists them', () => {
    expect(skyLabels({ sky: ['cumulus'] })).toEqual(['Cumulusy — chmury dobrej pogody']);
    expect(skyLabels({ sky: ['altostratus', 'cirrostratus', 'cumulus'] })).toEqual([
      'Altostratus — ciepły front blisko, wkrótce opady',
      'Cirrostratus (halo) — ciepły front coraz bliżej',
    ]);
    expect(skyLabels({ sky: ['cirrus'] })[0]).toBe('Cirrusy — może zbliżać się ciepły front');
    expect(skyLabels({ sky: ['cumulonimbus', 'congestus'] })[0]).toBe('Cumulonimbus — burza, szkwały');
    // A clear sky is said so; an older server that does not name clouds gets no line at all.
    expect(skyLabels({ sky: [] })).toEqual([CLEAR_SKY_LABEL]);
    expect(skyLabels({})).toEqual([]);
    expect(skyLabels(null)).toEqual([]);
  });
});
