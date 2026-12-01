import * as THREE from 'three';

/** Hull lines in model units (+X bow, +Y up, +Z starboard); t runs 0 stern .. 1 bow. */
export interface HullLines {
  xStern: number;
  xBow: number;
  stations: number;
  /** Points across each U-shaped section (odd). */
  sectionPoints: number;
  halfBeam(t: number): number;
  deckY(t: number): number;
  bottomY(t: number): number;
  /** Section shape exponent: 1.25 = round bilge, < 1 = flat bottom, hard bilge. */
  fullness: number;
}

export interface LoftedHull {
  /** Station rings, starboard deck edge (j = 0, +Z) through the keel to the port deck edge. */
  rings: THREE.Vector3[][];
  shell: THREE.BufferGeometry;
  xAt(t: number): number;
}

/**
 * Lofts an open-topped hull shell from cross-section rings along the length
 * (pointed bow, rounded or hard bilge, sheer line, transom cap). UV v is the
 * absolute height between `paintMinY` and `paintMaxY`, so a vertical paint
 * texture lays level waterline / boot stripes.
 */
export function loftHull(lines: HullLines, paintMinY: number, paintMaxY: number): LoftedHull {
  const nSt = lines.stations;
  const nSec = lines.sectionPoints;
  const xAt = (t: number) => lines.xStern + (lines.xBow - lines.xStern) * t;
  const rings: THREE.Vector3[][] = [];
  for (let i = 0; i < nSt; i++) {
    const t = i / (nSt - 1);
    const x = xAt(t);
    const hb = lines.halfBeam(t);
    const dy = lines.deckY(t);
    const by = lines.bottomY(t);
    const ring: THREE.Vector3[] = [];
    for (let j = 0; j < nSec; j++) {
      const s = j / (nSec - 1);
      ring.push(new THREE.Vector3(x, dy - (dy - by) * Math.pow(Math.sin(Math.PI * s), lines.fullness), hb * Math.cos(Math.PI * s)));
    }
    rings.push(ring);
  }

  const pos: number[] = [];
  const uv: number[] = [];
  const span = paintMaxY - paintMinY || 1;
  const push = (p: THREE.Vector3, u: number) => {
    pos.push(p.x, p.y, p.z);
    uv.push(u, (p.y - paintMinY) / span);
  };
  for (let i = 0; i < nSt - 1; i++) {
    const u0 = i / (nSt - 1);
    const u1 = (i + 1) / (nSt - 1);
    for (let j = 0; j < nSec - 1; j++) {
      push(rings[i][j], u0);
      push(rings[i + 1][j], u1);
      push(rings[i + 1][j + 1], u1);
      push(rings[i][j], u0);
      push(rings[i + 1][j + 1], u1);
      push(rings[i][j + 1], u0);
    }
  }
  // Transom: fan from the ring centre, closed across the top.
  const stern = rings[0];
  const sc = new THREE.Vector3(lines.xStern, (stern[0].y + stern[(nSec - 1) >> 1].y) * 0.5, 0);
  for (let j = 0; j < nSec - 1; j++) {
    push(sc, 0);
    push(stern[j + 1], 0);
    push(stern[j], 0);
  }
  push(sc, 0);
  push(stern[0], 0);
  push(stern[nSec - 1], 0);

  const shell = new THREE.BufferGeometry();
  shell.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  shell.setAttribute('uv', new THREE.Float32BufferAttribute(uv, 2));
  shell.computeVertexNormals();
  return { rings, shell, xAt };
}

/**
 * Flat deck between the port and starboard deck edges of each station pair,
 * skipped where `open(x)` (a cockpit or an open boat) except for side decks
 * `sideWidth` wide along the gunwales.
 */
export function deckGeometry(rings: THREE.Vector3[][], open: (x: number) => boolean, sideWidth: number): THREE.BufferGeometry {
  const nSec = rings[0].length;
  const pos: number[] = [];
  const quad = (a: THREE.Vector3, b: THREE.Vector3, c: THREE.Vector3, d: THREE.Vector3) => {
    pos.push(a.x, a.y, a.z, b.x, b.y, b.z, c.x, c.y, c.z);
    pos.push(a.x, a.y, a.z, c.x, c.y, c.z, d.x, d.y, d.z);
  };
  const inner = (p: THREE.Vector3, sign: number) => new THREE.Vector3(p.x, p.y, sign * Math.max(0, Math.abs(p.z) - sideWidth));
  for (let i = 0; i < rings.length - 1; i++) {
    const p0 = rings[i][0];
    const p1 = rings[i + 1][0];
    const s0 = rings[i][nSec - 1];
    const s1 = rings[i + 1][nSec - 1];
    if (open(p0.x) && open(p1.x)) {
      if (sideWidth > 0) {
        quad(p0, p1, inner(p1, 1), inner(p0, 1));
        quad(inner(s0, -1), inner(s1, -1), s1, s0);
      }
    } else {
      quad(p0, p1, s1, s0);
    }
  }
  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  geo.computeVertexNormals();
  return geo;
}

