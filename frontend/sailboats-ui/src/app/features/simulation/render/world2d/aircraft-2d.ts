// Top-down 2D drawing of the aircraft (sprite frame as in vessels-2d: +x nose,
// +y starboard, SPRITE_UNITS_PER_WORLD_UNIT units per world unit, at the
// catalogue length and span): the helicopter on its floats with the rotor
// turning (a blurred disc at speed), the high-wing floatplane with its
// propeller, the paraglider's wing overhead (lying behind the pilot until it
// is pulled up) and the paramotor's cage, the balloon's striped envelope. In
// the air the craft is drawn lifted toward the sun and a little bigger while
// its shadow stays on the ground, further off the higher it flies
// ({@link airLift2D}). Pure canvas helpers.

import { clamp, deg2rad } from '../../shared/sim-math';
import { AircraftKind, VESSELS } from '../../vessels/vessel-catalog';
import { JumpLift2D, SPRITE_UNITS_PER_WORLD_UNIT, VesselColors } from './vessels-2d';

const SU = SPRITE_UNITS_PER_WORLD_UNIT;
const TAU = Math.PI * 2;
const METRES_PER_UNIT = 5;
/** Screen offset (world units) of an aircraft per world unit of height, and the most it is drawn bigger. */
const AIR_LIFT_PER_UNIT = 0.32;
const AIR_LIFT_MAX_M = 160;
const AIR_SCALE_PER_METRE = 0.004;
const AIR_SCALE_MAX = 1.6;
const FLOAT = '#eef2f5';
const FLOAT_EDGE = 'rgba(40, 52, 64, 0.85)';
const GLASS = '#1c3348';
const ROTOR = 'rgba(28, 32, 38, 0.9)';
const PILOT = '#2b3440';

/** What the aircraft drawer needs for one craft this frame (the caller reuses one object). */
export interface AircraftFrame2D {
  kind: AircraftKind;
  isPlayer: boolean;
  color: VesselColors;
  /** Rotor / engine / burner 0..1, the wing's inflation 0..1, in the air, afloat, wrecked. */
  power: number;
  wing: number;
  flying: boolean;
  afloat: boolean;
  sunk: boolean;
  /** Bank (deg, + = right wing down): the wing seen from above narrows. */
  bank: number;
  /** Seconds (rotor and propeller spin). */
  time: number;
}

export function createAircraftFrame2D(): AircraftFrame2D {
  return {
    kind: 'helicopter',
    isPlayer: false,
    color: { light: '#d8dde2', dark: '#6b7785', edge: '#2a3340', flag: '#d8dde2' },
    power: 0,
    wing: 0,
    flying: false,
    afloat: false,
    sunk: false,
    bank: 0,
    time: 0,
  };
}

/**
 * Top-down look of an aircraft `altitudeM` metres above the ground: drawn
 * displaced toward the sun (`sunX, sunY`: the opposite of where shadows
 * fall) and bigger the higher it is, its shadow left on the ground, smaller
 * and fainter. Writes into and returns `out`.
 */
export function airLift2D(altitudeM: number, sunX: number, sunY: number, out: JumpLift2D): JumpLift2D {
  const h = clamp(Number.isFinite(altitudeM) ? altitudeM : 0, 0, AIR_LIFT_MAX_M);
  const lift = (h / METRES_PER_UNIT) * AIR_LIFT_PER_UNIT;
  const len = Math.hypot(sunX, sunY) || 1;
  out.dx = (sunX / len) * lift;
  out.dy = (sunY / len) * lift;
  out.scale = Math.min(AIR_SCALE_MAX, 1 + AIR_SCALE_PER_METRE * h);
  out.shadowScale = Math.max(0.6, 1 / (1 + 0.006 * h));
  out.shadowAlpha = Math.max(0.12, 0.3 - 0.0012 * h);
  return out;
}

/** Half extents (sprite units) of an aircraft's outline seen from above: along the nose and across. */
export function aircraftExtent2D(kind: AircraftKind): { half: number; halfSpan: number } {
  const spec = VESSELS[kind];
  return { half: (spec.length * SU) / 2, halfSpan: ((spec.span ?? spec.beam) * SU) / 2 };
}

/** Draws one aircraft in its sprite frame (the caller has translated, rotated and scaled the context). */
export function drawAircraft2D(ctx: CanvasRenderingContext2D, f: AircraftFrame2D): void {
  ctx.save();
  if (f.sunk) {
    ctx.globalAlpha *= 0.55;
  }
  switch (f.kind) {
    case 'helicopter':
      drawHelicopter(ctx, f);
      break;
    case 'floatplane':
      drawFloatplane(ctx, f);
      break;
    case 'paraglider':
    case 'paramotor':
      drawWing(ctx, f, f.kind === 'paramotor');
      break;
    case 'balloon':
      drawBalloon(ctx, f);
      break;
  }
  ctx.restore();
}

