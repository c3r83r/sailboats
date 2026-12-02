import { deg2rad } from '../../shared/sim-math';
import { windGust } from '../sim-render-utils';

// Gentle, low-amplitude swell that moves slowly, so the surface undulates
// calmly instead of shimmering. Three travelling sine waves: a long swell along
// the wind, a shorter cross-running chop, and a faint cross ripple.
const SWELL_AMP = 0.075;
const SWELL_K = 0.42;
const SWELL_W = 1.05;
const CHOP_AMP = 0.038;
const CHOP_K_ALONG = 0.8;
const CHOP_K_CROSS = 0.3;
const CHOP_W = 1.5;
const RIPPLE_AMP = 0.02;
const RIPPLE_K = 0.7;
const RIPPLE_W = 0.7;

/**
 * Sea state of the base look (a fair-weather breeze, Beaufort 4): 1.33 m
 * waves of 4.3 s. That is the height the base amplitudes draw crest to trough
 * (2 x 0.133 units x 5 m per unit), so from it up the sea is drawn to scale -
 * a gale's 5.5 m sea stands 5.5 m high - and lower seas keep a gentle swell,
 * shrinking with the square root of their height.
 */
const REFERENCE_WAVE_HEIGHT = 1.33;
const REFERENCE_WAVE_PERIOD = 4.31;
const MIN_HEIGHT_SCALE = 0.45;
const MAX_HEIGHT_SCALE = 12;
const MIN_LENGTH_SCALE = 0.45;
const MAX_LENGTH_SCALE = 1.3;
/** The height of the sea already follows the wind: gusts only add this share of their own swing. */
const GUST_SHARE = 0.35;

/**
 * Breaker rule: a wave cannot be taller than the water is deep. The amplitude
 * is capped at this share of the local depth, so a trough always leaves water
 * over the seabed and the waves die out at the waterline instead of washing
 * over the land.
 */
export const BREAKER_RATIO = 0.4;
/**
 * Shoaling: where the water is shallower than SHOAL_FAR x the breaking depth
 * (amplitude / BREAKER_RATIO) a wave slows down and piles up - up to
 * 1 + SHOAL_GAIN times its open-water amplitude - and its crests sharpen
 * while the troughs flatten (SHOAL_PEAK of second harmonic; 0.25 would make
 * the trough dead flat), before the breaker rule takes it down on the beach.
 */
export const SHOAL_GAIN = 0.3;
const SHOAL_PEAK = 0.2;
const SHOAL_FAR = 2.5;
/** Depths at or beyond this (scene units) are open water for every sea state. */
export const DEEP_WATER = 1e3;
/** Default neighbourhood (world units) over which the shallowest depth counts. */
const DEFAULT_SHOAL_REACH = 1;

/**
 * How fast (1/s) the sea follows the weather once {@link WaveField.step} drives
 * it. The server's weather moves in steps (a new state every second, the wave
 * period rounded to 0.01 s): taken over directly, every step re-phased the whole
 * sea at once - and the boats and the camera riding it - because the phase is
 * k x position - w x time. Eased in, and with the phase carried across every
 * change (see step), the sea only ever changes its pace and shape smoothly.
 */
const WIND_DIR_RATE = 0.4;
const GUST_RATE = 0.6;
const SEA_RATE = 0.25;
/** Longest frame (s) the wave clock advances in one step (tab in the background). */
const MAX_STEP_DT = 0.25;
const TWO_PI = Math.PI * 2;

/**
 * Water depth the waves feel, on a regular grid: node (i, j) sits at world
 * (x0 + i * cell, z0 + j * cell). Depths are in scene units (the water plane
 * is y = 0), 0 on land. Anything outside the grid is dry land: the water there
 * lies flat. The grid therefore has to cover the whole lake and its banks.
 */
export interface Bathymetry {
  cols: number;
  rows: number;
  cell: number;
  x0: number;
  z0: number;
  /** Row-major node depths. */
  depth: Float32Array;
}

