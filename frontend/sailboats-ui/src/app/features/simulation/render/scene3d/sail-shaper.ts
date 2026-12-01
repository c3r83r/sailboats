import * as THREE from 'three';

const X_AXIS = new THREE.Vector3(1, 0, 0);
const Y_AXIS = new THREE.Vector3(0, 1, 0);

/** Shape of one sail for one frame (the caller reuses one object). */
export interface SailShape {
  /** Side the cloth bellies toward (+1 / -1 along the rig's local Z). */
  leewardSign: number;
  /** Camber depth (rig units). */
  belly: number;
  /** Luffing shiver amplitude (rig units). */
  flutter: number;
  /** Animation phase (seconds). */
  phase: number;
  /** Leech twist toward the head. */
  twist: number;
  /** Convex leech bulging aft (-X), strongest mid-height. */
  roach: number;
}

export function createSailShape(): SailShape {
  return { leewardSign: 1, belly: 0, flutter: 0, phase: 0, twist: 0, roach: 0 };
}

/**
 * Deforms the segmented sail planes and aims spars / limbs every frame. Holds
 * the scratch vectors, so nothing is allocated per frame. One instance is
 * shared by every boat the factory builds.
 */
export class SailShaper {
  private readonly uvCache = new Map<string, Float32Array>();
  private readonly vLuff = new THREE.Vector3();
  private readonly vLeech = new THREE.Vector3();
  private readonly vPoint = new THREE.Vector3();
  private readonly vDir = new THREE.Vector3();

  /** Normalised (u, v) of every vertex of a 1x1 plane — shared per segment count. */
  sailUv(nu: number, nv: number): Float32Array {
    const key = `${nu}x${nv}`;
    let uv = this.uvCache.get(key);
    if (!uv) {
      const plane = new THREE.PlaneGeometry(1, 1, nu, nv);
      const pos = plane.attributes['position'] as THREE.BufferAttribute;
      uv = new Float32Array(pos.count * 2);
      for (let i = 0; i < pos.count; i++) {
        uv[i * 2] = pos.getX(i) + 0.5; // u: 0 at luff, 1 at leech
        uv[i * 2 + 1] = pos.getY(i) + 0.5; // v: 0 at foot, 1 at head
      }
      plane.dispose();
      this.uvCache.set(key, uv);
    }
    return uv;
  }

  /** A flat segmented plane reshaped every frame into a bellied / luffing sail. */
  makeSailMesh(mat: THREE.Material, nu: number, nv: number): THREE.Mesh {
    const geo = new THREE.PlaneGeometry(1, 1, nu, nv);
    (geo.attributes['position'] as THREE.BufferAttribute).setUsage(THREE.DynamicDrawUsage);
    const mesh = new THREE.Mesh(geo, mat);
    mesh.frustumCulled = false; // vertices move every frame; stale bounds would cull it
    return mesh;
  }

  /** Triangular sail: luff tack -> head, leech clew -> head. */
  shapeTriangle(mesh: THREE.Mesh, uv: Float32Array, tack: THREE.Vector3, head: THREE.Vector3, clew: THREE.Vector3, s: SailShape): void {
    this.shape(mesh, uv, tack, head, clew, head, 1, s);
  }

  /**
   * Gaff (four-sided) sail: luff tack -> throat up the mast, leech clew ->
   * peak at the gaff end. The head is a spar, so the camber is only partly
   * pinched toward it.
   */
  shapeGaff(
    mesh: THREE.Mesh,
    uv: Float32Array,
    tack: THREE.Vector3,
    throat: THREE.Vector3,
    clew: THREE.Vector3,
    peak: THREE.Vector3,
    s: SailShape,
  ): void {
    this.shape(mesh, uv, tack, throat, clew, peak, 0.7, s);
  }