/** The craft's shadow on the ground, sized to its outline (world-space ellipse in the sprite frame). */
export function drawAircraftShadow2D(ctx: CanvasRenderingContext2D, kind: AircraftKind, alpha: number): void {
  const { half, halfSpan } = aircraftExtent2D(kind);
  const round = kind === 'balloon';
  ctx.beginPath();
  ctx.ellipse(0, 0, round ? halfSpan : Math.max(half, halfSpan * 0.6), round ? halfSpan : Math.max(halfSpan * 0.45, half * 0.35), 0, 0, TAU);
  ctx.fillStyle = `rgba(3, 12, 22, ${clamp(alpha, 0, 1)})`;
  ctx.fill();
}

// ---- helicopter -------------------------------------------------------------

function drawHelicopter(ctx: CanvasRenderingContext2D, f: AircraftFrame2D): void {
  const spec = VESSELS.helicopter;
  const L = spec.length * SU;
  const B = spec.beam * SU;
  const R = ((spec.span ?? 2) * SU) / 2;
  // Floats on their struts.
  for (const side of [-1, 1]) {
    roundedRect(ctx, -L * 0.32, side * B * 0.5 - 2, L * 0.62, 4, 2, FLOAT, FLOAT_EDGE, 0.6);
  }
  // Tail boom tapering aft, the stabiliser across it, the fin, the tail rotor to port (as in 3D).
  ctx.fillStyle = f.color.dark;
  ctx.beginPath();
  ctx.moveTo(-L * 0.08, -1.5);
  ctx.lineTo(-L * 0.5, -0.6);
  ctx.lineTo(-L * 0.5, 0.6);
  ctx.lineTo(-L * 0.08, 1.5);
  ctx.closePath();
  ctx.fill();
  ctx.fillRect(-L * 0.25, -L * 0.104, L * 0.045, L * 0.208);
  ctx.fillStyle = f.color.edge;
  ctx.fillRect(-L * 0.51, -0.5, L * 0.09, 1);
  const tail = f.time * 40 * f.power;
  ctx.strokeStyle = ROTOR;
  ctx.lineWidth = 0.8;
  ctx.beginPath();
  ctx.moveTo(-L * 0.47 + Math.cos(tail) * 3, -1.6);
  ctx.lineTo(-L * 0.47 - Math.cos(tail) * 3, -1.6);
  ctx.stroke();
  // Cabin and canopy.
  ctx.beginPath();
  ctx.ellipse(L * 0.12, 0, L * 0.3, B * 0.42, 0, 0, TAU);
  ctx.fillStyle = f.color.light;
  ctx.fill();
  ctx.lineWidth = 0.8;
  ctx.strokeStyle = f.color.edge;
  ctx.stroke();
  ctx.beginPath();
  ctx.ellipse(L * 0.3, 0, L * 0.12, B * 0.3, 0, 0, TAU);
  ctx.fillStyle = GLASS;
  ctx.fill();
  // Main rotor: two blades turning with the rotor speed; a blurred disc once it is fast.
  const spin = f.time * 22 * f.power;
  if (f.power > 0.55) {
    ctx.beginPath();
    ctx.arc(0, 0, R, 0, TAU);
    ctx.fillStyle = `rgba(30, 36, 44, ${0.1 + 0.08 * f.power})`;
    ctx.fill();
  }
  ctx.strokeStyle = ROTOR;
  ctx.lineWidth = 1.6;
  ctx.beginPath();
  ctx.moveTo(Math.cos(spin) * R, Math.sin(spin) * R);
  ctx.lineTo(-Math.cos(spin) * R, -Math.sin(spin) * R);
  ctx.stroke();
  ctx.beginPath();
  ctx.arc(0, 0, 1.6, 0, TAU);
  ctx.fillStyle = f.color.edge;
  ctx.fill();
}

// ---- floatplane -------------------------------------------------------------