/**
 * The sea surface height field. Wind (direction, gustiness) and sea state
 * (wave height and period from the weather) are applied once per frame via
 * {@link setWind} / {@link setSea}. Boats, buoys, marks and the water mesh all
 * sample the same field, so they ride the same waves.
 *
 * With a {@link Bathymetry} the waves feel the bottom: toward a shore they
 * first pile up (shoaling), then the breaker rule limits them to a share of
 * the depth and they fade to nothing at the waterline. Every point uses the
 * shallowest depth in its neighbourhood ({@link setShoalReach}, about one
 * step of the water mesh), so a mesh quad that touches land carries no wave.
 * Without a bathymetry the whole plane is open water.
 */
export class WaveField {
  private dx = 0;
  private dz = 1;
  private gust = 1;
  /** Amplitude multiplier from the wave height (1 = fair weather). */
  private heightScale = 1;
  /** Wavenumber / angular-frequency multipliers from the wave period. */
  private kScale = 1;
  private wScale = 1;

  // What the weather asks for; with step() the values above ease toward these.
  private targetDir = Math.PI / 2;
  private targetGust = 1;
  private targetHeight = 1;
  private targetK = 1;
  /** Current wave direction (rad), eased the short way round. */
  private dirRad = Math.PI / 2;
  /** step() drives the sea: parameter changes are eased and the phases carried over. */
  private stepping = false;
  /**
   * Time part of each wave's phase, accumulated by step(): phase_n = K_n . p +
   * theta_n, so changing a wave's frequency changes its pace from now on rather
   * than re-phasing it, and changing its wavenumber or direction is compensated
   * at the focus point. Without step() theta_n = -w_n t, as before.
   */
  private theta1 = 0;
  private theta2 = 0;
  private theta3 = 0;
  /** Scene time (s) the thetas belong to. */
  private thetaT = 0;

  private bathymetry: Bathymetry | null = null;
  private reach = DEFAULT_SHOAL_REACH;
  /** Shallowest depth within `reach` of every bathymetry node (built lazily). */
  private shoal: Float32Array | null = null;
  private revision = 0;

  // Shoal state of the last `shoalAt` call (no allocation per sample).
  private sF = 1;
  private sBeta = 0;
  private sDf = 0;
  private sDbeta = 0;
  /** BREAKER_RATIO / open-water amplitude: depth -> multiples of the breaking depth. */
  private perDepth = BREAKER_RATIO / (SWELL_AMP + CHOP_AMP + RIPPLE_AMP);

  /**
   * Wind for the waves. Applied at once until {@link step} drives the field;
   * from then on the sea eases toward it.
   */
  setWind(windDirectionDeg: number, windStrength: number): void {
    if (Number.isFinite(windDirectionDeg)) {
      this.targetDir = deg2rad(windDirectionDeg);
    }
    if (Number.isFinite(windStrength)) {
      this.targetGust = windGust(windStrength);
    }
    if (!this.stepping) {
      this.applyTargets();
    }
  }

  /**
   * Sea state from the weather: the wave height sets the amplitude (to scale
   * from the fair-weather sea up, gentler below it), a longer period gives
   * longer, slower waves (deep-water dispersion: ω ∝ √k). Null keeps the
   * fair-weather sea.
   */
  setSea(waveHeight: number | null | undefined, wavePeriod: number | null | undefined): void {
    const h = waveHeight != null && waveHeight > 0 ? waveHeight : REFERENCE_WAVE_HEIGHT;
    const p = wavePeriod != null && wavePeriod > 0 ? wavePeriod : REFERENCE_WAVE_PERIOD;
    this.targetHeight = seaHeightScale(h);
    this.targetK = Math.max(MIN_LENGTH_SCALE, Math.min(MAX_LENGTH_SCALE, REFERENCE_WAVE_PERIOD / p));
    if (!this.stepping) {
      this.applyTargets();
    }
  }

