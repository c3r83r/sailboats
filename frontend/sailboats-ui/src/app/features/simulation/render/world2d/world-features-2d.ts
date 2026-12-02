// Top-down 2D drawing of the lake's man-made features: waterways, lateral
// marks (Polish inland system), towns with piers, lighthouses with rotating
// beams and port names. Pure canvas helpers (no Angular, no three.js); the
// water canvas calls them every frame and they cull everything off-screen
// themselves.

import { Lagoon, Landmark, SurfSpot, Waterway, WaterwayMark } from '../../../../store/simulation/simulation.models';
import { spotKindName } from '../surf-spots';
import { hashId } from '../../shared/sim-math';
import { lateralMarkCharacter, lateralMarkPhase, lightIntensity, lightPhase, lighthouseCharacter } from '../light-character';
import { isRedCan } from '../sim-render-utils';
import { ROOF_OVERHANG, TownHouse, TownLayout } from '../town-layout';

/** World → screen mapping for one frame (CSS pixels). */
export interface WorldView2D {
  /** Screen position of world (0, 0). */
  ox: number;
  oy: number;
  /** Pixels per world unit. */
  ppu: number;
  /** Canvas size (CSS px). */
  width: number;
  height: number;
  /** Camera zoom (1 = default framing). */
  zoom: number;
  /** Seconds, for animation. */
  time: number;
  /** Screen direction cast shadows fall toward (unit vector). */
  shadowX: number;
  shadowY: number;
}

const MARK_RADIUS = 0.13; // world units
const MARK_MIN_PX = 3.5;
const RED_MARK = '#d63a2f';
const RED_MARK_EDGE = '#5a1410';
const GREEN_MARK = '#2ea052';
const GREEN_MARK_EDGE = '#0f3d20';
/** Lateral mark lamps at night: glow radius (share of the mark's radius) and colours (r, g, b). */
const MARK_GLOW = 2.4;
const MARK_LIGHT_RED = '255, 72, 52';
const MARK_LIGHT_GREEN = '72, 255, 132';
const PIER_WOOD = '#8a6a44';
const PIER_EDGE = '#4e3a22';
/**
 * The tower seen from above: the disc with its red rim reaches ~0.35 units
 * from the centre, like the 3D tower's gallery and foot (about 3.5 m across).
 */
const LIGHTHOUSE_RADIUS = 0.3;
const BEAM_LENGTH = 6; // world units
const BEAM_MAX_PX = 360;
const BEAM_HALF_ANGLE = 0.085; // rad
const BEAM_PERIOD = 6; // seconds per revolution
/** Below this `night` (lamps on 0..1) the lighthouses are dark: no beams, no glow. */
const LIGHTS_ON = 0.03;
/** The light character label shows next to a tower drawn at least this big (px radius). */
const CHARACTER_LABEL_MIN_PX = 9;
const PORT_LABEL_MAX_ZOOM = 3;
/** Lagoon rims are skipped below this screen radius (px). */
const LAGOON_RIM_MIN_PX = 14;

function sx(v: WorldView2D, x: number): number {
  return v.ox + x * v.ppu;
}

function sy(v: WorldView2D, y: number): number {
  return v.oy + y * v.ppu;
}

/** True if a world circle (x, y, r) touches the screen (plus `padPx`). */
function onScreen(v: WorldView2D, x: number, y: number, r: number, padPx = 0): boolean {
  const cx = sx(v, x);
  const cy = sy(v, y);
  const rp = r * v.ppu + padPx;
  return cx + rp >= 0 && cx - rp <= v.width && cy + rp >= 0 && cy - rp <= v.height;
}

/**
 * Waterways as a faint dashed line: clearer when zoomed out (route planning),
 * gone when zoomed right in (it would only clutter the fight).
 */
