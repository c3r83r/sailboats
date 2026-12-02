import * as THREE from 'three';
import { TerrainField } from '../terrain-field';
import { QualityProfile } from './quality';
import { FrameContext, SceneModule, frozenLake } from './scene-types';
import { makeShoreMap } from './water-surface';

/** The sheet follows the player in whole steps (world units); as large as the water plane. */
const ICE_SIZE = 150;
const ICE_STEP = 2;
/** The ice texture repeats every this many world units; snow drifts are far larger. */
const ICE_TILE = 7;
const ICE_TEXTURE_SIZE = 256;
/** Glossy clear ice, matte snow on it. */
const ICE_ROUGHNESS = 0.16;
const SNOW_ROUGHNESS = 0.92;
/** Sea level in the shore map (the height bytes: 128 of 255): pixels above it are land. */
const SHORE_LAND = (128.35 / 255).toFixed(5);

/**
 * A frozen lake in 3D: a flat, glossy sheet of pale blue-white ice in place of
 * the water (the waves are frozen flat too, see WaveField.setFrozen), with
 * cracks and darker clear ice in it and wind-blown snow lying in long drifts
 * along the wind. The shoreline is the terrain's own (pixels over dry land
 * are dropped, as for the water), so lagoons and bays freeze the same way.
 * Shown only on a winter lake.
 */
export class IceSurface implements SceneModule {
  private readonly mesh: THREE.Mesh;
  private readonly geo = new THREE.PlaneGeometry(ICE_SIZE, ICE_SIZE, 1, 1).rotateX(-Math.PI / 2);
  private readonly material: THREE.MeshStandardMaterial;
  private readonly texture: THREE.DataTexture;
  private shoreMap: THREE.DataTexture | null = null;
  private field: TerrainField | null = null;
  private readonly uniforms = {
    uShoreMap: { value: null as THREE.Texture | null },
    uShoreUv: { value: new THREE.Vector4(1, 1, 0, 0) },
    uShoreOn: { value: 0 },
    /** Wind direction (unit, world xz): the snow drifts lie along it. */
    uWind: { value: new THREE.Vector2(1, 0) },
    /** How much loose snow lies on the ice (more after snowfall, swept off by a strong wind). */
    uSnow: { value: 0.45 },
  };

  constructor(private readonly scene: THREE.Scene) {
    this.texture = makeIceTexture();
    this.material = new THREE.MeshStandardMaterial({
      color: 0xffffff,
      map: this.texture,
      roughness: ICE_ROUGHNESS,
      metalness: 0,
      envMapIntensity: 0.9,
    });
    const u = this.uniforms;
    this.material.onBeforeCompile = (shader) => {
      Object.assign(shader.uniforms, u);
      shader.vertexShader = shader.vertexShader
        .replace('#include <common>', '#include <common>\nvarying vec2 vWorldXZ;')
        .replace('#include <begin_vertex>', '#include <begin_vertex>\nvWorldXZ = (modelMatrix * vec4(position, 1.0)).xz;');
      shader.fragmentShader = shader.fragmentShader
        .replace(
          '#include <common>',
          `#include <common>
uniform sampler2D uShoreMap;
uniform vec4 uShoreUv;
uniform float uShoreOn;
uniform vec2 uWind;
uniform float uSnow;
varying vec2 vWorldXZ;
float sbHash(vec2 p) { return fract(sin(dot(p, vec2(127.1, 311.7))) * 43758.5453); }
float sbNoise(vec2 p) {
  vec2 i = floor(p);
  vec2 f = fract(p);
  vec2 w = f * f * (3.0 - 2.0 * f);
  return mix(mix(sbHash(i), sbHash(i + vec2(1.0, 0.0)), w.x), mix(sbHash(i + vec2(0.0, 1.0)), sbHash(i + vec2(1.0, 1.0)), w.x), w.y);
}
float sbDrift = 0.0;`,
        )
        .replace(
          '#include <map_fragment>',
          `if (uShoreOn > 0.5 && texture2D(uShoreMap, vWorldXZ * uShoreUv.xy + uShoreUv.zw).r > ${SHORE_LAND}) discard;
vec4 sbIce = texture2D(map, vWorldXZ / ${ICE_TILE.toFixed(1)});
// Snow drifts: long streaks along the wind, broken up across it.
vec2 sbAlong = vec2(dot(vWorldXZ, uWind), dot(vWorldXZ, vec2(-uWind.y, uWind.x)));
float sbN = 0.6 * sbNoise(sbAlong * vec2(0.05, 0.32)) + 0.4 * sbNoise(sbAlong * vec2(0.13, 0.9));
sbDrift = smoothstep(0.72 - 0.35 * uSnow, 0.9 - 0.3 * uSnow, sbN);
diffuseColor.rgb *= mix(sbIce.rgb, vec3(0.97, 0.985, 1.0), sbDrift);`,
        )
        .replace('#include <roughnessmap_fragment>', `#include <roughnessmap_fragment>\nroughnessFactor = mix(roughnessFactor, ${SNOW_ROUGHNESS.toFixed(2)}, sbDrift);`);
    };
    this.material.customProgramCacheKey = () => 'sailboats-ice';
    this.mesh = new THREE.Mesh(this.geo, this.material);
    this.mesh.frustumCulled = false;
    this.mesh.visible = false;
    this.mesh.position.y = 0.004; // just over the (hidden) water plane
    scene.add(this.mesh);
  }