  /**
   * Advances the sea to scene time `t` (s); call once per frame, after setWind /
   * setSea and before sampling. The wave clock runs on the current frequencies,
   * the wind and sea state ease toward the latest weather, and any change of
   * wavenumber or direction is compensated at (focusX, focusZ) - the player -
   * so the water there never jumps. Sampling with this same `t` afterwards gives
   * exactly that surface.
   */
  step(t: number, focusX: number, focusZ: number): void {
    if (!Number.isFinite(t)) {
      return;
    }
    if (!this.stepping) {
      // Take over from the stateless clock without a seam: theta_n = -w_n t.
      this.stepping = true;
      this.applyTargets();
      this.theta1 = wrapPhase(-t * SWELL_W * this.wScale);
      this.theta2 = wrapPhase(-t * CHOP_W * this.wScale);
      this.theta3 = wrapPhase(t * RIPPLE_W);
      this.thetaT = t;
      return;
    }
    const dt = Math.max(0, Math.min(MAX_STEP_DT, t - this.thetaT));
    // The clock first, at the frequencies that held over the frame.
    this.theta1 -= dt * SWELL_W * this.wScale;
    this.theta2 -= dt * CHOP_W * this.wScale;
    this.theta3 += dt * RIPPLE_W;
    this.thetaT = t;
    // Then the weather, eased in; keep the phase at the focus where it was.
    const k1x = SWELL_K * this.kScale * this.dx;
    const k1z = SWELL_K * this.kScale * this.dz;
    const k2x = (CHOP_K_ALONG * this.dx - CHOP_K_CROSS * this.dz) * this.kScale;
    const k2z = (CHOP_K_ALONG * this.dz + CHOP_K_CROSS * this.dx) * this.kScale;
    const k3x = -RIPPLE_K * this.dz;
    const k3z = RIPPLE_K * this.dx;
    let turn = this.targetDir - this.dirRad;
    turn -= Math.round(turn / TWO_PI) * TWO_PI;
    this.dirRad += turn * ease(WIND_DIR_RATE, dt);
    this.dx = Math.cos(this.dirRad);
    this.dz = Math.sin(this.dirRad);
    this.gust += (this.targetGust - this.gust) * ease(GUST_RATE, dt);
    this.heightScale += (this.targetHeight - this.heightScale) * ease(SEA_RATE, dt);
    this.kScale += (this.targetK - this.kScale) * ease(SEA_RATE, dt);
    this.wScale = Math.sqrt(this.kScale);
    this.perDepth = BREAKER_RATIO / this.amplitude;
    const n1x = SWELL_K * this.kScale * this.dx;
    const n1z = SWELL_K * this.kScale * this.dz;
    const n2x = (CHOP_K_ALONG * this.dx - CHOP_K_CROSS * this.dz) * this.kScale;
    const n2z = (CHOP_K_ALONG * this.dz + CHOP_K_CROSS * this.dx) * this.kScale;
    const n3x = -RIPPLE_K * this.dz;
    const n3z = RIPPLE_K * this.dx;
    this.theta1 = wrapPhase(this.theta1 + (k1x - n1x) * focusX + (k1z - n1z) * focusZ);
    this.theta2 = wrapPhase(this.theta2 + (k2x - n2x) * focusX + (k2z - n2z) * focusZ);
    this.theta3 = wrapPhase(this.theta3 + (k3x - n3x) * focusX + (k3z - n3z) * focusZ);
  }

  // The weather as it is now (before step() runs, or on its first call).
  private applyTargets(): void {
    this.dirRad = this.targetDir;
    this.dx = Math.cos(this.dirRad);
    this.dz = Math.sin(this.dirRad);
    this.gust = this.targetGust;
    this.heightScale = this.targetHeight;
    this.kScale = this.targetK;
    this.wScale = Math.sqrt(this.kScale);
    this.perDepth = BREAKER_RATIO / this.amplitude;
  }

  /** Time part of the swell / chop / ripple phase at scene time t. */
  private time1(t: number): number {
    return this.stepping ? this.theta1 - (t - this.thetaT) * SWELL_W * this.wScale : -t * SWELL_W * this.wScale;
  }

  private time2(t: number): number {
    return this.stepping ? this.theta2 - (t - this.thetaT) * CHOP_W * this.wScale : -t * CHOP_W * this.wScale;
  }

  private time3(t: number): number {
    return this.stepping ? this.theta3 + (t - this.thetaT) * RIPPLE_W : t * RIPPLE_W;
  }

