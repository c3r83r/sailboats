// The aircraft's landing sites on the 2D map (server: Airfields): the helipad
// (a concrete disc with its white ring and H), the grass field (a mown meadow
// with a target cross for the balloon), the hill launch (a cleared strip down
// the slope and an arrow for the run) and the seaplane slipway (a concrete ramp
// into the water, a jetty, a hangar on the shore). A windsock by each shows
// the wind. Pure canvas helpers; positions in world units through the view.

import { Airfield } from '../../../../store/simulation/simulation.models';
import { deg2rad } from '../../shared/sim-math';
import { WorldView2D } from './world-features-2d';

const TAU = Math.PI * 2;
const CONCRETE = '#9aa1a6';
const CONCRETE_EDGE = 'rgba(40, 46, 52, 0.7)';
const MARKING = '#f6f7f2';
const MEADOW = '#86b45a';
const MEADOW_STRIPE = '#7aa851';
const LAUNCH_MAT = '#c9b88a';
const WOOD = '#8a6a43';
const HANGAR_ROOF = '#9b3b2f';
const SOCK = '#ff7a2f';
/** Below this many pixels per world unit the sites are only dots (zoomed far out). */
const DETAIL_PPU = 6;

/**
 * Draws every landing site on screen; `windDir` (deg, the direction the wind
 * blows toward) sets the windsocks.
 */
export function drawAirfields(ctx: CanvasRenderingContext2D, airfields: readonly Airfield[], v: WorldView2D, windDir: number): void {
  for (const a of airfields) {
    const reach = (a.size + 3) * v.ppu;
    const x = v.ox + a.x * v.ppu;
    const y = v.oy + a.y * v.ppu;
    if (x < -reach || y < -reach || x > v.width + reach || y > v.height + reach) {
      continue;
    }
    if (v.ppu < DETAIL_PPU) {
      ctx.beginPath();
      ctx.arc(x, y, 2.5, 0, TAU);
      ctx.fillStyle = a.kind === 'field' ? MEADOW : a.kind === 'launch' ? LAUNCH_MAT : MARKING;
      ctx.fill();
      continue;
    }
    switch (a.kind) {
      case 'helipad':
        drawHelipad(ctx, x, y, a.size * v.ppu);
        windsock(ctx, x + a.size * 1.25 * v.ppu, y - a.size * 0.6 * v.ppu, v.ppu, windDir, v.time);
        break;
      case 'field':
        drawField(ctx, x, y, a.size * v.ppu);
        windsock(ctx, x + a.size * 1.05 * v.ppu, y - a.size * 1.05 * v.ppu, v.ppu, windDir, v.time);
        break;
      case 'launch':
        drawLaunch(ctx, x, y, a, v.ppu);
        windsock(ctx, x - Math.sin(deg2rad(a.heading)) * 0.9 * v.ppu, y + Math.cos(deg2rad(a.heading)) * 0.9 * v.ppu, v.ppu, windDir, v.time);
        break;
      case 'seaplane':
        drawSlipway(ctx, x, y, a, v.ppu);
        break;
    }
  }
}

function drawHelipad(ctx: CanvasRenderingContext2D, x: number, y: number, r: number): void {
  ctx.beginPath();
  ctx.arc(x, y, r, 0, TAU);
  ctx.fillStyle = CONCRETE;
  ctx.fill();
  ctx.lineWidth = Math.max(1, r * 0.05);
  ctx.strokeStyle = CONCRETE_EDGE;
  ctx.stroke();
  ctx.beginPath();
  ctx.arc(x, y, r * 0.78, 0, TAU);
  ctx.lineWidth = Math.max(1, r * 0.07);
  ctx.strokeStyle = MARKING;
  ctx.stroke();
  // The H.
  const h = r * 0.42;
  ctx.lineWidth = Math.max(1.2, r * 0.11);
  ctx.beginPath();
  ctx.moveTo(x - h * 0.55, y - h);
  ctx.lineTo(x - h * 0.55, y + h);
  ctx.moveTo(x + h * 0.55, y - h);
  ctx.lineTo(x + h * 0.55, y + h);
  ctx.moveTo(x - h * 0.55, y);
  ctx.lineTo(x + h * 0.55, y);
  ctx.stroke();
}

