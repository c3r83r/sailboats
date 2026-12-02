import * as THREE from 'three';
import { AircraftKind, VESSELS } from '../../vessels/vessel-catalog';
import { hueFromId } from '../../shared/sim-math';
import { BoatVisual, RigParams, SLOOP_MODEL_LENGTH, VesselDriver } from './boat-visual';
import { HullLines, deckGeometry, loftHull } from './hull-loft';
import { ModelResources } from './model-resources';
import { VesselKit, designTexture, identityMaterial } from './vessel-parts';

// Aircraft (server: Aircraft) in the boat body's model units (+X nose, +Y up,
// +Z starboard), sized from the catalogue like every vessel: the hull group is
// the craft's own length (fuselage, harness, basket); the rotor, the wing, the
// canopy and the envelope reach out to its span. The parts are drawn in metres
// after real craft (a Bell 206 on utility floats, a Cessna 206 on floats, an
// 11 m paraglider wing, a paramotor, an 18 m hot-air balloon) and scaled by
// M; the static parts of a class are merged into one mesh per material. All
// of them stand on floats, a harness or a basket at y 0; the scene places the
// whole group at its height (scene-3d).

/** Model units per catalogue world unit (the yacht's model / catalogue length). */
const K = SLOOP_MODEL_LENGTH / VESSELS.sloop.length;
/** Model units per metre (one catalogue world unit is 5 m). */
const M = K / 5;
const TAU = Math.PI * 2;
/** Visual spin (rad/s at full power): fast enough to read as a blur with the disc. */
const ROTOR_SPIN = 26;
const PROP_SPIN = 40;
const RIPPLE_SEGMENTS = 28;

const spanM = (kind: AircraftKind): number => (VESSELS[kind].span ?? VESSELS[kind].beam) * 5;

type Vec = readonly [number, number, number];

const _m = new THREE.Matrix4();
const _q = new THREE.Quaternion();
const _e = new THREE.Euler();
const _v = new THREE.Vector3();
const UP = new THREE.Vector3(0, 1, 0);

// ---- building blocks (metres) ----------------------------------------------

/** Static parts in metres, collected per material slot and merged into one geometry per slot (model units). */
class Parts {
  private readonly slots = new Map<string, THREE.BufferGeometry[]>();

  add(slot: string, g: THREE.BufferGeometry, x = 0, y = 0, z = 0, rx = 0, ry = 0, rz = 0): this {
    if (!g.getAttribute('position')?.count) {
      return this;
    }
    if (rx || ry || rz) {
      g.applyMatrix4(_m.makeRotationFromEuler(_e.set(rx, ry, rz)));
    }
    g.translate(x, y, z);
    let list = this.slots.get(slot);
    if (!list) {
      list = [];
      this.slots.set(slot, list);
    }
    list.push(g);
    return this;
  }

  /** A round rod (strut, tube, pole) from `a` to `b`, `rb` its radius at `b`. */
  rod(slot: string, a: Vec, b: Vec, r: number, rb = r, segments = 6): this {
    _v.set(b[0] - a[0], b[1] - a[1], b[2] - a[2]);
    const length = _v.length();
    const g = new THREE.CylinderGeometry(rb, r, length, segments, 1, r < 0.06).translate(0, length / 2, 0);
    g.applyMatrix4(_m.makeRotationFromQuaternion(_q.setFromUnitVectors(UP, _v.normalize())));
    return this.add(slot, g, a[0], a[1], a[2]);
  }

  /** A bent tube through `points`. */
  tube(slot: string, points: readonly Vec[], r: number, segments = 12): this {
    const curve = new THREE.CatmullRomCurve3(points.map((p) => new THREE.Vector3(p[0], p[1], p[2])));
    return this.add(slot, new THREE.TubeGeometry(curve, segments, r, 6, false));
  }

  /** One slot merged into a geometry in model units (null if nothing went into it); the slot is emptied. */
  take(res: ModelResources, slot: string): THREE.BufferGeometry | null {
    const list = this.slots.get(slot);
    this.slots.delete(slot);
    return list?.length ? res.geo(mergeParts(list).scale(M, M, M)) : null;
  }

  /** Every remaining slot as one mesh in `group`, with the slot's material. */
  build(res: ModelResources, group: THREE.Group, material: (slot: string) => THREE.Material): void {
    for (const slot of [...this.slots.keys()]) {
      group.add(new THREE.Mesh(this.take(res, slot)!, material(slot)));
    }
  }
}

/** Concatenates geometries (positions, normals and, when all have them, uvs) into one non-indexed geometry. */
function mergeParts(parts: THREE.BufferGeometry[]): THREE.BufferGeometry {
  const flat = parts.map((g) => (g.index ? g.toNonIndexed() : g));
  const withUv = flat.every((g) => !!g.getAttribute('uv'));
  let count = 0;
  for (const g of flat) {
    if (!g.getAttribute('normal')) {
      g.computeVertexNormals();
    }
    count += g.getAttribute('position').count;
  }
  const pos = new Float32Array(count * 3);
  const nor = new Float32Array(count * 3);
  const uv = withUv ? new Float32Array(count * 2) : null;
  let o = 0;
  for (const g of flat) {
    const n = g.getAttribute('position').count;
    pos.set(g.getAttribute('position').array as Float32Array, o * 3);
    nor.set(g.getAttribute('normal').array as Float32Array, o * 3);
    if (uv) {
      uv.set(g.getAttribute('uv').array as Float32Array, o * 2);
    }
    o += n;
  }
  const out = new THREE.BufferGeometry();
  out.setAttribute('position', new THREE.BufferAttribute(pos, 3));
  out.setAttribute('normal', new THREE.BufferAttribute(nor, 3));
  if (uv) {
    out.setAttribute('uv', new THREE.BufferAttribute(uv, 2));
  }
  return out;
}

/** Splits an indexed geometry (smooth normals kept) by the group of each triangle. */
function splitFaces(geo: THREE.BufferGeometry, faceGroup: readonly number[], groups: number): THREE.BufferGeometry[] {
  const p = geo.getAttribute('position');
  const n = geo.getAttribute('normal');
  const uv = geo.getAttribute('uv');
  const index = geo.getIndex()!;
  const out = Array.from({ length: groups }, () => ({ p: [] as number[], n: [] as number[], uv: [] as number[] }));
  for (let t = 0; t < index.count / 3; t++) {
    const o = out[faceGroup[t]];
    for (let k = 0; k < 3; k++) {
      const i = index.getX(t * 3 + k);
      o.p.push(p.getX(i), p.getY(i), p.getZ(i));
      o.n.push(n.getX(i), n.getY(i), n.getZ(i));
      if (uv) {
        o.uv.push(uv.getX(i), uv.getY(i));
      }
    }
  }
  return out.map((o) => {
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.Float32BufferAttribute(o.p, 3));
    g.setAttribute('normal', new THREE.Float32BufferAttribute(o.n, 3));
    if (uv) {
      g.setAttribute('uv', new THREE.Float32BufferAttribute(o.uv, 2));
    }
    return g;
  });
}

/** A fuselage / float / pod cross-section: a superellipse `w` half wide between `lo` and `hi` (n 2 = ellipse, more = boxier). */
interface Section {
  x: number;
  lo: number;
  hi: number;
  w: number;
  n?: number;
}

/** The sections of `table` plus ones interpolated at `extra` stations (window frames), ascending in x. */
function withStations(table: readonly Section[], extra: readonly number[]): Section[] {
  const t = [...table].sort((a, b) => a.x - b.x);
  const out = [...t];
  for (const x of extra) {
    const i = t.findIndex((s) => s.x >= x);
    if (i > 0) {
      const a = t[i - 1];
      const b = t[i];
      const f = (x - a.x) / (b.x - a.x);
      const l = (p: number, q: number) => p + (q - p) * f;
      out.push({ x, lo: l(a.lo, b.lo), hi: l(a.hi, b.hi), w: l(a.w, b.w), n: l(a.n ?? 2, b.n ?? 2) });
    }
  }
  return out.sort((a, b) => a.x - b.x);
}

/**
 * A closed body lofted through cross-sections along X, split into `groups`
 * face groups by `group(x, y, z, angle)` of each quad's centre (angle 0 on
 * top .. PI underneath), e.g. painted skin, glass and the owner's colour.
 */
function loftBody(
  sections: readonly Section[],
  ring: number,
  groups = 1,
  group: (x: number, y: number, z: number, angle: number) => number = () => 0,
): THREE.BufferGeometry[] {
  const st = sections[0].x > sections[sections.length - 1].x ? [...sections].reverse() : sections;
  const pos = new Float32Array(st.length * ring * 3);
  st.forEach((s, i) => {
    const e = 2 / (s.n ?? 2);
    const yc = (s.lo + s.hi) / 2;
    const h = (s.hi - s.lo) / 2;
    for (let j = 0; j < ring; j++) {
      const a = (TAU * j) / ring;
      const c = Math.cos(a);
      const sn = Math.sin(a);
      const k = (i * ring + j) * 3;
      pos[k] = s.x;
      pos[k + 1] = yc + h * Math.sign(c) * Math.pow(Math.abs(c), e);
      pos[k + 2] = s.w * Math.sign(sn) * Math.pow(Math.abs(sn), e);
    }
  });
  const index: number[] = [];
  const faces: number[] = [];
  for (let i = 0; i < st.length - 1; i++) {
    for (let j = 0; j < ring; j++) {
      const j1 = (j + 1) % ring;
      const a = i * ring + j;
      const b = (i + 1) * ring + j;
      const c = (i + 1) * ring + j1;
      const d = i * ring + j1;
      index.push(a, d, c, a, c, b);
      const at = (k: number) => pos[a * 3 + k] + pos[b * 3 + k] + pos[c * 3 + k] + pos[d * 3 + k];
      const ang = (TAU * (j + 0.5)) / ring;
      const g = groups > 1 ? group(at(0) / 4, at(1) / 4, at(2) / 4, Math.min(ang, TAU - ang)) : 0;
      faces.push(g, g);
    }
  }
  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.BufferAttribute(pos, 3));
  geo.setIndex(index);
  geo.computeVertexNormals();
  return splitFaces(geo, faces, groups);
}