  /** The lake bed under the waves (null = open water everywhere). */
  setBathymetry(bathymetry: Bathymetry | null): void {
    if (bathymetry !== this.bathymetry) {
      this.bathymetry = bathymetry;
      this.shoal = null;
      this.revision++;
    }
  }

  /**
   * How far (world units) a point looks for the shallowest water around it.
   * The water mesh sets it to its vertex spacing.
   */
  setShoalReach(reach: number): void {
    if (reach > 0 && Math.abs(reach - this.reach) > 1e-6) {
      this.reach = reach;
      this.shoal = null;
      this.revision++;
    }
  }

  /** Changes whenever the shoal depths do (new bathymetry or reach): cached samples are stale. */
  get shoalRevision(): number {
    return this.revision;
  }

  /** True when the waves feel a lake bed. */
  get hasBathymetry(): boolean {
    return this.bathymetry !== null;
  }

  /** Highest possible crest above the mean surface in open water for the current wind and sea. */
  get amplitude(): number {
    return (SWELL_AMP + CHOP_AMP) * this.gustFactor * this.heightScale + RIPPLE_AMP * this.heightScale;
  }

  /** Swell and chop amplitude multiplier from the gusts (around 1). */
  private get gustFactor(): number {
    return 1 + GUST_SHARE * (this.gust - 1);
  }

  /** Depth (scene units) at which the open-water waves start to break. */
  get breakingDepth(): number {
    return this.amplitude / BREAKER_RATIO;
  }

  /**
   * The depth the waves feel at world (x, z): the shallowest water within the
   * shoal reach, 0 on (or right next to) land, {@link DEEP_WATER} without a
   * bathymetry.
   */
  shoalDepth(wx: number, wz: number): number {
    const b = this.bathymetry;
    if (!b) {
      return DEEP_WATER;
    }
    const grid = this.shoal ?? this.buildShoal(b);
    const fx = (wx - b.x0) / b.cell;
    const fz = (wz - b.z0) / b.cell;
    if (!(fx >= 0 && fz >= 0 && fx <= b.cols - 1 && fz <= b.rows - 1)) {
      return 0;
    }
    const i = Math.min(fx | 0, b.cols - 2);
    const j = Math.min(fz | 0, b.rows - 2);
    const tx = fx - i;
    const tz = fz - j;
    const k = j * b.cols + i;
    const a = grid[k] + (grid[k + 1] - grid[k]) * tx;
    const c = grid[k + b.cols] + (grid[k + b.cols + 1] - grid[k + b.cols]) * tx;
    return a + (c - a) * tz;
  }

  /**
   * Share of the open-water amplitude a wave keeps over water `depth` deep
   * (0 at the waterline, up to 1 + SHOAL_GAIN where it piles up, 1 in open water).
   */
  amplitudeFactor(depth: number): number {
    this.shoalAt(depth * this.perDepth);
    return this.sF;
  }

  /**
   * A frozen lake: no waves at all - every sample is the flat ice sheet
   * (height 0, normal straight up), whatever the wind and the sea state say.
   */
  setFrozen(frozen: boolean): void {
    this.frozen = frozen;
  }

  get isFrozen(): boolean {
    return this.frozen;
  }

  private frozen = false;

  /** Surface height at world (x, z) and time t. */
  height(wx: number, wz: number, t: number): number {
    if (this.frozen) {
      return 0;
    }
    const along = wx * this.dx + wz * this.dz;
    const cross = -wx * this.dz + wz * this.dx;
    const a = this.gustFactor * this.heightScale;
    const k = this.kScale;
    const s1 = Math.sin(along * SWELL_K * k + this.time1(t));
    const s2 = Math.sin((along * CHOP_K_ALONG + cross * CHOP_K_CROSS) * k + this.time2(t));
    const s3 = Math.sin(cross * RIPPLE_K + this.time3(t));
    const a1 = SWELL_AMP * a;
    const a2 = CHOP_AMP * a;
    const a3 = RIPPLE_AMP * this.heightScale;
    if (!this.bathymetry) {
      return a1 * s1 + a2 * s2 + a3 * s3;
    }
    this.shoalAt(this.shoalDepth(wx, wz) * this.perDepth);
    const beta = this.sBeta;
    return this.sF * (a1 * (s1 - beta * (1 - 2 * s1 * s1)) + a2 * (s2 - beta * (1 - 2 * s2 * s2)) + a3 * s3);
  }

