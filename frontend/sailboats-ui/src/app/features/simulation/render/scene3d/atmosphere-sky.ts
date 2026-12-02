import * as THREE from 'three';
import { Environment } from '../weather-visuals';

const ENV_FAR = 600;
/** Regenerate the environment map when the hour moves this much (or the weather). */
const ENV_HOURS = 0.25;
const ENV_OVERCAST_STEP = 0.08;
const ENV_FOG_STEP = 0.1;

/**
 * The image-based light of the medium/high quality levels: the SkyDome's
 * analytic sky (its geometry and material, shared) baked into a PMREM
 * environment map (`scene.environment`), so every PBR material picks up sky
 * reflections and ambient light. The map is rebaked only when the hour or the
 * weather changes noticeably.
 */
export class AtmosphereSky {
  private readonly envScene = new THREE.Scene();
  private readonly envSky: THREE.Mesh;
  private pmrem: THREE.PMREMGenerator | null = null;
  private envTarget: THREE.WebGLRenderTarget | null = null;
  private lastHour = Number.NaN;
  private lastOvercast = Number.NaN;
  private lastFog = Number.NaN;

  constructor(
    private readonly scene: THREE.Scene,
    skyGeo: THREE.BufferGeometry,
    skyMat: THREE.Material,
  ) {
    this.envSky = new THREE.Mesh(skyGeo, skyMat);
    this.envScene.add(this.envSky);
  }

  /** Renderer used to bake the environment map (none = no reflections). */
  setRenderer(renderer: THREE.WebGLRenderer | null): void {
    if (!renderer) {
      return;
    }
    this.pmrem ??= new THREE.PMREMGenerator(renderer);
  }

  /** Call after the sky material's uniforms are set for this frame. */
  update(env: Environment): void {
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
    if (this.scene.environment === this.envTarget?.texture) {
      this.scene.environment = null;
    }
    this.envTarget?.dispose();
    this.envTarget = null;
    this.pmrem?.dispose();
    this.pmrem = null;
    this.envScene.remove(this.envSky);
  }
}
