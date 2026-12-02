import * as THREE from 'three';
import { Lagoon, SurfSpot } from '../../../../store/simulation/simulation.models';
import { reefShare } from '../surf-spots';
import { TerrainField } from '../terrain-field';
import { LAGOON_MAX_DEPTH, lagoonFactor } from './lagoon-zones';
import { QUALITY_PROFILES, QualityProfile } from './quality';
import { FrameContext, SceneModule, frozenLake } from './scene-types';
import { BREAKER_RATIO, DEEP_WATER, SHOAL_GAIN, WaveField } from './wave-field';

const WATER_SIZE = 150;
const DEEP_COLOR = new THREE.Color('#1f79a6');
const SHALLOW_COLOR = new THREE.Color('#3fb7c2');
const DEEP_ALPHA = 0.96;
const SHALLOW_ALPHA = 0.42;
/** Depth (normalised terrain units) by which the water is fully deep-coloured. */
const SHALLOW_DEPTH = 0.045;
/** Surf: foam within this depth of the shoreline (normalised units). */
const FOAM_DEPTH = 0.018;
/**
 * Lagoons: clear turquoise over sand (sRGB) - pale and see-through over the
 * bar and the rim, a fuller, less transparent turquoise toward the
 * waist-deep middle - with surf only at the rim.
 */
const LAGOON_SHALLOW = new THREE.Color('#8fe6d4');
const LAGOON_DEEP = new THREE.Color('#2fb4b8');
const LAGOON_SHALLOW_ALPHA = 0.28;
const LAGOON_DEEP_ALPHA = 0.62;
/** Depth (normalised terrain units) where the lagoon water reaches its deepest colour: the middle of the basin. */
const LAGOON_FULL_DEPTH = 0.062;
const REEF_COLOR = new THREE.Color('#6fcfb0'); // surf spots: sunlit reef under clear water
const REEF_MIX = 0.6;
const REEF_ALPHA = 0.4;
const LAGOON_SURF = 0.2; // share of FOAM_DEPTH that still foams inside a lagoon
/** Sea level in the shore map (the height bytes: 128 of 255), and the value from which a pixel is dry land. */
const SHORE_SEA = (128 / 255).toFixed(5);
const SHORE_LAND = (128.35 / 255).toFixed(5);
/** Normalised depth (0..1 of the height map) per unit of shore-map value below sea level. */
const SHORE_DEPTH_SCALE = (255 / 127).toFixed(5);
/** Lacy foam along the waterline out to this normalised depth (per pixel, from the shore map). */
const EDGE_FOAM_DEPTH = '0.016';

// Shaded water (medium / high).
const RIPPLE_TEXTURE_SIZE = 256;
/** Two ripple layers: fine and fast, broad and slow, at different angles. */
const RIPPLE_FINE_TILE = 1.7;
const RIPPLE_BROAD_TILE = 6.5;
const RIPPLE_BROAD_ANGLE = 0.62; // rad off the fine layer
/** Ripples fade out with distance: far water is a smooth mirror of the sky. */
const RIPPLE_FADE_NEAR = 12;
const RIPPLE_FADE_FAR = 55;
const PBR_ROUGHNESS = 0.06;
/** Deep water on the PBR levels: darker navy-turquoise under the reflections. */
const PBR_DEEP_TINT = new THREE.Color(0.5, 0.68, 0.78);
const FOAM_COLOR = 'vec3(0.9, 0.94, 0.96)';
/** Lagoon water on PBR: cancels most of PBR_DEEP_TINT so the turquoise stays light. */
const LAGOON_LIFT = `vec3(${(0.95 / PBR_DEEP_TINT.r).toFixed(3)}, ${(0.95 / PBR_DEEP_TINT.g).toFixed(3)}, ${(0.95 / PBR_DEEP_TINT.b).toFixed(3)})`;

