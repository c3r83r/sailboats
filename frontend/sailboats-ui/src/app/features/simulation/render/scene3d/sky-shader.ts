import * as THREE from 'three';
import { Environment, smoothstep } from '../weather-visuals';

/** The sky sphere follows the camera; it must stay inside the camera's far plane. */
export const SKY_RADIUS = 300;
/** Sun disc: angular radius (rad, about twice the real one so it reads on screen) and its soft rim. */
const SUN_DISC = 0.0085;
const SUN_RIM = 0.003;
/** Disc brightness over the sky (HDR on high: it blooms; clipped to white on medium). */
const SUN_DISC_GAIN = 5;
/** Height of the horizon haze band (sine of the elevation) in clear air, and how much fog and cloud add to it. */
const HAZE_CLEAR = 0.035;
const HAZE_OVERCAST = 0.1;
const HAZE_FOG = 0.55;
const HAZE_RAIN = 0.08;

/**
 * The sky's weather and light, beyond its colours (the uniforms of
 * {@link createSkyMaterial}; all 0..1 except `haze`).
 */
export interface SkyShading {
  /** Mie aureole round the sun, also the twilight glow once it has set. */
  glow: number;
  /** Aerosol in the air: a crisp (0) or milky, wide (1) glow. */
  turbid: number;
  /** Sun disc visibility (gone behind an overcast, in fog, below the horizon). */
  disc: number;
  /** Sunset glow along the horizon toward the sun. */
  warmth: number;
  /** Belt of Venus: a pink band opposite the sun just after sunset / before sunrise. */
  twilight: number;
  /** The sun's bright patch showing through an overcast. */
  patch: number;
  /** Horizon haze band height (sine of the elevation where the fog colour has gone). */
  haze: number;
  /** Dark storm ceiling ({@link SkyMood.storm}). */
  storm: number;
}

export function createSkyShading(): SkyShading {
  return { glow: 0, turbid: 0, disc: 0, warmth: 0, twilight: 0, patch: 0, haze: HAZE_CLEAR, storm: 0 };
}

/**
 * The sky's look for this frame's environment: clear air shows the sun's
 * disc and aureole (wider and whiter in haze), a sunset glow toward the sun
 * and the belt of Venus opposite it; an overcast hides the disc and keeps
 * only a bright patch where the sun is; fog and rain raise the haze band;
 * `storm` darkens the ceiling. Allocation-free: fills and returns `out`.
 */
export function skyShading(env: Environment, storm: number, out: SkyShading): SkyShading {
  const el = env.sun.elevation;
  const fog = smoothstep(0.1, 0.8, env.fog);
  const clear = (1 - env.overcast) * (1 - fog);
  out.turbid = Math.min(1, 0.15 + 0.6 * env.overcast + 0.8 * fog + 0.25 * env.rain);
  // The glow lingers after sunset (twilight) and fades by nautical dusk.
  out.glow = smoothstep(-0.16, 0.02, el) * clear * (0.35 + 0.3 * out.turbid);
  out.disc = smoothstep(-0.015, 0.02, el) * Math.pow(1 - env.overcast, 1.5) * (1 - fog);
  out.warmth = env.warmth * (1 - fog);
  out.twilight = smoothstep(-0.14, -0.03, el) * (1 - smoothstep(0, 0.12, el)) * clear;
  out.patch = env.daylight * smoothstep(0, 0.15, el) * smoothstep(0.3, 0.8, env.overcast) * (1 - fog) * (1 - 0.7 * storm);
  out.haze = HAZE_CLEAR + HAZE_OVERCAST * env.overcast + HAZE_FOG * fog + HAZE_RAIN * env.rain;
  out.storm = Math.max(0, Math.min(1, storm));
  return out;
}