/** Unit-chord airfoil: trailing edge, over the top to the nose and back underneath ([chord fraction from the nose, height]); 12 % thick. */
const AIRFOIL: readonly (readonly [number, number])[] = [
  [1, 0], [0.75, 0.058], [0.5, 0.082], [0.3, 0.09], [0.15, 0.079], [0.05, 0.05], [0, 0.008],
  [0.05, -0.028], [0.15, -0.035], [0.3, -0.034], [0.55, -0.024], [0.8, -0.011],
];

/** One spanwise station of a wing: leading edge x, chord, chord-line height, thickness ratio. */
interface WingStation {
  z: number;
  le: number;
  chord: number;
  y: number;
  t: number;
}

/** A wing (or tailplane, or fin turned upright) lofted through airfoil stations along Z, tips capped, split by `group(chordFraction, z)`. */
function loftWing(st: readonly WingStation[], groups = 1, group: (u: number, z: number) => number = () => 0): THREE.BufferGeometry[] {
  const P = AIRFOIL.length;
  const pos: number[] = [];
  for (const s of st) {
    for (const [u, v] of AIRFOIL) {
      pos.push(s.le - u * s.chord, s.y + v * s.chord * (s.t / 0.12), s.z);
    }
  }
  const index: number[] = [];
  const faces: number[] = [];
  for (let i = 0; i < st.length - 1; i++) {
    for (let j = 0; j < P; j++) {
      const j1 = (j + 1) % P;
      const a = i * P + j;
      const b = (i + 1) * P + j;
      const c = (i + 1) * P + j1;
      const d = i * P + j1;
      index.push(a, b, c, a, c, d);
      const g = group((AIRFOIL[j][0] + AIRFOIL[j1][0]) / 2, (st[i].z + st[i + 1].z) / 2);
      faces.push(g, g);
    }
  }
  // Tip caps: fans from the middle of each end section (own vertices: flat).
  for (const [i, flip] of [[0, false], [st.length - 1, true]] as const) {
    const s = st[i];
    const base = pos.length / 3;
    pos.push(s.le - 0.4 * s.chord, s.y + 0.02 * s.chord, s.z);
    for (const [u, v] of AIRFOIL) {
      pos.push(s.le - u * s.chord, s.y + v * s.chord * (s.t / 0.12), s.z);
    }
    const g = group(0.5, s.z);
    for (let j = 0; j < P; j++) {
      const a = base + 1 + j;
      const b = base + 1 + ((j + 1) % P);
      index.push(...(flip ? [base, b, a] : [base, a, b]));
      faces.push(g);
    }
  }
  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  geo.setIndex(index);
  geo.computeVertexNormals();
  return splitFaces(geo, faces, groups);
}

/** A flat plate (fin, end plate) from an outline in the XY plane, `thickness` across Z. */
function plate(outline: readonly (readonly [number, number])[], thickness: number): THREE.BufferGeometry {
  const shape = new THREE.Shape(outline.map(([x, y]) => new THREE.Vector2(x, y)));
  return new THREE.ExtrudeGeometry(shape, { depth: thickness, bevelEnabled: false }).translate(0, 0, -thickness / 2);
}

/** A main-rotor blade along +X from the hub, drooping toward the tip (metres). */
function rotorBlade(r0: number, r1: number, chord: number, thick: number, droop: number): THREE.BufferGeometry {
  const g = new THREE.BoxGeometry(r1 - r0, thick, chord, 8, 1, 1).translate((r0 + r1) / 2, 0, 0);
  const p = g.getAttribute('position');
  for (let i = 0; i < p.count; i++) {
    const f = p.getX(i) / r1;
    p.setY(i, p.getY(i) - droop * f * f);
  }
  g.computeVertexNormals();
  return g;
}

/** A propeller blade along +Y from the hub, tapering, its chord turned `pitch` out of the disc (metres). */
function propBlade(r0: number, r1: number, chord: number, thick: number, pitch: number): THREE.BufferGeometry {
  const g = new THREE.BoxGeometry(thick, r1 - r0, chord, 1, 4, 1).translate(0, (r0 + r1) / 2, 0);
  const p = g.getAttribute('position');
  for (let i = 0; i < p.count; i++) {
    const f = (p.getY(i) - r0) / (r1 - r0);
    p.setZ(i, p.getZ(i) * (1.1 - 0.55 * f * f));
  }
  g.rotateY(pitch);
  g.computeVertexNormals();
  return g;
}

/** A box without its top face (an open basket). */
function openBox(w: number, h: number, d: number): THREE.BufferGeometry {
  const g = new THREE.BoxGeometry(w, h, d);
  const top = g.groups[2];
  const src = g.getIndex()!.array;
  const index: number[] = [];
  for (let i = 0; i < src.length; i++) {
    if (i < top.start || i >= top.start + top.count) {
      index.push(src[i]);
    }
  }
  g.setIndex(index);
  g.clearGroups();
  return g;
}

/** A seated figure: torso from the hips to the shoulders, a head (and a helmet) on top. */
function figure(p: Parts, hips: Vec, shoulders: Vec, jacket: string, helmet: string | null): void {
  p.rod(jacket, hips, shoulders, 0.15, 0.19, 10);
  _v.set(shoulders[0] - hips[0], shoulders[1] - hips[1], shoulders[2] - hips[2]).normalize();
  const head: Vec = [shoulders[0] + _v.x * 0.2, shoulders[1] + _v.y * 0.2, shoulders[2] + _v.z * 0.2];
  p.add('skin', new THREE.SphereGeometry(0.105, 12, 8), ...head);
  if (helmet) {
    // The helmet's shell over the crown, the face showing beneath.
    const tilt = Math.atan2(-_v.x, _v.y);
    p.add(helmet, new THREE.SphereGeometry(0.13, 12, 7, 0, TAU, 0, Math.PI * 0.55), head[0] - 0.02, head[1] + 0.01, head[2], 0, 0, tilt);
  }
}

// ---- paraglider canopy ------------------------------------------------------

/** The canopy's arc (radius, half angle) round its centre, its top above the pivot, root chord and cells (metres). */
interface CanopyShape {
  R: number;
  phi: number;
  H: number;
  c0: number;
  cells: number;
}

const CANOPY_CELLS = 20;

/** A paraglider's section (15 % thick, flat underneath): [chord fraction from the nose, height]; the nose is point 7. */
const CANOPY_FOIL: readonly (readonly [number, number])[] = [
  [1, 0], [0.8, 0.04], [0.6, 0.075], [0.4, 0.1], [0.22, 0.108], [0.1, 0.092], [0.03, 0.055], [0, 0.012],
  [0.02, -0.03], [0.1, -0.042], [0.3, -0.04], [0.6, -0.022],
];
const CANOPY_NOSE = 7;
/** Texture v round the section (0 trailing edge, over the top, the nose, underneath, 1 back at the trailing edge). */
const CANOPY_V: readonly number[] = (() => {
  const v = [0];
  for (let j = 1; j <= CANOPY_FOIL.length; j++) {
    const [u0, v0] = CANOPY_FOIL[j - 1];
    const [u1, v1] = CANOPY_FOIL[j % CANOPY_FOIL.length];
    v.push(v[j - 1] + Math.hypot(u1 - u0, v1 - v0));
  }
  return v.map((x) => x / v[v.length - 1]);
})();
/** The underside from the nose to the trailing edge, for the line attachments. */
const CANOPY_UNDER: readonly (readonly [number, number])[] = [...CANOPY_FOIL.slice(CANOPY_NOSE), [1, 0]];

function underside(u: number): number {
  for (let i = 1; i < CANOPY_UNDER.length; i++) {
    const [u0, v0] = CANOPY_UNDER[i - 1];
    const [u1, v1] = CANOPY_UNDER[i];
    if (u <= u1) {
      return v0 + ((v1 - v0) * (u - u0)) / (u1 - u0);
    }
  }
  return 0;
}

/** A point of the canopy (metres, pivot frame): span -1 .. 1, chord fraction from the nose, height off the chord line. */
function canopyPoint(sh: CanopyShape, s: number, u: number, v: number, out: THREE.Vector3): THREE.Vector3 {
  const a = s * sh.phi;
  // Elliptical planform, the leading edge swept back toward the tips.
  const c = sh.c0 * Math.sqrt(Math.max(0, 1 - (0.94 * s) ** 2));
  const te = -0.7 * sh.c0 + 0.3 * (sh.c0 - c);
  const d = v * c;
  return out.set(te + c - u * c, sh.H - sh.R * (1 - Math.cos(a)) + d * Math.cos(a), sh.R * Math.sin(a) + d * Math.sin(a));
}

