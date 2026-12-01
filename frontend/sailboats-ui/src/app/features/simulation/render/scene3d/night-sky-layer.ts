import * as THREE from 'three';
import { moonIllumination } from '../moon';
import { MOON_TERMINATOR, Vec3, brightLimb, moonShadingLight, moonWash } from '../night-sky';
import { Environment, smoothstep } from '../weather-visuals';
import { QualityProfile } from './quality';

/** The moon sits this far from the camera (inside the sky dome and the far plane). */
const MOON_DISTANCE = 150;
/** Disc diameter at MOON_DISTANCE (~2.5°: bigger than life so the phase reads). */
const MOON_SIZE = 6.5;
const GLOW_SIZE = MOON_SIZE * 6;
/** Brightness of the lit limb at night and by day (much paler against the blue). */
const MOON_LIT_NIGHT = 0.9;
const MOON_LIT_DAY = 0.16;
const MOON_SILVER = new THREE.Color(0.93, 0.95, 1.0);
const MOON_LOW = new THREE.Color(1.0, 0.74, 0.5);
const STAR_RADIUS = 185;
/** Stars on medium/high; low draws the first STARS_LOW of them (a uniform subset). */
const STAR_COUNT = 1500;
const STARS_LOW = 600;
/** Latitude of the lake (Masuria): the celestial pole stands this high in the north. */
const POLE_ELEVATION = (54 * Math.PI) / 180;
/** Stars never rising this far below the celestial equator are not generated. */
const MIN_DECLINATION = -(Math.PI / 2 - POLE_ELEVATION);

const CHUNK_OUT = `
  #include <tonemapping_fragment>
  #include <colorspace_fragment>
`;

/**
 * The night sky of the 3D view, owned by the {@link SkyDome}:
 *
 * - the moon: a camera-facing disc at the moon's position, shaded for its
 *   phase (lit limb toward the sun, soft terminator, maria, a faint earthshine
 *   on a crescent), warm near the horizon, with a soft glow at night; by day
 *   it stays as a pale ghost while above the horizon. The disc writes depth,
 *   so the stars behind its dark side are hidden;
 * - a deterministic star field (Points) turning about the celestial pole with
 *   the hour, fading in at dusk, hidden by cloud and fog, faint stars washed
 *   out by a bright moon, twinkling on medium/high.
 */
export class NightSkyLayer {
  private readonly moonGeo = new THREE.PlaneGeometry(1, 1);
  private readonly moonMat: THREE.ShaderMaterial;
  private readonly moon: THREE.Mesh;
  private readonly glowTex: THREE.CanvasTexture;
  private readonly glowMat: THREE.SpriteMaterial;
  private readonly glow: THREE.Sprite;
  private readonly starGeo: THREE.BufferGeometry;
  private readonly starMat: THREE.ShaderMaterial;
  private readonly stars: THREE.Points;
  private readonly moonUniforms = {
    uLight: { value: new THREE.Vector3(0, 0, 1) },
    uTint: { value: new THREE.Color(1, 1, 1) },
    uLit: { value: 1 },
    uEarthshine: { value: 0 },
    uOpacity: { value: 1 },
  };
  private readonly starUniforms = {
    uTime: { value: 0 },
    uTwinkle: { value: 1 },
    uStars: { value: 0 },
    uWash: { value: 0 },
    uPixelRatio: { value: 1 },
  };

  // Per-frame scratch (no allocation).
  private readonly moonDir = new THREE.Vector3();
  private readonly sunDir = new THREE.Vector3();
  private readonly right = new THREE.Vector3();
  private readonly up = new THREE.Vector3();
  private readonly limb = { x: 1, y: 0 };
  private readonly light: Vec3 = { x: 0, y: 0, z: 1 };
  private readonly poleAxis = new THREE.Vector3(0, Math.sin(POLE_ELEVATION), -Math.cos(POLE_ELEVATION));