  /** Aims a unit-length spar (modelled along +X) so it spans from a to b. */
  alignX(mesh: THREE.Object3D, a: THREE.Vector3, b: THREE.Vector3): void {
    const dir = this.vDir.copy(b).sub(a);
    const len = dir.length();
    mesh.position.copy(a).add(b).multiplyScalar(0.5);
    mesh.scale.set(len, 1, 1);
    if (len > 1e-4) {
      mesh.quaternion.setFromUnitVectors(X_AXIS, dir.normalize());
    }
  }

  /** Aims a unit cylinder (radius 1, height 1, along +Y) from a to b with the given radius. */
  alignY(mesh: THREE.Object3D, a: THREE.Vector3, b: THREE.Vector3, radius: number): void {
    const dir = this.vDir.copy(b).sub(a);
    const len = dir.length();
    mesh.position.copy(a).add(b).multiplyScalar(0.5);
    mesh.scale.set(radius, Math.max(len, 1e-4), radius);
    if (len > 1e-4) {
      mesh.quaternion.setFromUnitVectors(Y_AXIS, dir.normalize());
    }
  }

  // Place every sail vertex from the corners, add a leeward belly (camber)
  // and, when luffing, a flapping ripple. `pinch` 1 converges the camber to
  // the head point (triangle); less leaves some at a gaff head.
  private shape(
    mesh: THREE.Mesh,
    uv: Float32Array,
    tack: THREE.Vector3,
    top0: THREE.Vector3,
    clew: THREE.Vector3,
    top1: THREE.Vector3,
    pinch: number,
    s: SailShape,
  ): void {
    const geo = mesh.geometry as THREE.BufferGeometry;
    const pos = geo.attributes['position'] as THREE.BufferAttribute;
    const luff = this.vLuff;
    const leech = this.vLeech;
    const p = this.vPoint;
    const { leewardSign, belly, flutter, phase, twist, roach } = s;
    for (let i = 0; i < pos.count; i++) {
      const u = uv[i * 2];
      const v = uv[i * 2 + 1];
      // Luff edge (tack->head at the mast/stay) and leech edge (clew->head).
      luff.copy(tack).lerp(top0, v);
      leech.copy(clew).lerp(top1, v);
      p.copy(luff).lerp(leech, u);
      // Roach: a convex leech bulging aft, strongest mid-height near the leech.
      if (roach) {
        p.x -= roach * Math.sin(Math.PI * v) * u * u;
      }
      // Aerofoil camber with the draft ~40% aft of the luff, faded toward the
      // head so the sail converges cleanly to the head point.
      const headTaper = 1 - pinch * v * v;
      const draft = Math.sin(Math.PI * Math.pow(u, 0.72));
      const camber = belly * draft * headTaper;
      // Leech twists open toward the head, then closes back to the point.
      const twistZ = twist * u * v * headTaper;
      // Luffing shiver: a travelling ripple, strongest along the leech.
      const flap = flutter * Math.sin(u * 7.5 + v * 2.2 + phase * 11) * (0.15 + 0.85 * u * u) * headTaper;
      p.z += leewardSign * (camber + twistZ) + flap;
      pos.setXYZ(i, p.x, p.y, p.z);
    }
    pos.needsUpdate = true;
    geo.computeVertexNormals();
  }
}

/** Re-points a 2-vertex line between a and b. */
export function setLine(line: THREE.Line, a: THREE.Vector3, b: THREE.Vector3): void {
  const attr = (line.geometry as THREE.BufferGeometry).attributes['position'] as THREE.BufferAttribute;
  attr.setXYZ(0, a.x, a.y, a.z);
  attr.setXYZ(1, b.x, b.y, b.z);
  attr.needsUpdate = true;
}

/** A line of `points` vertices whose positions are rewritten every frame. */
export function makeDynamicLine(mat: THREE.Material, points = 2): THREE.Line {
  const geo = new THREE.BufferGeometry();
  const attr = new THREE.BufferAttribute(new Float32Array(points * 3), 3);
  attr.setUsage(THREE.DynamicDrawUsage);
  geo.setAttribute('position', attr);
  const line = new THREE.Line(geo, mat);
  line.frustumCulled = false; // endpoints move every frame; stale bounds would cull it
  return line;
}