/** The canopy (model units, pivot frame): ribs and cells bulging between them, tips closed; uv u across the span, v round the section. */
function canopyGeometry(sh: CanopyShape): THREE.BufferGeometry {
  const P = CANOPY_FOIL.length;
  const stations = sh.cells * 2 + 1;
  const pos: number[] = [];
  const uv: number[] = [];
  for (let k = 0; k < stations; k++) {
    const s = -1 + k / sh.cells;
    const bulge = k % 2 === 1 ? 1.13 : 1;
    for (let j = 0; j <= P; j++) {
      const [u, v] = CANOPY_FOIL[j % P];
      canopyPoint(sh, s, u, v * bulge, _v).multiplyScalar(M);
      pos.push(_v.x, _v.y, _v.z);
      uv.push(k / (stations - 1), CANOPY_V[j]);
    }
  }
  const index: number[] = [];
  const row = P + 1;
  for (let k = 0; k < stations - 1; k++) {
    for (let j = 0; j < P; j++) {
      const a = k * row + j;
      const b = (k + 1) * row + j;
      index.push(a, b, b + 1, a, b + 1, a + 1);
    }
  }
  // The closed tips.
  for (const [k, flip] of [[0, false], [stations - 1, true]] as const) {
    const centre = pos.length / 3;
    canopyPoint(sh, k ? 1 : -1, 0.4, 0.03, _v).multiplyScalar(M);
    pos.push(_v.x, _v.y, _v.z);
    uv.push(k ? 1 : 0, 0.25);
    for (let j = 0; j < P; j++) {
      const a = k * row + j;
      index.push(...(flip ? [centre, a + 1, a] : [centre, a, a + 1]));
    }
  }
  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  geo.setAttribute('uv', new THREE.Float32BufferAttribute(uv, 2));
  geo.setIndex(index);
  geo.computeVertexNormals();
  return geo;
}

/** The line plan: chord fractions of the A, B and C rows, where they are tied along the half span, and the brake lines. */
const ROWS = [0.1, 0.38, 0.66] as const;
const ROW_SPAN = [0.1, 0.26, 0.42, 0.58, 0.74, 0.9] as const;
const BRAKE_SPAN = [0.34, 0.58, 0.78, 0.95] as const;
const PER_SIDE = ROWS.length * ROW_SPAN.length + BRAKE_SPAN.length;
/** Per side: per row a riser, 3 main lines to the cascades and 6 upper lines; the brake line and its 4 branches. */
const LINE_SEGMENTS = 2 * (ROWS.length * (1 + ROW_SPAN.length / 2 + ROW_SPAN.length) + 1 + BRAKE_SPAN.length);
/** Riser length (metres). */
const RISER = 0.5;

/** A wing's design: the owner's colour on top, white leading edge, dark tips, a paler underside, the ribs and the cell openings. */
function canopyTexture(boatId: string): THREE.Texture {
  const hue = hueFromId(boatId);
  const W = 512;
  const H = 128;
  const y = (v: number) => (1 - v) * H;
  const vNose = CANOPY_V[CANOPY_NOSE];
  return designTexture(W, H, (ctx) => {
    ctx.fillStyle = `hsl(${hue}, 78%, 50%)`;
    ctx.fillRect(0, y(vNose), W, H - y(vNose));
    ctx.fillStyle = `hsl(${(hue + 210) % 360}, 40%, 20%)`;
    for (const x0 of [0, W * 0.88]) {
      ctx.fillRect(x0, y(vNose), W * 0.12, H - y(vNose));
    }
    ctx.fillStyle = '#f2f4f6';
    ctx.fillRect(W * 0.12, y(vNose), W * 0.76, y(vNose - 0.11) - y(vNose));
    ctx.fillStyle = `hsl(${hue}, 40%, 80%)`;
    ctx.fillRect(0, 0, W, y(vNose));
    ctx.fillStyle = 'rgba(20, 24, 30, 0.28)';
    for (let i = 0; i <= CANOPY_CELLS; i++) {
      ctx.fillRect((i / CANOPY_CELLS) * W - 1, 0, 2, H);
    }
    ctx.fillStyle = '#14181d';
    for (let i = 0; i < CANOPY_CELLS; i++) {
      ctx.fillRect(((i + 0.18) / CANOPY_CELLS) * W, y(vNose + 0.04), (0.64 / CANOPY_CELLS) * W, y(vNose - 0.004) - y(vNose + 0.04));
    }
  });
}

// ---- balloon envelope -------------------------------------------------------

const ENVELOPE_GORES = 16;
/** The mouth (load ring) and the widest part (metres above the basket's floor). */
const MOUTH_Y = 4.6;
const EQUATOR_Y = 15.5;
/** Radius / height (metres): the skirt, the mouth, the flank swelling out to the equator, the dome over the crown. */
const ENVELOPE: readonly (readonly [number, number])[] = (() => {
  const pts: [number, number][] = [[2.05, 3.3], [1.95, 4.0], [1.9, MOUTH_Y]];
  const flank = [[0.1, 2.6], [0.2, 3.35], [0.35, 4.55], [0.5, 5.7], [0.65, 6.7], [0.8, 7.4], [0.9, 7.75], [1, 7.9]];
  for (const [f, r] of flank) {
    pts.push([r, MOUTH_Y + f * (EQUATOR_Y - MOUTH_Y)]);
  }
  for (let i = 1; i <= 7; i++) {
    const a = (i / 7) * (Math.PI / 2);
    pts.push([i === 7 ? 0 : 7.9 * Math.cos(a), EQUATOR_Y + 7.1 * Math.sin(a)]);
  }
  return pts;
})();
/** Texture v up the envelope (arc length from the skirt's hem to the crown). */
const ENVELOPE_V: readonly number[] = (() => {
  const v = [0];
  for (let i = 1; i < ENVELOPE.length; i++) {
    v.push(v[i - 1] + Math.hypot(ENVELOPE[i][0] - ENVELOPE[i - 1][0], ENVELOPE[i][1] - ENVELOPE[i - 1][1]));
  }
  return v.map((x) => x / v[v.length - 1]);
})();
const V_MOUTH = ENVELOPE_V[2];
const V_EQUATOR = ENVELOPE_V[10];

/** The envelope (model units): gores bulging between the load tapes; uv u round, v up. */
function envelopeGeometry(): THREE.BufferGeometry {
  const cols = ENVELOPE_GORES * 2;
  const top = ENVELOPE[ENVELOPE.length - 1][1];
  const pos: number[] = [];
  const uv: number[] = [];
  ENVELOPE.forEach(([r, y], k) => {
    const swell = Math.sqrt(Math.max(0, Math.sin(Math.PI * Math.min(1, Math.max(0, (y - MOUTH_Y) / (top - MOUTH_Y))))));
    for (let c = 0; c <= cols; c++) {
      const a = (TAU * c) / cols;
      const rr = r * (c % 2 === 1 ? 1 + 0.028 * swell : 1);
      pos.push(rr * Math.cos(a) * M, y * M, rr * Math.sin(a) * M);
      uv.push(c / cols, ENVELOPE_V[k]);
    }
  });
  const index: number[] = [];
  const row = cols + 1;
  for (let k = 0; k < ENVELOPE.length - 1; k++) {
    for (let c = 0; c < cols; c++) {
      const a = k * row + c;
      const b = (k + 1) * row + c;
      index.push(a, b, a + 1, b, b + 1, a + 1);
    }
  }
  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  geo.setAttribute('uv', new THREE.Float32BufferAttribute(uv, 2));
  geo.setIndex(index);
  geo.computeVertexNormals();
  return geo;
}

/** Gores round the envelope (the owner's colour, cream and gold), a band round the widest part, the crown, the Nomex skirt, the load tapes. */
function balloonTexture(boatId: string): THREE.Texture {
  const hue = hueFromId(boatId);
  const W = 256;
  const H = 128;
  const y = (v: number) => (1 - v) * H;
  return designTexture(W, H, (ctx) => {
    const g = W / ENVELOPE_GORES;
    for (let i = 0; i < ENVELOPE_GORES; i++) {
      ctx.fillStyle = i % 2 === 0 ? `hsl(${hue}, 78%, 50%)` : i % 4 === 1 ? '#f4efe2' : '#f2c14e';
      ctx.fillRect(i * g, 0, g + 1, H);
    }
    ctx.fillStyle = `hsl(${(hue + 180) % 360}, 65%, 30%)`;
    ctx.fillRect(0, y(V_EQUATOR + 0.015), W, y(V_EQUATOR - 0.06) - y(V_EQUATOR + 0.015));
    ctx.fillStyle = '#f4efe2';
    ctx.fillRect(0, y(V_EQUATOR - 0.06), W, 2);
    ctx.fillRect(0, y(V_EQUATOR + 0.015) - 2, W, 2);
    ctx.fillStyle = `hsl(${hue}, 70%, 34%)`;
    ctx.fillRect(0, 0, W, y(0.955));
    ctx.fillStyle = '#3a3430';
    ctx.fillRect(0, y(V_MOUTH + 0.03), W, H - y(V_MOUTH + 0.03));
    ctx.fillStyle = 'rgba(40, 28, 18, 0.35)';
    for (let i = 0; i < ENVELOPE_GORES; i++) {
      ctx.fillRect(i * g, 0, 1, H);
    }
    ctx.fillStyle = 'rgba(40, 28, 18, 0.16)';
    for (let k = 1; k < 12; k++) {
      ctx.fillRect(0, y(V_MOUTH + (k / 12) * (1 - V_MOUTH)), W, 1);
    }
  });
}