  /**
   * Writes the height into `pos[i + 1]` and the analytic (unit) surface normal
   * into `nrm[i .. i + 2]` for world point (wx, wz). Exact derivative of
   * {@link height} in open water; near a shore the depth gradient is taken by
   * central differences over the shoal reach.
   */
  sampleInto(wx: number, wz: number, t: number, pos: Float32Array, nrm: Float32Array, i: number): void {
    if (this.frozen) {
      pos[i + 1] = 0;
      nrm[i] = 0;
      nrm[i + 1] = 1;
      nrm[i + 2] = 0;
      return;
    }
    const dx = this.dx;
    const dz = this.dz;
    const a = this.gustFactor * this.heightScale;
    const k = this.kScale;
    const along = wx * dx + wz * dz;
    const cross = -wx * dz + wz * dx;
    const p1 = along * SWELL_K * k + this.time1(t);
    const p2 = (along * CHOP_K_ALONG + cross * CHOP_K_CROSS) * k + this.time2(t);
    const p3 = cross * RIPPLE_K + this.time3(t);
    const a1 = SWELL_AMP * a;
    const a2 = CHOP_AMP * a;
    const a3 = RIPPLE_AMP * this.heightScale;
    let depth = DEEP_WATER;
    let depthX = 0;
    let depthZ = 0;
    if (this.bathymetry) {
      const e = this.reach * 0.5;
      depth = this.shoalDepth(wx, wz);
      depthX = (this.shoalDepth(wx + e, wz) - this.shoalDepth(wx - e, wz)) / (2 * e);
      depthZ = (this.shoalDepth(wx, wz + e) - this.shoalDepth(wx, wz - e)) / (2 * e);
    }
    this.write(
      pos,
      nrm,
      i,
      Math.sin(p1),
      Math.cos(p1),
      Math.sin(p2),
      Math.cos(p2),
      Math.sin(p3),
      Math.cos(p3),
      a1,
      a2,
      a3,
      // d(along)/dx = dx, d(along)/dz = dz, d(cross)/dx = -dz, d(cross)/dz = dx.
      SWELL_K * k * dx,
      SWELL_K * k * dz,
      (CHOP_K_ALONG * dx - CHOP_K_CROSS * dz) * k,
      (CHOP_K_ALONG * dz + CHOP_K_CROSS * dx) * k,
      -RIPPLE_K * dz,
      RIPPLE_K * dx,
      depth,
      depthX,
      depthZ,
    );
  }