/**
 * The sea: a subdivided plane following the player, its vertices displaced by
 * the {@link WaveField} so the sea has real height. Heights and analytic
 * normals are written straight into the buffers (no per-frame
 * `computeVertexNormals()` and no per-vertex wind trigonometry). Boats and
 * buoys sample the same field, so they ride exactly these waves.
 *
 * Over the terrain, each vertex is tinted and made more transparent where the
 * water is shallow, so beaches get turquoise shallows and the seabed shows
 * through. The plane moves in whole vertex steps, so a vertex always samples
 * the same world point and the depth colours are only recomputed when it steps
 * (or the map changes) — not every frame.
 *
 * Toward a shore the waves feel the bottom (see {@link WaveField}): they pile
 * up, break and fade out at the waterline, so a crest never washes over the
 * land and a trough never bares the seabed. Each vertex caches the depth the
 * waves feel there (and its gradient) when the plane steps. The height map
 * also goes to the shader as a small texture: water pixels over dry land are
 * dropped, so the shoreline is the terrain's own, however coarse the mesh.
 *
 * Quality: low keeps the original matte material. Medium/high use a glossy PBR
 * surface — Fresnel sky reflections from the environment map, a sharp sun
 * glitter path, a scrolling procedural ripple normal map scaled by the wind,
 * animated surf foam along the shore (from the height map) and foam on the
 * crests of big waves — and receive shadows. High also uses a denser mesh.
 */
export class WaterSurface implements SceneModule {
  private mesh: THREE.Mesh;
  private geo!: THREE.PlaneGeometry;
  /** Rest-pose local x/z of every vertex (xyz triplets). */
  private base!: Float32Array;
  private colors!: Float32Array;
  private foam!: Float32Array;
  private lagoon!: Float32Array;
  /** Per vertex: the depth the waves feel (scene units) and its gradient by world x / z. */
  private shoal!: Float32Array;
  private shoalRevision = -1;
  private shoalDirty = true;
  private lagoons: readonly Lagoon[] = [];
  private surfSpots: readonly SurfSpot[] = [];
  private step = 1;
  private segments = 0;
  private readonly basicMat: THREE.MeshStandardMaterial;
  private pbrMat: THREE.MeshStandardMaterial | null = null;
  private ripple: THREE.DataTexture | null = null;
  /** The terrain heights as a texture (red = the height byte): which pixels are land. */
  private shoreMap: THREE.DataTexture | null = null;
  private readonly uniforms = {
    uTime: { value: 0 },
    uCrest: { value: 0.12 },
    uCrestBand: { value: 0.08 },
    uCrestStrength: { value: 0 },
    uRippleFine: { value: new THREE.Vector2() },
    uRippleBroad: { value: new THREE.Vector2() },
    uRippleStrength: { value: 0.3 },
    uShoreMap: { value: null as THREE.Texture | null },
    /** World xz -> shore map uv: scale (xy) and offset (zw). */
    uShoreUv: { value: new THREE.Vector4(1, 1, 0, 0) },
    uShoreOn: { value: 0 },
    uBreakDepth: { value: 0.4 },
    uBreakStrength: { value: 0.5 },
  };
  private field: TerrainField | null = null;
  private colorsDirty = true;
  private originX = Number.NaN;
  private originZ = Number.NaN;
  private shoalX = Number.NaN;
  private shoalZ = Number.NaN;
  private rippleDriftX = 0;
  private rippleDriftY = 0;

  constructor(private readonly scene: THREE.Scene) {
    this.basicMat = new THREE.MeshStandardMaterial({
      color: 0xffffff,
      vertexColors: true, // rgb tint + alpha per vertex (deep: #1f79a6 at 0.96)
      roughness: 0.78,
      metalness: 0.04,
      transparent: true,
    });
    // The matte water keeps its look; it only learns where the land is.
    const u = this.uniforms;
    this.basicMat.onBeforeCompile = (shader) => {
      shader.uniforms['uShoreMap'] = u.uShoreMap;
      shader.uniforms['uShoreUv'] = u.uShoreUv;
      shader.uniforms['uShoreOn'] = u.uShoreOn;
      shader.vertexShader = shader.vertexShader
        .replace('#include <common>', '#include <common>\nvarying vec2 vWorldXZ;')
        .replace('#include <begin_vertex>', '#include <begin_vertex>\nvWorldXZ = (modelMatrix * vec4(position, 1.0)).xz;');
      shader.fragmentShader = shader.fragmentShader
        .replace('#include <common>', `#include <common>\n${SHORE_UNIFORMS}\nvarying vec2 vWorldXZ;`)
        .replace('#include <color_fragment>', `#include <color_fragment>\n${SHORE_DISCARD}`);
    };
    this.basicMat.customProgramCacheKey = () => 'sailboats-water-basic';
    this.buildGeometry(QUALITY_PROFILES.low.waterSegments);
    this.mesh = new THREE.Mesh(this.geo, this.basicMat);
    // The plane follows the player and always covers the view; skip the
    // bounding-sphere test (its rest-pose bounds would be stale anyway).
    this.mesh.frustumCulled = false;
    scene.add(this.mesh);
  }

