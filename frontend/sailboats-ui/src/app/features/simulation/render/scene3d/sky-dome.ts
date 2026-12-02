import * as THREE from 'three';
import { smoothstep } from '../weather-visuals';
import { AtmosphereSky } from './atmosphere-sky';
import { NightSkyLayer } from './night-sky-layer';
import { setSrgb } from './three-color';
import { QUALITY_PROFILES, QualityProfile } from './quality';
import { FOG_NEAR_FRACTION, FrameContext, HORIZON_COLOR, SceneModule, VIEW_RADIUS } from './scene-types';
import { applySkyShading, createSkyMaterial, createSkyShading, setSkySimple, SKY_RADIUS, SkyUniforms, skyShading } from './sky-shader';
import { createSkyMood, skyMood } from './sky-mood';

const SUN_DISTANCE = 170;
const SUN_SIZE = 16;
const LIGHT_DISTANCE = 100;
/** Moonlight at full strength (environment `moonlight` = 1): a weak cool key light and an ambient lift. */
const MOON_COLOR = new THREE.Color(0.62, 0.72, 0.95);
const MOON_LIGHT = 0.42;
const MOON_AMBIENT = 0.14;
const PBR_MOON_LIGHT = 0.75;
const PBR_MOON_AMBIENT = 0.1;
/** The lowest a light stands (rad): it never lights the scene from below. */
const MIN_LIGHT_ELEVATION = 0.12;
/** PBR levels get their ambient from the environment map: dim the hemisphere fill. */
const PBR_AMBIENT = 0.2;
const PBR_SUN = 1.7;
// ACES + exposure brighten the fog colour toward white; pull it back to a hazy blue.
const PBR_HORIZON_TINT = new THREE.Color(0.6, 0.72, 0.86);
const SHADOW_BIAS = -0.0004;
const SHADOW_NORMAL_BIAS = 0.035;

/**
 * Sky, sun, fog and the scene's lights, driven by the frame's {@link Environment}
 * (time of day + weather): the analytic sky dome round the camera (see
 * {@link createSkyMaterial}: deep blue overhead, milky toward the horizon,
 * the sun's disc and aureole, sunset glow, grey and low under an overcast,
 * dark in a storm, hazy in fog, dark at night), the moon and the stars
 * ({@link NightSkyLayer}), a hemisphere fill and a directional sun whose
 * colour and strength follow the hour and the cloud cover, a weak cool
 * moonlight, and a linear fog closing in with the visibility. Everything else
 * in the scene is lit by these lights, so terrain, towns and boats follow the
 * weather automatically; the moonlight's specular also draws a silver moon
 * path on the shaded (medium/high) water.
 *
 * The sky covers the whole sphere, so the camera can look straight up. On low
 * it is the simple gradient with a sun sprite; on medium/high it is the full
 * shader, baked into an environment map ({@link AtmosphereSky}), and the sun
 * casts shadows in a box that follows the player.
 */
export class SkyDome implements SceneModule {
  private readonly sky: THREE.Mesh;
  private readonly geo: THREE.SphereGeometry;
  private readonly mat: THREE.ShaderMaterial;
  private readonly uniforms: SkyUniforms;
  private readonly shading = createSkyShading();
  private readonly mood = createSkyMood();
  private readonly hemi: THREE.HemisphereLight;
  private readonly sun: THREE.DirectionalLight;
  /** Moonlight (never casts shadows); at deep night the shadow-casting `sun` light takes it over. */
  private readonly moon: THREE.DirectionalLight;
  private readonly fog: THREE.Fog;
  private readonly background: THREE.Color;
  private readonly sunSprite: THREE.Sprite;
  private readonly sunTex: THREE.CanvasTexture;
  private readonly sunMat: THREE.SpriteMaterial;
  private readonly night: NightSkyLayer;
  private readonly topUniform: THREE.Color;
  private readonly horizonUniform: THREE.Color;
  private profile: QualityProfile = QUALITY_PROFILES.low;
  private atmosphere: AtmosphereSky | null = null;
  private renderer: THREE.WebGLRenderer | null = null;
  private readonly scratch = new THREE.Color();