function drawFloatplane(ctx: CanvasRenderingContext2D, f: AircraftFrame2D): void {
  const spec = VESSELS.floatplane;
  const L = spec.length * SU;
  const B = spec.beam * SU;
  const S = ((spec.span ?? 2.2) * SU) / 2;
  // Banking, the wing seen from above narrows a little.
  const across = Math.max(0.7, Math.cos(deg2rad(clamp(f.bank, -60, 60))));
  // Long floats: pointed bows ahead of the spinner, sterns tapering under the tail cone.
  for (const side of [-1, 1]) {
    const y = side * B * 0.55;
    ctx.beginPath();
    ctx.moveTo(L * 0.5, y);
    ctx.quadraticCurveTo(L * 0.36, y - 2.3, L * 0.18, y - 2.3);
    ctx.lineTo(-L * 0.2, y - 2.2);
    ctx.quadraticCurveTo(-L * 0.35, y - 1.6, -L * 0.35, y);
    ctx.quadraticCurveTo(-L * 0.35, y + 1.6, -L * 0.2, y + 2.2);
    ctx.lineTo(L * 0.18, y + 2.3);
    ctx.quadraticCurveTo(L * 0.36, y + 2.3, L * 0.5, y);
    ctx.closePath();
    ctx.fillStyle = FLOAT;
    ctx.fill();
    ctx.lineWidth = 0.6;
    ctx.strokeStyle = FLOAT_EDGE;
    ctx.stroke();
  }
  // Tailplane, fuselage, wing.
  ctx.fillStyle = f.color.light;
  ctx.strokeStyle = f.color.edge;
  ctx.lineWidth = 0.7;
  ctx.beginPath();
  ctx.rect(-L * 0.5, -S * 0.32 * across, L * 0.12, S * 0.64 * across);
  ctx.fill();
  ctx.stroke();
  ctx.beginPath();
  ctx.moveTo(L * 0.5, 0);
  ctx.quadraticCurveTo(L * 0.42, B * 0.36, L * 0.15, B * 0.34);
  ctx.lineTo(-L * 0.46, B * 0.08);
  ctx.lineTo(-L * 0.46, -B * 0.08);
  ctx.lineTo(L * 0.15, -B * 0.34);
  ctx.quadraticCurveTo(L * 0.42, -B * 0.36, L * 0.5, 0);
  ctx.fill();
  ctx.stroke();
  ctx.beginPath();
  ctx.rect(L * 0.02, -S * across, L * 0.2, S * 2 * across);
  ctx.fill();
  ctx.stroke();
  // Identity-coloured wingtips and a cabin window.
  ctx.fillStyle = f.color.flag;
  ctx.fillRect(L * 0.02, -S * across, L * 0.2, 3);
  ctx.fillRect(L * 0.02, S * across - 3, L * 0.2, 3);
  ctx.fillStyle = GLASS;
  ctx.fillRect(L * 0.22, -B * 0.2, L * 0.1, B * 0.4);
  // Propeller: a blade, or a disc when running.
  const spin = f.time * 30 * f.power;
  ctx.strokeStyle = ROTOR;
  ctx.lineWidth = 1.2;
  ctx.beginPath();
  const p = B * 0.42;
  if (f.power > 0.3) {
    ctx.globalAlpha *= 0.5;
    ctx.moveTo(L * 0.52, -p);
    ctx.lineTo(L * 0.52, p);
  } else {
    ctx.moveTo(L * 0.52, -p * Math.cos(spin));
    ctx.lineTo(L * 0.52, p * Math.cos(spin));
  }
  ctx.stroke();
}

// ---- paraglider / paramotor -------------------------------------------------

