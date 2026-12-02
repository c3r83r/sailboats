import { BoatState } from '../../../store/simulation/simulation.models';
import { VESSELS } from '../vessels/vessel-catalog';
import { FOIL_LUFF_DEG, foilDeckInfo, foilHint, foilTooHigh, pumpUseful, splashdownText } from './foil-helm';
import { betaOf, computeDrive, freshControls } from './helm-model';

function boat(over: Partial<BoatState>): BoatState {
  return { boatId: 'b', x: 0, y: 0, heading: 0, speed: 0, rudder: 0, sailTrim: 0, anchored: false, ...over } as BoatState;
}

describe('foil helm', () => {
  it("lets a foiling boat's hard-sheeted sails draw in its own wind, from far forward", () => {
    const sheetedIn = { ...freshControls(), main: { deploy: 1, sheet: 1, side: 0 }, jib: { deploy: 1, sheet: 1, side: 0 } };
    const apparent = 205; // blowing toward 205 deg: from 25 deg off the bow, as at speed on a reach
    expect(betaOf(0, apparent)).toBeCloseTo(25, 5);
    const cat = VESSELS.foilcat;
    // Judged by the boat's no-go angle the sails would flog (and the deck blink between flying and not)...
    expect(computeDrive(sheetedIn, 0, apparent, true, cat.noGoDeg).sailTrim).toBe(0);
    // ...up on the foil they draw.
    expect(computeDrive(sheetedIn, 0, apparent, true, Math.min(cat.noGoDeg, FOIL_LUFF_DEG)).sailTrim).toBeGreaterThan(0.5);
  });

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

  it('coaches the take-off: pumping in rhythm on every foil that pumps, the speed to reach otherwise', () => {
    const slow = foilDeckInfo(VESSELS.wingfoil, boat({ speed: 0.3 }))!;
    expect(foilHint(slow, 'rig')).toBe(
      'Pompuj w rytm wskaźnika (Shift, co 0,6 s), żeby wejść na foil przy słabszym wietrze — start od ok. 4,0 kn prędkości.',
    );
    const moth = foilDeckInfo(VESSELS.moth, boat({ speed: 0.3 }))!;
    expect(foilHint(moth, 'sails')).toContain('Pompuj w rytm wskaźnika (Shift, co 1 s)');
    expect(foilHint(moth, 'sails')).toContain('4,8 kn');
    expect(foilHint(foilDeckInfo(VESSELS.kitefoil, boat({ speed: 0.3 }))!, 'kite')).toContain('Shift, co 0,65 s');
    expect(foilHint(foilDeckInfo(VESSELS.foilcat, boat({ speed: 0.3 }))!, 'sails')).toContain('Shift, co 1,4 s');
    const nearly = foilDeckInfo(VESSELS.moth, boat({ speed: 1.0 }))!;
    expect(foilHint(nearly, 'sails')).toBe(
      'Foil już niesie (69%) — jeszcze trochę prędkości do startu przy 4,8 kn: pompuj w rytm (Shift, co 1 s).',
    );
    // The Ultim is far too big to pump: the deck says so and offers no pumping.
    const tri = foilDeckInfo(VESSELS.foiltri, boat({ speed: 0.5 }))!;
    expect(tri.pumps).toBe(false);
    expect(tri.rhythm).toBeNull();
    expect(foilHint(tri, 'sails')).toBe('Start na foil od ok. 14,0 kn prędkości: półwiatr i dociągnięte szoty (za duży, by go pompować).');
    expect(foilHint(foilDeckInfo(VESSELS.foiltri, boat({ speed: 3 }))!, 'sails')).not.toContain('pompuj');
  });

  it('tells when pumping helps: before the take-off and flying slowly, not at speed nor for the Ultim', () => {
    const moth = (over: Partial<BoatState>) => foilDeckInfo(VESSELS.moth, boat(over))!;
    expect(moth({}).rhythm).toEqual(VESSELS.moth.pump);
    expect(pumpUseful(moth({ speed: 0.5 }))).toBe(true);
    expect(pumpUseful(moth({ speed: 1.0, foiling: true, rideHeight: 1 }))).toBe(true);
    expect(pumpUseful(moth({ speed: 1.6, foiling: true, rideHeight: 1 }))).toBe(false); // past 1.3 x the take-off
    expect(pumpUseful(moth({ speed: 0.5, splashdown: 'ventilated' }))).toBe(false);
    expect(pumpUseful(foilDeckInfo(VESSELS.foiltri, boat({ speed: 0.5 }))!)).toBe(false);
    // Slow on the foil (a lull) the deck says to pump; at speed nothing.
    expect(foilHint(moth({ speed: 1.0, foiling: true, rideHeight: 1 }), 'sails')).toBe(
      'Zwalniasz — pompuj w rytm (Shift, co 1 s), żeby foil przeniósł cię przez dziurę w wietrze (ląduje poniżej ok. 3,4 kn).',
    );
    expect(foilHint(moth({ speed: 2.5, foiling: true, rideHeight: 1 }), 'sails')).toBe('');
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