  /** Terrain under the ice (null = ice everywhere). */
  setTerrain(field: TerrainField | null): void {
    if (field === this.field) {
      return;
    }
    this.field = field;
    this.shoreMap?.dispose();
    this.shoreMap = field ? makeShoreMap(field) : null;
    const u = this.uniforms;
    u.uShoreMap.value = this.shoreMap;
    u.uShoreOn.value = field ? 1 : 0;
    if (field) {
      u.uShoreUv.value.set(1 / (field.cols * field.cell), 1 / (field.rows * field.cell), 0.5 / field.cols, 0.5 / field.rows);
    }
  }

  setQuality(profile: QualityProfile): void {
    this.mesh.receiveShadow = profile.shadows;
  }

  /** On the frozen lake: visible. */
  get visible(): boolean {
    return this.mesh.visible;
  }

  update(frame: FrameContext): void {
    const frozen = frozenLake(frame);
    this.mesh.visible = frozen;
    if (!frozen) {
      return;
    }
    this.mesh.position.x = Math.round(frame.focusX / ICE_STEP) * ICE_STEP;
    this.mesh.position.z = Math.round(frame.focusY / ICE_STEP) * ICE_STEP;
    const rad = (frame.windDirection * Math.PI) / 180;
    this.uniforms.uWind.value.set(Math.cos(rad), Math.sin(rad));
    // Fresh snow lies thicker; a strong wind sweeps the ice bare in between the drifts.
    const snowing = Math.min(1, (frame.weather?.rain ?? 0) * 1.5);
    this.uniforms.uSnow.value = Math.max(0.15, Math.min(1, 0.45 + 0.4 * snowing - 0.025 * Math.max(0, frame.windStrength - 6)));
    // Greyer ice under a heavy sky, as the water.
    const tint = frame.env.waterTint;
    this.material.color.setRGB(tint[0], tint[1], tint[2]);
  }

  dispose(): void {
    this.scene.remove(this.mesh);
    this.geo.dispose();
    this.material.dispose();
    this.texture.dispose();
    this.shoreMap?.dispose();
    this.shoreMap = null;
    this.uniforms.uShoreMap.value = null;
  }
}

/**
 * Tileable lake ice (sRGB bytes): pale blue-white with a faint mottle,
 * patches of darker clear ice, white air bubbles and cracks - thin dark
 * lines with a bright, shattered edge - wandering across it. Generated once.
 */
