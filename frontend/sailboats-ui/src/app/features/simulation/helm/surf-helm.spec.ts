import { HelmControlState } from '../../../store/simulation/simulation.models';
import { freshControls } from './helm-model';
import { SurfKeys, lineUpHint, stepSurf, surfHint, surfHud } from './surf-helm';

const NONE: SurfKeys = { left: false, right: false, paddle: false, stop: false, pump: false };

function afloat(): HelmControlState {
  return { ...freshControls(), anchored: false, throttle: 0, lift: 0 };
}

function hold(controls: HelmControlState, keys: Partial<SurfKeys>, seconds: number): HelmControlState {
  let c = controls;
  for (let t = 0; t < seconds; t += 0.04) {
    c = stepSurf(c, { ...NONE, ...keys }, 0.04);
  }
  return c;
}

describe('surf helm', () => {
  it('paddles while W is held and eases off on release', () => {
    const going = hold(afloat(), { paddle: true }, 1.5);
    expect(going.throttle).toBe(1);
    expect(hold(going, {}, 1.5).throttle).toBe(0);
    expect(hold(going, { paddle: true, stop: true }, 1.5).throttle).toBe(0);
  });

  it('turns with A / D and centres by itself', () => {
    const left = hold(afloat(), { left: true }, 0.5);
    expect(left.rudder).toBeLessThan(-0.5);
    const right = hold(afloat(), { right: true }, 0.5);
    expect(right.rudder).toBeGreaterThan(0.5);
    expect(hold(right, {}, 1).rudder).toBe(0);
  });

  it('sends the pump key as the lift and never holds an anchor or sails', () => {
    const c = hold({ ...afloat(), anchored: true }, { pump: true }, 0.1);
    expect(c.lift).toBe(1);
    expect(c.anchored).toBe(false);
    expect(c.sailTrim).toBe(0);
    expect(hold(c, {}, 0.1).lift).toBe(0);
  });
});

describe('surf HUD', () => {
  it('says a wave under 0.4 m is too small to catch', () => {
    const hud = surfHud('paddle', 0.3, 0.5, 0, 0, undefined, false);
    expect(hud.state).toBe('tiny');
    expect(hud.stateText).toBe('FALA ZA MAŁA');
    expect(surfHint(hud, false)).toContain('za mała');
  });

  it('shows "łapanie fali" on a face with the speed, then "na fali" and the wipeout', () => {
    const catching = surfHud('paddle', 1.2, 0.4, 1, 0, undefined, false);
    expect(catching.state).toBe('catching');
    expect(catching.stateText).toBe('ŁAPANIE FALI');
    expect(surfHint(catching, false)).toContain('Spacja');
    expect(surfHud('riding', 1.2, 0.4, 0, 0, 'up', false).stateText).toBe('NA FALI');
    expect(surfHud('wipeout', 1.2, 0.4, 0, 0, 'wipeout', false).noteText).toBe('Wywrotka!');
    expect(surfHud('paddle', 1.2, 0.9, 0, 0, 'early', false).noteText).toContain('Za wcześnie');
  });

  it('shows the foil flying', () => {
    const hud = surfHud('riding', 1.5, 0.4, 0, 0.5, undefined, true);
    expect(hud.flying).toBe(true);
    expect(hud.stateText).toBe('LECISZ NA FOILU');
  });

  it('tells the paddler to go with the wave, never into it', () => {
    const slow = surfHud('paddle', 1.2, 0.4, 0.3, 0, 'slow', false).noteText;
    expect(slow).toContain('z falą');
    expect(slow).not.toContain('w stronę fali');
    const idle = surfHud('paddle', 1.2, 1.3, 0, 0, undefined, false, 0);
    expect(surfHint(idle, false)).toContain('tyłem do nadchodzącej fali');
    expect(surfHint(idle, false)).not.toContain('twarzą do fali');
  });

  it('turns the board until the swell comes from behind', () => {
    expect(lineUpHint(null)).toBe('');
    expect(lineUpHint(20)).toBe('');
    expect(lineUpHint(90)).toContain('w prawo (D)');
    expect(lineUpHint(-90)).toContain('w lewo (A)');
    expect(lineUpHint(170)).toContain('zawróć');
    // On the deck: the turning advice comes first, both paddling and on a face.
    const across = surfHud('paddle', 1.2, 0.4, 0.2, 0, undefined, false, -80);
    expect(across.waveRel).toBe(-80);
    expect(surfHint(across, false)).toContain('w lewo (A)');
    // Lined up with the speed: stand up.
    expect(surfHint(surfHud('paddle', 1.2, 0.4, 1, 0, undefined, false, 5), false)).toContain('Spacja');
    // No swell: no arrow.
    expect(surfHud('paddle', 0, undefined, 0, 0, undefined, false).waveRel).toBeNull();
  });
});
