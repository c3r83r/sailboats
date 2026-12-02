// Pumping a foiling craft in rhythm (server: Foils.strokeQuality; the foil
// surfboard: Surfing). Each craft has its beat - the interval between strokes
// it pumps best at, slower the bigger the craft - and a timing window around
// it: a stroke on the beat gives the full kick, an early or a late one less,
// mashing the key next to nothing. The deck's metronome and the verdict on the
// last stroke run off the player's own key presses, so they answer at once;
// the server times the strokes itself for their effect. Pure, no Angular.
import { PumpRhythm, VesselSpec } from '../vessels/vessel-catalog';

/** The pump key on every craft that pumps (the windfoil and the wingfoil take Space too). */
export const PUMP_KEY = 'Shift';

/** No stroke takes a craft past this many times its take-off speed (server: Foils.PUMP_TOP). */
export const PUMP_TOP = 1.3;

/** A stroke after a pause this long (s) starts a run: no rhythm to judge yet. */
export const PUMP_PAUSE_S = 3;

/** The verdict on a stroke stays on the deck this long (ms), or until the next stroke. */
export const PUMP_VERDICT_MS = 1600;

/** Quality (0..1) from which a stroke is on the beat, and near it. */
export const PUMP_IDEAL = 0.8;
export const PUMP_NEAR = 0.4;

export type PumpVerdict = 'start' | 'ideal' | 'bitFast' | 'bitSlow' | 'fast' | 'slow';

/** How the craft pumps, or null for one that does not (the big trimaran, every other craft). */
export function pumpRhythmOf(spec: VesselSpec | null | undefined): PumpRhythm | null {
  return spec?.pump ?? null;
}

/** How well a stroke this long (s) after the last one keeps the beat: 1 on it, falling off on both sides. */
export function strokeQuality(intervalS: number, r: PumpRhythm): number {
  const off = (intervalS - r.beat) / r.band;
  return Math.exp(-off * off);
}

/** The verdict on a stroke this long (s) after the last one. */
export function pumpVerdict(intervalS: number, r: PumpRhythm): PumpVerdict {
  if (!Number.isFinite(intervalS) || intervalS >= PUMP_PAUSE_S) {
    return 'start';
  }
  const q = strokeQuality(intervalS, r);
  if (q >= PUMP_IDEAL) {
    return 'ideal';
  }
  const fast = intervalS < r.beat;
  if (q >= PUMP_NEAR) {
    return fast ? 'bitFast' : 'bitSlow';
  }
  return fast ? 'fast' : 'slow';
}

const VERDICT_TEXT: Record<PumpVerdict, string> = {
  start: 'start — teraz w rytm',
  ideal: 'idealnie!',
  bitFast: 'trochę za szybko',
  bitSlow: 'trochę za wolno',
  fast: 'za szybko',
  slow: 'za wolno',
};

/** The verdict in words for the deck ('' for none). */
export function pumpVerdictText(v: PumpVerdict | null | undefined): string {
  return v ? VERDICT_TEXT[v] : '';
}

/** The beat as the deck says it: "0,75 s". */
export function beatText(r: PumpRhythm): string {
  return `${String(Math.round(r.beat * 100) / 100).replace('.', ',')} s`;
}

/**
 * Half-widths (deg) of the metronome dial's arcs around the beat at the top -
 * the hand goes round once per beat - where a stroke is on the beat (ideal)
 * and near it.
 */
export function pumpZones(r: PumpRhythm): { ideal: number; near: number } {
  const deg = (q: number) => Math.min(170, (360 * r.band * Math.sqrt(-Math.log(q))) / r.beat);
  return { ideal: deg(PUMP_IDEAL), near: deg(PUMP_NEAR) };
}

/** What the deck's metronome shows; null while pumping is of no use. */
export interface PumpDeck {
  rhythm: PumpRhythm;
  /** The key to press, as the deck names it. */
  key: string;
  /** Strokes so far: each one restarts the beat. */
  strokes: number;
  /** The verdict on the last stroke while it is shown, else null. */
  verdict: PumpVerdict | null;
}

/** The player's strokes as the deck shows them: how many and the verdict on the last one. */
export class PumpTracker {
  strokes = 0;
  private lastAt = -Infinity;
  private verdict: PumpVerdict | null = null;

  /** A stroke at `now` (ms): its verdict. */
  press(now: number, r: PumpRhythm): PumpVerdict {
    const verdict = pumpVerdict((now - this.lastAt) / 1000, r);
    this.strokes++;
    this.lastAt = now;
    this.verdict = verdict;
    return verdict;
  }

  /** The last stroke's verdict while it is shown, else null. */
  current(now: number): PumpVerdict | null {
    return now - this.lastAt < PUMP_VERDICT_MS ? this.verdict : null;
  }

  reset(): void {
    this.strokes = 0;
    this.lastAt = -Infinity;
    this.verdict = null;
  }
}

/** The deck's metronome for this rhythm and these strokes, reusing `prev` while nothing changed. */
export function pumpDeck(rhythm: PumpRhythm | null, tracker: PumpTracker, now: number, prev: PumpDeck | null): PumpDeck | null {
  if (!rhythm) {
    return null;
  }
  const verdict = tracker.current(now);
  if (prev && prev.rhythm === rhythm && prev.strokes === tracker.strokes && prev.verdict === verdict) {
    return prev;
  }
  return { rhythm, key: PUMP_KEY, strokes: tracker.strokes, verdict };
}