export interface SkyUniforms {
  [name: string]: THREE.IUniform;
  uSunDir: THREE.IUniform<THREE.Vector3>;
  uZenith: THREE.IUniform<THREE.Color>;
  uHorizon: THREE.IUniform<THREE.Color>;
  uSunColor: THREE.IUniform<THREE.Color>;
  uGlow: THREE.IUniform<number>;
  uTurbid: THREE.IUniform<number>;
  uDisc: THREE.IUniform<number>;
  uWarmth: THREE.IUniform<number>;
  uTwilight: THREE.IUniform<number>;
  uPatch: THREE.IUniform<number>;
  uHaze: THREE.IUniform<number>;
  uStorm: THREE.IUniform<number>;
}

/** Copies {@link SkyShading} into the sky material's uniforms. */
export function applySkyShading(u: SkyUniforms, s: SkyShading): void {
  u.uGlow.value = s.glow;
  u.uTurbid.value = s.turbid;
  u.uDisc.value = s.disc;
  u.uWarmth.value = s.warmth;
  u.uTwilight.value = s.twilight;
  u.uPatch.value = s.patch;
  u.uHaze.value = s.haze;
  u.uStorm.value = s.storm;
}

/**
 * The whole sky dome in one cheap analytic pass (a sphere round the camera,
 * coloured by direction alone, so it has no seams from the horizon to the
 * zenith). The colours come from the environment's palette (zenith and the
 * fog colour at the horizon, both tuned per hour and weather), shaped like
 * Rayleigh / Mie scattering:
 *
 * - the zenith colour pales toward the horizon with the optical depth of air
 *   along the view (a Kasten-Young-like air mass), so the sky is deep blue
 *   overhead and milky near the horizon;
 * - a Henyey-Greenstein aureole round the sun (and its afterglow at
 *   twilight), a sunset glow along the horizon toward the sun, the pink belt
 *   of Venus opposite it, the sun's disc;
 * - a haze band in exactly the fog colour at the horizon (taller in fog and
 *   rain), so the fogged sea melts into the sky; a storm darkens the ceiling.
 *
 * `simple` (the low quality level) keeps only the gradient, the haze and the
 * storm (the sun is a sprite there). Output goes through three's colour space
 * conversion but not tone mapping, exactly like the fog colour, so the
 * horizon matches the fogged sea on every quality level.
 */
export function createSkyMaterial(simple: boolean): THREE.ShaderMaterial {
  const uniforms: SkyUniforms = {
    uSunDir: { value: new THREE.Vector3(0, 1, 0) },
    uZenith: { value: new THREE.Color() },
    uHorizon: { value: new THREE.Color() },
    uSunColor: { value: new THREE.Color(1, 1, 1) },
    uGlow: { value: 0 },
    uTurbid: { value: 0 },
    uDisc: { value: 0 },
    uWarmth: { value: 0 },
    uTwilight: { value: 0 },
    uPatch: { value: 0 },
    uHaze: { value: HAZE_CLEAR },
    uStorm: { value: 0 },
  };
  const mat = new THREE.ShaderMaterial({
    side: THREE.BackSide,
    fog: false,
    depthWrite: false,
    toneMapped: false,
    uniforms,
    vertexShader: SKY_VERTEX,
    fragmentShader: SKY_FRAGMENT,
  });
  setSkySimple(mat, simple);
  return mat;
}

/** Switches the sky between the full (medium / high) and the simple (low) shader. */
export function setSkySimple(mat: THREE.ShaderMaterial, simple: boolean): void {
  if (!!mat.defines?.['SKY_SIMPLE'] === simple) {
    return;
  }
  mat.defines = simple ? { SKY_SIMPLE: 1 } : {};
  mat.needsUpdate = true;
}

const SKY_VERTEX = /* glsl */ `
  varying vec3 vDir;
  void main() {
    vDir = position; // the sphere is centred on the eye: its points are view directions
    gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
  }
`;

