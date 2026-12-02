import { freshControls } from './helm-model';
import { autoSheet, iceboatDrive, stepIceboat } from './iceboat-helm';

const keys = { left: false, right: false, hoist: false, lower: false, sheetIn: false, sheetOut: false };
const ctx = { dt: 0.1, autoTrim: false, heelDeg: 0, capsizeDeg: 30 };

describe('iceboat helm', () => {
  it('hoists, sheets and steers gently, springing back to straight', () => {
    let c = freshControls();
    for (let i = 0; i < 20; i++) {
      c = stepIceboat(c, { ...keys, hoist: true, sheetIn: true, right: true }, ctx);
    }
    expect(c.main.deploy).toBe(1);
    expect(c.main.sheet).toBeGreaterThan(0.9);
    expect(c.rudder).toBe(1);
    expect(c.jib.deploy).toBe(0);
    for (let i = 0; i < 5; i++) {
      c = stepIceboat(c, keys, ctx);
    }
    expect(c.rudder).toBe(0);
    c = stepIceboat(c, { ...keys, lower: true }, ctx);
    expect(c.main.deploy).toBeLessThan(1);
  });

  it('auto-sheet keeps it hard in until the windward runner lifts, then eases', () => {
    expect(autoSheet(0, 30)).toBe(1);
    expect(autoSheet(10, 30)).toBe(1);
    expect(autoSheet(20, 30)).toBeLessThan(0.7);
    expect(autoSheet(-27, 30)).toBe(0.2);
  });

  it('sends the sheet; the sail flogs head to wind and is down when lowered', () => {
    const c = { ...freshControls(), main: { deploy: 1, sheet: 0.8, side: 0 } };
    // Wind blowing toward +y (from 270): heading 0 is a beam reach, 270 head to wind.
    const reach = iceboatDrive(c, 0, 90, 25);
    expect(reach.sailTrim).toBeCloseTo(0.8);
    expect(reach.state).toBe('trim');
    expect(reach.pointOfSail).toBe('beam');
    const head = iceboatDrive(c, 270, 90, 25);
    expect(head.state).toBe('luff');
    expect(head.thrust).toBe(0);
    expect(iceboatDrive(freshControls(), 0, 90, 25)).toEqual(expect.objectContaining({ state: 'down', sailTrim: 0 }));
  });
});