/** Woven wicker, repeated over the basket. */
function wickerTexture(): THREE.Texture {
  const tex = designTexture(64, 64, (ctx) => {
    ctx.fillStyle = '#6e4622';
    ctx.fillRect(0, 0, 64, 64);
    for (let y = 0; y < 64; y += 8) {
      for (let x = 0; x < 64; x += 8) {
        ctx.fillStyle = ((x + y) / 8) % 2 === 0 ? '#a8743f' : '#93622f';
        ctx.fillRect(x + 1, y + 1, 6, 6);
      }
    }
  });
  tex.wrapS = THREE.RepeatWrapping;
  tex.wrapT = THREE.RepeatWrapping;
  tex.repeat.set(5, 4);
  return tex;
}

// ---- the kit ------------------------------------------------------------------

const vec = (x: number, y: number, z: number): THREE.Vector3 => new THREE.Vector3(x * M, y * M, z * M);

function mesh(geo: THREE.BufferGeometry, mat: THREE.Material, at: THREE.Vector3): THREE.Mesh {
  const m = new THREE.Mesh(geo, mat);
  m.position.copy(at);
  return m;
}

/** Shared parts of one aircraft class; per boat: the moving parts and the owner's colours. */
export class AircraftKit implements VesselKit {
  readonly hull: THREE.Group;
  readonly hullGlow: THREE.Group;
  /** Parts in the owner's colour (stripe, wingtips, rudder, pod cover), added per boat. */
  private accentGeo: THREE.BufferGeometry | null = null;
  private bladeGeo: THREE.BufferGeometry | null = null;
  private blades = 0;
  private hubGeo: THREE.BufferGeometry | null = null;
  private discGeo: THREE.BufferGeometry | null = null;
  private tailBladeGeo: THREE.BufferGeometry | null = null;
  private tailDiscGeo: THREE.BufferGeometry | null = null;
  private canopyGeo: THREE.BufferGeometry | null = null;
  private envelopeGeo: THREE.BufferGeometry | null = null;
  private flameGeo: THREE.BufferGeometry | null = null;
  private coreGeo: THREE.BufferGeometry | null = null;
  /** The balloon's flying wires (template, cloned per boat with the envelope). */
  private cables: THREE.LineSegments | null = null;
  private readonly rotorMat: THREE.Material;
  private readonly metalMat: THREE.Material;
  private readonly discMat: THREE.MeshBasicMaterial;
  private readonly flameMat: THREE.MeshBasicMaterial;
  private readonly coreMat: THREE.MeshBasicMaterial;
  /** Where the moving parts sit (model units): main rotor hub, tail rotor hub, propeller, burner. */
  private readonly rotorAt = new THREE.Vector3();
  private readonly tailAt = new THREE.Vector3();
  private readonly propAt = new THREE.Vector3();
  private readonly flameAt = new THREE.Vector3();
  /** Paraglider wing: its pivot at the carabiners flying and lying, the lines' ends on the canopy (its frame), the carabiners and hands per side. */
  readonly pivot = new THREE.Vector3();
  lyingY = 0;
  readonly attach: THREE.Vector3[] = [];
  readonly carabiners: THREE.Vector3[] = [];
  readonly hands: THREE.Vector3[] = [];

  constructor(
    private readonly res: ModelResources,
    readonly kind: AircraftKind,
  ) {
    this.rotorMat = res.mat(new THREE.MeshStandardMaterial({ color: new THREE.Color('#2a2f35'), roughness: 0.55, metalness: 0.3 }), 0.6);
    this.metalMat = res.mat(new THREE.MeshStandardMaterial({ color: new THREE.Color('#a3acb5'), roughness: 0.32, metalness: 0.7 }), 1);
    this.discMat = res.mat(new THREE.MeshBasicMaterial({ color: 0x20262c, transparent: true, opacity: 0, depthWrite: false, side: THREE.DoubleSide }));
    this.flameMat = res.mat(
      new THREE.MeshBasicMaterial({ color: new THREE.Color('#ff8a2a'), transparent: true, opacity: 0.8, depthWrite: false, blending: THREE.AdditiveBlending }),
    );
    this.coreMat = res.mat(
      new THREE.MeshBasicMaterial({ color: new THREE.Color('#fff1b8'), transparent: true, opacity: 0.9, depthWrite: false, blending: THREE.AdditiveBlending }),
    );
    const parts = new Parts();
    switch (kind) {
      case 'helicopter':
        this.helicopter(parts);
        break;
      case 'floatplane':
        this.floatplane(parts);
        break;
      case 'paraglider':
      case 'paramotor':
        this.wing(parts, kind === 'paramotor');
        break;
      case 'balloon':
        this.balloon(parts);
        break;
    }
    this.accentGeo = parts.take(res, 'accent');
    const hull = new THREE.Group();
    parts.build(res, hull, (slot) => this.material(slot));
    if (kind === 'balloon') {
      this.cables = this.flyingCables();
    }
    this.hull = hull;
    this.hullGlow = res.glowHull(hull);
  }

  /** The shared material of a part slot. */
  private material(slot: string): THREE.Material {
    const std = (color: string, roughness: number, metalness: number, env: number) =>
      this.res.mat(new THREE.MeshStandardMaterial({ color: new THREE.Color(color), roughness, metalness }), env);
    switch (slot) {
      case 'glass':
        return std('#2b4a63', 0.1, 0.55, 1.3);
      case 'metal':
        return this.metalMat;
      case 'dark':
        return std('#262b31', 0.6, 0.3, 0.6);
      case 'float':
        return std(this.kind === 'helicopter' ? '#c3c9cf' : '#d9dee2', 0.5, 0.3, 0.7);
      case 'skin':
        return std('#d6a47a', 0.7, 0, 0.3);
      case 'suit':
        return std('#34404f', 0.85, 0, 0.3);
      case 'harness':
        return std('#2b3036', 0.8, 0.05, 0.4);
      case 'jacket':
        return std('#b8432f', 0.85, 0, 0.3);
      case 'tank':
        return std('#27466e', 0.8, 0, 0.3);
      case 'leather':
        return std('#4a2f1d', 0.75, 0, 0.3);
      case 'wicker':
        return this.res.mat(
          new THREE.MeshStandardMaterial({ color: new THREE.Color('#ffffff'), map: this.res.tex(wickerTexture()), roughness: 0.95, side: THREE.DoubleSide }),
          0.2,
        );
      default:
        return std('#eef1f4', 0.36, 0.12, 0.8);
    }
  }

