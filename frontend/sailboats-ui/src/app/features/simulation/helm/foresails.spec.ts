import { FORESAILS, bestForesail, foresailWindow, nextForesail, wardrobe } from './foresails';

describe('headsails', () => {
  it('gives the big boats a wardrobe and the small ones the jib alone', () => {
    expect(wardrobe('sloop')).toEqual(['jib', 'genoa', 'gennaker', 'spinnaker']);
    expect(wardrobe('trimaran')).toContain('code0');
    expect(wardrobe('omega')).toEqual(['jib']);
    expect(wardrobe(undefined)).toEqual(['jib']);
    expect(nextForesail(wardrobe('luxcat'), 'gennaker')).toBe('jib');
    expect(nextForesail(wardrobe('luxcat'), undefined)).toBe('genoa');
  });

  it('draws each sail inside its window of courses only (mirrors the server Foresail)', () => {
    expect(foresailWindow('code0', 90)).toBe(1);
    expect(foresailWindow('code0', 50)).toBeCloseTo(0.5, 9);
    expect(foresailWindow('gennaker', 178)).toBe(0);
    expect(foresailWindow('spinnaker', 180)).toBe(1);
    expect(foresailWindow('jib', 30)).toBe(1);
    // The extra drive the server allows: 1 + 0.4 x (drive - 1) = Foresail.maxTrim().
    expect(0.6 + 0.4 * FORESAILS.spinnaker.drive).toBeCloseTo(1.24, 9);
    expect(0.6 + 0.4 * FORESAILS.code0.drive).toBeCloseTo(1.12, 9);
  });

  it('picks the sail that draws hardest for the course, within the wind it takes', () => {
    const sails = wardrobe('schooner');
    expect(bestForesail(sails, 180, 10)).toBe('spinnaker');
    expect(bestForesail(sails, 80, 10)).toBe('code0');
    expect(bestForesail(sails, 80, 15)).toBe('genoa');
    expect(bestForesail(sails, 80, 25)).toBe('jib');
    expect(bestForesail(sails, 40, 10)).toBe('genoa');
  });
});