  /** Terrain under the water (null = open water everywhere). */
  setTerrain(field: TerrainField | null): void {
    if (field !== this.field) {
      this.field = field;
      this.colorsDirty = true;
      this.shoreMap?.dispose();
      this.shoreMap = field ? makeShoreMap(field) : null;
      const u = this.uniforms;
      u.uShoreMap.value = this.shoreMap;
      u.uShoreOn.value = field ? 1 : 0;
      if (field) {
        // Node (i, j) sits at world (i, j) * cell and at the centre of texel (i, j).
        u.uShoreUv.value.set(1 / (field.cols * field.cell), 1 / (field.rows * field.cell), 0.5 / field.cols, 0.5 / field.rows);
      }
    }
  }

  /** The map's lagoons (shallow basins behind sand spits). */
  setLagoons(lagoons: readonly Lagoon[] | null | undefined): void {
    const next = lagoons ?? [];
    if (next !== this.lagoons) {
      this.lagoons = next;
      this.colorsDirty = true;
    }
  }

  /** The map's surf spots: a sandy teal bank under the water. */
  setSurfSpots(spots: readonly SurfSpot[] | null | undefined): void {
    const next = spots ?? [];
    if (next !== this.surfSpots) {
      this.surfSpots = next;
      this.colorsDirty = true;
    }
  }

  setQuality(profile: QualityProfile): void {
    if (profile.waterSegments !== this.segments) {
      const old = this.geo;
      this.buildGeometry(profile.waterSegments);
      this.mesh.geometry = this.geo;
      old.dispose();
    }
    if (profile.pbr) {
      this.mesh.material = this.pbrMat ?? (this.pbrMat = this.makePbrMaterial());
    } else {
      this.mesh.material = this.basicMat;
      this.pbrMat?.dispose();
      this.pbrMat = null;
      this.ripple?.dispose();
      this.ripple = null;
    }
    this.mesh.receiveShadow = profile.shadows;
  }

  update(frame: FrameContext): void {
    // A frozen lake: the ice sheet (IceSurface) takes the water's place.
    this.mesh.visible = !frozenLake(frame);
    if (!this.mesh.visible) {
      return;
    }
    const { t, waves } = frame;
    // Greyer water under a heavy sky (the lights already handle day and night).
    const tint = frame.env.waterTint;
    const mat = this.mesh.material as THREE.MeshStandardMaterial;
    mat.color.setRGB(tint[0], tint[1], tint[2]);
    if (mat === this.pbrMat) {
      mat.color.multiply(PBR_DEEP_TINT);
    }
    const step = this.step;
    const ox = Math.round(frame.focusX / step) * step;
    const oz = Math.round(frame.focusY / step) * step;
    this.mesh.position.set(ox, 0, oz);
    if (this.colorsDirty || ox !== this.originX || oz !== this.originZ) {
      this.originX = ox;
      this.originZ = oz;
      this.colorsDirty = false;
      this.updateColors(ox, oz);
    }
    // The waves look one mesh step around for the shallowest water, so a quad
    // that touches the shore carries no wave.
    waves.setShoalReach(step);
    if (this.shoalDirty || ox !== this.shoalX || oz !== this.shoalZ || waves.shoalRevision !== this.shoalRevision) {
      this.shoalX = ox;
      this.shoalZ = oz;
      this.shoalDirty = false;
      this.shoalRevision = waves.shoalRevision;
      this.updateShoal(ox, oz, waves);
    }
    const posAttr = this.geo.attributes['position'] as THREE.BufferAttribute;
    const nrmAttr = this.geo.attributes['normal'] as THREE.BufferAttribute;
    const pos = posAttr.array as Float32Array;
    const nrm = nrmAttr.array as Float32Array;
    // The plane is a regular grid, row by row from its -x / -z corner (see buildGeometry).
    const side = this.segments + 1;
    waves.sampleGrid(ox - WATER_SIZE / 2, oz - WATER_SIZE / 2, step, side, side, t, pos, nrm, waves.hasBathymetry ? this.shoal : null);
    posAttr.needsUpdate = true;
    nrmAttr.needsUpdate = true;

    if (this.pbrMat && this.ripple) {
      this.updateShading(frame);
    }
  }