  /** Bell 206 on utility floats: teardrop cabin and glazed nose, tapering boom, fins and a tail rotor to port, a two-blade rotor. */
  private helicopter(p: Parts): void {
    const nose = 4.75;
    const s = (d: number, lo: number, hi: number, w: number, n = 2): Section => ({ x: nose - d, lo, hi, w, n });
    // Stations at the window frames: windshield to 1.25 m, the A pillar, the front door's window, the B pillar, the rear door's.
    const frames = [1.25, 1.38, 1.95, 2.07, 2.72].map((d) => nose - d);
    const [skin, glass, accent] = loftBody(
      withStations(
        [
          s(0, 1.44, 1.46, 0.02),
          s(0.1, 1.2, 1.74, 0.3),
          s(0.3, 1.06, 2.0, 0.48),
          s(0.6, 1.01, 2.2, 0.58, 2.2),
          s(1.0, 1.0, 2.32, 0.63, 2.4),
          s(1.6, 1.0, 2.37, 0.645, 2.6),
          s(2.2, 1.0, 2.37, 0.645, 2.6),
          s(2.8, 1.04, 2.34, 0.62, 2.5),
          s(3.35, 1.17, 2.3, 0.55, 2.3),
          s(3.9, 1.42, 2.24, 0.42),
          s(4.5, 1.66, 2.2, 0.28),
          s(5.4, 1.8, 2.18, 0.2),
          s(6.8, 1.88, 2.16, 0.15),
          s(8.2, 1.94, 2.15, 0.115),
          s(9.1, 1.98, 2.14, 0.085),
          s(9.5, 2.05, 2.07, 0.01),
        ],
        frames,
      ),
      24,
      3,
      (x, y, z) => {
        const d = nose - x;
        const az = Math.abs(z);
        if (d < 1.25 && y > 1.47 && !(d > 0.95 && y > 2.22)) {
          return 1; // the windshield wrapping round the nose
        }
        if (d > 0.3 && d < 0.95 && y > 1.1 && y < 1.36 && az > 0.18) {
          return 1; // chin windows
        }
        if (az > 0.38 && y > 1.58 && y < 2.2 && ((d > 1.38 && d < 1.95) || (d > 2.07 && d < 2.72))) {
          return 1; // the doors' windows
        }
        // Two-tone: the owner's colour under a line sweeping up the aft body into the boom.
        return y < (d < 2.9 ? 1.5 : Math.min(2.02, 1.5 + (d - 2.9) * 0.4)) ? 2 : 0;
      },
    );
    p.add('paint', skin).add('glass', glass).add('accent', accent);
    // Engine and transmission fairing on the roof, the exhaust stack, the mast.
    p.add(
      'paint',
      loftBody([s(1.85, 2.15, 2.3, 0.2), s(2.15, 2.1, 2.55, 0.4), s(2.6, 2.1, 2.66, 0.44, 2.4), s(3.5, 2.1, 2.62, 0.42, 2.4), s(4.2, 2.05, 2.45, 0.3), s(4.7, 2.05, 2.2, 0.12)], 16)[0],
    );
    p.rod('dark', [0.56, 2.42, 0], [0.42, 2.6, 0], 0.06, 0.07, 10);
    const mast = nose - 3.0;
    p.rod('metal', [mast, 2.58, 0], [mast, 3.0, 0], 0.075, 0.065, 10);
    p.add('metal', new THREE.CylinderGeometry(0.17, 0.17, 0.07, 14), mast, 2.76, 0);
    // Horizontal stabiliser with end plates, the swept fin, the ventral fin and tail skid, the tail rotor's gearbox.
    p.add('paint', loftWing([{ z: -0.98, le: -1.93, chord: 0.42, y: 2.02, t: 0.12 }, { z: 0.98, le: -1.93, chord: 0.42, y: 2.02, t: 0.12 }])[0]);
    for (const z of [-0.99, 0.99]) {
      p.add('paint', plate([[-1.9, 1.88], [-2.3, 1.86], [-2.38, 2.3], [-2.08, 2.26]], 0.03), 0, 0, z);
    }
    p.add('paint', plate([[-3.8, 2.1], [-4.55, 3.12], [-4.84, 3.08], [-4.72, 2.08]], 0.07));
    p.add('paint', plate([[-4.05, 2.0], [-4.6, 1.5], [-4.8, 1.5], [-4.7, 2.0]], 0.06));
    p.rod('metal', [-4.45, 1.56, 0], [-4.92, 1.47, 0], 0.02);
    p.add('dark', new THREE.BoxGeometry(0.24, 0.16, 0.12), -4.46, 2.13, -0.06);
    // Inflated utility floats on the skid tubes, carried by two arched cross tubes.
    for (const z of [-0.96, 0.96]) {
      const f = (d: number, lo: number, hi: number, w: number): Section => ({ x: 4.25 - d, lo, hi, w });
      p.add(
        'float',
        loftBody([f(0, 0.47, 0.53, 0.03), f(0.12, 0.3, 0.62, 0.15), f(0.4, 0.1, 0.6, 0.24), f(0.9, 0, 0.56, 0.275), f(3.7, 0, 0.55, 0.275), f(4.3, 0.06, 0.52, 0.22), f(4.5, 0.22, 0.36, 0.06)], 14)[0],
        0,
        0,
        z,
      );
      p.rod('metal', [-0.05, 0.59, z], [3.95, 0.59, z], 0.035);
    }
    for (const [x, belly] of [[nose - 1.3, 0.97], [nose - 3.2, 1.08]] as const) {
      p.tube(
        'metal',
        [[x, 0.59, -0.96], [x, 0.82, -0.9], [x, belly - 0.03, -0.62], [x, belly, 0], [x, belly - 0.03, 0.62], [x, 0.82, 0.9], [x, 0.59, 0.96]],
        0.04,
      );
    }
    // Per boat: the rotor (two blades drooping at rest), its hub, the tail rotor to port.
    const R = spanM('helicopter') / 2;
    this.rotorAt.copy(vec(mast, 3.02, 0));
    this.bladeGeo = this.res.geo(rotorBlade(0.4, R, 0.33, 0.045, 0.32).scale(M, M, M));
    this.blades = 2;
    this.hubGeo = this.res.geo(new THREE.BoxGeometry(0.9, 0.1, 0.22).scale(M, M, M));
    this.discGeo = this.res.geo(new THREE.CircleGeometry(R * M, 40).rotateX(-Math.PI / 2));
    this.tailAt.copy(vec(-4.48, 2.12, -0.17));
    this.tailBladeGeo = this.res.geo(new THREE.BoxGeometry(0.11, 1.65, 0.025).scale(M, M, M));
    this.tailDiscGeo = this.res.geo(new THREE.CircleGeometry(0.825 * M, 20).translate(0, 0, -0.02 * M));
  }

  /** Cessna 206 on floats: cowled engine and three-blade propeller, glazed cabin under a strut-braced high wing, tail, two long floats. */
  private floatplane(p: Parts): void {
    const stripe = (x: number) => (x > 0 ? 2.12 : 2.12 - x * 0.12);
    const [skin, glass, accent] = loftBody(
      withStations(
      [
        { x: 4.01, lo: 2.24, hi: 2.26, w: 0.01 },
        { x: 4.0, lo: 2.09, hi: 2.41, w: 0.16 },
        { x: 3.93, lo: 1.88, hi: 2.62, w: 0.4, n: 2.2 },
        { x: 3.6, lo: 1.73, hi: 2.72, w: 0.52, n: 2.5 },
        { x: 2.9, lo: 1.66, hi: 2.79, w: 0.56, n: 2.6 },
        { x: 2.45, lo: 1.6, hi: 2.92, w: 0.58, n: 2.8 },
        { x: 1.95, lo: 1.56, hi: 3.02, w: 0.59, n: 3 },
        { x: 0.9, lo: 1.56, hi: 3.02, w: 0.59, n: 3 },
        { x: 0.1, lo: 1.66, hi: 3.0, w: 0.55, n: 2.8 },
        { x: -0.8, lo: 1.96, hi: 2.92, w: 0.42, n: 2.4 },
        { x: -2.0, lo: 2.24, hi: 2.82, w: 0.26, n: 2.2 },
        { x: -3.2, lo: 2.44, hi: 2.74, w: 0.13 },
        { x: -3.95, lo: 2.56, hi: 2.69, w: 0.05 },
        { x: -4.1, lo: 2.61, hi: 2.65, w: 0.01 },
      ],
        // Window frames: the windshield back to 2.02, the door's window, the B pillar, the rear window, the small aft one.
        [2.02, 1.9, 1.12, 1.0, 0.25, -0.05, -0.6],
      ),
      24,
      3,
      (x, y, z, angle) => {
        const az = Math.abs(z);
        if (x < 2.88 && x > 2.02 && y > 2.62 + (2.88 - x) * 0.12) {
          return 1; // the windshield, wrapping round to the doors
        }
        if (az > 0.38 && y > 2.3 && y < 2.9 && ((x > 1.12 && x < 1.9) || (x > 0.25 && x < 1.0))) {
          return 1; // door and rear windows
        }
        if (az > 0.3 && y > 2.38 && y < 2.84 && x > -0.6 && x < -0.05) {
          return 1; // the small aft window
        }
        if (x < 2.9 && angle > Math.PI * 0.5 && angle < Math.PI * 0.59 && Math.abs(y - stripe(x)) < 0.3) {
          return 2; // the cheat line under the windows, running back along the tail cone
        }
        return 0;
      },
    );
    p.add('paint', skin).add('glass', glass).add('accent', accent);
    // The high wing (straight leading edge, tapered outboard, a little dihedral), the owner's colour on the tips; its struts.
    const wy = (z: number) => 3.08 + Math.abs(z) * 0.03;
    const station = (z: number, chord: number, t: number): WingStation => ({ z, le: 2.0, chord, y: wy(z), t });
    const [wing, tips] = loftWing(
      [station(-5.5, 1.12, 0.1), station(-4.75, 1.24, 0.11), station(-2.6, 1.63, 0.12), station(0, 1.63, 0.12), station(2.6, 1.63, 0.12), station(4.75, 1.24, 0.11), station(5.5, 1.12, 0.1)],
      2,
      (_u, z) => (Math.abs(z) > 4.75 ? 1 : 0),
    );
    p.add('paint', wing).add('accent', tips);
    for (const z of [-1, 1]) {
      p.rod('paint', [1.55, 1.72, z * 0.56], [1.5, wy(2.75) - 0.06, z * 2.75], 0.045);
    }
    // Tailplane, fin with the owner's rudder, dorsal fillet.
    p.add(
      'paint',
      loftWing([
        { z: -1.8, le: -3.15, chord: 0.85, y: 2.62, t: 0.09 },
        { z: -0.3, le: -2.9, chord: 1.2, y: 2.62, t: 0.09 },
        { z: 0.3, le: -2.9, chord: 1.2, y: 2.62, t: 0.09 },
        { z: 1.8, le: -3.15, chord: 0.85, y: 2.62, t: 0.09 },
      ])[0],
    );
    const [fin, rudder] = loftWing(
      [
        { z: -0.1, le: -2.7, chord: 1.5, y: 0, t: 0.1 },
        { z: 1.0, le: -3.4, chord: 0.95, y: 0, t: 0.1 },
        { z: 1.45, le: -3.72, chord: 0.66, y: 0, t: 0.1 },
      ],
      2,
      (u) => (u > 0.6 ? 1 : 0),
    ).map((g) => g.rotateX(-Math.PI / 2).translate(0, 2.68, 0));
    p.add('paint', fin).add('accent', rudder);
    p.add('paint', plate([[-1.5, 2.86], [-2.78, 3.1], [-2.78, 2.74]], 0.05));
    // Spinner (the owner's colour) and the cowling's air inlets.
    const spinner = new THREE.LatheGeometry([[0.165, 0], [0.155, 0.08], [0.12, 0.17], [0.06, 0.24], [0, 0.27]].map(([r, y]) => new THREE.Vector2(r, y)), 12);
    p.add('accent', spinner.rotateZ(-Math.PI / 2), 3.96, 2.25, 0);
    for (const z of [-0.25, 0.25]) {
      p.add('dark', new THREE.BoxGeometry(0.04, 0.12, 0.18), 3.93, 2.38, z);
    }
    // Two long floats (pointed bows, a step under the wing) on struts, spreader bars between, water rudders.
    const step = 0.58;
    const lines: HullLines = {
      xStern: -2.95,
      xBow: 4.25,
      stations: 20,
      sectionPoints: 9,
      fullness: 0.75,
      halfBeam: (t) => 0.38 * (t > 0.7 ? 0.05 + 0.95 * Math.sqrt(Math.max(0, 1 - ((t - 0.7) / 0.3) ** 2)) : t < 0.35 ? 0.2 + 0.8 * Math.pow(t / 0.35, 0.6) : 1),
      deckY: (t) => (t > 0.8 ? 0.74 - 0.2 * ((t - 0.8) / 0.2) ** 2 : t < 0.25 ? 0.62 + 0.12 * (t / 0.25) : 0.74),
      bottomY: (t) => (t >= step ? 0.4 * ((t - step) / (1 - step)) ** 2.4 : 0.07 + 0.38 * ((step - t) / step) ** 1.5),
    };
    for (const z of [-1.2, 1.2]) {
      const hull = loftHull(lines, 0, 1);
      p.add('float', hull.shell, 0, 0, z).add('float', deckGeometry(hull.rings, () => false, 0), 0, 0, z);
      p.rod('metal', [2.75, 0.74, z], [2.85, 1.68, z * 0.375], 0.035);
      p.rod('metal', [2.05, 0.74, z], [2.82, 1.66, z * 0.375], 0.03);
      p.rod('metal', [0.45, 0.74, z], [0.6, 1.58, z * 0.375], 0.035);
      p.rod('metal', [1.25, 0.74, z], [0.62, 1.58, z * 0.375], 0.03);
      p.add('dark', new THREE.BoxGeometry(0.3, 0.28, 0.02), -3.05, 0.5, z);
    }
    p.rod('metal', [2.4, 0.8, -1.2], [2.4, 0.8, 1.2], 0.03);
    p.rod('metal', [0.85, 0.8, -1.2], [0.85, 0.8, 1.2], 0.03);
    // Per boat: the propeller (three blades, a disc at power).
    this.propAt.copy(vec(3.99, 2.25, 0));
    this.bladeGeo = this.res.geo(propBlade(0.14, 1.03, 0.17, 0.035, 0.3).scale(M, M, M));
    this.blades = 3;
    this.discGeo = this.res.geo(new THREE.CircleGeometry(1.03 * M, 32).rotateY(Math.PI / 2));
  }

