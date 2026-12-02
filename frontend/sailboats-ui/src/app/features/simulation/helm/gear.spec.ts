import {
  CAMBER_FROM,
  KITE_AREAS,
  LEI_KITES,
  SAIL_AREAS,
  defaultGearIdx,
  gearArea,
  gearFit,
  gearHint,
  gearLabel,
  isFoilKite,
  stepGear,
} from './gear';

describe('gear sizes', () => {
  it('picks a foil kite in light air, a mid inflatable in moderate wind, a small one in a blow', () => {
    expect(isFoilKite('kite', defaultGearIdx('kite', 8))).toBe(true);
    expect(gearArea('kite', defaultGearIdx('kite', 8))).toBeGreaterThanOrEqual(21);
    const moderate = defaultGearIdx('kite', 16);
    expect(moderate).toBeLessThan(LEI_KITES);
    expect(gearArea('kite', moderate)).toBeGreaterThanOrEqual(9);
    expect(gearArea('kite', moderate)).toBeLessThanOrEqual(12);
    expect(gearArea('kite', defaultGearIdx('kite', 30))).toBeLessThanOrEqual(4);
  });

  it('picks sails from 11 m2 down to 2.5 m2 as the wind rises', () => {
    expect(gearArea('windsurf', defaultGearIdx('windsurf', 8))).toBe(11);
    expect(gearArea('windsurf', defaultGearIdx('windsurf', 30))).toBeLessThanOrEqual(3);
  });

  it('labels kites, foil kites and cambered sails', () => {
    expect(gearLabel('kite', 8)).toBe('Latawiec 12 m²');
    expect(gearLabel('kite', 13)).toBe('Komorowy 18 m²');
    expect(gearLabel('windsurf', 7)).toBe('Żagiel 6,4 m²');
    expect(gearLabel('windsurf', 11)).toBe('Żagiel 9,5 m² (kamber)');
    expect(SAIL_AREAS.filter((a) => a >= CAMBER_FROM).length).toBe(4);
    expect(KITE_AREAS.length).toBe(16);
  });

  it('steps within the range only', () => {
    expect(stepGear('kite', 0, -1)).toBeNull();
    expect(stepGear('kite', 0, 1)).toBe(1);
    expect(stepGear('windsurf', 12, 1)).toBeNull();
  });

  it('says nothing about the default and warns about a clearly wrong size', () => {
    expect(gearFit('kite', defaultGearIdx('kite', 20), 20)).toBe(0);
    expect(gearHint('kite', defaultGearIdx('kite', 20), 20)).toBe('');
    expect(gearFit('kite', 11, 28)).toBe(1);
    expect(gearHint('kite', 11, 28)).toContain('Za duży');
    expect(gearFit('windsurf', 0, 9)).toBe(-1);
    expect(gearHint('windsurf', 0, 9)).toContain('Za mały');
  });
});
