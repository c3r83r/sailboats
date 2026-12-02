import * as THREE from 'three';

/** Texels per side of the tiling cloud noise. */
export const CLOUD_NOISE_SIZE = 256;
const HISTOGRAM_BINS = 4096;

/** One fbm channel: lattice periods across the tile (x, y) of the first octave, octave count, ridged (billowy) or not. */
interface Channel {
  px: number;
  py: number;
  octaves: number;
  billow: boolean;
  /** Share of the R channel added to the y coordinate (wavy streaks). */
  warp: number;
}

// R: broad cloud masses; G: finer detail; B: streaks stretched 8:1 along x
// and gently warped (cirrus); A: billowy, cauliflower-like detail (puffs).
// The finest octave keeps at least 4 texels per lattice cell (no aliasing).
const CHANNELS: readonly Channel[] = [
  { px: 4, py: 4, octaves: 5, billow: false, warp: 0 },
  { px: 8, py: 8, octaves: 4, billow: false, warp: 0 },
  { px: 1, py: 8, octaves: 4, billow: false, warp: 0.12 },
  { px: 8, py: 8, octaves: 3, billow: true, warp: 0 },
];

let cached: Uint8Array | null = null;

/**
 * Tiling (periodic) cloud noise as RGBA bytes, `size`² texels: four fbm
 * channels of smooth value noise (see CHANNELS), each equalised to an even
 * spread over 0..255, so a threshold of 1 - c leaves about a share c above
 * it: a cloud cover maps straight to a threshold in the shaders. The same
 * `seed` gives the same texture.
 */
export function cloudNoiseData(size = CLOUD_NOISE_SIZE, seed = 1): Uint8Array {
  if (cached && size === CLOUD_NOISE_SIZE && seed === 1) {
    return cached;
  }
  let s = (seed * 0x9e3779b1) | 0 || 1;
  const rand = () => {
    s ^= s << 13;
    s ^= s >>> 17;
    s ^= s << 5;
    return (s >>> 0) / 4294967296;
  };
  const n = size * size;
  const out = new Uint8Array(n * 4);
  const field = new Float32Array(n);
  const broad = new Float32Array(n);
  CHANNELS.forEach((ch, c) => {
    field.fill(0);
    let amp = 1;
    for (let o = 0; o < ch.octaves; o++) {
      const px = ch.px << o;
      const py = ch.py << o;
      const lattice = new Float32Array(px * py);
      for (let i = 0; i < lattice.length; i++) {
        lattice[i] = rand();
      }
      for (let y = 0; y < size; y++) {
        for (let x = 0; x < size; x++) {
          const i = y * size + x;
          const v = (y / size + ch.warp * (broad[i] - 0.5)) * py;
          const value = valueNoise(lattice, px, py, (x / size) * px, v);
          field[i] += (ch.billow ? 1 - Math.abs(2 * value - 1) : value) * amp;
        }
      }
      amp *= 0.5;
    }
    equalise(field, out, c);
    if (c === 0) {
      for (let i = 0; i < n; i++) {
        broad[i] = out[i * 4] / 255;
      }
    }
  });
  if (size === CLOUD_NOISE_SIZE && seed === 1) {
    cached = out;
  }
  return out;
}

/** A repeating, mipmapped texture of {@link cloudNoiseData} (the caller disposes it). */
export function createCloudNoiseTexture(): THREE.DataTexture {
  const tex = new THREE.DataTexture(cloudNoiseData(), CLOUD_NOISE_SIZE, CLOUD_NOISE_SIZE, THREE.RGBAFormat);
  tex.wrapS = THREE.RepeatWrapping;
  tex.wrapT = THREE.RepeatWrapping;
  tex.magFilter = THREE.LinearFilter;
  tex.minFilter = THREE.LinearMipmapLinearFilter;
  tex.generateMipmaps = true;
  tex.needsUpdate = true;
  return tex;
}

// Periodic value noise: lattice values at integer points, quintic fade.
function valueNoise(g: Float32Array, px: number, py: number, x: number, y: number): number {
  const fx0 = Math.floor(x);
  const fy0 = Math.floor(y);
  const tx = x - fx0;
  const ty = y - fy0;
  const x0 = ((fx0 % px) + px) % px;
  const y0 = ((fy0 % py) + py) % py;
  const x1 = (x0 + 1) % px;
  const y1 = (y0 + 1) % py;
  const u = tx * tx * tx * (tx * (tx * 6 - 15) + 10);
  const v = ty * ty * ty * (ty * (ty * 6 - 15) + 10);
  const a = g[y0 * px + x0];
  const b = g[y0 * px + x1];
  const c = g[y1 * px + x0];
  const d = g[y1 * px + x1];
  return a + (b - a) * u + (c - a) * v + (a - b - c + d) * u * v;
}

// Histogram equalisation of one channel into byte channel `c` of `out`.
function equalise(field: Float32Array, out: Uint8Array, c: number): void {
  let lo = Infinity;
  let hi = -Infinity;
  for (const v of field) {
    lo = Math.min(lo, v);
    hi = Math.max(hi, v);
  }
  const span = hi - lo || 1;
  const bins = new Float64Array(HISTOGRAM_BINS);
  const bin = (v: number) => Math.min(HISTOGRAM_BINS - 1, Math.floor(((v - lo) / span) * HISTOGRAM_BINS));
  for (const v of field) {
    bins[bin(v)]++;
  }
  // Each bin maps to the middle of its share of the cumulative count.
  let below = 0;
  for (let b = 0; b < HISTOGRAM_BINS; b++) {
    const count = bins[b];
    bins[b] = (below + count / 2) / field.length;
    below += count;
  }
  for (let i = 0; i < field.length; i++) {
    out[i * 4 + c] = Math.round(bins[bin(field[i])] * 255);
  }
}
