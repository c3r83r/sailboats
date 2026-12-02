import { VesselClass } from '../../../store/simulation/simulation.models';
import { VESSELS, VESSEL_ORDER, foilLift, isFoil, vesselForSeason, vesselOf, vesselsForSeason } from './vessel-catalog';

const FOILS: VesselClass[] = ['windfoil', 'kitefoil', 'wingfoil', 'moth', 'foilcat', 'foiltri'];

describe('foiling craft in the vessel catalogue', () => {
  it('lists the six foils with their Polish names, summer craft with a foil each', () => {
    expect(FOILS.every((id) => VESSEL_ORDER.includes(id))).toBe(true);
    expect(FOILS.map((id) => VESSELS[id].name)).toEqual([
      'Windsurfing z foilem',
      'Kitesurfing z foilem',
      'Wingfoil',
      'Moth',
      'Katamaran z foilem',
      'Trimaran z foilem',
    ]);
    for (const id of FOILS) {
      const v = vesselOf(id);
      expect(isFoil(v)).toBe(true);
      expect(v.ice).toBeFalsy();
      expect(v.gunsPerSide).toBe(0);
      expect(v.foil!.touchdown).toBeLessThan(v.foil!.takeoff);
      expect(v.foil!.breachM).toBeGreaterThan(v.foil!.rideHeightM);
    }
    expect(VESSEL_ORDER.filter((id) => isFoil(VESSELS[id]))).toEqual(FOILS);
    expect(isFoil(VESSELS.windsurf) || isFoil(VESSELS.trimaran) || isFoil(VESSELS.helicopter)).toBe(false);
    expect(vesselsForSeason('summer').filter(isFoil).map((v) => v.id)).toEqual(FOILS);
    expect(vesselsForSeason('winter').some(isFoil)).toBe(false);
  });

  it('mirrors the server (Foils, VesselClass): take-off speeds, ride heights, sizes, the Moth with two sails', () => {
    const { windfoil, kitefoil, wingfoil, moth, foilcat, foiltri } = VESSELS;
    expect(windfoil.foil).toEqual({ takeoff: 1.1, touchdown: 0.8, rideHeightM: 0.6, breachM: 0.95, clearanceM: 0.6 });
    // Pumped in rhythm (Foils.Pump: beat, band): the bigger the craft, the slower; the Ultim is far too big.
    expect([wingfoil, kitefoil, windfoil, moth, foilcat].map((v) => v.pump)).toEqual([
      { beat: 0.6, band: 0.15 },
      { beat: 0.65, band: 0.16 },
      { beat: 0.75, band: 0.19 },
      { beat: 1.0, band: 0.25 },
      { beat: 1.4, band: 0.35 },
    ]);
    expect(foiltri.pump).toBeUndefined();
    // The foil surfboard pumps its own way (Surfing.PUMP_BEST, PUMP_BAND).
    expect(VESSELS.foilsurfing.pump).toEqual({ beat: 0.8, band: 0.35 });
    expect(VESSELS.surfing.pump).toBeUndefined();
    // The boards ride ~0.5-1 m up, the Moth a metre, the big boats more.
    for (const board of [windfoil, kitefoil, wingfoil]) {
      expect(board.foil!.rideHeightM).toBeGreaterThanOrEqual(0.5);
      expect(board.foil!.rideHeightM).toBeLessThanOrEqual(1);
    }
    expect(moth.foil!.rideHeightM).toBe(1);
    expect(foilcat.foil!.rideHeightM).toBeGreaterThan(1);
    expect(foiltri.foil!.rideHeightM).toBeGreaterThan(foilcat.foil!.rideHeightM);
    expect(moth.hasJib && moth.masts === 1 && moth.capsizeDeg === 40).toBe(true);
    expect(moth.length * 5).toBeCloseTo(3.4, 6);
    expect(moth.beam * 5).toBeCloseTo(2.25, 6);
    // The foiling cat and Ultim are their siblings' hulls.
    expect([foilcat.length, foilcat.beam, foilcat.hulls]).toEqual([VESSELS.catamaran.length, VESSELS.catamaran.beam, 2]);
    expect([foiltri.length, foiltri.beam, foiltri.hulls]).toEqual([VESSELS.trimaran.length, VESSELS.trimaran.beam, 3]);
    expect(foiltri.inboard && foiltri.engine).toBe(true);
    expect([windfoil.noGoDeg, kitefoil.noGoDeg, wingfoil.noGoDeg, moth.noGoDeg, foilcat.noGoDeg, foiltri.noGoDeg]).toEqual([36, 30, 40, 34, 33, 36]);
    // The kitefoil's kite flies from 8 kn (server 3.2 game knots).
    expect(kitefoil.minWindKnots).toBe(8);
  });

  it('pairs them with ice craft as the server does (VesselClass.forSeason)', () => {
    expect(FOILS.map((id) => vesselForSeason(id, 'winter'))).toEqual(['ice_windsurf', 'ice_kite', 'ice_windsurf', 'iceboat_dn', 'iceboat_duo', 'iceboat_classic']);
    for (const id of FOILS) {
      expect(vesselForSeason(id, 'summer')).toBe(id);
    }
  });

  it('tells how much of the weight the foil carries: the square of the speed, 1 at the take-off', () => {
    const moth = VESSELS.moth;
    expect(foilLift(moth, 0)).toBe(0);
    expect(foilLift(moth, moth.foil!.takeoff)).toBeCloseTo(1, 6);
    expect(foilLift(moth, moth.foil!.takeoff / 2)).toBeCloseTo(0.25, 6);
    expect(foilLift(moth, NaN)).toBe(0);
    expect(foilLift(VESSELS.sloop, 3)).toBe(0);
  });
});
