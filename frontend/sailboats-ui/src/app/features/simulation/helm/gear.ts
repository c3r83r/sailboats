/**
 * Kite and windsurf-sail sizes (mirror of the server's Gear table, index for
 * index): a rig type has them, so any kite- or windsurf-rigged craft gets them.
 * Inflatable (LEI) kites 3-17 m2 then the ram-air foil kites (komorowe);
 * sails 2.5-11 m2, cambered from 7.8 m2 up.
 */
export type GearRig = 'kite' | 'windsurf';

export const KITE_AREAS = [3, 4, 5, 6, 7, 8, 9, 10, 12, 14, 15, 17, 15, 18, 21, 25];
export const LEI_KITES = 12;
export const SAIL_AREAS = [2.5, 3.0, 3.7, 4.2, 4.7, 5.3, 5.8, 6.4, 7.0, 7.8, 8.6, 9.5, 11];
export const CAMBER_FROM = 7.8;
export const REF_KITE = 9;
export const REF_SAIL = 5.8;
/** Below this wind (kn) the kiter flies a foil kite. */
export const FOIL_KITE_BELOW_KNOTS = 13;
/** Speed (world units/s) under which the rider may swap. */
export const GEAR_STOPPED_SPEED = 0.3;

export function gearCount(rig: GearRig): number {
  return rig === 'kite' ? KITE_AREAS.length : SAIL_AREAS.length;
}

export function gearArea(rig: GearRig, idx: number): number {
  const table = rig === 'kite' ? KITE_AREAS : SAIL_AREAS;
  return table[Math.max(0, Math.min(table.length - 1, idx))];
}

export function isFoilKite(rig: GearRig, idx: number): boolean {
  return rig === 'kite' && idx >= LEI_KITES;
}

export function isCambered(rig: GearRig, area: number): boolean {
  return rig === 'windsurf' && area >= CAMBER_FROM;
}

/** Area against the reference rig (1 = the kite / sail the physics is tuned to). */
export function gearRatio(rig: GearRig, area: number): number {
  return area / (rig === 'kite' ? REF_KITE : REF_SAIL);
}

/** The size a rider would pick for this wind (same rule as the server). */
export function defaultGearIdx(rig: GearRig, knots: number): number {
  const wind = Math.max(3, knots);
  const ideal = (rig === 'kite' ? REF_KITE : REF_SAIL) * Math.pow(17 / wind, 2);
  const table = rig === 'kite' ? KITE_AREAS : SAIL_AREAS;
  let from = 0;
  let to = table.length;
  if (rig === 'kite') {
    const foil = wind < FOIL_KITE_BELOW_KNOTS;
    from = foil ? LEI_KITES : 0;
    to = foil ? table.length : LEI_KITES;
  }
  let best = from;
  for (let i = from; i < to; i++) {
    if (Math.abs(table[i] - ideal) < Math.abs(table[best] - ideal)) {
      best = i;
    }
  }
  return best;
}

/** "Latawiec 12 m²", "Komorowy 18 m²", "Żagiel 6,4 m²", "Żagiel 9,5 m² (kamber)". */
export function gearLabel(rig: GearRig, idx: number): string {
  const area = gearArea(rig, idx);
  const text = `${String(area).replace('.', ',')} m²`;
  if (rig === 'kite') {
    return `${isFoilKite(rig, idx) ? 'Komorowy' : 'Latawiec'} ${text}`;
  }
  return `Żagiel ${text}${isCambered(rig, area) ? ' (kamber)' : ''}`;
}

/** Next size with the smaller / bigger key (-1 / +1), or null at the end of the range. */
export function stepGear(rig: GearRig, idx: number, dir: -1 | 1): number | null {
  const next = idx + dir;
  return next < 0 || next >= gearCount(rig) ? null : next;
}

/** -1 = too small for this wind, 0 = fine, +1 = too big (kites: the power ~ area x wind squared). */
export function gearFit(rig: GearRig, idx: number, knots: number): -1 | 0 | 1 {
  const ref = rig === 'kite' ? REF_KITE : REF_SAIL;
  const ideal = ref * Math.pow(17 / Math.max(3, knots), 2);
  const ratio = gearArea(rig, idx) / ideal;
  return ratio > 1.45 ? 1 : ratio < 0.68 ? -1 : 0;
}

/** The deck hint on the chosen size, or '' when it suits the wind. */
export function gearHint(rig: GearRig, idx: number, knots: number): string {
  const fit = gearFit(rig, idx, knots);
  const what = rig === 'kite' ? 'latawiec' : 'żagiel';
  if (fit > 0) {
    return `Za duży ${what} na ${Math.floor(knots)} kn — szkwał go nie utrzyma. Wróć na brzeg / zatrzymaj się i zmień na mniejszy (klawisz ,).`;
  }
  if (fit < 0) {
    return `Za mały ${what} na ${Math.floor(knots)} kn — brakuje mocy. Zatrzymaj się i weź większy (klawisz .).`;
  }
  return '';
}