export function drawWaterways(ctx: CanvasRenderingContext2D, waterways: readonly Waterway[], v: WorldView2D): void {
  const alpha = Math.max(0, Math.min(0.34, 0.42 - 0.2 * v.zoom));
  if (alpha <= 0.02 || !waterways.length) {
    return;
  }
  ctx.save();
  ctx.strokeStyle = `rgba(255, 244, 214, ${alpha})`;
  ctx.lineWidth = 1.3;
  ctx.setLineDash([7, 9]);
  ctx.lineCap = 'round';
  for (const w of waterways) {
    const pts = w.points;
    if (!pts || pts.length < 2) {
      continue;
    }
    ctx.beginPath();
    ctx.moveTo(sx(v, pts[0].x), sy(v, pts[0].y));
    for (let k = 1; k < pts.length; k++) {
      ctx.lineTo(sx(v, pts[k].x), sy(v, pts[k].y));
    }
    ctx.stroke();
  }
  ctx.restore();
}

/** Lateral marks along the waterways: red cans and green cones (see {@link isRedCan}). */
export function drawChannelMarks(ctx: CanvasRenderingContext2D, waterways: readonly Waterway[], v: WorldView2D): void {
  const r = Math.max(MARK_MIN_PX, MARK_RADIUS * v.ppu);
  ctx.save();
  ctx.lineWidth = Math.max(1, r * 0.18);
  let idx = 0;
  for (const w of waterways) {
    for (const m of w.marks ?? []) {
      idx++;
      if (!onScreen(v, m.x, m.y, MARK_RADIUS, r * 2)) {
        continue;
      }
      drawMark(ctx, m, sx(v, m.x), sy(v, m.y), r, v, idx);
    }
  }
  ctx.restore();
}

function drawMark(ctx: CanvasRenderingContext2D, m: WaterwayMark, x: number, y: number, r: number, v: WorldView2D, idx: number): void {
  // Gentle bob: the buoy rides the swell.
  const bob = 1 + 0.06 * Math.sin(v.time * 2.1 + idx * 1.7);
  const s = r * bob;
  // Ripple ring + cast shadow.
  ctx.beginPath();
  ctx.arc(x, y, s * 1.9, 0, Math.PI * 2);
  ctx.strokeStyle = 'rgba(230, 246, 255, 0.28)';
  ctx.stroke();
  ctx.beginPath();
  ctx.ellipse(x + v.shadowX * s * 0.7, y + v.shadowY * s * 0.7, s * 1.05, s * 0.8, 0, 0, Math.PI * 2);
  ctx.fillStyle = 'rgba(3, 14, 24, 0.28)';
  ctx.fill();
  ctx.beginPath();
  if (isRedCan(m)) {
    // Can: a flat-topped cylinder seen from above — a rounded square.
    const half = s * 0.85;
    const rr = half * 0.35;
    ctx.moveTo(x - half + rr, y - half);
    ctx.arcTo(x + half, y - half, x + half, y + half, rr);
    ctx.arcTo(x + half, y + half, x - half, y + half, rr);
    ctx.arcTo(x - half, y + half, x - half, y - half, rr);
    ctx.arcTo(x - half, y - half, x + half, y - half, rr);
    ctx.closePath();
    ctx.fillStyle = RED_MARK;
    ctx.strokeStyle = RED_MARK_EDGE;
  } else {
    // Cone: a pointed triangle.
    ctx.moveTo(x, y - s * 1.15);
    ctx.lineTo(x + s, y + s * 0.75);
    ctx.lineTo(x - s, y + s * 0.75);
    ctx.closePath();
    ctx.fillStyle = GREEN_MARK;
    ctx.strokeStyle = GREEN_MARK_EDGE;
  }
  ctx.fill();
  ctx.stroke();
}

/**
 * Lateral mark lights at night (handbook p. 65): a small red glow on each red
 * can and a green one on each green cone, flashing their character (Fl R 4s /
 * Fl G 4s, see `light-character.ts`, the same as in 3D) each with its own
 * phase. `night` (0..1) is the environment's `lampsOn`; by day nothing is
 * drawn. Draw after {@link drawChannelMarks}: the lamp sits on top of the mark.
 */
