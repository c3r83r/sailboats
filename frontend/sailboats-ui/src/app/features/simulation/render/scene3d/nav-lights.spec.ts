import * as THREE from 'three';
import { VesselClass } from '../../../../store/simulation/simulation.models';
import { DEG2RAD } from '../../shared/sim-math';
import { BoatModelFactory, createRigParams } from './boat-model-factory';
import { RigParams } from './boat-visual';
import { NAV_LIGHT_MOUNTS, NavLights, navLightSectors } from './nav-lights';

describe('navigation light sectors (handbook p. 81)', () => {
  const at = (deg: number) => navLightSectors(deg * DEG2RAD);

  it('shows both sidelights and the masthead light dead ahead, no stern light', () => {
    expect(at(0)).toEqual({ port: 1, starboard: 1, stern: 0, masthead: 1 });
  });

  it('gives each sidelight 112.5 degrees on its own side', () => {
    for (const deg of [10, 60, 90, 112]) {
      expect(at(deg).starboard).toBe(1);
      expect(at(deg).port).toBe(0);
      expect(at(-deg).port).toBe(1);
      expect(at(-deg).starboard).toBe(0);
    }
    // Abaft 112.5 degrees (+ a short fade) only the stern light shows.
    for (const deg of [120, 150, 180, -150, -120]) {
      expect(at(deg)).toEqual({ port: 0, starboard: 0, stern: 1, masthead: 0 });
    }
  });

  it('gives the stern light 135 degrees and the masthead light 225 degrees', () => {
    const count = (key: 'stern' | 'masthead') => {
      let n = 0;
      for (let deg = -180; deg < 180; deg += 0.5) {
        if (at(deg)[key] >= 1) n += 0.5;
      }
      return n;
    };
    expect(count('stern')).toBeCloseTo(135, -1);
    expect(count('masthead')).toBeCloseTo(225, -1);
  });

  it('fades over a few degrees past a sector edge and wraps any angle', () => {
    expect(at(2).port).toBeGreaterThan(0);
    expect(at(2).port).toBeLessThan(1);
    expect(at(5).port).toBe(0);
    expect(navLightSectors(4 * Math.PI + 0.3)).toEqual(navLightSectors(0.3));
    expect(navLightSectors(Number.NaN)).toEqual(at(0));
  });
});

