import * as THREE from 'three';
import { smoothstep } from '../weather-visuals';
import { FOG_NEAR_FRACTION, FrameContext, HORIZON_COLOR, SceneModule, SKY_TOP_COLOR, VIEW_RADIUS } from './scene-types';

const SKY_RADIUS = 200;
const SUN_DISTANCE = 170;
const SUN_SIZE = 16;
const STAR_COUNT = 600;
const STAR_RADIUS = 185;
const LIGHT_DISTANCE = 100;

/**
 * Sky, sun, fog and the scene's lights, driven by the frame's {@link Environment}
 * (time of day + weather): a gradient dome (blue day, warm dusk, grey overcast,
 * dark night with stars on high quality), a sun disc that crosses the sky from
 * east to west, a hemisphere fill and a directional sun whose colour and
 * strength follow the hour and the cloud cover, and a linear fog closing in
 * with the visibility. Everything else in the scene is lit by these two lights,
 * so terrain, towns and boats follow the weather automatically.
 */
export class SkyDome implements SceneModule {
  private readonly sky: THREE.Mesh;
  private readonly geo: THREE.SphereGeometry;
  private readonly mat: THREE.ShaderMaterial;
  private readonly hemi: THREE.HemisphereLight;
  private readonly sun: THREE.DirectionalLight;
  private readonly fog: THREE.Fog;
  private readonly background: THREE.Color;
  private readonly sunSprite: THREE.Sprite;
  private readonly sunTex: THREE.CanvasTexture;
  private readonly sunMat: THREE.SpriteMaterial;
  private readonly stars: THREE.Points;
  private readonly starGeo: THREE.BufferGeometry;
  private readonly starMat: THREE.PointsMaterial;
  private readonly topUniform: THREE.Color;
  private readonly horizonUniform: THREE.Color;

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
    scene.add(this.sun);

    this.topUniform = new THREE.Color(SKY_TOP_COLOR);
    this.horizonUniform = horizon.clone();
    this.geo = new THREE.SphereGeometry(SKY_RADIUS, 32, 16);
    this.mat = new THREE.ShaderMaterial({
      side: THREE.BackSide,
      fog: false,
      depthWrite: false,
      uniforms: {
        topColor: { value: this.topUniform },
        horizonColor: { value: this.horizonUniform },
      },
      vertexShader: `
        varying vec3 vPos;
        void main() {
          vPos = position;
          gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
        }
      `,
      fragmentShader: `
        uniform vec3 topColor;
        uniform vec3 horizonColor;
        varying vec3 vPos;
        void main() {
          // Normalised height (0 at horizon, 1 straight up); soft curve so the
          // horizon band is thin and the sky opens up above it.
          float h = clamp(vPos.y / ${SKY_RADIUS.toFixed(1)}, 0.0, 1.0);
          float t = pow(h, 0.42);
          gl_FragColor = vec4(mix(horizonColor, topColor, t), 1.0);
        }
      `,
    });
    this.sky = new THREE.Mesh(this.geo, this.mat);
    this.sky.frustumCulled = false;
    this.sky.renderOrder = -2;
    scene.add(this.sky);

    // Sun disc with a soft halo; not fogged (it sits behind the fog wall).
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

    // Stars on the upper hemisphere (shown at night on high quality).
    const starPos = new Float32Array(STAR_COUNT * 3);
    let s = 0x1234567;
    const rand = () => {
      s ^= s << 13;
      s ^= s >>> 17;
      s ^= s << 5;
      return ((s >>> 0) % 100000) / 100000;
    };
    for (let i = 0; i < STAR_COUNT; i++) {
      const az = rand() * Math.PI * 2;
      const el = Math.asin(0.08 + 0.92 * rand());
      starPos[i * 3] = Math.cos(az) * Math.cos(el) * STAR_RADIUS;
      starPos[i * 3 + 1] = Math.sin(el) * STAR_RADIUS;
      starPos[i * 3 + 2] = Math.sin(az) * Math.cos(el) * STAR_RADIUS;
    }
    this.starGeo = new THREE.BufferGeometry();
    this.starGeo.setAttribute('position', new THREE.BufferAttribute(starPos, 3));
    this.starMat = new THREE.PointsMaterial({
      color: 0xffffff,
      size: 1.6,
      sizeAttenuation: false,
      transparent: true,
      opacity: 0,
      depthWrite: false,
      fog: false,
    });
    this.stars = new THREE.Points(this.starGeo, this.starMat);
    this.stars.frustumCulled = false;
    this.stars.visible = false;
    this.stars.renderOrder = -1;
    scene.add(this.stars);
  }

  update(frame: FrameContext): void {
    const env = frame.env;
    const { focusX, focusY } = frame;
    // Keep the dome (and stars) centred on the player so the horizon never drifts.
    this.sky.position.set(focusX, 0, focusY);
    this.stars.position.set(focusX, 0, focusY);

    // In thick fog the whole sky turns to the fog colour (no seam at the horizon).
    const fogAmount = smoothstep(0.1, 0.8, env.fog);
    setSrgb(this.horizonUniform, env.fogColor);
    setSrgb(this.topUniform, env.skyTop);
    this.topUniform.lerp(this.horizonUniform, fogAmount * 0.85);
    this.background.copy(this.horizonUniform);
    this.fog.color.copy(this.horizonUniform);
    this.fog.near = env.fogNear;
    this.fog.far = env.fogFar;

    // Lights.
    setSrgb(this.hemi.color, env.skyLight);
    setSrgb(this.hemi.groundColor, env.groundLight);
    this.hemi.intensity = env.ambientIntensity;
    setSrgb(this.sun.color, env.sunColor);
    this.sun.intensity = env.sunIntensity;
    const el = env.sun.elevation;
    const az = env.sun.azimuth;
    // Direction toward the sun: world (x, y) is scene (x, z). Keep the light a
    // little above the horizon so it never lights the scene from below.
    const lightEl = Math.max(0.12, el);
    this.sun.position.set(
      Math.cos(az) * Math.cos(lightEl) * LIGHT_DISTANCE,
      Math.sin(lightEl) * LIGHT_DISTANCE,
      Math.sin(az) * Math.cos(lightEl) * LIGHT_DISTANCE,
    );

    // Sun disc: fades below the horizon and behind cloud, grows near it.
    const sunVisible = smoothstep(-0.06, 0.08, el) * (1 - 0.9 * env.overcast) * (1 - fogAmount);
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

    // Stars: night, clear sky, high quality only.
    const starAlpha = frame.quality === 'high' ? (1 - env.daylight) * (1 - env.overcast) * (1 - fogAmount) : 0;
    this.stars.visible = starAlpha > 0.02;
    this.starMat.opacity = starAlpha * 0.9;
  }

  dispose(): void {
    this.scene.remove(this.sky, this.hemi, this.sun, this.sunSprite, this.stars);
    this.geo.dispose();
    this.mat.dispose();
    this.hemi.dispose();
    this.sun.dispose();
    this.sunMat.dispose();
    this.sunTex.dispose();
    this.starGeo.dispose();
    this.starMat.dispose();
  }
}

/** Sets a three.js colour from an sRGB 0..1 triplet (three works in linear). */
export function setSrgb(target: THREE.Color, rgb: readonly number[]): THREE.Color {
  return target.setRGB(rgb[0], rgb[1], rgb[2], THREE.SRGBColorSpace);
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