  constructor(private readonly scene: THREE.Scene) {
    this.moonMat = new THREE.ShaderMaterial({
      uniforms: this.moonUniforms,
      transparent: true,
      depthWrite: true, // hides the stars behind the dark limb
      blending: THREE.AdditiveBlending,
      fog: false,
      vertexShader: `
        varying vec2 vUv;
        void main() {
          vUv = uv;
          gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
        }
      `,
      fragmentShader: `
        uniform vec3 uLight;
        uniform vec3 uTint;
        uniform float uLit;
        uniform float uEarthshine;
        uniform float uOpacity;
        varying vec2 vUv;
        float blob(vec2 p, vec2 c, float r) {
          vec2 d = (p - c) / r;
          return exp(-dot(d, d));
        }
        void main() {
          vec2 p = vUv * 2.0 - 1.0;
          float r2 = dot(p, p);
          if (r2 > 1.0) discard;
          vec3 n = vec3(p, sqrt(1.0 - r2));
          float lit = smoothstep(-${MOON_TERMINATOR.toFixed(3)}, ${MOON_TERMINATOR.toFixed(3)}, dot(n, uLight));
          // The familiar face: a few darker maria, slight limb darkening.
          float maria = blob(p, vec2(-0.32, 0.38), 0.3) + blob(p, vec2(0.1, 0.42), 0.2) + blob(p, vec2(0.3, 0.12), 0.24)
            + blob(p, vec2(-0.5, -0.05), 0.32) + blob(p, vec2(0.42, -0.28), 0.17) + 0.6 * blob(p, vec2(-0.12, -0.5), 0.14);
          float albedo = 1.0 - 0.3 * clamp(maria, 0.0, 1.0);
          float limb = 0.8 + 0.2 * n.z;
          float rim = 1.0 - smoothstep(0.88, 1.0, r2);
          vec3 c = uTint * albedo * (lit * uLit * limb + (1.0 - lit) * uEarthshine);
          gl_FragColor = vec4(c * rim, uOpacity);
          ${CHUNK_OUT}
        }
      `,
    });
    this.moon = new THREE.Mesh(this.moonGeo, this.moonMat);
    this.moon.scale.set(MOON_SIZE, MOON_SIZE, 1);
    this.moon.frustumCulled = false;
    this.moon.renderOrder = -1.8;
    this.moon.visible = false;
    scene.add(this.moon);

    this.glowTex = makeMoonGlowTexture();
    this.glowMat = new THREE.SpriteMaterial({
      map: this.glowTex,
      transparent: true,
      depthWrite: false,
      fog: false,
      blending: THREE.AdditiveBlending,
    });
    this.glow = new THREE.Sprite(this.glowMat);
    this.glow.scale.set(GLOW_SIZE, GLOW_SIZE, 1);
    this.glow.frustumCulled = false;
    this.glow.renderOrder = -1.7;
    this.glow.visible = false;
    scene.add(this.glow);

    this.starGeo = makeStarGeometry();
    this.starMat = new THREE.ShaderMaterial({
      uniforms: this.starUniforms,
      transparent: true,
      depthWrite: false,
      blending: THREE.AdditiveBlending,
      fog: false,
      vertexShader: `
        attribute float aMag;
        attribute float aPhase;
        attribute vec3 aColor;
        uniform float uTime;
        uniform float uTwinkle;
        uniform float uStars;
        uniform float uWash;
        uniform float uPixelRatio;
        varying vec3 vColor;
        varying float vAlpha;
        void main() {
          vec4 world = modelMatrix * vec4(position, 1.0);
          float h = (world.y - modelMatrix[3].y) / ${STAR_RADIUS.toFixed(1)};
          // Dimmed by the thick air near the horizon; faint stars drown in moonlight.
          float rise = smoothstep(0.0, 0.2, h);
          float cut = uWash * 0.6;
          float shown = smoothstep(cut, cut + 0.2, aMag);
          float tw = 1.0 + uTwinkle * (0.5 - 0.3 * h) * sin(uTime * (1.7 + 3.1 * aPhase) + aPhase * 37.0);
          vAlpha = uStars * shown * rise * (0.3 + 0.7 * aMag) * max(tw, 0.0);
          vColor = aColor;
          gl_PointSize = (1.3 + 1.9 * aMag) * uPixelRatio;
          gl_Position = projectionMatrix * viewMatrix * world;
          if (vAlpha < 0.004) gl_Position = vec4(2.0, 2.0, 2.0, 1.0); // off screen
        }
      `,
      fragmentShader: `
        varying vec3 vColor;
        varying float vAlpha;
        void main() {
          float d = length(gl_PointCoord - 0.5) * 2.0;
          float a = (1.0 - smoothstep(0.3, 1.0, d)) * vAlpha;
          gl_FragColor = vec4(vColor, a);
          ${CHUNK_OUT}
        }
      `,
    });
    this.stars = new THREE.Points(this.starGeo, this.starMat);
    this.stars.frustumCulled = false;
    this.stars.renderOrder = -1.6;
    this.stars.visible = false;
    scene.add(this.stars);
  }

