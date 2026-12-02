import { BoatState } from '../../../store/simulation/simulation.models';
import { VESSELS } from '../vessels/vessel-catalog';
import { foilDeckInfo, foilHint, foilTooHigh, splashdownText } from './foil-helm';

function boat(over: Partial<BoatState>): BoatState {
  return { boatId: 'b', x: 0, y: 0, heading: 0, speed: 0, rudder: 0, sailTrim: 0, anchored: false, ...over } as BoatState;
}

describe('foil helm', () => {
  it('reads the foil off the snapshot: up or not, the height, the lift share, the speeds in HUD knots', () => {
    expect(foilDeckInfo(VESSELS.windsurf, boat({}))).toBeNull();
    const down = foilDeckInfo(VESSELS.windfoil, boat({ speed: 0.55 }))!;
    expect(down.foiling).toBe(false);
    expect(down.height).toBe(0);
    expect(down.lift).toBeCloseTo(0.25, 6);
    expect(down.takeoffKnots).toBeCloseTo(4.4, 6);
    expect(down.touchdownKnots).toBeCloseTo(3.2, 6);
    expect(down.pumps).toBe(true);
    const up = foilDeckInfo(VESSELS.moth, boat({ speed: 3, foiling: true, rideHeight: 0.98 }))!;
    expect(up.foiling).toBe(true);
    expect(up.height).toBe(0.98);
    expect(up.breach).toBe(1.5);
    expect(foilDeckInfo(VESSELS.moth, boat({ rideHeight: NaN }))!.height).toBe(0);
    expect(foilDeckInfo(VESSELS.wingfoil, boat({ wingSize: 6.5 }))!.wingSize).toBe(6.5);
    expect(foilDeckInfo(VESSELS.wingfoil, boat({}))!.wingSize).toBeNull();
  });

  it('warns before the foil breaks the surface, not at the ride height', () => {
    const at = (h: number) => foilDeckInfo(VESSELS.windfoil, boat({ speed: 2, foiling: true, rideHeight: h }))!;
    expect(foilTooHigh(at(0.6))).toBe(false);
    expect(foilTooHigh(at(0.85))).toBe(true);
    expect(foilHint(at(0.6), 'rig')).toBe('');
    expect(foilHint(at(0.85), 'rig')).toContain('dziób (Q)');
    expect(foilHint(at(0.85), 'kite')).toContain('bar');
    expect(foilHint(at(0.85), 'sails')).toContain('grota');
  });

  it('coaches the take-off: pumping on the pumped boards, the speed to reach otherwise', () => {
    const slow = foilDeckInfo(VESSELS.wingfoil, boat({ speed: 0.3 }))!;
    expect(foilHint(slow, 'rig')).toContain('Pompuj');
    const moth = foilDeckInfo(VESSELS.moth, boat({ speed: 0.3 }))!;
    expect(foilHint(moth, 'sails')).toContain('4,8 kn');
    const nearly = foilDeckInfo(VESSELS.moth, boat({ speed: 1.0 }))!;
    expect(foilHint(nearly, 'sails')).toContain('Foil już niesie (69%)');
  });

  it('explains each splash-down', () => {
    expect(splashdownText('ventilated', 'rig')).toContain('Za ostry skręt');
    expect(splashdownText('breach', 'sails')).toContain('grota');
    expect(splashdownText('grounded', 'rig')).toContain('dno');
    expect(splashdownText('nosedive', 'sails')).toContain('trimaran');
    expect(splashdownText(null, 'rig')).toBe('');
    const crashed = foilDeckInfo(VESSELS.kitefoil, boat({ splashdown: 'breach' }))!;
    expect(foilHint(crashed, 'kite')).toBe(splashdownText('breach', 'kite'));
  });
});
