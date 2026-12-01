import { LakeSize } from './simulation.models';

/** One column of the lake browser: the size, its label and what it is like. */
export interface LakeSizeColumn {
  size: LakeSize;
  label: string;
  /** Size of the water (1 world unit ~ 5 m) and its character, for the tooltip and the create panel. */
  hint: string;
}

/** Every lake size, smallest first: the lake browser shows one column each. */
export const LAKE_SIZE_COLUMNS: readonly LakeSizeColumn[] = [
  { size: 'SMALL', label: 'Małe', hint: 'ok. 140 × 80 m, do 5 łódek' },
  { size: 'MEDIUM', label: 'Średnie', hint: 'ok. 420 × 240 m, do 15 łódek' },
  { size: 'LARGE', label: 'Duże', hint: 'ok. 1,4 × 0,8 km, do 30 łódek' },
  { size: 'MEGA', label: 'Mega', hint: 'ok. 4,2 × 2,4 km, do 40 łódek: kilka dużych wysp i dużo otwartej wody' },
  { size: 'GIGA', label: 'Giga', hint: 'ok. 12,6 × 7 km, do 60 łódek: archipelag dużych wysp, długie przeloty' },
];