  setQuality(profile: QualityProfile): void {
    this.starGeo.setDrawRange(0, profile.pbr ? STAR_COUNT : STARS_LOW);
    this.starUniforms.uTwinkle.value = profile.pbr ? 1 : 0;
  }

  /**
   * Places the moon and the stars for this frame. `focusX`/`focusY` centre
   * the star sphere (like the sky dome); `pixelRatio` sizes the stars.
   */
  update(env: Environment, camera: THREE.PerspectiveCamera, focusX: number, focusY: number, t: number, pixelRatio: number): void {
    const night = 1 - env.daylight;
    const fogAmount = smoothstep(0.1, 0.8, env.fog);
    this.updateMoon(env, camera, night, fogAmount);

    // Stars.
    const u = this.starUniforms;
    u.uStars.value = env.stars;
    u.uWash.value = moonWash(env.moonPhase, env.moon.elevation);
    u.uTime.value = t;
    u.uPixelRatio.value = pixelRatio;
    this.stars.visible = env.stars > 0.01;
    if (this.stars.visible) {
      this.stars.position.set(focusX, 0, focusY);
      // The sky turns about the celestial pole once a day (east to west).
      this.stars.quaternion.setFromAxisAngle(this.poleAxis, -(env.timeOfDay / 24) * Math.PI * 2);
    }
  }

  dispose(): void {
    this.scene.remove(this.moon, this.glow, this.stars);
    this.moonGeo.dispose();
    this.moonMat.dispose();
    this.glowTex.dispose();
    this.glowMat.dispose();
    this.starGeo.dispose();
    this.starMat.dispose();
  }

  private updateMoon(env: Environment, camera: THREE.PerspectiveCamera, night: number, fogAmount: number): void {
    const el = env.moon.elevation;
    const illum = moonIllumination(env.moonPhase);
    const up = smoothstep(-0.035, 0.03, el);
    // Broken cloud hides it locally (the cloud meshes draw over it); overcast and fog hide it all.
    const vis = up * (1 - smoothstep(0.35, 0.85, env.overcast)) * (1 - fogAmount);
    this.moon.visible = vis > 0.01 && illum > 0.004;
    this.glow.visible = false;
    if (!this.moon.visible) {
      return;
    }
    const az = env.moon.azimuth;
    const dir = this.moonDir.set(Math.cos(az) * Math.cos(el), Math.sin(el), Math.sin(az) * Math.cos(el));
    const sEl = env.sun.elevation;
    const sAz = env.sun.azimuth;
    this.sunDir.set(Math.cos(sAz) * Math.cos(sEl), Math.sin(sEl), Math.sin(sAz) * Math.cos(sEl));
    this.moon.position.copy(camera.position).addScaledVector(dir, MOON_DISTANCE);
    this.moon.quaternion.copy(camera.quaternion); // the disc's x/y = the screen's right/up
    this.right.set(1, 0, 0).applyQuaternion(camera.quaternion);
    this.up.set(0, 1, 0).applyQuaternion(camera.quaternion);
    brightLimb(dir, this.sunDir, this.right, this.up, this.limb);
    const light = moonShadingLight(env.moonPhase, this.limb.x, this.limb.y, this.light);
    const m = this.moonUniforms;
    m.uLight.value.set(light.x, light.y, light.z);
    m.uLit.value = MOON_LIT_DAY + (MOON_LIT_NIGHT - MOON_LIT_DAY) * night;
    // Ashen light: the dark side of a crescent glows faintly after dusk.
    m.uEarthshine.value = 0.05 * night * (1 - illum) * (1 - illum);
    m.uOpacity.value = vis;
    // Rising and setting moons are orange, high ones silver.
    m.uTint.value.copy(MOON_LOW).lerp(MOON_SILVER, smoothstep(0.02, 0.3, el));

    const glow = night * illum * vis;
    this.glow.visible = glow > 0.01;
    if (this.glow.visible) {
      this.glow.position.copy(camera.position).addScaledVector(dir, MOON_DISTANCE + 1);
      this.glowMat.color.copy(m.uTint.value);
      this.glowMat.opacity = 0.3 * glow;
    }
  }
}

