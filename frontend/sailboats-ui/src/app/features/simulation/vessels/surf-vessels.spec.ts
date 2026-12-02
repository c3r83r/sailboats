import { VESSELS, isSurfer, vesselForSeason, vesselsForSeason } from './vessel-catalog';

describe('surf vessels', () => {
  it('are summer craft, paired with ice craft for the winter', () => {
    const summer = vesselsForSeason('summer').map((v) => v.id);
    expect(summer).toContain('surfing');
    expect(summer).toContain('foilsurfing');
    const winter = vesselsForSeason('winter').map((v) => v.id);
    expect(winter).not.toContain('surfing');
    expect(vesselForSeason('surfing', 'winter')).toBe('ice_windsurf');
    expect(vesselForSeason('foilsurfing', 'winter')).toBe('ice_kite');
    expect(vesselForSeason('ice_windsurf', 'summer')).toBe('windsurf');
  });

  it('are surfers, with Polish names, and unarmed', () => {
    expect(isSurfer(VESSELS.surfing)).toBe(true);
    expect(isSurfer(VESSELS.foilsurfing)).toBe(true);
    expect(isSurfer(VESSELS.jetski)).toBe(false);
    expect(VESSELS.surfing.name).toBe('Surfing');
    expect(VESSELS.foilsurfing.name).toBe('Foilsurfing');
    expect(VESSELS.surfing.gunsPerSide).toBe(0);
  });
});