export function drawChannelMarkLights(
  ctx: CanvasRenderingContext2D,
  waterways: readonly Waterway[],
  v: WorldView2D,
  night: number,
  mapSeed = 0,
): void {
  const n = Math.max(0, Math.min(1, Number.isFinite(night) ? night : 0));
  if (n <= LIGHTS_ON || !waterways.length) {
    return;
  }
  const r = Math.max(MARK_MIN_PX, MARK_RADIUS * v.ppu);
  ctx.save();
  ctx.globalCompositeOperation = 'lighter';
  for (const w of waterways) {
    const marks = w.marks ?? [];
    for (let i = 0; i < marks.length; i++) {
      const m = marks[i];
      if (!onScreen(v, m.x, m.y, MARK_RADIUS, r * MARK_GLOW * 2)) {
        continue;
      }
      const red = isRedCan(m);
      const character = lateralMarkCharacter(red);
      const on = lightIntensity(character, v.time, lateralMarkPhase(mapSeed, w.id, i, character));
      if (on <= 0.02) {
        continue; // dark between the flashes
      }
      const k = n * on;
      const rgb = red ? MARK_LIGHT_RED : MARK_LIGHT_GREEN;
      const x = sx(v, m.x);
      const y = sy(v, m.y);
      const glowR = r * MARK_GLOW * (0.7 + 0.3 * n);
      const glow = ctx.createRadialGradient(x, y, 0, x, y, glowR);
      glow.addColorStop(0, `rgba(255, 255, 255, ${0.9 * k})`);
      glow.addColorStop(0.22, `rgba(${rgb}, ${0.85 * k})`);
      glow.addColorStop(1, `rgba(${rgb}, 0)`);
      ctx.beginPath();
      ctx.arc(x, y, glowR, 0, Math.PI * 2);
      ctx.fillStyle = glow;
      ctx.fill();
    }
  }
  ctx.restore();
}

const shadeCache = new Map<string, { light: string; dark: string; ridge: string }>();

function roofShades(hex: string): { light: string; dark: string; ridge: string } {
  let s = shadeCache.get(hex);
  if (!s) {
    const v = parseInt(hex.slice(1), 16);
    const r = (v >> 16) & 255;
    const g = (v >> 8) & 255;
    const b = v & 255;
    const mix = (f: number) => `rgb(${Math.min(255, Math.round(r * f))}, ${Math.min(255, Math.round(g * f))}, ${Math.min(255, Math.round(b * f))})`;
    s = { light: mix(1.18), dark: mix(0.78), ridge: mix(0.6) };
    shadeCache.set(hex, s);
  }
  return s;
}

/** Towns: pier, plaza and houses (gable roofs lit from the upper left). */
export function drawTowns(ctx: CanvasRenderingContext2D, towns: readonly TownLayout[], v: WorldView2D): void {
  for (const town of towns) {
    const reach = town.radius + (town.pier ? Math.hypot(town.pier.x1 - town.plazaX, town.pier.y1 - town.plazaY) : 0);
    if (!onScreen(v, town.plazaX, town.plazaY, reach, 4)) {
      continue;
    }
    if (town.pier) {
      drawPier(ctx, town, v);
    }
    const plazaPx = town.plazaRadius * v.ppu;
    if (plazaPx > 4) {
      ctx.beginPath();
      ctx.arc(sx(v, town.plazaX), sy(v, town.plazaY), plazaPx, 0, Math.PI * 2);
      ctx.fillStyle = 'rgba(214, 200, 166, 0.55)';
      ctx.fill();
    }
    for (const house of town.houses) {
      drawHouse(ctx, house, v);
    }
  }
}

function drawPier(ctx: CanvasRenderingContext2D, town: TownLayout, v: WorldView2D): void {
  const p = town.pier;
  if (!p) {
    return;
  }
  const len = Math.hypot(p.x1 - p.x0, p.y1 - p.y0);
  const w = Math.max(2, p.width * v.ppu);
  ctx.save();
  ctx.translate(sx(v, p.x0), sy(v, p.y0));
  ctx.rotate(Math.atan2(p.y1 - p.y0, p.x1 - p.x0));
  const lp = len * v.ppu;
  const head = Math.max(w, p.headLength * v.ppu);
  // Shadow on the water, then the deck and the T-head.
  ctx.fillStyle = 'rgba(3, 14, 24, 0.25)';
  ctx.fillRect(2, -w / 2 + 2, lp, w);
  ctx.fillRect(lp - w + 2, -head / 2 + 2, w, head);
  ctx.fillStyle = PIER_WOOD;
  ctx.strokeStyle = PIER_EDGE;
  ctx.lineWidth = 1;
  ctx.fillRect(0, -w / 2, lp, w);
  ctx.strokeRect(0, -w / 2, lp, w);
  ctx.fillRect(lp - w, -head / 2, w, head);
  ctx.strokeRect(lp - w, -head / 2, w, head);
  // Planks, once they are big enough to see.
  const plank = 0.12 * v.ppu;
  if (plank > 3) {
    ctx.strokeStyle = 'rgba(60, 42, 22, 0.45)';
    ctx.lineWidth = 0.7;
    ctx.beginPath();
    for (let d = plank; d < lp - w; d += plank) {
      ctx.moveTo(d, -w / 2);
      ctx.lineTo(d, w / 2);
    }
    ctx.stroke();
  }
  ctx.restore();
}

