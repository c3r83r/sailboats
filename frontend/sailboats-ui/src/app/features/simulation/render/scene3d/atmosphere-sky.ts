import * as THREE from 'three';
import { Sky } from 'three/examples/jsm/objects/Sky.js';
import { Environment, smoothstep } from '../weather-visuals';

/** The sky box follows the camera; it must stay inside the camera's far plane. */
const SKY_SIZE = 380;
/** Preetham radiance is HDR; this scales it to the scene's exposure. */
const SKY_EXPOSURE = 0.26;
const ENV_EXPOSURE = 0.22;
const ENV_FAR = 600;
/** Regenerate the environment map when the hour moves this much (or the weather). */
const ENV_HOURS = 0.25;
const ENV_OVERCAST_STEP = 0.08;
const ENV_FOG_STEP = 0.1;
// Horizon haze band: rings at these elevations (deg) and alphas, so the fogged
// sea blends into the atmospheric sky without a seam.
const HAZE_RADIUS = 170;
const HAZE_RINGS: [number, number][] = [
  [-30, 1],
  [0, 1],
  [1.5, 0.55],
  [4, 0.15],
  [7, 0],
];
const HAZE_SEGMENTS = 48;
/** Height of the haze band in clear weather, relative to its full (foggy) height. */
const HAZE_CLEAR_SCALE = 0.3;

/**
 * The physically based sky of the medium/high quality levels: the Preetham
 * atmospheric scattering model ({@link Sky}) lit by the sun position of the hour,
 * hazier under cloud and fog, plus a band of horizon haze in the fog colour so
 * the sea melts into the sky. It also bakes the same sky into a PMREM
 * environment map (`scene.environment`) so every PBR material picks up sky
 * reflections and ambient light; the map is rebaked only when the hour or the
 * weather changes noticeably.
 *
 * `overlay` is a gradient dome (owned by the SkyDome) drawn over the
 * atmosphere with partial opacity for overcast, fog and night; it is baked into
 * the environment too.
 */
export class AtmosphereSky {
  private readonly sky = new Sky();
  private readonly envScene = new THREE.Scene();
  private readonly envSky = new Sky();
  private readonly envOverlay: THREE.Mesh;
  private readonly skyExposure = { value: SKY_EXPOSURE };
  private readonly envExposure = { value: ENV_EXPOSURE };
  private readonly haze: THREE.Mesh;
  private readonly hazeGeo: THREE.BufferGeometry;
  private readonly hazeMat: THREE.MeshBasicMaterial;
  private pmrem: THREE.PMREMGenerator | null = null;
  private envTarget: THREE.WebGLRenderTarget | null = null;
  private lastHour = Number.NaN;
  private lastOvercast = Number.NaN;
  private lastFog = Number.NaN;
  private readonly sunDir = new THREE.Vector3();

  constructor(
    private readonly scene: THREE.Scene,
    overlayGeo: THREE.BufferGeometry,
    overlayMat: THREE.Material,
  ) {
    for (const [sky, exposure] of [
      [this.sky, this.skyExposure],
      [this.envSky, this.envExposure],
    ] as const) {
      const mat = sky.material as THREE.ShaderMaterial;
      // Scale the HDR sky radiance down before tone mapping (the stock shader
      // expects an exposure of ~0.5; the rest of our scene is lit for ~1).
      mat.onBeforeCompile = (shader) => {
        shader.uniforms['skyExposure'] = exposure;
        shader.fragmentShader = shader.fragmentShader
          .replace('void main() {', 'uniform float skyExposure;\nvoid main() {')
          // Richer blue where the player looks (just above the horizon): saturate the
          // milky Preetham horizon a little and lean it toward blue.
          .replace(
            'gl_FragColor = vec4( retColor, 1.0 );',
            `retColor = max(mix(vec3(dot(retColor, vec3(0.2126, 0.7152, 0.0722))), retColor, 1.8), 0.0) * vec3(0.86, 0.95, 1.12);
gl_FragColor = vec4( retColor * skyExposure, 1.0 );`,
          );
      };
      mat.customProgramCacheKey = () => `sailboats-sky-${exposure === this.skyExposure ? 'main' : 'env'}`;
    }
    this.sky.scale.setScalar(SKY_SIZE);
    this.sky.frustumCulled = false;
    this.sky.renderOrder = -4;
    scene.add(this.sky);

    this.envSky.scale.setScalar(SKY_SIZE);
    this.envScene.add(this.envSky);
    this.envOverlay = new THREE.Mesh(overlayGeo, overlayMat);
    this.envScene.add(this.envOverlay);

    this.hazeGeo = makeHazeGeometry();
    this.hazeMat = new THREE.MeshBasicMaterial({
      color: 0xffffff,
      vertexColors: true,
      transparent: true,
      depthWrite: false,
      side: THREE.DoubleSide,
      fog: false,
    });
    this.haze = new THREE.Mesh(this.hazeGeo, this.hazeMat);
    this.haze.frustumCulled = false;
    this.haze.renderOrder = -3;
    scene.add(this.haze);
  }

