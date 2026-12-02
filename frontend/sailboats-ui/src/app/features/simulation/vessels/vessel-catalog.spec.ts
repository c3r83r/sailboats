import { VESSELS, VESSEL_ORDER, hullFlying, isMultihull, vesselOf } from './vessel-catalog';

describe('vessel catalogue', () => {
  it('lists every class once, in the picker order, the new ones last', () => {
    expect([...VESSEL_ORDER].sort()).toEqual(Object.keys(VESSELS).sort());
    // Summer craft first (the multihulls and the motor yacht last of them), then the ice craft.
    expect(VESSEL_ORDER.filter((id) => !VESSELS[id].ice).slice(-4)).toEqual(['catamaran', 'luxcat', 'trimaran', 'motoryacht']);
    expect(VESSEL_ORDER.findIndex((id) => VESSELS[id].ice)).toBe(VESSEL_ORDER.filter((id) => !VESSELS[id].ice).length);
    for (const id of VESSEL_ORDER) {
      expect(VESSELS[id].id).toBe(id);
      expect(vesselOf(id)).toBe(VESSELS[id]);
    }
  });

  it('mirrors the server: sizes (5 m per unit), no-go angles, capsize and engines', () => {
    const { catamaran, luxcat, trimaran, motoryacht } = VESSELS;
    // 5.2 m beach cat, 15 m cruising cat, 32 x 23 m trimaran, 19 m motor yacht.
    expect(catamaran.length * 5).toBeCloseTo(5.25, 2);
    expect(luxcat.length * 5).toBe(15);
    expect([trimaran.length * 5, trimaran.beam * 5]).toEqual([32, 23]);
    expect(motoryacht.length * 5).toBe(19);
    expect([catamaran.noGoDeg, luxcat.noGoDeg, trimaran.noGoDeg]).toEqual([35, 40, 38]);
    expect([catamaran.capsizeDeg, luxcat.capsizeDeg, trimaran.capsizeDeg]).toEqual([30, undefined, 16]);
    expect(catamaran.engine).toBe(false);
    expect(luxcat.inboard && trimaran.inboard).toBe(true);
    expect(motoryacht.motor).toBe(true);
    expect(VESSEL_ORDER.slice(-4).every((id) => VESSELS[id].gunsPerSide === 0)).toBe(true);
  });

  it('knows the multihulls and when their windward hull is up', () => {
    expect(['catamaran', 'luxcat', 'trimaran'].every((id) => isMultihull(vesselOf(id)))).toBe(true);
    expect(isMultihull(VESSELS.sloop) || isMultihull(VESSELS.motoryacht)).toBe(false);
    expect(hullFlying(VESSELS.catamaran, 3)).toBe(false);
    expect(hullFlying(VESSELS.catamaran, -9)).toBe(true);
    expect(hullFlying(VESSELS.trimaran, 3)).toBe(true);
    // The cruising cat lifts one only when hard pressed; a monohull never, whatever the heel.
    expect(hullFlying(VESSELS.luxcat, 3)).toBe(false);
    expect(hullFlying(VESSELS.luxcat, 6)).toBe(true);
    expect(hullFlying(VESSELS.omega, 40)).toBe(false);
    expect(hullFlying(VESSELS.catamaran, Number.NaN)).toBe(false);
  });
});
