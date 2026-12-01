// Sail and kite designs of the board riders (the windsurfers' sails, the
// kiters' canopies): bold colour blocking and clean fades, in a palette built
// round the rider's identity colour, the way production sails and kites are
// printed. Picked deterministically from the boat / rider id, so every client
// shows the same rider the same way, and a rider keeps his colours and his
// pattern family on either board. Renderer-agnostic (no three.js): a design is
// plain data, a palette and layers (polygons, linear gradients, dots) in the
// surface's canonical canvas, which the 3D models paint into one canvas
// texture per design and the 2D view draws straight onto the sail and the
// canopy.
//
// Canonical canvases (px, y down, as a canvas):
// - sail: x = u * 128, y = (1 - v) * 256 with u along the foot (0 at the luff,
//   1 at the clew) and v up the luff (0 along the foot, 1 at the head), i.e.
//   the sail's own affine frame: point = tack + u (clew - tack) + v (head -
//   tack). The sail is the triangle tack (0, 256), clew (128, 256), head
//   (0, 0); the leech is the diagonal between the last two.
// - kite: x = u * 256, y = (1 - v) * 64 with u across the span (0 at the
//   rider's right wingtip, 1 at his left) and v along the chord (0 at the
//   leading edge, 1 at the trailing edge).
// Shapes run on past the surface's edges (the 2D sail's roach and belly, the
// canopy's swept tips): painters clip to the outline.

import { hueFromId } from '../shared/sim-math';

export type BoardSurface = 'sail' | 'kite';

/**
 * The patterns. A rider draws the same one for his sail and his kite (each
 * surface has its own take on it):
 * - fade: a clean gradient (sail: up the luff, along the foot or across; kite: across the span);
 * - split: two-tone, divided by one diagonal (kite: wings against the centre);
 * - stripes: parallel diagonal stripes (kite: mirrored on both halves);
 * - bands: bands along the battens (kite: along the leading edge);
 * - chevron: nested chevrons (sail: pointing at the mast; kite: across the centre);
 * - panel: one big colour block (sail: the leech side; kite: whole panels between struts);
 * - sunburst: rays from the clew / tack (kite: from the middle of the leading edge);
 * - edge: a contrasting luff panel (kite: a leading-edge band);
 * - dots: halftone dots growing toward one end, or big polka dots;
 * - wave: a swoosh dividing two colours, with a ribbon along it.
 */
export const BOARD_PATTERNS = ['fade', 'split', 'stripes', 'bands', 'chevron', 'panel', 'sunburst', 'edge', 'dots', 'wave'] as const;
export type BoardPattern = (typeof BOARD_PATTERNS)[number];

/** Each pattern comes in this many shapes. */
export const PATTERN_VARIANTS = 4;

/** Canonical canvas of each surface (px); the 3D textures are painted at this size. */
export const DESIGN_CANVAS: Readonly<Record<BoardSurface, { readonly width: number; readonly height: number }>> = {
  sail: { width: 128, height: 256 },
  kite: { width: 256, height: 64 },
};

/** Kite wingtip panels: white (the classic look), the palette's detail colour, or the pattern carried out to the tips. */
export type KiteTips = 'white' | 'detail' | 'none';

export interface BoardDesign {
  /** Same key, same look: textures and 2D paths are shared by it. */
  readonly key: string;
  readonly surface: BoardSurface;
  readonly pattern: BoardPattern;
  /** Shape of the pattern, 0 .. PATTERN_VARIANTS - 1. */
  readonly variant: number;
  /** Name of the palette scheme the colours come from. */
  readonly scheme: string;
  /** The rider's identity colour (the 2D flag's / 3D burgee's hue, `hsl(h, 82%, 56%)`): always `colors[0]` or `colors[1]`. */
  readonly identity: string;
  /** Base (fills the cloth first), accent (the big shapes), detail (pinstripes, small shapes). */
  readonly colors: readonly [string, string, string];
  /** Kite wingtip panels (sails: 'none'). */
  readonly tips: KiteTips;
  /** Kite inflated tubes (leading edge and struts). */
  readonly tube: string;
}

/** A filled polygon: x, y pairs (canonical px). */
export interface PolyLayer {
  readonly kind: 'poly';
  readonly color: string;
  readonly pts: readonly number[];
}

/** One colour stop of a gradient: offset 0..1 and colour. */
export type GradStop = readonly [number, string];

/**
 * A linear gradient from (x0, y0) to (x1, y1) (canonical px) over a polygon,
 * or over everything when `pts` is null. Kite gradients only ever run across
 * the span (y0 = y1). `color` stands in for the gradient where it cannot be
 * drawn (a canopy seen edge-on).
 */
export interface GradLayer {
  readonly kind: 'grad';
  readonly x0: number;
  readonly y0: number;
  readonly x1: number;
  readonly y1: number;
  readonly stops: readonly GradStop[];
  readonly pts: readonly number[] | null;
  readonly color: string;
}

/**
 * Round dots: per dot its centre and two half axes (cx, cy, ax, ay, bx, by,
 * canonical px), the dot being the points c + cos(t) a + sin(t) b: a circle
 * on the cloth, whatever the canvas's aspect.
 */
export interface DotsLayer {
  readonly kind: 'dots';
  readonly color: string;
  readonly dots: readonly number[];
}

export type DesignLayer = PolyLayer | GradLayer | DotsLayer;

/** Kite bays used for wingtips and panels: u of the wingtips and the struts between them, right tip to left. */
export type KiteBays = readonly number[];

// ---- colour ------------------------------------------------------------------------------

/** Neutrals the palettes pair with the identity colour. */
const WHITE = '#f3f5f7';
const CHARCOAL = '#1f262f';
const NAVY = '#172a52';
const SILVER = '#b3bcc6';
/** Kite wingtips and tubes. */
const TIP_WHITE = '#f4f6f8';
export const KITE_TUBE_DARK = '#20262d';
export const KITE_TUBE_LIGHT = '#e6eaee';
/** Base and accent closer than this (WCAG contrast ratio) get the detail colour in place of the one that is not the identity, if that reads better. */
const MIN_CONTRAST = 1.45;

function hex2(n: number): string {
  const v = Math.round(Math.min(1, Math.max(0, n)) * 255);
  return (v < 16 ? '0' : '') + v.toString(16);
}

/** '#rrggbb' of an HSL colour (hue in degrees, saturation / lightness 0..1), exactly as CSS `hsl()` gives it. */
export function hslHex(h: number, s: number, l: number): string {
  const hue = ((h % 360) + 360) % 360;
  const a = s * Math.min(l, 1 - l);
  const f = (n: number): number => {
    const k = (n + hue / 30) % 12;
    return l - a * Math.max(-1, Math.min(k - 3, 9 - k, 1));
  };
  return '#' + hex2(f(0)) + hex2(f(8)) + hex2(f(4));
}

/** The identity colour of a boat / rider: the 2D flag's `hsl(hueFromId, 82%, 56%)`. */
export function identityColor(id: string): string {
  return hslHex(hueFromId(id), 0.82, 0.56);
}

