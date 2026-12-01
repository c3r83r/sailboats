import * as THREE from 'three';
import { Waterway } from '../../../../store/simulation/simulation.models';
import { lateralMarkCharacter, lateralMarkPhase, lightIntensity } from '../light-character';
import { computeEnvironment, createEnvironment } from '../weather-visuals';
import { ChannelMarks } from './channel-marks';
import { FrameContext } from './scene-types';
import { WaveField } from './wave-field';

describe('ChannelMarks night lights (handbook p. 65)', () => {
  beforeAll(() => {
    // jsdom has no 2D canvas; the lamp texture must cope with a null context.
    jest.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue(null);
  });

  afterAll(() => {
    jest.restoreAllMocks();
  });

  const SEED = 31;
  const way: Waterway = {
    id: 'w-7',
    from: 'a',
    to: 'b',
    points: [
      { x: 10, y: 20 },
      { x: 10, y: 4 },
    ],
    marks: [
      { x: 10.6, y: 16, side: 'starboard' },
      { x: 9.4, y: 16, side: 'port' },
      { x: 10.6, y: 9, side: 'starboard' },
    ],
  };

  const frame = (t: number, lamps: number): FrameContext => {
    const waves = new WaveField();
    waves.setWind(90, 5);
    const env = computeEnvironment(null, createEnvironment());
    env.lampsOn = lamps;
    return {
      t,
      dt: 1 / 60,
      focusX: 10,
      focusY: 12,
      windDirection: 90,
      windStrength: 5,
      waves,
      env,
      weather: null,
      cloudAge: 0,
      newStrikes: [],
      quality: 'low',
      worldWidth: 30,
      camera: new THREE.PerspectiveCamera(),
    };
  };

  const sprites = (marks: ChannelMarks) => marks.lamps.children as THREE.Sprite[];
  const isRed = (s: THREE.Sprite) => (s.material as THREE.SpriteMaterial).color.r > 0.9 && (s.material as THREE.SpriteMaterial).color.g < 0.5;

  it('gives every mark a lamp: red on the cans, green on the cones', () => {
    const scene = new THREE.Scene();
    const marks = new ChannelMarks(scene);
    marks.build([way], SEED);
    const lamps = sprites(marks);
    expect(lamps.length).toBe(3);
    expect(lamps.filter(isRed).length).toBe(2);
    const green = lamps.find((s) => !isRed(s))!;
    expect((green.material as THREE.SpriteMaterial).color.g).toBeGreaterThan(0.9);
    for (const s of lamps) {
      const mat = s.material as THREE.SpriteMaterial;
      expect(mat.blending).toBe(THREE.AdditiveBlending);
      expect(mat.sizeAttenuation).toBe(false); // a point of light at any distance
    }
    marks.dispose();
    expect(scene.children.length).toBe(0);
  });

  it('stays dark by day', () => {
    const scene = new THREE.Scene();
    const marks = new ChannelMarks(scene);
    marks.build([way], SEED);
    for (let t = 0; t < 4; t += 0.1) {
      marks.update(frame(t, 0));
      expect(marks.lamps.visible).toBe(false);
      expect(sprites(marks).some((s) => s.visible)).toBe(false);
    }
    marks.dispose();
  });

  it('flashes each lamp at night by its character and phase, on top of its mark', () => {
    const scene = new THREE.Scene();
    const marks = new ChannelMarks(scene);
    marks.build([way], SEED);
    // Sprites are created in mark order within the waterway.
    const lamps = sprites(marks);
    const expected = way.marks.map((m, i) => {
      const c = lateralMarkCharacter(m.side === 'starboard');
      return { c, phase: lateralMarkPhase(SEED, way.id, i, c) };
    });
    const lit = [0, 0, 0];
    const phases = new Set(expected.map((e) => e.phase.toFixed(3)));
    expect(phases.size).toBe(3); // the marks don't blink in step
    for (let t = 0; t < 4; t += 0.05) {
      marks.update(frame(t, 1));
      expect(marks.lamps.visible).toBe(true);
      lamps.forEach((s, i) => {
        const on = lightIntensity(expected[i].c, t, expected[i].phase) > 0.02;
        expect(s.visible).toBe(on);
        if (on) {
          lit[i]++;
          // Rides on the mark: right above it, a little over the water.
          expect(Math.hypot(s.position.x - way.marks[i].x, s.position.z - way.marks[i].y)).toBeLessThan(0.1);
          expect(s.position.y).toBeGreaterThan(0.1);
        }
      });
    }
    // Fl 4s: a short flash every cycle, dark the rest of the time.
    for (const n of lit) {
      expect(n).toBeGreaterThan(0);
      expect(n).toBeLessThan(80 / 2);
    }
    marks.dispose();
  });

  it('hides lamps beyond the fog', () => {
    const scene = new THREE.Scene();
    const marks = new ChannelMarks(scene);
    marks.build([way], SEED);
    for (let t = 0; t < 4; t += 0.05) {
      const f = frame(t, 1);
      f.focusX = 500;
      marks.update(f);
      expect(sprites(marks).some((s) => s.visible)).toBe(false);
    }
    marks.dispose();
  });
});
