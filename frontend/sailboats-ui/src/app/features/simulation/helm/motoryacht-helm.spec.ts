import { HelmControlState } from '../../../store/simulation/simulation.models';
import { freshControls } from './helm-model';
import { LEVER_RATE, MotorYachtKeys, stepMotorYacht } from './motoryacht-helm';

const NONE: MotorYachtKeys = { left: false, right: false, ahead: false, astern: false };

function afloat(): HelmControlState {
  return { ...freshControls(), anchored: false, throttle: 0 };
}

function hold(controls: HelmControlState, keys: Partial<MotorYachtKeys>, seconds: number): HelmControlState {
  let c = controls;
  for (let t = 0; t < seconds - 1e-9; t += 0.04) {
    c = stepMotorYacht(c, { ...NONE, ...keys }, 0.04);
  }
  return c;
}

describe('motor yacht helm', () => {
  it('moves the lever ahead while W is held and leaves it there', () => {
    const half = hold(afloat(), { ahead: true }, 0.8);
    expect(half.throttle).toBeCloseTo(0.8 * LEVER_RATE, 5);
    expect(hold(half, {}, 3).throttle).toBeCloseTo(half.throttle as number, 9);
    expect(hold(half, { ahead: true }, 3).throttle).toBe(1);
  });

  it('pulls it back through neutral into astern on S, and stops at full astern', () => {
    const full = hold(afloat(), { ahead: true }, 2);
    const back = hold(full, { astern: true }, 1);
    expect(back.throttle).toBeGreaterThan(0);
    expect(back.throttle).toBeLessThan(1);
    expect(hold(back, { astern: true }, 5).throttle).toBe(-1);
  });

  it('turns the wheel and lets it centre again', () => {
    const right = hold(afloat(), { right: true }, 1);
    expect(right.rudder).toBe(1);
    expect(hold(right, { left: true }, 1.5).rudder).toBe(-1);
    expect(hold(right, {}, 1).rudder).toBe(0);
  });

  it('holds still at anchor; putting the lever ahead weighs it', () => {
    const anchored = freshControls();
    expect(hold(anchored, { astern: true }, 0.5)).toMatchObject({ anchored: true, throttle: 0 });
    const off = hold(anchored, { ahead: true }, 0.3);
    expect(off.anchored).toBe(false);
    expect(off.throttle).toBeGreaterThan(0);
  });

  it('never reports any sail drive, and treats a broken lever as neutral', () => {
    const c = hold({ ...afloat(), sailTrim: 0.8, heelLoad: 0.5, throttle: Number.NaN, main: { deploy: 1, sheet: 1, side: 0 } }, {}, 0.2);
    expect(c.throttle).toBe(0);
    expect(c.sailTrim).toBe(0);
    expect(c.heelLoad).toBe(0);
    expect(c.main.deploy).toBe(0);
  });
});