function drawHouse(ctx: CanvasRenderingContext2D, h: TownHouse, v: WorldView2D): void {
  const x = sx(v, h.x);
  const y = sy(v, h.y);
  const L = (h.length + ROOF_OVERHANG * 2) * v.ppu;
  const W = (h.width + ROOF_OVERHANG * 2) * v.ppu;
  const shades = roofShades(h.roofColor);
  if (Math.max(L, W) < 3) {
    ctx.fillStyle = h.roofColor;
    ctx.fillRect(x - 1, y - 1, 2, 2);
    return;
  }
  ctx.save();
  // Cast shadow, longer for taller houses.
  const sh = (h.wallHeight + h.roofHeight) * 0.45 * v.ppu;
  ctx.translate(x + v.shadowX * sh, y + v.shadowY * sh);
  ctx.rotate(h.angle);
  ctx.fillStyle = 'rgba(3, 14, 24, 0.3)';
  ctx.fillRect(-L / 2, -W / 2, L, W);
  ctx.restore();

  ctx.save();
  ctx.translate(x, y);
  ctx.rotate(h.angle);
  // The two roof planes split along the ridge (local x axis); the one whose
  // outward side faces the sun (against the shadow direction) is brighter.
  const towardSunLocalY = -(-Math.sin(h.angle) * v.shadowX + Math.cos(h.angle) * v.shadowY);
  ctx.fillStyle = towardSunLocalY < 0 ? shades.light : shades.dark;
  ctx.fillRect(-L / 2, -W / 2, L, W / 2);
  ctx.fillStyle = towardSunLocalY < 0 ? shades.dark : shades.light;
  ctx.fillRect(-L / 2, 0, L, W / 2);
  ctx.strokeStyle = shades.ridge;
  ctx.lineWidth = Math.max(0.6, W * 0.06);
  ctx.beginPath();
  ctx.moveTo(-L / 2, 0);
  ctx.lineTo(L / 2, 0);
  ctx.stroke();
  ctx.lineWidth = 0.8;
  ctx.strokeStyle = 'rgba(40, 26, 16, 0.55)';
  ctx.strokeRect(-L / 2, -W / 2, L, W);
  ctx.restore();
}

/** Lighthouse towers seen from above (the lights are drawn separately, on top of the night tint). */
export function drawLighthouses(ctx: CanvasRenderingContext2D, landmarks: readonly Landmark[], v: WorldView2D): void {
  for (const lm of landmarks) {
    if (lm.kind !== 'lighthouse' || !onScreen(v, lm.x, lm.y, LIGHTHOUSE_RADIUS * 2, 4)) {
      continue;
    }
    const x = sx(v, lm.x);
    const y = sy(v, lm.y);
    const r = Math.max(3.5, LIGHTHOUSE_RADIUS * v.ppu);
    // Shadow, white gallery with a red band.
    ctx.beginPath();
    ctx.arc(x + v.shadowX * r * 1.6, y + v.shadowY * r * 1.6, r, 0, Math.PI * 2);
    ctx.fillStyle = 'rgba(3, 14, 24, 0.35)';
    ctx.fill();
    ctx.beginPath();
    ctx.arc(x, y, r, 0, Math.PI * 2);
    ctx.fillStyle = '#f4f4f0';
    ctx.fill();
    ctx.lineWidth = Math.max(1.2, r * 0.32);
    ctx.strokeStyle = '#c62f2a';
    ctx.stroke();
  }
}

