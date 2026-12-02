import {
  BUTTERFLY_BETA,
  HelmKeys,
  betaOf,
  classifyPointOfSail,
  computeDrive,
  evaluateSail,
  freshControls,
  optimalSheet,
  stepHelm,
  toggleWinged,
  boomSide,
  requestHeadsail,
} from './helm-model';

import { HelmControlState } from '../../../store/simulation/simulation.models';

const NO_KEYS: HelmKeys = {
  left: false,
  right: false,
  deployMain: false,
  deployJib: false,
  reef: false,
  mainIn: false,
  mainOut: false,
  jibIn: false,
  jibOut: false,
};

// Wind blowing toward +y (90): it comes FROM 270, so heading 270 is head-to-wind.
const WIND = 90;

describe('helm model', () => {
  it('measures the angle off the wind', () => {
    expect(betaOf(270, WIND)).toBeCloseTo(0);
    expect(betaOf(0, WIND)).toBeCloseTo(90);
    expect(betaOf(90, WIND)).toBeCloseTo(180);
  });

  it('classifies points of sail', () => {
    expect(classifyPointOfSail(10)).toBe('irons');
    expect(classifyPointOfSail(90)).toBe('beam');
    expect(classifyPointOfSail(179)).toBe('run');
  });

  it('gives full thrust only at the optimal sheet', () => {
    const beta = 90;
    const best = evaluateSail(1, optimalSheet(beta), beta);
    expect(best.state).toBe('trim');
    expect(best.thrust).toBeCloseTo(1);
    expect(evaluateSail(1, 0, beta).state).toBe('luff');
    expect(evaluateSail(1, 1, beta).state).toBe('stall');
    expect(evaluateSail(0, 0.5, beta).state).toBe('down');
  });

  it('produces no drive in irons', () => {
    const controls = { ...freshControls(), main: { deploy: 1, sheet: 1, side: 0 } };
    expect(computeDrive(controls, 270, WIND).sailTrim).toBe(0);
  });

  it('ramps the rudder while held and springs back when released', () => {
    let state = freshControls();
    const ctx = { dt: 0.1, headingDeg: 0, windDirectionDeg: WIND, autoTrim: false, winged: false };
    state = stepHelm(state, { ...NO_KEYS, right: true }, ctx).controls;
    expect(state.rudder).toBeCloseTo(0.22);
    state = stepHelm(state, NO_KEYS, ctx).controls;
    expect(state.rudder).toBe(0);
  });

  it('auto-trim drives both sheets toward the optimum', () => {
    let state = { ...freshControls(), main: { deploy: 1, sheet: 0, side: 0 }, jib: { deploy: 1, sheet: 0, side: 0 } };
    const ctx = { dt: 0.1, headingDeg: 0, windDirectionDeg: WIND, autoTrim: true, winged: false };
    for (let i = 0; i < 50; i++) {
      state = stepHelm(state, NO_KEYS, ctx).controls;
    }
    expect(state.main.sheet).toBeCloseTo(optimalSheet(90));
    expect(state.jib.sheet).toBeCloseTo(optimalSheet(90));
  });

  it('wings the jib only on a run, and only with the jib set', () => {
    const controls = { ...freshControls(), jib: { deploy: 1, sheet: 0.5, side: 0 } };
    expect(toggleWinged(controls, 0, WIND, false)).toBeNull(); // beam reach
    const runHeading = 90; // dead downwind
    expect(betaOf(runHeading, WIND)).toBeGreaterThanOrEqual(BUTTERFLY_BETA);
    expect(toggleWinged(controls, runHeading, WIND, false)).toBe(true);
    expect(toggleWinged(controls, runHeading, WIND, true)).toBe(false);
    expect(toggleWinged({ ...controls, jib: { deploy: 0, sheet: 0, side: 0 } }, runHeading, WIND, false)).toBeNull();
  });

  const run = { dt: 0.1, headingDeg: 92, windDirectionDeg: WIND, autoTrim: false, winged: true };
  const sailsUp = (): HelmControlState => ({ ...freshControls(), anchored: false, main: { deploy: 1, sheet: 0, side: 0 }, jib: { deploy: 1, sheet: 0, side: 0 } });

  it('wing on wing keeps the jib on the side opposite the main, through a gybe too', () => {
    let state = sailsUp();
    let winged = true;
    for (const heading of [92, 96, 88, 84, 80, 96, 100]) {
      const step = stepHelm(state, NO_KEYS, { ...run, headingDeg: heading, winged });
      state = step.controls;
      winged = step.winged;
      expect(winged).toBe(true);
      expect(state.main.side).not.toBe(0);
      expect(state.jib.side).toBe(-state.main.side);
    }
    // A winged jib draws on the run; left to leeward with the main it only flogs.
    expect(computeDrive(state, 100, WIND).jibState).toBe('trim');
    const blanketed = { ...state, jib: { ...state.jib, side: state.main.side } };
    expect(computeDrive(blanketed, 100, WIND).jibState).toBe('luff');
  });

  it('the boom stays put a few degrees by the lee and gybes past them', () => {
    expect(boomSide(1, 92, WIND)).toBe(1);
    expect(boomSide(1, 88, WIND)).toBe(1);
    expect(boomSide(-1, 92, WIND)).toBe(-1);
    // Well past dead downwind it goes across.
    expect(boomSide(-1, 80, WIND)).toBe(1);
    expect(boomSide(1, 100, WIND)).toBe(-1);
  });

  it('auto-trim wings the jib by itself on a run, when the main would blanket it, and takes it back on a reach', () => {
    let state = sailsUp();
    let step = stepHelm(state, NO_KEYS, { ...run, autoTrim: true, winged: false });
    expect(step.winged).toBe(true);
    expect(step.controls.jib.side).toBe(-step.controls.main.side);
    state = step.controls;
    step = stepHelm(state, NO_KEYS, { ...run, headingDeg: 0, autoTrim: true, winged: true }); // beam reach
    expect(step.winged).toBe(false);
    expect(step.controls.jib.side).toBe(step.controls.main.side);
  });

  const SLOOP_SAILS = ['jib', 'genoa', 'gennaker', 'spinnaker'] as const;
  const settle = (state: HelmControlState, ctx: Parameters<typeof stepHelm>[2], steps = 40): HelmControlState => {
    for (let i = 0; i < steps; i++) {
      state = stepHelm(state, NO_KEYS, ctx).controls;
    }
    return state;
  };

  it('sets a big headsail beside the jib, changes it and takes it down (F+1..4)', () => {
    const ctx = { ...run, winged: true, wardrobe: SLOOP_SAILS };
    let state = settle({ ...sailsUp(), extra: requestHeadsail(undefined, 'spinnaker') }, ctx);
    expect(state.extra?.kind).toBe('spinnaker');
    expect(state.extra?.deploy).toBe(1);
    expect(state.extra?.next).toBeUndefined();
    // The jib stays where it was: both fly together.
    expect(state.jib.deploy).toBe(1);
    // Downwind the spinnaker drives harder than the winged jib alone.
    const jibAlone = computeDrive({ ...state, extra: undefined }, 92, WIND).sailTrim;
    expect(computeDrive(state, 92, WIND).sailTrim).toBeGreaterThan(jibAlone + 0.05);
    // F+3: the spinnaker comes down, the gennaker goes up.
    state = { ...state, extra: requestHeadsail(state.extra, 'gennaker') };
    let lowest = 1;
    for (let i = 0; i < 40; i++) {
      state = stepHelm(state, NO_KEYS, ctx).controls;
      lowest = Math.min(lowest, state.extra?.deploy ?? 0);
    }
    expect(lowest).toBe(0);
    expect(state.extra?.kind).toBe('gennaker');
    expect(state.extra?.deploy).toBe(1);
    // F+3 again: down it comes, and none is set.
    state = settle({ ...state, extra: requestHeadsail(state.extra, 'gennaker') }, ctx);
    expect(state.extra?.kind).toBeUndefined();
    expect(state.extra?.deploy).toBe(0);
    // A boat that does not carry it never sets it.
    const small = settle({ ...sailsUp(), extra: requestHeadsail(undefined, 'spinnaker') }, { ...run, winged: false });
    expect(small.extra?.kind).toBeUndefined();
  });

  it('auto-trim trims the headsails but never chooses them', () => {
    const ctx = { dt: 0.1, headingDeg: 0, windDirectionDeg: WIND, autoTrim: true, winged: false, wardrobe: SLOOP_SAILS };
    // Nothing set: auto-trim sets nothing.
    expect(settle(sailsUp(), ctx).extra).toBeUndefined();
    // A genoa set on a beam reach is trimmed like the jib.
    const genoa = settle({ ...sailsUp(), extra: requestHeadsail(undefined, 'genoa') }, ctx, 80);
    expect(genoa.extra?.kind).toBe('genoa');
    expect(genoa.extra?.sheet).toBeCloseTo(optimalSheet(90), 5);
    expect(genoa.jib.sheet).toBeCloseTo(optimalSheet(90), 5);
    // The same genoa off the wind stays set (it just stops drawing): your sail, your choice.
    const run2 = settle(genoa, { ...ctx, headingDeg: 92 }, 40);
    expect(run2.extra?.kind).toBe('genoa');
    expect(computeDrive(run2, 92, WIND).extraState).toBe('luff');
  });

  it('E / Q trim both headsails by hand', () => {
    const state = { ...sailsUp(), jib: { deploy: 1, sheet: 0.2, side: 0 }, extra: { deploy: 1, sheet: 0.2, side: 0, kind: 'genoa' as const } };
    const next = stepHelm(state, { ...NO_KEYS, jibIn: true }, { dt: 0.5, headingDeg: 0, windDirectionDeg: WIND, autoTrim: false, winged: false, wardrobe: SLOOP_SAILS }).controls;
    expect(next.jib.sheet).toBeCloseTo(0.65, 5);
    expect(next.extra?.sheet).toBeCloseTo(0.65, 5);
  });

  it('auto-trim hauls the main in right by the lee, so a gybe does not crash', () => {
    const ctx = { ...run, headingDeg: 91, autoTrim: true, winged: false };
    const state = settle(sailsUp(), ctx);
    expect(state.main.sheet).toBeGreaterThanOrEqual(0.5);
    // A little higher on the run, the main is eased right out again.
    const deep = settle(state, { ...ctx, headingDeg: 105 });
    expect(deep.main.sheet).toBeLessThan(0.2);
  });

  it('gives a single-sail rig the full drive', () => {
    const beta = 90;
    const controls = { ...freshControls(), main: { deploy: 1, sheet: optimalSheet(beta), side: 0 } };
    expect(computeDrive(controls, 0, WIND, true).sailTrim).toBeCloseTo(0.6);
    expect(computeDrive(controls, 0, WIND, false).sailTrim).toBeCloseTo(1);
    expect(computeDrive(controls, 0, WIND, false).jibState).toBe('down');
  });

  it('loads (heels) the boat only with sails that draw, not with flogging ones', () => {
    const c = { ...freshControls(), anchored: false };
    const sheeted = { ...c, main: { deploy: 1, sheet: 0.9, side: 0 }, jib: { deploy: 1, sheet: 0.9, side: 0 } };
    expect(computeDrive(sheeted, 0, 90).heelLoad).toBeGreaterThan(0.5); // beam reach, over-sheeted: heels
    expect(computeDrive(sheeted, 90, 270).heelLoad).toBe(0); // head to wind: both sails flog
  });

  it('loses drive monotonically as a sail is sheeted past its optimum', () => {
    const beta = 90;
    const best = optimalSheet(beta);
    let last = Infinity;
    for (let sheet = best; sheet <= 1.0001; sheet += 0.01) {
      const t = evaluateSail(1, Math.min(1, sheet), beta).thrust;
      expect(t).toBeLessThanOrEqual(last + 1e-9);
      last = t;
    }
    expect(last).toBeGreaterThan(0); // a stalled sail still pulls a little
  });
});
