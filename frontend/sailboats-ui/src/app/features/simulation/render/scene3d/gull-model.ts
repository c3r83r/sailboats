import * as THREE from 'three';

// A low-poly gull for instancing (56 triangles): a diamond-section body with a
// yellow bill and a square white tail, and two-part wings - the arm hinged at
// the shoulder, the hand at the wrist - that the vertex shader folds per
// instance, so flapping costs no geometry rebuild and no draw call.
// Model axes: +x forward, +y up, +z the right wing; wingspan 1 model unit.

/** Wings' plane above the body's axis (model units): a gull's wings sit high on its back. */
const WING_Y = 0.02;
/** The arm hinges at |z| = SHOULDER (inside the body), the hand at the wrist. */
const SHOULDER = 0.035;
const WRIST = 0.23;
/** Glide pose (rad): arm raised, hand drooping - the shallow "M" of a gliding gull seen head-on. */
const GLIDE_ARM = 0.2;
const GLIDE_HAND = -0.38;
/** Wingbeat amplitudes (rad), and how far the hand trails the arm (rad of the beat): the tip whips. */
const FLAP_ARM = 0.55;
const FLAP_HAND = 0.4;
const HAND_LAG = 0.9;

/** Adult herring gull: white body and underwing, pale grey back and upper wing, black tips, yellow bill. */
const WHITE = new THREE.Color('#f2f3f0');
const MANTLE = new THREE.Color('#a9b4bd');
const TIP = new THREE.Color('#1f2225');
const BILL = new THREE.Color('#e8c03c');
/**
 * A juvenile's (first-winter) mottled brown, linear RGB: the shader blends the
 * adult's colours toward it by the instance's plumage, keeping them a little
 * lighter where the adult is white.
 */
const JUVENILE = [0.36, 0.28, 0.2] as const;

/** Vertex roles in `aWing`: body, arm (shoulder to wrist), hand (wrist to tip). */
const BODY = 0;
const ARM = 1;
const HAND = 2;

type V3 = readonly [number, number, number];

/**
 * The gull's geometry: non-indexed (flat shaded), with per-vertex colours and
 * `aWing` (0 body, 1 arm, 2 hand). The wings have separate top (grey) and
 * bottom (white) faces, so seen from below the gull shows its white underwing.
 */
export function buildGullGeometry(): THREE.BufferGeometry {
  const pos: number[] = [];
  const col: number[] = [];
  const wing: number[] = [];
  const tri = (a: V3, b: V3, c: V3, color: THREE.Color, part: number, toward: V3) => {
    // Wind each face so its normal points `toward` (front faces outward).
    const ux = b[0] - a[0];
    const uy = b[1] - a[1];
    const uz = b[2] - a[2];
    const vx = c[0] - a[0];
    const vy = c[1] - a[1];
    const vz = c[2] - a[2];
    const nx = uy * vz - uz * vy;
    const ny = uz * vx - ux * vz;
    const nz = ux * vy - uy * vx;
    const flip = nx * toward[0] + ny * toward[1] + nz * toward[2] < 0;
    for (const p of flip ? [a, c, b] : [a, b, c]) {
      pos.push(p[0], p[1], p[2]);
      col.push(color.r, color.g, color.b);
      wing.push(part);
    }
  };
  const outward = (...ps: V3[]): V3 => {
    // From the body's axis to the face's centre.
    const cx = ps.reduce((s, p) => s + p[0], 0) / ps.length;
    const cy = ps.reduce((s, p) => s + p[1], 0) / ps.length;
    const cz = ps.reduce((s, p) => s + p[2], 0) / ps.length;
    return [cx > 0.24 ? 1 : cx < -0.12 ? -1 : 0, cy - 0.006, cz];
  };

  // Body: four diamond rings (top, right, bottom, left) from the face to the rump.
  const ring = (x: number, y: number, hh: number, hw: number): V3[] => [
    [x, y + hh, 0],
    [x, y, hw],
    [x, y - hh, 0],
    [x, y, -hw],
  ];
  const rings = [ring(0.245, 0.012, 0.016, 0.016), ring(0.17, 0.01, 0.036, 0.034), ring(0.03, 0, 0.056, 0.06), ring(-0.12, 0.008, 0.03, 0.036)];
  const billTip: V3 = [0.32, 0.006, 0];
  const rump: V3 = [-0.16, 0.008, 0];
  for (let q = 0; q < 4; q++) {
    const q1 = (q + 1) % 4;
    const face = rings[0];
    tri(face[q], face[q1], billTip, BILL, BODY, outward(face[q], face[q1], billTip));
    for (let r = 0; r < 3; r++) {
      const a = rings[r];
      const b = rings[r + 1];
      // The back between the wings is grey (the mantle); head, flanks and belly white.
      const color = r > 0 && (q === 0 || q === 3) ? MANTLE : WHITE;
      tri(a[q], a[q1], b[q1], color, BODY, outward(a[q], a[q1], b[q1], b[q]));
      tri(a[q], b[q1], b[q], color, BODY, outward(a[q], a[q1], b[q1], b[q]));
    }
    const rear = rings[3];
    tri(rear[q], rear[q1], rump, WHITE, BODY, outward(rear[q], rear[q1], rump));
  }
  // Tail: a flat, square white fan.
  const tail: V3[] = [
    [-0.12, 0.012, -0.036],
    [-0.12, 0.012, 0.036],
    [-0.26, 0.014, 0.055],
    [-0.26, 0.014, -0.055],
  ];
  for (const up of [1, -1]) {
    tri(tail[0], tail[1], tail[2], WHITE, BODY, [0, up, 0]);
    tri(tail[0], tail[2], tail[3], WHITE, BODY, [0, up, 0]);
  }

  // Wings: a broad arm, a swept-back hand, black tips; grey on top, white below.
  for (const side of [1, -1]) {
    const p = (x: number, z: number): V3 => [x, WING_Y, z * side];
    const shoulderLe = p(0.07, SHOULDER);
    const shoulderTe = p(-0.085, SHOULDER);
    const wristLe = p(0.085, WRIST);
    const wristTe = p(-0.045, WRIST);
    const blackLe = p(0.02, 0.39);
    const blackTe = p(-0.062, 0.37);
    const tip = p(-0.1, 0.5);
    for (const up of [1, -1]) {
      const n: V3 = [0, up, 0];
      const plain = up > 0 ? MANTLE : WHITE;
      tri(shoulderLe, wristLe, wristTe, plain, ARM, n);
      tri(shoulderLe, wristTe, shoulderTe, plain, ARM, n);
      tri(wristLe, blackLe, blackTe, plain, HAND, n);
      tri(wristLe, blackTe, wristTe, plain, HAND, n);
      tri(blackLe, tip, blackTe, TIP, HAND, n);
    }
  }

  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  geo.setAttribute('color', new THREE.Float32BufferAttribute(col, 3));
  geo.setAttribute('aWing', new THREE.Float32BufferAttribute(wing, 1));
  geo.computeVertexNormals();
  return geo;
}

