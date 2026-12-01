// Light characters of the lighthouses (shared by the 2D and 3D views): the
// rhythm a light shows at night, as printed on a chart ("Fl(3) W 10s").

import { hashId } from '../shared/sim-math';

export interface LightCharacter {
  /** Chart abbreviation, e.g. "Fl(3) W 10s". */
  readonly label: string;
  /** Seconds per full cycle. */
  readonly period: number;
  /** Light-on intervals within one cycle, [start, end) seconds, in order. */
  readonly on: readonly (readonly [number, number])[];
}

/**
 * The characters lighthouses get. Inland buoyage reserves some white rhythms
 * (handbook p. 66): Fl(2) marks an isolated danger, Iso and LFl 10s safe
 * water, so the lighthouses use other ones. Fl = flashing (light shorter than
 * dark), Oc = occulting (light longer than dark).
 */
export const LIGHTHOUSE_CHARACTERS: readonly LightCharacter[] = [
  { label: 'Fl W 5s', period: 5, on: [[0, 0.6]] },
  { label: 'Fl(3) W 10s', period: 10, on: [[0, 0.5], [1.5, 2], [3, 3.5]] },
  { label: 'Oc W 6s', period: 6, on: [[0, 4.5]] },
  { label: 'Fl(4) W 15s', period: 15, on: [[0, 0.5], [1.5, 2], [3, 3.5], [4.5, 5]] },
];

/**
 * Lateral marks at night (handbook p. 65): a red mark shows a rhythmic red
 * light, a green mark a green one. Here both flash once every 4 s; each mark
 * gets its own phase ({@link lateralMarkPhase}), so a row of marks along a
 * fairway does not blink in step.
 */
export const LATERAL_RED_CHARACTER: LightCharacter = { label: 'Fl R 4s', period: 4, on: [[0, 0.5]] };
export const LATERAL_GREEN_CHARACTER: LightCharacter = { label: 'Fl G 4s', period: 4, on: [[0, 0.5]] };

/** Light character of a lateral mark: red (right-hand, red can) or green (left-hand, green cone). */
export function lateralMarkCharacter(red: boolean): LightCharacter {
  return red ? LATERAL_RED_CHARACTER : LATERAL_GREEN_CHARACTER;
}

/** Golden-ratio step: consecutive marks of a waterway land far apart in the cycle. */
const GOLDEN = 0.6180339887;

/**
 * Time offset (s) into its cycle of the `index`-th mark of a waterway (marks
 * carry no id of their own). Deterministic per lake and waterway, so the 2D
 * and 3D views blink together, with neighbours well apart in the cycle.
 */
export function lateralMarkPhase(mapSeed: number, waterwayId: string, index: number, character: LightCharacter): number {
  const base = (hashId(`${Number.isFinite(mapSeed) ? mapSeed : 0}:${waterwayId}`) % 1000) / 1000;
  const k = Number.isFinite(index) ? index : 0;
  const f = (base + k * GOLDEN) % 1;
  return (f < 0 ? f + 1 : f) * character.period;
}

/** A lamp does not switch instantly: rise and afterglow (s). */
const RAMP = 0.12;

/**
 * Character of a lighthouse from the lake seed and its id ("lh-3"). The
 * lighthouses of one lake take consecutive entries, so neighbours differ.
 */
export function lighthouseCharacter(mapSeed: number, id: string): LightCharacter {
  const n = Number.parseInt(id.replace(/^\D+/, ''), 10);
  const k = Number.isFinite(n) && n >= 0 ? n : hashId(id);
  const base = hashId(`lights:${Number.isFinite(mapSeed) ? mapSeed : 0}`);
  return LIGHTHOUSE_CHARACTERS[(base + k) % LIGHTHOUSE_CHARACTERS.length];
}

/** Per-lighthouse time offset (s) into its cycle, so lights of the same rhythm don't blink together. */
export function lightPhase(mapSeed: number, id: string, character: LightCharacter): number {
  return ((hashId(`${Number.isFinite(mapSeed) ? mapSeed : 0}:${id}`) % 1000) / 1000) * character.period;
}

/** Brightness 0..1 of a light at time `t` (s): on/off by its character, with short ramps. */
export function lightIntensity(c: LightCharacter, t: number, phase = 0): number {
  const period = c.period;
  let x = (t + phase) % period;
  if (!Number.isFinite(x)) {
    return 0;
  }
  if (x < 0) {
    x += period;
  }
  let best = 0;
  for (const [a, b] of c.on) {
    // The previous cycle's last flash may still be fading at the start of this one.
    for (let wrap = 0; wrap < 2; wrap++) {
      const y = x + wrap * period;
      let v = 0;
      if (y >= a && y < b) {
        v = Math.min(1, (y - a) / RAMP);
      } else if (y >= b && y < b + RAMP) {
        v = 1 - (y - b) / RAMP;
      }
      if (v > best) {
        best = v;
      }
    }
  }
  return best;
}