/** r, g, b 0..1 of '#rrggbb'. */
export function rgbOf(hex: string): [number, number, number] {
  const n = parseInt(hex.slice(1, 7), 16);
  return [((n >> 16) & 255) / 255, ((n >> 8) & 255) / 255, (n & 255) / 255];
}

/** WCAG relative luminance of '#rrggbb'. */
export function luminance(hex: string): number {
  const lin = (c: number) => (c <= 0.04045 ? c / 12.92 : Math.pow((c + 0.055) / 1.055, 2.4));
  const [r, g, b] = rgbOf(hex);
  return 0.2126 * lin(r) + 0.7152 * lin(g) + 0.0722 * lin(b);
}

/** WCAG contrast ratio of two colours (1 = the same .. 21 = black on white). */
export function contrast(a: string, b: string): number {
  const la = luminance(a);
  const lb = luminance(b);
  return (Math.max(la, lb) + 0.05) / (Math.min(la, lb) + 0.05);
}

/** A strong partner hue (lightness evened out: yellows are darker, blues lighter for the same weight). */
function partner(h: number): string {
  const hue = ((h % 360) + 360) % 360;
  const l = hue >= 40 && hue <= 75 ? 0.52 : hue >= 205 && hue <= 275 ? 0.6 : 0.55;
  return hslHex(hue, 0.8, l);
}

/** Deep shade and pale tint of a hue. */
function deep(h: number): string {
  return hslHex(h, 0.7, 0.26);
}

function tint(h: number): string {
  return hslHex(h, 0.85, 0.84);
}

interface Scheme {
  readonly name: string;
  /** Base, accent, detail for identity hue `h` (colour `id`) and a harmonious partner hue `p`. */
  readonly make: (h: number, id: string, p: number) => [string, string, string];
}

/** Partner hues, as offsets from the identity hue: complement, split complements, triad, analogous. */
const PARTNER_OFFSETS: readonly number[] = [180, 150, 210, 120, 240, 38, -38];

/**
 * Palette schemes. The identity colour is the base (most of the cloth) in the
 * first five and the accent (the big shapes) in the other seven, so a rider is
 * always recognisable by it, while riders of one hue (a town's locals, whose
 * ids differ in a digit) still come in many colours.
 */
const SCHEMES: readonly Scheme[] = [
  { name: 'bold', make: (_h, id) => [id, WHITE, CHARCOAL] },
  { name: 'ink', make: (_h, id) => [id, CHARCOAL, WHITE] },
  { name: 'tonal', make: (h, id) => [id, deep(h), tint(h)] },
  { name: 'pop', make: (_h, id, p) => [id, partner(p), WHITE] },
  { name: 'duet', make: (_h, id, p) => [id, partner(p), CHARCOAL] },
  { name: 'clean', make: (_h, id) => [WHITE, id, CHARCOAL] },
  { name: 'stealth', make: (_h, id) => [CHARCOAL, id, WHITE] },
  { name: 'navy', make: (_h, id) => [NAVY, id, WHITE] },
  { name: 'silver', make: (_h, id) => [SILVER, id, CHARCOAL] },
  { name: 'deep', make: (_h, id, p) => [hslHex(p, 0.62, 0.3), id, WHITE] },
  { name: 'bright', make: (_h, id, p) => [partner(p), id, CHARCOAL] },
  { name: 'pastel', make: (_h, id, p) => [tint(p), id, CHARCOAL] },
];

/** Schemes before this one have the identity colour as their base. */
const ACCENT_SCHEMES_FROM = 5;

/** Keeps base and accent apart (see MIN_CONTRAST); the identity colour keeps its role. */
function settle(colors: [string, string, string], identityRole: 0 | 1): [string, string, string] {
  const [c0, c1, c2] = colors;
  if (contrast(c0, c1) >= MIN_CONTRAST) {
    return colors;
  }
  if (identityRole === 1) {
    return contrast(c2, c1) > contrast(c0, c1) ? [c2, c1, c0] : colors;
  }
  return contrast(c0, c2) > contrast(c0, c1) ? [c0, c2, c1] : colors;
}

// ---- picking -------------------------------------------------------------------------------

/** 32-bit hash of a string (FNV-1a, finished with murmur3's mix): ids that differ in one character land far apart. */
function seedOf(text: string): number {
  let h = 0x811c9dc5;
  for (let i = 0; i < text.length; i++) {
    h ^= text.charCodeAt(i);
    h = Math.imul(h, 0x01000193);
  }
  h ^= h >>> 16;
  h = Math.imul(h, 0x85ebca6b);
  h ^= h >>> 13;
  h = Math.imul(h, 0xc2b2ae35);
  h ^= h >>> 16;
  return h >>> 0;
}