  /**
   * {@link sampleInto} for a whole regular grid in one go: vertex (i, j) at
   * world (x0 + i * step, z0 + j * step), stored row-major at offset
   * 3 * (j * cols + i) of `pos` / `nrm`. The phases advance by a fixed angle
   * from one vertex to the next, so each row needs only its first sines and
   * cosines; the rest follow by rotation - no trigonometry per vertex.
   *
   * `shoal` holds (depth, d depth / dx, d depth / dz) per vertex, as cached
   * by the caller from {@link shoalDepth}; null = open water everywhere.
   */
  sampleGrid(
    x0: number,
    z0: number,
    step: number,
    cols: number,
    rows: number,
    t: number,
    pos: Float32Array,
    nrm: Float32Array,
    shoal: Float32Array | null,
  ): void {
    if (this.frozen) {
      for (let o = 0, n = 3 * cols * rows; o < n; o += 3) {
        pos[o + 1] = 0;
        nrm[o] = 0;
        nrm[o + 1] = 1;
        nrm[o + 2] = 0;
      }
      return;
    }
    const dx = this.dx;
    const dz = this.dz;
    const a = this.gustFactor * this.heightScale;
    const k = this.kScale;
    const a1 = SWELL_AMP * a;
    const a2 = CHOP_AMP * a;
    const a3 = RIPPLE_AMP * this.heightScale;
    // Phase gradients: phase_n = kx_n * x + kz_n * z + time part.
    const k1x = SWELL_K * k * dx;
    const k1z = SWELL_K * k * dz;
    const k2x = (CHOP_K_ALONG * dx - CHOP_K_CROSS * dz) * k;
    const k2z = (CHOP_K_ALONG * dz + CHOP_K_CROSS * dx) * k;
    const k3x = -RIPPLE_K * dz;
    const k3z = RIPPLE_K * dx;
    const t1 = this.time1(t);
    const t2 = this.time2(t);
    const t3 = this.time3(t);
    // Rotation by one column step.
    const r1c = Math.cos(k1x * step);
    const r1s = Math.sin(k1x * step);
    const r2c = Math.cos(k2x * step);
    const r2s = Math.sin(k2x * step);
    const r3c = Math.cos(k3x * step);
    const r3s = Math.sin(k3x * step);
    let o = 0;
    for (let j = 0; j < rows; j++) {
      const z = z0 + j * step;
      const p1 = k1x * x0 + k1z * z + t1;
      const p2 = k2x * x0 + k2z * z + t2;
      const p3 = k3x * x0 + k3z * z + t3;
      let s1 = Math.sin(p1);
      let c1 = Math.cos(p1);
      let s2 = Math.sin(p2);
      let c2 = Math.cos(p2);
      let s3 = Math.sin(p3);
      let c3 = Math.cos(p3);
      for (let i = 0; i < cols; i++, o += 3) {
        if (shoal) {
          this.write(pos, nrm, o, s1, c1, s2, c2, s3, c3, a1, a2, a3, k1x, k1z, k2x, k2z, k3x, k3z, shoal[o], shoal[o + 1], shoal[o + 2]);
        } else {
          pos[o + 1] = a1 * s1 + a2 * s2 + a3 * s3;
          const hx = a1 * c1 * k1x + a2 * c2 * k2x + a3 * c3 * k3x;
          const hz = a1 * c1 * k1z + a2 * c2 * k2z + a3 * c3 * k3z;
          const inv = 1 / Math.sqrt(hx * hx + 1 + hz * hz);
          nrm[o] = -hx * inv;
          nrm[o + 1] = inv;
          nrm[o + 2] = -hz * inv;
        }
        // Advance every phase by one column.
        let n = s1 * r1c + c1 * r1s;
        c1 = c1 * r1c - s1 * r1s;
        s1 = n;
        n = s2 * r2c + c2 * r2s;
        c2 = c2 * r2c - s2 * r2s;
        s2 = n;
        n = s3 * r3c + c3 * r3s;
        c3 = c3 * r3c - s3 * r3s;
        s3 = n;
      }
    }
  }

  // One surface sample from the sines / cosines of the three phases, their
  // gradients and the local shoal depth with its gradient.
  private write(
    pos: Float32Array,
    nrm: Float32Array,
    o: number,
    s1: number,
    c1: number,
    s2: number,
    c2: number,
    s3: number,
    c3: number,
    a1: number,
    a2: number,
    a3: number,
    k1x: number,
    k1z: number,
    k2x: number,
    k2z: number,
    k3x: number,
    k3z: number,
    depth: number,
    depthX: number,
    depthZ: number,
  ): void {
    const perDepth = this.perDepth;
    this.shoalAt(depth * perDepth);
    const f = this.sF;
    const beta = this.sBeta;
    // Peaked wave shape S = sin - beta * cos(2 phase), dS/dphase = cos * (1 + 4 beta sin).
    const q1 = 1 - 2 * s1 * s1;
    const q2 = 1 - 2 * s2 * s2;
    const unit = a1 * (s1 - beta * q1) + a2 * (s2 - beta * q2) + a3 * s3;
    pos[o + 1] = f * unit;
    const d1 = a1 * c1 * (1 + 4 * beta * s1);
    const d2 = a2 * c2 * (1 + 4 * beta * s2);
    const d3 = a3 * c3;
    // The amplitude changes with the depth too: (dη/df) f' + (dη/dβ) β', along the depth gradient.
    const along = (unit * this.sDf - f * (a1 * q1 + a2 * q2) * this.sDbeta) * perDepth;
    const hx = f * (d1 * k1x + d2 * k2x + d3 * k3x) + along * depthX;
    const hz = f * (d1 * k1z + d2 * k2z + d3 * k3z) + along * depthZ;
    const inv = 1 / Math.sqrt(hx * hx + 1 + hz * hz);
    nrm[o] = -hx * inv;
    nrm[o + 1] = inv;
    nrm[o + 2] = -hz * inv;
  }