  /** Paraglider / paramotor: the pilot in a pod harness (on its float) or on the motor's seat, the cell wing overhead on its lines. */
  private wing(p: Parts, motor: boolean): void {
    const S = spanM(motor ? 'paramotor' : 'paraglider');
    const R = (0.45 * S) / Math.sin(0.87);
    const shape: CanopyShape = { R, phi: 0.87, H: R + 0.5, c0: 0.245 * S, cells: CANOPY_CELLS };
    let pivot: Vec;
    if (!motor) {
      // Pod harness: the airbag (it floats) under the seat, the cocoon round the legs, the pilot reclined.
      p.add('float', new THREE.SphereGeometry(1, 16, 10).scale(0.54, 0.25, 0.3), -0.1, 0.26, 0);
      const [pod, cover] = loftBody(
        [
          { x: -0.64, lo: 0.44, hi: 0.6, w: 0.06 },
          { x: -0.48, lo: 0.32, hi: 0.86, w: 0.24 },
          { x: -0.15, lo: 0.3, hi: 0.74, w: 0.27, n: 2.3 },
          { x: 0.3, lo: 0.36, hi: 0.68, w: 0.24, n: 2.3 },
          { x: 0.78, lo: 0.42, hi: 0.66, w: 0.19 },
          { x: 1.08, lo: 0.47, hi: 0.63, w: 0.12 },
          { x: 1.18, lo: 0.54, hi: 0.56, w: 0.02 },
        ],
        16,
        2,
        (x, _y, _z, angle) => (x > 0.05 && angle < Math.PI * 0.42 ? 1 : 0),
      );
      p.add('harness', pod).add('accent', cover);
      figure(p, [-0.2, 0.66, 0], [-0.4, 1.16, 0], 'suit', 'paint');
      for (const z of [-1, 1]) {
        p.rod('suit', [-0.38, 1.1, z * 0.2], [-0.3, 0.96, z * 0.31], 0.05);
        p.rod('suit', [-0.3, 0.96, z * 0.31], [-0.18, 1.24, z * 0.33], 0.045);
        p.add('skin', new THREE.SphereGeometry(0.045, 8, 6), -0.18, 1.26, z * 0.33);
        p.rod('dark', [-0.2, 0.7, z * 0.22], [-0.18, 0.95, z * 0.2], 0.02);
      }
      pivot = [-0.18, 0.95, 0];
      this.carabiners.push(vec(-0.18, 0.95, -0.2), vec(-0.18, 0.95, 0.2));
      this.hands.push(vec(-0.18, 1.27, -0.33), vec(-0.18, 1.27, 0.33));
    } else {
      // The pilot on the seat, legs forward; the motor on the frame behind, the propeller in a round cage; floats under it all.
      p.add('harness', new THREE.BoxGeometry(0.5, 0.12, 0.46), 0.02, 0.6, 0);
      p.add('harness', new THREE.BoxGeometry(0.12, 0.62, 0.44), -0.22, 0.95, 0, 0, 0, -0.12);
      figure(p, [-0.04, 0.7, 0], [-0.12, 1.24, 0], 'suit', 'paint');
      for (const z of [-1, 1]) {
        p.rod('suit', [0, 0.68, z * 0.12], [0.44, 0.66, z * 0.13], 0.075);
        p.rod('suit', [0.44, 0.66, z * 0.13], [0.55, 0.3, z * 0.13], 0.06);
        p.rod('suit', [-0.11, 1.18, z * 0.2], [0.0, 1.02, z * 0.3], 0.05);
        p.rod('suit', [0.0, 1.02, z * 0.3], [-0.04, 1.28, z * 0.36], 0.045);
        p.add('skin', new THREE.SphereGeometry(0.045, 8, 6), -0.04, 1.3, z * 0.36);
        // Floats, on struts to the seat frame.
        p.add('float', loftBody([{ x: 1.05, lo: 0.13, hi: 0.17, w: 0.02 }, { x: 0.85, lo: 0.01, hi: 0.3, w: 0.14 }, { x: -0.6, lo: 0, hi: 0.3, w: 0.15 }, { x: -0.95, lo: 0.1, hi: 0.24, w: 0.05 }], 12)[0], 0, 0, z * 0.42);
        p.rod('metal', [0.3, 0.29, z * 0.42], [0.05, 0.56, z * 0.2], 0.02);
        p.rod('metal', [-0.5, 0.29, z * 0.42], [-0.3, 0.6, z * 0.2], 0.02);
        // The swing arm the riser hangs from.
        p.rod('metal', [-0.3, 1.0, z * 0.24], [-0.15, 1.16, z * 0.3], 0.018);
      }
      p.add('dark', new THREE.BoxGeometry(0.32, 0.3, 0.26), -0.45, 0.98, 0);
      p.add('metal', new THREE.CylinderGeometry(0.08, 0.08, 0.14, 10), -0.45, 1.19, 0);
      p.add('paint', new THREE.BoxGeometry(0.24, 0.22, 0.36), -0.4, 0.62, 0);
      p.add('metal', new THREE.TorusGeometry(0.72, 0.016, 6, 40).rotateY(Math.PI / 2), -0.66, 0.98, 0);
      for (let k = 0; k < 8; k++) {
        const a = (k / 8) * TAU + 0.2;
        p.rod('metal', [-0.4, 0.98 + Math.sin(a) * 0.14, Math.cos(a) * 0.14], [-0.63, 0.98 + Math.sin(a) * 0.72, Math.cos(a) * 0.72], 0.01, 0.01, 4);
      }
      pivot = [-0.15, 1.16, 0];
      this.carabiners.push(vec(-0.15, 1.16, -0.3), vec(-0.15, 1.16, 0.3));
      this.hands.push(vec(-0.04, 1.31, -0.36), vec(-0.04, 1.31, 0.36));
      this.propAt.copy(vec(-0.68, 0.98, 0));
      this.bladeGeo = this.res.geo(propBlade(0.07, 0.65, 0.1, 0.022, 0.25).scale(M, M, M));
      this.blades = 2;
      this.discGeo = this.res.geo(new THREE.CircleGeometry(0.65 * M, 24).rotateY(Math.PI / 2));
    }
    this.pivot.copy(vec(...pivot));
    // Lying, the deflated wing's trailing edge rests on the ground (see the driver's squash).
    this.lyingY = (0.7 * shape.c0 * 0.12 + 0.06) * M;
    this.canopyGeo = this.res.geo(canopyGeometry(shape));
    for (const side of [-1, 1]) {
      for (const u of ROWS) {
        for (const s of ROW_SPAN) {
          this.attach.push(canopyPoint(shape, side * s, u, underside(u), new THREE.Vector3()).multiplyScalar(M));
        }
      }
      for (const s of BRAKE_SPAN) {
        this.attach.push(canopyPoint(shape, side * s, 1, 0, new THREE.Vector3()).multiplyScalar(M));
      }
    }
  }