  dispose(): void {
    this.scene.remove(this.mesh);
    this.geo.dispose();
    this.basicMat.dispose();
    this.pbrMat?.dispose();
    this.ripple?.dispose();
    this.shoreMap?.dispose();
    this.shoreMap = null;
    this.uniforms.uShoreMap.value = null;
  }

  private buildGeometry(segments: number): void {
    this.segments = segments;
    this.step = WATER_SIZE / segments;
    const geo = new THREE.PlaneGeometry(WATER_SIZE, WATER_SIZE, segments, segments);
    geo.rotateX(-Math.PI / 2);
    const pos = geo.attributes['position'] as THREE.BufferAttribute;
    this.base = Float32Array.from(pos.array as Float32Array);
    pos.setUsage(THREE.DynamicDrawUsage);
    (geo.attributes['normal'] as THREE.BufferAttribute).setUsage(THREE.DynamicDrawUsage);
    this.colors = new Float32Array(pos.count * 4);
    const colorAttr = new THREE.BufferAttribute(this.colors, 4);
    colorAttr.setUsage(THREE.DynamicDrawUsage);
    geo.setAttribute('color', colorAttr);
    this.foam = new Float32Array(pos.count);
    const foamAttr = new THREE.BufferAttribute(this.foam, 1);
    foamAttr.setUsage(THREE.DynamicDrawUsage);
    geo.setAttribute('foam', foamAttr);
    this.lagoon = new Float32Array(pos.count);
    const lagoonAttr = new THREE.BufferAttribute(this.lagoon, 1);
    lagoonAttr.setUsage(THREE.DynamicDrawUsage);
    geo.setAttribute('lagoon', lagoonAttr);
    this.shoal = new Float32Array(pos.count * 3);
    for (let i = 0; i < this.shoal.length; i += 3) {
      this.shoal[i] = DEEP_WATER;
    }
    const shoalAttr = new THREE.BufferAttribute(this.shoal, 3);
    shoalAttr.setUsage(THREE.DynamicDrawUsage);
    geo.setAttribute('shoal', shoalAttr);
    this.geo = geo;
    this.colorsDirty = true;
    this.shoalDirty = true;
  }

  // The depth the waves feel at every vertex, and its gradient across the mesh
  // (central differences between neighbouring vertices: exactly the slope the
  // interpolated surface has).
  private updateShoal(ox: number, oz: number, waves: WaveField): void {
    const shoal = this.shoal;
    const side = this.segments + 1;
    const step = this.step;
    const x0 = ox - WATER_SIZE / 2;
    const z0 = oz - WATER_SIZE / 2;
    if (!waves.hasBathymetry) {
      for (let o = 0; o < shoal.length; o += 3) {
        shoal[o] = DEEP_WATER;
        shoal[o + 1] = 0;
        shoal[o + 2] = 0;
      }
    } else {
      for (let j = 0, o = 0; j < side; j++) {
        const z = z0 + j * step;
        for (let i = 0; i < side; i++, o += 3) {
          shoal[o] = waves.shoalDepth(x0 + i * step, z);
        }
      }
      const row = side * 3;
      for (let j = 0, o = 0; j < side; j++) {
        for (let i = 0; i < side; i++, o += 3) {
          const w = i > 0 ? o - 3 : o;
          const e = i < side - 1 ? o + 3 : o;
          const n = j > 0 ? o - row : o;
          const s = j < side - 1 ? o + row : o;
          shoal[o + 1] = (shoal[e] - shoal[w]) / (((e - w) / 3) * step);
          shoal[o + 2] = (shoal[s] - shoal[n]) / (((s - n) / row) * step);
        }
      }
    }
    (this.geo.attributes['shoal'] as THREE.BufferAttribute).needsUpdate = true;
  }

