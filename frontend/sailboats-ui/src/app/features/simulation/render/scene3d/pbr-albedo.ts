import * as THREE from 'three';

/**
 * ACES tone mapping desaturates and lifts mid-tones, so albedos tuned for the
 * untone-mapped low level come out washed out on medium/high. Materials passed
 * through {@link enhanceAlbedo} get a saturation / gain correction driven by
 * these shared uniforms: identity on low (exactly the original look), richer
 * and slightly darker on the PBR levels (juicy greens, sand, brick roofs).
 */
export const ALBEDO_SATURATION = { value: 1 };
export const ALBEDO_GAIN = { value: 1 };

/** Correction for the PBR levels; low uses 1 / 1. */
export const PBR_ALBEDO_SATURATION = 1.35;
export const PBR_ALBEDO_GAIN = 0.88;

export function setAlbedoCorrection(pbr: boolean): void {
  ALBEDO_SATURATION.value = pbr ? PBR_ALBEDO_SATURATION : 1;
  ALBEDO_GAIN.value = pbr ? PBR_ALBEDO_GAIN : 1;
}

/**
 * Adds the albedo correction to a standard material (after any other
 * `onBeforeCompile` it already has). `key` must be unique per shader variant.
 */
export function enhanceAlbedo<T extends THREE.MeshStandardMaterial>(mat: T, key: string): T {
  const previous = mat.onBeforeCompile;
  mat.onBeforeCompile = (shader, renderer) => {
    previous.call(mat, shader, renderer);
    shader.uniforms['uAlbedoSat'] = ALBEDO_SATURATION;
    shader.uniforms['uAlbedoGain'] = ALBEDO_GAIN;
    shader.fragmentShader = shader.fragmentShader
      .replace('#include <common>', '#include <common>\nuniform float uAlbedoSat;\nuniform float uAlbedoGain;')
      .replace(
        '#include <color_fragment>',
        `#include <color_fragment>
{
  float albedoLuma = dot(diffuseColor.rgb, vec3(0.2126, 0.7152, 0.0722));
  diffuseColor.rgb = max(mix(vec3(albedoLuma), diffuseColor.rgb, uAlbedoSat), 0.0) * uAlbedoGain;
}`,
      );
  };
  const previousKey = mat.customProgramCacheKey.bind(mat);
  mat.customProgramCacheKey = () => `${previousKey()}|albedo-${key}`;
  return mat;
}
