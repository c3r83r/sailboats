import * as THREE from 'three';
import { WeatherState } from '../../../../store/simulation/simulation.models';
import { computeEnvironment, createEnvironment, sunPosition } from '../weather-visuals';
import { QUALITY_PROFILES } from './quality';
import { FrameContext } from './scene-types';
import { SkyDome } from './sky-dome';
import { createSkyShading, skyShading, SkyUniforms } from './sky-shader';
import { WaveField } from './wave-field';

function weather(p: Partial<WeatherState> & { timeOfDay: number }): WeatherState {
  return {
    gameMinutes: 600,
    regime: 'fair',
    windDirection: 30,
    windKnots: 6,
    gustKnots: 8,
    pressure: 1015,
    pressureTrend: 0,
    temperature: 18,
    cloudCover: 0.2,
    rain: 0,
    fog: 0,
    visibility: 60,
    waveHeight: 0.3,
    wavePeriod: 3,
    layers: { stratus: 0, altostratus: 0, cirrus: 0.2 },
    clouds: [],
    warnings: [],
    ...p,
  };
}

/** The evening hour when the sun stands at `elevation` (rad). */
function eveningAt(elevation: number): number {
  let best = 12;
  for (let t = 12; t < 24; t += 0.01) {
    if (Math.abs(sunPosition(t).elevation - elevation) < Math.abs(sunPosition(best).elevation - elevation)) {
      best = t;
    }
  }
  return best;
}

const shade = (w: WeatherState, storm = 0) => ({ ...skyShading(computeEnvironment(w, createEnvironment()), storm, createSkyShading()) });

describe('sky shading', () => {
  it('shows the sun with a crisp aureole and a thin haze in clear air', () => {
    const s = shade(weather({ timeOfDay: 13 }));
    expect(s.disc).toBeGreaterThan(0.9);
    expect(s.glow).toBeGreaterThan(0.3);
    expect(s.turbid).toBeLessThan(0.3);
    expect(s.haze).toBeLessThan(0.05);
    expect(s.patch).toBe(0);
    expect(s.twilight).toBe(0);
  });

  it('hides the sun behind an overcast but keeps its bright patch, and raises the haze', () => {
    const clear = shade(weather({ timeOfDay: 13 }));
    const s = shade(weather({ timeOfDay: 13, cloudCover: 0.95, rain: 0.5, layers: { stratus: 0.8, altostratus: 0.9, cirrus: 0 } }));
    expect(s.disc).toBeLessThan(0.1);
    expect(s.glow).toBeLessThan(clear.glow * 0.3);
    expect(s.patch).toBeGreaterThan(0.3);
    expect(s.haze).toBeGreaterThan(clear.haze);
    // A storm darkens the ceiling and dims the patch.
    const storm = shade(weather({ timeOfDay: 13, cloudCover: 0.95, rain: 0.5, layers: { stratus: 0.8, altostratus: 0.9, cirrus: 0 } }), 1);
    expect(storm.storm).toBe(1);
    expect(storm.patch).toBeLessThan(s.patch);
  });

  it('turns the sky to haze in thick fog', () => {
    const s = shade(weather({ timeOfDay: 9, fog: 0.95, visibility: 6, cloudCover: 0.9, layers: { stratus: 0.95, altostratus: 0, cirrus: 0 } }));
    expect(s.disc).toBe(0);
    expect(s.glow).toBe(0);
    expect(s.haze).toBeGreaterThan(0.5);
  });

  it('glows after sunset, with the belt of Venus, and goes dark at night', () => {
    const dusk = shade(weather({ timeOfDay: eveningAt(-0.06) }));
    expect(dusk.disc).toBe(0); // set
    expect(dusk.glow).toBeGreaterThan(0.05); // the afterglow
    expect(dusk.twilight).toBeGreaterThan(0.5);
    const sunset = shade(weather({ timeOfDay: eveningAt(0.03) }));
    expect(sunset.disc).toBeGreaterThan(0.5);
    expect(sunset.warmth).toBeGreaterThan(0.3);
    const night = shade(weather({ timeOfDay: 1 }));
    expect(night.glow).toBe(0);
    expect(night.disc).toBe(0);
    expect(night.twilight).toBe(0);
    expect(night.warmth).toBe(0);
  });
});

describe('SkyDome sky', () => {
  beforeAll(() => {
    jest.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue(null);
  });

  afterAll(() => {
    jest.restoreAllMocks();
  });

  function frame(w: WeatherState, camera: THREE.PerspectiveCamera): FrameContext {
    return {
      t: 1,
      dt: 1 / 60,
      focusX: 20,
      focusY: 20,
      windDirection: w.windDirection,
      windStrength: 6,
      waves: new WaveField(),
      env: computeEnvironment(w, createEnvironment()),
      weather: w,
      cloudAge: 0,
      newStrikes: [],
      quality: 'high',
      worldWidth: 40,
      camera,
    };
  }

  it('surrounds the camera, the full shader on medium / high and a gradient with a sun sprite on low', () => {
    const scene = new THREE.Scene();
    const sky = new SkyDome(scene);
    const camera = new THREE.PerspectiveCamera();
    camera.position.set(14, 3, 22);
    const dome = scene.children.find(
      (o) => (o as THREE.Mesh).isMesh && !!((o as THREE.Mesh).material as THREE.ShaderMaterial).uniforms?.['uZenith'],
    ) as THREE.Mesh;
    const mat = dome.material as THREE.ShaderMaterial;
    const u = mat.uniforms as SkyUniforms;
    const sprite = scene.children.find((o) => (o as THREE.Sprite).isSprite) as THREE.Sprite;
    const noon = weather({ timeOfDay: 13 });

    sky.setQuality(QUALITY_PROFILES.low);
    sky.update(frame(noon, camera));
    expect(mat.defines?.['SKY_SIMPLE']).toBeTruthy();
    expect(dome.position.equals(camera.position)).toBe(true); // the horizon at eye level
    expect(sprite.visible).toBe(true);

    sky.setQuality(QUALITY_PROFILES.high);
    camera.position.set(30, 5, 10);
    sky.update(frame(noon, camera));
    expect(mat.defines?.['SKY_SIMPLE']).toBeFalsy();
    expect(dome.position.equals(camera.position)).toBe(true);
    expect(sprite.visible).toBe(false); // the shader draws the sun
    expect(u.uDisc.value).toBeGreaterThan(0.9);
    // The haze at the horizon is exactly the fog colour (no seam with the sea).
    expect(u.uHorizon.value.equals((scene.fog as THREE.Fog).color)).toBe(true);

    // A thunderstorm: no sun, a dark ceiling.
    sky.update(frame(weather({ timeOfDay: 15, regime: 'thunderstorm', windKnots: 9, cloudCover: 0.85, rain: 0.8, layers: { stratus: 0.3, altostratus: 0.6, cirrus: 0 } }), camera));
    expect(u.uDisc.value).toBeLessThan(0.1);
    expect(u.uStorm.value).toBeGreaterThan(0.5);

    sky.dispose();
    expect(scene.children.length).toBe(0);
  });
});