  private updateColors(ox: number, oz: number): void {
    const field = this.field;
    const base = this.base;
    const out = this.colors;
    const foam = this.foam;
    const lagoonOut = this.lagoon;
    const lagoons = this.lagoons;
    for (let v = 0, i = 0; i < base.length; v += 4, i += 3) {
      let k = 1; // 1 = deep
      let surf = 0;
      let lag = 0;
      let depth = 1;
      if (field) {
        const wx = base[i] + ox;
        const wz = base[i + 2] + oz;
        const h = field.heightAt(wx, wz);
        depth = h < 0 ? -h : 0;
        const x = Math.min(1, depth / SHALLOW_DEPTH);
        k = x * x * (3 - 2 * x);
        lag = lagoons.length && depth < LAGOON_MAX_DEPTH ? lagoonFactor(lagoons, wx, wz) : 0;
        // Inside a lagoon the whole basin is shallow: surf only right at its rim.
        const foamDepth = FOAM_DEPTH * (1 - (1 - LAGOON_SURF) * lag);
        surf = h < 0 ? 1 - Math.min(1, depth / foamDepth) : 1;
      }
      let r = SHALLOW_COLOR.r + (DEEP_COLOR.r - SHALLOW_COLOR.r) * k;
      let g = SHALLOW_COLOR.g + (DEEP_COLOR.g - SHALLOW_COLOR.g) * k;
      let b = SHALLOW_COLOR.b + (DEEP_COLOR.b - SHALLOW_COLOR.b) * k;
      let a = SHALLOW_ALPHA + (DEEP_ALPHA - SHALLOW_ALPHA) * k;
      if (lag > 0) {
        // Knee-deep clear turquoise over the sand.
        const d = Math.min(1, depth / LAGOON_FULL_DEPTH);
        r += (LAGOON_SHALLOW.r + (LAGOON_DEEP.r - LAGOON_SHALLOW.r) * d - r) * lag;
        g += (LAGOON_SHALLOW.g + (LAGOON_DEEP.g - LAGOON_SHALLOW.g) * d - g) * lag;
        b += (LAGOON_SHALLOW.b + (LAGOON_DEEP.b - LAGOON_SHALLOW.b) * d - b) * lag;
        a += (LAGOON_SHALLOW_ALPHA + (LAGOON_DEEP_ALPHA - LAGOON_SHALLOW_ALPHA) * d - a) * lag;
      }
      if (this.surfSpots.length) {
        const reef = reefShare(this.surfSpots, base[i] + ox, base[i + 2] + oz);
        if (reef > 0) {
          r += (REEF_COLOR.r - r) * reef * REEF_MIX;
          g += (REEF_COLOR.g - g) * reef * REEF_MIX;
          b += (REEF_COLOR.b - b) * reef * REEF_MIX;
          a = Math.min(a, a + (REEF_ALPHA - a) * reef);
        }
      }
      out[v] = r;
      out[v + 1] = g;
      out[v + 2] = b;
      out[v + 3] = a;
      foam[v / 4] = surf;
      lagoonOut[v / 4] = lag;
    }
    (this.geo.attributes['color'] as THREE.BufferAttribute).needsUpdate = true;
    (this.geo.attributes['foam'] as THREE.BufferAttribute).needsUpdate = true;
    (this.geo.attributes['lagoon'] as THREE.BufferAttribute).needsUpdate = true;
  }

  // Ripples drift with the wind and stay fixed in the world while the plane
  // follows the player; crest foam only appears on big waves.
  private updateShading(frame: FrameContext): void {
    const u = this.uniforms;
    u.uTime.value = frame.t;
    const amp = frame.waves.amplitude;
    u.uCrest.value = amp * 0.55;
    u.uCrestBand.value = Math.max(0.02, amp * 0.35);
    // White horses: a few in a fair breeze (Beaufort 4, ~1.3 m), the sea white by a gale (~5.5 m).
    const waveHeight = frame.weather?.waveHeight ?? 1.0;
    u.uCrestStrength.value = Math.max(0, Math.min(1, (waveHeight - 1.0) / 3.5));
    // Surf zone: from where the piled-up waves start to break, in to the beach;
    // a light sea only laps, a heavy one breaks white.
    u.uBreakDepth.value = (amp * (1 + SHOAL_GAIN)) / BREAKER_RATIO;
    u.uBreakStrength.value = Math.max(0.2, Math.min(1, amp / 0.22));
    // Both layers drift downwind (the fine one faster); offsets in tile units,
    // wrapped so they stay small.
    const rad = (frame.windDirection * Math.PI) / 180;
    const drift = (0.2 + 0.035 * frame.windStrength) * frame.dt;
    this.rippleDriftX += Math.cos(rad) * drift;
    this.rippleDriftY += Math.sin(rad) * drift;
    u.uRippleFine.value.set(wrap01((-this.rippleDriftX * 1.6) / RIPPLE_FINE_TILE), wrap01((-this.rippleDriftY * 1.6) / RIPPLE_FINE_TILE));
    u.uRippleBroad.value.set(wrap01((-this.rippleDriftX * 0.5) / RIPPLE_BROAD_TILE), wrap01((-this.rippleDriftY * 0.5) / RIPPLE_BROAD_TILE));
    u.uRippleStrength.value = Math.min(0.42, 0.1 + 0.022 * frame.windStrength);
  }

