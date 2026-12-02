import { VESSELS } from '../vessels/vessel-catalog';
import {
  PUMP_KEY,
  PUMP_VERDICT_MS,
  PumpTracker,
  beatText,
  pumpDeck,
  pumpRhythmOf,
  pumpVerdict,
  pumpVerdictText,
  pumpZones,
  strokeQuality,
} from './pump-rhythm';

describe('pump rhythm', () => {
  const windfoil = VESSELS.windfoil.pump!; // beat 0.75 s, band 0.19 s

  it('knows which craft pump, each to its beat: the bigger, the slower; the Ultim not at all', () => {
    const beats = (['wingfoil', 'kitefoil', 'windfoil', 'moth', 'foilcat'] as const).map((id) => pumpRhythmOf(VESSELS[id])!.beat);
    expect(beats).toEqual([...beats].sort((a, b) => a - b));
    expect(new Set(beats).size).toBe(beats.length);
    expect(pumpRhythmOf(VESSELS.foilsurfing)!.beat).toBe(0.8);
    expect(pumpRhythmOf(VESSELS.foiltri)).toBeNull();
    expect(pumpRhythmOf(VESSELS.sloop)).toBeNull();
    expect(pumpRhythmOf(null)).toBeNull();
    expect(PUMP_KEY).toBe('Shift');
  });

  it('rates a stroke by its interval as the server does: full on the beat, next to nothing mashed', () => {
    expect(strokeQuality(0.75, windfoil)).toBe(1);
    expect(strokeQuality(0.75 - 0.19, windfoil)).toBeCloseTo(Math.exp(-1), 9);
    expect(strokeQuality(0.75 + 0.19, windfoil)).toBeCloseTo(Math.exp(-1), 9);
    // Mashing the key (a tap every 0.3 s) is worth almost nothing on every foil.
    for (const id of ['wingfoil', 'kitefoil', 'windfoil', 'moth', 'foilcat'] as const) {
      expect(strokeQuality(0.3, VESSELS[id].pump!)).toBeLessThan(0.02);
    }
  });

  it('says how the stroke landed: on the beat, a bit or much too early or too late, or the first of a run', () => {
    expect(pumpVerdict(0.75, windfoil)).toBe('ideal');
    expect(pumpVerdict(0.7, windfoil)).toBe('ideal');
    expect(pumpVerdict(0.6, windfoil)).toBe('bitFast');
    expect(pumpVerdict(0.9, windfoil)).toBe('bitSlow');
    expect(pumpVerdict(0.3, windfoil)).toBe('fast');
    expect(pumpVerdict(1.4, windfoil)).toBe('slow');
    expect(pumpVerdict(5, windfoil)).toBe('start');
    expect(pumpVerdict(Infinity, windfoil)).toBe('start');
    expect(pumpVerdictText('ideal')).toBe('idealnie!');
    expect(pumpVerdictText('fast')).toBe('za szybko');
    expect(pumpVerdictText('slow')).toBe('za wolno');
    expect(pumpVerdictText('bitFast')).toBe('trochę za szybko');
    expect(pumpVerdictText('bitSlow')).toBe('trochę za wolno');
    expect(pumpVerdictText('start')).toContain('w rytm');
    expect(pumpVerdictText(null)).toBe('');
  });

  it('puts the beat in words and sizes the dial arcs to the window', () => {
    expect(beatText(windfoil)).toBe('0,75 s');
    expect(beatText(VESSELS.moth.pump!)).toBe('1 s');
    expect(beatText(VESSELS.wingfoil.pump!)).toBe('0,6 s');
    const z = pumpZones(windfoil);
    expect(z.ideal).toBeGreaterThan(20);
    expect(z.ideal).toBeLessThan(z.near);
    expect(z.near).toBeLessThan(180);
    // One turn of the hand is one beat: the near arc ends where a stroke drops below 0.4.
    expect(strokeQuality(0.75 - (z.near / 360) * 0.75, windfoil)).toBeCloseTo(0.4, 6);
    expect(pumpZones({ beat: 0.2, band: 1 }).near).toBe(170);
  });

  it('tracks the strokes from the key presses: a count, the verdict on the last for a moment', () => {
    const t = new PumpTracker();
    expect(t.press(10_000, windfoil)).toBe('start');
    expect(t.press(10_750, windfoil)).toBe('ideal');
    expect(t.press(11_050, windfoil)).toBe('fast');
    expect(t.strokes).toBe(3);
    expect(t.current(11_100)).toBe('fast');
    expect(t.current(11_050 + PUMP_VERDICT_MS)).toBeNull();
    t.reset();
    expect(t.strokes).toBe(0);
    expect(t.current(11_100)).toBeNull();
    expect(t.press(12_000, windfoil)).toBe('start');
  });

  it('builds the deck metronome, the same object while nothing changes', () => {
    const t = new PumpTracker();
    expect(pumpDeck(null, t, 0, null)).toBeNull();
    const a = pumpDeck(windfoil, t, 0, null)!;
    expect(a).toEqual({ rhythm: windfoil, key: 'Shift', strokes: 0, verdict: null });
    expect(pumpDeck(windfoil, t, 100, a)).toBe(a);
    t.press(1000, windfoil);
    const b = pumpDeck(windfoil, t, 1000, a)!;
    expect(b).not.toBe(a);
    expect(b.strokes).toBe(1);
    expect(b.verdict).toBe('start');
    // The verdict fades: a new object without it.
    const c = pumpDeck(windfoil, t, 1000 + PUMP_VERDICT_MS, b)!;
    expect(c.verdict).toBeNull();
    expect(c.strokes).toBe(1);
  });
});
