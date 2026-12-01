import { GraphicsQuality } from '../../../../store/simulation/simulation.models';

/**
 * What each graphics quality turns on in the 3D view.
 *
 * - low: the original look — unlit-ish standard materials, gradient sky, no
 *   tone mapping, shadows, environment reflections or post-processing. Fast.
 * - medium: physically based rendering — ACES tone mapping, an atmospheric
 *   (Preetham) sky lighting the scene through a PMREM environment map, sun
 *   shadows around the player, shaded water (Fresnel reflections, sun glitter,
 *   ripples, shore and crest foam) and terrain detail.
 * - high: medium plus bigger, softer shadows, bloom with MSAA, sun-lit clouds
 *   and a denser water mesh.
 *
 * The water mesh decides how close to a shore the waves can run (they fade
 * out over about one mesh step before the waterline, see WaveField): 150 units
 * over 120 / 160 / 240 segments = 1.25 / 0.94 / 0.63 units per step.
 */
export interface QualityProfile {
  quality: GraphicsQuality;
  /** PBR pipeline: tone mapping, atmospheric sky + environment map, shaded water/terrain. */
  pbr: boolean;
  shadows: boolean;
  shadowMapSize: number;
  /** Half-size (world units) of the shadow-casting area around the player. */
  shadowExtent: number;
  /** Bloom + MSAA post-processing. */
  postprocess: boolean;
  /** Clouds brighter on their sunward side. */
  litClouds: boolean;
  waterSegments: number;
  maxPixelRatio: number;
  maxRenderPixels: number;
  exposure: number;
}

export const QUALITY_PROFILES: Readonly<Record<GraphicsQuality, QualityProfile>> = {
  low: {
    quality: 'low',
    pbr: false,
    shadows: false,
    shadowMapSize: 0,
    shadowExtent: 0,
    postprocess: false,
    litClouds: false,
    waterSegments: 120,
    maxPixelRatio: 1,
    maxRenderPixels: 1_200_000,
    exposure: 1,
  },
  medium: {
    quality: 'medium',
    pbr: true,
    shadows: true,
    shadowMapSize: 1024,
    shadowExtent: 20,
    postprocess: false,
    litClouds: false,
    waterSegments: 160,
    maxPixelRatio: 1.5,
    maxRenderPixels: 2_000_000,
    exposure: 1.2,
  },
  high: {
    quality: 'high',
    pbr: true,
    shadows: true,
    shadowMapSize: 2048,
    shadowExtent: 28,
    postprocess: true,
    litClouds: true,
    waterSegments: 240,
    maxPixelRatio: 2,
    maxRenderPixels: 2_500_000,
    exposure: 1.2,
  },
};

export function qualityProfile(q: GraphicsQuality | null | undefined): QualityProfile {
  return (q && QUALITY_PROFILES[q]) || QUALITY_PROFILES.high;
}
