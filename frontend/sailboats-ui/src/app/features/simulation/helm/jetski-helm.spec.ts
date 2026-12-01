import { HelmControlState } from '../../../store/simulation/simulation.models';
import { freshControls } from './helm-model';
import { JetSkiKeys, stepJetSki, throttleText } from './jetski-helm';

const NONE: JetSkiKeys = { left: false, right: false, gas: false, brake: false };

function afloat(): HelmControlState {
  return { ...freshControls(), anchored: false, throttle: 0 };
}

function hold(controls: HelmControlState, keys: Partial<JetSkiKeys>, seconds: number): HelmControlState {
  let c = controls;
  for (let t = 0; t < seconds; t += 0.04) {
    c = stepJetSki(c, { ...NONE, ...keys }, 0.04);
  }
  return c;
}

describe('jet ski helm', () => {
  it('opens the throttle while W is held and springs it shut on release', () => {
    const half = hold(afloat(), { gas: true }, 0.25);
    expect(half.throttle).toBeGreaterThan(0.3);
    expect(half.throttle).toBeLessThan(0.7);
    const full = hold(half, { gas: true }, 1);
    expect(full.throttle).toBe(1);
    const released = hold(full, {}, 0.2);
    expect(released.throttle).toBeLessThan(0.6);
    expect(hold(released, {}, 1).throttle).toBe(0);
  });

  it('brakes and goes astern on S, and comes back out of reverse before opening up', () => {
    const astern = hold(hold(afloat(), { gas: true }, 1), { brake: true }, 1);
    expect(astern.throttle).toBe(-1);
    const ahead = hold(astern, { gas: true }, 0.2);
    expect(ahead.throttle).toBeGreaterThan(-0.5);
    expect(hold(ahead, { gas: true }, 2).throttle).toBe(1);
  });

  it('turns the handlebar and lets it centre again', () => {
    const right = hold(afloat(), { right: true }, 1);
    expect(right.rudder).toBe(1);
    expect(hold(right, { left: true }, 1).rudder).toBe(-1);
    expect(hold(right, {}, 1).rudder).toBe(0);
    expect(hold(afloat(), { left: true, right: true }, 0.5).rudder).toBe(0);
  });

  it('holds still at anchor and weighs the anchor when the throttle is opened', () => {
    const anchored = freshControls();
    expect(anchored.anchored).toBe(true);
    const idle = hold(anchored, { right: true }, 0.5);
    expect(idle.anchored).toBe(true);
    expect(idle.throttle).toBe(0);
    const braking = hold(anchored, { brake: true }, 0.5);
    expect(braking.anchored).toBe(true);
    expect(braking.throttle).toBe(0);
    const off = hold(anchored, { gas: true }, 0.3);
    expect(off.anchored).toBe(false);
    expect(off.throttle).toBeGreaterThan(0);
  });

  it('never reports any sail drive', () => {
    const c = hold({ ...afloat(), sailTrim: 0.8, heelLoad: 0.5, main: { deploy: 1, sheet: 1, side: 0 } }, { gas: true }, 0.5);
    expect(c.sailTrim).toBe(0);
    expect(c.heelLoad).toBe(0);
    expect(c.main.deploy).toBe(0);
    expect(c.jib.deploy).toBe(0);
  });

  it('names the lever positions', () => {
    expect(throttleText(-0.4)).toBe('WSTECZ');
    expect(throttleText(0)).toBe('LUZ');
    expect(throttleText(0.3)).toBe('WOLNO');
    expect(throttleText(0.6)).toBe('PÓŁ');
    expect(throttleText(1)).toBe('CAŁA NAPRZÓD');
  });
});
