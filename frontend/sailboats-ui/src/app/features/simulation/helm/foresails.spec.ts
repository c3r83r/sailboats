import { FORESAILS, HEADSAIL_KEYS, foresailWindow, headsailKeysHint, wardrobe } from './foresails';

describe('headsails', () => {
  it('gives the big boats a wardrobe and the small ones the jib alone', () => {
    expect(wardrobe('sloop')).toEqual(['jib', 'genoa', 'gennaker', 'spinnaker']);
    expect(wardrobe('trimaran')).toContain('code0');
    expect(wardrobe('omega')).toEqual(['jib']);
    expect(wardrobe(undefined)).toEqual(['jib']);
  });

  it('puts each big sail on its own F+digit and lists the ones a boat carries', () => {
    expect(HEADSAIL_KEYS).toEqual({ '1': 'genoa', '2': 'code0', '3': 'gennaker', '4': 'spinnaker' });
    expect(headsailKeysHint('sloop')).toBe('F+1 genua · F+3 gennaker · F+4 spinaker');
    expect(headsailKeysHint('trimaran')).toBe('F+2 code zero · F+3 gennaker');
    expect(headsailKeysHint('omega')).toBe('');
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
});