function drawField(ctx: CanvasRenderingContext2D, x: number, y: number, r: number): void {
  ctx.save();
  ctx.beginPath();
  ctx.ellipse(x, y, r * 1.15, r, 0, 0, TAU);
  ctx.fillStyle = MEADOW;
  ctx.fill();
  ctx.clip();
  // Mowing stripes.
  ctx.fillStyle = MEADOW_STRIPE;
  const stripe = Math.max(2, r * 0.22);
  for (let sx = x - r * 1.2; sx < x + r * 1.2; sx += stripe * 2) {
    ctx.fillRect(sx, y - r, stripe, r * 2);
  }
  ctx.restore();
  ctx.beginPath();
  ctx.ellipse(x, y, r * 1.15, r, 0, 0, TAU);
  ctx.lineWidth = 1;
  ctx.strokeStyle = 'rgba(52, 78, 32, 0.6)';
  ctx.stroke();
  // The balloon's launch cross in the middle.
  const c = Math.max(3, r * 0.22);
  ctx.lineWidth = Math.max(1, r * 0.06);
  ctx.strokeStyle = MARKING;
  ctx.beginPath();
  ctx.moveTo(x - c, y - c);
  ctx.lineTo(x + c, y + c);
  ctx.moveTo(x + c, y - c);
  ctx.lineTo(x - c, y + c);
  ctx.stroke();
}

function drawLaunch(ctx: CanvasRenderingContext2D, x: number, y: number, a: Airfield, ppu: number): void {
  const h = deg2rad(a.heading);
  const len = a.size * ppu;
  const w = 0.7 * ppu;
  ctx.save();
  ctx.translate(x, y);
  ctx.rotate(h);
  // The cleared strip the pilot lays the wing out on and runs down.
  ctx.fillStyle = LAUNCH_MAT;
  ctx.fillRect(-w * 1.4, -w, len + w * 1.4, w * 2);
  ctx.lineWidth = 1;
  ctx.strokeStyle = 'rgba(90, 70, 40, 0.6)';
  ctx.strokeRect(-w * 1.4, -w, len + w * 1.4, w * 2);
  // The way off the hill.
  ctx.strokeStyle = MARKING;
  ctx.lineWidth = Math.max(1, ppu * 0.08);
  ctx.beginPath();
  ctx.moveTo(-w * 0.6, 0);
  ctx.lineTo(len * 0.8, 0);
  ctx.moveTo(len * 0.8 - w * 0.6, -w * 0.55);
  ctx.lineTo(len * 0.8, 0);
  ctx.lineTo(len * 0.8 - w * 0.6, w * 0.55);
  ctx.stroke();
  ctx.restore();
}

function drawSlipway(ctx: CanvasRenderingContext2D, x: number, y: number, a: Airfield, ppu: number): void {
  const h = deg2rad(a.heading);
  ctx.save();
  ctx.translate(x, y);
  ctx.rotate(h);
  // +x: out to open water. The ramp from the shore (behind) down into the water.
  const back = (a.size + 1.4) * ppu;
  const w = 0.42 * ppu;
  ctx.fillStyle = CONCRETE;
  ctx.fillRect(-back, -w, back - 0.5 * ppu, w * 2);
  ctx.lineWidth = 1;
  ctx.strokeStyle = CONCRETE_EDGE;
  ctx.strokeRect(-back, -w, back - 0.5 * ppu, w * 2);
  // A jetty beside it, and the hangar on the shore.
  ctx.fillStyle = WOOD;
  ctx.fillRect(-back * 0.8, w * 1.6, back * 0.85, 0.28 * ppu);
  ctx.fillStyle = HANGAR_ROOF;
  ctx.fillRect(-back - 1.3 * ppu, -0.75 * ppu, 1.2 * ppu, 1.5 * ppu);
  ctx.strokeStyle = 'rgba(40, 16, 12, 0.7)';
  ctx.strokeRect(-back - 1.3 * ppu, -0.75 * ppu, 1.2 * ppu, 1.5 * ppu);
  // Buoys marking the water lane ahead.
  ctx.fillStyle = '#ffd166';
  for (const d of [3, 6, 9]) {
    for (const s of [-1, 1]) {
      ctx.beginPath();
      ctx.arc(d * ppu, s * 1.4 * ppu, Math.max(1.5, 0.12 * ppu), 0, TAU);
      ctx.fill();
    }
  }
  ctx.restore();
}

/** A pole with an orange sock streaming downwind (it flutters a little). */
function windsock(ctx: CanvasRenderingContext2D, x: number, y: number, ppu: number, windDir: number, time: number): void {
  const a = deg2rad(windDir) + Math.sin(time * 3.1 + x) * 0.08;
  const len = 0.8 * ppu;
  ctx.beginPath();
  ctx.arc(x, y, Math.max(1, 0.06 * ppu), 0, TAU);
  ctx.fillStyle = '#e8e8e8';
  ctx.fill();
  ctx.beginPath();
  ctx.moveTo(x, y);
  ctx.lineTo(x + Math.cos(a) * len, y + Math.sin(a) * len);
  ctx.lineWidth = Math.max(1.5, 0.16 * ppu);
  ctx.strokeStyle = SOCK;
  ctx.stroke();
}
