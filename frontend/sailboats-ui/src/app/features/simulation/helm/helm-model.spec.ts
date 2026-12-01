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
  toggleJibWing,
} from './helm-model';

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
    const ctx = { dt: 0.1, headingDeg: 0, windDirectionDeg: WIND, autoTrim: false, jibWing: 0 };
    state = stepHelm(state, { ...NO_KEYS, right: true }, ctx).controls;
    expect(state.rudder).toBeCloseTo(0.22);
    state = stepHelm(state, NO_KEYS, ctx).controls;
    expect(state.rudder).toBe(0);
  });

  it('auto-trim drives both sheets toward the optimum', () => {
    let state = { ...freshControls(), main: { deploy: 1, sheet: 0, side: 0 }, jib: { deploy: 1, sheet: 0, side: 0 } };
    const ctx = { dt: 0.1, headingDeg: 0, windDirectionDeg: WIND, autoTrim: true, jibWing: 0 };
    for (let i = 0; i < 50; i++) {
      state = stepHelm(state, NO_KEYS, ctx).controls;
    }
    expect(state.main.sheet).toBeCloseTo(optimalSheet(90));
    expect(state.jib.sheet).toBeCloseTo(optimalSheet(90));
  });

  it('wings the jib only on a run', () => {
    const controls = { ...freshControls(), jib: { deploy: 1, sheet: 0.5, side: 0 } };
    expect(toggleJibWing(controls, 0, WIND, 0)).toBeNull(); // beam reach
    const runHeading = 90; // dead downwind
    expect(betaOf(runHeading, WIND)).toBeGreaterThanOrEqual(BUTTERFLY_BETA);
    const wing = toggleJibWing(controls, runHeading, WIND, 0);
    expect(wing === 1 || wing === -1).toBe(true);
    expect(toggleJibWing(controls, runHeading, WIND, wing!)).toBe(-wing!);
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
