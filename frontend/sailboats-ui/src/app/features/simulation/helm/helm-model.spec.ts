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
  requestForesail,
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

  it('wings the jib only on a run, and only a jib or a genoa', () => {
    const controls = { ...freshControls(), jib: { deploy: 1, sheet: 0.5, side: 0 } };
    expect(toggleWinged(controls, 0, WIND, false)).toBeNull(); // beam reach
    const runHeading = 90; // dead downwind
    expect(betaOf(runHeading, WIND)).toBeGreaterThanOrEqual(BUTTERFLY_BETA);
    expect(toggleWinged(controls, runHeading, WIND, false)).toBe(true);
    expect(toggleWinged(controls, runHeading, WIND, true)).toBe(false);
    const spinnaker = { ...controls, jib: { ...controls.jib, kind: 'spinnaker' as const } };
    expect(toggleWinged(spinnaker, runHeading, WIND, false)).toBeNull();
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

  it('changes the headsail: the one set comes down, the new one goes up', () => {
    let state = sailsUp();
    state = { ...state, jib: requestForesail(state.jib, 'spinnaker') };
    const ctx = { ...run, winged: false, wardrobe: ['jib', 'genoa', 'gennaker', 'spinnaker'] as const };
    let lowest = 1;
    for (let i = 0; i < 40; i++) {
      state = stepHelm(state, NO_KEYS, ctx).controls;
      lowest = Math.min(lowest, state.jib.deploy);
    }
    expect(lowest).toBe(0);
    expect(state.jib.kind).toBe('spinnaker');
    expect(state.jib.next).toBeUndefined();
    expect(state.jib.deploy).toBe(1);
    // Downwind a spinnaker drives harder than the working jib can, winged or not.
    const jib = computeDrive({ ...sailsUp(), jib: { deploy: 1, sheet: 0, side: -1 }, main: { deploy: 1, sheet: 0, side: 1 } }, 90, WIND).sailTrim;
    expect(computeDrive(state, 90, WIND).sailTrim).toBeGreaterThan(jib + 0.05);
    // A boat without one keeps its jib.
    const small = stepHelm({ ...sailsUp(), jib: requestForesail(sailsUp().jib, 'spinnaker') }, NO_KEYS, { ...run, winged: false }).controls;
    expect(small.jib.kind ?? 'jib').toBe('jib');
  });

  it('auto-trim sets the headsail that suits the course and the wind', () => {
    const wardrobe = ['jib', 'genoa', 'gennaker', 'spinnaker'] as const;
    const settle = (heading: number, knots: number) => {
      let state = sailsUp();
      for (let i = 0; i < 80; i++) {
        state = stepHelm(state, NO_KEYS, { dt: 0.1, headingDeg: heading, windDirectionDeg: WIND, autoTrim: true, winged: false, wardrobe, windKnots: knots }).controls;
      }
      return state.jib.kind ?? 'jib';
    };
    expect(settle(90, 10)).toBe('spinnaker'); // dead run
    expect(settle(160, 10)).toBe('gennaker'); // broad reach, 110 deg off: too far up for the spinnaker
    expect(settle(0, 10)).toBe('genoa'); // beam reach
    expect(settle(0, 24)).toBe('jib'); // too much wind for the big sails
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