  /** Hot-air balloon: the open wicker basket with its crew and cylinders, the burner frame on poles; the envelope per boat. */
  private balloon(p: Parts): void {
    p.add('wicker', openBox(1.5, 1.1, 1.2), 0, 0.63, 0);
    for (const z of [-0.42, 0.42]) {
      p.add('leather', new THREE.BoxGeometry(1.5, 0.08, 0.1), 0, 0.04, z);
    }
    for (const z of [-0.6, 0.6]) {
      p.add('leather', new THREE.BoxGeometry(1.58, 0.1, 0.1), 0, 1.2, z);
    }
    for (const x of [-0.75, 0.75]) {
      p.add('leather', new THREE.BoxGeometry(0.1, 0.1, 1.2), x, 1.2, 0);
    }
    for (const [x, z] of [[0.52, 0.38], [-0.52, 0.38], [-0.52, -0.38]]) {
      p.add('tank', new THREE.CylinderGeometry(0.15, 0.15, 0.8, 12), x, 0.48, z);
    }
    figure(p, [0.3, 0.8, -0.28], [0.3, 1.46, -0.28], 'suit', 'dark');
    figure(p, [-0.28, 0.78, 0.16], [-0.28, 1.4, 0.16], 'jacket', null);
    for (const x of [-1, 1]) {
      for (const z of [-1, 1]) {
        p.rod('dark', [x * 0.7, 1.22, z * 0.55], [x * 0.35, 2.45, z * 0.35], 0.028);
      }
    }
    for (const [a, b] of [[[-0.35, -0.35], [0.35, -0.35]], [[0.35, -0.35], [0.35, 0.35]], [[0.35, 0.35], [-0.35, 0.35]], [[-0.35, 0.35], [-0.35, -0.35]]]) {
      p.rod('metal', [a[0], 2.45, a[1]], [b[0], 2.45, b[1]], 0.025);
    }
    for (const x of [-0.14, 0.14]) {
      p.add('metal', new THREE.CylinderGeometry(0.12, 0.11, 0.3, 12), x, 2.62, 0);
    }
    this.flameAt.copy(vec(0, 2.78, 0));
    this.envelopeGeo = this.res.geo(envelopeGeometry());
    const lathe = (pts: readonly (readonly [number, number])[]) =>
      this.res.geo(new THREE.LatheGeometry(pts.map(([r, y]) => new THREE.Vector2(r * M, y * M)), 10));
    this.flameGeo = lathe([[0.05, 0], [0.2, 0.4], [0.27, 1.0], [0.2, 1.7], [0, 2.4]]);
    this.coreGeo = lathe([[0.03, 0], [0.1, 0.3], [0.12, 0.7], [0, 1.3]]);
  }

  /** The flying wires from the burner frame's corners up to the envelope's load ring. */
  private flyingCables(): THREE.LineSegments {
    const pos: number[] = [];
    for (let k = 0; k < 4; k++) {
      const a = (k / 4) * TAU + Math.PI / 4;
      for (const off of [-0.3, 0.3]) {
        pos.push(Math.cos(a) * 0.49, 2.45, Math.sin(a) * 0.49, Math.cos(a + off) * 1.9, MOUTH_Y, Math.sin(a + off) * 1.9);
      }
    }
    const geo = this.res.geo(new THREE.BufferGeometry().setAttribute('position', new THREE.Float32BufferAttribute(pos.map((v) => v * M), 3)));
    const lines = new THREE.LineSegments(geo, this.res.mat(new THREE.LineBasicMaterial({ color: 0x2c3036 })));
    lines.userData['noShadow'] = true;
    return lines;
  }

  create(boatId: string, highlighted: boolean): BoatVisual {
    const kind = this.kind;
    const labelY = kind === 'balloon' ? 3.9 : kind === 'paraglider' || kind === 'paramotor' ? 1.6 : 1.0;
    const visual = new BoatVisual(kind, (highlighted ? this.hullGlow : this.hull).clone(), highlighted, labelY, 1);
    visual.driver = new AircraftDriver(this, visual, boatId);
    return visual;
  }

  /** Builds the per-boat moving parts of one craft into its rig (used by the driver). */
  build(visual: BoatVisual, boatId: string, d: AircraftDriver): void {
    const rig = visual.rig;
    if (this.accentGeo) {
      const owner = this.res.styleOwned(identityMaterial(boatId), 0.6);
      d.owned.push(owner);
      rig.add(new THREE.Mesh(this.accentGeo, owner));
    }
    // Spinning fast, the blades read as a blurred disc (each boat its own: the opacity follows its power).
    let discMat: THREE.MeshBasicMaterial | null = null;
    const disc = (geo: THREE.BufferGeometry, at: THREE.Vector3) => {
      if (!discMat) {
        discMat = this.discMat.clone();
        d.owned.push(discMat);
      }
      const m = mesh(geo, discMat, at);
      m.userData['noShadow'] = true;
      m.visible = false;
      rig.add(m);
      return m;
    };
    switch (this.kind) {
      case 'helicopter': {
        const rotor = new THREE.Group();
        rotor.position.copy(this.rotorAt);
        for (let i = 0; i < this.blades; i++) {
          const blade = new THREE.Mesh(this.bladeGeo!, this.rotorMat);
          blade.rotation.y = (i * TAU) / this.blades;
          rotor.add(blade);
          d.blades.push(blade);
        }
        rotor.add(new THREE.Mesh(this.hubGeo!, this.metalMat));
        rig.add(rotor);
        d.rotor = rotor;
        d.disc = disc(this.discGeo!, this.rotorAt);
        const tail = new THREE.Group();
        tail.position.copy(this.tailAt);
        tail.add(new THREE.Mesh(this.tailBladeGeo!, this.rotorMat));
        rig.add(tail);
        d.tailRotor = tail;
        d.tailDisc = disc(this.tailDiscGeo!, this.tailAt);
        break;
      }
      case 'floatplane':
      case 'paramotor':
      case 'paraglider': {
        if (this.bladeGeo) {
          const prop = new THREE.Group();
          prop.position.copy(this.propAt);
          for (let i = 0; i < this.blades; i++) {
            const blade = new THREE.Mesh(this.bladeGeo, this.rotorMat);
            blade.rotation.x = (i * TAU) / this.blades;
            prop.add(blade);
          }
          rig.add(prop);
          d.prop = prop;
          d.disc = disc(this.discGeo!, _v.copy(this.propAt).setX(this.propAt.x + 0.01 * M));
        }
        if (this.canopyGeo) {
          const key = 'canopy-' + Math.round(hueFromId(boatId));
          const tex = this.res.sharedTexture(key, () => canopyTexture(boatId));
          d.sharedKey = key;
          // Ripstop is translucent: lit from above, the underside still glows with the wing's colours.
          const cloth = this.res.styleOwned(
            new THREE.MeshStandardMaterial({ map: tex, emissive: new THREE.Color('#ffffff'), emissiveMap: tex, emissiveIntensity: 0.28, roughness: 0.7, side: THREE.DoubleSide }),
            0.3,
          );
          d.owned.push(cloth);
          const canopy = new THREE.Group();
          canopy.position.copy(this.pivot);
          canopy.add(new THREE.Mesh(this.canopyGeo, cloth));
          rig.add(canopy);
          d.canopy = canopy;
          // The lines: risers, cascades and the brakes, redrawn as the wing comes up.
          const lineGeo = new THREE.BufferGeometry();
          lineGeo.setAttribute('position', new THREE.BufferAttribute(new Float32Array(LINE_SEGMENTS * 2 * 3), 3).setUsage(THREE.DynamicDrawUsage));
          const lineMat = new THREE.LineBasicMaterial({ color: 0x9aa2aa, transparent: true, opacity: 0.5 });
          d.owned.push(lineGeo, lineMat);
          const lines = new THREE.LineSegments(lineGeo, lineMat);
          lines.userData['noShadow'] = true;
          lines.frustumCulled = false;
          rig.add(lines);
          d.lines = lineGeo;
        }
        break;
      }
      case 'balloon': {
        const key = 'balloon-' + Math.round(hueFromId(boatId));
        const tex = this.res.sharedTexture(key, () => balloonTexture(boatId));
        d.sharedKey = key;
        const cloth = this.res.styleOwned(new THREE.MeshStandardMaterial({ map: tex, roughness: 0.75, side: THREE.DoubleSide }), 0.3);
        d.owned.push(cloth);
        rig.add(new THREE.Mesh(this.envelopeGeo!, cloth), this.cables!.clone());
        const flame = mesh(this.flameGeo!, this.flameMat, this.flameAt);
        const core = new THREE.Mesh(this.coreGeo!, this.coreMat);
        core.userData['noShadow'] = true;
        flame.add(core);
        flame.userData['noShadow'] = true;
        flame.visible = false;
        rig.add(flame);
        d.flame = flame;
        break;
      }
    }
    // A ring of ripples on the water round a craft sitting on it (its own geometry, moved every frame).
    const rippleGeo = new THREE.BufferGeometry();
    rippleGeo.setAttribute('position', new THREE.BufferAttribute(new Float32Array(RIPPLE_SEGMENTS * 2 * 3), 3).setUsage(THREE.DynamicDrawUsage));
    const rippleMat = new THREE.LineBasicMaterial({ color: 0xeef8ff, transparent: true, opacity: 0 });
    d.owned.push(rippleGeo, rippleMat);
    const ripple = new THREE.LineSegments(rippleGeo, rippleMat);
    ripple.userData['noShadow'] = true;
    ripple.frustumCulled = false;
    ripple.visible = false;
    visual.group.add(ripple);
    d.ripple = ripple;
    d.rippleMat = rippleMat;
    d.rippleRadius = Math.max(0.3, 0.45 * (VESSELS[this.kind].span ?? VESSELS[this.kind].beam));
  }