/** Soft radial halo for the moon (white; tinted by the sprite colour). */
function makeMoonGlowTexture(): THREE.CanvasTexture {
  const size = 128;
  const c = document.createElement('canvas');
  c.width = size;
  c.height = size;
  const ctx = c.getContext('2d');
  if (ctx) {
    const g = ctx.createRadialGradient(size / 2, size / 2, 0, size / 2, size / 2, size / 2);
    g.addColorStop(0, 'rgba(255, 255, 255, 0.9)');
    g.addColorStop(0.12, 'rgba(255, 255, 255, 0.5)');
    g.addColorStop(0.3, 'rgba(255, 255, 255, 0.14)');
    g.addColorStop(1, 'rgba(255, 255, 255, 0)');
    ctx.fillStyle = g;
    ctx.fillRect(0, 0, size, size);
  }
  return new THREE.CanvasTexture(c);
}

/**
 * The same stars for every player: uniform over the part of the sphere that
 * ever rises at the lake's latitude, mostly faint with a few bright ones, white
 * with a touch of blue or orange.
 */
function makeStarGeometry(): THREE.BufferGeometry {
  const pos = new Float32Array(STAR_COUNT * 3);
  const mag = new Float32Array(STAR_COUNT);
  const phase = new Float32Array(STAR_COUNT);
  const color = new Float32Array(STAR_COUNT * 3);
  let s = 0x2545f491;
  const rand = () => {
    s ^= s << 13;
    s ^= s >>> 17;
    s ^= s << 5;
    return ((s >>> 0) % 100000) / 100000;
  };
  // Equatorial frame: pole along +y, rotated down to the pole's elevation in the north (-z).
  const tilt = new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(1, 0, 0), -(Math.PI / 2 - POLE_ELEVATION));
  const v = new THREE.Vector3();
  const minSin = Math.sin(MIN_DECLINATION);
  for (let i = 0; i < STAR_COUNT; i++) {
    const sinDec = minSin + (1 - minSin) * rand();
    const ra = rand() * Math.PI * 2;
    const cosDec = Math.sqrt(1 - sinDec * sinDec);
    v.set(Math.cos(ra) * cosDec, sinDec, Math.sin(ra) * cosDec).applyQuaternion(tilt).multiplyScalar(STAR_RADIUS);
    pos[i * 3] = v.x;
    pos[i * 3 + 1] = v.y;
    pos[i * 3 + 2] = v.z;
    mag[i] = Math.pow(rand(), 2.6);
    phase[i] = rand();
    const hue = rand();
    const [r, g, b] = hue < 0.18 ? [0.78, 0.86, 1] : hue > 0.88 ? [1, 0.86, 0.68] : [0.95, 0.96, 1];
    color[i * 3] = r;
    color[i * 3 + 1] = g;
    color[i * 3 + 2] = b;
  }
  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.BufferAttribute(pos, 3));
  geo.setAttribute('aMag', new THREE.BufferAttribute(mag, 1));
  geo.setAttribute('aPhase', new THREE.BufferAttribute(phase, 1));
  geo.setAttribute('aColor', new THREE.BufferAttribute(color, 3));
  return geo;
}
