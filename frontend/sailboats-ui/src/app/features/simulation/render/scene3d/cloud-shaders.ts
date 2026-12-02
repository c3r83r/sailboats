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
  /** Share of the sky the deck covers 0..1 and its opacity. */
  uCover: THREE.IUniform<number>;
  uOpacity: THREE.IUniform<number>;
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
  /** Toward the sun: the silver lining. */
  uSunDir: THREE.IUniform<THREE.Vector3>;
  /** The light shading the clouds: from the sun's side, never from below the horizon. */
  uLightDir: THREE.IUniform<THREE.Vector3>;
  uSunTint: THREE.IUniform<THREE.Color>;
  /** Direct sunlight 0..1 (silver lining). */
  uSunAmt: THREE.IUniform<number>;
  /** Sunlit and shaded (sky-lit) cloud colours, and how far the sunlit side reaches the sunlit colour. */
  uLight: THREE.IUniform<THREE.Color>;
  uShade: THREE.IUniform<THREE.Color>;
  uDirect: THREE.IUniform<number>;
  uHaze: THREE.IUniform<THREE.Color>;
}

/**
 * A cloud deck at its height round the camera: a smooth sheet (the overcast
 * ceiling, the altostratus veil), or with `cirrus` thin fibrous cirrus cut out
 * of the tiling noise by its cover (thresholded fbm). Shaded from below and
 * lit by the sun, glowing round it where thin, fading into the horizon haze
 * far away.
 */