/** Interpolates a value from [t, value] control points (t ascending, 0..1), smoothstep between them. */
export function profile(ctrl: readonly (readonly [number, number])[], t: number): number {
  if (t <= ctrl[0][0]) return ctrl[0][1];
  if (t >= ctrl[ctrl.length - 1][0]) return ctrl[ctrl.length - 1][1];
  for (let i = 0; i < ctrl.length - 1; i++) {
    const [t0, v0] = ctrl[i];
    const [t1, v1] = ctrl[i + 1];
    if (t >= t0 && t <= t1) {
      const f = (t - t0) / (t1 - t0);
      return v0 + (v1 - v0) * (f * f * (3 - 2 * f));
    }
  }
  return ctrl[ctrl.length - 1][1];
}

export interface SailTextureStyle {
  cloth: string;
  seams: string;
  /** Batten lines from ~30% chord to the leech. */
  battens: boolean;
  /** Seams parallel to the leech (vertical) instead of horizontal panels. */
  verticalSeams: boolean;
  /** Navy foot band; plus a leech band when `leechBand`. */
  footBand: string | null;
  leechBand: boolean;
}

// Cloth texture: panel seams, battens and bands. u=0 is the luff (canvas
// left), u=1 the leech; v=0 is the foot (canvas bottom), v=1 the head (top).
export function makeSailTexture(style: SailTextureStyle): THREE.CanvasTexture {
  const c = document.createElement('canvas');
  c.width = 128;
  c.height = 256;
  const ctx = c.getContext('2d');
  if (ctx) {
    ctx.fillStyle = style.cloth;
    ctx.fillRect(0, 0, 128, 256);
    ctx.strokeStyle = style.seams;
    ctx.lineWidth = 1;
    if (style.verticalSeams) {
      for (let x = 14; x < 128; x += 16) {
        ctx.beginPath();
        ctx.moveTo(x, 0);
        ctx.lineTo(x, 256);
        ctx.stroke();
      }
    } else {
      for (let y = 16; y < 256; y += 22) {
        ctx.beginPath();
        ctx.moveTo(0, y);
        ctx.lineTo(128, y);
        ctx.stroke();
      }
    }
    if (style.battens) {
      // Battens: heavier lines from ~30% chord out to the leech.
      ctx.strokeStyle = 'rgba(70, 92, 112, 0.45)';
      ctx.lineWidth = 3;
      for (const v of [0.2, 0.4, 0.6, 0.8]) {
        const y = (1 - v) * 256;
        ctx.beginPath();
        ctx.moveTo(38, y);
        ctx.lineTo(128, y);
        ctx.stroke();
      }
    }
    if (style.footBand) {
      // Foot band (lik dolny) so the lower contour reads against the sky.
      ctx.fillStyle = style.footBand;
      ctx.fillRect(0, 248, 128, 8);
      ctx.globalAlpha = 0.55;
      ctx.fillRect(0, 244, 128, 3);
      ctx.globalAlpha = 1;
      if (style.leechBand) {
        // Leech band (lik wolny): a free edge with its own tape.
        ctx.fillRect(120, 0, 8, 256);
        ctx.globalAlpha = 0.55;
        ctx.fillRect(117, 0, 3, 256);
        ctx.globalAlpha = 1;
      }
    } else {
      // Bolt rope: a slightly darker edge all round.
      ctx.strokeStyle = 'rgba(90, 70, 40, 0.35)';
      ctx.lineWidth = 4;
      ctx.strokeRect(0, 0, 128, 256);
    }
  }
  const tex = new THREE.CanvasTexture(c);
  tex.anisotropy = 4;
  return tex;
}

/** The sloop's original white sails (navy foot band; the jib adds a leech band). */
export const SLOOP_SAIL: SailTextureStyle = {
  cloth: '#f5f8fc',
  seams: 'rgba(120, 140, 160, 0.18)',
  battens: true,
  verticalSeams: false,
  footBand: '#16225c',
  leechBand: false,
};