  private makePbrMaterial(): THREE.MeshStandardMaterial {
    this.ripple ??= makeRippleTexture();
    const mat = new THREE.MeshStandardMaterial({
      color: 0xffffff,
      vertexColors: true,
      transparent: true,
      roughness: PBR_ROUGHNESS,
      metalness: 0,
      normalMap: this.ripple,
      envMapIntensity: 0.85,
    });
    const u = this.uniforms;
    mat.onBeforeCompile = (shader) => {
      Object.assign(shader.uniforms, u);
      shader.vertexShader = shader.vertexShader
        .replace(
          '#include <common>',
          '#include <common>\nattribute float foam;\nattribute float lagoon;\nattribute vec3 shoal;\nvarying float vFoam;\nvarying float vLagoon;\nvarying float vWaveY;\nvarying float vShoalDepth;\nvarying vec2 vWorldXZ;',
        )
        .replace(
          '#include <begin_vertex>',
          '#include <begin_vertex>\nvFoam = foam;\nvLagoon = lagoon;\nvWaveY = position.y;\nvShoalDepth = shoal.x;\nvWorldXZ = (modelMatrix * vec4(position, 1.0)).xz;',
        );
      shader.fragmentShader = shader.fragmentShader
        .replace(
          '#include <common>',
          `#include <common>
uniform float uTime;
uniform float uCrest;
uniform float uCrestBand;
uniform float uCrestStrength;
uniform vec2 uRippleFine;
uniform vec2 uRippleBroad;
uniform float uRippleStrength;
uniform float uBreakDepth;
uniform float uBreakStrength;
${SHORE_UNIFORMS}
varying float vFoam;
varying float vLagoon;
varying float vWaveY;
varying float vShoalDepth;
varying vec2 vWorldXZ;
float sbHash(vec2 p) { return fract(sin(dot(p, vec2(127.1, 311.7))) * 43758.5453); }
float sbNoise(vec2 p) {
  vec2 i = floor(p);
  vec2 f = fract(p);
  vec2 w = f * f * (3.0 - 2.0 * f);
  return mix(mix(sbHash(i), sbHash(i + vec2(1.0, 0.0)), w.x), mix(sbHash(i + vec2(0.0, 1.0)), sbHash(i + vec2(1.0, 1.0)), w.x), w.y);
}`,
        )
        .replace(
          '#include <color_fragment>',
          `#include <color_fragment>
${SHORE_DISCARD}
float sbN = 0.5 * sbNoise(vWorldXZ * 4.1 + vec2(uTime * 0.21, uTime * 0.13)) + 0.3 * sbNoise(vWorldXZ * 9.7 - vec2(uTime * 0.17, uTime * 0.09)) + 0.2 * sbNoise(vWorldXZ * 21.0 + uTime * 0.3);
// Surf: soft, lacy edges, pulsing with a slow swash.
float sbSwash = 0.5 + 0.5 * sin(uTime * 1.2 + vWorldXZ.x * 1.3 + vWorldXZ.y * 0.9);
// Lace right along the true waterline (per pixel, from the shore map), over the coarser per-vertex surf.
float sbEdge = uShoreOn * (1.0 - smoothstep(0.0, ${EDGE_FOAM_DEPTH}, max(0.0, (${SHORE_SEA} - sbShore) * ${SHORE_DEPTH_SCALE}))) * (1.0 - 0.8 * vLagoon);
float sbSurf = pow(max(vFoam, sbEdge), 1.6) * smoothstep(0.42, 0.85, sbN + 0.18 * sbSwash);
float sbCrest = uCrestStrength * smoothstep(uCrest, uCrest + uCrestBand, vWaveY) * smoothstep(0.5, 0.85, sbN);
// Breakers: white crests where the waves have piled up and the depth takes them down.
float sbZone = (1.0 - smoothstep(uBreakDepth * 0.45, uBreakDepth, vShoalDepth)) * (1.0 - vLagoon);
float sbLocalAmp = max(0.01, ${BREAKER_RATIO.toFixed(2)} * vShoalDepth);
float sbBreak = uBreakStrength * sbZone * smoothstep(0.2 * sbLocalAmp, 0.85 * sbLocalAmp, vWaveY) * smoothstep(0.3, 0.75, sbN);
float sbFoam = clamp(max(max(sbSurf, sbCrest), sbBreak), 0.0, 1.0);
// Lagoons: undo the deep-water tint, then sunlight caustics dancing on the sand.
diffuseColor.rgb *= mix(vec3(1.0), ${LAGOON_LIFT}, vLagoon);
float sbC = sbNoise(vWorldXZ * 5.3 + vec2(uTime * 0.35, -uTime * 0.27)) + sbNoise(vWorldXZ * 7.9 - vec2(uTime * 0.22, uTime * 0.31));
float sbCaustic = pow(1.0 - abs(sbC - 1.0), 8.0);
diffuseColor.rgb += vLagoon * sbCaustic * 0.2 * (1.0 - sbFoam);
diffuseColor.a *= 1.0 - 0.15 * vLagoon;
diffuseColor.rgb = mix(diffuseColor.rgb, ${FOAM_COLOR}, sbFoam);
diffuseColor.a = max(diffuseColor.a, sbFoam);`,
        )
        .replace('#include <roughnessmap_fragment>', '#include <roughnessmap_fragment>\nroughnessFactor = mix(roughnessFactor, 0.28, vLagoon);\nroughnessFactor = mix(roughnessFactor, 0.85, sbFoam);')
        // Two ripple layers sampled in world space, fading with distance.
        .replace(
          '#include <normal_fragment_maps>',
          `#ifdef USE_NORMALMAP_TANGENTSPACE
vec2 sbUvA = vWorldXZ / ${RIPPLE_FINE_TILE.toFixed(2)} + uRippleFine;
vec2 sbRot = vec2(cos(${RIPPLE_BROAD_ANGLE.toFixed(3)}), sin(${RIPPLE_BROAD_ANGLE.toFixed(3)}));
vec2 sbUvB = vec2(vWorldXZ.x * sbRot.x - vWorldXZ.y * sbRot.y, vWorldXZ.x * sbRot.y + vWorldXZ.y * sbRot.x) / ${RIPPLE_BROAD_TILE.toFixed(2)} + uRippleBroad;
vec3 sbA = texture2D(normalMap, sbUvA).xyz * 2.0 - 1.0;
vec3 sbB = texture2D(normalMap, sbUvB).xyz * 2.0 - 1.0;
float sbFade = 1.0 - smoothstep(${RIPPLE_FADE_NEAR.toFixed(1)}, ${RIPPLE_FADE_FAR.toFixed(1)}, length(vViewPosition));
vec3 mapN = normalize(vec3((sbA.xy * 0.55 + sbB.xy * 0.45) * uRippleStrength * (1.0 - 0.55 * vLagoon) * (0.15 + 0.85 * sbFade) * (1.0 - sbFoam), 1.0));
normal = normalize(tbn * mapN);
#else
#include <normal_fragment_maps>
#endif`,
        );
    };
    mat.customProgramCacheKey = () => 'sailboats-water-pbr';
    return mat;
  }
}