/** A smooth tube along one deck edge (j = 0 starboard, last = port), lifted by `lift`. */
export function gunwaleCurve(rings: THREE.Vector3[][], side: number, lift: number): THREE.CatmullRomCurve3 {
  return new THREE.CatmullRomCurve3(rings.map((r) => r[side].clone().setY(r[side].y + lift)));
}

/**
 * Half-width of the hull interior at height `y` for one station ring (where the
 * starboard half of the section crosses that height), for floorboards and thwarts.
 */
export function interiorHalfWidth(ring: THREE.Vector3[], y: number): number {
  const mid = (ring.length - 1) >> 1;
  for (let j = 0; j < mid; j++) {
    const a = ring[j];
    const b = ring[j + 1];
    if ((a.y - y) * (b.y - y) <= 0 && a.y !== b.y) {
      const f = (y - a.y) / (b.y - a.y);
      return Math.abs(a.z + (b.z - a.z) * f);
    }
  }
  return 0;
}

/**
 * A closed board (windsurf / kite): oval sections with flat-ish deck and
 * bottom and rounded rails, rocker at the ends, capped at both ends.
 * `halfWidth(t)`, `top(t)` and `bottom(t)` over t = 0 tail .. 1 nose.
 */
export function loftBoard(
  xTail: number,
  xNose: number,
  halfWidth: (t: number) => number,
  top: (t: number) => number,
  bottom: (t: number) => number,
  stations = 22,
  around = 16,
): THREE.BufferGeometry {
  const rings: THREE.Vector3[][] = [];
  for (let i = 0; i < stations; i++) {
    const t = i / (stations - 1);
    const x = xTail + (xNose - xTail) * t;
    const hw = halfWidth(t);
    const yt = top(t);
    const yb = bottom(t);
    const mid = (yt + yb) / 2;
    const half = (yt - yb) / 2;
    const ring: THREE.Vector3[] = [];
    for (let k = 0; k < around; k++) {
      const a = (k / around) * Math.PI * 2;
      const c = Math.cos(a);
      const s = Math.sin(a);
      // Boxy oval: wide flat deck / bottom, rounded rails.
      ring.push(new THREE.Vector3(x, mid + half * Math.sign(s) * Math.pow(Math.abs(s), 0.45), hw * Math.sign(c) * Math.pow(Math.abs(c), 0.35)));
    }
    rings.push(ring);
  }
  const pos: number[] = [];
  const tri = (a: THREE.Vector3, b: THREE.Vector3, c: THREE.Vector3) => pos.push(a.x, a.y, a.z, b.x, b.y, b.z, c.x, c.y, c.z);
  for (let i = 0; i < stations - 1; i++) {
    for (let k = 0; k < around; k++) {
      const k1 = (k + 1) % around;
      tri(rings[i][k], rings[i][k1], rings[i + 1][k1]);
      tri(rings[i][k], rings[i + 1][k1], rings[i + 1][k]);
    }
  }
  // End caps (fans from each end ring's centre).
  for (const [i, flip] of [[0, true], [stations - 1, false]] as const) {
    const r = rings[i];
    const c = new THREE.Vector3(r[0].x, (top(i ? 1 : 0) + bottom(i ? 1 : 0)) / 2, 0);
    for (let k = 0; k < around; k++) {
      const k1 = (k + 1) % around;
      if (flip) {
        tri(c, r[k1], r[k]);
      } else {
        tri(c, r[k], r[k1]);
      }
    }
  }
  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  geo.computeVertexNormals();
  return geo;
}

/** Paint bands for a hull texture: [fraction of the paint height where the band starts, colour], ascending. */
export type PaintBands = readonly (readonly [number, string])[];

/** A tall 1-D texture of horizontal paint bands (v = height), optionally with plank seams. */
export function makeHullPaintTexture(bands: PaintBands, plankEvery = 0, plankShade = 'rgba(0, 0, 0, 0.18)'): THREE.CanvasTexture {
  const c = document.createElement('canvas');
  c.width = 4;
  c.height = 256;
  const ctx = c.getContext('2d');
  if (ctx) {
    for (let i = 0; i < bands.length; i++) {
      const from = bands[i][0];
      const to = i + 1 < bands.length ? bands[i + 1][0] : 1;
      ctx.fillStyle = bands[i][1];
      // Canvas y runs down; v = 0 (low) is the canvas bottom.
      ctx.fillRect(0, Math.round((1 - to) * 256), 4, Math.ceil((to - from) * 256));
    }
    if (plankEvery > 0) {
      ctx.fillStyle = plankShade;
      for (let y = 0; y < 256; y += plankEvery) {
        ctx.fillRect(0, y, 4, 1);
      }
    }
  }
  const tex = new THREE.CanvasTexture(c);
  tex.colorSpace = THREE.SRGBColorSpace;
  return tex;
}