  constructor(private readonly scene: THREE.Scene) {
    const horizon = new THREE.Color(HORIZON_COLOR);
    this.background = horizon.clone();
    scene.background = this.background;
    // Radial fog fading to the horizon colour: everything past the visibility
    // blends into the horizon, so the visible world is a circle around the player.
    this.fog = new THREE.Fog(horizon.getHex(), VIEW_RADIUS * FOG_NEAR_FRACTION, VIEW_RADIUS);
    scene.fog = this.fog;

    this.hemi = new THREE.HemisphereLight(0xdff1ff, 0x1e4258, 1.05);
    scene.add(this.hemi);
    this.sun = new THREE.DirectionalLight(0xfff3d6, 1.15);
    this.sun.position.set(-30, 45, -18);
    this.sun.shadow.bias = SHADOW_BIAS;
    this.sun.shadow.normalBias = SHADOW_NORMAL_BIAS;
    scene.add(this.sun);
    scene.add(this.sun.target); // the light (and its shadow box) follows the player
    // Always in the scene (intensity 0 by day): toggling a light would recompile every material.
    this.moon = new THREE.DirectionalLight(MOON_COLOR, 0);
    scene.add(this.moon);
    scene.add(this.moon.target);

    // The sky is coloured per direction: a coarse sphere is enough.
    this.geo = new THREE.SphereGeometry(SKY_RADIUS, 32, 16);
    this.mat = createSkyMaterial(true);
    this.uniforms = this.mat.uniforms as SkyUniforms;
    this.topUniform = this.uniforms.uZenith.value;
    this.horizonUniform = this.uniforms.uHorizon.value.copy(horizon);
    this.sky = new THREE.Mesh(this.geo, this.mat);
    this.sky.frustumCulled = false;
    this.sky.renderOrder = -4;
    scene.add(this.sky);

    // Low: a sun disc with a soft halo (the full sky shader draws its own); not fogged.
    this.sunTex = makeGlowTexture();
    this.sunMat = new THREE.SpriteMaterial({
      map: this.sunTex,
      transparent: true,
      depthWrite: false,
      fog: false,
      blending: THREE.AdditiveBlending,
    });
    this.sunSprite = new THREE.Sprite(this.sunMat);
    this.sunSprite.renderOrder = -1;
    this.sunSprite.frustumCulled = false;
    scene.add(this.sunSprite);

    this.night = new NightSkyLayer(scene);
  }

  /** Renderer used to bake the environment map on the PBR levels. */
  setRenderer(renderer: THREE.WebGLRenderer): void {
    this.renderer = renderer;
    this.atmosphere?.setRenderer(renderer);
  }

  setQuality(profile: QualityProfile): void {
    this.profile = profile;
    this.night.setQuality(profile);
    if (profile.pbr && !this.atmosphere) {
      this.atmosphere = new AtmosphereSky(this.scene, this.geo, this.mat);
      this.atmosphere.setRenderer(this.renderer);
    } else if (!profile.pbr && this.atmosphere) {
      this.atmosphere.dispose();
      this.atmosphere = null;
      this.scene.environment = null;
    }
    // Low: the plain gradient (with the sun sprite); medium/high: the full scattering shader.
    setSkySimple(this.mat, !profile.pbr);

    const sun = this.sun;
    sun.castShadow = profile.shadows;
    if (profile.shadows) {
      if (sun.shadow.mapSize.x !== profile.shadowMapSize) {
        sun.shadow.map?.dispose();
        sun.shadow.map = null;
        sun.shadow.mapSize.set(profile.shadowMapSize, profile.shadowMapSize);
      }
      const cam = sun.shadow.camera;
      const e = profile.shadowExtent;
      cam.left = -e;
      cam.right = e;
      cam.top = e;
      cam.bottom = -e;
      cam.near = 1;
      cam.far = LIGHT_DISTANCE * 2;
      cam.updateProjectionMatrix();
    } else if (sun.shadow.map) {
      sun.shadow.map.dispose();
      sun.shadow.map = null;
    }
  }