/**
 * Flat-shaded standard material (lit like the rest of the scene, fogged) whose
 * vertex shader folds the wings by the per-instance `aGull` attribute
 * (wingbeat phase in rad, flap 0..1, plumage 0 adult .. 1 juvenile). Flat
 * shading takes the normals from the folded triangles themselves, so a
 * beating wing catches the light correctly at no extra cost.
 */
export function makeGullMaterial(): THREE.MeshStandardMaterial {
  const mat = new THREE.MeshStandardMaterial({
    vertexColors: true,
    roughness: 0.85,
    metalness: 0,
    flatShading: true,
    // A soft white fill (its strength set per frame by the daylight): the
    // underwing, lit only by the dark ground half of the sky light, would
    // otherwise turn navy against the sky instead of gull-white.
    emissive: new THREE.Color('#ffffff'),
    emissiveIntensity: 0,
  });
  mat.onBeforeCompile = (shader) => patchGullShader(shader);
  mat.customProgramCacheKey = () => 'sailboats-gull';
  return mat;
}

const glsl = (v: number) => v.toFixed(4);

/** Adds the wing fold and the juvenile plumage to a standard material's vertex shader. */
export function patchGullShader(shader: { vertexShader: string }): void {
  shader.vertexShader = shader.vertexShader
    .replace(
      '#include <common>',
      `#include <common>
attribute vec3 aGull;
attribute float aWing;
vec2 gullTurn(vec2 v, float a) {
  float c = cos(a);
  float s = sin(a);
  return vec2(v.x * c - v.y * s, v.x * s + v.y * c);
}`,
    )
    .replace(
      '#include <color_vertex>',
      `#include <color_vertex>
vColor.rgb = mix(vColor.rgb, vec3(${JUVENILE.map(glsl).join(', ')}) * (0.6 + 0.6 * dot(vColor.rgb, vec3(0.3333))), aGull.z);`,
    )
    .replace(
      '#include <begin_vertex>',
      `#include <begin_vertex>
float gullSide = transformed.z < 0.0 ? -1.0 : 1.0;
float gullArm = -gullSide * step(0.5, aWing) * (${glsl(GLIDE_ARM)} + aGull.y * ${glsl(FLAP_ARM)} * sin(aGull.x));
float gullHand = -gullSide * step(1.5, aWing) * (${glsl(GLIDE_HAND)} + aGull.y * ${glsl(FLAP_HAND)} * sin(aGull.x - ${glsl(HAND_LAG)}));
vec2 gullWrist = vec2(${glsl(WING_Y)}, gullSide * ${glsl(WRIST)});
vec2 gullShoulder = vec2(${glsl(WING_Y)}, gullSide * ${glsl(SHOULDER)});
vec2 gullYz = gullWrist + gullTurn(transformed.yz - gullWrist, gullHand);
transformed.yz = gullShoulder + gullTurn(gullYz - gullShoulder, gullArm);`,
    );
}
