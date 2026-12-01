import { HelmControlState } from '../../../store/simulation/simulation.models';
import { freshControls } from './helm-model';
import {
  boardDrive,
  BoardKeys,
  kiteParkingEdge,
  kiteSideMatch,
  kiteWindowPower,
  kiteWindowXY,
  optimalKitePos,
  relToDownwind,
  stepBoard,
} from './board-helm';

const NO_KEYS: BoardKeys = { left: false, right: false, powerUp: false, powerDown: false, q: false, e: false };
// Wind blows toward +y (90); heading 0 (+x) is a beam reach with downwind on the right.
const WIND = 90;

describe('board helm', () => {
  const up = { ...freshControls(), rigDown: false, anchored: false };

  it('measures the heading against the downwind direction like the server', () => {
    expect(relToDownwind(0, WIND)).toBe(-90);
    expect(relToDownwind(180, WIND)).toBe(90);
    expect(relToDownwind(90, WIND)).toBe(0);
  });

  it('pulls the bar ends with Q/E and lets it spring back level', () => {
    let c: HelmControlState = { ...up };
    const ctx = { dt: 0.05, headingDeg: 0, windDirectionDeg: WIND, autoTrim: false, kind: 'kite' as const };
    for (let i = 0; i < 5; i++) {
      c = stepBoard(c, { ...NO_KEYS, e: true }, ctx);
    }
    expect(c.kiteSteer).toBe(1); // right end pulled: the kite turns right
    c = stepBoard(c, NO_KEYS, { ...ctx, dt: 0.5 });
    expect(c.kiteSteer).toBe(0);
    c = stepBoard(c, { ...NO_KEYS, q: true }, { ...ctx, dt: 0.5 });
    expect(c.kiteSteer).toBe(-1);
    expect(c.anchored).toBe(false);
    expect(c.jib.deploy).toBe(0);
  });

  it('auto-trim hands the kite to the autopilot, aimed at the power zone on the side we travel', () => {
    const ctx = { dt: 0.05, headingDeg: 0, windDirectionDeg: WIND, autoTrim: true, kind: 'kite' as const };
    const c = stepBoard({ ...up }, NO_KEYS, ctx);
    expect(c.kiteAuto).toBe(true);
    expect(c.kitePos).toBeCloseTo(optimalKitePos(0, WIND), 5);
    expect(c.kitePos!).toBeLessThan(0); // travelling to the left of downwind
    expect(stepBoard({ ...up }, { ...NO_KEYS, q: true }, ctx).kiteAuto).toBe(false); // hands on the bar
  });

  it('sends the bar as the kite drive and never a heel load', () => {
    const d = boardDrive({ ...up, bar: 0.8 }, 'kite', 0, WIND, true);
    expect(d.sailTrim).toBeCloseTo(0.8);
    expect(d.heelLoad).toBe(0);
  });

  it('springs the windsurf rake back when Q/E are released', () => {
    let c: HelmControlState = { ...up, rake: 0 };
    c = stepBoard(c, { ...NO_KEYS, e: true }, { dt: 0.3, headingDeg: 0, windDirectionDeg: WIND, autoTrim: false, kind: 'windsurf' });
    expect(c.rake!).toBeGreaterThan(0.8);
    c = stepBoard(c, NO_KEYS, { dt: 0.5, headingDeg: 0, windDirectionDeg: WIND, autoTrim: false, kind: 'windsurf' });
    expect(c.rake).toBe(0);
  });

  it('gives no windsurf drive with the rig in the water', () => {
    const c = { ...up, main: { deploy: 1, sheet: 0.55, side: 0 } };
    expect(boardDrive(c, 'windsurf', 0, WIND, true).sailTrim).toBeGreaterThan(0.5);
    expect(boardDrive(c, 'windsurf', 0, WIND, false).sailTrim).toBe(0);
  });

  it('models the wind window as a quarter sphere', () => {
    expect(kiteWindowPower(0, 0)).toBeGreaterThan(1.3); // deep in the power zone
    // Parked at the edge where the bar puts it, at the riding height: a parked kite pulls.
    expect(kiteParkingEdge(0.6)).toBeCloseTo(71.6, 6);
    expect(kiteParkingEdge(1)).toBeLessThan(kiteParkingEdge(0)); // bar in: parked deeper
    expect(kiteWindowPower(kiteParkingEdge(0.6), 35)).toBeCloseTo(0.65, 1);
    expect(kiteWindowPower(kiteParkingEdge(0.6), 60)).toBeLessThan(kiteWindowPower(kiteParkingEdge(0.6), 35)); // higher, less
    expect(kiteWindowPower(0, 90)).toBeCloseTo(0); // zenith
    expect(kiteWindowPower(90, 20)).toBeLessThan(kiteWindowPower(0, 20) * 0.5); // right at the edge
    const z = kiteWindowXY(0, 90);
    expect(z.x).toBeCloseTo(0);
    expect(z.y).toBeCloseTo(1);
    const edge = kiteWindowXY(90, 30);
    expect(edge.x * edge.x + edge.y * edge.y).toBeCloseTo(1);
  });

  it('flags the kite flown on the wrong side of the window', () => {
    expect(kiteSideMatch(-36, 0, WIND)).toBeCloseTo(1);
    expect(kiteSideMatch(60, 0, WIND)).toBeLessThan(0.3);
  });

  it('walks on foot with W/S and turns with A/D, leaving the sheet alone', () => {
    const c: HelmControlState = { ...up, rigDown: true, main: { deploy: 0, sheet: 0.4, side: 0 } };
    const ctx = { dt: 0.05, headingDeg: 0, windDirectionDeg: WIND, autoTrim: false, kind: 'windsurf' as const, walking: true };
    const fwd = stepBoard(c, { ...NO_KEYS, powerUp: true, left: true }, ctx);
    expect(fwd.walk).toBe(1);
    expect(fwd.rudder).toBe(-1);
    expect(fwd.main.sheet).toBe(0.4);
    const back = stepBoard(c, { ...NO_KEYS, powerDown: true }, ctx);
    expect(back.walk).toBe(-1);
    expect(back.rudder).toBe(0);
    const riding = stepBoard(fwd, { ...NO_KEYS, powerUp: true }, { ...ctx, walking: false });
    expect(riding.walk).toBe(0);
    expect(riding.main.sheet).toBeGreaterThan(0.4);
  });

  it('in the air Q/E choose the side the kite is redirected to', () => {
    const ctx = { dt: 0.05, headingDeg: 0, windDirectionDeg: WIND, autoTrim: false, kind: 'kite' as const, airborne: true };
    expect(stepBoard({ ...up }, { ...NO_KEYS, e: true }, ctx).kitePos).toBeCloseTo(0.65);
    expect(stepBoard({ ...up }, { ...NO_KEYS, q: true }, ctx).kitePos).toBeCloseTo(-0.65);
    expect(stepBoard({ ...up }, NO_KEYS, ctx).kitePos).toBeCloseTo(optimalKitePos(0, WIND), 5);
  });
});