/**
 * Lighthouse lights: the lamp glow and two opposite beams sweeping round,
 * additive, each lighthouse flashing its own character (see
 * `light-character.ts`, the same as in 3D). Lit only while the lamps are on:
 * `night` (0..1) is the environment's `lampsOn`; by day nothing is drawn.
 */
export function drawLighthouseLights(
  ctx: CanvasRenderingContext2D,
  landmarks: readonly Landmark[],
  v: WorldView2D,
  night: number,
  mapSeed = 0,
): void {
  const n = Math.max(0, Math.min(1, Number.isFinite(night) ? night : 0));
  if (n <= LIGHTS_ON) {
    return;
  }
  const beamLen = Math.min(BEAM_MAX_PX * (1 + 0.5 * n), BEAM_LENGTH * (1 + 0.5 * n) * v.ppu);
  ctx.save();
  ctx.globalCompositeOperation = 'lighter';
  for (const lm of landmarks) {
    if (lm.kind !== 'lighthouse' || !onScreen(v, lm.x, lm.y, 0, beamLen)) {
      continue;
    }
    const character = lighthouseCharacter(mapSeed, lm.id);
    const on = lightIntensity(character, v.time, lightPhase(mapSeed, lm.id, character));
    if (on <= 0.02) {
      continue; // eclipse
    }
    const k = n * on;
    const x = sx(v, lm.x);
    const y = sy(v, lm.y);
    const r = Math.max(3.5, LIGHTHOUSE_RADIUS * v.ppu);
    const angle = (v.time / BEAM_PERIOD) * Math.PI * 2 + (hashId(lm.id) % 628) / 100;
    const grad = ctx.createRadialGradient(x, y, r, x, y, beamLen);
    grad.addColorStop(0, `rgba(255, 238, 170, ${0.55 * k})`);
    grad.addColorStop(1, 'rgba(255, 238, 170, 0)');
    ctx.fillStyle = grad;
    for (const a of [angle, angle + Math.PI]) {
      ctx.beginPath();
      ctx.moveTo(x, y);
      ctx.arc(x, y, beamLen, a - BEAM_HALF_ANGLE, a + BEAM_HALF_ANGLE);
      ctx.closePath();
      ctx.fill();
    }
    const glowR = r * (2.2 + 1.8 * n) * (0.6 + 0.4 * on);
    const lamp = ctx.createRadialGradient(x, y, 0, x, y, glowR);
    lamp.addColorStop(0, `rgba(255, 244, 190, ${0.95 * k})`);
    lamp.addColorStop(0.35, `rgba(255, 226, 140, ${0.85 * k})`);
    lamp.addColorStop(1, 'rgba(255, 226, 140, 0)');
    ctx.beginPath();
    ctx.arc(x, y, glowR, 0, Math.PI * 2);
    ctx.fillStyle = lamp;
    ctx.fill();
  }
  ctx.restore();
}

/**
 * Chart-style light character ("Fl(3) W 10s") beside each lighthouse once it
 * is drawn big enough to have room for it (zoomed in).
 */
export function drawLighthouseCharacters(
  ctx: CanvasRenderingContext2D,
  landmarks: readonly Landmark[],
  v: WorldView2D,
  mapSeed = 0,
): void {
  const r = LIGHTHOUSE_RADIUS * v.ppu;
  if (!(r >= CHARACTER_LABEL_MIN_PX) || !landmarks.length) {
    return;
  }
  ctx.save();
  ctx.textAlign = 'left';
  ctx.textBaseline = 'middle';
  ctx.font = 'italic 600 10px "Segoe UI", system-ui, sans-serif';
  ctx.shadowColor = 'rgba(0, 0, 0, 0.7)';
  ctx.shadowBlur = 3;
  ctx.fillStyle = 'rgba(255, 238, 196, 0.85)';
  for (const lm of landmarks) {
    if (lm.kind !== 'lighthouse' || !onScreen(v, lm.x, lm.y, LIGHTHOUSE_RADIUS, 80)) {
      continue;
    }
    ctx.fillText(lighthouseCharacter(mapSeed, lm.id).label, sx(v, lm.x) + r * 1.9, sy(v, lm.y));
  }
  ctx.restore();
}