function wrap01(v: number): number {
  return v - Math.floor(v);
}

/** Fragment-shader uniforms of the shore map (both water materials). */
const SHORE_UNIFORMS = 'uniform sampler2D uShoreMap;\nuniform vec4 uShoreUv;\nuniform float uShoreOn;';
/**
 * Fragment-shader lines dropping water pixels that lie over dry land: the
 * shoreline is the terrain's own zero contour, whatever the water mesh does
 * between its vertices. Leaves `sbShore` (the height byte / 255) behind.
 */
const SHORE_DISCARD = `float sbShore = texture2D(uShoreMap, vWorldXZ * uShoreUv.xy + uShoreUv.zw).r;
if (uShoreOn > 0.5 && sbShore > ${SHORE_LAND}) discard;`;

/**
 * The height map as a texture, exactly the server's bytes (128 = sea level):
 * bilinear filtering then reproduces `TerrainField.heightAt`, so "land" in the
 * shader is land in the terrain mesh and in the physics. RGBA bytes: works on
 * WebGL1 too (the matte water runs there).
 */
export function makeShoreMap(field: TerrainField): THREE.DataTexture {
  const { cols, rows, heights } = field;
  const data = new Uint8Array(cols * rows * 4);
  for (let k = 0; k < heights.length; k++) {
    const b = Math.max(0, Math.min(255, Math.round(128 + heights[k] * 127)));
    data[k * 4] = b;
    data[k * 4 + 1] = b;
    data[k * 4 + 2] = b;
    data[k * 4 + 3] = 255;
  }
  const tex = new THREE.DataTexture(data, cols, rows, THREE.RGBAFormat);
  tex.wrapS = THREE.ClampToEdgeWrapping;
  tex.wrapT = THREE.ClampToEdgeWrapping;
  tex.magFilter = THREE.LinearFilter;
  tex.minFilter = THREE.LinearFilter;
  tex.generateMipmaps = false;
  tex.needsUpdate = true;
  return tex;
}

