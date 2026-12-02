import * as THREE from 'three';
import { GraphicsQuality } from '../../../../store/simulation/simulation.models';

// Shaders of the CloudLayer. Cloud colours are linear and go through tone
// mapping like the rest of the scene; the haze they melt into at a distance is
// mixed in afterwards, as three's fog is, so far cloud matches the horizon
// (fog and sky) exactly on every quality level.

export interface DeckUniforms {
  [name: string]: THREE.IUniform;
  uNoise: THREE.IUniform<THREE.Texture>;
  /** Noise tiles per world unit. */
  uScale: THREE.IUniform<number>;
  /** Pattern rotation (cos, sin, -sin, cos): cirrus streaks lie along the wind aloft. */
  uRot: THREE.IUniform<THREE.Vector4>;
  /** Pattern offset at the camera (tiles, wrapped): the deck stays put in the world and drifts. */
  uOffset: THREE.IUniform<THREE.Vector2>;
  /** Ragged scud racing under a gale's deck: offset and amount 0..1. */
  uScudOffset: THREE.IUniform<THREE.Vector2>;
  uScud: THREE.IUniform<number>;
  /** Share of the sky the deck covers 0..1 and its opacity. */
  uCover: THREE.IUniform<number>;
  uOpacity: THREE.IUniform<number>;
  /** Share 0..1 of the deck broken into cells: stratocumulus (low) or cirrocumulus (high). */
  uCells: THREE.IUniform<number>;
  /** Sunlit (thin) and shaded (thick, seen from below) cloud colours. */
  uTopColor: THREE.IUniform<THREE.Color>;
  uBaseColor: THREE.IUniform<THREE.Color>;
  uHaze: THREE.IUniform<THREE.Color>;
  uSunDir: THREE.IUniform<THREE.Vector3>;
  /** Sun colour × direct sunlight: the silver lining. */
  uSunTint: THREE.IUniform<THREE.Color>;
  /** Horizontal distance (from the camera) at which the deck has melted into the haze. */
  uFadeEnd: THREE.IUniform<number>;
}

export interface PuffUniforms {
  [name: string]: THREE.IUniform;
  uPuff: THREE.IUniform<THREE.Texture>;
  uNoise: THREE.IUniform<THREE.Texture>;
  uOpacity: THREE.IUniform<number>;
  uSunDir: THREE.IUniform<THREE.Vector3>;
  uSunTint: THREE.IUniform<THREE.Color>;
  /** Direct sunlight 0..1 (lit sides, silver lining). */
  uSunAmt: THREE.IUniform<number>;
  uHaze: THREE.IUniform<THREE.Color>;
}

/**
 * A cloud deck (stratus / overcast, altostratus, or cirrus with `cirrus`): a
 * flat layer at its height, cut out of the tiling noise by its cover
 * (thresholded fbm), thick parts dark from below and thin parts bright, a
 * silver lining toward the sun, fading into the horizon haze far away. With
 * `uCells` the pattern turns into billowy cells: stratocumulus rolls low,
 * fine cirrocumulus ripples high.
 */
export function createDeckMaterial(noise: THREE.Texture, cirrus: boolean): THREE.ShaderMaterial {
  const uniforms: DeckUniforms = {
    uNoise: { value: noise },
    uScale: { value: 0.01 },
    uRot: { value: new THREE.Vector4(1, 0, 0, 1) },
    uOffset: { value: new THREE.Vector2() },
    uScudOffset: { value: new THREE.Vector2() },
    uScud: { value: 0 },
    uCover: { value: 0 },
    uOpacity: { value: 0 },
    uCells: { value: 0 },
    uTopColor: { value: new THREE.Color(1, 1, 1) },
    uBaseColor: { value: new THREE.Color(0.7, 0.7, 0.7) },
    uHaze: { value: new THREE.Color() },
    uSunDir: { value: new THREE.Vector3(0, 1, 0) },
    uSunTint: { value: new THREE.Color() },
    uFadeEnd: { value: 300 },
  };
  return new THREE.ShaderMaterial({
    uniforms,
    defines: deckDefines(cirrus, 'high'),
    transparent: true,
    depthWrite: false,
    side: THREE.DoubleSide,
    fog: false,
    vertexShader: DECK_VERTEX,
    fragmentShader: DECK_FRAGMENT,
  });
}

/**
 * Convective cloud puffs (an InstancedMesh of camera-facing quads, per-instance
 * colour and a `cloud` attribute: its cell's base and top height and the
 * haze fade 0..1): flat bases, and on medium / high each puff shaded as a soft
 * ball lit by the sun, with a silver lining when the sun is behind it.
 */
