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

/** Sea state of the original look (fair weather): 0.32 m waves, 3.13 s period. */
const REFERENCE_WAVE_HEIGHT = 0.32;
const REFERENCE_WAVE_PERIOD = 3.13;
const MIN_HEIGHT_SCALE = 0.5;
const MAX_HEIGHT_SCALE = 2.3;
const MIN_LENGTH_SCALE = 0.6;
const MAX_LENGTH_SCALE = 1.3;

/**
 * The sea surface height field. Wind (direction, gustiness) and sea state
 * (wave height and period from the weather) are applied once per frame via
 * {@link setWind} / {@link setSea}, so sampling a point costs only three sines.
 * Boats, buoys, marks and the water mesh all sample the same field, so they
 * ride the same waves.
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

  setWind(windDirectionDeg: number, windStrength: number): void {
    const rad = deg2rad(windDirectionDeg);
    this.dx = Math.cos(rad);
    this.dz = Math.sin(rad);
    this.gust = windGust(windStrength);
  }

  /**
   * Sea state from the weather: higher waves scale the amplitude (~ sqrt of the
   * height, capped), a longer period gives longer, slower waves (deep-water
   * dispersion: ω ∝ √k). Null keeps the fair-weather sea.
   */
  setSea(waveHeight: number | null | undefined, wavePeriod: number | null | undefined): void {
    const h = waveHeight != null && waveHeight > 0 ? waveHeight : REFERENCE_WAVE_HEIGHT;
    const p = wavePeriod != null && wavePeriod > 0 ? wavePeriod : REFERENCE_WAVE_PERIOD;
    this.heightScale = Math.max(MIN_HEIGHT_SCALE, Math.min(MAX_HEIGHT_SCALE, Math.sqrt(h / REFERENCE_WAVE_HEIGHT)));
    this.kScale = Math.max(MIN_LENGTH_SCALE, Math.min(MAX_LENGTH_SCALE, REFERENCE_WAVE_PERIOD / p));
    this.wScale = Math.sqrt(this.kScale);
  }

  /** Highest possible crest above the mean surface for the current wind and sea. */
  get amplitude(): number {
    return (SWELL_AMP + CHOP_AMP) * this.gust * this.heightScale + RIPPLE_AMP * this.heightScale;
  }

  /** Surface height at world (x, z) and time t. */
  height(wx: number, wz: number, t: number): number {
    const along = wx * this.dx + wz * this.dz;
    const cross = -wx * this.dz + wz * this.dx;
    const a = this.gust * this.heightScale;
    const k = this.kScale;
    const w = this.wScale;
    return (
      SWELL_AMP * a * Math.sin(along * SWELL_K * k - t * SWELL_W * w) +
      CHOP_AMP * a * Math.sin((along * CHOP_K_ALONG + cross * CHOP_K_CROSS) * k - t * CHOP_W * w) +
      RIPPLE_AMP * this.heightScale * Math.sin(cross * RIPPLE_K + t * RIPPLE_W)
    );
  }

  /**
   * Writes the height into `pos[i + 1]` and the analytic (unit) surface normal
   * into `nrm[i .. i + 2]` for world point (wx, wz). Exact derivative of
   * {@link height}, so no `computeVertexNormals()` pass is needed.
   */
  sampleInto(wx: number, wz: number, t: number, pos: Float32Array, nrm: Float32Array, i: number): void {
    const dx = this.dx;
    const dz = this.dz;
    const a = this.gust * this.heightScale;
    const k = this.kScale;
    const w = this.wScale;
    const along = wx * dx + wz * dz;
    const cross = -wx * dz + wz * dx;
    const p1 = along * SWELL_K * k - t * SWELL_W * w;
    const p2 = (along * CHOP_K_ALONG + cross * CHOP_K_CROSS) * k - t * CHOP_W * w;
    const p3 = cross * RIPPLE_K + t * RIPPLE_W;
    const ripple = RIPPLE_AMP * this.heightScale;
    pos[i + 1] = SWELL_AMP * a * Math.sin(p1) + CHOP_AMP * a * Math.sin(p2) + ripple * Math.sin(p3);
    // d(along)/dx = dx, d(along)/dz = dz, d(cross)/dx = -dz, d(cross)/dz = dx.
    const c1 = SWELL_AMP * a * SWELL_K * k * Math.cos(p1);
    const c2 = CHOP_AMP * a * k * Math.cos(p2);
    const c3 = ripple * RIPPLE_K * Math.cos(p3);
    const hx = c1 * dx + c2 * (CHOP_K_ALONG * dx - CHOP_K_CROSS * dz) - c3 * dz;
    const hz = c1 * dz + c2 * (CHOP_K_ALONG * dz + CHOP_K_CROSS * dx) + c3 * dx;
    const inv = 1 / Math.sqrt(hx * hx + 1 + hz * hz);
    nrm[i] = -hx * inv;
    nrm[i + 1] = inv;
    nrm[i + 2] = -hz * inv;
  }
}