export function makeIceTexture(): THREE.DataTexture {
  const n = ICE_TEXTURE_SIZE;
  const rgb = new Float32Array(n * n * 3);
  let seed = 0x2f6e2b1;
  const rand = () => {
    seed ^= seed << 13;
    seed ^= seed >>> 17;
    seed ^= seed << 5;
    return ((seed >>> 0) % 100000) / 100000;
  };
  // Smooth periodic value noise for the mottle and the clear-ice patches.
  const lattice = (size: number) => Float32Array.from({ length: size * size }, () => rand());
  const g8 = lattice(8);
  const g24 = lattice(24);
  const smoothAt = (g: Float32Array, size: number, u: number, v: number) => {
    const fx = u * size;
    const fy = v * size;
    const ix = Math.floor(fx) % size;
    const iy = Math.floor(fy) % size;
    const tx = fx - Math.floor(fx);
    const ty = fy - Math.floor(fy);
    const sx = tx * tx * (3 - 2 * tx);
    const sy = ty * ty * (3 - 2 * ty);
    const i1 = (ix + 1) % size;
    const j1 = (iy + 1) % size;
    const a = g[iy * size + ix] + (g[iy * size + i1] - g[iy * size + ix]) * sx;
    const b = g[j1 * size + ix] + (g[j1 * size + i1] - g[j1 * size + ix]) * sx;
    return a + (b - a) * sy;
  };
  const ICE: [number, number, number] = [206, 227, 238];
  const CLEAR: [number, number, number] = [150, 184, 204];
  for (let y = 0; y < n; y++) {
    for (let x = 0; x < n; x++) {
      const u = x / n;
      const v = y / n;
      const clear = Math.max(0, Math.min(1, (smoothAt(g8, 8, u, v) - 0.55) / 0.25));
      const mottle = (smoothAt(g24, 24, u, v) - 0.5) * 14;
      const o = (y * n + x) * 3;
      for (let c = 0; c < 3; c++) {
        rgb[o + c] = ICE[c] + (CLEAR[c] - ICE[c]) * clear + mottle;
      }
    }
  }
  // Air bubbles: tiny white specks.
  for (let k = 0; k < 420; k++) {
    const o = ((Math.floor(rand() * n) * n + Math.floor(rand() * n)) * 3) | 0;
    rgb[o] = rgb[o + 1] = rgb[o + 2] = 240;
  }
  // Cracks: random walks (wrapping, so the tile stays seamless), dark core, bright edge.
  const plot = (x: number, y: number, add: number) => {
    const xi = ((Math.round(x) % n) + n) % n;
    const yi = ((Math.round(y) % n) + n) % n;
    const o = (yi * n + xi) * 3;
    rgb[o] += add;
    rgb[o + 1] += add;
    rgb[o + 2] += add * 0.8;
  };
  for (let k = 0; k < 9; k++) {
    let x = rand() * n;
    let y = rand() * n;
    let a = rand() * Math.PI * 2;
    const len = 60 + rand() * 160;
    for (let s = 0; s < len; s++) {
      a += (rand() - 0.5) * 0.5;
      x += Math.cos(a);
      y += Math.sin(a);
      plot(x, y, -75);
      plot(x + Math.sin(a), y - Math.cos(a), 28);
      if (rand() < 0.015) {
        // A short branch off the crack.
        let bx = x;
        let by = y;
        const ba = a + (rand() < 0.5 ? 1 : -1) * (0.6 + rand() * 0.6);
        for (let b = 0; b < 12 + rand() * 20; b++) {
          bx += Math.cos(ba);
          by += Math.sin(ba);
          plot(bx, by, -50);
        }
      }
    }
  }
  const data = new Uint8Array(n * n * 4);
  for (let i = 0, o = 0; i < rgb.length; i += 3, o += 4) {
    data[o] = Math.max(0, Math.min(255, Math.round(rgb[i])));
    data[o + 1] = Math.max(0, Math.min(255, Math.round(rgb[i + 1])));
    data[o + 2] = Math.max(0, Math.min(255, Math.round(rgb[i + 2])));
    data[o + 3] = 255;
  }
  const tex = new THREE.DataTexture(data, n, n, THREE.RGBAFormat);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.wrapS = THREE.RepeatWrapping;
  tex.wrapT = THREE.RepeatWrapping;
  tex.magFilter = THREE.LinearFilter;
  tex.minFilter = THREE.LinearMipmapLinearFilter;
  tex.generateMipmaps = true;
  tex.anisotropy = 4;
  tex.needsUpdate = true;
  return tex;
}