export function createPuffMaterial(puff: THREE.Texture, noise: THREE.Texture): THREE.ShaderMaterial {
  const uniforms: PuffUniforms = {
    uPuff: { value: puff },
    uNoise: { value: noise },
    uOpacity: { value: 0.85 },
    uSunDir: { value: new THREE.Vector3(0, 1, 0) },
    uSunTint: { value: new THREE.Color() },
    uSunAmt: { value: 0 },
    uHaze: { value: new THREE.Color() },
  };
  return new THREE.ShaderMaterial({
    uniforms,
    defines: puffDefines('high'),
    transparent: true,
    depthWrite: false,
    fog: false,
    vertexShader: PUFF_VERTEX,
    fragmentShader: PUFF_FRAGMENT,
  });
}

/** Shader variant of a deck: a second, finer noise octave on medium / high. */
export function deckDefines(cirrus: boolean, quality: GraphicsQuality): Record<string, number> {
  const d: Record<string, number> = {};
  if (cirrus) {
    d['CIRRUS'] = 1;
  }
  if (quality !== 'low') {
    d['DETAIL'] = 1;
  }
  return d;
}

/** Shader variant of the puffs: flat-shaded on low, sun-lit on medium, plus billowy detail on high. */
export function puffDefines(quality: GraphicsQuality): Record<string, number> {
  if (quality === 'low') {
    return {};
  }
  return quality === 'high' ? { PUFF_LIT: 1, PUFF_DETAIL: 1 } : { PUFF_LIT: 1 };
}

/** Sets a material's defines, recompiling only when they change. */
export function setDefines(mat: THREE.ShaderMaterial, defines: Record<string, number>): void {
  const cur = mat.defines ?? {};
  const keys = Object.keys(defines);
  if (keys.length === Object.keys(cur).length && keys.every((k) => cur[k] === defines[k])) {
    return;
  }
  mat.defines = defines;
  mat.needsUpdate = true;
}

const DECK_VERTEX = /* glsl */ `
  varying vec3 vWorld;
  void main() {
    vec4 w = modelMatrix * vec4(position, 1.0);
    vWorld = w.xyz;
    gl_Position = projectionMatrix * viewMatrix * w;
  }
`;

const DECK_FRAGMENT = /* glsl */ `
  uniform sampler2D uNoise;
  uniform float uScale;
  uniform vec4 uRot;
  uniform vec2 uOffset;
  uniform vec2 uScudOffset;
  uniform float uScud;
  uniform float uCover;
  uniform float uOpacity;
  uniform float uCells;
  uniform vec3 uTopColor;
  uniform vec3 uBaseColor;
  uniform vec3 uHaze;
  uniform vec3 uSunDir;
  uniform vec3 uSunTint;
  uniform float uFadeEnd;
  varying vec3 vWorld;

  void main() {
    vec3 ray = vWorld - cameraPosition;
    float far = clamp(length(ray.xz) / uFadeEnd, 0.0, 1.0);
    vec2 local = ray.xz * uScale;
    vec2 q = vec2(dot(local, uRot.xy), dot(local, uRot.zw)) + uOffset;
    #ifdef CIRRUS
    float n = texture2D(uNoise, q).b;
    #ifdef DETAIL
    n = mix(n, texture2D(uNoise, q * vec2(2.3, 3.1) + vec2(0.31, 0.17)).b, 0.3);
    #endif
    if (uCells > 0.0) {
      // Cirrocumulus: rows of tiny cells ("baranki").
      n = mix(n, texture2D(uNoise, q * 3.0 + vec2(0.13, 0.71)).a, uCells);
    }
    #else
    float n = texture2D(uNoise, q).r;
    #ifdef DETAIL
    n = mix(n, texture2D(uNoise, q * 3.1 + vec2(0.43, 0.29)).g, 0.3);
    #endif
    if (uCells > 0.0) {
      // Stratocumulus: the layer breaks into lumpy rolls with gaps between them.
      n = mix(n, texture2D(uNoise, q * 1.3 + vec2(0.57, 0.11)).a, uCells);
    }
    if (uScud > 0.0) {
      // A gale: ragged scud racing under the deck.
      n = mix(n, max(n, texture2D(uNoise, local * 1.9 + uScudOffset).g), uScud);
    }
    #endif
    // The noise is equalised: the cover maps to a threshold. Toward the horizon
    // a broken deck closes up (the gaps are seen edge-on) and softens.
    float cover = mix(uCover, sqrt(uCover), far);
    float edge = 1.15 - 1.3 * cover;
    float d = smoothstep(edge - mix(0.12, 0.3, far), edge + 0.22, n);
    float thick = smoothstep(edge, edge + 0.55, n);
    float fwd = max(dot(normalize(ray), uSunDir), 0.0);
    #ifdef CIRRUS
    // Thin ice cloud: bright, glowing round the sun.
    vec3 col = mix(uTopColor, uBaseColor, 0.1 * thick) + uSunTint * (pow(fwd, 5.0) * 0.5 + pow(fwd, 30.0) * 0.8);
    float alpha = d * (0.35 + 0.45 * thick);
    #else
    // From below thick cloud is dark, thin cloud lets the light through and
    // glows toward the sun (silver lining); from above the deck is sunlit.
    float below = step(cameraPosition.y, vWorld.y);
    vec3 col = mix(mix(uBaseColor, uTopColor, 0.8), mix(uTopColor, uBaseColor, 0.3 + 0.7 * thick), below);
    col += uSunTint * ((pow(fwd, 6.0) * 0.6 + pow(fwd, 40.0) * 1.2) * (1.0 - thick) * below);
    float alpha = d;
    #endif
    gl_FragColor = vec4(col, alpha * uOpacity * (1.0 - smoothstep(0.75, 1.0, far)));
    #include <tonemapping_fragment>
    #include <colorspace_fragment>
    gl_FragColor.rgb = mix(gl_FragColor.rgb, linearToOutputTexel(vec4(uHaze, 1.0)).rgb, far * far * 0.9);
  }
`;

