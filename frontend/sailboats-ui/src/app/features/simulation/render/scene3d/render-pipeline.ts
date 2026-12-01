import * as THREE from 'three';
import { EffectComposer } from 'three/examples/jsm/postprocessing/EffectComposer.js';
import { OutputPass } from 'three/examples/jsm/postprocessing/OutputPass.js';
import { RenderPass } from 'three/examples/jsm/postprocessing/RenderPass.js';
import { UnrealBloomPass } from 'three/examples/jsm/postprocessing/UnrealBloomPass.js';
import { QualityProfile } from './quality';

const MSAA_SAMPLES = 4;
const BLOOM_STRENGTH_DAY = 0.28;
const BLOOM_STRENGTH_NIGHT = 0.6;
const BLOOM_RADIUS = 0.45;
const BLOOM_THRESHOLD = 0.82;

/**
 * Renderer settings and post-processing for a quality level:
 * - low: no tone mapping, no shadows, plain `renderer.render` (the original look);
 * - medium: ACES filmic tone mapping + soft (PCF) shadow maps;
 * - high: the same through an EffectComposer — multisampled HDR render target
 *   (MSAA), a subtle UnrealBloom (sun glitter, lamps, windows, lightning) and
 *   the OutputPass (tone mapping + sRGB).
 * Switching levels creates / frees the composer on the fly.
 */
export class RenderPipeline {
  private composer: EffectComposer | null = null;
  private bloom: UnrealBloomPass | null = null;
  private output: OutputPass | null = null;
  private width = 1;
  private height = 1;
  private pixelRatio = 1;

  constructor(
    private readonly renderer: THREE.WebGLRenderer,
    private readonly scene: THREE.Scene,
    private readonly camera: THREE.Camera,
  ) {}

  apply(profile: QualityProfile): void {
    const r = this.renderer;
    r.toneMapping = profile.pbr ? THREE.ACESFilmicToneMapping : THREE.NoToneMapping;
    r.toneMappingExposure = profile.exposure;
    r.shadowMap.enabled = profile.shadows;
    r.shadowMap.type = THREE.PCFSoftShadowMap;
    r.shadowMap.needsUpdate = true;
    if (profile.postprocess && !this.composer) {
      this.createComposer();
    } else if (!profile.postprocess && this.composer) {
      this.disposeComposer();
    }
  }

  setSize(width: number, height: number, pixelRatio: number): void {
    this.width = width;
    this.height = height;
    this.pixelRatio = pixelRatio;
    if (this.composer) {
      this.composer.setPixelRatio(pixelRatio);
      this.composer.setSize(width, height);
    }
  }

  /** Bloom a little stronger after dusk (lamps, windows, lightning). */
  setNight(night: number): void {
    if (this.bloom) {
      this.bloom.strength = BLOOM_STRENGTH_DAY + (BLOOM_STRENGTH_NIGHT - BLOOM_STRENGTH_DAY) * night;
    }
  }

  render(dt: number): void {
    if (this.composer) {
      this.composer.render(dt);
    } else {
      this.renderer.render(this.scene, this.camera);
    }
  }

  dispose(): void {
    this.disposeComposer();
  }

  private createComposer(): void {
    const target = new THREE.WebGLRenderTarget(
      Math.max(1, Math.round(this.width * this.pixelRatio)),
      Math.max(1, Math.round(this.height * this.pixelRatio)),
      { type: THREE.HalfFloatType, samples: MSAA_SAMPLES },
    );
    const composer = new EffectComposer(this.renderer, target);
    composer.setPixelRatio(this.pixelRatio);
    composer.setSize(this.width, this.height);
    composer.addPass(new RenderPass(this.scene, this.camera));
    this.bloom = new UnrealBloomPass(new THREE.Vector2(this.width, this.height), BLOOM_STRENGTH_DAY, BLOOM_RADIUS, BLOOM_THRESHOLD);
    composer.addPass(this.bloom);
    this.output = new OutputPass();
    composer.addPass(this.output);
    this.composer = composer;
  }

  private disposeComposer(): void {
    this.bloom?.dispose();
    this.output?.dispose();
    this.composer?.dispose();
    this.bloom = null;
    this.output = null;
    this.composer = null;
  }
}