/** Small seeded generator (mulberry32): 0..1. */
function random(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** Designs already worked out, per surface (by id); the oldest go first past this many. */
const MAX_CACHED = 512;
const DESIGNS: Readonly<Record<BoardSurface, Map<string, BoardDesign>>> = { sail: new Map(), kite: new Map() };

/**
 * The design of rider `id`'s sail or kite: the same for the same id on every
 * client. Palette and pattern come from the id alone (a rider keeps them on
 * either board), the pattern's shape and the kite's tips and tubes from the
 * id and the surface. Cached: cheap to ask for every frame.
 */
export function boardDesign(id: string, surface: BoardSurface): BoardDesign {
  const cache = DESIGNS[surface];
  let d = cache.get(id);
  if (!d) {
    d = pickBoardDesign(id, surface);
    if (cache.size >= MAX_CACHED) {
      const oldest = cache.keys().next().value;
      if (oldest !== undefined) {
        cache.delete(oldest);
      }
    }
    cache.set(id, d);
  }
  return d;
}

/** Works a design out afresh (no cache): {@link boardDesign} is the one to use. */
export function pickBoardDesign(id: string, surface: BoardSurface): BoardDesign {
  const hue = hueFromId(id);
  const identity = hslHex(hue, 0.82, 0.56);
  // Palette and pattern: the rider's own (both boards).
  const look = random(seedOf(id));
  const schemeIndex = Math.floor(look() * SCHEMES.length);
  const pattern = BOARD_PATTERNS[Math.floor(look() * BOARD_PATTERNS.length)];
  const scheme = SCHEMES[schemeIndex];
  const identityRole: 0 | 1 = schemeIndex < ACCENT_SCHEMES_FROM ? 0 : 1;
  const partnerHue = hue + PARTNER_OFFSETS[Math.floor(look() * PARTNER_OFFSETS.length)];
  const colors = settle(scheme.make(hue, identity, partnerHue), identityRole);
  // Shape of the pattern, tips and tubes: per board.
  const shape = random(seedOf(surface + ':' + id));
  const variant = Math.floor(shape() * PATTERN_VARIANTS);
  const tipsRoll = shape();
  const tubeRoll = shape();
  const tips: KiteTips = surface !== 'kite' ? 'none' : tipsRoll < 0.45 ? 'white' : tipsRoll < 0.65 ? 'detail' : 'none';
  // Light tubes now and then, only where they stand out from the cloth.
  const tube = surface === 'kite' && tubeRoll < 0.25 && luminance(colors[0]) < 0.4 ? KITE_TUBE_LIGHT : KITE_TUBE_DARK;
  const key = `${surface}:${pattern}:${variant}:${scheme.name}:${colors.join('')}:${tips}:${tube}`;
  return { key, surface, pattern, variant, scheme: scheme.name, identity, colors: [colors[0], colors[1], colors[2]], tips, tube };
}

// ---- layers --------------------------------------------------------------------------------

/**
 * The sail's shape (luff = 1, as the 2D and 3D rigs: a 1.9 m wishbone on a
 * 4.6 m mast, the clew at 30% of its height): the foot runs aft this far and
 * rises this much to the clew.
 */
const SAIL_FOOT = 0.41;
const SAIL_CLEW_RISE = 0.3;

/** Canonical sail canvas px of a point in the sail's shape (X aft along the boom, Y up the mast, luff = 1). */
export function sailCanvasPoint(x: number, y: number): [number, number] {
  const u = x / SAIL_FOOT;
  return [u * DESIGN_CANVAS.sail.width, (1 - (y - SAIL_CLEW_RISE * u)) * DESIGN_CANVAS.sail.height];
}

/**
 * On the kite's canvas a px down the chord covers ~1.2 times more cloth than
 * a px across the span (7 m of arc on 256 px, 2.1 m of chord on 64): a round
 * dot is this much shorter in px down the chord than across.
 */
const KITE_PX_ASPECT = 0.83;

/** Sail split lines: v at the luff, v at the clew's vertical, block below (else above) the line. */
const SAIL_SPLITS: readonly (readonly [number, number, boolean])[] = [
  [0.56, 0.04, false],
  [0.34, 0.5, false],
  [0.78, -0.18, false],
  [0.5, 0.2, true],
];

/** Sail panel lines: u at the head, u at the foot, block forward (else aft) of the line. */
const SAIL_PANELS: readonly (readonly [number, number, boolean])[] = [
  [0.04, 0.62, false],
  [0.2, 0.45, false],
  [-0.1, 0.38, false],
  [0.1, 0.7, true],
];

/** Kite split diagonals: leading-edge and trailing-edge offset from the centre (0.5 - u). */
const KITE_SPLITS: readonly (readonly [number, number])[] = [
  [0.16, 0.3],
  [0.24, 0.38],
  [0.1, 0.24],
  [0.14, 0.26],
];

const layerCache = new WeakMap<BoardDesign, Map<KiteBays | null, readonly DesignLayer[]>>();

/** Kite bays of a canopy whose wingtips and struts sit at these span stations out of `segments`. */
export function kiteBays(stations: readonly number[], segments: number): KiteBays {
  return stations.map((s) => s / segments);
}

/** Default kite bays (wingtips and five struts evenly spread), for a design painted without a canopy of its own. */
const EVEN_BAYS: KiteBays = [0, 1 / 6, 2 / 6, 3 / 6, 4 / 6, 5 / 6, 1];

/**
 * The layers of a design, in painting order over a base fill of
 * `colors[0]` (canonical px). Kites take the canopy's bays (wingtips and
 * struts, as u right tip -> left tip), so panels follow its seams. Cached per
 * design and bays (pass the same bays array every time).
 */
export function designLayers(design: BoardDesign, bays: KiteBays | null = null): readonly DesignLayer[] {
  let byBays = layerCache.get(design);
  if (!byBays) {
    byBays = new Map();
    layerCache.set(design, byBays);
  }
  const key = design.surface === 'kite' ? bays : null;
  let layers = byBays.get(key);
  if (!layers) {
    const b = new LayerBuilder(DESIGN_CANVAS[design.surface].width, DESIGN_CANVAS[design.surface].height);
    if (design.surface === 'sail') {
      sailLayers(b, design);
    } else {
      kiteLayers(b, design, key && key.length >= 3 ? key : EVEN_BAYS);
    }
    layers = b.layers;
    byBays.set(key, layers);
  }
  return layers;
}

/** Collects layers given in the surface's (u, v), stored in canonical px. */
class LayerBuilder {
  readonly layers: DesignLayer[] = [];

  constructor(
    readonly w: number,
    readonly h: number,
  ) {}

  /** Polygon from u, v pairs. */
  poly(color: string, uv: readonly number[]): void {
    this.layers.push({ kind: 'poly', color, pts: this.px(uv) });
  }

  /**
   * Gradient whose offset is the linear function g = a u + b v + c (0 at
   * the first stop, 1 at the last), over a polygon (u, v pairs) or everything.
   */
  grad(a: number, b: number, c: number, stops: readonly GradStop[], uv: readonly number[] | null): void {
    // In px: g = gx x + gy y + g0; from P0 (g = 0) to P1 (g = 1) along the gradient of g.
    const gx = a / this.w;
    const gy = -b / this.h;
    const g0 = b + c;
    const n2 = gx * gx + gy * gy;
    const x0 = (-g0 * gx) / n2;
    const y0 = (-g0 * gy) / n2;
    this.layers.push({
      kind: 'grad',
      x0,
      y0,
      x1: x0 + gx / n2,
      y1: y0 + gy / n2,
      stops,
      pts: uv ? this.px(uv) : null,
      color: stops[Math.floor(stops.length / 2)][1],
    });
  }

  /** Dots: centre u, v and the two half axes as du, dv vectors (u, v units). */
  dots(color: string, dots: readonly number[]): void {
    const out: number[] = [];
    for (let i = 0; i + 5 < dots.length; i += 6) {
      out.push(dots[i] * this.w, (1 - dots[i + 1]) * this.h, dots[i + 2] * this.w, -dots[i + 3] * this.h, dots[i + 4] * this.w, -dots[i + 5] * this.h);
    }
    if (out.length > 0) {
      this.layers.push({ kind: 'dots', color, dots: out });
    }
  }

  private px(uv: readonly number[]): number[] {
    const out: number[] = [];
    for (let i = 0; i + 1 < uv.length; i += 2) {
      out.push(uv[i] * this.w, (1 - uv[i + 1]) * this.h);
    }
    return out;
  }
}

function smoothstep(e0: number, e1: number, x: number): number {
  const t = Math.min(1, Math.max(0, (x - e0) / (e1 - e0)));
  return t * t * (3 - 2 * t);
}

/** Box every shape is cut to (u, v): well past the surface, where the clip trims it. */
const LO = -0.4;
const HI = 1.4;

// ---- sail ---------------------------------------------------------------------------------

/** Sail point (u, v) of a point in the sail's own shape (X aft along the boom, Y up the mast, luff = 1). */
function sailUv(x: number, y: number, out: number[]): number[] {
  const u = x / SAIL_FOOT;
  out.push(u, y - SAIL_CLEW_RISE * u);
  return out;
}

/** Polygon given in the sail's own shape (X, Y pairs). */
function sailShape(xy: readonly number[]): number[] {
  const out: number[] = [];
  for (let i = 0; i + 1 < xy.length; i += 2) {
    sailUv(xy[i], xy[i + 1], out);
  }
  return out;
}

/** Band between heights y0 and y1 up the mast, level as the battens. */
function sailLevel(y0: number, y1: number): number[] {
  return sailShape([-0.3, y0, 0.7, y0, 0.7, y1, -0.3, y1]);
}

/** Band between the lines v = c0 + m u and v = c1 + m u. */
function sailStripe(c0: number, c1: number, m: number): number[] {
  return [LO, c0 + m * LO, HI, c0 + m * HI, HI, c1 + m * HI, LO, c1 + m * LO];
}

/**
 * Gradient in the sail's own shape: offset 0 at (x0, y0), 1 at (x1, y1),
 * level across the line between them (sail units, luff = 1).
 */
function sailGrad(b: LayerBuilder, x0: number, y0: number, x1: number, y1: number, stops: readonly GradStop[], uv: readonly number[] | null): void {
  const dx = x1 - x0;
  const dy = y1 - y0;
  const n2 = dx * dx + dy * dy;
  // g = ((X - x0) dx + (Y - y0) dy) / n2 with X = F u, Y = R u + v.
  b.grad((dx * SAIL_FOOT + dy * SAIL_CLEW_RISE) / n2, dy / n2, -(x0 * dx + y0 * dy) / n2, stops, uv);
}

/** Chevron band in the sail's shape: apex (ax, ay), arms back to dx aft and dy up / down, `t` thick (aft). */
function sailChevron(ax: number, ay: number, dx: number, dy: number, t: number): number[] {
  return sailShape([ax, ay, ax + dx, ay + dy, ax + dx + t, ay + dy, ax + t, ay, ax + dx + t, ay - dy, ax + dx, ay - dy]);
}

/** Inverted chevron (pointing at the head) in the sail's shape: apex (ax, ay), arms down dx fore and aft, dy down, `t` thick (down). */
function sailPeak(ax: number, ay: number, dx: number, dy: number, t: number): number[] {
  return sailShape([ax - dx, ay - dy, ax, ay, ax + dx, ay - dy, ax + dx, ay - dy - t, ax, ay - t, ax - dx, ay - dy - t]);
}

/** Rays (wedges) from (ox, oy) in the sail's shape, from angle a0 to a1 (rad), `n` slots, every `every`-th from `first` filled. */
function sailRays(ox: number, oy: number, a0: number, a1: number, n: number, pick: (k: number) => boolean): number[][] {
  const out: number[][] = [];
  const r = 3;
  for (let k = 0; k < n; k++) {
    if (!pick(k)) {
      continue;
    }
    const t0 = a0 + ((a1 - a0) * k) / n;
    const t1 = a0 + ((a1 - a0) * (k + 1)) / n;
    out.push(sailShape([ox, oy, ox + r * Math.cos(t0), oy + r * Math.sin(t0), ox + r * Math.cos(t1), oy + r * Math.sin(t1)]));
  }
  return out;
}

/** Curve v = c + amp sin(2 pi f u + phase) across the sail, then closed along v = `to` (u, v pairs). */
function sailWave(c: number, amp: number, f: number, phase: number, to: number, shift = 0): number[] {
  const out: number[] = [];
  const n = 28;
  for (let i = 0; i <= n; i++) {
    const u = LO + ((HI - LO) * i) / n;
    out.push(u, c + shift + amp * Math.sin(2 * Math.PI * f * u + phase));
  }
  out.push(HI, to, LO, to);
  return out;
}

/** Ribbon between the wave and the wave moved by `t` (u, v pairs). */
function sailRibbon(c: number, amp: number, f: number, phase: number, t: number): number[] {
  const out: number[] = [];
  const n = 28;
  for (let i = 0; i <= n; i++) {
    const u = LO + ((HI - LO) * i) / n;
    out.push(u, c + amp * Math.sin(2 * Math.PI * f * u + phase));
  }
  for (let i = n; i >= 0; i--) {
    const u = LO + ((HI - LO) * i) / n;
    out.push(u, c + t + amp * Math.sin(2 * Math.PI * f * u + phase));
  }
  return out;
}

/**
 * Halftone dots over the sail (only where it is), on a staggered grid of
 * pitch `s` (sail units): radius s / 2 * size(u, v), the smallest left out.
 */
function sailHalftone(s: number, size: (u: number, v: number) => number): number[] {
  const out: number[] = [];
  const uv: number[] = [];
  let row = 0;
  for (let y = s / 2; y < 1.05; y += s * 0.87, row++) {
    for (let x = (row % 2) * (s / 2) + s / 4; x < SAIL_FOOT + s; x += s) {
      uv.length = 0;
      sailUv(x, y, uv);
      const [u, v] = uv;
      if (u < -0.02 || v < -0.02 || u + v > 1.02) {
        continue;
      }
      const r = (s / 2) * size(u, v);
      if (r < 0.004) {
        continue;
      }
      // A round dot in the sail's shape: half axes (r, 0) and (0, r) as (du, dv).
      out.push(u, v, r / SAIL_FOOT, (-SAIL_CLEW_RISE * r) / SAIL_FOOT, 0, r);
    }
  }
  return out;
}

function sailLayers(b: LayerBuilder, d: BoardDesign): void {
  const [c0, c1, c2] = d.colors;
  const v = d.variant;
  switch (d.pattern) {
    case 'fade': {
      if (v === 0) {
        sailGrad(b, 0, 0.05, 0, 0.95, [[0, c0], [1, c1]], null);
      } else if (v === 1) {
        sailGrad(b, 0, 0, 0, 1, [[0, c0], [0.55, c1], [1, c2]], null);
      } else if (v === 2) {
        sailGrad(b, 0, 0.5, SAIL_FOOT, 0.5, [[0.05, c1], [0.9, c0]], null);
      } else {
        sailGrad(b, SAIL_FOOT, SAIL_CLEW_RISE, 0, 1, [[0, c1], [1, c0]], null);
      }
      break;
    }
    case 'split': {
      // Line through the luff at `a` and the clew's vertical at `e` (u, v).
      const [a, e, below] = SAIL_SPLITS[v];
      const m = e - a;
      const line = (dv: number): number[] => [LO, a + m * LO + dv, HI, a + m * HI + dv];
      const upper = [...line(0), HI, 3, LO, 3];
      const lower = [...line(0), HI, -3, LO, -3];
      if (v === 2) {
        sailGrad(b, 0, 0.45, 0, 1, [[0, c1], [1, c2]], upper);
      } else {
        b.poly(c1, below ? lower : upper);
      }
      if (v === 0) {
        b.poly(c2, sailStripe(a - 0.028, a, m));
      } else if (v === 1) {
        b.poly(c2, sailStripe(a + 0.035, a + 0.055, m));
      } else if (v === 3) {
        b.poly(c2, sailStripe(a + 0.03, a + 0.05, m));
        b.poly(c2, sailStripe(a + 0.075, a + 0.087, m));
      }
      break;
    }
    case 'stripes': {
      // (lower edge v at the luff, width, colour) along v = c + m u.
      const sets: readonly (readonly [number, readonly (readonly [number, number, string])[]])[] = [
        [-0.55, [[0.44, 0.11, c1], [0.585, 0.04, c2], [0.66, 0.11, c1]]],
        [0.1, [[0.16, 0.13, c1], [0.34, 0.05, c2], [0.44, 0.13, c1]]],
        [-1.35, [[0.55, 0.12, c1], [0.74, 0.05, c2], [0.86, 0.12, c1], [1.05, 0.05, c2]]],
        [-0.4, [[0.36, 0.025, c2], [0.4, 0.22, c1], [0.645, 0.025, c2]]],
      ];
      const [m, stripes] = sets[v];
      for (const [c, w, color] of stripes) {
        b.poly(color, sailStripe(c, c + w, m));
      }
      break;
    }
    case 'bands': {
      if (v === 0) {
        b.poly(c1, sailLevel(0.72, 3));
        b.poly(c2, sailLevel(0.665, 0.69));
      } else if (v === 1) {
        for (const [y0, y1] of [[0.26, 0.31], [0.4, 0.48], [0.57, 0.68], [0.77, 3]]) {
          b.poly(c1, sailLevel(y0, y1));
        }
      } else if (v === 2) {
        b.poly(c1, sailLevel(-3, 0.36));
        b.poly(c2, sailLevel(0.4, 0.42));
        b.poly(c2, sailLevel(0.84, 3));
      } else {
        b.poly(c1, sailLevel(0.38, 0.64));
        b.poly(c2, sailLevel(0.32, 0.345));
        b.poly(c2, sailLevel(0.675, 0.7));
      }
      break;
    }
    case 'chevron': {
      if (v === 0) {
        b.poly(c1, sailChevron(0.04, 0.46, 0.34, 0.25, 0.08));
        b.poly(c2, sailChevron(0.17, 0.46, 0.34, 0.25, 0.03));
      } else if (v === 1) {
        b.poly(c1, sailChevron(0.03, 0.5, 0.3, 0.24, 0.07));
        b.poly(c1, sailChevron(0.13, 0.5, 0.3, 0.24, 0.05));
        b.poly(c1, sailChevron(0.21, 0.5, 0.3, 0.24, 0.03));
      } else if (v === 2) {
        // Pointing at the head, inside the narrowing sail.
        b.poly(c1, sailPeak(0.07, 0.76, 0.36, 0.34, 0.09));
        b.poly(c2, sailPeak(0.07, 0.62, 0.36, 0.34, 0.035));
      } else {
        // A big arrowhead, a pinstripe chevron running ahead of it.
        b.poly(c1, sailShape([0.12, 0.42, 0.7, 0.92, 0.7, -0.08]));
        b.poly(c2, sailChevron(0.05, 0.42, 0.58, 0.5, 0.025));
      }
      break;
    }
    case 'panel': {
      // Line from (u at the head, v = 1) to (u at the foot, v = 0); `fore` = the block lies forward of it.
      const [top, foot, fore] = SAIL_PANELS[v];
      const at = (vv: number) => foot + (top - foot) * vv;
      const aft = [at(LO), LO, 3, LO, 3, HI, at(HI), HI];
      const forward = [at(LO), LO, -3, LO, -3, HI, at(HI), HI];
      if (v === 1) {
        sailGrad(b, 0, 0.1, 0, 0.8, [[0, c1], [1, c2]], aft);
      } else {
        b.poly(c1, fore ? forward : aft);
      }
      if (v === 2) {
        b.poly(c2, sailLevel(0.84, 3));
      } else {
        const side = fore ? 1 : -1;
        b.poly(c2, [at(LO), LO, at(LO) + side * 0.03, LO, at(HI) + side * 0.03, HI, at(HI), HI]);
      }
      break;
    }
    case 'sunburst': {
      const clewX = SAIL_FOOT;
      const clewY = SAIL_CLEW_RISE;
      const deg = Math.PI / 180;
      if (v === 0) {
        sailRays(clewX, clewY, 108 * deg, 228 * deg, 11, (k) => k % 2 === 0).forEach((p) => b.poly(c1, p));
      } else if (v === 1) {
        sailRays(0, 0, 24 * deg, 98 * deg, 9, (k) => k % 2 === 1).forEach((p) => b.poly(c1, p));
      } else if (v === 2) {
        sailRays(clewX, clewY, 108 * deg, 228 * deg, 7, (k) => k % 2 === 0).forEach((p) => b.poly(c1, p));
        sailRays(clewX, clewY, 108 * deg, 228 * deg, 21, (k) => k % 3 === 2).forEach((p) => b.poly(c2, p));
      } else {
        sailRays(0.2, -0.32, 58 * deg, 122 * deg, 13, (k) => k % 2 === 0).forEach((p) => b.poly(c1, p));
      }
      break;
    }
    case 'edge': {
      if (v === 0) {
        b.poly(c1, [LO, LO, 0.2, LO, 0.2, HI, LO, HI]);
        b.poly(c2, [0.2, LO, 0.226, LO, 0.226, HI, 0.2, HI]);
      } else if (v === 1) {
        // Wide at the foot, narrow at the head.
        const at = (vv: number) => 0.42 - 0.32 * vv;
        b.poly(c1, [LO, LO, at(LO), LO, at(HI), HI, LO, HI]);
        b.poly(c2, [at(LO), LO, at(LO) + 0.025, LO, at(HI) + 0.025, HI, at(HI), HI]);
      } else if (v === 2) {
        sailGrad(b, 0, 0.1, 0, 0.9, [[0, c1], [1, c2]], [LO, LO, 0.24, LO, 0.24, HI, LO, HI]);
      } else {
        b.poly(c1, [LO, LO, 0.15, LO, 0.15, HI, LO, HI]);
        b.poly(c2, [0.15, LO, 0.18, LO, 0.18, HI, 0.15, HI]);
        b.poly(c1, [0.2, LO, 0.245, LO, 0.245, HI, 0.2, HI]);
      }
      break;
    }
    case 'dots': {
      if (v === 0) {
        b.dots(c1, sailHalftone(0.06, (_u, vv) => smoothstep(0.25, 0.85, vv)));
        b.poly(c1, sailLevel(0.9, 3));
      } else if (v === 1) {
        b.dots(c1, sailHalftone(0.06, (u, vv) => smoothstep(0.15, 0.85, u + 0.4 * vv)));
        // Solid along the leech, where the dots run together.
        b.poly(c1, [0.94 - LO, LO, 3, LO, 3, HI, 0.94 - HI, HI]);
      } else if (v === 2) {
        b.dots(c1, sailHalftone(0.06, (_u, vv) => 1 - smoothstep(0.08, 0.6, vv)));
        b.poly(c1, sailLevel(-3, 0.07));
      } else {
        b.dots(c1, sailHalftone(0.12, () => 0.55));
        b.poly(c2, sailLevel(0.2, 0.225));
      }
      break;
    }
    case 'wave': {
      if (v === 0) {
        b.poly(c1, sailWave(0.5, 0.08, 1, 0, 3));
        b.poly(c2, sailRibbon(0.5, 0.08, 1, 0, -0.03));
      } else if (v === 1) {
        b.poly(c1, sailWave(0.42, 0.12, 0.8, 1.2, 3));
        b.poly(c2, sailRibbon(0.42, 0.12, 0.8, 1.2, 0.04));
      } else if (v === 2) {
        sailGrad(b, 0, 0.45, 0, 1, [[0, c1], [1, c2]], sailWave(0.58, 0.06, 1.6, 2.4, 3));
      } else {
        b.poly(c1, sailWave(0.38, 0.1, 1.1, 0.6, -3));
        b.poly(c2, sailRibbon(0.38, 0.1, 1.1, 0.6, 0.03));
      }
      break;
    }
  }
}

// ---- kite ---------------------------------------------------------------------------------

/** Mirror of a (u, v) polygon about the canopy's centre. */
function mirrored(uv: readonly number[]): number[] {
  const out: number[] = [];
  for (let i = 0; i + 1 < uv.length; i += 2) {
    out.push(1 - uv[i], uv[i + 1]);
  }
  return out;
}

/** Shape on both halves of the canopy (given on the right half: u < 0.5). */
function both(b: LayerBuilder, color: string, uv: readonly number[]): void {
  b.poly(color, uv);
  b.poly(color, mirrored(uv));
}

/** Kite box (u, v): past the wingtips and the chord, where the clip trims it. */
const KU0 = -0.2;
const KU1 = 1.2;
const KV0 = -0.5;
const KV1 = 1.5;

/** Right-half diagonal stripe from the leading edge `lead` inboard of the centre to the trailing edge `trail` (both as 0.5 - u), `w` wide toward the tip. */
function kiteDiagonal(lead: number, trail: number, w: number): number[] {
  const at = (v: number) => 0.5 - lead - (trail - lead) * v;
  return [at(KV0), KV0, at(KV0) - w, KV0, at(KV1) - w, KV1, at(KV1), KV1];
}

/** Right wing outboard of the diagonal from `lead` (leading edge) to `trail` (trailing edge), as 0.5 - u. */
function kiteWing(lead: number, trail: number): number[] {
  const at = (v: number) => 0.5 - lead - (trail - lead) * v;
  return [at(KV0), KV0, KU0, KV0, KU0, KV1, at(KV1), KV1];
}

/** Band across the span between v0 and v1. */
function kiteBand(v0: number, v1: number): number[] {
  return [KU0, v0, KU1, v0, KU1, v1, KU0, v1];
}

/** Chevron band v = apex + k |u - 0.5| (k < 0: pointing back) `t` thick toward the trailing edge. */
function kiteChevron(apex: number, k: number, t: number): number[] {
  const far = apex + k * (0.5 - KU0);
  return [KU0, far, 0.5, apex, KU1, far, KU1, far + t, 0.5, apex + t, KU0, far + t];
}

/** Region behind (`behind`) or ahead of the chevron line v = apex + k |u - 0.5|. */
function kiteChevronSide(apex: number, k: number, behind: boolean): number[] {
  const far = apex + k * (0.5 - KU0);
  const edge = behind ? 4 : -4;
  return [KU0, far, 0.5, apex, KU1, far, KU1, edge, KU0, edge];
}

/** Curve v = c + amp cos(2 pi f (u - 0.5) + phase) across the span, closed along v = `to`. */
function kiteWave(c: number, amp: number, f: number, phase: number, to: number): number[] {
  const out: number[] = [];
  const n = 26;
  for (let i = 0; i <= n; i++) {
    const u = KU0 + ((KU1 - KU0) * i) / n;
    out.push(u, c + amp * Math.cos(2 * Math.PI * f * (u - 0.5) + phase));
  }
  out.push(KU1, to, KU0, to);
  return out;
}

function kiteRibbon(c: number, amp: number, f: number, phase: number, t: number): number[] {
  const out: number[] = [];
  const n = 26;
  for (let i = 0; i <= n; i++) {
    const u = KU0 + ((KU1 - KU0) * i) / n;
    out.push(u, c + amp * Math.cos(2 * Math.PI * f * (u - 0.5) + phase));
  }
  for (let i = n; i >= 0; i--) {
    const u = KU0 + ((KU1 - KU0) * i) / n;
    out.push(u, c + t + amp * Math.cos(2 * Math.PI * f * (u - 0.5) + phase));
  }
  return out;
}

/** Leading-edge band reaching back to v = depth(u). */
function kiteEdge(depth: (u: number) => number): number[] {
  const out: number[] = [KU0, KV0, KU1, KV0];
  const n = 24;
  for (let i = n; i >= 0; i--) {
    const u = KU0 + ((KU1 - KU0) * i) / n;
    out.push(u, depth(u));
  }
  return out;
}

/** Strip between depth(u) and depth(u) + t. */
function kiteEdgeLine(depth: (u: number) => number, t: number): number[] {
  const out: number[] = [];
  const n = 24;
  for (let i = 0; i <= n; i++) {
    const u = KU0 + ((KU1 - KU0) * i) / n;
    out.push(u, depth(u));
  }
  for (let i = n; i >= 0; i--) {
    const u = KU0 + ((KU1 - KU0) * i) / n;
    out.push(u, depth(u) + t);
  }
  return out;
}

/** Rays from (ou, ov) at angles a0..a1 (rad, on the canonical canvas's px, y down), `n` slots, the picked ones. */
function kiteRays(b: LayerBuilder, ou: number, ov: number, a0: number, a1: number, n: number, pick: (k: number) => string | null): void {
  const r = 1.6; // canvas widths
  for (let k = 0; k < n; k++) {
    const color = pick(k);
    if (!color) {
      continue;
    }
    const t0 = a0 + ((a1 - a0) * k) / n;
    const t1 = a0 + ((a1 - a0) * (k + 1)) / n;
    // px direction (cos, sin) -> (du, dv) = (cos / w, -sin / h) scaled to the same px length.
    const ru = r;
    const rv = (r * b.w) / b.h;
    b.poly(color, [ou, ov, ou + ru * Math.cos(t0), ov - rv * Math.sin(t0), ou + ru * Math.cos(t1), ov - rv * Math.sin(t1)]);
  }
}

/** Halftone / polka dots: dots at (u, v) with radius r (canvas px), round on the cloth. */
function kiteDots(b: LayerBuilder, color: string, spots: readonly number[]): void {
  const out: number[] = [];
  for (let i = 0; i + 2 < spots.length; i += 3) {
    const r = spots[i + 2];
    out.push(spots[i], spots[i + 1], r / b.w, 0, 0, (r * KITE_PX_ASPECT) / b.h);
  }
  b.dots(color, out);
}

function kiteLayers(b: LayerBuilder, d: BoardDesign, bays: KiteBays): void {
  const [c0, c1, c2] = d.colors;
  const v = d.variant;
  const last = bays.length - 1;
  switch (d.pattern) {
    case 'fade': {
      const stops: readonly GradStop[][] = [
        [[0, c1], [0.5, c0], [1, c1]],
        [[0, c2], [0.2, c1], [0.5, c0], [0.8, c1], [1, c2]],
        [[0, c0], [1, c1]],
        [[0, c0], [0.5, c1], [1, c0]],
      ];
      b.grad(1, 0, 0, stops[v], null);
      if (v === 3) {
        b.poly(c2, kiteBand(0.06, 0.11));
      }
      break;
    }
    case 'split': {
      const [lead, trail] = KITE_SPLITS[v];
      if (v === 3) {
        // The centre in the accent, the wings left in the base.
        const at = (vv: number) => 0.5 - lead - (trail - lead) * vv;
        b.poly(c1, [at(KV0), KV0, 1 - at(KV0), KV0, 1 - at(KV1), KV1, at(KV1), KV1]);
        both(b, c2, kiteDiagonal(lead - 0.03, trail - 0.03, 0.03));
      } else if (v === 2) {
        const stops: readonly GradStop[] = [[0, c2], [0.3, c1], [0.7, c1], [1, c2]];
        b.grad(1, 0, 0, stops, kiteWing(lead, trail));
        b.grad(1, 0, 0, stops, mirrored(kiteWing(lead, trail)));
      } else {
        both(b, c1, kiteWing(lead, trail));
        both(b, c2, kiteDiagonal(lead - 0.028, trail - 0.028, 0.028));
      }
      break;
    }
    case 'stripes': {
      // (lead, trail, width, colour) per half.
      const sets: readonly (readonly (readonly [number, number, number, string])[])[] = [
        [[0.13, 0.25, 0.075, c1], [0.245, 0.34, 0.02, c2]],
        [[0.08, 0.17, 0.055, c1], [0.17, 0.26, 0.055, c1], [0.26, 0.35, 0.055, c1], [0.36, 0.45, 0.015, c2]],
        [[0.3, 0.16, 0.08, c1], [0.39, 0.25, 0.025, c2]],
        [[0.12, 0.26, 0.02, c2], [0.16, 0.3, 0.13, c1]],
      ];
      for (const [lead, trail, w, color] of sets[v]) {
        both(b, color, kiteDiagonal(lead, trail, w));
      }
      break;
    }
    case 'bands': {
      const sets: readonly (readonly (readonly [number, number, string])[])[] = [
        [[0.36, 0.62, c1], [0.67, 0.71, c2]],
        [[0.18, 0.3, c2], [0.46, 0.84, c1]],
        [[0.56, KV1, c1], [0.49, 0.53, c2]],
        [[0.22, 0.34, c1], [0.46, 0.58, c1], [0.7, 0.82, c1]],
      ];
      for (const [v0, v1, color] of sets[v]) {
        b.poly(color, kiteBand(v0, v1));
      }
      break;
    }
    case 'chevron': {
      if (v === 0) {
        b.poly(c1, kiteChevron(0.1, 2, 0.2));
        b.poly(c2, kiteChevron(0.4, 2, 0.06));
      } else if (v === 1) {
        b.poly(c1, kiteChevron(0.72, -2, 0.2));
        b.poly(c2, kiteChevron(0.48, -2, 0.06));
      } else if (v === 2) {
        b.poly(c1, kiteChevron(0.06, 2.2, 0.18));
        b.poly(c1, kiteChevron(0.36, 2.2, 0.11));
        b.poly(c2, kiteChevron(0.56, 2.2, 0.045));
      } else {
        b.poly(c1, kiteChevronSide(0.14, 1.6, true));
        b.poly(c2, kiteChevron(0.06, 1.6, 0.045));
      }
      break;
    }
    case 'panel': {
      // Bays from the right tip; the outer ones are the wingtips (see the tips below).
      const bay = (k: number, color: string, v0 = KV0, v1 = KV1) => {
        const u0 = k === 0 ? KU0 : bays[k];
        const u1 = k === last - 1 ? KU1 : bays[k + 1];
        b.poly(color, [u0, v0, u1, v0, u1, v1, u0, v1]);
      };
      const inner = 1;
      const outer = last - 2;
      const mid = Math.floor((last - 1) / 2);
      if (v === 0) {
        bay(inner, c1);
        bay(outer, c1);
      } else if (v === 1) {
        for (let k = mid; k <= last - 1 - mid; k++) {
          bay(k, c1);
        }
      } else if (v === 2) {
        bay(inner, c1);
        bay(outer, c1);
        for (let k = 2; k < last - 1; k++) {
          const u = bays[k];
          b.poly(c2, [u - 0.008, KV0, u + 0.008, KV0, u + 0.008, KV1, u - 0.008, KV1]);
        }
      } else {
        for (let k = mid; k <= last - 1 - mid; k++) {
          bay(k, c1);
        }
        bay(inner, c1, 0.5, KV1);
        bay(outer, c1, 0.5, KV1);
        b.poly(c2, kiteBand(0.46, 0.5));
      }
      break;
    }
    case 'sunburst': {
      const deg = Math.PI / 180;
      if (v === 0) {
        kiteRays(b, 0.5, -0.1, -176 * deg, -4 * deg, 17, (k) => (k % 2 === 0 ? c1 : null));
      } else if (v === 1) {
        kiteRays(b, 0.5, -0.1, -176 * deg, -4 * deg, 25, (k) => (k % 2 === 1 ? c1 : null));
      } else if (v === 2) {
        kiteRays(b, 0.5, 1.1, 4 * deg, 176 * deg, 15, (k) => (k % 2 === 0 ? c1 : null));
      } else {
        kiteRays(b, 0.5, -0.1, -176 * deg, -4 * deg, 18, (k) => (k % 3 === 1 ? c1 : k % 3 === 2 ? c2 : null));
      }
      break;
    }
    case 'edge': {
      const taper = (e0: number, e1: number, p: number) => (u: number) => e1 + (e0 - e1) * (1 - Math.pow(Math.min(1, Math.abs(2 * u - 1)), p));
      if (v === 0) {
        const depth = taper(0.34, 0.14, 1.5);
        b.poly(c1, kiteEdge(depth));
        b.poly(c2, kiteEdgeLine(depth, 0.04));
      } else if (v === 1) {
        b.poly(c1, kiteBand(KV0, 0.24));
        b.poly(c2, kiteBand(0.28, 0.32));
      } else if (v === 2) {
        b.poly(c1, kiteEdge(taper(0.55, 0.08, 2.5)));
      } else {
        b.poly(c1, kiteBand(KV0, 0.2));
        b.poly(c1, kiteBand(0.84, KV1));
        b.poly(c2, kiteBand(0.79, 0.82));
      }
      break;
    }
    case 'dots': {
      const spots: number[] = [];
      if (v === 0 || v === 1) {
        // Halftone: big at the wingtips (0) or in the middle (1).
        const rows = [0.28, 0.53, 0.78];
        rows.forEach((vv, j) => {
          for (let x = 8 + (j % 2) * 8; x < b.w; x += 16) {
            const off = Math.abs(x / b.w - 0.5);
            const f = v === 0 ? smoothstep(0.08, 0.48, off) : 1 - smoothstep(0.04, 0.44, off);
            const r = 7.2 * f;
            if (r >= 1.2) {
              spots.push(x / b.w, vv, r);
            }
          }
        });
        kiteDots(b, c1, spots);
      } else if (v === 2) {
        for (let x = 24; x < b.w; x += 48) {
          spots.push(x / b.w, 0.35, 10);
        }
        for (let x = 48; x < b.w - 8; x += 48) {
          spots.push(x / b.w, 0.72, 10);
        }
        kiteDots(b, c1, spots);
        b.poly(c2, kiteBand(0.06, 0.1));
      } else {
        b.poly(c1, kiteBand(KV0, 0.22));
        for (let x = 10; x < b.w; x += 20) {
          spots.push(x / b.w, 0.66, 5.5);
        }
        kiteDots(b, c1, spots);
        b.poly(c2, kiteBand(0.26, 0.29));
      }
      break;
    }
    case 'wave': {
      if (v === 0) {
        b.poly(c1, kiteWave(0.5, 0.16, 1, 0, 4));
        b.poly(c2, kiteRibbon(0.5, 0.16, 1, 0, -0.06));
      } else if (v === 1) {
        b.poly(c1, kiteWave(0.45, 0.12, 1.5, Math.PI / 2, 4));
        b.poly(c2, kiteRibbon(0.45, 0.12, 1.5, Math.PI / 2, 0.05));
      } else if (v === 2) {
        b.poly(c1, kiteWave(0.55, -0.2, 0.5, 0, 4));
        b.poly(c2, kiteRibbon(0.55, -0.2, 0.5, 0, -0.05));
      } else {
        b.poly(c1, kiteWave(0.42, 0.14, 2, 0, -4));
        b.poly(c2, kiteRibbon(0.42, 0.14, 2, 0, 0.045));
      }
      break;
    }
  }
  // Wingtip panels over the pattern.
  if (d.tips !== 'none' && last >= 2) {
    const color = d.tips === 'white' ? TIP_WHITE : c2;
    b.poly(color, [KU0, KV0, bays[1], KV0, bays[1], KV1, KU0, KV1]);
    b.poly(color, [bays[last - 1], KV0, KU1, KV0, KU1, KV1, bays[last - 1], KV1]);
  }
}

// ---- painting --------------------------------------------------------------------------------

/** Bezier handle length of a quarter circle. */
const ARC_K = 0.5523;

/** Anything paths can be built on: a canvas context or a Path2D. */
interface PathSink {
  moveTo(x: number, y: number): void;
  lineTo(x: number, y: number): void;
  bezierCurveTo(cp1x: number, cp1y: number, cp2x: number, cp2y: number, x: number, y: number): void;
  closePath(): void;
}

/** Closed polygon (x, y pairs). */
function tracePoly(p: PathSink, pts: readonly number[]): void {
  for (let i = 0; i + 1 < pts.length; i += 2) {
    if (i === 0) {
      p.moveTo(pts[0], pts[1]);
    } else {
      p.lineTo(pts[i], pts[i + 1]);
    }
  }
  p.closePath();
}

/** Ellipse c + cos(t) a + sin(t) b as four Bezier arcs. */
export function traceEllipse(p: PathSink, cx: number, cy: number, ax: number, ay: number, bx: number, by: number): void {
  const k = ARC_K;
  p.moveTo(cx + ax, cy + ay);
  p.bezierCurveTo(cx + ax + k * bx, cy + ay + k * by, cx + k * ax + bx, cy + k * ay + by, cx + bx, cy + by);
  p.bezierCurveTo(cx + bx - k * ax, cy + by - k * ay, cx - ax + k * bx, cy - ay + k * by, cx - ax, cy - ay);
  p.bezierCurveTo(cx - ax - k * bx, cy - ay - k * by, cx - k * ax - bx, cy - k * ay - by, cx - bx, cy - by);
  p.bezierCurveTo(cx - bx + k * ax, cy - by + k * ay, cx + ax - k * bx, cy + ay - k * by, cx + ax, cy + ay);
  p.closePath();
}

function traceLayer(p: PathSink, layer: DesignLayer): void {
  if (layer.kind === 'dots') {
    const d = layer.dots;
    for (let i = 0; i + 5 < d.length; i += 6) {
      traceEllipse(p, d[i], d[i + 1], d[i + 2], d[i + 3], d[i + 4], d[i + 5]);
    }
  } else if (layer.pts) {
    tracePoly(p, layer.pts);
  }
}

const paths = new WeakMap<DesignLayer, Path2D>();
const gradients = new WeakMap<object, WeakMap<GradLayer, CanvasGradient>>();

/** The gradient of a layer on a context (created once per context, in canonical px). */
export function layerGradient(ctx: CanvasRenderingContext2D, layer: GradLayer): CanvasGradient {
  let byLayer = gradients.get(ctx);
  if (!byLayer) {
    byLayer = new WeakMap();
    gradients.set(ctx, byLayer);
  }
  let g = byLayer.get(layer);
  if (!g) {
    g = ctx.createLinearGradient(layer.x0, layer.y0, layer.x1, layer.y1);
    for (const [offset, color] of layer.stops) {
      g.addColorStop(Math.min(1, Math.max(0, offset)), color);
    }
    byLayer.set(layer, g);
  }
  return g;
}

function layerPath(layer: DesignLayer): Path2D | null {
  if (typeof Path2D === 'undefined' || (layer.kind !== 'dots' && !layer.pts)) {
    return null;
  }
  let p = paths.get(layer);
  if (!p) {
    p = new Path2D();
    traceLayer(p, layer);
    paths.set(layer, p);
  }
  return p;
}

/**
 * Paints the layers of a design in canonical px (the caller sets the
 * transform onto the surface and the clip, and has filled the base). With
 * Path2D (cached per layer) the context's current path is left alone;
 * without it the layers are traced on the context.
 */
export function paintDesignLayers(ctx: CanvasRenderingContext2D, layers: readonly DesignLayer[], width: number, height: number): void {
  for (const layer of layers) {
    ctx.fillStyle = layer.kind === 'grad' ? layerGradient(ctx, layer) : layer.color;
    if (layer.kind !== 'dots' && !layer.pts) {
      ctx.fillRect(-width, -height, 3 * width, 3 * height);
      continue;
    }
    const path = layerPath(layer);
    if (path) {
      ctx.fill(path);
    } else {
      ctx.beginPath();
      traceLayer(ctx, layer);
      ctx.fill();
    }
  }
}

/** Paints a whole design onto a canvas of its canonical size (base, then the layers): the 3D textures. */
export function paintDesign(ctx: CanvasRenderingContext2D, design: BoardDesign, bays: KiteBays | null = null): void {
  const { width, height } = DESIGN_CANVAS[design.surface];
  ctx.fillStyle = design.colors[0];
  ctx.fillRect(0, 0, width, height);
  paintDesignLayers(ctx, designLayers(design, bays), width, height);
}
