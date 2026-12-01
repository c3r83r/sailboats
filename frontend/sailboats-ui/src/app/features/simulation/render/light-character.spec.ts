import {
  LIGHTHOUSE_CHARACTERS,
  LightCharacter,
  lateralMarkCharacter,
  lateralMarkPhase,
  lightIntensity,
  lightPhase,
  lighthouseCharacter,
} from './light-character';

/** Flashes (dark-to-light transitions) and the lit share over one cycle, sampled every 10 ms. */
function profile(c: LightCharacter): { flashes: number; lit: number } {
  const step = 0.01;
  let flashes = 0;
  let lit = 0;
  let prev = lightIntensity(c, -step) > 0.5;
  for (let t = 0; t < c.period - 1e-9; t += step) {
    const on = lightIntensity(c, t) > 0.5;
    if (on && !prev) flashes++;
    if (on) lit += step;
    prev = on;
  }
  return { flashes, lit: lit / c.period };
}

describe('lighthouse light characters', () => {
  it('never uses the rhythms buoyage reserves (Fl(2), Iso, LFl 10s)', () => {
    for (const c of LIGHTHOUSE_CHARACTERS) {
      expect(c.label).not.toMatch(/Fl\(2\)|Iso|LFl/);
      expect(c.label).toMatch(/^(Fl|Oc)(\(\d\))? W \d+s$/);
      expect(c.label.endsWith(`${c.period}s`)).toBe(true);
    }
  });

  it('flashes as the chart label says', () => {
    for (const c of LIGHTHOUSE_CHARACTERS) {
      const group = Number(/\((\d)\)/.exec(c.label)?.[1] ?? 1);
      const { flashes, lit } = profile(c);
      if (c.label.startsWith('Oc')) {
        // Occulting: light longer than dark, one eclipse per period.
        expect(lit).toBeGreaterThan(0.5);
        expect(flashes).toBe(1);
      } else {
        // Flashing: light shorter than dark, `group` flashes per period.
        expect(lit).toBeLessThan(0.5);
        expect(flashes).toBe(group);
      }
    }
  });

  it('is periodic, ramps instead of switching instantly and copes with odd times', () => {
    const fl3 = LIGHTHOUSE_CHARACTERS.find((c) => c.label === 'Fl(3) W 10s')!;
    for (const t of [0.05, 0.3, 1.7, 4, 9.9]) {
      expect(lightIntensity(fl3, t + 3 * fl3.period)).toBeCloseTo(lightIntensity(fl3, t), 6);
      expect(lightIntensity(fl3, t - fl3.period)).toBeCloseTo(lightIntensity(fl3, t), 6);
    }
    expect(lightIntensity(fl3, 0.3)).toBe(1);
    expect(lightIntensity(fl3, 5)).toBe(0);
    const ramp = lightIntensity(fl3, 0.05);
    expect(ramp).toBeGreaterThan(0);
    expect(ramp).toBeLessThan(1);
    expect(lightIntensity(fl3, Number.NaN)).toBe(0);
  });

  it('picks a character per lighthouse from the lake seed: deterministic, neighbours differ', () => {
    for (const seed of [1, 42, 7919, 123456789]) {
      const ids = ['lh-1', 'lh-2', 'lh-3', 'lh-4'];
      const labels = ids.map((id) => lighthouseCharacter(seed, id).label);
      expect(new Set(labels).size).toBe(ids.length);
      expect(ids.map((id) => lighthouseCharacter(seed, id).label)).toEqual(labels);
      for (const id of ids) {
        const c = lighthouseCharacter(seed, id);
        const phase = lightPhase(seed, id, c);
        expect(phase).toBeGreaterThanOrEqual(0);
        expect(phase).toBeLessThan(c.period);
      }
    }
    // Other lakes number their lighthouses the same way but light them differently.
    const firsts = new Set([1, 2, 3, 4, 5, 6, 7, 8].map((seed) => lighthouseCharacter(seed, 'lh-1').label));
    expect(firsts.size).toBeGreaterThan(1);
    // Odd ids and seeds still map to a character.
    expect(LIGHTHOUSE_CHARACTERS).toContain(lighthouseCharacter(Number.NaN, 'tower'));
  });
});

describe('lateral mark lights (handbook p. 65)', () => {
  it('shows a rhythmic red light on red marks and a green one on green marks', () => {
    const red = lateralMarkCharacter(true);
    const green = lateralMarkCharacter(false);
    expect(red.label).toMatch(/^Fl R \d+s$/);
    expect(green.label).toMatch(/^Fl G \d+s$/);
    for (const c of [red, green]) {
      // Flashing: one short flash per period, longer dark.
      const { flashes, lit } = profile(c);
      expect(flashes).toBe(1);
      expect(lit).toBeLessThan(0.5);
      // Not a lighthouse rhythm: white lights belong to the lighthouses.
      expect(LIGHTHOUSE_CHARACTERS).not.toContain(c);
    }
  });

  it('gives each mark of a waterway its own phase, neighbours well apart', () => {
    const c = lateralMarkCharacter(true);
    const phases = [0, 1, 2, 3, 4, 5].map((i) => lateralMarkPhase(42, 'w-1', i, c));
    for (const p of phases) {
      expect(p).toBeGreaterThanOrEqual(0);
      expect(p).toBeLessThan(c.period);
    }
    for (let i = 1; i < phases.length; i++) {
      // Apart by more than a flash (0.5 s), round the cycle either way.
      const d = Math.abs(phases[i] - phases[i - 1]);
      expect(Math.min(d, c.period - d)).toBeGreaterThan(0.5);
    }
    // Deterministic, and other waterways and lakes start elsewhere.
    expect(lateralMarkPhase(42, 'w-1', 3, c)).toBe(phases[3]);
    expect(lateralMarkPhase(42, 'w-2', 0, c)).not.toBe(phases[0]);
    expect(lateralMarkPhase(43, 'w-1', 0, c)).not.toBe(phases[0]);
    expect(Number.isFinite(lateralMarkPhase(Number.NaN, 'w-1', Number.NaN, c))).toBe(true);
  });
});
