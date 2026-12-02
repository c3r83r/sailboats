import { BoatState, HelmControlState } from '../../../store/simulation/simulation.models';
import { AircraftKind } from '../vessels/vessel-catalog';
import { freshControls } from './helm-model';
import {
  AIR_KNOTS_PER_UNIT,
  AIR_LEVER_RATE,
  AircraftKeys,
  aircraftHint,
  aircraftHud,
  neutralAircraft,
  stepAircraft,
} from './aircraft-helm';

const NONE: AircraftKeys = { left: false, right: false, ahead: false, back: false, up: false, down: false };

function hold(kind: AircraftKind, controls: HelmControlState, keys: Partial<AircraftKeys>, seconds: number): HelmControlState {
  let c = controls;
  const steps = Math.round(seconds / 0.04);
  for (let i = 0; i < steps; i++) {
    c = stepAircraft(c, kind, { ...NONE, ...keys }, 0.04);
  }
  return c;
}

const fresh = (): HelmControlState => ({ ...freshControls(), throttle: 0, lift: 0 });

describe('aircraft helm', () => {
  it('moves the helicopter and floatplane levers on W / S and leaves them there (X: back to a hover / idle)', () => {
    const heli = hold('helicopter', fresh(), { ahead: true }, 0.48);
    expect(heli.throttle).toBeCloseTo(0.48 * AIR_LEVER_RATE, 5);
    expect(hold('helicopter', heli, {}, 3).throttle).toBeCloseTo(heli.throttle as number, 9);
    expect(hold('helicopter', fresh(), { back: true }, 5).throttle).toBe(-1); // flies backwards, slowly
    expect(neutralAircraft(heli, 'helicopter').throttle).toBe(0);
    const plane = hold('floatplane', fresh(), { ahead: true }, 5);
    expect(plane.throttle).toBe(1);
    expect(hold('floatplane', plane, { back: true }, 5).throttle).toBe(0); // no reverse on a plane
    expect(neutralAircraft(plane, 'floatplane').throttle).toBe(0);
  });

  it('springs the collective and the elevator back when let go: hold the height / fly level', () => {
    for (const kind of ['helicopter', 'floatplane'] as AircraftKind[]) {
      const up = hold(kind, fresh(), { up: true }, 1);
      expect(up.lift).toBe(1);
      const down = hold(kind, fresh(), { down: true }, 1);
      expect(down.lift).toBe(-1);
      expect(hold(kind, up, {}, 1).lift).toBe(0);
    }
  });

  it('burns and vents the balloon only while a key is held, on Space / Shift and W / S alike', () => {
    expect(stepAircraft(fresh(), 'balloon', { ...NONE, up: true }, 0.04).lift).toBe(1);
    expect(stepAircraft(fresh(), 'balloon', { ...NONE, ahead: true }, 0.04).lift).toBe(1);
    expect(stepAircraft(fresh(), 'balloon', { ...NONE, down: true }, 0.04).lift).toBe(-1);
    expect(stepAircraft(fresh(), 'balloon', { ...NONE, back: true }, 0.04).lift).toBe(-1);
    expect(stepAircraft({ ...fresh(), lift: 1 }, 'balloon', NONE, 0.04).lift).toBe(0);
  });

  it('gives the paragliders a speed bar and brakes (sprung), big ears and the paramotor a throttle lever', () => {
    expect(hold('paraglider', fresh(), { ahead: true }, 1).throttle).toBe(1);
    expect(hold('paraglider', fresh(), { back: true }, 1).throttle).toBe(-1);
    expect(hold('paraglider', hold('paraglider', fresh(), { back: true }, 1), {}, 1).throttle).toBe(0);
    expect(stepAircraft(fresh(), 'paraglider', { ...NONE, down: true }, 0.04).lift).toBe(-1);
    const gas = hold('paramotor', fresh(), { up: true }, 0.8);
    expect(gas.lift).toBeCloseTo(0.8 * AIR_LEVER_RATE, 5);
    expect(hold('paramotor', gas, {}, 2).lift).toBeCloseTo(gas.lift as number, 9);
    expect(hold('paramotor', gas, { down: true }, 5).lift).toBe(0);
    expect(neutralAircraft({ ...gas, lift: 0.7 }, 'paramotor').lift).toBe(0);
  });

  it('turns on A / D, centring when let go, and never anchors, sails or runs an outboard', () => {
    const c = hold('floatplane', { ...fresh(), anchored: true, engineOn: true, sailTrim: 0.7 }, { right: true }, 1);
    expect(c.rudder).toBe(1);
    expect(c.anchored).toBe(false);
    expect(c.engineOn).toBe(false);
    expect(c.sailTrim).toBe(0);
    expect(hold('floatplane', c, {}, 1).rudder).toBe(0);
  });

  it('survives broken input', () => {
    const c = stepAircraft({ ...fresh(), rudder: NaN, throttle: Infinity, lift: NaN }, 'helicopter', NONE, 0.04);
    expect([c.rudder, c.throttle, c.lift].every(Number.isFinite)).toBe(true);
  });
});