export function createDeckMaterial(noise: THREE.Texture, cirrus: boolean): THREE.ShaderMaterial {
  const uniforms: DeckUniforms = {
    uNoise: { value: noise },
    uScale: { value: 0.01 },
    uRot: { value: new THREE.Vector4(1, 0, 0, 1) },
    uOffset: { value: new THREE.Vector2() },
    uCover: { value: 0 },
    uOpacity: { value: 0 },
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
 * Cloud puffs: an InstancedMesh of camera-facing quads, each a soft ball of a
 * 3D cloud. Per instance: `cloud` (its cloud's base and top height, the haze
 * fade 0..1, the vertical radius of the volume it is shaded as part of),
 * `shape` (that volume's centre and horizontal radius) and `tint` (brightness,
 * opacity, optical density). A cloud is
 * shaded as one volume: sunlight through it (darker
 * away from the sun and toward the flat base), sky light from above, darker
 * crevices between its puffs and a silver lining round its thin edges toward
 * the sun — per pixel on medium and high, per puff on low.
 */
export function createPuffMaterial(puff: THREE.Texture, noise: THREE.Texture): THREE.ShaderMaterial {
  const uniforms: PuffUniforms = {
    uPuff: { value: puff },
    uNoise: { value: noise },
    uOpacity: { value: 0.9 },
    uSunDir: { value: new THREE.Vector3(0, 1, 0) },
    uLightDir: { value: new THREE.Vector3(0, 1, 0) },
    uSunTint: { value: new THREE.Color() },
    uSunAmt: { value: 0 },
    uLight: { value: new THREE.Color(1, 1, 1) },
    uShade: { value: new THREE.Color(0.7, 0.7, 0.7) },
    uDirect: { value: 1 },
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

/** Shader variant of a deck: fibrous cirrus (with a second, finer noise octave on medium / high) or a smooth sheet. */
export function deckDefines(cirrus: boolean, quality: GraphicsQuality): Record<string, number> {
  if (!cirrus) {
    return {};
  }
  return quality === 'low' ? { CIRRUS: 1 } : { CIRRUS: 1, DETAIL: 1 };
}

/** Shader variant of the puffs: shaded per puff on low, per pixel on medium, plus ragged lumpy edges on high. */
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
  uniform float uCover;
  uniform float uOpacity;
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
    float fwd = max(dot(normalize(ray), uSunDir), 0.0);
    #ifdef CIRRUS
    float n = texture2D(uNoise, q).b;
    #ifdef DETAIL
    n = mix(n, texture2D(uNoise, q * vec2(2.3, 3.1) + vec2(0.31, 0.17)).b, 0.3);
    #endif
    // The noise is equalised: the cover maps to a threshold. Toward the horizon
    // the streaks close up (seen edge-on) and soften.
    float cover = mix(uCover, sqrt(uCover), far);
    float edge = 1.15 - 1.3 * cover;
    float d = smoothstep(edge - mix(0.12, 0.3, far), edge + 0.22, n);
    float thick = smoothstep(edge, edge + 0.55, n);
    // Thin ice cloud: bright, glowing round the sun.
    vec3 col = mix(uTopColor, uBaseColor, 0.1 * thick) + uSunTint * (pow(fwd, 5.0) * 0.5 + pow(fwd, 30.0) * 0.8);
    float alpha = d * (0.35 + 0.45 * thick);
    #else
    // A smooth sheet: no holes and no pattern, only a broad, faint mottling of
    // its thickness (the blurred broad noise, a few hundred units across).
    float n = texture2D(uNoise, q, 3.0).r;
    float thick = clamp(uCover * (0.88 + 0.24 * n), 0.0, 1.0);
    // From below it is dark where thick; a thin veil shows the sun as through
    // ground glass. From above it is sunlit.
    float below = step(cameraPosition.y, vWorld.y);
    vec3 col = mix(mix(uBaseColor, uTopColor, 0.8), mix(uTopColor, uBaseColor, 0.35 + 0.65 * thick), below);
    col += uSunTint * ((pow(fwd, 6.0) * 0.5 + pow(fwd, 40.0) * 0.9) * (1.0 - thick) * below);
    float alpha = 1.0;
    #endif
    gl_FragColor = vec4(col, alpha * uOpacity * (1.0 - smoothstep(0.75, 1.0, far)));
    #include <tonemapping_fragment>
    #include <colorspace_fragment>
    gl_FragColor.rgb = mix(gl_FragColor.rgb, linearToOutputTexel(vec4(uHaze, 1.0)).rgb, far * far * 0.9);
  }
`;

// Light of a point of a cloud, shared by the per-puff (vertex, low) and the
// per-pixel (fragment) shading. L is the point in the unit sphere of the volume
// it is shaded as part of (an ellipsoid over the cloud's base), invR that
// volume's inverse radii (across, up).
const CLOUD_LIGHT = /* glsl */ `
  uniform vec3 uLightDir;
  uniform vec3 uLight;
  uniform vec3 uShade;
  uniform float uDirect;

  // Sunlight left after the way through the cloud toward the light
  // (Beer-Lambert), the way measured in the cloud's size so that big and small
  // clouds shade alike (density: thick towers 1, thin cloudlets far less):
  // bright on the sun's side, dark away from it.
  float cloudSun(vec3 L, vec2 invR, float density) {
    vec3 D = uLightDir * vec3(invR.x, invR.y, invR.x);
    float a = dot(D, D);
    float b = dot(L, D);
    float disc = b * b - a * (dot(L, L) - 1.0);
    if (disc <= 0.0) {
      return 1.0;
    }
    float s = sqrt(disc);
    float way = max(0.0, (s - b) / a - max(-(b + s) / a, 0.0));
    return exp(-1.7 * density * way * sqrt(invR.x * invR.y));
  }

  // Sky light from above (dimmer toward the flat base, hf 0..1 up the cloud,
  // and in its crevices, ao), the sunlit colour where the sun gets through.
  vec3 cloudColour(vec3 L, vec2 invR, vec3 n, float hf, float ao, float density) {
    float direct = cloudSun(L, invR, density) * (0.75 + 0.25 * max(dot(n, uLightDir), 0.0));
    float sky = mix(0.58, 1.0, hf) * (0.88 + 0.12 * n.y) * ao;
    vec3 ambient = mix(uShade, uLight, 0.35 * hf) * sky;
    return mix(ambient, uLight, clamp(direct * uDirect, 0.0, 1.0));
  }

  // Crevices and the inside of a cloud see less sky (less so in thin cloud).
  float cloudOcclusion(vec3 L, float density) {
    return 1.0 - (1.0 - mix(0.76, 1.0, smoothstep(0.3, 0.95, length(L)))) * min(density, 1.0);
  }
`;

const PUFF_VERTEX = /* glsl */ `
  attribute vec4 cloud;
  attribute vec4 shape;
  attribute vec3 tint;
  varying vec2 vUv;
  varying vec3 vWorld;
  varying vec3 vVol;
  varying vec2 vInvR;
  varying float vRadius;
  varying vec3 vCloud;
  varying vec3 vTint;
  varying vec2 vSeed;
  #ifndef PUFF_LIT
  varying vec3 vColor;
  #endif
  ${CLOUD_LIGHT}

  void main() {
    vUv = uv;
    mat4 m = modelMatrix;
    #ifdef USE_INSTANCING
    m = modelMatrix * instanceMatrix;
    #endif
    vec4 w = m * vec4(position, 1.0);
    // Locals first: GLSL ES 1.0 (WebGL1) need not read varyings back.
    vec2 invR = 1.0 / max(vec2(shape.w, cloud.w), vec2(0.05));
    vec3 inv = vec3(invR.x, invR.y, invR.x);
    float radius = 0.5 * length(m[0].xyz);
    vWorld = w.xyz;
    vInvR = invR;
    vVol = (w.xyz - shape.xyz) * inv;
    vRadius = radius;
    vCloud = cloud.xyz;
    vTint = tint;
    vSeed = fract(m[3].xz * 0.173);
    #ifndef PUFF_LIT
    // Low: the whole puff shaded flat, at the front of its ball.
    vec3 c = m[3].xyz;
    vec3 p = c + normalize(cameraPosition - c) * radius * 0.5;
    p.y = max(p.y, cloud.x);
    vec3 L = (p - shape.xyz) * inv;
    vec3 n = normalize(L * inv + vec3(0.0, 1e-4, 0.0));
    float hf = clamp((p.y - cloud.x) / max(cloud.y - cloud.x, 0.5), 0.0, 1.0);
    vColor = cloudColour(L, invR, n, hf, cloudOcclusion(L, tint.z), tint.z) * tint.x;
    #endif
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
  varying vec3 vWorld;
  varying vec3 vVol;
  varying vec2 vInvR;
  varying float vRadius;
  varying vec3 vCloud;
  varying vec3 vTint;
  varying vec2 vSeed;
  #ifndef PUFF_LIT
  varying vec3 vColor;
  #endif
  ${CLOUD_LIGHT}

  void main() {
    float puff = texture2D(uPuff, vUv).r;
    float span = max(vCloud.y - vCloud.x, 0.5);
    // Flat bases: a puff is cut off just under its cloud's base, seen from
    // below or the side (from above the cloud hides its base anyway).
    float cut = smoothstep(-0.05, 0.04, (vWorld.y - vCloud.x) / span);
    float a = puff * mix(cut, 1.0, smoothstep(vCloud.y, vCloud.y + 0.5 * span, cameraPosition.y));
    #ifdef PUFF_LIT
    // Soft lumps (the smooth fine noise: the billowy channel's creases would
    // draw a net across big puffs).
    float lumps = texture2D(uNoise, vUv * 0.5 + vSeed).g;
    #ifdef PUFF_DETAIL
    // Ragged edges; the core stays solid.
    a *= mix(0.7 + 0.6 * lumps, 1.0, smoothstep(0.3, 0.75, puff));
    #endif
    #endif
    a *= uOpacity * vTint.y;
    if (a < 0.003) {
      discard;
    }
    #ifdef PUFF_LIT
    vec2 q = vUv * 2.0 - 1.0;
    float z = sqrt(max(1.0 - dot(q, q), 0.0));
    vec3 toCam = normalize(cameraPosition - vWorld);
    vec3 inv = vec3(vInvR.x, vInvR.y, vInvR.x);
    // The point on the puff's ball facing the camera; from below, the cloud's
    // base reads flat (nothing under it).
    vec3 off = toCam * (z * vRadius);
    off.y = max(vWorld.y + off.y, vCloud.x) - vWorld.y;
    vec3 L = vVol + off * inv;
    float hf = clamp((vWorld.y + off.y - vCloud.x) / span, 0.0, 1.0);
    // The ball's normal bent well toward the whole cloud's, so the cloud reads
    // as one rounded mass with lumps on it rather than a heap of balls.
    vec3 nb = normalize((vec4(q, z + 0.3, 0.0) * viewMatrix).xyz);
    vec3 nv = normalize(L * inv + vec3(0.0, 1e-4, 0.0));
    vec3 n = normalize(0.6 * nb + nv);
    float ao = cloudOcclusion(L, vTint.z) * (0.95 + 0.1 * lumps);
    vec3 col = cloudColour(L, vInvR, n, hf, ao, vTint.z) * vTint.x;
    // Silver lining: the cloud's thin outer edges glow when the sun is behind it.
    float fwd = max(dot(-toCam, uSunDir), 0.0);
    float rim = (1.0 - smoothstep(0.08, 0.5, puff)) * smoothstep(0.55, 0.95, length(L));
    col += uSunTint * ((pow(fwd, 8.0) * 0.8 + pow(fwd, 48.0) * 1.4) * rim * uSunAmt);
    #else
    vec3 col = vColor;
    #endif
    gl_FragColor = vec4(col, a);
    #include <tonemapping_fragment>
    #include <colorspace_fragment>
    gl_FragColor.rgb = mix(gl_FragColor.rgb, linearToOutputTexel(vec4(uHaze, 1.0)).rgb, vCloud.z * vCloud.z);
  }
`;
