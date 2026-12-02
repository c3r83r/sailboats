import * as THREE from 'three';

// Concentric rectangular rings around the lake [0,W]x[0,H]: the inner ring sits
// at the waterline (sand just awash), rising through a beach and bank to a wide
// grassy plain reaching past the fog.
const RING_OFFSETS = [0, 0.7, 2.2, 9, 90];
const RING_HEIGHTS = [-0.1, 0.12, 0.55, 1.3, 1.7];
const RING_JITTER = [0, 0.18, 0.4, 0.55, 0];
const SAMPLES_PER_EDGE = 16;
const PEAK_HEIGHT = 1.7;
const SAND = new THREE.Color('#d8c68f');
const GRASS = new THREE.Color('#6f9350');
/** Winter: snow on the bank, a little bluer up the slope (shade). */
const SNOW_LOW = new THREE.Color('#eef3f8');
const SNOW_HIGH = new THREE.Color('#d9e4ee');

/**
 * Water depth (scene units) over the bank `outside` world units beyond the
 * lake rectangle: the sand toe at the edge, dry from where the first slope
 * crosses the waterline. The waves use it to die out on the bank instead of
 * washing over it.
 */
export function bankDepth(outside: number): number {
  const d = Math.max(0, outside);
  const rise = (RING_HEIGHTS[1] - RING_HEIGHTS[0]) / (RING_OFFSETS[1] - RING_OFFSETS[0]);
  return Math.max(0, -RING_HEIGHTS[0] - rise * d);
}

/**
 * The visible boundary of the playable area: a sloped shore ringing the whole
 * lake, so it reads as a real lake instead of a glass box. Rebuilt whenever the
 * lake size changes (switching between a small and a large lake).
 */
export class LakeShore {
  private mesh: THREE.Mesh | null = null;
  private readonly material = new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 1, side: THREE.DoubleSide });
  private builtW = 0;
  private builtH = 0;
  private builtWinter = false;

  constructor(private readonly scene: THREE.Scene) {}

  /** `winter`: the bank under snow. */
  sync(worldWidth: number, worldHeight: number, winter = false): void {
    if (!(worldWidth > 0) || !(worldHeight > 0)) {
      return;
    }
    if (this.mesh && this.builtW === worldWidth && this.builtH === worldHeight && this.builtWinter === winter) {
      return;
    }
    this.removeMesh();
    this.mesh = new THREE.Mesh(buildShoreGeometry(worldWidth, worldHeight, winter), this.material);
    this.builtW = worldWidth;
    this.builtH = worldHeight;
    this.builtWinter = winter;
    this.scene.add(this.mesh);
  }

  dispose(): void {
    this.removeMesh();
    this.material.dispose();
  }

  private removeMesh(): void {
    if (this.mesh) {
      this.scene.remove(this.mesh);
      this.mesh.geometry.dispose();
      this.mesh = null;
    }
  }
}

function buildShoreGeometry(W: number, H: number, winter = false): THREE.BufferGeometry {
  const low = winter ? SNOW_LOW : SAND;
  const high = winter ? SNOW_HIGH : GRASS;
  // Perimeter points for the lake rectangle expanded outward by d, as a loop.
  const ringPts = (d: number): { x: number; z: number }[] => {
    const x0 = -d;
    const x1 = W + d;
    const z0 = -d;
    const z1 = H + d;
    const pts: { x: number; z: number }[] = [];
    const edge = (ax: number, az: number, bx: number, bz: number) => {
      for (let i = 0; i < SAMPLES_PER_EDGE; i++) {
        const u = i / SAMPLES_PER_EDGE;
        pts.push({ x: ax + (bx - ax) * u, z: az + (bz - az) * u });
      }
    };
    edge(x0, z0, x1, z0);
    edge(x1, z0, x1, z1);
    edge(x1, z1, x0, z1);
    edge(x0, z1, x0, z0);
    return pts;
  };

  const rings = RING_OFFSETS.map(ringPts);
  const n = rings[0].length;
  const positions: number[] = [];
  const colors: number[] = [];
  const ringStart: number[] = [];
  const col = new THREE.Color();
  for (let ri = 0; ri < rings.length; ri++) {
    ringStart.push(positions.length / 3);
    const jf = RING_JITTER[ri];
    const tt = THREE.MathUtils.clamp(RING_HEIGHTS[ri] / PEAK_HEIGHT, 0, 1);
    col.copy(low).lerp(high, THREE.MathUtils.smoothstep(tt, 0.05, 0.5));
    for (let j = 0; j < n; j++) {
      const p = rings[ri][j];
      // Deterministic wobble so the bank isn't a perfectly straight rectangle.
      const y = RING_HEIGHTS[ri] + (jf ? (hashNoise(ri * 131 + j) - 0.5) * jf : 0);
      positions.push(p.x, y, p.z);
      colors.push(col.r, col.g, col.b);
    }
  }

  const indices: number[] = [];
  for (let ri = 0; ri < rings.length - 1; ri++) {
    const a = ringStart[ri];
    const b = ringStart[ri + 1];
    for (let j = 0; j < n; j++) {
      const j2 = (j + 1) % n;
      indices.push(a + j, a + j2, b + j2);
      indices.push(a + j, b + j2, b + j);
    }
  }

  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
  geo.setAttribute('color', new THREE.Float32BufferAttribute(colors, 3));
  geo.setIndex(indices);
  geo.computeVertexNormals();
  return geo;
}

// Cheap deterministic 0..1 hash for static shoreline wobble.
function hashNoise(i: number): number {
  const s = Math.sin(i * 12.9898) * 43758.5453;
  return s - Math.floor(s);
}