function drawWing(ctx: CanvasRenderingContext2D, f: AircraftFrame2D, motor: boolean): void {
  const spec = VESSELS[motor ? 'paramotor' : 'paraglider'];
  const S = ((spec.span ?? 2.2) * SU) / 2;
  const chord = S * 0.42;
  const up = clamp(f.flying ? 1 : f.wing, 0, 1);
  // Up, the canopy flies overhead a little ahead; down it lies spread behind the pilot.
  const cx = up * chord * 0.3 - (1 - up) * S * 0.85;
  const curve = chord * (0.25 + 0.55 * up);
  const half = S * Math.max(0.7, Math.cos(deg2rad(clamp(f.bank, -60, 60))));
  if (!f.flying && f.afloat) {
    // In the water: the pilot floats, the wing a sodden heap beside.
    ripple(ctx, 9, f.time);
  }
  // Lines from the pilot's risers to the canopy.
  ctx.strokeStyle = 'rgba(240, 244, 248, 0.55)';
  ctx.lineWidth = 0.4;
  ctx.beginPath();
  for (const t of [-1, -0.5, 0.5, 1]) {
    ctx.moveTo(0, 0);
    ctx.lineTo(cx - curve * (1 - t * t), t * half);
  }
  ctx.stroke();
  if (motor) {
    // The motor's cage and propeller behind the pilot.
    ctx.beginPath();
    ctx.arc(-4.5, 0, 6.5, 0, TAU);
    ctx.strokeStyle = 'rgba(210, 216, 222, 0.9)';
    ctx.lineWidth = 0.9;
    ctx.stroke();
    if (f.power > 0.2) {
      ctx.beginPath();
      ctx.arc(-4.5, 0, 6, 0, TAU);
      ctx.fillStyle = `rgba(40, 46, 54, ${0.12 + 0.15 * f.power})`;
      ctx.fill();
    }
  }
  // The pilot in the harness (with its float pod).
  ctx.beginPath();
  ctx.ellipse(0, 0, 4, 2.6, 0, 0, TAU);
  ctx.fillStyle = FLOAT;
  ctx.fill();
  ctx.beginPath();
  ctx.arc(0.8, 0, 1.8, 0, TAU);
  ctx.fillStyle = PILOT;
  ctx.fill();
  // The canopy: a curved band of cells, the rider's colour.
  ctx.globalAlpha *= 0.55 + 0.45 * up;
  ctx.beginPath();
  ctx.moveTo(cx, -half);
  ctx.quadraticCurveTo(cx - curve * 2, 0, cx, half);
  ctx.lineTo(cx + chord * 0.6, half * 0.96);
  ctx.quadraticCurveTo(cx + chord * 0.6 - curve * 2, 0, cx + chord * 0.6, -half * 0.96);
  ctx.closePath();
  ctx.fillStyle = f.color.light;
  ctx.fill();
  ctx.lineWidth = 0.8;
  ctx.strokeStyle = f.color.edge;
  ctx.stroke();
  ctx.strokeStyle = f.color.dark;
  ctx.lineWidth = 0.5;
  ctx.beginPath();
  for (let k = -3; k <= 3; k++) {
    const t = k / 4;
    const x0 = cx - curve * (1 - t * t);
    ctx.moveTo(x0, t * half);
    ctx.lineTo(x0 + chord * 0.6, t * half * 0.96);
  }
  ctx.stroke();
}

// ---- balloon ----------------------------------------------------------------

function drawBalloon(ctx: CanvasRenderingContext2D, f: AircraftFrame2D): void {
  const R = ((VESSELS.balloon.span ?? 3.4) * SU) / 2;
  if (!f.flying && f.afloat) {
    ripple(ctx, R * 0.35, f.time);
  }
  // The envelope from above: gores alternating the owner's colour and white.
  const gores = 12;
  for (let g = 0; g < gores; g++) {
    ctx.beginPath();
    ctx.moveTo(0, 0);
    ctx.arc(0, 0, R, (g / gores) * TAU, ((g + 1) / gores) * TAU);
    ctx.closePath();
    ctx.fillStyle = g % 2 === 0 ? f.color.light : g % 4 === 1 ? '#f4f1e8' : '#ffd166';
    ctx.fill();
  }
  ctx.beginPath();
  ctx.arc(0, 0, R, 0, TAU);
  ctx.lineWidth = 1;
  ctx.strokeStyle = f.color.edge;
  ctx.stroke();
  // The crown and its vent.
  ctx.beginPath();
  ctx.arc(0, 0, R * 0.18, 0, TAU);
  ctx.fillStyle = f.color.dark;
  ctx.fill();
  if (f.power > 0.3) {
    // The burner roaring under it lights the crown.
    ctx.beginPath();
    ctx.arc(0, 0, R * 0.12, 0, TAU);
    ctx.fillStyle = `rgba(255, 170, 60, ${0.5 * f.power})`;
    ctx.fill();
  }
}

// ---- helpers ----------------------------------------------------------------

function roundedRect(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  w: number,
  h: number,
  r: number,
  fill: string,
  stroke: string,
  lineWidth: number,
): void {
  ctx.beginPath();
  ctx.moveTo(x + r, y);
  ctx.lineTo(x + w - r, y);
  ctx.arc(x + w - r, y + r, r, -Math.PI / 2, Math.PI / 2);
  ctx.lineTo(x + r, y + h);
  ctx.arc(x + r, y + r, r, Math.PI / 2, (3 * Math.PI) / 2);
  ctx.closePath();
  ctx.fillStyle = fill;
  ctx.fill();
  ctx.lineWidth = lineWidth;
  ctx.strokeStyle = stroke;
  ctx.stroke();
}

/** A slow ring on the water round a craft sitting on it. */
function ripple(ctx: CanvasRenderingContext2D, r: number, time: number): void {
  const k = (time * 0.6) % 1;
  ctx.beginPath();
  ctx.arc(0, 0, r * (1 + 0.5 * k), 0, TAU);
  ctx.lineWidth = 0.8;
  ctx.strokeStyle = `rgba(235, 248, 255, ${0.4 * (1 - k)})`;
  ctx.stroke();
}