/**
 * Tileable ripple normal map (tangent space): many small wave trains in random
 * directions plus two octaves of smooth periodic noise — isotropic, without
 * long straight stripes. Generated once, no image files.
 */
function makeRippleTexture(): THREE.DataTexture {
  const n = RIPPLE_TEXTURE_SIZE;
  const h = new Float32Array(n * n);
  let seed = 0x9e3779b9;
  const rand = () => {
    seed ^= seed << 13;
    seed ^= seed >>> 17;
    seed ^= seed << 5;
    return ((seed >>> 0) % 100000) / 100000;
  };
  // Integer wave vectors keep every train periodic over the tile.
  const trains: [number, number, number, number][] = [];
  for (let k = 0; k < 18; k++) {
    const a = rand() * Math.PI * 2;
    const f = 3 + Math.floor(rand() * 10);
    trains.push([Math.round(Math.cos(a) * f), Math.round(Math.sin(a) * f), 0.6 / f, rand() * Math.PI * 2]);
  }
  const octaves = [16, 32].map((lattice) => {
    const g = new Float32Array(lattice * lattice);
    for (let i = 0; i < g.length; i++) {
      g[i] = rand();
    }
    return { lattice, g };
  });
  for (let y = 0; y < n; y++) {
    for (let x = 0; x < n; x++) {
      const u = x / n;
      const v = y / n;
      let s = 0;
      for (const [kx, ky, amp, phase] of trains) {
        s += amp * Math.sin(2 * Math.PI * (kx * u + ky * v) + phase);
      }
      let octaveAmp = 0.35;
      for (const { lattice, g } of octaves) {
        const fx = u * lattice;
        const fy = v * lattice;
        const ix = Math.floor(fx) % lattice;
        const iy = Math.floor(fy) % lattice;
        const tx = fx - Math.floor(fx);
        const ty = fy - Math.floor(fy);
        const ix1 = (ix + 1) % lattice;
        const iy1 = (iy + 1) % lattice;
        // Quintic fade: no visible lattice creases.
        const sx = tx * tx * tx * (tx * (tx * 6 - 15) + 10);
        const sy = ty * ty * ty * (ty * (ty * 6 - 15) + 10);
        const a0 = g[iy * lattice + ix] + (g[iy * lattice + ix1] - g[iy * lattice + ix]) * sx;
        const a1 = g[iy1 * lattice + ix] + (g[iy1 * lattice + ix1] - g[iy1 * lattice + ix]) * sx;
        s += octaveAmp * (a0 + (a1 - a0) * sy);
        octaveAmp *= 0.5;
      }
      h[y * n + x] = s;
    }
  }
  const data = new Uint8Array(n * n * 4);
  const scale = 6;
  for (let y = 0; y < n; y++) {
    for (let x = 0; x < n; x++) {
      const dx = h[y * n + ((x + 1) % n)] - h[y * n + ((x - 1 + n) % n)];
      const dy = h[((y + 1) % n) * n + x] - h[((y - 1 + n) % n) * n + x];
      let nx = -dx * scale;
      let ny = -dy * scale;
      let nz = 1;
      const len = Math.hypot(nx, ny, nz);
      nx /= len;
      ny /= len;
      nz /= len;
      const o = (y * n + x) * 4;
      data[o] = Math.round((nx * 0.5 + 0.5) * 255);
      data[o + 1] = Math.round((ny * 0.5 + 0.5) * 255);
      data[o + 2] = Math.round((nz * 0.5 + 0.5) * 255);
      data[o + 3] = 255;
    }
  }
  const tex = new THREE.DataTexture(data, n, n, THREE.RGBAFormat);
  tex.wrapS = THREE.RepeatWrapping;
  tex.wrapT = THREE.RepeatWrapping;
  tex.magFilter = THREE.LinearFilter;
  tex.minFilter = THREE.LinearMipmapLinearFilter;
  tex.generateMipmaps = true;
  tex.anisotropy = 8;
  tex.needsUpdate = true;
  return tex;
}