/**
 * Below this zoom (only a mega / giga lake zooms out that far; a large one
 * stops at 0.1) labels are decluttered: a name that would overlap one already
 * drawn is left out (towns before villages), lagoon names are left out.
 */
export const FAR_LABEL_ZOOM = 0.1;

/** Port names above each town; fade out when zoomed right in. */
export function drawPortNames(ctx: CanvasRenderingContext2D, towns: readonly TownLayout[], v: WorldView2D): void {
  const alpha = Math.max(0, Math.min(0.9, (PORT_LABEL_MAX_ZOOM - v.zoom) * 0.9));
  if (alpha <= 0.02) {
    return;
  }
  const declutter = v.zoom < FAR_LABEL_ZOOM;
  const order = declutter ? [...towns].sort((a, b) => b.size - a.size) : towns;
  const taken: number[] = []; // x0, y0, x1, y1 of the labels drawn
  ctx.save();
  ctx.textAlign = 'center';
  ctx.textBaseline = 'bottom';
  ctx.shadowColor = 'rgba(0, 0, 0, 0.65)';
  ctx.shadowBlur = 3;
  for (const town of order) {
    if (!onScreen(v, town.plazaX, town.plazaY, town.radius, 80)) {
      continue;
    }
    const x = sx(v, town.plazaX);
    const y = sy(v, town.plazaY) - Math.min(60, town.radius * v.ppu * 0.7) - 6;
    const size = town.kind === 'town' ? 13 : 12;
    if (declutter) {
      const half = (town.name.length * size * 0.3) + 4;
      let free = true;
      for (let k = 0; k < taken.length && free; k += 4) {
        free = x + half < taken[k] || x - half > taken[k + 2] || y < taken[k + 1] || y - size - 2 > taken[k + 3];
      }
      if (!free) {
        continue;
      }
      taken.push(x - half, y - size - 2, x + half, y);
    }
    ctx.font = `${town.kind === 'town' ? '700' : '600'} ${size}px "Segoe UI", system-ui, sans-serif`;
    ctx.fillStyle = `rgba(255, 246, 220, ${alpha})`;
    ctx.fillText(town.name, x, y);
  }
  ctx.restore();
}

/**
 * Faint dashed rim along each lagoon's radius: a hint that the water inside is
 * a shallow, boards-only spot.
 */
export function drawLagoonRims(ctx: CanvasRenderingContext2D, lagoons: readonly Lagoon[], v: WorldView2D): void {
  if (!lagoons.length) {
    return;
  }
  ctx.save();
  ctx.setLineDash([6, 7]);
  for (const l of lagoons) {
    const r = l.radius * v.ppu;
    if (!(r >= LAGOON_RIM_MIN_PX) || !onScreen(v, l.x, l.y, l.radius, 4)) {
      continue;
    }
    ctx.beginPath();
    ctx.arc(sx(v, l.x), sy(v, l.y), r, 0, Math.PI * 2);
    // Faint dark underlay so the dashes read over the sand spit as well as the water.
    ctx.strokeStyle = 'rgba(18, 64, 74, 0.22)';
    ctx.lineWidth = 2.4;
    ctx.stroke();
    ctx.strokeStyle = 'rgba(236, 252, 246, 0.34)';
    ctx.lineWidth = 1.1;
    ctx.stroke();
  }
  ctx.restore();
}

/**
 * Lagoon names: light italic labels near the centre, like the port names but
 * quieter, with a small "shallows, boards only" note under them once the
 * lagoon is big enough on screen. Same zoom fade as the port names.
 */
