// Weather and time of day on the 2D canvas: cloud shadows drifting over water
// and land, rain streaks where it rains, lightning (bolt + a gentle screen
// flash), a fog veil around the player's clear circle, the day/night/overcast
// tint and lit windows at night. Pure canvas, no Angular, no three.js.

import { GraphicsQuality, LightningStrike, WeatherState } from '../../../../store/simulation/simulation.models';
import { hashId } from '../../shared/sim-math';
import { ROOF_OVERHANG, TownLayout, WINDOW_SPOTS } from '../town-layout';
import { Environment, LightningTracker, cloudX, cloudY, smoothstep } from '../weather-visuals';
import { WorldView2D } from './world-features-2d';

const RAIN_DROPS: Readonly<Record<GraphicsQuality, number>> = { low: 140, medium: 320, high: 600 };
const SPLASHES: Readonly<Record<GraphicsQuality, number>> = { low: 0, medium: 24, high: 48 };
const MAX_DROPS = 600;
const MAX_SPLASHES = 48;
const SPLASH_LIFE = 0.35; // s
const RAIN_MIN = 0.04; // below this a drop is not drawn
const SHADOW_ALPHA = { cumulus: 0.14, congestus: 0.22, cumulonimbus: 0.34 } as const;
const MAX_SHADOW_OFFSET_R = 1.5; // shadow never further than 1.5 radii from its cloud
const BOLT_LIFE = 0.45; // s
const MAX_BOLTS = 6;
const FLASH_MAX = 0.3; // never brighter than this (eye comfort)
const FLASH_DECAY = 0.09; // s
/** Moon glint on the water: drawn above this moonlight, peak alpha, silver (0..1 rgb). */
const MOON_GLINT_MIN = 0.03;
const MOON_GLINT_ALPHA = 0.22;
const MOON_GLINT_COLOR: readonly number[] = [0.8, 0.86, 0.97];

interface Bolt {
  x: number;
  y: number;
  born: number;
  seed: number;
  strength: number;
}