describe('aircraft read-outs', () => {
  const boat = (b: Partial<BoatState>): Partial<BoatState> => ({ boatId: 'a', x: 0, y: 0, heading: 0, speed: 0, rudder: 0, sailTrim: 0, ...b });

  it('reads the height in metres, the climb in m/s and the speeds in knots on the wind scale', () => {
    const hud = aircraftHud('helicopter', boat({ flying: true, altitude: 42.4, climb: 2.31, airspeed: 6.2, speed: 6.5, power: 1 }), fresh());
    expect(hud.state).toBe('air');
    expect(hud.stateText).toBe('W powietrzu');
    expect(hud.altitude).toBeCloseTo(42.4, 6);
    expect(hud.climbText).toBe('↑ 2.3 m/s');
    expect(hud.airspeed).toBeCloseTo(6.2 * AIR_KNOTS_PER_UNIT, 6);
    expect(hud.groundSpeed).toBeCloseTo(65, 6);
    expect(hud.powerLabel).toBe('Wirnik');
    expect(aircraftHud('balloon', boat({ flying: true, climb: -1.25 }), fresh()).climbText).toBe('↓ 1.3 m/s');
  });

  it('tells the ground, the water, a stall and a wreck apart and warns of them', () => {
    expect(aircraftHud('floatplane', boat({ onWater: true }), fresh()).state).toBe('water');
    expect(aircraftHud('helicopter', boat({}), fresh()).state).toBe('ground');
    const stall = aircraftHud('floatplane', boat({ flying: true, stalled: true, airspeed: 3.5 }), fresh());
    expect(stall.state).toBe('stall');
    expect(stall.warn).toContain('Przeciągnięcie');
    expect(aircraftHint('floatplane', stall)).toBe(stall.warn);
    expect(aircraftHud('balloon', boat({ sunk: true }), fresh()).state).toBe('wreck');
    expect(aircraftHud('helicopter', boat({ flying: true, altitude: 12, climb: -5 }), fresh()).warn).toContain('Za szybko');
    expect(aircraftHud('floatplane', boat({ flying: true, altitude: 50, airspeed: 4.2 }), fresh()).warn).toContain('Mała prędkość');
  });

  it("words each craft's own controls", () => {
    expect(aircraftHud('helicopter', boat({}), { ...fresh(), throttle: 0 }).leverText).toBe('zawis');
    expect(aircraftHud('helicopter', boat({}), { ...fresh(), throttle: -0.5 }).leverText).toBe('wstecz 50%');
    expect(aircraftHud('helicopter', boat({}), { ...fresh(), lift: 0 }).liftText).toBe('trzyma wysokość');
    expect(aircraftHud('floatplane', boat({}), { ...fresh(), throttle: 0.8 }).leverText).toBe('80%');
    expect(aircraftHud('floatplane', boat({}), { ...fresh(), lift: 0 }).liftText).toBe('lot poziomy');
    expect(aircraftHud('paraglider', boat({}), { ...fresh(), throttle: -1 }).leverText).toBe('hamulce');
    expect(aircraftHud('paraglider', boat({}), { ...fresh(), lift: -1 }).liftText).toBe('założone');
    expect(aircraftHud('paramotor', boat({}), { ...fresh(), lift: 0.35 }).liftText).toBe('35%');
    const balloon = aircraftHud('balloon', boat({ heat: 0.62, power: 1 }), { ...fresh(), lift: 1 });
    expect(balloon.liftText).toBe('palnik');
    expect(balloon.heat).toBeCloseTo(0.62, 6);
    expect(balloon.leverLabel).toBe('');
    expect(aircraftHud('paraglider', boat({ wing: 0.5 }), fresh()).wing).toBe(0.5);
    expect(aircraftHud('helicopter', boat({ wing: 0.5 }), fresh()).wing).toBeNull();
  });

  it('hints what to do next', () => {
    const still = aircraftHud('helicopter', boat({ power: 0 }), fresh());
    expect(aircraftHint('helicopter', still)).toContain('rozkręca wirnik');
    expect(aircraftHint('helicopter', aircraftHud('helicopter', boat({ power: 0.5 }), fresh()))).toContain('się rozkręca');
    expect(aircraftHint('paraglider', aircraftHud('paraglider', boat({ onWater: true }), fresh()))).toContain('wiosłuj');
    expect(aircraftHint('balloon', aircraftHud('balloon', boat({}), fresh()))).toContain('palnik');
    expect(aircraftHint('floatplane', aircraftHud('floatplane', boat({ onWater: true, speed: 5, airspeed: 5 }), fresh()))).toContain('Spacja');
  });
});