export function drawLagoonNames(ctx: CanvasRenderingContext2D, lagoons: readonly Lagoon[], v: WorldView2D): void {
  const alpha = Math.max(0, Math.min(0.75, (PORT_LABEL_MAX_ZOOM - v.zoom) * 0.75));
  if (alpha <= 0.02 || !lagoons.length || v.zoom < FAR_LABEL_ZOOM) {
    return;
  }
  ctx.save();
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.shadowColor = 'rgba(0, 30, 40, 0.6)';
  ctx.shadowBlur = 3;
  for (const l of lagoons) {
    if (!l.name || !onScreen(v, l.x, l.y, l.radius, 80)) {
      continue;
    }
    const x = sx(v, l.x);
    const y = sy(v, l.y);
    ctx.font = 'italic 500 12px "Segoe UI", system-ui, sans-serif';
    ctx.fillStyle = `rgba(226, 250, 246, ${alpha})`;
    ctx.fillText(l.name, x, y);
    if (l.radius * v.ppu >= 60) {
      ctx.font = 'italic 10px "Segoe UI", system-ui, sans-serif';
      ctx.fillStyle = `rgba(226, 250, 246, ${alpha * 0.7})`;
      ctx.fillText('płycizna — tylko deski', x, y + 14);
    }
  }
  ctx.restore();
}

/**
 * Surf spots: a sunlit reef / sand bar tint under the water and a ring of
 * whitewater along the rim where the swell breaks (it shimmers with the clock),
 * drawn under the boats. Skipped when the spot is a speck on screen.
 */
export function drawSurfSpots(ctx: CanvasRenderingContext2D, spots: readonly SurfSpot[], v: WorldView2D): void {
  if (!spots.length) {
    return;
  }
  ctx.save();
  for (const s of spots) {
    const r = s.radius * v.ppu;
    if (!(r >= 6) || !onScreen(v, s.x, s.y, s.radius * 1.2, 4)) {
      continue;
    }
    const x = sx(v, s.x);
    const y = sy(v, s.y);
    const grad = ctx.createRadialGradient(x, y, r * 0.2, x, y, r * 1.05);
    grad.addColorStop(0, 'rgba(150, 232, 196, 0.5)');
    grad.addColorStop(0.7, 'rgba(96, 200, 180, 0.3)');
    grad.addColorStop(1, 'rgba(70, 170, 170, 0)');
    ctx.fillStyle = grad;
    ctx.beginPath();
    ctx.arc(x, y, r * 1.05, 0, Math.PI * 2);
    ctx.fill();
    // Whitewater where the swell breaks: broken dashes crawling round the rim.
    ctx.setLineDash([r * 0.22, r * 0.12, r * 0.07, r * 0.16]);
    ctx.lineDashOffset = -v.time * 6;
    ctx.strokeStyle = 'rgba(255, 255, 255, 0.55)';
    ctx.lineWidth = Math.max(1.2, r * 0.045);
    ctx.beginPath();
    ctx.arc(x, y, r * 0.72, 0, Math.PI * 2);
    ctx.stroke();
    ctx.strokeStyle = 'rgba(255, 255, 255, 0.28)';
    ctx.lineWidth = Math.max(1, r * 0.03);
    ctx.beginPath();
    ctx.arc(x, y, r * 0.5, 0, Math.PI * 2);
    ctx.stroke();
  }
  ctx.restore();
}

/** Surf spot names with their kind ("rafa", "cypel", "plaża") and a note on the waves, like the lagoon labels. */
export function drawSurfSpotNames(ctx: CanvasRenderingContext2D, spots: readonly SurfSpot[], v: WorldView2D): void {
  const alpha = Math.max(0, Math.min(0.85, (PORT_LABEL_MAX_ZOOM - v.zoom) * 0.75));
  if (alpha <= 0.02 || !spots.length || v.zoom < FAR_LABEL_ZOOM) {
    return;
  }
  ctx.save();
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.shadowColor = 'rgba(0, 30, 40, 0.7)';
  ctx.shadowBlur = 3;
  for (const s of spots) {
    if (!s.name || !onScreen(v, s.x, s.y, s.radius, 80)) {
      continue;
    }
    const x = sx(v, s.x);
    const y = sy(v, s.y);
    ctx.font = 'italic 600 12px "Segoe UI", system-ui, sans-serif';
    ctx.fillStyle = `rgba(236, 255, 250, ${alpha})`;
    ctx.fillText(s.name, x, y);
    if (s.radius * v.ppu >= 40) {
      ctx.font = 'italic 10px "Segoe UI", system-ui, sans-serif';
      ctx.fillStyle = `rgba(236, 255, 250, ${alpha * 0.75})`;
      ctx.fillText(`spot surfingowy — ${spotKindName(s.kind)}, fale łamią się`, x, y + 14);
    }
  }
  ctx.restore();
}