  /** Renderer used to bake the environment map (none = no reflections). */
  setRenderer(renderer: THREE.WebGLRenderer | null): void {
    if (!renderer) {
      return;
    }
    this.pmrem ??= new THREE.PMREMGenerator(renderer);
  }

  update(env: Environment, camera: THREE.Camera, fogColor: THREE.Color): void {
    const el = env.sun.elevation;
    const az = env.sun.azimuth;
    this.sunDir.set(Math.cos(az) * Math.cos(el), Math.sin(el), Math.sin(az) * Math.cos(el));
    const fogAmount = smoothstep(0.1, 0.8, env.fog);
    this.setSkyUniforms(this.sky, env, fogAmount);
    this.setSkyUniforms(this.envSky, env, fogAmount);
    this.sky.position.copy(camera.position);
    this.haze.position.copy(camera.position);
    // A thin band in clear air, a tall milky wall in fog and heavy rain.
    this.haze.scale.set(1, HAZE_CLEAR_SCALE + (1 - HAZE_CLEAR_SCALE) * Math.max(fogAmount, env.overcast * 0.6), 1);
    this.hazeMat.color.copy(fogColor);

    // Rebake the environment when the light has changed enough.
    // Circular distance on the 24 h clock (NaN before the first bake).
    const hourDiff = Math.abs(((((env.timeOfDay - this.lastHour) % 24) + 36) % 24) - 12);
    const stale =
      !this.envTarget ||
      !(hourDiff < ENV_HOURS) ||
      Math.abs(env.overcast - this.lastOvercast) > ENV_OVERCAST_STEP ||
      Math.abs(env.fog - this.lastFog) > ENV_FOG_STEP;
    if (stale && this.pmrem) {
      this.lastHour = env.timeOfDay;
      this.lastOvercast = env.overcast;
      this.lastFog = env.fog;
      const next = this.pmrem.fromScene(this.envScene, 0, 0.1, ENV_FAR);
      this.scene.environment = next.texture;
      this.envTarget?.dispose();
      this.envTarget = next;
    }
  }

  dispose(): void {
    this.scene.remove(this.sky, this.haze);
    if (this.scene.environment === this.envTarget?.texture) {
      this.scene.environment = null;
    }
    this.envTarget?.dispose();
    this.envTarget = null;
    this.pmrem?.dispose();
    this.pmrem = null;
    this.sky.geometry.dispose();
    (this.sky.material as THREE.Material).dispose();
    this.envSky.geometry.dispose();
    (this.envSky.material as THREE.Material).dispose();
    this.envScene.remove(this.envOverlay);
    this.hazeGeo.dispose();
    this.hazeMat.dispose();
  }

  private setSkyUniforms(sky: Sky, env: Environment, fogAmount: number): void {
    const u = (sky.material as THREE.ShaderMaterial).uniforms;
    (u['sunPosition'].value as THREE.Vector3).copy(this.sunDir);
    // Clear air: crisp blue; cloud, rain and fog: milky and flat.
    // Clear air: deep blue zenith, brighter horizon; cloud, rain and fog: milky and flat.
    u['turbidity'].value = 2 + 9 * env.overcast + 8 * fogAmount;
    u['rayleigh'].value = Math.max(0.3, 2.8 * (1 - 0.65 * env.overcast));
    u['mieCoefficient'].value = 0.0035 + 0.02 * env.overcast + 0.03 * fogAmount;
    u['mieDirectionalG'].value = 0.8;
  }
}

// Open band of rings around the camera with per-vertex alpha (opaque at and
// below the horizon, fading out a few degrees above it).
function makeHazeGeometry(): THREE.BufferGeometry {
  const rings = HAZE_RINGS.length;
  const pos = new Float32Array(rings * (HAZE_SEGMENTS + 1) * 3);
  const col = new Float32Array(rings * (HAZE_SEGMENTS + 1) * 4);
  for (let r = 0; r < rings; r++) {
    const [deg, alpha] = HAZE_RINGS[r];
    const y = HAZE_RADIUS * Math.tan((deg * Math.PI) / 180);
    for (let s = 0; s <= HAZE_SEGMENTS; s++) {
      const a = (s / HAZE_SEGMENTS) * Math.PI * 2;
      const v = r * (HAZE_SEGMENTS + 1) + s;
      pos[v * 3] = Math.cos(a) * HAZE_RADIUS;
      pos[v * 3 + 1] = y;
      pos[v * 3 + 2] = Math.sin(a) * HAZE_RADIUS;
      col[v * 4] = 1;
      col[v * 4 + 1] = 1;
      col[v * 4 + 2] = 1;
      col[v * 4 + 3] = alpha;
    }
  }
  const index: number[] = [];
  for (let r = 0; r < rings - 1; r++) {
    for (let s = 0; s < HAZE_SEGMENTS; s++) {
      const a = r * (HAZE_SEGMENTS + 1) + s;
      const b = a + HAZE_SEGMENTS + 1;
      index.push(a, b, a + 1, a + 1, b, b + 1);
    }
  }
  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.BufferAttribute(pos, 3));
  geo.setAttribute('color', new THREE.BufferAttribute(col, 4));
  geo.setIndex(index);
  return geo;
}
