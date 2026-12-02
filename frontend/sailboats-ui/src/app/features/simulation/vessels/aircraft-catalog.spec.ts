import { VESSELS, VESSEL_ORDER, isAircraft, vesselForSeason, vesselOf, vesselsForSeason } from './vessel-catalog';

const AIRCRAFT = ['helicopter', 'floatplane', 'paraglider', 'paramotor', 'balloon'] as const;

describe('aircraft in the vessel catalogue', () => {
  it('lists the five aircraft with their Polish names, each its own kind', () => {
    expect(AIRCRAFT.every((id) => VESSEL_ORDER.includes(id))).toBe(true);
    expect(AIRCRAFT.map((id) => VESSELS[id].name)).toEqual(['Helikopter', 'Hydroplan', 'Paralotnia', 'Motoparalotnia', 'Balon']);
    for (const id of AIRCRAFT) {
      const v = VESSELS[id];
      expect(v.air).toBe(id);
      expect(isAircraft(v)).toBe(true);
      expect(vesselOf(id)).toBe(v);
      // Unarmed, no sails, no outboard, no crew.
      expect(v.gunsPerSide).toBe(0);
      expect(v.stats.firepower).toBe(0);
      expect(v.masts).toBe(0);
      expect(v.hasJib || v.engine || !!v.motor || !!v.crew).toBe(false);
      expect(v.span).toBeGreaterThan(v.beam);
      expect(v.description.length).toBeGreaterThan(60);
    }
    expect(isAircraft(VESSELS.sloop) || isAircraft(VESSELS.motoryacht) || isAircraft(null)).toBe(false);
  });

  it('sizes them like the server (5 m per unit): a 10 m rotor, an 11 m wing, a 17 m envelope', () => {
    expect(VESSELS.helicopter.span! * 5).toBeCloseTo(10, 6);
    expect(VESSELS.floatplane.span! * 5).toBeCloseTo(11, 6);
    expect(VESSELS.paraglider.span! * 5).toBeCloseTo(11, 6);
    expect(VESSELS.balloon.span! * 5).toBeCloseTo(17, 6);
    expect(VESSELS.floatplane.length * 5).toBeCloseTo(8.5, 6);
  });

  it('flies on open water only: on a frozen lake a pilot takes the two-person iceboat, as the server pairs them', () => {
    const summer = vesselsForSeason('summer').map((v) => v.id);
    const winter = vesselsForSeason('winter').map((v) => v.id);
    for (const id of AIRCRAFT) {
      expect(summer).toContain(id);
      expect(winter).not.toContain(id);
      expect(vesselForSeason(id, 'winter')).toBe('iceboat_duo');
      expect(vesselForSeason(id, 'summer')).toBe(id);
    }
  });
});