  /** One boat less holds the design `key` (envelope or canopy). */
  releaseTexture(key: string): void {
    this.res.releaseShared(key);
  }
}

function put(arr: Float32Array, o: number, a: THREE.Vector3, b: THREE.Vector3): number {
  arr[o] = a.x;
  arr[o + 1] = a.y;
  arr[o + 2] = a.z;
  arr[o + 3] = b.x;
  arr[o + 4] = b.y;
  arr[o + 5] = b.z;
  return o + 6;
}

/** One aircraft's moving parts: rotor and propeller, the wing coming up, the burner, ripples on the water. */
export class AircraftDriver implements VesselDriver {
  rotor: THREE.Group | null = null;
  readonly blades: THREE.Mesh[] = [];
  tailRotor: THREE.Group | null = null;
  prop: THREE.Group | null = null;
  disc: THREE.Mesh | null = null;
  tailDisc: THREE.Mesh | null = null;
  canopy: THREE.Group | null = null;
  lines: THREE.BufferGeometry | null = null;
  flame: THREE.Mesh | null = null;
  ripple: THREE.LineSegments | null = null;
  rippleMat: THREE.LineBasicMaterial | null = null;
  rippleRadius = 1;
  sharedKey: string | null = null;
  readonly owned: { dispose(): void }[] = [];
  private spin = 0;
  private propSpin = 0;
  private ripplePhase = 0;
  /** Smoothed wing inflation (0 lying behind .. 1 overhead). */
  private wingUp = 0;
  /** The lines' ends on the canopy this frame, and scratch points (no allocation per frame). */
  private readonly ends: THREE.Vector3[];
  private readonly top = new THREE.Vector3();
  private readonly node = new THREE.Vector3();
  private readonly mid = new THREE.Vector3();

  constructor(
    private readonly kit: AircraftKit,
    private readonly visual: BoatVisual,
    boatId: string,
  ) {
    this.ends = kit.attach.map(() => new THREE.Vector3());
    kit.build(visual, boatId, this);
  }

  update(p: RigParams): void {
    const dt = Number.isFinite(p.dt) ? Math.max(0, Math.min(0.1, p.dt)) : 0;
    const t = Number.isFinite(p.t) ? p.t : 0;
    const power = p.sunk ? 0 : Math.max(0, Math.min(1, Number.isFinite(p.airPower) ? p.airPower : 0));
    this.spin = (this.spin + ROTOR_SPIN * power * dt) % TAU;
    this.propSpin = (this.propSpin + PROP_SPIN * power * dt) % TAU;
    if (this.rotor) {
      this.rotor.rotation.y = this.spin;
      // At rest the blades droop under their own weight; spun up they straighten and cone up a little.
      const lift = Math.min(1, power * 1.5);
      for (let i = 0; i < this.blades.length; i++) {
        this.blades[i].scale.y = 1 - 0.85 * lift;
        this.blades[i].rotation.z = 0.03 * lift;
      }
    }
    if (this.tailRotor) {
      this.tailRotor.rotation.z = this.spin * 2.4;
    }
    if (this.prop) {
      this.prop.rotation.x = this.propSpin;
    }
    if (this.disc) {
      (this.disc.material as THREE.MeshBasicMaterial).opacity = 0.16 * Math.max(0, (power - 0.5) / 0.5);
      this.disc.visible = power > 0.5;
    }
    if (this.tailDisc) {
      this.tailDisc.visible = power > 0.5;
    }
    if (this.canopy && this.lines) {
      const target = p.sunk ? 0 : p.airFlying ? 1 : Math.max(0, Math.min(1, Number.isFinite(p.airWing) ? p.airWing : 0));
      this.wingUp += (target - this.wingUp) * Math.min(1, dt * 4);
      const up = this.wingUp;
      // Down, the deflated wing lies in an arc behind the pilot; it fills and swings up overhead.
      const c = this.canopy;
      c.rotation.z = (1 - up) * (Math.PI / 2);
      c.scale.x = 0.12 + 0.88 * Math.min(1, up / 0.45);
      c.position.y = this.kit.lyingY + (this.kit.pivot.y - this.kit.lyingY) * up;
      c.rotation.x = Number.isFinite(p.heelRad) ? -p.heelRad * 0.3 : 0;
      this.updateLines();
    }
    if (this.flame) {
      this.flame.visible = power > 0.1;
      const flicker = 0.85 + 0.15 * Math.sin(t * 31) * Math.sin(t * 17);
      this.flame.scale.set(1, (0.6 + 0.7 * power) * flicker, 1);
    }
    this.updateRipple(p, dt);
  }

  /** Risers from the carabiners, the cascades of main and upper lines to the A, B and C rows, the brakes to the trailing edge. */
  private updateLines(): void {
    const kit = this.kit;
    const canopy = this.canopy!;
    canopy.updateMatrix();
    const ends = this.ends;
    for (let i = 0; i < ends.length; i++) {
      ends[i].copy(kit.attach[i]).applyMatrix4(canopy.matrix);
    }
    const attr = this.lines!.getAttribute('position') as THREE.BufferAttribute;
    const arr = attr.array as Float32Array;
    let o = 0;
    for (let side = 0; side < 2; side++) {
      const base = side * PER_SIDE;
      const carabiner = kit.carabiners[side];
      for (let r = 0; r < ROWS.length; r++) {
        const row = base + r * ROW_SPAN.length;
        this.mid.set(0, 0, 0);
        for (let k = 0; k < ROW_SPAN.length; k++) {
          this.mid.add(ends[row + k]);
        }
        this.mid.multiplyScalar(1 / ROW_SPAN.length);
        this.top.copy(this.mid).sub(carabiner).setLength(RISER * M).add(carabiner);
        o = put(arr, o, carabiner, this.top);
        for (let k = 0; k < ROW_SPAN.length; k += 2) {
          const a = ends[row + k];
          const b = ends[row + k + 1];
          this.node.copy(a).add(b).multiplyScalar(0.5).sub(this.top).multiplyScalar(0.55).add(this.top);
          o = put(arr, o, this.top, this.node);
          o = put(arr, o, this.node, a);
          o = put(arr, o, this.node, b);
        }
      }
      const hand = kit.hands[side];
      const brakes = base + ROWS.length * ROW_SPAN.length;
      this.mid.set(0, 0, 0);
      for (let k = 0; k < BRAKE_SPAN.length; k++) {
        this.mid.add(ends[brakes + k]);
      }
      this.mid.multiplyScalar(1 / BRAKE_SPAN.length);
      this.node.copy(this.mid).sub(hand).multiplyScalar(0.6).add(hand);
      o = put(arr, o, hand, this.node);
      for (let k = 0; k < BRAKE_SPAN.length; k++) {
        o = put(arr, o, this.node, ends[brakes + k]);
      }
    }
    attr.needsUpdate = true;
  }

  private updateRipple(p: RigParams, dt: number): void {
    const ripple = this.ripple;
    const mat = this.rippleMat;
    if (!ripple || !mat) {
      return;
    }
    const show = p.airAfloat && !p.sunk;
    ripple.visible = show;
    if (!show) {
      return;
    }
    // The group is in world units (the body carries the model scale): one ring spreading out and fading.
    this.ripplePhase = (this.ripplePhase + dt * (0.45 + 0.6 * Math.min(1, p.airPower))) % 1;
    const r = this.rippleRadius * (1 + 0.8 * this.ripplePhase);
    mat.opacity = 0.45 * (1 - this.ripplePhase);
    const attr = ripple.geometry.getAttribute('position') as THREE.BufferAttribute;
    const arr = attr.array as Float32Array;
    for (let i = 0; i < RIPPLE_SEGMENTS; i++) {
      const a0 = (i / RIPPLE_SEGMENTS) * TAU;
      const a1 = ((i + 1) / RIPPLE_SEGMENTS) * TAU;
      arr[i * 6] = Math.cos(a0) * r;
      arr[i * 6 + 1] = 0.02;
      arr[i * 6 + 2] = Math.sin(a0) * r;
      arr[i * 6 + 3] = Math.cos(a1) * r;
      arr[i * 6 + 4] = 0.02;
      arr[i * 6 + 5] = Math.sin(a1) * r;
    }
    attr.needsUpdate = true;
  }

  dispose(): void {
    for (const o of this.owned) {
      o.dispose();
    }
    this.owned.length = 0;
    if (this.sharedKey) {
      this.kit.releaseTexture(this.sharedKey);
      this.sharedKey = null;
    }
    this.visual.rig.clear();
  }
}