const PUFF_VERTEX = /* glsl */ `
  attribute vec3 cloud;
  varying vec2 vUv;
  varying vec3 vColor;
  varying vec3 vCloud;
  varying vec3 vWorld;
  varying vec2 vSeed;
  void main() {
    vUv = uv;
    vCloud = cloud;
    vColor = vec3(1.0);
    mat4 m = modelMatrix;
    #ifdef USE_INSTANCING
    m = modelMatrix * instanceMatrix;
    #endif
    #ifdef USE_INSTANCING_COLOR
    vColor = instanceColor;
    #endif
    vec4 w = m * vec4(position, 1.0);
    vWorld = w.xyz;
    vSeed = fract(m[3].xz * 0.173);
    gl_Position = projectionMatrix * viewMatrix * w;
  }
`;

const PUFF_FRAGMENT = /* glsl */ `
  uniform sampler2D uPuff;
  uniform sampler2D uNoise;
  uniform float uOpacity;
  uniform vec3 uSunDir;
  uniform vec3 uSunTint;
  uniform float uSunAmt;
  uniform vec3 uHaze;
  varying vec2 vUv;
  varying vec3 vColor;
  varying vec3 vCloud;
  varying vec3 vWorld;
  varying vec2 vSeed;

  void main() {
    float a = texture2D(uPuff, vUv).r;
    // Flat bases: a puff is cut off just under its cloud's base.
    float hf = (vWorld.y - vCloud.x) / max(vCloud.y - vCloud.x, 0.5);
    a *= smoothstep(-0.05, 0.04, hf);
    vec3 col = vColor;
    #ifdef PUFF_LIT
    #ifdef PUFF_DETAIL
    a *= 0.55 + 0.9 * texture2D(uNoise, vUv * 0.5 + vSeed).a;
    #endif
    // The puff as a soft ball facing the camera: its normal in world space.
    vec2 q = vUv * 2.0 - 1.0;
    vec3 nv = vec3(q, sqrt(max(1.0 - dot(q, q), 0.0)) + 0.3);
    vec3 n = normalize((vec4(nv, 0.0) * viewMatrix).xyz);
    float lit = 0.88 + 0.27 * smoothstep(-0.35, 0.85, dot(n, uSunDir)) * uSunAmt;
    // Shaded underneath, darkest at the flat base.
    float under = mix(0.8, 1.0, smoothstep(0.0, 0.5, hf)) * (0.95 + 0.05 * n.y);
    col *= lit * under;
    // Silver lining: the thin rim glows when the sun is behind the cloud.
    float fwd = max(dot(normalize(vWorld - cameraPosition), uSunDir), 0.0);
    float rim = 1.0 - smoothstep(0.08, 0.5, a);
    col += uSunTint * ((pow(fwd, 8.0) * 0.8 + pow(fwd, 48.0) * 1.4) * rim * uSunAmt);
    #endif
    gl_FragColor = vec4(col, a * uOpacity);
    #include <tonemapping_fragment>
    #include <colorspace_fragment>
    gl_FragColor.rgb = mix(gl_FragColor.rgb, linearToOutputTexel(vec4(uHaze, 1.0)).rgb, vCloud.z * vCloud.z);
  }
`;