  /**
   * Shoal state for x = depth / breaking depth: amplitude factor `sF` and
   * crest sharpening `sBeta`, with their derivatives by x.
   */
  private shoalAt(x: number): void {
    if (x >= SHOAL_FAR) {
      this.sF = 1;
      this.sBeta = 0;
      this.sDf = 0;
      this.sDbeta = 0;
      return;
    }
    if (!(x > 0)) {
      // Dry (or NaN): no wave at all.
      this.sF = 0;
      this.sBeta = SHOAL_PEAK;
      this.sDf = x === 0 ? 1 : 0;
      this.sDbeta = 0;
      return;
    }
    let shoaling = 1;
    let slope = 0;
    if (x > 1) {
      const u = (x - 1) / (SHOAL_FAR - 1);
      shoaling = 1 - u * u * (3 - 2 * u);
      slope = (-6 * u * (1 - u)) / (SHOAL_FAR - 1);
    }
    const piled = 1 + SHOAL_GAIN * shoaling;
    if (x < piled) {
      // Breaking: the amplitude follows the depth down to the waterline.
      this.sF = x;
      this.sDf = 1;
    } else {
      this.sF = piled;
      this.sDf = SHOAL_GAIN * slope;
    }
    this.sBeta = SHOAL_PEAK * shoaling;
    this.sDbeta = SHOAL_PEAK * slope;
  }

  // Shallowest depth within `reach` of every node: a square minimum filter,
  // one axis at a time.
  private buildShoal(b: Bathymetry): Float32Array {
    const { cols, rows, depth } = b;
    const half = Math.max(1, Math.ceil(this.reach / b.cell - 1e-6));
    const tmp = new Float32Array(depth.length);
    for (let j = 0; j < rows; j++) {
      const row = j * cols;
      for (let i = 0; i < cols; i++) {
        let m = depth[row + i];
        const i1 = Math.min(cols - 1, i + half);
        for (let n = Math.max(0, i - half); n <= i1 && m > 0; n++) {
          const v = depth[row + n];
          if (v < m) {
            m = v;
          }
        }
        tmp[row + i] = m > 0 ? m : 0;
      }
    }
    const out = new Float32Array(depth.length);
    for (let j = 0; j < rows; j++) {
      const j0 = Math.max(0, j - half);
      const j1 = Math.min(rows - 1, j + half);
      for (let i = 0; i < cols; i++) {
        let m = tmp[j * cols + i];
        for (let n = j0; n <= j1 && m > 0; n++) {
          const v = tmp[n * cols + i];
          if (v < m) {
            m = v;
          }
        }
        out[j * cols + i] = m;
      }
    }
    this.shoal = out;
    return out;
  }
}

/** Frame-rate independent easing factor for rate `k` (1/s) over `dt` (s). */
function ease(k: number, dt: number): number {
  return 1 - Math.exp(-k * dt);
}

/** Keeps an accumulated phase small (sin / cos are 2 pi periodic). */
function wrapPhase(p: number): number {
  return p - Math.round(p / TWO_PI) * TWO_PI;
}

/**
 * Amplitude multiplier for a sea of `waveHeight` metres: to scale from the
 * fair-weather sea up (a 5.5 m gale sea is drawn 5.5 m from crest to trough),
 * with the square root of the height below it, so a calm keeps a gentle swell.
 */
export function seaHeightScale(waveHeight: number): number {
  const h = Number.isFinite(waveHeight) && waveHeight > 0 ? waveHeight : REFERENCE_WAVE_HEIGHT;
  const scale = h >= REFERENCE_WAVE_HEIGHT ? h / REFERENCE_WAVE_HEIGHT : Math.sqrt(h / REFERENCE_WAVE_HEIGHT);
  return Math.max(MIN_HEIGHT_SCALE, Math.min(MAX_HEIGHT_SCALE, scale));
}