describe('NavLights on the boats', () => {
  beforeAll(() => {
    jest.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue(null);
  });

  afterAll(() => {
    jest.restoreAllMocks();
  });

  const night = (p: RigParams, viewDeg: number): RigParams => {
    Object.assign(p, { lamps: 1, viewBearing: viewDeg * DEG2RAD, anchored: false, capsized: false, sunk: false, engineOn: false });
    return p;
  };
  const shown = (l: NavLights) => ({
    port: l.port.visible,
    starboard: l.starboard.visible,
    stern: l.stern.visible,
    masthead: l.masthead.visible,
    anchor: l.anchor.visible,
    ball: l.ball.visible,
  });

  it('puts red to port (-Z) and green to starboard (+Z), forward of the stern light', () => {
    for (const vessel of ['sloop', 'schooner', 'omega', 'jetski'] as VesselClass[]) {
      const lights = new BoatModelFactory().createBoat('n', false, vessel).lights as NavLights;
      expect(lights.port.position.z).toBeLessThan(0);
      expect(lights.starboard.position.z).toBeGreaterThan(0);
      expect((lights.port.material as THREE.SpriteMaterial).color.r).toBeGreaterThan(0.9);
      expect((lights.starboard.material as THREE.SpriteMaterial).color.g).toBeGreaterThan(0.9);
      expect(lights.port.position.x).toBeGreaterThan(lights.stern.position.x);
      expect(lights.anchor.position.y).toBeGreaterThan(lights.masthead.position.y);
      // Constant screen size: a far boat at night is still a point of light.
      expect((lights.port.material as THREE.SpriteMaterial).sizeAttenuation).toBe(false);
    }
  });

  it('boards carry no lights', () => {
    const factory = new BoatModelFactory();
    expect(NAV_LIGHT_MOUNTS.windsurf).toBeUndefined();
    expect(factory.createBoat('w', false, 'windsurf').lights).toBeNull();
    expect(factory.createBoat('k', false, 'kite').lights).toBeNull();
    factory.dispose();
  });

  it('sailing at night: sidelights by sector and the stern light; masthead light only under engine', () => {
    const factory = new BoatModelFactory();
    const visual = factory.createBoat('s', false, 'sloop');
    const lights = visual.lights as NavLights;
    const p = createRigParams();

    factory.updateRig(visual, night(p, 60)); // seen from the starboard bow
    expect(shown(lights)).toEqual({ port: false, starboard: true, stern: false, masthead: false, anchor: false, ball: false });
    factory.updateRig(visual, night(p, -60)); // port bow
    expect(shown(lights)).toEqual({ port: true, starboard: false, stern: false, masthead: false, anchor: false, ball: false });
    factory.updateRig(visual, night(p, 180)); // from astern (the chase camera)
    expect(shown(lights)).toEqual({ port: false, starboard: false, stern: true, masthead: false, anchor: false, ball: false });

    night(p, 30);
    p.engineOn = true;
    factory.updateRig(visual, p);
    expect(shown(lights)).toEqual({ port: false, starboard: true, stern: false, masthead: true, anchor: false, ball: false });
    p.viewBearing = Math.PI; // the masthead light does not show astern
    factory.updateRig(visual, p);
    expect(lights.masthead.visible).toBe(false);
    expect(lights.stern.visible).toBe(true);

    // By day nothing burns.
    p.lamps = 0;
    factory.updateRig(visual, p);
    expect(Object.values(shown(lights)).some(Boolean)).toBe(false);
    factory.dispose();
  });

  it('at anchor: one all-round white light at night, a black ball by day; nothing when capsized or sunk', () => {
    const factory = new BoatModelFactory();
    const visual = factory.createBoat('a', false, 'schooner');
    const lights = visual.lights as NavLights;
    const p = night(createRigParams(), 90);
    p.anchored = true;
    for (const deg of [0, 90, 180, -90]) {
      p.viewBearing = deg * DEG2RAD;
      factory.updateRig(visual, p);
      expect(shown(lights)).toEqual({ port: false, starboard: false, stern: false, masthead: false, anchor: true, ball: false });
    }
    p.lamps = 0;
    factory.updateRig(visual, p);
    expect(shown(lights)).toEqual({ port: false, starboard: false, stern: false, masthead: false, anchor: false, ball: true });
    p.capsized = true;
    factory.updateRig(visual, p);
    expect(lights.ball.visible).toBe(false);
    p.capsized = false;
    p.sunk = true;
    p.lamps = 1;
    factory.updateRig(visual, p);
    expect(Object.values(shown(lights)).some(Boolean)).toBe(false);
    factory.dispose();
  });

  it('the jet ski: sidelights and a stern light under way, one all-round light at anchor, no ball, lights on its deck', () => {
    const factory = new BoatModelFactory();
    const visual = factory.createBoat('j', false, 'jetski');
    const lights = visual.lights as NavLights;
    // They pitch with the deck (the bow lifts on the plane), not with the level body.
    expect(lights.group.parent).toBe(visual.hull.parent);
    const p = createRigParams();
    factory.updateRig(visual, night(p, 60));
    expect(shown(lights)).toEqual({ port: false, starboard: true, stern: false, masthead: false, anchor: false, ball: false });
    factory.updateRig(visual, night(p, 180));
    expect(shown(lights)).toEqual({ port: false, starboard: false, stern: true, masthead: false, anchor: false, ball: false });
    p.anchored = true;
    factory.updateRig(visual, p);
    expect(shown(lights)).toEqual({ port: false, starboard: false, stern: false, masthead: false, anchor: true, ball: false });
    p.lamps = 0;
    factory.updateRig(visual, p);
    expect(Object.values(shown(lights)).some(Boolean)).toBe(false); // no rig to hoist a ball in
    p.lamps = 1;
    p.anchored = false;
    p.capsized = true;
    factory.updateRig(visual, p);
    expect(Object.values(shown(lights)).some(Boolean)).toBe(false);
    factory.dispose();
  });
});