/** Mulberry32 PRNG (deterministic bolt shapes). */
function rng(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function css(c: readonly number[], alpha = 1): string {
  return `rgba(${Math.round(c[0] * 255)}, ${Math.round(c[1] * 255)}, ${Math.round(c[2] * 255)}, ${alpha})`;
}

export class Weather2D {
  private readonly tracker = new LightningTracker();
  /** Per drop: screen x, y, speed factor, length factor. */
  private readonly drops = new Float32Array(MAX_DROPS * 4);
  private readonly dropBucket = new Uint8Array(MAX_DROPS);
  private dropsW = 0;
  private dropsH = 0;
  /** Per splash: world x, y, age (s); age < 0 = free. */
  private readonly splashes = new Float32Array(MAX_SPLASHES * 3).fill(-1);
  private splashCursor = 0;
  private readonly bolts: Bolt[] = [];
  private flash = 0;
  // Raining cells near the view, refreshed each frame: x, y, r, rain.
  private rainCells = new Float32Array(64 * 4);
  private rainCellCount = 0;
  private stratiformRain = 0;
  /** Seconds of snowfall drawn (the flakes' sway). */
  private snowClock = 0;

  /** Per-frame bookkeeping: new strikes, flash decay. */
  update(dt: number, nowMs: number, lightning: readonly LightningStrike[], v: WorldView2D): void {
    for (const s of this.tracker.ingest(lightning, nowMs)) {
      if (this.bolts.length >= MAX_BOLTS) {
        this.bolts.shift();
      }
      this.bolts.push({ x: s.x, y: s.y, born: nowMs, seed: hashId(s.id), strength: s.strength });
      if (this.tracker.allowFlash(nowMs)) {
        const sx = v.ox + s.x * v.ppu;
        const sy = v.oy + s.y * v.ppu;
        const onScreen = sx > -100 && sx < v.width + 100 && sy > -100 && sy < v.height + 100;
        const f = (0.12 + 0.18 * Math.max(0, Math.min(1, s.strength))) * (onScreen ? 1 : 0.5);
        this.flash = Math.min(FLASH_MAX, Math.max(this.flash, f));
      }
    }
    while (this.bolts.length && nowMs - this.bolts[0].born > BOLT_LIFE * 1000) {
      this.bolts.shift();
    }
    this.flash *= Math.exp(-dt / FLASH_DECAY);
  }

  /** Soft shadows of the convective clouds, offset away from the sun. */
  drawCloudShadows(ctx: CanvasRenderingContext2D, v: WorldView2D, weather: WeatherState | null, ageS: number, env: Environment): void {
    if (!weather?.clouds?.length || env.sunlight < 0.03) {
      return;
    }
    const cot = Math.min(2.5, 1 / Math.tan(Math.max(0.25, env.sun.elevation)));
    ctx.save();
    for (const cell of weather.clouds) {
      const off = Math.min(cell.base * cot, cell.r * MAX_SHADOW_OFFSET_R);
      const cx = v.ox + (cloudX(cell, ageS) + v.shadowX * off) * v.ppu;
      const cy = v.oy + (cloudY(cell, ageS) + v.shadowY * off) * v.ppu;
      const R = cell.r * v.ppu * (cell.type === 'cumulonimbus' ? 1.15 : 0.95);
      if (cx + R < 0 || cx - R > v.width || cy + R < 0 || cy - R > v.height) {
        continue;
      }
      const alpha = (SHADOW_ALPHA[cell.type] ?? 0.15) * env.sunlight * Math.min(1, Math.max(0, cell.life) * 1.5);
      if (alpha < 0.01) {
        continue;
      }
      // Three overlapping soft blobs per cloud, placed from its id, so each
      // shadow has its own lumpy outline.
      const h = hashId(cell.id);
      for (let b = 0; b < 3; b++) {
        const a = ((h >>> (b * 8)) & 255) / 255 * Math.PI * 2;
        const d = b === 0 ? 0 : R * 0.35;
        const bx = cx + Math.cos(a) * d;
        const by = cy + Math.sin(a) * d;
        const br = R * (b === 0 ? 0.85 : 0.65);
        const g = ctx.createRadialGradient(bx, by, br * 0.2, bx, by, br);
        g.addColorStop(0, `rgba(6, 14, 24, ${alpha})`);
        g.addColorStop(1, 'rgba(6, 14, 24, 0)');
        ctx.fillStyle = g;
        ctx.fillRect(bx - br, by - br, br * 2, br * 2);
      }
    }
    ctx.restore();
  }

  /**
   * Rain streaks slanted with the wind, drawn only where it is raining; on a
   * winter lake (precipitation 'snow') slow, swaying snowflakes instead.
   */
  drawRain(
    ctx: CanvasRenderingContext2D,
    v: WorldView2D,
    weather: WeatherState | null,
    ageS: number,
    env: Environment,
    windX: number,
    windY: number,
    quality: GraphicsQuality,
    dt: number,
  ): void {
    this.collectRainCells(v, weather, ageS);
    if (this.rainCellCount === 0 && this.stratiformRain < RAIN_MIN) {
      return;
    }
    const n = Math.min(MAX_DROPS, RAIN_DROPS[quality] ?? RAIN_DROPS.medium);
    this.ensureDrops(v.width, v.height);
    // A winter lake: it snows - slow flakes blown along by the wind.
    const snow = weather?.precipitation === 'snow';
    // Streak direction: "down" the screen, slanted by the wind.
    let dx = windX * 0.55 + (snow ? 0.05 : 0.15);
    let dy = windY * 0.55 + (snow ? 0.3 : 0.85);
    const len = Math.hypot(dx, dy) || 1;
    dx /= len;
    dy /= len;
    const d = this.drops;
    const bucket = this.dropBucket;
    this.snowClock += dt;
    for (let i = 0; i < n; i++) {
      const o = i * 4;
      const speed = (snow ? 55 : 750) * d[o + 2];
      // Flakes sway across their drift (px/s).
      const sway = snow ? Math.sin(this.snowClock * 1.7 + i) * 14 : 0;
      let x = d[o] + (dx * speed - dy * sway) * dt;
      let y = d[o + 1] + (dy * speed + dx * sway) * dt;
      // Wrap around the screen (continuous, no respawn allocation).
      x = ((x % v.width) + v.width) % v.width;
      y = ((y % v.height) + v.height) % v.height;
      d[o] = x;
      d[o + 1] = y;
      const r = this.rainAt((x - v.ox) / v.ppu, (y - v.oy) / v.ppu);
      bucket[i] = r < RAIN_MIN ? 0 : r < 0.35 ? 1 : r < 0.7 ? 2 : 3;
    }
    ctx.save();
    ctx.lineCap = 'round';
    const night = 1 - env.daylight;
    if (snow) {
      // Snowflakes: soft white dots, bigger and denser where it snows harder.
      for (let b = 1; b <= 3; b++) {
        ctx.beginPath();
        for (let i = 0; i < n; i++) {
          if (bucket[i] !== b) {
            continue;
          }
          const o = i * 4;
          const s = (1.2 + 1.3 * d[o + 3]) * (0.8 + 0.2 * b);
          ctx.rect(d[o] - s / 2, d[o + 1] - s / 2, s, s);
        }
        ctx.fillStyle = `rgba(${night > 0.5 ? '190, 200, 220' : '250, 252, 255'}, ${0.5 + 0.15 * b})`;
        ctx.fill();
      }
      ctx.restore();
      return;
    }
    for (let b = 1; b <= 3; b++) {
      ctx.beginPath();
      for (let i = 0; i < n; i++) {
        if (bucket[i] !== b) {
          continue;
        }
        const o = i * 4;
        const l = (9 + 9 * d[o + 3]) * (0.7 + 0.15 * b);
        ctx.moveTo(d[o], d[o + 1]);
        ctx.lineTo(d[o] - dx * l, d[o + 1] - dy * l);
      }
      ctx.strokeStyle = `rgba(${night > 0.5 ? '150, 170, 205' : '215, 228, 240'}, ${0.18 + 0.14 * b})`;
      ctx.lineWidth = b === 3 ? 1.3 : 1;
      ctx.stroke();
    }
    this.drawSplashes(ctx, v, quality, dt);
    ctx.restore();
  }

  /** Fog: a pale veil closing in around the player's clear circle. */
  drawFogVeil(ctx: CanvasRenderingContext2D, v: WorldView2D, focusX: number, focusY: number, env: Environment): void {
    if (env.fogVeil < 0.02) {
      return;
    }
    const px = v.ox + focusX * v.ppu;
    const py = v.oy + focusY * v.ppu;
    const clear = env.visibility * 0.45 * v.ppu;
    const far = Math.max(clear + 40, env.visibility * 1.35 * v.ppu);
    const g = ctx.createRadialGradient(px, py, clear, px, py, far);
    g.addColorStop(0, css(env.fogColor, 0));
    g.addColorStop(1, css(env.fogColor, env.fogVeil));
    ctx.fillStyle = g;
    ctx.fillRect(0, 0, v.width, v.height);
  }

  /**
   * Faint silver moonlight on the water toward the moon (medium/high): a soft
   * streak from the player toward the moon's azimuth — longer when the moon is
   * low — with a few glittering wavelets. Drawn over the water before the land
   * and the night tint; nothing at all by day or without a moon.
   */
  drawMoonGlint(ctx: CanvasRenderingContext2D, v: WorldView2D, env: Environment, focusX: number, focusY: number, quality: GraphicsQuality): void {
    const m = env.moonlight;
    if (m < MOON_GLINT_MIN || quality === 'low') {
      return;
    }
    const az = env.moon.azimuth;
    const dx = Math.cos(az);
    const dy = Math.sin(az);
    const span = Math.min(v.width, v.height);
    const low = 1 - Math.min(1, Math.sin(Math.max(0.05, env.moon.elevation)));
    const len = span * (0.26 + 0.3 * low);
    const wid = span * (0.1 - 0.04 * low);
    const cx = v.ox + focusX * v.ppu + dx * len * 0.85;
    const cy = v.oy + focusY * v.ppu + dy * len * 0.85;
    ctx.save();
    ctx.globalCompositeOperation = 'lighter';
    ctx.translate(cx, cy);
    ctx.rotate(az);
    ctx.scale(len, wid);
    const a = MOON_GLINT_ALPHA * m;
    const g = ctx.createRadialGradient(0, 0, 0, 0, 0, 1);
    g.addColorStop(0, css(MOON_GLINT_COLOR, a));
    g.addColorStop(0.5, css(MOON_GLINT_COLOR, a * 0.35));
    g.addColorStop(1, css(MOON_GLINT_COLOR, 0));
    ctx.fillStyle = g;
    ctx.fillRect(-1, -1, 2, 2);
    ctx.scale(1 / len, 1 / wid); // back to px, still rotated along the path
    // Glitter: short dashes across the path, drifting and flickering with the waves.
    const n = quality === 'high' ? 22 : 12;
    ctx.lineCap = 'round';
    ctx.lineWidth = 1.2;
    const time = v.time;
    for (let k = 0; k < n; k++) {
      const h = (k * 0.618034) % 1;
      const along = (((h + time * 0.02 * (1 + h)) % 1) * 2 - 1) * len * 0.9;
      const across = (((k * 0.414214) % 1) - 0.5) * wid * 1.4 * (1 - Math.abs(along) / len);
      const flicker = Math.max(0, Math.sin(time * (1.6 + h * 1.9) + k * 2.3));
      const alpha = 0.55 * m * flicker * flicker * flicker * (1 - Math.abs(along) / len);
      if (alpha < 0.01) {
        continue;
      }
      const half = 2 + 3.5 * ((k * 0.732) % 1);
      ctx.strokeStyle = css(MOON_GLINT_COLOR, alpha);
      ctx.beginPath();
      ctx.moveTo(along, across - half);
      ctx.lineTo(along, across + half);
      ctx.stroke();
    }
    ctx.restore();
  }

  /** Night blue, dusk warmth and overcast grey as one multiply pass. */
  drawTint(ctx: CanvasRenderingContext2D, v: WorldView2D, env: Environment): void {
    const t = env.tint2D;
    if (t[0] > 0.985 && t[1] > 0.985 && t[2] > 0.985) {
      return;
    }
    ctx.save();
    ctx.globalCompositeOperation = 'multiply';
    ctx.fillStyle = css(t);
    ctx.fillRect(0, 0, v.width, v.height);
    ctx.restore();
  }

  /**
   * Warm lit windows in the towns after dusk (drawn after the tint, additive):
   * light spilling from under the eaves at the window spots of both long walls,
   * as in 3D (a cottage has no window over its front door).
   */
  drawWindows(ctx: CanvasRenderingContext2D, v: WorldView2D, towns: readonly TownLayout[], env: Environment): void {
    const on = env.lampsOn;
    if (on < 0.05) {
      return;
    }
    const r = Math.max(1.2, 0.045 * v.ppu);
    ctx.save();
    ctx.globalCompositeOperation = 'lighter';
    for (const town of towns) {
      const sx = v.ox + town.plazaX * v.ppu;
      const sy = v.oy + town.plazaY * v.ppu;
      const reach = (town.radius + 1) * v.ppu;
      if (sx + reach < 0 || sx - reach > v.width || sy + reach < 0 || sy - reach > v.height) {
        continue;
      }
      const seed = hashId(town.portId);
      town.houses.forEach((h, i) => {
        if ((seed + i * 7) % 5 === 0) {
          return; // nobody home
        }
        const ux = Math.cos(h.angle);
        const uy = Math.sin(h.angle);
        const out = h.width / 2 + ROOF_OVERHANG * 0.5;
        for (const side of [1, -1]) {
          for (const spot of WINDOW_SPOTS) {
            if (side === 1 && spot === 0 && h.storeys === 1) {
              continue; // the front door
            }
            const along = spot * h.length;
            const x = v.ox + (h.x + ux * along - uy * out * side) * v.ppu;
            const y = v.oy + (h.y + uy * along + ux * out * side) * v.ppu;
            ctx.fillStyle = `rgba(255, 200, 120, ${0.22 * on})`;
            ctx.beginPath();
            ctx.arc(x, y, r * 3, 0, Math.PI * 2);
            ctx.fill();
            ctx.fillStyle = `rgba(255, 226, 150, ${0.85 * on})`;
            ctx.beginPath();
            ctx.arc(x, y, r, 0, Math.PI * 2);
            ctx.fill();
          }
        }
      });
    }
    ctx.restore();
  }

  /** Lightning bolts at their strike points plus the short screen flash. */
  drawLightning(ctx: CanvasRenderingContext2D, v: WorldView2D, nowMs: number): void {
    if (this.bolts.length) {
      ctx.save();
      ctx.globalCompositeOperation = 'lighter';
      ctx.lineJoin = 'round';
      ctx.lineCap = 'round';
      const height = Math.min(170, v.height * 0.35);
      for (const bolt of this.bolts) {
        const age = (nowMs - bolt.born) / 1000;
        const sx = v.ox + bolt.x * v.ppu;
        const sy = v.oy + bolt.y * v.ppu;
        if (age > BOLT_LIFE || sx < -60 || sx > v.width + 60 || sy < -20 || sy - height > v.height) {
          continue;
        }
        const flicker = Math.sin(age * 70 + bolt.seed) > -0.2 ? 1 : 0.35;
        const alpha = (1 - age / BOLT_LIFE) * flicker * (0.6 + 0.4 * bolt.strength);
        const rand = rng(bolt.seed);
        ctx.beginPath();
        let x = sx + (rand() - 0.5) * 40;
        let y = sy - height;
        ctx.moveTo(x, y);
        const segs = 9;
        let branchX = 0;
        let branchY = 0;
        for (let k = 1; k <= segs; k++) {
          x = k === segs ? sx : x + (rand() - 0.5) * 28;
          y = sy - height + (height * k) / segs;
          ctx.lineTo(x, y);
          if (k === 3) {
            branchX = x;
            branchY = y;
          }
        }
        // One short side branch.
        ctx.moveTo(branchX, branchY);
        let bx = branchX;
        let by = branchY;
        const dir = rand() < 0.5 ? -1 : 1;
        for (let k = 0; k < 3; k++) {
          bx += dir * (8 + rand() * 12);
          by += 10 + rand() * 10;
          ctx.lineTo(bx, by);
        }
        ctx.strokeStyle = `rgba(170, 190, 255, ${0.45 * alpha})`;
        ctx.lineWidth = 6;
        ctx.stroke();
        ctx.strokeStyle = `rgba(255, 255, 255, ${alpha})`;
        ctx.lineWidth = 2;
        ctx.stroke();
        const glow = ctx.createRadialGradient(sx, sy, 0, sx, sy, 42);
        glow.addColorStop(0, `rgba(220, 230, 255, ${0.6 * alpha})`);
        glow.addColorStop(1, 'rgba(220, 230, 255, 0)');
        ctx.fillStyle = glow;
        ctx.fillRect(sx - 42, sy - 42, 84, 84);
      }
      ctx.restore();
    }
    if (this.flash > 0.005) {
      ctx.fillStyle = `rgba(225, 232, 255, ${this.flash})`;
      ctx.fillRect(0, 0, v.width, v.height);
    }
  }

  private ensureDrops(w: number, h: number): void {
    if (w === this.dropsW && h === this.dropsH) {
      return;
    }
    this.dropsW = w;
    this.dropsH = h;
    const d = this.drops;
    for (let i = 0; i < MAX_DROPS; i++) {
      d[i * 4] = Math.random() * w;
      d[i * 4 + 1] = Math.random() * h;
      d[i * 4 + 2] = 0.8 + Math.random() * 0.4;
      d[i * 4 + 3] = Math.random();
    }
  }

  // Raining cells that can reach the view, flattened for the per-drop lookup.
  private collectRainCells(v: WorldView2D, weather: WeatherState | null, ageS: number): void {
    this.rainCellCount = 0;
    this.stratiformRain = weather ? Math.max(0, Math.min(1, weather.rain)) * Math.max(0, Math.min(1, weather.layers?.stratus ?? 0)) : 0;
    if (!weather?.clouds) {
      return;
    }
    const minX = -v.ox / v.ppu;
    const minY = -v.oy / v.ppu;
    const maxX = (v.width - v.ox) / v.ppu;
    const maxY = (v.height - v.oy) / v.ppu;
    for (const cell of weather.clouds) {
      if (!(cell.rain > RAIN_MIN)) {
        continue;
      }
      const x = cloudX(cell, ageS);
      const y = cloudY(cell, ageS);
      if (x + cell.r < minX || x - cell.r > maxX || y + cell.r < minY || y - cell.r > maxY) {
        continue;
      }
      if ((this.rainCellCount + 1) * 4 > this.rainCells.length) {
        const grown = new Float32Array(this.rainCells.length * 2);
        grown.set(this.rainCells);
        this.rainCells = grown;
      }
      const o = this.rainCellCount * 4;
      this.rainCells[o] = x;
      this.rainCells[o + 1] = y;
      this.rainCells[o + 2] = cell.r;
      this.rainCells[o + 3] = cell.rain;
      this.rainCellCount++;
    }
  }

  // Same profile as weather-visuals' cellRainAt, on the pre-filtered cells.
  private rainAt(x: number, y: number): number {
    let r = this.stratiformRain;
    const c = this.rainCells;
    for (let k = 0; k < this.rainCellCount; k++) {
      const o = k * 4;
      const d = Math.hypot(x - c[o], y - c[o + 1]) / c[o + 2];
      if (d < 1.05) {
        const v = c[o + 3] * (1 - smoothstep(0.45, 1.05, d));
        if (v > r) {
          r = v;
        }
      }
    }
    return r;
  }

  // Little rings where heavy rain hits the water.
  private drawSplashes(ctx: CanvasRenderingContext2D, v: WorldView2D, quality: GraphicsQuality, dt: number): void {
    const max = Math.min(MAX_SPLASHES, SPLASHES[quality] ?? 0);
    if (max === 0) {
      return;
    }
    const s = this.splashes;
    // Spawn a few per frame at random spots where it pours.
    for (let k = 0; k < 3; k++) {
      const x = (Math.random() * v.width - v.ox) / v.ppu;
      const y = (Math.random() * v.height - v.oy) / v.ppu;
      if (this.rainAt(x, y) > 0.35) {
        const o = (this.splashCursor % max) * 3;
        this.splashCursor++;
        s[o] = x;
        s[o + 1] = y;
        s[o + 2] = 0;
      }
    }
    ctx.lineWidth = 1;
    for (let i = 0; i < max; i++) {
      const o = i * 3;
      if (s[o + 2] < 0) {
        continue;
      }
      s[o + 2] += dt;
      const t = s[o + 2] / SPLASH_LIFE;
      if (t >= 1) {
        s[o + 2] = -1;
        continue;
      }
      const r = (0.05 + 0.18 * t) * v.ppu;
      ctx.strokeStyle = `rgba(225, 238, 248, ${0.45 * (1 - t)})`;
      ctx.beginPath();
      ctx.ellipse(v.ox + s[o] * v.ppu, v.oy + s[o + 1] * v.ppu, r, r * 0.7, 0, 0, Math.PI * 2);
      ctx.stroke();
    }
  }
}