const SKY_FRAGMENT = /* glsl */ `
  uniform vec3 uSunDir;
  uniform vec3 uZenith;
  uniform vec3 uHorizon;
  uniform vec3 uSunColor;
  uniform float uHaze;
  uniform float uStorm;
  #ifndef SKY_SIMPLE
  uniform float uGlow;
  uniform float uTurbid;
  uniform float uDisc;
  uniform float uWarmth;
  uniform float uTwilight;
  uniform float uPatch;
  #endif
  varying vec3 vDir;

  void main() {
    vec3 dir = normalize(vDir);
    float h = max(dir.y, 0.0);
    // Air mass along the view: 1 at the zenith, ~40 at the horizon. The optical
    // depth it builds up pales the zenith colour into the horizon colour.
    float airmass = 1.0 / (h + 0.025 * exp(-11.0 * h));
    float depth = 1.0 - exp(-0.11 * (airmass - 1.0));
    vec3 sky = mix(uZenith, uHorizon, depth);
    // A storm: a dark, low ceiling overhead (the horizon keeps the fog colour).
    sky *= 1.0 - 0.45 * uStorm * (1.0 - depth);
    float haze = 1.0 - smoothstep(0.0, uHaze, h);

    #ifndef SKY_SIMPLE
    float cosT = dot(dir, uSunDir);
    // Mie: Henyey-Greenstein forward scattering round the sun, wider in haze,
    // brighter through more air; normalised to 1 at the sun.
    float g = 0.8 - 0.2 * uTurbid;
    float hg = (1.0 - g * g) / pow(max(1.0 + g * g - 2.0 * g * cosT, 1e-4), 1.5);
    float mie = hg * (1.0 - g) * (1.0 - g) / (1.0 + g);
    float wide = 0.5 + 0.5 * cosT;
    wide *= wide;
    vec3 glow = uSunColor * (uGlow * (mie * (0.6 + 0.4 * depth) + 0.12 * wide * depth) + uPatch * (0.22 * mie + 0.12 * wide));
    // Sunset: a glow along the horizon toward the sun, the pink belt of Venus opposite.
    vec2 flatDir = dir.xz / max(length(dir.xz), 1e-4);
    vec2 flatSun = uSunDir.xz / max(length(uSunDir.xz), 1e-4);
    float toward = 0.5 + 0.5 * dot(flatDir, flatSun);
    glow += uSunColor * vec3(1.0, 0.55, 0.3) * (uWarmth * 0.5 * exp(-7.0 * h) * toward * toward);
    float belt = smoothstep(0.02, 0.1, h) * (1.0 - smoothstep(0.12, 0.38, h));
    float anti = 1.0 - toward;
    sky = mix(sky, vec3(0.5, 0.3, 0.36), uTwilight * 0.45 * belt * anti * anti);
    #endif

    // Horizon haze in the fog colour: the fogged sea melts into the sky.
    sky = mix(sky, uHorizon, haze);

    #ifndef SKY_SIMPLE
    // The glow shines on into the haze (a bright horizon under the setting
    // sun), fading out just below the horizon, over the far sea.
    sky += glow * (1.0 - 0.6 * haze) * smoothstep(-0.03, 0.0, dir.y);

    // The sun's disc (limb-darkened), dimmed as it sinks into the haze.
    float ang = length(dir - uSunDir);
    float disc = 1.0 - smoothstep(${SUN_DISC.toFixed(4)}, ${(SUN_DISC + SUN_RIM).toFixed(4)}, ang);
    float limb = 1.0 - 0.35 * (ang / ${(SUN_DISC + SUN_RIM).toFixed(4)});
    sky += uSunColor * (disc * limb * uDisc * (1.0 - 0.9 * haze) * ${SUN_DISC_GAIN.toFixed(1)});
    #endif

    gl_FragColor = vec4(max(sky, 0.0), 1.0);
    #include <colorspace_fragment>
    // Dither (interleaved gradient noise): no banding in the smooth gradient.
    gl_FragColor.rgb += (fract(52.9829189 * fract(dot(gl_FragCoord.xy, vec2(0.06711056, 0.00583715)))) - 0.5) / 255.0;
  }
`;