  update(frame: FrameContext): void {
    const env = frame.env;
    const { focusX, focusY } = frame;
    // The sky is infinitely far: centred on the eye, its horizon is at eye level.
    this.sky.position.copy(frame.camera.position);

    // In thick fog the whole sky turns to the fog colour (no seam at the horizon).
    const fogAmount = smoothstep(0.1, 0.8, env.fog);
    setSrgb(this.horizonUniform, env.fogColor);
    if (this.atmosphere) {
      // Clear air over the atmospheric sky: a bluer horizon haze, not milk.
      this.horizonUniform.lerp(this.scratch.copy(this.horizonUniform).multiply(PBR_HORIZON_TINT), 1 - fogAmount);
    }
    setSrgb(this.topUniform, env.skyTop);
    this.topUniform.lerp(this.horizonUniform, fogAmount * 0.85);
    this.background.copy(this.horizonUniform);
    this.fog.color.copy(this.horizonUniform);
    this.fog.near = env.fogNear;
    this.fog.far = env.fogFar;

    // Lights.
    setSrgb(this.hemi.color, env.skyLight);
    setSrgb(this.hemi.groundColor, env.groundLight);
    const pbr = this.profile.pbr;
    const moonlight = env.moonlight;
    // Moonlit nights: a cooler, brighter fill.
    this.hemi.color.lerp(MOON_COLOR, 0.5 * moonlight);
    this.hemi.intensity = env.ambientIntensity * (pbr ? PBR_AMBIENT : 1) + moonlight * (pbr ? PBR_MOON_AMBIENT : MOON_AMBIENT);
    const el = env.sun.elevation;
    const az = env.sun.azimuth;
    const moonIntensity = moonlight * (pbr ? PBR_MOON_LIGHT : MOON_LIGHT);
    // Once the sun is down (its light is exactly zero below -0.03 rad) the
    // shadow-casting key light swings over to the moon and takes its light over
    // gradually: moon shadows on medium/high at no extra cost, and the sum of
    // the two lights never jumps.
    const handover = env.sunIntensity > 0 ? 0 : smoothstep(-0.03, -0.12, el);
    if (handover > 0) {
      this.sun.color.copy(MOON_COLOR);
      this.sun.intensity = moonIntensity * handover;
      this.placeLight(this.sun, env.moon.elevation, env.moon.azimuth, focusX, focusY);
    } else {
      setSrgb(this.sun.color, env.sunColor);
      this.sun.intensity = env.sunIntensity * (pbr ? PBR_SUN : 1);
      this.placeLight(this.sun, el, az, focusX, focusY);
    }
    this.moon.intensity = moonIntensity * (1 - handover);
    this.placeLight(this.moon, env.moon.elevation, env.moon.azimuth, focusX, focusY);

    // Sky shading: the sun, its glow, haze and storm.
    this.uniforms.uSunDir.value.set(Math.cos(az) * Math.cos(el), Math.sin(el), Math.sin(az) * Math.cos(el));
    setSrgb(this.uniforms.uSunColor.value, env.sunColor);
    applySkyShading(this.uniforms, skyShading(env, skyMood(frame.weather, this.mood).storm, this.shading));
    this.atmosphere?.update(env);

    // Low: the sun sprite fades below the horizon and behind cloud, grows near it.
    const sunVisible = pbr ? 0 : smoothstep(-0.06, 0.08, el) * (1 - 0.9 * env.overcast) * (1 - fogAmount);
    this.sunSprite.visible = sunVisible > 0.02;
    if (this.sunSprite.visible) {
      this.sunSprite.position.set(
        focusX + Math.cos(az) * Math.cos(el) * SUN_DISTANCE,
        Math.sin(el) * SUN_DISTANCE,
        focusY + Math.sin(az) * Math.cos(el) * SUN_DISTANCE,
      );
      const size = SUN_SIZE * (1 + 0.6 * env.warmth);
      this.sunSprite.scale.set(size, size, 1);
      setSrgb(this.sunMat.color, env.sunColor);
      this.sunMat.opacity = sunVisible;
    }

    // Moon and stars.
    this.night.update(env, frame.camera, focusX, focusY, frame.t, this.renderer?.getPixelRatio() ?? 1);
  }

  dispose(): void {
    this.atmosphere?.dispose();
    this.atmosphere = null;
    this.sun.shadow.map?.dispose();
    this.night.dispose();
    this.scene.remove(this.sky, this.hemi, this.sun, this.sun.target, this.moon, this.moon.target, this.sunSprite);
    this.geo.dispose();
    this.mat.dispose();
    this.hemi.dispose();
    this.sun.dispose();
    this.moon.dispose();
    this.sunMat.dispose();
    this.sunTex.dispose();
  }

  // Points a directional light at the player from (elevation, azimuth), kept a
  // little above the horizon. World (x, y) is scene (x, z).
  private placeLight(light: THREE.DirectionalLight, el: number, az: number, focusX: number, focusY: number): void {
    const lightEl = Math.max(MIN_LIGHT_ELEVATION, el);
    light.target.position.set(focusX, 0, focusY);
    light.position.set(
      focusX + Math.cos(az) * Math.cos(lightEl) * LIGHT_DISTANCE,
      Math.sin(lightEl) * LIGHT_DISTANCE,
      focusY + Math.sin(az) * Math.cos(lightEl) * LIGHT_DISTANCE,
    );
    light.target.updateMatrixWorld();
  }
}


function makeGlowTexture(): THREE.CanvasTexture {
  const size = 128;
  const c = document.createElement('canvas');
  c.width = size;
  c.height = size;
  const ctx = c.getContext('2d');
  if (ctx) {
    const g = ctx.createRadialGradient(size / 2, size / 2, 0, size / 2, size / 2, size / 2);
    g.addColorStop(0, 'rgba(255, 255, 255, 1)');
    g.addColorStop(0.18, 'rgba(255, 255, 255, 0.95)');
    g.addColorStop(0.26, 'rgba(255, 255, 255, 0.35)');
    g.addColorStop(1, 'rgba(255, 255, 255, 0)');
    ctx.fillStyle = g;
    ctx.fillRect(0, 0, size, size);
  }
  return new THREE.CanvasTexture(c);
}
